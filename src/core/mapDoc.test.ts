import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { createHistory } from './history'
import { MAX_DOC_MAPS, parseMapDoc, toMapDoc, type MapDoc } from './mapDoc'
import { createSubmapTree, insertChild } from './submapTree'
import { serializeWorld } from './world'

const world = generate({ seed: 'doc', width: 1000, height: 625, continents: 1, waterPct: 45, cellCount: 1000, kingdoms: 1 })
const crop = { minX: 10, minY: 10, maxX: 200, maxY: 150 }
const tree = () => {
  const root = createSubmapTree(world, true, createHistory(), 'map-root')
  const child = insertChild(root, 'map-root', { id: 'map-child', world, crop })
  return { ...insertChild(child, 'map-child', { id: 'map-grand', world, crop, edited: true }), activeId: 'map-child' }
}
const doc = (): MapDoc => JSON.parse(JSON.stringify(toMapDoc(tree())))

describe('mapDoc', () => {
  it('keeps the whole tree through JSON', () => {
    const t = parseMapDoc(doc())
    expect([t.rootId, t.activeId]).toEqual(['map-root', 'map-child'])
    expect(Object.values(t.nodes).map((n) => [n.id, n.parentId, n.crop, n.edited])).toEqual([
      ['map-root', null, undefined, true],
      ['map-child', 'map-root', crop, false],
      ['map-grand', 'map-child', crop, true],
    ])
    expect(JSON.parse(serializeWorld(t.nodes['map-grand'].world))).toEqual(JSON.parse(serializeWorld(world)))
  })

  it.each<[string, (d: any) => unknown]>([
    ['another format', (d) => (d.format = 2)],
    ['no maps', (d) => (d.maps = [])],
    ['too many maps', (d) => (d.maps = Array(MAX_DOC_MAPS + 1).fill(d.maps[0]))],
    ['a child before its parent', (d) => d.maps.splice(1, 2, d.maps[2], d.maps[1])],
    ['a repeated id', (d) => (d.maps[2].id = 'map-child')],
    ['two roots', (d) => (d.maps[1].parentId = null)],
    ['a root with a parent', (d) => (d.maps[0].parentId = 'map-x')],
    ['an id that is not a map id', (d) => (d.maps[1].id = '__proto__')],
    ['a crop with no area', (d) => (d.maps[1].crop.maxX = 10)],
    ['a crop that is not numeric', (d) => (d.maps[1].crop.minX = null)],
    ['an unknown active map', (d) => (d.activeId = 'toString')],
    ['edited that is not a boolean', (d) => (d.maps[0].edited = 1)],
    ['a version 1 world', (d) => (d.maps[0].world.version = 1)],
    ['a broken world', (d) => (d.maps[1].world.width = 'x')],
  ])('refuses %s', (_name, spoil) => {
    const d = doc()
    spoil(d)
    expect(() => parseMapDoc(d)).toThrow()
  })
})
