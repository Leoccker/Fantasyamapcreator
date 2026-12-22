import { describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addMarker } from '../core/items'
import { MapSession, type SessionChangeEvent } from './session'

const make = (seed: string) => generate({ seed, width: 600, height: 375, cellCount: 1000, continents: 1, waterPct: 45, kingdoms: 1 })
const parent = make('sess-parent')
const child = make('sess-child')
const crop = { minX: 10, minY: 10, maxX: 200, maxY: 150 }
const mark = (session: MapSession) => session.edit((w) => addMarker(w, 'city', 100, 100)[0])

function setup(maxMaps?: number) {
  const session = new MapSession(10, maxMaps)
  session.setWorld(parent, '/tmp/parent.json')
  return { session, rootId: session.mapId! }
}

describe('MapSession submaps', () => {
  it('keeps filePath and undo history per map', () => {
    const { session, rootId } = setup()
    mark(session)
    const editedParent = session.world
    const childId = session.addSubmap(child, crop)
    expect(session.filePath).toBeNull()
    session.setFilePath('/tmp/child.json')
    mark(session)
    session.openMap(rootId)
    expect(session.filePath).toBe('/tmp/parent.json')
    expect(session.undo().world).toBe(parent)
    expect(session.redo().world).toBe(editedParent)
    session.openMap(childId)
    expect(session.filePath).toBe('/tmp/child.json')
    expect(session.undo().world).toBe(child)
    // openMap encerrou o passo "created": não há mais como sair pelo undo.
    expect(session.status().canUndo).toBe(false)
  })

  it('undoes a fresh submap back to the parent and redoes into it', () => {
    const { session, rootId } = setup()
    const childId = session.addSubmap(child, crop)
    expect(session.status().canUndo).toBe(true)
    expect(session.undo()).toEqual({ world: parent, changed: true })
    expect(session.mapId).toBe(rootId)
    expect(session.worldOf(childId)).toBe(child)
    expect(session.status()).toMatchObject({ canUndo: false, canRedo: true })
    expect(session.redo().world).toBe(child)
    expect(session.mapId).toBe(childId)
    session.undo()
    mark(session)
    expect(session.status().canRedo).toBe(false)
  })

  it('applies browser edits to their own map without moving the agent', () => {
    const { session, rootId } = setup()
    const childId = session.addSubmap(child, crop)
    const rootRev = session.nodeRev(rootId)
    session.applyExternal(addMarker(parent, 'city', 50, 50)[0], { mapId: rootId })
    expect(session.mapId).toBe(childId)
    expect(session.world).toBe(child)
    expect(session.nodeRev(rootId)).toBeGreaterThan(rootRev)
    expect(session.tree!.nodes[rootId].edited).toBe(true)
    session.applyExternal(make('sess-tab'), { mapId: 'map-tab', node: { parentId: rootId, crop } })
    expect(session.mapId).toBe(childId)
    expect(session.mapInfos().map((m) => m.id)).toEqual([rootId, childId, 'map-tab'])
    expect(() => session.applyExternal(child, { mapId: 'map-gone' })).toThrow('não existe mais')
    expect(() => session.applyExternal(child, { mapId: 'map-x', node: { parentId: 'map-gone' } })).toThrow('não existe mais')
  })

  it('enforces the map limit for agent and browser', () => {
    const { session, rootId } = setup(2)
    session.addSubmap(child, crop)
    expect(() => session.addSubmap(child, crop)).toThrow('Limite de 2 mapas')
    expect(() => session.applyExternal(child, { mapId: 'map-x', node: { parentId: rootId } })).toThrow('Limite de 2 mapas')
  })

  it('warns the agent once when the browser deletes its map', () => {
    const { session, rootId } = setup()
    const childId = session.addSubmap(child, crop)
    const events: SessionChangeEvent[] = []
    session.onChange((e) => events.push(e))
    expect(() => session.deleteMap(rootId)).toThrow('raiz')
    session.deleteMap(childId, { source: 'browser' })
    expect(events.at(-1)).toMatchObject({ mapId: rootId, tree: true, replaced: true })
    expect(() => session.requireWorld()).toThrow('foi excluído no editor')
    expect(session.requireWorld()).toBe(parent)
    expect(session.status().canRedo).toBe(false)
  })

  it('warns the agent once when the browser replaces the world', () => {
    const { session } = setup()
    session.applyExternal(make('sess-other'), { reason: 'browser_replace' })
    expect(() => session.requireWorld()).toThrow('foi substituído no editor')
    expect(session.requireWorld().seed).toBe('sess-other')
    expect(session.filePath).toBeNull()
  })
})
