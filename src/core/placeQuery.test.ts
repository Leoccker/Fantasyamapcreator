import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { addIcon, addLabel, addMarker, patchItem, stateAt } from './items'
import { foldText, queryPlaces } from './placeQuery'
import type { World } from './world'

// Minimal valid 1x1 PNG data URL (passes isIconSrc magic-byte validation).
const SAMPLE_PNG_SRC =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function makeTestWorld(): World {
  return generate({
    seed: 'place-query-test',
    width: 1000,
    height: 625,
    cellCount: 2500,
    continents: 2,
    waterPct: 50,
    kingdoms: 3,
    placesDensity: 'normal',
  })
}

describe('foldText', () => {
  it('removes accents and lowercases strings', () => {
    expect(foldText('São Sebastião')).toBe('sao sebastiao')
    expect(foldText('Ásgard')).toBe('asgard')
    expect(foldText('Coração Élfico')).toBe('coracao elfico')
  })
})

describe('queryPlaces', () => {
  it('matches text case- and accent-insensitively in marker names, notes, and labels, returning full notes', () => {
    let w = makeTestWorld()
    const [w1, sel1] = addMarker(w, 'city', 200, 200)
    w = patchItem(w1, sel1, {
      name: 'São Bento do Sul',
      notes: 'Porto comercial célebre pelo mercado de especiarias e pelas ruínas de Ásgard ao norte.',
    })
    const [w2, sel2] = addMarker(w, 'dungeon', 300, 250)
    w = patchItem(w2, sel2, {
      name: 'Abismo de Ásgard',
      notes: 'Masmorra selada há três séculos.',
    })
    const [w3, sel3] = addLabel(w, 400, 300)
    w = patchItem(w3, sel3, { text: 'Baía de São Cristóvão', style: 'sea', curve: 25 })

    const saoRes = queryPlaces(w, { text: 'sao' })
    expect(saoRes.items.map((it) => it.id)).toEqual([sel1.id, sel3.id])
    const markerHit = saoRes.items[0]
    expect(markerHit.type).toBe('marker')
    if (markerHit.type === 'marker') {
      expect(markerHit.name).toBe('São Bento do Sul')
      expect(markerHit.notes).toBe('Porto comercial célebre pelo mercado de especiarias e pelas ruínas de Ásgard ao norte.')
    }
    const labelHit = saoRes.items[1]
    expect(labelHit.type).toBe('label')
    if (labelHit.type === 'label') {
      expect(labelHit.text).toBe('Baía de São Cristóvão')
      expect(labelHit.style).toBe('sea')
      expect(labelHit.curve).toBe(25)
    }

    // "asgard" matches both sel1 (via notes) and sel2 (via name)
    const asgardRes = queryPlaces(w, { text: 'asgard' })
    expect(asgardRes.items.map((it) => it.id)).toEqual([sel1.id, sel2.id])
  })

  it('paginates stably with total, offset, and limit', () => {
    const w = makeTestWorld()
    const all = queryPlaces(w, { limit: 200 })
    expect(all.total).toBe(w.markers.length + w.labels.length)
    expect(all.items.length).toBe(all.total)

    const page1 = queryPlaces(w, { limit: 5, offset: 0 })
    const page2 = queryPlaces(w, { limit: 5, offset: 5 })
    expect(page1.total).toBe(all.total)
    expect(page2.total).toBe(all.total)
    expect(page1.offset).toBe(0)
    expect(page1.limit).toBe(5)
    expect(page2.offset).toBe(5)
    expect(page2.limit).toBe(5)
    expect([...page1.items, ...page2.items].map((x) => x.id)).toEqual(all.items.slice(0, 10).map((x) => x.id))

    // Limit is capped at 200
    const capped = queryPlaces(w, { limit: 999 })
    expect(capped.limit).toBe(200)
  })

  it('excludes labels whenever kinds, categories, or hasNotes are defined', () => {
    let w = makeTestWorld()
    expect(w.labels.length).toBeGreaterThan(0)
    const [w1, sel] = addMarker(w, 'castle', 500, 300)
    w = patchItem(w1, sel, { name: 'Forte Teste', notes: 'Guarnição da fronteira.' })

    const byKind = queryPlaces(w, { types: ['marker', 'label'], kinds: ['castle'] })
    expect(byKind.total).toBeGreaterThan(0)
    expect(byKind.items.every((it) => it.type === 'marker' && it.kind === 'castle')).toBe(true)

    const byCat = queryPlaces(w, { categories: ['fortifications'] })
    expect(byCat.total).toBeGreaterThan(0)
    expect(byCat.items.every((it) => it.type === 'marker' && it.category === 'fortifications')).toBe(true)

    const withNotes = queryPlaces(w, { hasNotes: true })
    expect(withNotes.items.map((it) => it.id)).toEqual([sel.id])
    expect(withNotes.items.every((it) => it.type === 'marker')).toBe(true)

    const withoutNotes = queryPlaces(w, { hasNotes: false })
    expect(withoutNotes.total).toBe(w.markers.length - 1)
    expect(withoutNotes.items.every((it) => it.type === 'marker' && it.notes.trim().length === 0)).toBe(true)
  })

  it('filters by kingdomId (including 0 for unclaimed) and prioritizes capital ownership', () => {
    let w = makeTestWorld()
    const st = w.states[0]
    expect(st.capital).not.toBeNull()

    // Find an unclaimed cell (stateId === 0)
    let freeX = 5
    let freeY = 5
    for (let i = 0; i < w.stateId.length; i++) {
      if (w.stateId[i] === 0) {
        freeX = w.points[2 * i]
        freeY = w.points[2 * i + 1]
        break
      }
    }
    expect(stateAt(w, freeX, freeY)).toBeUndefined()

    // Add a regular marker and a label on unclaimed territory
    const [w1, freeMarkerSel] = addMarker(w, 'shipwreck', freeX, freeY)
    const [w2, freeLabelSel] = addLabel(w1, freeX, freeY)
    // Move kingdom 1's capital onto the unclaimed cell: capital ownership must still win!
    w = patchItem(w2, { type: 'marker', id: st.capital! }, { x: freeX, y: freeY })

    const unclaimed = queryPlaces(w, { kingdomId: 0, limit: 200 })
    const unclaimedIds = unclaimed.items.map((it) => it.id)
    expect(unclaimedIds).toContain(freeMarkerSel.id)
    expect(unclaimedIds).toContain(freeLabelSel.id)
    expect(unclaimedIds).not.toContain(st.capital!)
    expect(unclaimed.items.every((it) => it.kingdom === null)).toBe(true)

    const kingdomHits = queryPlaces(w, { kingdomId: st.id, limit: 200 })
    const capHit = kingdomHits.items.find((it) => it.id === st.capital!)
    expect(capHit).toBeDefined()
    expect(capHit?.type).toBe('marker')
    if (capHit?.type === 'marker') {
      expect(capHit.kingdom).toEqual({ id: st.id, name: st.name })
      expect(capHit.capitalOf).toBe(st.id)
    }
  })

  it('filters by near radius, defaults to distance sorting, and throws on distance sort without near', () => {
    let w = makeTestWorld()
    // Clear existing markers/labels to test exact distances cleanly
    w = { ...w, markers: [], labels: [], states: w.states.map((s) => ({ ...s, capital: null })) }

    const [w1, sFar] = addMarker(w, 'town', 560, 300) // dist 60
    const [w2, sClose] = addMarker(w1, 'village', 510, 300) // dist 10
    const [w3, sMid] = addLabel(w2, 500, 330) // dist 30
    const [w4] = addMarker(w3, 'ruin', 700, 300) // dist 200 (outside radius)
    w = w4

    const res = queryPlaces(w, { near: { x: 500, y: 300, radius: 75 } })
    expect(res.total).toBe(3)
    expect(res.items.map((it) => it.id)).toEqual([sClose.id, sMid.id, sFar.id])
    expect(res.items.map((it) => it.distance)).toEqual([10, 30, 60])

    // Without near, distance is omitted
    const byId = queryPlaces(w, {})
    expect(byId.items.every((it) => !('distance' in it))).toBe(true)

    // sort: 'distance' without near throws a clear Portuguese error
    expect(() => queryPlaces(w, { sort: 'distance' })).toThrow(/near/i)
  })

  it('returns custom icon { id, name } without leaking icon.src', () => {
    let w = makeTestWorld()
    const added = addIcon(w, 'Dragão Dourado', SAMPLE_PNG_SRC)
    expect(added).not.toBeNull()
    const [wWithIcon, iconId] = added!
    const [w1, selWithIcon] = addMarker(wWithIcon, 'poi', 120, 120, iconId)
    const [w2, selPlain] = addMarker(w1, 'poi', 140, 140)

    const res = queryPlaces(w2, { ids: [selWithIcon.id, selPlain.id] })
    expect(res.total).toBe(2)
    const withIcon = res.items.find((it) => it.id === selWithIcon.id)
    const plain = res.items.find((it) => it.id === selPlain.id)

    expect(withIcon?.type).toBe('marker')
    if (withIcon?.type === 'marker') {
      expect(withIcon.icon).toEqual({ id: iconId, name: 'Dragão Dourado' })
      expect(Object.keys(withIcon.icon!)).toEqual(['id', 'name'])
      expect(JSON.stringify(withIcon)).not.toContain('data:image/png')
    }
    expect(plain?.type).toBe('marker')
    if (plain?.type === 'marker') {
      expect(plain.icon).toBeNull()
    }
  })

  it('supports bounds, auto, types, and alphabetical name sorting', () => {
    let w = makeTestWorld()
    const [w1, sZ] = addMarker(w, 'city', 100, 100)
    w = patchItem(w1, sZ, { name: 'Zênite' })
    const [w2, sA] = addLabel(w, 120, 120)
    w = patchItem(w2, sA, { text: 'Áurea' })

    const res = queryPlaces(w, {
      bounds: { minX: 90, maxX: 130, minY: 90, maxY: 130 },
      auto: false,
      sort: 'name',
    })
    expect(res.items.map((it) => it.id)).toEqual([sA.id, sZ.id])

    const labelsOnly = queryPlaces(w, { types: ['label'], ids: [sA.id, sZ.id] })
    expect(labelsOnly.items.map((it) => it.id)).toEqual([sA.id])
  })
})
