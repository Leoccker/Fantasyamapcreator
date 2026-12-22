import { describe, expect, it } from 'vitest'
import { Biome, isWaterBiome, NO_BIOME } from './biomes'
import { commitSession, previewSession, startSession, strokeTo } from './brush'
import { deriveHydrology } from './features'
import { generate } from './generate'
import { addLabel, addMarker, addRiver, addRoute, addState } from './items'
import { getMesh, type Mesh } from './mesh'
import { pointInShape, shapeCells } from './shape'
import { clipPolylineToRect } from './polyline'
import { findCorridorRiverLeg, findRiverCellPath } from './rivers'
import { patchSettings } from './settings'
import { clampSubmapCrop, computeSubmapLayout, createSubmap, resolveSubmapArea, resolveSubmapCrop, SubmapError } from './submap'
import { LIMITS, parseWorld, serializeWorld, SHAPE_LIMITS, type SubmapRegion, type World } from './world'

const makeParent = (overrides?: Partial<Parameters<typeof generate>[0]>) =>
  generate({
    seed: 'submap-pai',
    width: 1000,
    height: 625,
    continents: 2,
    waterPct: 50,
    cellCount: 2500,
    kingdoms: 3,
    ...overrides,
  })

describe('submap — utilitários geométricos e de layout', () => {
  it('clipPolylineToRect recorta múltiplas entradas e interpola values (Liang–Barsky)', () => {
    // Sai pela direita em x=100, dá a volta por fora, reentra em x=100
    const pts = [0, 50, 200, 50, 200, 80, 0, 80]
    const vals = [0, 20, 40, 60]
    const clipped = clipPolylineToRect(pts, 20, 0, 100, 100, vals)
    expect(clipped).toHaveLength(2)
    expect(clipped[0].points).toEqual([20, 50, 100, 50])
    expect(clipped[0].values).toEqual([2, 10])
    expect(clipped[1].points).toEqual([100, 80, 20, 80])
    expect(clipped[1].values).toEqual([50, 58])

    // Totalmente fora
    expect(clipPolylineToRect([0, 0, 10, 10], 50, 50, 100, 100)).toEqual([])
  })

  it('clampSubmapCrop valida limites, lado mínimo e razão de aspecto <= 4:1', () => {
    const box = { width: 1000, height: 625 }
    expect(() => clampSubmapCrop(box, { minX: 100, minY: 100, maxX: 50, maxY: 200 })).toThrow(SubmapError)
    expect(() => clampSubmapCrop(box, { minX: 1200, minY: 0, maxX: 1400, maxY: 100 })).toThrow(SubmapError)
    expect(() => clampSubmapCrop(box, { minX: Number.NaN, minY: 0, maxX: 100, maxY: 100 })).toThrow(SubmapError)

    const tiny = clampSubmapCrop(box, { minX: 500, minY: 300, maxX: 505, maxY: 304 })
    expect(tiny.maxX - tiny.minX).toBeGreaterThanOrEqual(32)
    expect(tiny.maxY - tiny.minY).toBeGreaterThanOrEqual(32)

    const wide = clampSubmapCrop(box, { minX: 0, minY: 200, maxX: 1000, maxY: 240 })
    const ratio = (wide.maxX - wide.minX) / (wide.maxY - wide.minY)
    expect(ratio).toBeLessThanOrEqual(4.0001)
  })

  it('resolveSubmapCrop exige exclusividade mútua entre crop e kingdomId', () => {
    const parent = makeParent()
    const kId = parent.states[0].id
    expect(() => resolveSubmapCrop(parent, {})).toThrow(SubmapError)
    expect(() =>
      resolveSubmapCrop(parent, { crop: { minX: 100, minY: 100, maxX: 400, maxY: 300 }, kingdomId: kId }),
    ).toThrow(SubmapError)
    expect(() => resolveSubmapCrop(parent, { kingdomId: 99999 })).toThrow(SubmapError)
    expect(() => resolveSubmapCrop(parent, { kingdomId: kId, margin: -0.2 })).toThrow(SubmapError)

    const fromKingdom = resolveSubmapCrop(parent, { kingdomId: kId, margin: 0.1 })
    expect(fromKingdom.maxX).toBeGreaterThan(fromKingdom.minX)
    expect(fromKingdom.maxY).toBeGreaterThan(fromKingdom.minY)
  })

  it('computeSubmapLayout preserva proporção e limita cellCount a 40000 em 1:1 huge', () => {
    const parent = makeParent()
    const square = computeSubmapLayout(parent, { minX: 100, minY: 100, maxX: 400, maxY: 400 }, 'huge')
    expect(square.width).toBe(3200)
    expect(square.height).toBe(3200)
    expect(square.cellCount).toBe(LIMITS.cellCount[1])

    const tall = computeSubmapLayout(parent, { minX: 200, minY: 50, maxX: 400, maxY: 450 }, 'medium')
    expect(tall.height).toBe(1600)
    expect(tall.width).toBe(800)
    expect(tall.kmPerUnit).toBeCloseTo((200 * parent.settings.kmPerUnit) / 800, 4)
  })
})

