import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { addLabel, addMarker } from './items'
import { changedWorldKeys, type LiveWorldEvent } from './liveProtocol'
import {
  applyDeltaToObject,
  applyRemoteEvent,
  beginPush,
  completePush,
  createLiveSyncState,
  discardQueued,
  markApplied,
  pauseSync,
  queuePush,
  resumeSync,
} from './liveSyncState'
import { patchSettings } from './settings'
import { parseWorldObject, serializeWorld, serializeWorldKeys, toSerializable, type World } from './world'

const BASE_WORLD = generate({
  seed: 'sync-state',
  width: 800,
  height: 500,
  continents: 2,
  waterPct: 55,
  cellCount: 1000,
  kingdoms: 2,
})

function fullEvent(world: World, rev: number, overrides: Partial<LiveWorldEvent> = {}): LiveWorldEvent {
  return {
    rev,
    baseRev: null,
    sessionId: 'sess-1',
    source: 'mcp',
    reason: 'sync',
    replaced: true,
    worldJson: serializeWorld(world),
    ...overrides,
  }
}

function deltaEvent(prev: World, next: World, rev: number, baseRev: number, overrides: Partial<LiveWorldEvent> = {}): LiveWorldEvent {
  return {
    rev,
    baseRev,
    sessionId: 'sess-1',
    source: 'mcp',
    reason: 'manage_markers',
    replaced: false,
    worldJson: null,
    delta: { set: serializeWorldKeys(next, changedWorldKeys(prev, next)) },
    ...overrides,
  }
}

