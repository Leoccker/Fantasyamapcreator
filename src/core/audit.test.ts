import { describe, expect, it } from 'vitest'
import { auditLayout, labelBoundingBox } from './audit'
import { Biome, CLASSIC_BIOMES, NO_BIOME } from './biomes'
import { DEFAULT_SETTINGS, overlayBoxes } from './settings'
import { WORLD_VERSION, type Label, type Marker, type State, type World } from './world'

/**
 * Grade regular 10x8 em 1000x800 (espaçamento 100 u):
 * - cols 0..3: oceano (x = 50..350)
 * - cols 4..9: terra (x = 450..950)
 *   - col 4: costa (distância 100 u à água em col 3)
 *   - col 5: 2 anéis da água (distância 200 u; resolveRouteCell alcança col 3)
 *   - cols 7..9: interior profundo (> 2 anéis da água)
 */
function makeGridWorld(overrides?: {
  markers?: Marker[]
  labels?: Label[]
  states?: State[]
  paintState?: (col: number, row: number) => number
}): World {
  const cols = 10
  const rows = 8
  const n = cols * rows
  const points = new Float32Array(n * 2)
  const elevation = new Float32Array(n)
  const biome = new Uint8Array(n)
  const stateId = new Uint16Array(n)

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c
      points[2 * idx] = 50 + c * 100
      points[2 * idx + 1] = 50 + r * 100
      const land = c >= 4
      elevation[idx] = land ? 0.5 : 0.1
      biome[idx] = land ? Biome.Grassland : Biome.Ocean
      stateId[idx] = land && overrides?.paintState ? overrides.paintState(c, r) : 0
    }
  }

  return {
    version: WORLD_VERSION,
    seed: 'audit-fixture',
    width: 1000,
    height: 800,
    params: {
      continents: 1,
      waterPct: 40,
      cellCount: n,
      kingdoms: overrides?.states?.length ?? 0,
      biomes: [...CLASSIC_BIOMES],
    },
    seaLevel: 0.25,
    points,
    elevation,
    biome,
    biomeOverride: new Uint8Array(n).fill(NO_BIOME),
    rivers: [],
    stateId,
    states: overrides?.states ?? [],
    markers: overrides?.markers ?? [],
    labels: overrides?.labels ?? [],
    routes: [],
    nextId: 100,
    icons: [],
    settings: { ...DEFAULT_SETTINGS },
  }
}

describe('labelBoundingBox', () => {
  it('calcula largura com tracking do estilo e gira corretamente os 4 cantos', () => {
    const base: Label = { id: 1, text: 'Valoria', x: 500, y: 400, size: 20, rotation: 0 }
    const b0 = labelBoundingBox(base)
    const expectedW = 7 * 20 * 0.52
    expect(b0.maxX - b0.minX).toBeCloseTo(expectedW, 5)
    expect(b0.maxY - b0.minY).toBeCloseTo(20, 5)

    // Estilo kingdom adiciona tracking de 0.22 * size entre caracteres.
    const kingdomBox = labelBoundingBox({ ...base, style: 'kingdom' })
    expect(kingdomBox.maxX - kingdomBox.minX).toBeCloseTo(expectedW + 6 * 20 * 0.22, 5)

    // Rotação de 90° troca largura e altura.
    const b90 = labelBoundingBox({ ...base, rotation: 90 })
    expect(b90.maxX - b90.minX).toBeCloseTo(20, 5)
    expect(b90.maxY - b90.minY).toBeCloseTo(expectedW, 5)
  })
})

