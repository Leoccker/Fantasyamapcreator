// Pure client-side state machine for bidirectional live sync with delta chaining and edge-case handling.
// Runs in both Node and browser with zero DOM/React dependencies.
import {
  changedWorldKeys,
  WORLD_KEYS,
  type LivePushRequest,
  type LivePushResponse,
  type LiveMapInfo,
  type LiveTreeEvent,
  type LiveWorldEvent,
  type WorldDelta,
} from './liveProtocol'
import type { SubmapTree } from './submapTree'
import { serializeWorld, serializeWorldKeys, toSerializable, type World } from './world'

export interface ServerMirror {
  rev: number
  obj: Record<string, unknown> | null
  event: LiveWorldEvent | null
}

export interface QueuedPush {
  world: World
  reason: string
  forceFull?: boolean
}

export interface InFlightPush {
  world: World
  reason: string
  baseRev: number
  sentFull: boolean
  sessionId: string | null
  remoteArrived: boolean
}

export interface LiveSyncState {
  sessionId: string | null
  /** Exact server mirror, updated on every remote event even while paused or pushing. */
  mirror: ServerMirror
  /** Latest revision actually applied to the UI (or confirmed pushed by this client). */
  uiRev: number
  paused: boolean
  pendingCount: number
  pendingReplaced: boolean
  inFlight: InFlightPush | null
  queuedPush: QueuedPush | null
  /** Last World known to match the server, used as the baseline for outgoing delta pushes. */
  lastPushedWorld: World | null
}

export type RemoteEventResult =
  | { kind: 'ignore' }
  | { kind: 'needFull' }
  | { kind: 'serverEmpty'; rev: number }
  | { kind: 'queued'; pendingCount: number }
  | { kind: 'apply'; event: LiveWorldEvent; worldObj: Record<string, unknown> }

export interface PushPayload {
  body: LivePushRequest
  baseRev: number
  sentFull: boolean
}

export type PushOutcome = { status: number; response: LivePushResponse } | { networkError: string }

export type CompletePushResult =
  | { kind: 'ok'; conflict: boolean; flushNext: boolean }
  | { kind: 'retryFull'; payload: PushPayload }
  | { kind: 'applyMirror'; event: LiveWorldEvent; worldObj: Record<string, unknown>; conflict: boolean; error?: string }
  | { kind: 'error'; error: string; flushNext: boolean }

export type ResumeResult =
  | { action: 'push' }
  | { action: 'apply'; event: LiveWorldEvent; worldObj: Record<string, unknown> }
  | { action: 'none' }

export function createLiveSyncState(): LiveSyncState {
  return {
    sessionId: null,
    mirror: { rev: -1, obj: null, event: null },
    uiRev: 0,
    paused: false,
    pendingCount: 0,
    pendingReplaced: false,
    inFlight: null,
    queuedPush: null,
    lastPushedWorld: null,
  }
}

/** Applies a delta onto a plain world object using the WORLD_KEYS allowlist + Object.hasOwn (immune to prototype pollution). */
export function applyDeltaToObject(base: Record<string, unknown>, delta: WorldDelta): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base }
  const set = delta.set
  if (typeof set !== 'object' || set === null || Array.isArray(set)) return next
  for (const key of WORLD_KEYS) {
    if (Object.hasOwn(set, key)) {
      next[key] = set[key]
    }
  }
  return next
}

