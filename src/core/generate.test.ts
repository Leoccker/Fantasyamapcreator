import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Biome, isWaterBiome } from './biomes'
import { commitSession, startSession, strokeTo } from './brush'
import { generate, type GenInput } from './generate'
import { buildMesh, coastEdges, getMesh, isLand } from './mesh'
import { CLIMATE_MODES, WORLD_TEMPLATES } from './world'

const small: GenInput = { seed: 'teste', width: 400, height: 300, continents: 2, waterPct: 60, cellCount: 2000 }

const waterShare = (w: ReturnType<typeof generate>) =>
  w.elevation.filter((h) => h < w.seaLevel).length / w.elevation.length

describe('generate', () => {
  it('mesma seed gera o mesmo mundo', () => {
    expect(generate(small)).toEqual(generate(small))
  })

  it('seed diferente gera alturas diferentes', () => {
    expect(generate({ ...small, seed: 'outra' }).elevation).not.toEqual(generate(small).elevation)
  })

  it('mudar só continentes não muda os pontos (streams independentes)', () => {
    expect(generate({ ...small, continents: 5 }).points).toEqual(generate(small).points)
  })

  it.each([30, 60, 80])('água fica perto de %i%%', (pct) => {
    expect(Math.abs(waterShare(generate({ ...small, waterPct: pct })) - pct / 100)).toBeLessThan(0.015)
  })

  it('alturas válidas e borda do mapa é mar', () => {
    const w = generate({ ...small, waterPct: 30 })
    expect(w.elevation.length).toBe(w.points.length / 2)
    expect(w.points.length / 2).toBeGreaterThanOrEqual(w.params.cellCount)
    expect(w.elevation.every((h) => h >= 0 && h <= 1)).toBe(true)
    let border = 0
    let wet = 0
    for (let i = 0; i < w.elevation.length; i++) {
      const x = w.points[2 * i] / w.width
      const y = w.points[2 * i + 1] / w.height
      if (Math.min(x, 1 - x, y, 1 - y) < 0.03) {
        border++
        if (w.elevation[i] < w.seaLevel) wet++
      }
    }
    expect(wet / border).toBeGreaterThan(0.95)
  })
})

describe('mesh', () => {
  const w = generate(small)
  const m = buildMesh(w.points, w.width, w.height)

  it('toda célula tem vizinhos e a relação é simétrica', () => {
    for (let i = 0; i < m.n; i++) {
      expect(m.nOff[i + 1]).toBeGreaterThan(m.nOff[i])
      for (let k = m.nOff[i]; k < m.nOff[i + 1]; k++) {
        const j = m.nIdx[k]
        expect(Array.from(m.nIdx.subarray(m.nOff[j], m.nOff[j + 1]))).toContain(i)
      }
    }
  })

  it('costa existe e vem em segmentos de 4 números', () => {
    const e = coastEdges(w, m)
    expect(e.length).toBeGreaterThan(0)
    expect(e.length % 4).toBe(0)
  })
})

function countLandIslands(w: ReturnType<typeof generate>): number {
  const mesh = getMesh(w)
  const seen = new Uint8Array(mesh.n)
  let count = 0
  for (let i = 0; i < mesh.n; i++) {
    if (seen[i] || !isLand(w, i)) continue
    count++
    seen[i] = 1
    const q = [i]
    for (let k = 0; k < q.length; k++) {
      const u = q[k]
      for (let e = mesh.nOff[u]; e < mesh.nOff[u + 1]; e++) {
        const v = mesh.nIdx[e]
        if (!seen[v] && isLand(w, v)) {
          seen[v] = 1
          q.push(v)
        }
      }
    }
  }
  return count
}