describe('submap — geração determinística, roundtrip e aninhamento', () => {
  it('gera submapa determinístico com roundtrip exato em JSON', () => {
    const parent = makeParent()
    const crop = { minX: 200, minY: 150, maxX: 700, maxY: 450 }
    const a = createSubmap(parent, { crop, size: 'small', detail: 0.65 })
    const b = createSubmap(parent, { crop, size: 'small', detail: 0.65 })
    expect(a).toEqual(b)
    expect(parseWorld(serializeWorld(a))).toEqual(a)
    expect(a.params.region).toBeDefined()
    expect(a.params.region!.rootSeed).toBe(parent.seed)
  })

  it('funciona por kingdomId com título herdado do reino e preserva reinos/capitais/rótulos/rotas/rios', () => {
    let parent = makeParent()
    const target = parent.states[0]
    const capMarker = parent.markers.find((m) => m.id === target.capital)!
    // Adiciona marcador manual, rótulo e rota dentro do reino
    parent = addMarker(parent, 'tavern', capMarker.x + 8, capMarker.y + 8)[0]
    parent = addLabel(parent, capMarker.x, capMarker.y - 12)[0]
    parent = addRoute(parent, 'road', [capMarker.x - 40, capMarker.y, capMarker.x, capMarker.y, capMarker.x + 40, capMarker.y], 'Estrada Real')![0]

    const sub = createSubmap(parent, { kingdomId: target.id, size: 'small', detail: 0.3 })
    expect(sub.settings.title).toBe(target.name)
    expect(sub.states.some((s) => s.id === target.id)).toBe(true)
    const subTarget = sub.states.find((s) => s.id === target.id)!
    expect(subTarget.capital).toBe(target.capital)
    expect(sub.markers.some((m) => m.id === target.capital)).toBe(true)
    expect(sub.routes.some((r) => r.name === 'Estrada Real')).toBe(true)
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)

    // Se o recorte ficar longe da capital, capital deve virar null no reino filtrado (caso o reino apareça)
    const farSub = createSubmap(parent, { crop: { minX: 0, minY: 0, maxX: 80, maxY: 80 }, size: 'small', detail: 0 })
    for (const s of farSub.states) {
      if (s.capital !== null) {
        expect(farSub.markers.some((m) => m.id === s.capital)).toBe(true)
      }
    }
  })

  it('preserva rio manual nomeado com waypoints e rótulo, e garante vizinhança real em todos os rios', () => {
    const assertConnectedRivers = (world: World) => {
      const mesh: Mesh = getMesh(world)
      for (const r of world.rivers) {
        for (let i = 1; i < r.cells.length; i++) {
          const a = r.cells[i - 1]
          const b = r.cells[i]
          let adjacent = false
          for (let e = mesh.nOff[a]; e < mesh.nOff[a + 1]; e++) {
            if (mesh.nIdx[e] === b) {
              adjacent = true
              break
            }
          }
          expect(adjacent).toBe(true)
        }
      }
    }

    let parent = makeParent({ waterPct: 15, continents: 1 })
    const pMesh = getMesh(parent)
    const landCells: number[] = []
    for (let i = 0; i < pMesh.n; i++) {
      const x = parent.points[2 * i]
      const y = parent.points[2 * i + 1]
      if (!isWaterBiome(parent.biome[i]) && x > 280 && x < 720 && y > 180 && y < 440) landCells.push(i)
    }
    const srcCell = landCells[0]
    const dstCell = landCells.reduce((best, c) => {
      const d = Math.hypot(parent.points[2 * c] - parent.points[2 * srcCell], parent.points[2 * c + 1] - parent.points[2 * srcCell + 1])
      const bd = Math.hypot(parent.points[2 * best] - parent.points[2 * srcCell], parent.points[2 * best + 1] - parent.points[2 * srcCell + 1])
      return d > bd ? c : best
    }, landCells[0])
    const path = findRiverCellPath(parent, srcCell, dstCell)!
    expect(path.length).toBeGreaterThanOrEqual(4)

    const wp = [
      parent.points[2 * path[0]],
      parent.points[2 * path[0] + 1],
      parent.points[2 * path[path.length - 1]],
      parent.points[2 * path[path.length - 1] + 1],
    ]
    parent = addRiver(parent, path, { name: 'Rio Dourado', width: 'wide', waypoints: wp })![0]
    const midCell = path[Math.floor(path.length / 2)]
    const [withLabel, labelSel] = addLabel(parent, parent.points[2 * midCell], parent.points[2 * midCell + 1])
    parent = withLabel

    const sub = createSubmap(parent, { crop: { minX: 200, minY: 120, maxX: 800, maxY: 500 }, size: 'small', detail: 0.3 })
    const keptRiver = sub.rivers.find((r) => r.name === 'Rio Dourado')
    expect(keptRiver).toBeDefined()
    expect(keptRiver!.waypoints).toBeDefined()
    expect(keptRiver!.waypoints!.length).toBeGreaterThanOrEqual(4)
    expect(sub.labels.some((l) => l.id === labelSel.id)).toBe(true)
    assertConnectedRivers(sub)
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })

  it('divide rota que sai e reentra no recorte em segmentos com IDs únicos e < nextId dentro do mapa', () => {
    let parent = makeParent({ waterPct: 10, continents: 1 })
    const crop = { minX: 250, minY: 150, maxX: 650, maxY: 450 }
    // Entra por x=250 em y=220, sai por x=650, contorna por fora em x=820 e reentra por x=650 em y=360
    const pts = [120, 220, 820, 220, 820, 360, 120, 360]
    parent = addRoute(parent, 'road', pts, 'Via Dupla')![0]

    const sub = createSubmap(parent, { crop, size: 'small', detail: 0.1 })
    const segs = sub.routes.filter((r) => r.name === 'Via Dupla')
    expect(segs.length).toBeGreaterThanOrEqual(2)
    const ids = new Set<number>()
    for (const seg of segs) {
      expect(seg.id).toBeLessThan(sub.nextId)
      expect(ids.has(seg.id)).toBe(false)
      ids.add(seg.id)
      for (let i = 0; i < seg.points.length; i += 2) {
        expect(seg.points[i]).toBeGreaterThanOrEqual(0)
        expect(seg.points[i]).toBeLessThanOrEqual(sub.width)
        expect(seg.points[i + 1]).toBeGreaterThanOrEqual(0)
        expect(seg.points[i + 1]).toBeLessThanOrEqual(sub.height)
      }
    }
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })

  it('preserva biomeOverride manual em terra e descarta em célula submersa', () => {
    const parent = makeParent({ waterPct: 40, continents: 1 })
    const landIdx = parent.biome.findIndex((b) => !isWaterBiome(b))
    const waterIdx = parent.biome.findIndex((b) => isWaterBiome(b))
    const override = new Uint8Array(parent.biomeOverride)
    // Pinta uma área de terra (garante cobertura no filho) e uma célula submersa com Desert
    const lx = parent.points[2 * landIdx]
    const ly = parent.points[2 * landIdx + 1]
    for (let i = 0; i < override.length; i++) {
      if (!isWaterBiome(parent.biome[i]) && Math.hypot(parent.points[2 * i] - lx, parent.points[2 * i + 1] - ly) < 70) {
        override[i] = Biome.Desert
      }
    }
    override[waterIdx] = Biome.Desert
    const paintedParent: World = { ...parent, biomeOverride: override }

    const crop = clampSubmapCrop(paintedParent, { minX: lx - 100, minY: ly - 100, maxX: lx + 100, maxY: ly + 100 })
    const sub = createSubmap(paintedParent, { crop, size: 'small', detail: 0 })
    let keptDesert = 0
    for (let i = 0; i < sub.biome.length; i++) {
      if (isWaterBiome(sub.biome[i])) {
        expect(sub.biomeOverride[i]).toBe(NO_BIOME)
      } else if (sub.biomeOverride[i] === Biome.Desert) {
        expect(sub.biome[i]).toBe(Biome.Desert)
        keptDesert++
      }
    }
    expect(keptDesert).toBeGreaterThan(0)
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })

  it('limpa capital quando reino tem território no recorte mas capital está fora', () => {
    const parent = makeParent({ waterPct: 35, continents: 1, kingdoms: 3 })
    const pMesh = getMesh(parent)
    const target = parent.states[0]
    const cap = parent.markers.find((m) => m.id === target.capital)!
    // Escolhe a célula do reino mais distante da capital
    let farCell = -1
    let farD = -1
    for (let i = 0; i < pMesh.n; i++) {
      if (parent.stateId[i] !== target.id) continue
      const d = Math.hypot(parent.points[2 * i] - cap.x, parent.points[2 * i + 1] - cap.y)
      if (d > farD) {
        farD = d
        farCell = i
      }
    }
    expect(farCell).toBeGreaterThanOrEqual(0)
    const fx = parent.points[2 * farCell]
    const fy = parent.points[2 * farCell + 1]
    const crop = clampSubmapCrop(parent, { minX: fx - 45, minY: fy - 45, maxX: fx + 45, maxY: fy + 45 })
    expect(cap.x < crop.minX || cap.x > crop.maxX || cap.y < crop.minY || cap.y > crop.maxY).toBe(true)

    const sub = createSubmap(parent, { crop, size: 'small', detail: 0 })
    const st = sub.states.find((s) => s.id === target.id)
    expect(st).toBeDefined()
    expect(st!.capital).toBeNull()
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })

  it('suporta 13+ reinos no recorte e normaliza parent.seed vazia ou > 200 caracteres', () => {
    let parent = makeParent({ waterPct: 10, continents: 1, kingdoms: 12 })
    // Adiciona o 13º reino e atribui células de terra centrais para ele
    const [with13, sel13] = addState(parent)
    parent = with13
    const nextStateId = Uint16Array.from(parent.stateId)
    let painted = 0
    for (let i = 0; i < nextStateId.length && painted < 30; i++) {
      if (!isWaterBiome(parent.biome[i])) {
        const x = parent.points[2 * i]
        const y = parent.points[2 * i + 1]
        if (x > 400 && x < 600 && y > 220 && y < 400) {
          nextStateId[i] = sel13.id
          painted++
        }
      }
    }
    expect(painted).toBeGreaterThan(5)
    parent = { ...parent, stateId: nextStateId }

    const crop = { minX: 40, minY: 40, maxX: 960, maxY: 585 }
    const sub13 = createSubmap(parent, { crop, size: 'small', detail: 0 })
    expect(sub13.states.length).toBeGreaterThanOrEqual(13)
    expect(sub13.params.kingdoms).toBe(LIMITS.kingdoms[1])
    expect(parseWorld(serializeWorld(sub13))).toEqual(sub13)

    const subEmptySeed = createSubmap({ ...parent, seed: '' }, { crop, size: 'small', detail: 0 })
    expect(subEmptySeed.params.region!.rootSeed).toBe('submap')
    expect(parseWorld(serializeWorld(subEmptySeed))).toEqual(subEmptySeed)

    const subLongSeed = createSubmap({ ...parent, seed: 'a'.repeat(250) }, { crop, size: 'small', detail: 0 })
    expect(subLongSeed.params.region!.rootSeed.length).toBe(200)
    expect(parseWorld(serializeWorld(subLongSeed))).toEqual(subLongSeed)
  })

  it('detail = 0 preserva elevação fiel ao pai enquanto detail = 1 adiciona refinamento', () => {
    const parent = makeParent()
    const crop = { minX: 250, minY: 150, maxX: 650, maxY: 400 }
    const smooth = createSubmap(parent, { crop, size: 'small', detail: 0 })
    const rough = createSubmap(parent, { crop, size: 'small', detail: 1 })
    expect(smooth.seed).not.toBe(rough.seed)
    // Mesmo com mesma seed explícita, detail = 1 diverge de detail = 0
    const roughSamePts = createSubmap(parent, { crop, size: 'small', detail: 1, seed: smooth.seed })
    let diffs = 0
    for (let i = 0; i < smooth.elevation.length; i++) {
      if (smooth.elevation[i] !== roughSamePts.elevation[i]) diffs++
    }
    expect(diffs).toBeGreaterThan(smooth.elevation.length * 0.2)
  })

  it('compõe params.region e reduz kmPerUnit abaixo de 0.01 em 3 níveis aninhados sem crescer a seed', () => {
    const root = patchSettings(makeParent(), { kmPerUnit: 0.2, gridKm: 10 })
    const l1 = createSubmap(root, { crop: { minX: 200, minY: 150, maxX: 600, maxY: 400 }, size: 'small', detail: 0.2 })
    const l2 = createSubmap(l1, { crop: { minX: 250, minY: 150, maxX: 500, maxY: 300 }, size: 'small', detail: 0.2 })
    const l3 = createSubmap(l2, { crop: { minX: 300, minY: 150, maxX: 450, maxY: 250 }, size: 'small', detail: 0.2 })

    expect(l3.params.region!.rootSeed).toBe(root.seed)
    expect(l3.params.region!.rootAspect).toBeCloseTo(root.width / root.height, 6)
    expect(l3.params.region!.u0).toBeGreaterThan(l1.params.region!.u0)
    expect(l3.params.region!.u1).toBeLessThan(l1.params.region!.u1)
    expect(l3.settings.kmPerUnit).toBeLessThan(0.01)
    expect(l3.settings.kmPerUnit).toBeGreaterThanOrEqual(0.001)
    // Seed mantém apenas 1 sufixo -sub-xxxxxx
    expect(l3.seed.match(/-sub-[0-9a-f]{6}/g)).toHaveLength(1)
    expect(parseWorld(serializeWorld(l3))).toEqual(l3)
  })

  it('gera afluentes e lugares locais preservando marcadores existentes', () => {
    const parent = makeParent({ waterPct: 20, continents: 1 })
    const crop = { minX: 80, minY: 60, maxX: 920, maxY: 565 }
    const baseSub = createSubmap(parent, { crop, size: 'medium', detail: 0.4 })
    const richSub = createSubmap(parent, {
      crop,
      size: 'medium',
      detail: 0.4,
      generateTributaries: true,
      generateLocalPlaces: true,
    })

    expect(richSub.rivers.length).toBeGreaterThan(baseSub.rivers.length)
    for (const r of richSub.rivers) {
      expect(r.cells.length).toBeGreaterThanOrEqual(2)
      expect(r.flow.length).toBe(r.cells.length)
    }
    expect(richSub.markers.length).toBeGreaterThan(baseSub.markers.length)
    for (const m of baseSub.markers) {
      expect(richSub.markers.some((rm) => rm.id === m.id)).toBe(true)
    }
    expect(parseWorld(serializeWorld(richSub))).toEqual(richSub)
  })
})