describe('liveSyncState', () => {
  it('Edge case 1: buffers remote events while POST is in flight, applies mirror if mirror.rev > resp.rev or POST fails', () => {
    const state = createLiveSyncState()
    const initRes = applyRemoteEvent(state, fullEvent(BASE_WORLD, 1), 'tab-1')
    expect(initRes.kind).toBe('apply')
    markApplied(state, 1, BASE_WORLD)

    // User edits locally and begins POST (rev 1 -> expecting rev 2)
    const [localW] = addMarker(BASE_WORLD, 'city', 200, 150)
    expect(queuePush(state, localW, 'browser_edit')).toBe(true)
    const push = beginPush(state, 'tab-1')
    expect(push?.sentFull).toBe(false)
    expect(push?.baseRev).toBe(1)

    // While POST is in flight, MCP updates rev 2 (our echo) and rev 3 (remote edit)
    const [mcpAfterLocal] = addLabel(localW, 300, 200)
    expect(applyRemoteEvent(state, deltaEvent(BASE_WORLD, localW, 2, 1, { source: 'browser', clientId: 'tab-1' }), 'tab-1')).toEqual({
      kind: 'ignore',
    })
    expect(applyRemoteEvent(state, deltaEvent(localW, mcpAfterLocal, 3, 2, { reason: 'manage_labels' }), 'tab-1')).toEqual({
      kind: 'ignore',
    })
    expect(state.mirror.rev).toBe(3)
    expect(state.uiRev).toBe(1)

    // POST finishes with resp.rev = 2, while mirror.rev = 3 > 2 -> applyMirror!
    const done = completePush(state, 'tab-1', { status: 200, response: { ok: true, rev: 2, conflict: false, sessionId: 'sess-1' } })
    expect(done.kind).toBe('applyMirror')
    if (done.kind === 'applyMirror') {
      expect(done.event.rev).toBe(3)
      expect(parseWorldObject(done.worldObj)).toEqual(mcpAfterLocal)
      markApplied(state, 3, mcpAfterLocal)
    }

    // Now test POST failure while a remote event arrived in flight
    const [localW2] = addMarker(mcpAfterLocal, 'port', 250, 180)
    queuePush(state, localW2, 'browser_edit')
    beginPush(state, 'tab-1')

    const [remoteW4] = addLabel(mcpAfterLocal, 400, 250)
    expect(applyRemoteEvent(state, deltaEvent(mcpAfterLocal, remoteW4, 4, 3, { reason: 'manage_labels' }), 'tab-1')).toEqual({
      kind: 'ignore',
    })

    const failed = completePush(state, 'tab-1', { networkError: 'Falha de rede' })
    expect(failed.kind).toBe('applyMirror')
    if (failed.kind === 'applyMirror') {
      expect(failed.error).toBe('Falha de rede')
      expect(failed.event.rev).toBe(4)
      expect(parseWorldObject(failed.worldObj)).toEqual(remoteW4)
    }
  })

  it('Edge case 2: does not advance uiRev until markApplied is called (cancelled ConfirmDiscard stays consistent)', () => {
    const state = createLiveSyncState()
    const res = applyRemoteEvent(state, fullEvent(BASE_WORLD, 3, { reason: 'sync' }), 'tab-1')
    expect(res.kind).toBe('apply')

    // UI shows ConfirmDiscard and pauses sync instead of applying immediately
    expect(state.mirror.rev).toBe(3)
    expect(state.uiRev).toBe(0)
    expect(state.lastPushedWorld).toBeNull()
    pauseSync(state)

    // User cancels ConfirmDiscard: UI never calls markApplied(3) and keeps local map
    const [localEdited] = addMarker(BASE_WORLD, 'castle', 120, 120)
    expect(queuePush(state, localEdited, 'browser_keep')).toBe(false)
    expect(resumeSync(state)).toEqual({ action: 'push' })

    // Push uses baseRev = 0 (not 3!) and sends full worldJson since lastPushedWorld is null
    const push = beginPush(state, 'tab-1')
    expect(push?.baseRev).toBe(0)
    expect(push?.sentFull).toBe(true)
    expect(push?.body.worldJson).toBeTruthy()
    expect(push?.body.reason).toBe('browser_keep')
  })

  it('Edge case 3: treats worldJson === null as empty server only when !ev.delta, otherwise applies delta', () => {
    const state = createLiveSyncState()
    const emptyRes = applyRemoteEvent(
      state,
      { rev: 0, baseRev: null, sessionId: 'sess-1', source: 'mcp', reason: 'sync', replaced: true, worldJson: null },
      'tab-1',
    )
    expect(emptyRes).toEqual({ kind: 'serverEmpty', rev: 0 })

    // Load rev 1
    applyRemoteEvent(state, fullEvent(BASE_WORLD, 1), 'tab-1')
    markApplied(state, 1, BASE_WORLD)

    // Delta event has worldJson: null + delta -> applied, NOT serverEmpty
    const [w2] = addMarker(BASE_WORLD, 'city', 150, 150)
    const deltaRes = applyRemoteEvent(state, deltaEvent(BASE_WORLD, w2, 2, 1), 'tab-1')
    expect(deltaRes.kind).toBe('apply')
    if (deltaRes.kind === 'apply') {
      expect(parseWorldObject(deltaRes.worldObj)).toEqual(w2)
    }
  })

  it('Edge case 4: chains multiple deltas while paused; applies consolidated mirror on resume or pushes with baseRev = uiRev', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(BASE_WORLD, 1), 'tab-1')
    markApplied(state, 1, BASE_WORLD)

    pauseSync(state)
    const [w2] = addMarker(BASE_WORLD, 'city', 100, 100)
    const [w3] = addLabel(w2, 200, 200)
    const w4 = patchSettings(w3, { title: 'Terras Pausadas' })

    expect(applyRemoteEvent(state, deltaEvent(BASE_WORLD, w2, 2, 1), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })
    expect(applyRemoteEvent(state, deltaEvent(w2, w3, 3, 2, { reason: 'manage_labels' }), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 2 })
    expect(applyRemoteEvent(state, deltaEvent(w3, w4, 4, 3, { reason: 'update_settings' }), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 3 })
    expect(state.uiRev).toBe(1)
    expect(state.mirror.rev).toBe(4)

    // Resume without local edit -> single consolidated apply containing all 3 deltas
    const resumed = resumeSync(state)
    expect(resumed.action).toBe('apply')
    if (resumed.action === 'apply') {
      expect(resumed.event.rev).toBe(4)
      expect(parseWorldObject(resumed.worldObj)).toEqual(w4)
      markApplied(state, 4, w4)
    }
    expect(state.pendingCount).toBe(0)

    // Now pause again, receive delta rev 5, AND make a local edit -> local edit wins with baseRev = 4
    pauseSync(state)
    const [w5] = addMarker(w4, 'port', 250, 200)
    expect(applyRemoteEvent(state, deltaEvent(w4, w5, 5, 4), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })

    const [localW] = addLabel(w4, 310, 190)
    expect(queuePush(state, localW, 'browser_edit')).toBe(false)
    expect(resumeSync(state)).toEqual({ action: 'push' })
    expect(state.uiRev).toBe(4)

    const push = beginPush(state, 'tab-1')
    expect(push?.baseRev).toBe(4)
  })

  it('Edge case 5: ignores rev regressions within the same sessionId and never regresses rev on POST completion', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(BASE_WORLD, 5), 'tab-1')
    markApplied(state, 5, BASE_WORLD)

    expect(applyRemoteEvent(state, fullEvent(BASE_WORLD, 5, { reason: 'manage_markers' }), 'tab-1')).toEqual({ kind: 'ignore' })
    expect(applyRemoteEvent(state, fullEvent(BASE_WORLD, 3, { reason: 'manage_markers' }), 'tab-1')).toEqual({ kind: 'ignore' })
    expect(state.mirror.rev).toBe(5)
    expect(state.uiRev).toBe(5)

    // Even if POST somehow returned an older rev in the same session, uiRev & mirror.rev do not regress
    const [w6] = addMarker(BASE_WORLD, 'village', 180, 180)
    queuePush(state, w6, 'browser_edit')
    beginPush(state, 'tab-1')
    completePush(state, 'tab-1', { status: 200, response: { ok: true, rev: 4, conflict: false, sessionId: 'sess-1' } })
    expect(state.uiRev).toBe(5)
    expect(state.mirror.rev).toBe(5)
  })

  it('Edge case 6: returns needFull when baseRev diverges or sessionId changes on a delta, then accepts resync', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(BASE_WORLD, 2), 'tab-1')
    markApplied(state, 2, BASE_WORLD)

    // baseRev mismatch (server at rev 4 with baseRev 3, mirror is at rev 2)
    const [w4] = addMarker(BASE_WORLD, 'city', 110, 110)
    expect(applyRemoteEvent(state, deltaEvent(BASE_WORLD, w4, 4, 3), 'tab-1')).toEqual({ kind: 'needFull' })

    // Client fetches GET /world (reason: 'resync') -> applies cleanly without sync confirmation
    const resyncRes = applyRemoteEvent(state, fullEvent(w4, 4, { reason: 'resync', replaced: false }), 'tab-1')
    expect(resyncRes.kind).toBe('apply')
    if (resyncRes.kind === 'apply') {
      expect(resyncRes.event.reason).toBe('resync')
      markApplied(state, 4, w4)
    }

    // sessionId changes on a delta -> returns needFull and resets old session state
    const [wNew] = addMarker(BASE_WORLD, 'ruin', 320, 210)
    expect(applyRemoteEvent(state, deltaEvent(BASE_WORLD, wNew, 2, 1, { sessionId: 'sess-2' }), 'tab-1')).toEqual({
      kind: 'needFull',
    })
    expect(state.sessionId).toBe('sess-2')
    expect(state.mirror.obj).toBeNull()

    // GET /world resync for sess-2 rev 2 applies cleanly even though rev 2 < old sess-1 rev 4
    const resync2 = applyRemoteEvent(state, fullEvent(wNew, 2, { sessionId: 'sess-2', reason: 'resync', replaced: false }), 'tab-1')
    expect(resync2.kind).toBe('apply')
    if (resync2.kind === 'apply') {
      expect(parseWorldObject(resync2.worldObj)).toEqual(wNew)
    }
  })

  it('Edge case 7: builds delta pushes when topology is unchanged, sends full on browser_sync/forceFull/topology change, and retries 409 needFull with the SAME baseRev', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(BASE_WORLD, 2), 'tab-1')
    markApplied(state, 2, BASE_WORLD)

    // Incremental edit -> delta push
    const [w3] = addMarker(BASE_WORLD, 'castle', 210, 140)
    queuePush(state, w3, 'browser_edit')
    const deltaPush = beginPush(state, 'tab-1')
    expect(deltaPush?.sentFull).toBe(false)
    expect(deltaPush?.baseRev).toBe(2)
    expect(deltaPush?.body.worldJson).toBeUndefined()
    expect(Object.keys(deltaPush!.body.delta!.set).sort()).toEqual(['markers', 'nextId'])

    // Server responds 409 needFull -> retryFull with worldJson and the EXACT SAME baseRev (2)
    const retry = completePush(state, 'tab-1', {
      status: 409,
      response: { ok: false, rev: 5, conflict: true, needFull: true, sessionId: 'sess-1', error: 'stale' },
    })
    expect(retry.kind).toBe('retryFull')
    if (retry.kind === 'retryFull') {
      expect(retry.payload.sentFull).toBe(true)
      expect(retry.payload.baseRev).toBe(2)
      expect(retry.payload.body.baseRev).toBe(2)
      expect(retry.payload.body.worldJson).toBeTruthy()
      expect(retry.payload.body.delta).toBeUndefined()
    }

    // Retry succeeds with conflict: true
    const finalRes = completePush(state, 'tab-1', {
      status: 200,
      response: { ok: true, rev: 6, conflict: true, sessionId: 'sess-1' },
    })
    expect(finalRes).toEqual({ kind: 'ok', conflict: true, flushNext: false })
    expect(state.uiRev).toBe(6)

    // browser_sync always sends full even if lastPushedWorld matches topology
    queuePush(state, w3, 'browser_sync')
    const syncPush = beginPush(state, 'tab-1')
    expect(syncPush?.sentFull).toBe(true)
    expect(syncPush?.body.worldJson).toBeTruthy()
    completePush(state, 'tab-1', { status: 200, response: { ok: true, rev: 7, conflict: false, sessionId: 'sess-1' } })

    // Topology change (new points reference) always sends full
    const newMap = generate({ seed: 'different-map', width: 800, height: 500, continents: 2, waterPct: 55, cellCount: 1000, kingdoms: 1 })
    queuePush(state, newMap, 'browser_replace')
    const replacePush = beginPush(state, 'tab-1')
    expect(replacePush?.sentFull).toBe(true)
    expect(replacePush?.body.worldJson).toBeTruthy()
  })

  it('enforces WORLD_KEYS allowlist against __proto__, constructor, prototype, and unknown keys', () => {
    const baseObj = toSerializable(BASE_WORLD)
    const maliciousSet = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"injected":"evil","nextId":999}',
    ) as Record<string, unknown>

    const result = applyDeltaToObject(baseObj, { set: maliciousSet })
    expect(result.nextId).toBe(999)
    expect(Object.hasOwn(result, 'injected')).toBe(false)
    expect(Object.hasOwn(result, '__proto__')).toBe(false)
    expect(Object.hasOwn(result, 'constructor')).toBe(false)
    expect(Object.hasOwn(result, 'prototype')).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('discardQueued prevents discarded local edits made during ConfirmDiscard pause from overwriting the MCP map on resume', () => {
    const state = createLiveSyncState()
    const syncRes = applyRemoteEvent(state, fullEvent(BASE_WORLD, 3, { reason: 'sync', replaced: true }), 'tab-1')
    expect(syncRes.kind).toBe('apply')

    // ConfirmDiscard opens and pauses sync; user makes another edit while banner is visible
    pauseSync(state)
    const [localEdit] = addMarker(BASE_WORLD, 'city', 150, 150)
    expect(queuePush(state, localEdit, 'browser_edit')).toBe(false)

    // User confirms discarding local edits -> apply remote, discardQueued, resume must NOT push localEdit
    markApplied(state, 3, BASE_WORLD)
    discardQueued(state)
    expect(resumeSync(state)).toEqual({ action: 'none' })
    expect(beginPush(state, 'tab-1')).toBeNull()
  })
})