describe('compatibilidade byte-a-byte e tipos de mundo/clima', () => {
  it('semente antiga preserva relevo/rios/reinos byte-a-byte ao v9 (e hash exato com placesDensity: none)', () => {
    const baseInput: GenInput = { seed: 'compat-v9', width: 400, height: 300, continents: 2, waterPct: 60, cellCount: 1500, kingdoms: 2 }
    const v9 = generate({ ...baseInput, placesDensity: 'none' })
    const w = generate(baseInput)
    const explicit = generate({ ...baseInput, template: 'continents', climate: 'northCold', placesDensity: 'normal' })
    expect(explicit).toEqual(w)
    expect(w.params.template).toBeUndefined()
    expect(w.params.climate).toBeUndefined()
    expect(w.params.placesDensity).toBeUndefined()

    // Com placesDensity: 'none', o snapshot completo continua 100% idêntico byte-a-byte ao v9.
    const v9Payload = JSON.stringify({
      seaLevel: v9.seaLevel,
      points: [...v9.points],
      elevation: [...v9.elevation],
      biome: [...v9.biome],
      rivers: v9.rivers.map((r) => ({ cells: r.cells, flow: r.flow })),
      stateId: [...v9.stateId],
      states: v9.states,
      markers: v9.markers,
      labels: v9.labels,
      nextId: v9.nextId,
    })
    expect(createHash('sha256').update(v9Payload).digest('hex')).toBe('c6152261e2d1ffd253d2426079271e7ebb0348c0831a900ee0708749e3318d35')

    // No padrão ('normal'), terreno, rios, reinos e rótulos permanecem idênticos ao v9, somando os novos lugares automáticos.
    expect(w.seaLevel).toBe(v9.seaLevel)
    expect(w.points).toEqual(v9.points)
    expect(w.elevation).toEqual(v9.elevation)
    expect(w.biome).toEqual(v9.biome)
    expect(w.rivers).toEqual(v9.rivers)
    expect(w.stateId).toEqual(v9.stateId)
    expect(w.states).toEqual(v9.states)
    expect(w.labels).toEqual(v9.labels)
    expect(w.markers.some((m) => m.kind !== 'capital' && m.kind !== 'town')).toBe(true)
  })

  it.each(WORLD_TEMPLATES)('template "%s" gera um mapa válido e determinístico', (template) => {
    const input: GenInput = { ...small, template, waterPct: template === 'inland' ? 15 : 55 }
    const a = generate(input)
    const b = generate(input)
    expect(a).toEqual(b)
    expect(a.elevation.every((h) => h >= 0 && h <= 1)).toBe(true)
    expect(a.biome.some((bi) => !isWaterBiome(bi))).toBe(true)
  })

  it('inland tem terra nas 4 bordas e zero oceano, formando lagos internos', () => {
    const w = generate({ ...small, template: 'inland', waterPct: 15 })
    expect(w.biome.includes(Biome.Ocean)).toBe(false)
    expect(w.biome.includes(Biome.Lake)).toBe(true)

    const sides = { top: 0, bottom: 0, left: 0, right: 0 }
    const landSides = { top: 0, bottom: 0, left: 0, right: 0 }
    for (let i = 0; i < w.elevation.length; i++) {
      const u = w.points[2 * i] / w.width
      const v = w.points[2 * i + 1] / w.height
      const land = isLand(w, i)
      if (v < 0.04) {
        sides.top++
        if (land) landSides.top++
      }
      if (v > 0.96) {
        sides.bottom++
        if (land) landSides.bottom++
      }
      if (u < 0.04) {
        sides.left++
        if (land) landSides.left++
      }
      if (u > 0.96) {
        sides.right++
        if (land) landSides.right++
      }
    }
    expect(landSides.top / sides.top).toBeGreaterThan(0.95)
    expect(landSides.bottom / sides.bottom).toBeGreaterThan(0.95)
    expect(landSides.left / sides.left).toBeGreaterThan(0.95)
    expect(landSides.right / sides.right).toBeGreaterThan(0.95)

    // waterPct baixo (5%) também gera mapa válido sem oceano e com terra nas 4 bordas.
    const dryInland = generate({ ...small, template: 'inland', waterPct: 5 })
    expect(dryInland.biome.includes(Biome.Ocean)).toBe(false)
    const dryWaterPct = Array.from(dryInland.biome).filter((b) => isWaterBiome(b)).length / dryInland.biome.length
    expect(dryWaterPct).toBeLessThan(0.15)
  })

  it('coast tem mar na borda norte e terra tocando a borda sul', () => {
    const w = generate({ ...small, template: 'coast', waterPct: 50 })
    let north = 0
    let northSea = 0
    let south = 0
    let southLand = 0
    for (let i = 0; i < w.elevation.length; i++) {
      const v = w.points[2 * i + 1] / w.height
      if (v < 0.05) {
        north++
        if (w.biome[i] === Biome.Ocean) northSea++
      } else if (v > 0.95) {
        south++
        if (isLand(w, i)) southLand++
      }
    }
    expect(northSea / north).toBeGreaterThan(0.95)
    expect(southLand / south).toBeGreaterThan(0.9)
  })

  it('archipelago tem mais ilhas que pangea', () => {
    const arch = generate({ ...small, template: 'archipelago', continents: 3, waterPct: 62 })
    const pang = generate({ ...small, template: 'pangea', waterPct: 55 })
    expect(countLandIslands(arch)).toBeGreaterThan(countLandIslands(pang))
  })

  it.each(CLIMATE_MODES)('clima "%s" gera mapa válido e determinístico', (climate) => {
    const a = generate({ ...small, template: 'inland', waterPct: 10, climate })
    const b = generate({ ...small, template: 'inland', waterPct: 10, climate })
    expect(a).toEqual(b)
  })

  it('southCold inverte o gradiente norte/sul e equatorial esfria nos dois polos', () => {
    const coldBiomes = new Set<number>([Biome.Snow, Biome.Tundra, Biome.Taiga])
    const coldShare = (w: ReturnType<typeof generate>, vMin: number, vMax: number) => {
      let total = 0
      let cold = 0
      for (let i = 0; i < w.biome.length; i++) {
        if (!isLand(w, i)) continue
        const v = w.points[2 * i + 1] / w.height
        if (v < vMin || v > vMax) continue
        total++
        if (coldBiomes.has(w.biome[i])) cold++
      }
      return total ? cold / total : 0
    }

    const north = generate({ ...small, template: 'inland', waterPct: 10, climate: 'northCold' })
    const south = generate({ ...small, template: 'inland', waterPct: 10, climate: 'southCold' })
    const eq = generate({ ...small, template: 'inland', waterPct: 10, climate: 'equatorial' })
    const temp = generate({ ...small, template: 'inland', waterPct: 10, climate: 'temperate' })

    expect(coldShare(north, 0, 0.25)).toBeGreaterThan(coldShare(north, 0.75, 1))
    expect(coldShare(south, 0.75, 1)).toBeGreaterThan(coldShare(south, 0, 0.25))
    expect(coldShare(eq, 0, 0.2)).toBeGreaterThan(coldShare(eq, 0.4, 0.6))
    expect(coldShare(eq, 0.8, 1)).toBeGreaterThan(coldShare(eq, 0.4, 0.6))
    // Temperado não tem polos frios fortes no norte nem no sul.
    expect(Math.abs(coldShare(temp, 0, 0.25) - coldShare(temp, 0.75, 1))).toBeLessThan(0.25)

    // Esculpir relevo preserva o clima e template do mapa.
    const s = startSession(south, 'raise')
    strokeTo(s, 200, 150, { radius: 25, strength: 0.4, biome: Biome.Forest, state: 0, marker: 'city' })
    const sculpted = commitSession(s)!
    expect(sculpted.biome.includes(Biome.Ocean)).toBe(false)
    expect(coldShare(sculpted, 0.75, 1)).toBeGreaterThan(coldShare(sculpted, 0, 0.25))
  })
})