/** Processes an incoming SSE `world` event (or `GET /world` resync response) without prematurely advancing `uiRev`. */
export function applyRemoteEvent(state: LiveSyncState, ev: LiveWorldEvent, clientId: string): RemoteEventResult {
  const evSession = ev.sessionId ?? null
  const sessionChanged = state.sessionId !== null && evSession !== null && evSession !== state.sessionId

  if (sessionChanged) {
    state.sessionId = evSession
    state.mirror = { rev: -1, obj: null, event: null }
    state.uiRev = 0
    state.lastPushedWorld = null
    state.pendingCount = 0
    state.pendingReplaced = false
    if (ev.worldJson === null && ev.delta) {
      return { kind: 'needFull' }
    }
  } else if (state.sessionId === null && evSession !== null) {
    state.sessionId = evSession
  }

  // Edge case 5: ignore rev regressions within the same session (unless resyncing an empty mirror).
  if (ev.rev <= state.mirror.rev && !(ev.reason === 'resync' && state.mirror.obj === null)) {
    return { kind: 'ignore' }
  }

  // Edge case 3: worldJson === null is "server has no world" ONLY when !ev.delta.
  if (ev.worldJson === null && !ev.delta) {
    state.mirror = { rev: ev.rev, obj: null, event: ev }
    if (ev.reason === 'sync' && !state.paused && !state.inFlight) {
      state.uiRev = Math.max(state.uiRev, ev.rev)
      return { kind: 'serverEmpty', rev: ev.rev }
    }
    return { kind: 'ignore' }
  }

  let nextObj: Record<string, unknown>
  if (ev.worldJson !== null) {
    const parsed = JSON.parse(ev.worldJson) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Evento worldJson inválido.')
    }
    nextObj = parsed as Record<string, unknown>
  } else {
    // Delta event: requires an existing mirror whose rev matches ev.baseRev (edge case 6).
    if (state.mirror.obj === null || typeof ev.baseRev !== 'number' || ev.baseRev !== state.mirror.rev) {
      return { kind: 'needFull' }
    }
    nextObj = applyDeltaToObject(state.mirror.obj, ev.delta!)
  }

  // Keep mirror exact regardless of pause/inFlight/echo.
  const eventCopy: LiveWorldEvent = { ...ev }
  state.mirror = { rev: ev.rev, obj: nextObj, event: eventCopy }

  // Ignore our own echo (mirror is already updated).
  if (ev.clientId && ev.clientId === clientId) {
    if (!state.paused && !state.inFlight) {
      state.uiRev = Math.max(state.uiRev, ev.rev)
    }
    return { kind: 'ignore' }
  }

  // Edge case 1: POST in flight — keep mirror updated, do not overwrite UI yet.
  if (state.inFlight) {
    state.inFlight.remoteArrived = true
    if (state.paused) {
      state.pendingCount++
      if (ev.replaced) state.pendingReplaced = true
    }
    return { kind: 'ignore' }
  }

  // Edge case 4: paused — chain deltas in mirror and count held-back updates.
  if (state.paused) {
    state.pendingCount++
    if (ev.replaced) state.pendingReplaced = true
    return { kind: 'queued', pendingCount: state.pendingCount }
  }

  // Edge case 2: do NOT advance state.uiRev here; UI calls markApplied() only after actually applying.
  return { kind: 'apply', event: eventCopy, worldObj: nextObj }
}

/** Called by the UI once a remote world has actually been applied (not when a ConfirmDiscard prompt is pending/cancelled). */
export function markApplied(state: LiveSyncState, rev: number, world: World): void {
  state.uiRev = Math.max(state.uiRev, rev)
  state.lastPushedWorld = world
}

export function pauseSync(state: LiveSyncState): void {
  state.paused = true
}

/** Discards any queued local push (e.g. when the user confirms replacing local edits with the remote map). */
export function discardQueued(state: LiveSyncState): void {
  state.queuedPush = null
}

/** Queues the latest local world for upload; returns true when it can be flushed immediately. */
export function queuePush(state: LiveSyncState, world: World, reason: string, forceFull = false): boolean {
  state.queuedPush = { world, reason, forceFull }
  return !state.paused && !state.inFlight
}

function aheadMirror(state: LiveSyncState, minRev: number): { event: LiveWorldEvent; worldObj: Record<string, unknown> } | null {
  if (state.mirror.obj === null || state.mirror.event === null || state.mirror.rev <= minRev) return null
  return { event: state.mirror.event, worldObj: state.mirror.obj }
}

function buildPushBody(
  baseRev: number,
  sessionId: string | null,
  clientId: string,
  reason: string,
  content: { worldJson: string } | { delta: WorldDelta },
): LivePushRequest {
  return {
    ...content,
    baseRev,
    ...(sessionId ? { sessionId } : {}),
    clientId,
    reason,
  }
}

/**
 * Resumes sync:
 * - Local edits made while paused win and are pushed with `baseRev = uiRev` (preserving conflict detection).
 * - Otherwise, if remote updates arrived while paused, returns a single consolidated `apply` from `mirror`.
 */
export function resumeSync(state: LiveSyncState): ResumeResult {
  const hadPending = state.pendingCount > 0
  const wasReplaced = state.pendingReplaced
  state.paused = false
  state.pendingCount = 0
  state.pendingReplaced = false

  if (state.queuedPush) {
    return { action: 'push' }
  }

  const ahead = hadPending && !state.inFlight ? aheadMirror(state, state.uiRev) : null
  if (ahead) {
    const event = wasReplaced && !ahead.event.replaced ? { ...ahead.event, replaced: true } : ahead.event
    return { action: 'apply', event, worldObj: ahead.worldObj }
  }

  return { action: 'none' }
}

