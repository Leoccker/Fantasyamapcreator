// In-memory editing session for the MCP server: active World, undo/redo history, revision tracking, and safe path resolution.
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { createHistory } from '../core/history'
import type { CropRect } from '../core/kingdoms'
import { reuseUnchangedWorldData, type LiveHighlight, type LiveMapInfo } from '../core/liveProtocol'
import {
  createSubmapTree,
  insertChild,
  matchesWorldIdentity,
  newMapId,
  removeSubmapNode,
  setNodeWorld,
  type SubmapTree,
} from '../core/submapTree'
import { parseWorldObject, toSerializable, type World } from '../core/world'

export interface SessionStatus {
  hasWorld: boolean
  mapId: string | null
  filePath: string | null
  canUndo: boolean
  canRedo: boolean
}

export interface SessionEditMeta {
  reason?: string
  source?: 'mcp' | 'browser'
  clientId?: string
  highlights?: LiveHighlight[]
}

export interface SessionExternalMeta extends SessionEditMeta {
  /** Mapa de destino; ausente = aba antiga, que sempre mostra o mapa do agente. */
  mapId?: string
  /** Onde inserir um mapa que o servidor ainda não conhece; parentId null = nova raiz. */
  node?: { parentId: string | null; crop?: CropRect }
}

export interface SessionChangeEvent {
  rev: number
  mapId: string
  world: World
  source: 'mcp' | 'browser'
  clientId?: string
  reason: string
  highlights?: LiveHighlight[]
  /** Base do delta deste mapa; null = enviar o mundo inteiro. */
  prev: { rev: number; world: World } | null
  /** A estrutura da árvore ou o mapa do agente mudou. */
  tree: boolean
  /** O mapa do agente passou a ter outra malha. */
  replaced: boolean
}

/** Sessão em JSON, para sobreviver a um reinício do servidor hospedado. */
export interface SessionSnapshot {
  id: string
  revision: number
  activeId: string | null
  displaced: string | null
  /** Pais antes dos filhos. */
  maps: { id: string; parentId: string | null; crop?: CropRect; edited: boolean; rev: number; world: unknown }[]
}

/** Motivos com que uma aba sem `mapId` substitui o mundo inteiro. */
export const BROWSER_REPLACE_REASONS: ReadonlySet<string> = new Set(['browser_replace', 'browser_sync', 'browser_keep'])

const MISSING_MAP = 'Este submapa não existe mais no servidor.'

export class MapSession {
  private maps: SubmapTree | null = null
  private paths = new Map<string, string>()
  private revs = new Map<string, number>()
  private revision = 0
  /** Último submapa criado pelo agente: `undo_redo` sai dele para o pai e volta. */
  private created: { id: string; undone: boolean } | null = null
  /** Aviso único para o agente quando o editor tira o mapa debaixo dele. */
  private displaced: string | null = null
  private listeners = new Set<(event: SessionChangeEvent) => void>()

  constructor(
    private readonly historyLimit = 50,
    readonly maxMaps = 50,
    readonly id: string = crypto.randomUUID(),
  ) {}

  /** Os mapas como estão agora; o desfazer fica de fora, porque guarda até `historyLimit` cópias de cada mapa. */
  snapshot(): SessionSnapshot {
    return {
      id: this.id,
      revision: this.revision,
      activeId: this.mapId,
      displaced: this.displaced,
      maps: Object.values(this.maps?.nodes ?? {}).map((n) => ({
        id: n.id,
        parentId: n.parentId,
        crop: n.crop,
        edited: n.edited,
        rev: this.nodeRev(n.id),
        world: toSerializable(n.world),
      })),
    }
  }