describe('auditLayout', () => {
  it('detecta marker_in_water e shipwreck_inland sem penalizar naufrágio na água ou na costa', () => {
    const w = makeGridWorld({
      markers: [
        { id: 1, kind: 'city', x: 150, y: 350, name: 'Atlântida', notes: '' }, // água -> error
        { id: 2, kind: 'shipwreck', x: 150, y: 450, name: 'Navio Afundado', notes: '' }, // água -> ok
        { id: 3, kind: 'shipwreck', x: 450, y: 350, name: 'Casco na Praia', notes: '' }, // costa (tem vizinho água) -> ok
        { id: 4, kind: 'shipwreck', x: 750, y: 350, name: 'Galeão no Sertão', notes: '' }, // interior -> warning
        { id: 5, kind: 'castle', x: 650, y: 350, name: 'Forte Alto', notes: '' }, // terra -> ok
      ],
    })

    const res = auditLayout(w, { checks: ['markersInWater'] })
    expect(res.totalIssues).toBe(2)
    expect(res.bySeverity).toEqual({ error: 1, warning: 1, info: 0 })
    expect(res.byCode).toEqual({ marker_in_water: 1, shipwreck_inland: 1 })
    expect(res.issues[0]).toMatchObject({
      check: 'markersInWater',
      code: 'marker_in_water',
      severity: 'error',
      refs: [{ type: 'marker', id: 1 }],
    })
    expect(res.issues[1]).toMatchObject({
      check: 'markersInWater',
      code: 'shipwreck_inland',
      severity: 'warning',
      refs: [{ type: 'marker', id: 4 }],
    })
  })

  it('detecta port_off_coast (interior e mar aberto) e port_far_from_water', () => {
    const w = makeGridWorld({
      markers: [
        { id: 1, kind: 'port', x: 450, y: 350, name: 'Porto Bom', notes: '' }, // col 4 (costa, dist=100 <= 200) -> ok
        { id: 2, kind: 'port', x: 850, y: 350, name: 'Porto Seco', notes: '' }, // col 8 (sem água alcançável) -> error
        { id: 3, kind: 'port', x: 150, y: 350, name: 'Porto Submerso', notes: '' }, // col 1 (água sem terra) -> error
        { id: 4, kind: 'port', x: 565, y: 350, name: 'Porto Distante', notes: '' }, // col 5 (alcança col 3 a 215 u > 200 u) -> warning
      ],
    })

    const res = auditLayout(w, { checks: ['portsOffCoast'] })
    expect(res.byCode).toEqual({ port_off_coast: 2, port_far_from_water: 1 })
    expect(res.bySeverity).toEqual({ error: 2, warning: 1, info: 0 })
    expect(res.issues.filter((i) => i.code === 'port_off_coast').map((i) => i.refs[0].id)).toEqual([2, 3])
    expect(res.issues.find((i) => i.code === 'port_far_from_water')?.refs).toEqual([{ type: 'marker', id: 4 }])

    // Com portMaxDist mais generoso, o aviso desaparece.
    const relaxed = auditLayout(w, { checks: ['portsOffCoast'], portMaxDist: 250 })
    expect(relaxed.byCode).toEqual({ port_off_coast: 2 })
  })

  it('detecta label_overlap acima de 15% e ignora rótulos separados ou com toque mínimo', () => {
    const w = makeGridWorld({
      labels: [
        { id: 1, text: 'Reino Norte', x: 500, y: 400, size: 24, rotation: 0 },
        { id: 2, text: 'Cordilheira', x: 510, y: 405, size: 24, rotation: 0 }, // forte sobreposição com 1
        { id: 3, text: 'Distante', x: 200, y: 200, size: 20, rotation: 0 }, // longe de todos
        { id: 4, text: 'Quase Toca', x: 200, y: 219, size: 20, rotation: 0 }, // 1 u de altura em 20 u = 5% (<= 15%)
      ],
    })

    const res = auditLayout(w, { checks: ['labelOverlap'] })
    expect(res.totalIssues).toBe(1)
    expect(res.issues[0]).toMatchObject({
      check: 'labelOverlap',
      code: 'label_overlap',
      severity: 'warning',
      refs: [
        { type: 'label', id: 1 },
        { type: 'label', id: 2 },
      ],
    })
  })

  it('detecta label_on_compass e label_on_scale usando overlayBoxes(w, 0)', () => {
    const base = makeGridWorld()
    const { compass, scaleBar } = overlayBoxes(base, 0)
    const compassCenter = { x: (compass.minX + compass.maxX) / 2, y: (compass.minY + compass.maxY) / 2 }
    const scaleCenter = { x: (scaleBar.minX + scaleBar.maxX) / 2, y: (scaleBar.minY + scaleBar.maxY) / 2 }

    const w = makeGridWorld({
      labels: [
        { id: 10, text: 'Sobre Bússola', x: compassCenter.x, y: compassCenter.y, size: 18, rotation: 0 },
        { id: 11, text: 'Sobre Escala', x: scaleCenter.x, y: scaleCenter.y, size: 18, rotation: 0 },
        { id: 12, text: 'Livre', x: 500, y: 400, size: 18, rotation: 0 },
      ],
    })

    const res = auditLayout(w, { checks: ['labelDecor'] })
    expect(res.totalIssues).toBe(2)
    expect(res.byCode).toEqual({ label_on_compass: 1, label_on_scale: 1 })
    expect(res.issues.find((i) => i.code === 'label_on_compass')?.refs).toEqual([{ type: 'label', id: 10 }])
    expect(res.issues.find((i) => i.code === 'label_on_scale')?.refs).toEqual([{ type: 'label', id: 11 }])
  })

  it('audita consistência de capitais e territórios dos reinos', () => {
    const w = makeGridWorld({
      paintState: (col) => (col >= 4 && col <= 6 ? 1 : col >= 7 && col <= 8 ? 2 : 0),
      states: [
        { id: 1, name: 'Valoria', color: '#b5523b', capital: 10 }, // ok (capital em col 5)
        { id: 2, name: 'Drakmar', color: '#3f6f8f', capital: 11 }, // capital fora (em col 5 = Valoria)
        { id: 3, name: 'Exílio', color: '#6b8e3a', capital: null }, // sem território e sem capital
        { id: 4, name: 'Fantasma', color: '#8a5a9e', capital: 999 }, // sem território e capital inexistente
      ],
      markers: [
        { id: 10, kind: 'capital', x: 550, y: 350, name: 'Valoria Sede', notes: '' },
        { id: 11, kind: 'capital', x: 550, y: 450, name: 'Drakmar Deslocada', notes: '' },
      ],
    })

    const res = auditLayout(w, { checks: ['capitals'] })
    expect(res.byCode).toEqual({
      capital_missing_marker: 1,
      capital_outside_kingdom: 1,
      kingdom_without_territory: 2,
      kingdom_without_capital: 1,
    })
    expect(res.bySeverity).toEqual({ error: 2, warning: 2, info: 1 })

    // Verifica ordenação por severidade: error -> warning -> info.
    expect(res.issues.map((i) => i.severity)).toEqual(['error', 'error', 'warning', 'warning', 'info'])
    expect(res.issues.find((i) => i.code === 'capital_outside_kingdom')?.refs).toEqual([
      { type: 'state', id: 2 },
      { type: 'marker', id: 11 },
    ])
    expect(res.issues.find((i) => i.code === 'capital_missing_marker')?.refs).toEqual([{ type: 'state', id: 4 }])
  })

  it('respeita filtro checks e trunca em maxIssues mantendo contadores totais', () => {
    const base = makeGridWorld()
    const { compass } = overlayBoxes(base, 0)
    const w = makeGridWorld({
      states: [{ id: 1, name: 'Sem Terra', color: '#b5523b', capital: null }],
      markers: [
        { id: 1, kind: 'city', x: 150, y: 350, name: 'Cidade Afogada', notes: '' },
        { id: 2, kind: 'port', x: 850, y: 350, name: 'Porto Seco', notes: '' },
      ],
      labels: [
        { id: 3, text: 'Alpha', x: 500, y: 400, size: 22, rotation: 0 },
        { id: 4, text: 'Beta', x: 502, y: 402, size: 22, rotation: 0 },
        { id: 5, text: 'Norte', x: (compass.minX + compass.maxX) / 2, y: (compass.minY + compass.maxY) / 2, size: 18, rotation: 0 },
      ],
    })

    const full = auditLayout(w)
    expect(full.totalIssues).toBe(6)
    expect(full.truncated).toBe(false)
    expect(full.bySeverity).toEqual({ error: 2, warning: 3, info: 1 })

    const capped = auditLayout(w, { maxIssues: 2 })
    expect(capped.issues).toHaveLength(2)
    expect(capped.issues.every((i) => i.severity === 'error')).toBe(true)
    expect(capped.totalIssues).toBe(6)
    expect(capped.truncated).toBe(true)
    expect(capped.bySeverity).toEqual(full.bySeverity)
    expect(capped.byCode).toEqual(full.byCode)

    const filtered = auditLayout(w, { checks: ['labelOverlap', 'capitals'] })
    expect(filtered.issues.every((i) => i.check === 'labelOverlap' || i.check === 'capitals')).toBe(true)
    expect(filtered.totalIssues).toBe(3)
  })
})