describe('submap — hidrologia de borda e pincéis', () => {
  const buildSynthetic = (width: number, height: number, cellCount: number, elevFn: (x: number, y: number) => number, region: SubmapRegion, seaLevel = 0.5): World => {
    const base = generate({ seed: 'hidro-base', width, height, continents: 1, waterPct: 50, cellCount, kingdoms: 0 })
    const elevation = new Float32Array(base.points.length / 2)
    for (let i = 0; i < elevation.length; i++) {
      elevation[i] = elevFn(base.points[2 * i], base.points[2 * i + 1])
    }
    const hydro = deriveHydrology({
      seed: base.seed,
      width,
      height,
      seaLevel,
      points: base.points,
      elevation,
      biomes: base.params.biomes,
      climate: base.params.climate,
      region,
    })
    return {
      ...base,
      seaLevel,
      elevation,
      biome: hydro.biome,
      biomeOverride: new Uint8Array(elevation.length).fill(NO_BIOME),
      rivers: hydro.rivers,
      params: { ...base.params, region },
    }
  }

  it('separa Ocean e Lake na borda: lago abaixo de seaLevel na borda continua Lake; lago de planalto preservado e seca ao elevar', () => {
    const region: SubmapRegion = {
      u0: 0.2,
      v0: 0.2,
      u1: 0.8,
      v1: 0.8,
      rootSeed: 'hidro',
      rootAspect: 1.6,
      borderDist: [0, 3, 3, 3],
      cellScale: 0.5,
      oceanEdges: [{ side: 'w', from: 0, to: 1 }],
      lakeEdges: [{ side: 'e', from: 0.2, to: 0.8, level: 0.7 }],
    }
    const w = buildSynthetic(
      500,
      300,
      1200,
      (x, y) => {
        // Oceano a oeste
        if (x < 90) return 0.2
        // Cordilheira separando oeste do leste
        if (x < 170) return 0.85
        // Bacia de planalto na borda leste (cota 0.58 < lakeEdge.level 0.7, mas > seaLevel 0.5)
        if (x > 390 && y > 80 && y < 220) return 0.58
        return 0.75
      },
      region,
    )
    const mesh = getMesh(w)
    let oceanWest = 0
    let lakeEast = 0
    for (let i = 0; i < mesh.n; i++) {
      const x = w.points[2 * i]
      const y = w.points[2 * i + 1]
      if (x < 60 && w.biome[i] === Biome.Ocean) oceanWest++
      if (x > 410 && y > 100 && y < 200 && w.biome[i] === Biome.Lake) lakeEast++
    }
    expect(oceanWest).toBeGreaterThan(0)
    expect(lakeEast).toBeGreaterThan(0)

    // Se o usuário elevar o lago de planalto acima de 0.7, ele seca naturalmente
    const raised = Float32Array.from(w.elevation)
    for (let i = 0; i < mesh.n; i++) {
      if (w.points[2 * i] > 380 && raised[i] < 0.76) raised[i] = 0.76
    }
    const afterRaise = deriveHydrology({ ...w, elevation: raised, region })
    let remainingEastLake = 0
    for (let i = 0; i < mesh.n; i++) {
      if (w.points[2 * i] > 410 && w.points[2 * i + 1] > 100 && w.points[2 * i + 1] < 200 && afterRaise.biome[i] === Biome.Lake) {
        remainingEastLake++
      }
    }
    expect(remainingEastLake).toBe(0)
  })

  it('borda seca atrás de cordilheira sem oceanEdges não vira oceano nem lago falso', () => {
    const region: SubmapRegion = {
      u0: 0.3,
      v0: 0.3,
      u1: 0.7,
      v1: 0.7,
      rootSeed: 'dry',
      rootAspect: 1.6,
      borderDist: [5, 5, 5, 5],
      cellScale: 0.4,
      oceanEdges: [],
      lakeEdges: [],
    }
    const w = buildSynthetic(
      400,
      300,
      1000,
      (x, y) => {
        const d = Math.hypot(x - 200, y - 150)
        return d < 50 ? 0.88 : 0.65
      },
      region,
    )
    expect(w.biome.every((b) => !isWaterBiome(b))).toBe(true)

    // previewSession de lower em submapa sem oceanEdges mostra Lake (não Ocean)
    const s = startSession(w, 'lower')
    strokeTo(s, 200, 150, { radius: 80, strength: 1, biome: NO_BIOME, state: 0, marker: 'city' })
    for (let k = 0; k < 20; k++) {
      strokeTo(s, 200, 150, { radius: 80, strength: 1, biome: NO_BIOME, state: 0, marker: 'city' })
    }
    const preview = previewSession(s)!
    const submerged = preview.elevation.findIndex((e, i) => e < w.seaLevel && w.elevation[i] >= w.seaLevel)
    if (submerged >= 0) {
      expect(preview.biome[submerged]).toBe(Biome.Lake)
    }

    // Borracha de bioma após raise/lower mantém coerência com params.region
    const committed = commitSession(s)!
    const sPaint = startSession(committed, 'biome')
    strokeTo(sPaint, 80, 80, { radius: 40, strength: 1, biome: Biome.Desert, state: 0, marker: 'city' })
    const painted = commitSession(sPaint)!
    const sErase = startSession(painted, 'biome', true)
    strokeTo(sErase, 80, 80, { radius: 40, strength: 1, biome: NO_BIOME, state: 0, marker: 'city' })
    const erased = commitSession(sErase)!
    const expectedNatural = deriveHydrology({ ...committed, biomeOverride: undefined, biomes: committed.params.biomes, template: committed.params.template, climate: committed.params.climate, region: committed.params.region }).biome
    for (let i = 0; i < erased.biome.length; i++) {
      if (erased.biomeOverride[i] === NO_BIOME && !isWaterBiome(erased.biome[i])) {
        expect(erased.biome[i]).toBe(expectedNatural[i])
      }
    }
  })

  it('trata casos extremos (100% oceano e 100% terra) e findCorridorRiverLeg', () => {
    const seaParent = makeParent({ waterPct: 95 })
    const oceanCell = seaParent.biome.findIndex((b) => b === Biome.Ocean)
    const ox = seaParent.points[2 * oceanCell]
    const oy = seaParent.points[2 * oceanCell + 1]
    const seaCrop = clampSubmapCrop(seaParent, { minX: ox - 30, minY: oy - 30, maxX: ox + 30, maxY: oy + 30 })
    const seaSub = createSubmap(seaParent, { crop: seaCrop, size: 'small', detail: 0 })
    expect(parseWorld(serializeWorld(seaSub))).toEqual(seaSub)

    // findCorridorRiverLeg em mapa de terra encontra caminho contínuo dentro do corredor
    const landParent = makeParent({ waterPct: 5, continents: 1 })
    const landMesh = getMesh(landParent)
    const landA = landMesh.delaunay.find(500, 312)
    const landB = landMesh.delaunay.find(560, 340)
    if (!isWaterBiome(landParent.biome[landA]) && !isWaterBiome(landParent.biome[landB])) {
      const leg = findCorridorRiverLeg(
        landParent,
        landA,
        landB,
        landParent.points[2 * landA],
        landParent.points[2 * landA + 1],
        landParent.points[2 * landB],
        landParent.points[2 * landB + 1],
        120,
      )
      expect(leg).not.toBeNull()
      expect(leg![0]).toBe(landA)
      expect(leg![leg!.length - 1]).toBe(landB)
    }
  })

  it('não duplica waypoints de rio manual quando o rio sai e reentra no recorte em múltiplos trechos', () => {
    const landParent = makeParent({ waterPct: 5, continents: 1, seed: 'split-river-wp' })
    const mesh = getMesh(landParent)
    // Monta um rio manual em forma de U que entra no recorte [300..700, 200..460], sai pelo topo (y < 200) e reentra pela direita
    const pts: [number, number][] = [
      [340, 380],
      [360, 260],
      [390, 140],
      [500, 120],
      [610, 140],
      [640, 260],
      [660, 380],
    ]
    const cells: number[] = []
    for (let i = 0; i < pts.length - 1; i++) {
      const a = mesh.delaunay.find(pts[i][0], pts[i][1])
      const b = mesh.delaunay.find(pts[i + 1][0], pts[i + 1][1])
      const leg = findCorridorRiverLeg(landParent, a, b, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 120)
      if (!leg) continue
      for (const c of leg) {
        if (cells[cells.length - 1] !== c) cells.push(c)
      }
    }
    const flow = cells.map((_, i) => 10 + i * 2)
    const wpLeft = [340, 380, 360, 260]
    const wpRight = [640, 260, 660, 380]
    const parentWithSplitRiver: World = {
      ...landParent,
      rivers: [
        {
          id: 77,
          name: 'Rio em U',
          cells,
          flow,
          waypoints: [...wpLeft, 500, 120, ...wpRight],
        },
      ],
    }

    const crop = { minX: 300, minY: 200, maxX: 700, maxY: 460 }
    const sub = createSubmap(parentWithSplitRiver, { crop, size: 'small', detail: 0 })
    const splitRivers = sub.rivers.filter((r) => r.name === 'Rio em U')
    expect(splitRivers.length).toBeGreaterThanOrEqual(2)

    // Cada waypoint dentro do recorte deve aparecer no máximo em 1 trecho (nunca duplicado em todos os trechos)
    const withWp = splitRivers.filter((r) => r.waypoints && r.waypoints.length >= 4)
    expect(withWp.length).toBeGreaterThanOrEqual(2)
    const serializedWps = withWp.map((r) => r.waypoints!.join(','))
    expect(new Set(serializedWps).size).toBe(serializedWps.length)
    // Verifica que os trechos têm waypoints em lados distintos (esquerda vs direita)
    const avgX = withWp.map((r) => {
      let sx = 0
      for (let i = 0; i < r.waypoints!.length; i += 2) sx += r.waypoints![i]
      return sx / (r.waypoints!.length / 2)
    })
    expect(Math.min(...avgX)).toBeLessThan(sub.width * 0.4)
    expect(Math.max(...avgX)).toBeGreaterThan(sub.width * 0.6)
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })
})