  /** Mantém id e revisões, então uma aba conectada continua de onde estava. */
  static restore(snap: SessionSnapshot, historyLimit?: number, maxMaps?: number): MapSession {
    const session = new MapSession(historyLimit, maxMaps, snap.id)
    session.revision = snap.revision
    session.displaced = snap.displaced
    for (const { id, parentId, crop, edited, rev, world: raw } of snap.maps) {
      const world = parseWorldObject(raw)
      const history = createHistory<World>(session.historyLimit)
      session.maps =
        session.maps && parentId !== null
          ? insertChild(session.maps, parentId, { id, world, crop, edited, history })
          : createSubmapTree(world, edited, history, id)
      session.revs.set(id, rev)
    }
    if (session.maps && snap.activeId) session.maps = { ...session.maps, activeId: snap.activeId }
    return session
  }

  get tree(): SubmapTree | null {
    return this.maps
  }

  /** Mapa em que o agente está. */
  get mapId(): string | null {
    return this.maps?.activeId ?? null
  }

  get world(): World | null {
    return this.maps ? this.maps.nodes[this.maps.activeId].world : null
  }

  get filePath(): string | null {
    return this.maps ? (this.paths.get(this.maps.activeId) ?? null) : null
  }

  get rev(): number {
    return this.revision
  }

  private node(id: string) {
    return this.maps && Object.hasOwn(this.maps.nodes, id) ? this.maps.nodes[id] : undefined
  }

  nodeRev(id: string): number {
    return this.revs.get(id) ?? -1
  }

  worldOf(id: string): World | undefined {
    return this.node(id)?.world
  }

  mapInfos(): LiveMapInfo[] {
    return Object.values(this.maps?.nodes ?? {}).map((n) => ({
      id: n.id,
      parentId: n.parentId,
      ...(n.crop ? { crop: n.crop } : {}),
      rev: this.nodeRev(n.id),
    }))
  }