/**
 * Starts the next outgoing POST /world request, preferring a lightweight delta when `lastPushedWorld` shares the
 * same mesh/dimensions and `reason !== 'browser_sync'` and `!forceFull` (edge case 7).
 */
export function beginPush(state: LiveSyncState, clientId: string): PushPayload | null {
  if (state.inFlight || state.paused || !state.queuedPush) return null
  const next = state.queuedPush
  state.queuedPush = null

  const baseRev = state.uiRev
  const baseline = state.lastPushedWorld
  const canDelta =
    !next.forceFull &&
    next.reason !== 'browser_sync' &&
    baseline !== null &&
    next.world.points === baseline.points &&
    next.world.width === baseline.width &&
    next.world.height === baseline.height

  const body = buildPushBody(
    baseRev,
    state.sessionId,
    clientId,
    next.reason,
    canDelta
      ? { delta: { set: serializeWorldKeys(next.world, changedWorldKeys(baseline, next.world)) } }
      : { worldJson: serializeWorld(next.world) },
  )

  state.inFlight = {
    world: next.world,
    reason: next.reason,
    baseRev,
    sentFull: !canDelta,
    sessionId: state.sessionId,
    remoteArrived: false,
  }

  return { body, baseRev, sentFull: !canDelta }
}

/** Completes the in-flight POST /world, handling 409 `needFull` retry, rev non-regression, and deferred mirror application. */
export function completePush(state: LiveSyncState, clientId: string, outcome: PushOutcome): CompletePushResult {
  const flight = state.inFlight
  if (!flight) return { kind: 'ok', conflict: false, flushNext: false }

  if ('networkError' in outcome) {
    state.inFlight = null
    const ahead = flight.remoteArrived && !state.paused ? aheadMirror(state, state.uiRev) : null
    if (ahead) {
      return { kind: 'applyMirror', ...ahead, conflict: false, error: outcome.networkError }
    }
    return { kind: 'error', error: outcome.networkError, flushNext: Boolean(state.queuedPush && !state.paused) }
  }

  const { status, response: resp } = outcome

  // Edge case 7: HTTP 409 needFull on a delta push -> automatically resend full worldJson with the SAME baseRev.
  if (resp.needFull && !flight.sentFull) {
    state.inFlight = { ...flight, sentFull: true }
    const body = buildPushBody(flight.baseRev, flight.sessionId, clientId, flight.reason, {
      worldJson: serializeWorld(flight.world),
    })
    return { kind: 'retryFull', payload: { body, baseRev: flight.baseRev, sentFull: true } }
  }

  state.inFlight = null

  if (status < 200 || status >= 300 || !resp.ok) {
    const error = resp.error ?? `Falha ao sincronizar com MCP (HTTP ${status}).`
    const ahead = flight.remoteArrived && !state.paused ? aheadMirror(state, state.uiRev) : null
    if (ahead) {
      return { kind: 'applyMirror', ...ahead, conflict: false, error }
    }
    return { kind: 'error', error, flushNext: Boolean(state.queuedPush && !state.paused) }
  }

  const respSession = resp.sessionId ?? null
  const sessionChanged = state.sessionId !== null && respSession !== null && respSession !== state.sessionId

  if (sessionChanged) {
    state.sessionId = respSession
    state.uiRev = resp.rev
    state.mirror = { rev: resp.rev, obj: toSerializable(flight.world), event: null }
    state.lastPushedWorld = flight.world
  } else {
    if (state.sessionId === null && respSession !== null) state.sessionId = respSession
    // Edge case 5: never let uiRev or mirror.rev regress within the same session.
    state.uiRev = Math.max(state.uiRev, resp.rev)
    state.lastPushedWorld = flight.world
    if (resp.rev > state.mirror.rev) {
      state.mirror = { rev: resp.rev, obj: toSerializable(flight.world), event: null }
    }
  }

  // Edge case 1: if the server moved ahead of our push while POST was in flight, apply the mirror to UI.
  const ahead = !state.paused && !state.queuedPush ? aheadMirror(state, resp.rev) : null
  if (ahead) {
    return { kind: 'applyMirror', ...ahead, conflict: resp.conflict }
  }

  return { kind: 'ok', conflict: resp.conflict, flushNext: Boolean(state.queuedPush && !state.paused) }
}