describe('submap — forma livre e fronteiras de reino', () => {
  const parent = makeParent()
  const triangle = [150, 100, 700, 150, 400, 500]

  const assertNothingOutside = (w: World) => {
    const outline = w.params.region!.outline
    const cells = shapeCells(w)!
    for (const p of [...w.markers, ...w.labels]) expect(pointInShape(outline, p.x, p.y)).toBe(true)
    for (const r of w.rivers) expect(r.cells.some((c) => cells[c] === 2)).toBe(true)
    for (const s of w.states) {
      expect(w.stateId.some((id, i) => id === s.id && cells[i] === 2)).toBe(true)
      if (s.capital !== null) expect(w.markers.some((m) => m.id === s.capital)).toBe(true)
    }
    for (let i = 0; i < w.stateId.length; i++) if (!cells[i]) expect(w.stateId[i]).toBe(0)
  }

  it('não muda a seed de um submapa retangular', () => {
    const sub = createSubmap(parent, { crop: { minX: 200, minY: 150, maxX: 700, maxY: 450 }, size: 'small' })
    expect(sub.seed).toBe('submap-pai-sub-700144')
    expect(sub.params.region!.outline).toBeUndefined()
  })

  it('forma livre: nada fora, locais gerados dentro, determinístico e com roundtrip', () => {
    const opts = { polygon: triangle, size: 'small' as const, generateLocalPlaces: true }
    const sub = createSubmap(parent, opts)
    expect(sub.params.region!.outline).toHaveLength(1)
    assertNothingOutside(sub)
    expect(createSubmap(parent, opts)).toEqual(sub)
    expect(parseWorld(serializeWorld(sub))).toEqual(sub)
  })

  it('o ajuste à costa refinada não tira nem põe marcadores na forma', () => {
    let w = parent
    const ids = new Map<number, boolean>()
    for (let x = 120; x < 900; x += 12) {
      for (const y of [296, 304]) {
        const [next, sel] = addMarker(w, 'city', x, y)
        w = next
        ids.set(sel.id, y > 300)
      }
    }
    const sub = createSubmap(w, { polygon: [100, 300, 920, 300, 920, 600, 100, 600], size: 'small' })
    const kept = new Set(sub.markers.map((m) => m.id))
    for (const [id, inside] of ids) expect(kept.has(id)).toBe(inside)
  })

  it('formas diferentes com o mesmo recorte têm seeds diferentes', () => {
    const a = createSubmap(parent, { polygon: [100, 100, 500, 100, 500, 400], size: 'small' })
    const b = createSubmap(parent, { polygon: [100, 100, 500, 400, 100, 400], size: 'small' })
    expect([a.width, a.height]).toEqual([b.width, b.height])
    expect(a.seed).not.toBe(b.seed)
  })

  it('followBorder mantém só o reino, inclusive em reino detalhado num mapa enorme', () => {
    // Reino rendilhado: contorno com muito mais pontos que o limite do parser, para exercitar a dizimação.
    const big = makeParent({ width: 3200, height: 2000, cellCount: 8000, kingdoms: 1 })
    const lacy = { ...big, stateId: big.stateId.map((id, i) => (i % 4 ? id : 0)) }
    for (const [p, size] of [[parent, 'small'], [lacy, 'huge']] as const) {
      const target = p.states[0]
      const sub = createSubmap(p, { kingdomId: target.id, followBorder: true, size })
      expect(sub.settings.title).toBe(target.name)
      expect(sub.states.map((s) => s.id)).toEqual([target.id])
      assertNothingOutside(sub)
      const points = sub.params.region!.outline![0].reduce((n, ring) => n + ring.length / 2, 0)
      expect(points).toBeLessThanOrEqual(SHAPE_LIMITS.points)
      expect(parseWorld(serializeWorld(sub))).toEqual(sub)
    }
  })

  it('aninha camadas e omite a herdada que não corta o recorte', () => {
    const first = createSubmap(parent, { polygon: triangle, size: 'small' })
    const { width: w, height: h } = first
    const nested = createSubmap(first, { polygon: [w * 0.2, h * 0.2, w * 0.8, h * 0.2, w * 0.5, h * 0.8], size: 'small' })
    expect(nested.params.region!.outline).toHaveLength(2)
    assertNothingOutside(nested)

    const square = createSubmap(parent, { polygon: [100, 100, 600, 100, 600, 500, 100, 500], size: 'small' })
    const inner = createSubmap(square, {
      crop: { minX: square.width * 0.4, minY: square.height * 0.4, maxX: square.width * 0.6, maxY: square.height * 0.6 },
      size: 'small',
    })
    expect(inner.params.region!.outline).toBeUndefined()
  })

  it('valida as opções de origem e rejeita forma sem área', () => {
    const kingdomId = parent.states[0].id
    const crop = { minX: 100, minY: 100, maxX: 400, maxY: 300 }
    expect(() => resolveSubmapArea(parent, { polygon: triangle, crop })).toThrow(SubmapError)
    expect(() => resolveSubmapArea(parent, { polygon: triangle, kingdomId })).toThrow(SubmapError)
    expect(() => resolveSubmapArea(parent, { crop, followBorder: true })).toThrow(/followBorder/)
    expect(() => resolveSubmapArea(parent, { polygon: [1, 1, 2, 2] })).toThrow(SubmapError)
    expect(() => resolveSubmapArea(parent, { polygon: [1, 1, 2, 2, Number.NaN, 3] })).toThrow(SubmapError)
    expect(() => resolveSubmapArea(parent, { polygon: [-1e307, -10, 500, -10, 500, 500] })).toThrow(SubmapError)
    expect(() => createSubmap(parent, { polygon: [100, 100, 300, 300, 500, 500], size: 'small' })).toThrow(SubmapError)
  })
})