  onChange(listener: (event: SessionChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Avança a revisão global e avisa os ouvintes sobre o mapa `mapId`. */
  private emit(
    mapId: string,
    world: World,
    change: Pick<SessionChangeEvent, 'prev' | 'tree' | 'replaced'>,
    meta: SessionEditMeta = {},
  ): void {
    this.revision++
    const event: SessionChangeEvent = {
      rev: this.revision,
      mapId,
      world,
      source: meta.source ?? 'mcp',
      clientId: meta.clientId,
      reason: meta.reason ?? (change.replaced ? 'replace' : 'edit'),
      highlights: meta.highlights,
      ...change,
    }
    for (const listener of this.listeners) listener(event)
  }

  requireWorld(): World {
    const message = this.displaced
    if (message) {
      this.displaced = null
      throw new Error(message)
    }
    const world = this.world
    if (!world) {
      throw new Error('Nenhum mapa ativo na sessão. Use `generate_world` para criar um mapa ou `load_world` para carregar um arquivo JSON.')
    }
    return world
  }

  private resetTree(world: World, edited: boolean, rootId: string): void {
    this.maps = createSubmapTree(world, edited, createHistory<World>(this.historyLimit), rootId)
    this.paths.clear()
    this.revs = new Map([[rootId, this.revision + 1]])
    this.created = null
    this.displaced = null
  }

  /** Novo mundo: descarta todos os submapas. */
  setWorld(world: World, filePath: string | null = null, meta?: SessionEditMeta): void {
    const rootId = newMapId()
    this.resetTree(world, false, rootId)
    if (filePath) this.paths.set(rootId, filePath)
    this.emit(rootId, world, { prev: null, tree: true, replaced: true }, meta)
  }

  setFilePath(filePath: string | null, mapId: string | null = this.mapId): void {
    if (!mapId || !this.node(mapId)) return // o mapa sumiu durante a gravação
    if (filePath) this.paths.set(mapId, filePath)
    else this.paths.delete(mapId)
  }

  assertRoom(): void {
    if (this.maps && Object.keys(this.maps.nodes).length >= this.maxMaps) {
      throw new Error(
        `Limite de ${this.maxMaps} mapas (raiz + submapas) atingido; exclua um com \`manage_submaps\` (\`action: "delete"\`) antes de criar outro.`,
      )
    }
  }

  private insert(parentId: string, id: string, world: World, crop: CropRect | undefined, edited: boolean): void {
    this.assertRoom()
    this.maps = insertChild(this.maps!, parentId, { id, world, crop, edited, history: createHistory<World>(this.historyLimit) })
    this.revs.set(id, this.revision + 1)
  }

  /** Cria um filho do mapa do agente e leva o agente para ele. */
  addSubmap(world: World, crop: CropRect | undefined, meta?: SessionEditMeta): string {
    this.requireWorld()
    const id = newMapId()
    this.insert(this.mapId!, id, world, crop, false)
    this.maps = { ...this.maps!, activeId: id }
    this.created = { id, undone: false }
    this.emit(id, world, { prev: null, tree: true, replaced: true }, { reason: 'create_submap', ...meta })
    return id
  }

  private moveTo(id: string, meta: SessionEditMeta): void {
    this.maps = { ...this.maps!, activeId: id }
    this.emit(id, this.maps.nodes[id].world, { prev: null, tree: true, replaced: true }, meta)
  }

  openMap(id: string): void {
    if (!this.node(id)) throw new Error(MISSING_MAP)
    this.created = null
    this.displaced = null
    if (id !== this.mapId) this.moveTo(id, { reason: 'open_submap' })
  }

  /** Remove o submapa e os descendentes; se o agente estava dentro, ele volta ao pai. */
  deleteMap(id: string, meta: SessionEditMeta = {}): void {
    const target = this.node(id)
    if (!target) throw new Error(MISSING_MAP)
    if (target.parentId === null) throw new Error('O mapa raiz não pode ser excluído.')
    const before = this.maps!.nodes[this.maps!.activeId]
    this.maps = removeSubmapNode(this.maps!, id)
    for (const mapId of [...this.revs.keys()]) {
      if (this.node(mapId)) continue
      this.revs.delete(mapId)
      this.paths.delete(mapId)
    }
    if (this.created && !this.node(this.created.id)) this.created = null
    const moved = this.mapId !== before.id
    const current = this.maps.nodes[this.maps.activeId]
    if (moved && meta.source === 'browser') {
      this.displaced = `O mapa “${before.label}” foi excluído no editor; você está agora em “${current.label}”. Confira com \`manage_submaps\` e repita.`
    }
    // Sem deslocar o agente, o evento leva o id excluído: abas antigas (só o mapa do agente) o ignoram.
    this.emit(
      moved ? current.id : id,
      moved ? current.world : target.world,
      { prev: null, tree: true, replaced: moved },
      { reason: 'delete_submap', ...meta },
    )
  }

  private commit(mapId: string, next: World, edited: boolean | undefined, meta: SessionEditMeta): void {
    const prev = { rev: this.nodeRev(mapId), world: this.maps!.nodes[mapId].world }
    this.maps = setNodeWorld(this.maps!, mapId, next, edited)
    this.revs.set(mapId, this.revision + 1)
    this.emit(mapId, next, { prev, tree: false, replaced: mapId === this.mapId && next.points !== prev.world.points }, meta)
  }

  edit(fn: (world: World) => World, meta: SessionEditMeta & { mapId?: string } = {}): { world: World; changed: boolean } {
    const mapId = meta.mapId ?? (this.requireWorld(), this.mapId!)
    const node = this.node(mapId)
    if (!node) throw new Error(MISSING_MAP)
    const prev = node.world
    const next = fn(prev)
    if (next === prev) return { world: prev, changed: false }
    if (this.created?.undone) this.created = null
    node.history.push(prev)
    this.commit(mapId, next, undefined, meta)
    return { world: next, changed: true }
  }

  /**
   * Applies an external World update (e.g. from the live-preview browser editor).
   * Preserves undo history when editing the same map topology; replaces history when the map itself changed.
   */
  applyExternal(world: World, meta: SessionExternalMeta = {}): { world: World; rev: number; replaced: boolean } {
    const info: SessionExternalMeta = { ...meta, source: 'browser', reason: meta.reason ?? 'browser_edit' }
    let mapId = meta.mapId
    if (mapId === undefined && this.world && !BROWSER_REPLACE_REASONS.has(info.reason!) && matchesWorldIdentity(world, this.world)) {
      mapId = this.mapId!
    }
    const node = mapId === undefined ? undefined : this.node(mapId)

    if (node) {
      const merged = reuseUnchangedWorldData(node.world, world)
      const replaced = merged.points !== node.world.points
      if (replaced) node.history.clear()
      else node.history.push(node.world)
      this.commit(node.id, merged, true, info)
      return { world: merged, rev: this.revision, replaced }
    }

    const parentId = meta.node?.parentId
    if (mapId !== undefined && parentId !== null) {
      if (parentId === undefined || !this.node(parentId)) throw new Error(MISSING_MAP)
      this.insert(parentId, mapId, world, meta.node!.crop, true)
      this.emit(mapId, world, { prev: null, tree: true, replaced: false }, info)
      return { world, rev: this.revision, replaced: false }
    }

    const before = this.maps?.nodes[this.maps.activeId]
    const merged = reuseUnchangedWorldData(before?.world ?? null, world)
    const rootId = mapId ?? newMapId()
    this.resetTree(merged, true, rootId)
    if (before && (before.parentId !== null || !matchesWorldIdentity(before.world, merged))) {
      this.displaced = `O mapa “${before.label}” foi substituído no editor; você está agora em “${this.maps!.nodes[rootId].label}”. Confira com \`manage_submaps\` e repita.`
    }
    this.emit(rootId, merged, { prev: null, tree: true, replaced: true }, info)
    return { world: merged, rev: this.revision, replaced: true }
  }

  /** O agente está no submapa recém-criado e pode voltar ao pai. */
  private canLeaveCreated(): boolean {
    return !!this.created && !this.created.undone && this.created.id === this.mapId
  }

  private canReenterCreated(): boolean {
    return !!this.created?.undone && this.node(this.created.id)?.parentId === this.mapId
  }

  private step(direction: 'undo' | 'redo', meta?: SessionEditMeta): boolean {
    const node = this.maps!.nodes[this.maps!.activeId]
    const restored = node.history[direction](node.world)
    if (restored) this.commit(node.id, restored, undefined, { reason: direction, ...meta })
    return restored !== null
  }

  undo(meta?: SessionEditMeta): { world: World; changed: boolean } {
    this.requireWorld()
    let changed = this.step('undo', meta)
    if (!changed && this.canLeaveCreated()) {
      this.created!.undone = true
      this.moveTo(this.maps!.nodes[this.created!.id].parentId!, { reason: 'undo', ...meta })
      changed = true
    }
    return { world: this.world!, changed }
  }

  redo(meta?: SessionEditMeta): { world: World; changed: boolean } {
    this.requireWorld()
    let changed = true
    if (this.canReenterCreated()) {
      this.created!.undone = false
      this.moveTo(this.created!.id, { reason: 'redo', ...meta })
    } else {
      changed = this.step('redo', meta)
    }
    return { world: this.world!, changed }
  }

  status(): SessionStatus {
    const history = this.maps?.nodes[this.maps.activeId].history
    return {
      hasWorld: this.maps !== null,
      mapId: this.mapId,
      filePath: this.filePath,
      canUndo: !!history?.canUndo() || this.canLeaveCreated(),
      canRedo: !!history?.canRedo() || this.canReenterCreated(),
    }
  }
}

/**
 * Resolves a file path safely. When `rootDir` (e.g. MAP_MCP_WORKDIR) is set, relative paths are anchored to it
 * and any path escaping `rootDir` is rejected.
 */
export function resolveSafePath(inputPath: string, rootDir?: string): string {
  const trimmed = inputPath.trim()
  if (!trimmed) throw new Error('Caminho de arquivo vazio.')
  const expanded = trimmed.replace(/^~(?=$|[\\/])/, os.homedir())
  if (!rootDir) return path.resolve(expanded)
  const base = path.resolve(rootDir)
  const resolved = path.resolve(base, expanded)
  const rel = path.relative(base, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Caminho "${inputPath}" fora do diretório permitido (${base}).`)
  }
  return resolved
}
