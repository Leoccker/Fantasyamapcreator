import { describe, expect, it } from 'vitest'
import { Biome, CLASSIC_BIOMES, isWaterBiome, relAltitude } from './biomes'
import { generate } from './generate'
import { markerCategory, MARKER_KINDS, PLACE_CATEGORIES, type MarkerKind } from './icons'
import { addMarker, hasHandEdits, patchItem, rerollStateNames } from './items'
import { getMesh, isLand } from './mesh'
import { generatePlaces } from './places'
import { generateSeaRoutes } from './routes'
import { inBox, overlayBoxes } from './settings'
import { parseWorld, serializeWorld, TEXT_LIMITS } from './world'

const medium = { seed: 'lugares-med', width: 1600, height: 1000, continents: 3, waterPct: 58, cellCount: 8000, kingdoms: 5 } as const

describe('generatePlaces (geração automática de todos os tipos de lugares)', () => {
  it('é determinístico, puro, não muta terreno e marca tudo como auto (hasHandEdits === false)', () => {
    const a = generate(medium)
    const b = generate(medium)
    expect(a).toEqual(b)
    expect(hasHandEdits(a)).toBe(false)
    expect(a.markers.every((m) => m.auto === true)).toBe(true)

    const ids = [...a.markers, ...a.labels].map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(Math.max(...ids)).toBeLessThan(a.nextId)
    expect(a.markers.every((m) => m.name.trim().length > 0 && m.name.length <= TEXT_LIMITS.name)).toBe(true)

    // Reutiliza referências de terreno/reinos ao regerar só os lugares, com layout distinto por variant.
    const regen = generatePlaces(a, { density: 'normal', variant: 1 })
    expect(regen).toEqual(generatePlaces(a, { density: 'normal', variant: 1 }))
    expect(regen.markers).not.toEqual(a.markers)
    expect(regen.points).toBe(a.points)
    expect(regen.elevation).toBe(a.elevation)
    expect(regen.biome).toBe(a.biome)
    expect(regen.rivers).toBe(a.rivers)
    expect(regen.stateId).toBe(a.stateId)
    expect(regen.states).toBe(a.states)
    expect(regen.labels).toBe(a.labels)
    expect(parseWorld(serializeWorld(regen))).toEqual(regen)
  })

  it('cobre todos os 28 tipos das 4 categorias temáticas ao longo de poucas seeds e nunca gera poi genérico', () => {
    const seen = new Set<MarkerKind>()
    for (const seed of ['atlas-1', 'atlas-2', 'atlas-3', 'atlas-4']) {
      const w = generate({ ...medium, seed, placesDensity: 'high' })
      for (const m of w.markers) seen.add(m.kind)
    }
    expect(seen.has('poi')).toBe(false)
    const expected = MARKER_KINDS.filter((k) => k !== 'poi')
    for (const k of expected) {
      expect(seen.has(k), `esperava gerar tipo "${k}"`).toBe(true)
    }
  })

  it('respeita coerência geográfica de portos, naufrágios, pontes, vulcões, fazendas e overlays', () => {
    const w = generate({ ...medium, placesDensity: 'high' })
    const mesh = getMesh(w)
    const overlays = overlayBoxes(w)

    const riverLandCells = new Set<number>()
    for (const r of w.rivers) {
      for (const c of r.cells) if (isLand(w, c)) riverLandCells.add(c)
    }
    const touchesWater = (c: number) => {
      for (let e = mesh.nOff[c]; e < mesh.nOff[c + 1]; e++) if (!isLand(w, mesh.nIdx[e])) return true
      return false
    }
    const touchesLand = (c: number) => {
      for (let e = mesh.nOff[c]; e < mesh.nOff[c + 1]; e++) if (isLand(w, mesh.nIdx[e])) return true
      return false
    }

    const ports = w.markers.filter((m) => m.kind === 'port')
    const shipwrecks = w.markers.filter((m) => m.kind === 'shipwreck')
    const bridges = w.markers.filter((m) => m.kind === 'bridge')
    const volcanoes = w.markers.filter((m) => m.kind === 'volcano')
    const farms = w.markers.filter((m) => m.kind === 'farm')

    expect(ports.length).toBeGreaterThanOrEqual(2)
    expect(shipwrecks.length).toBeGreaterThanOrEqual(1)
    expect(bridges.length).toBeGreaterThanOrEqual(1)

    for (const m of w.markers) {
      expect(m.x).toBeGreaterThanOrEqual(0)
      expect(m.x).toBeLessThanOrEqual(w.width)
      expect(m.y).toBeGreaterThanOrEqual(0)
      expect(m.y).toBeLessThanOrEqual(w.height)
      expect(inBox(m.x, m.y, overlays.compass)).toBe(false)
      expect(inBox(m.x, m.y, overlays.scaleBar)).toBe(false)
    }

    for (const p of ports) {
      const c = mesh.delaunay.find(p.x, p.y)
      expect(isLand(w, c)).toBe(true)
      expect(touchesWater(c)).toBe(true)
      expect(relAltitude(w.elevation[c], w.seaLevel)).toBeLessThan(0.42)
    }
    // Portos automáticos já habilitam rotas marítimas sem intervenção manual.
    const withSea = generateSeaRoutes(w)
    expect(withSea.routes.some((r) => r.kind === 'sea')).toBe(true)

    for (const s of shipwrecks) {
      const c = mesh.delaunay.find(s.x, s.y)
      expect(isWaterBiome(w.biome[c])).toBe(true)
      expect(touchesLand(c)).toBe(true)
    }

    for (const b of bridges) {
      const c = mesh.delaunay.find(b.x, b.y)
      expect(riverLandCells.has(c)).toBe(true)
    }

    for (const v of volcanoes) {
      const c = mesh.delaunay.find(v.x, v.y)
      expect(isLand(w, c)).toBe(true)
      expect(relAltitude(w.elevation[c], w.seaLevel)).toBeGreaterThanOrEqual(0.54)
    }

    for (const f of farms) {
      const c = mesh.delaunay.find(f.x, f.y)
      expect(isLand(w, c)).toBe(true)
      expect(relAltitude(w.elevation[c], w.seaLevel)).toBeLessThan(0.34)
      expect([Biome.Grassland, Biome.Forest, Biome.Taiga]).toContain(w.biome[c])
    }
  })

  it('escala contagem conforme densidade (none < low < normal < high)', () => {
    const base = { seed: 'densidade', width: 1000, height: 625, continents: 2, waterPct: 55, cellCount: 3000, kingdoms: 3 } as const
    const nNone = generate({ ...base, placesDensity: 'none' }).markers.filter((m) => m.kind !== 'capital' && m.kind !== 'town').length
    const nLow = generate({ ...base, placesDensity: 'low' }).markers.length
    const nNorm = generate({ ...base, placesDensity: 'normal' }).markers.length
    const nHigh = generate({ ...base, placesDensity: 'high' }).markers.length
    expect(nNone).toBe(0)
    expect(nLow).toBeLessThan(nNorm)
    expect(nNorm).toBeLessThan(nHigh)
  })

  it('funciona sem reinos (kingdoms: 0), em mapa inland, com biomas clássicos e em deserto puro', () => {
    const noKingdoms = generate({ seed: 'selvagem', width: 800, height: 500, continents: 2, waterPct: 55, cellCount: 2500, kingdoms: 0 })
    expect(noKingdoms.states).toEqual([])
    expect(noKingdoms.markers.length).toBeGreaterThan(5)
    for (const cat of PLACE_CATEGORIES) {
      expect(noKingdoms.markers.some((m) => markerCategory(m.kind) === cat)).toBe(true)
    }

    const dryInland = generate({
      seed: 'interior-seco',
      width: 800,
      height: 500,
      continents: 2,
      waterPct: 5,
      cellCount: 2000,
      kingdoms: 2,
      template: 'inland',
    })
    expect(dryInland.markers.some((m) => m.kind === 'shipwreck')).toBe(false)
    expect(dryInland.markers.length).toBeGreaterThan(5)

    const classicOnly = generate({
      seed: 'classico',
      width: 800,
      height: 500,
      continents: 2,
      waterPct: 55,
      cellCount: 2500,
      kingdoms: 2,
      biomes: CLASSIC_BIOMES,
    })
    expect(classicOnly.markers.length).toBeGreaterThan(5)

    const desertOnly = generate({
      seed: 'dunas',
      width: 800,
      height: 500,
      continents: 2,
      waterPct: 55,
      cellCount: 2000,
      kingdoms: 1,
      biomes: [Biome.Desert],
    })
    // Mundo 100% água (sem terra): no-op sem marcadores automáticos, ou limpa os existentes.
    const allWater = { ...desertOnly, biome: new Uint8Array(desertOnly.biome.length).fill(Biome.Ocean) }
    const clearedWater = generatePlaces(allWater, { density: 'high' })
    expect(clearedWater.markers.every((m) => !m.auto || m.kind === 'capital')).toBe(true)
    expect(generatePlaces(clearedWater, { density: 'high' })).toBe(clearedWater)
  })

  it('regeneration por categoria preserva manuais, capitais (mesmo com tipo alterado) e demais categorias, e retorna w em no-op', () => {
    let w = generate({ seed: 'cats', width: 1000, height: 625, continents: 2, waterPct: 55, cellCount: 3000, kingdoms: 3 })
    // Adiciona marcador manual de fortificação e transforma a capital do reino 1 em um 'castle' (auto).
    const [withManual, manualSel] = addMarker(w, 'fort', 400, 300)
    w = patchItem(withManual, manualSel, { name: 'Forte do Jogador' })
    const capId = w.states[0].capital!
    w = { ...w, markers: w.markers.map((m) => (m.id === capId ? { ...m, kind: 'castle' as const } : m)) }

    const beforeDangers = w.markers.filter((m) => markerCategory(m.kind) === 'dangers')
    const beforeSacred = w.markers.filter((m) => markerCategory(m.kind) === 'sacred')

    const regenFort = generatePlaces(w, { density: 'high', categories: ['fortifications'], variant: 3 })
    expect(regenFort.markers.some((m) => m.name === 'Forte do Jogador' && !m.auto)).toBe(true)
    expect(regenFort.markers.some((m) => m.id === capId)).toBe(true) // capital linkada nunca é apagada!
    expect(regenFort.markers.filter((m) => markerCategory(m.kind) === 'dangers')).toEqual(beforeDangers)
    expect(regenFort.markers.filter((m) => markerCategory(m.kind) === 'sacred')).toEqual(beforeSacred)

    // Remover todos os lugares automáticos e rodar novamente -> no-op retorna a mesma referência.
    const cleared = generatePlaces(w, { density: 'none' })
    expect(cleared.markers.every((m) => !m.auto || m.kind === 'capital' || m.id === capId)).toBe(true)
    expect(generatePlaces(cleared, { density: 'none' })).toBe(cleared)
  })

  it('rerollStateNames renomeia também lugares automáticos temáticos do reino, preservando manuais não-povoados', () => {
    let w = generate({ seed: 'reroll-places', width: 1000, height: 625, continents: 2, waterPct: 55, cellCount: 3000, kingdoms: 3, placesDensity: 'high' })
    const st = w.states[0]
    const cap = w.markers.find((m) => m.id === st.capital)!
    const [withManual, sel] = addMarker(w, 'ruin', cap.x, cap.y)
    w = patchItem(withManual, sel, { name: 'Ruína Fixa do Mestre' })

    const mesh = getMesh(w)
    const autoNonSettlementInState = w.markers.filter(
      (m) => m.auto && m.kind !== 'capital' && m.kind !== 'city' && m.kind !== 'town' && m.kind !== 'village' && m.kind !== 'port' && w.stateId[mesh.delaunay.find(m.x, m.y)] === st.id,
    )
    expect(autoNonSettlementInState.length).toBeGreaterThan(0)

    const rerolled = rerollStateNames(w, st.id, 1)
    expect(rerolled.markers.find((m) => m.id === sel.id)!.name).toBe('Ruína Fixa do Mestre')
    for (const orig of autoNonSettlementInState) {
      const updated = rerolled.markers.find((m) => m.id === orig.id)!
      expect(updated.name).not.toBe(orig.name)
      expect(updated.auto).toBeUndefined()
    }
  })

  it('executa rápido em mapas enormes (32.000 células)', () => {
    const huge = generate({
      seed: 'huge-perf',
      width: 3200,
      height: 2000,
      continents: 4,
      waterPct: 55,
      cellCount: 32000,
      kingdoms: 6,
      placesDensity: 'none',
    })
    const t0 = performance.now()
    const populated = generatePlaces(huge, { density: 'high' })
    const ms = performance.now() - t0
    expect(populated.markers.length).toBeGreaterThan(60)
    expect(populated.markers.length).toBeLessThanOrEqual(TEXT_LIMITS.items)
    expect(ms).toBeLessThan(1500)
  })
})

describe('generatePlaces em submapa com forma', () => {
  const region = {
    u0: 0, v0: 0, u1: 1, v1: 1, rootSeed: 'lugares-med', rootAspect: 1.6,
    borderDist: [0, 0, 0, 0] as [number, number, number, number], cellScale: 1, oceanEdges: [], lakeEdges: [],
    outline: [[[0, 0, 700, 0, 700, 1000, 0, 1000]]],
  }

  it('não cria lugares fora do contorno', () => {
    const base = generate({ ...medium, kingdoms: 0 })
    const out = generatePlaces({ ...base, markers: [], params: { ...base.params, region } }, { density: 'high' })
    expect(out.markers.length).toBeGreaterThan(0)
    for (const m of out.markers) expect(m.x).toBeLessThanOrEqual(700)
  })
})