/**
 * O usuário trocou a árvore em tela (`local`) por outra. Com raiz nova, o servidor descarta a antiga sozinho (null). Com a
 * mesma raiz ele guarda mapa a mapa, então os que saíram têm de ser excluídos lá, ou voltariam no próximo `tree`.
 */
export function planTreeReplace(states: ReadonlyMap<string, LiveSyncState>, local: SubmapTree): string[] | null {
  if ((states.get(local.rootId)?.mirror.rev ?? -1) < 0) return null
  return [...states.keys()].filter((id) => !Object.hasOwn(local.nodes, id))
}

export type TreePlan =
  | { kind: 'upload' }
  /** `ask`: the local tree would be lost unasked, so hand edits need the user's consent first. */
  | { kind: 'adopt'; ask: boolean }
  | { kind: 'wait' }
  /** `restore` (parents first): deleted on the server but kept here; `kept`: the ones among them with unsent edits. */
  | { kind: 'merge'; pull: LiveMapInfo[]; push: string[]; remove: string[]; redelete: string[]; restore: string[]; kept: string[] }

/** Decides what a `tree` event means for this tab. `states` holds one sync state per map; `deleted`, maps removed here. */
export function planTreeSync(
  states: ReadonlyMap<string, LiveSyncState>,
  local: SubmapTree,
  deleted: ReadonlySet<string>,
  ev: LiveTreeEvent,
): TreePlan {
  const root = ev.maps[0]
  if (!root) return { kind: 'upload' }
  const rootState = states.get(local.rootId)
  const confirmedRoot = !!rootState && rootState.mirror.rev >= 0
  // The server never had this root (failed or pending upload): it may be the only copy of the user's map.
  const ask = ev.reason === 'sync' || !confirmedRoot
  if (root.id !== local.rootId) {
    // Our own replacement is still on its way: this event is about the old tree.
    const uploading = !!(rootState?.queuedPush || rootState?.inFlight)
    return ev.reason !== 'sync' && !confirmedRoot && uploading ? { kind: 'wait' } : { kind: 'adopt', ask }
  }
  if (!rootState) return { kind: 'adopt', ask }

  const server = new Set(ev.maps.map((m) => m.id))
  const confirmed = (id: string) => (states.get(id)?.mirror.rev ?? -1) >= 0
  const push =
    ev.reason === 'sync'
      ? Object.values(local.nodes)
          .filter((n) => !deleted.has(n.id) && !(confirmed(n.id) && !server.has(n.id)))
          .filter((n) => !confirmed(n.id) || n.world !== states.get(n.id)!.lastPushedWorld)
          .map((n) => n.id)
      : []
  const pull = ev.maps.filter((m) => {
    const s = states.get(m.id)
    if (deleted.has(m.id) || push.includes(m.id) || s?.inFlight) return false
    return !Object.hasOwn(local.nodes, m.id) || !s || m.rev > s.mirror.rev
  })
  // An event older than the map's confirmation must not remove a child that was just created.
  const gone = new Set(
    Object.keys(local.nodes).filter(
      (id) => id !== local.rootId && !server.has(id) && confirmed(id) && ev.rev >= states.get(id)!.mirror.rev,
    ),
  )
  // A map deleted elsewhere while holding unsent edits here is kept, with the ancestors it needs to be sent back.
  const unsent = (id: string) => {
    const s = states.get(id)
    return !confirmed(id) || !!s!.queuedPush || !!s!.inFlight || local.nodes[id].world !== s!.lastPushedWorld
  }
  const restore = new Set<string>()
  const kept: string[] = []
  for (const node of Object.values(local.nodes)) {
    if (server.has(node.id) || deleted.has(node.id) || !unsent(node.id)) continue
    const chain: string[] = []
    for (let id: string | null = node.id; id && !server.has(id) && local.nodes[id]; id = local.nodes[id].parentId) chain.push(id)
    if (!chain.some((id) => gone.has(id))) continue
    for (const id of chain) restore.add(id)
    kept.push(node.id)
  }
  const redelete = ev.maps.filter((m) => deleted.has(m.id)).map((m) => m.id)
  return {
    kind: 'merge',
    pull,
    push: push.filter((id) => !restore.has(id)),
    remove: [...gone].filter((id) => !restore.has(id)),
    redelete,
    restore: Object.keys(local.nodes).filter((id) => restore.has(id)),
    kept,
  }
}
