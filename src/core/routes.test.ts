import { describe, expect, it } from 'vitest'
import { Biome } from './biomes'
import { generate } from './generate'
import { addMarker, addRoute } from './items'
import { getMesh, isLand } from './mesh'
import { findCellPath, findRiverCrossings, findRoutePath, generateAllRoutes, generateRoads, generateSeaRoutes } from './routes'
import type { World } from './world'

const baseWorld = generate({ seed: 'rotas', width: 800, height: 500, continents: 2, waterPct: 45, cellCount: 2000, kingdoms: 4 })

function coastalCells(w: World): number[] {
  const mesh = getMesh(w)
  const out: number[] = []
  for (let i = 0; i < mesh.n; i++) {
    if (!isLand(w, i)) continue
    for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
      if (!isLand(w, mesh.nIdx[e])) {
        out.push(i)
        break
      }
    }
  }
  return out
}

describe('estradas e rotas marítimas', () => {
  it('estrada terrestre nunca passa por água e rota marítima passa apenas por água', () => {
    const withRoads = generateRoads(baseWorld)
    const landRoutes = withRoads.routes.filter((r) => r.kind !== 'sea')
    expect(landRoutes.length).toBeGreaterThan(0)

    const mesh = getMesh(withRoads)
    for (const r of landRoutes) {
      for (let i = 0; i < r.points.length; i += 2) {
        const c = mesh.delaunay.find(r.points[i], r.points[i + 1])
        expect(isLand(withRoads, c)).toBe(true)
      }
    }

    // Coloca 3 portos em células costeiras afastadas no mesmo oceano e gera rotas marítimas.
    const coasts = coastalCells(withRoads)
    const picked: number[] = []
    for (const c of coasts) {
      if (picked.every((o) => Math.hypot(withRoads.points[2 * o] - withRoads.points[2 * c], withRoads.points[2 * o + 1] - withRoads.points[2 * c + 1]) > 120)) {
        picked.push(c)
        if (picked.length === 3) break
      }
    }
    expect(picked.length).toBe(3)
    let wPorts = withRoads
    for (const c of picked) {
      ;[wPorts] = addMarker(wPorts, 'port', wPorts.points[2 * c], wPorts.points[2 * c + 1])
    }

    const withSea = generateSeaRoutes(wPorts)
    const seaRoutes = withSea.routes.filter((r) => r.kind === 'sea')
    expect(seaRoutes.length).toBeGreaterThan(0)
    for (const r of seaRoutes) {
      for (let i = 0; i < r.points.length; i += 2) {
        const c = mesh.delaunay.find(r.points[i], r.points[i + 1])
        expect(isLand(withSea, c)).toBe(false)
      }
    }
  })

  it('estrada contorna pico alto quando há alternativa plana', () => {
    // Mundo plano sintético (grade regular 12x7 de terra) com cordilheira alta no centro e passagem livre embaixo.
    const cols = 12
    const rows = 7
    const n = cols * rows
    const points = new Float32Array(n * 2)
    const elevation = new Float32Array(n).fill(0.35)
    const biome = new Uint8Array(n).fill(Biome.Grassland)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        points[2 * idx] = 40 + c * 30
        points[2 * idx + 1] = 40 + r * 30
        // Barreira de picos na coluna 5-6 nas linhas 0..4 (linha 5..6 fica plana).
        if ((c === 5 || c === 6) && r <= 4) elevation[idx] = 0.99
      }
    }
    const flatWorld: World = {
      ...baseWorld,
      width: 450,
      height: 280,
      seaLevel: 0.2,
      points,
      elevation,
      biome,
      biomeOverride: new Uint8Array(n).fill(255),
      rivers: [],
      stateId: new Uint16Array(n),
      states: [],
      markers: [],
      labels: [],
      routes: [],
    }
    const start = 2 * cols + 1 // linha 2, col 1 (à esquerda da barreira)
    const goal = 2 * cols + 10 // linha 2, col 10 (à direita da barreira)
    const cells = findCellPath(flatWorld, start, goal, 'land')
    expect(cells).not.toBeNull()
    expect(cells!.every((c) => elevation[c] < 0.9)).toBe(true)
  })

  it('detecta ponte onde estrada cruza um rio', () => {
    const r = [...baseWorld.rivers].sort((a, b) => b.cells.length - a.cells.length)[0]
    expect(r).toBeDefined()
    expect(r.cells.length).toBeGreaterThanOrEqual(2)
    const midIdx = Math.max(1, Math.floor(r.cells.length / 2))
    const c0 = r.cells[midIdx - 1]
    const c1 = r.cells[midIdx]
    const mx = (baseWorld.points[2 * c0] + baseWorld.points[2 * c1]) / 2
    const my = (baseWorld.points[2 * c0 + 1] + baseWorld.points[2 * c1 + 1]) / 2
    const dx = baseWorld.points[2 * c1] - baseWorld.points[2 * c0]
    const dy = baseWorld.points[2 * c1 + 1] - baseWorld.points[2 * c0 + 1]
    const len = Math.hypot(dx, dy) || 1
    // Segmento perpendicular atravessando o segmento do rio.
    const nx = (-dy / len) * 20
    const ny = (dx / len) * 20
    const crossings = findRiverCrossings(baseWorld, [mx - nx, my - ny, mx + nx, my + ny])
    expect(crossings.length).toBeGreaterThanOrEqual(1)
    expect(Math.hypot(crossings[0].x - mx, crossings[0].y - my)).toBeLessThan(2)
  })

  it('é determinístico por seed e estradas auto não duplicam trechos', () => {
    const a = generateAllRoutes(baseWorld)
    const b = generateAllRoutes(baseWorld)
    expect(a.routes).toEqual(b.routes)

    // Cada aresta (par de pontos consecutivos) só aparece uma vez entre rotas automáticas.
    const edges = new Set<string>()
    for (const r of a.routes) {
      expect(r.auto).toBe(true)
      for (let i = 0; i + 3 < r.points.length; i += 2) {
        const p1 = `${r.points[i]},${r.points[i + 1]}`
        const p2 = `${r.points[i + 2]},${r.points[i + 3]}`
        const key = p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`
        expect(edges.has(key)).toBe(false)
        edges.add(key)
      }
    }
  })

  it('regerar preserva rotas manuais e substitui apenas as automáticas', () => {
    const first = generateRoads(baseWorld)
    const landIdx = first.biome.findIndex((_, i) => isLand(first, i))
    const landIdx2 = first.biome.findIndex((_, i) => i > landIdx + 20 && isLand(first, i))
    const [withManual, sel] = addRoute(
      first,
      'trail',
      [first.points[2 * landIdx], first.points[2 * landIdx + 1], first.points[2 * landIdx2], first.points[2 * landIdx2 + 1]],
      'Trilha dos Contrabandistas',
    )!
    const manual = withManual.routes.find((r) => r.id === sel.id)!
    expect(manual.auto).toBeUndefined()

    const regen = generateAllRoutes(withManual)
    expect(regen.routes.find((r) => r.id === manual.id)).toEqual(manual)
    expect(regen.routes.some((r) => r.auto)).toBe(true)
  })

  it('rotas marítimas descartam portos isolados sem acesso ao mesmo mar', () => {
    const mesh = getMesh(baseWorld)
    // Encontra uma célula de terra longe da água (nenhum vizinho em 2 anéis é água).
    let inland = -1
    for (let i = 0; i < mesh.n; i++) {
      if (!isLand(baseWorld, i)) continue
      let nearWater = false
      for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) {
        const v = mesh.nIdx[e]
        if (!isLand(baseWorld, v)) nearWater = true
        for (let e2 = mesh.nOff[v]; !nearWater && e2 < mesh.nOff[v + 1]; e2++) {
          if (!isLand(baseWorld, mesh.nIdx[e2])) nearWater = true
        }
      }
      if (!nearWater) {
        inland = i
        break
      }
    }
    expect(inland).toBeGreaterThanOrEqual(0)
    const coast = coastalCells(baseWorld)[0]
    // Remove portos automáticos pré-existentes para testar exatamente 1 porto costeiro + 1 isolado.
    let w = { ...baseWorld, markers: baseWorld.markers.filter((m) => m.kind !== 'port') }
    ;[w] = addMarker(w, 'port', w.points[2 * inland], w.points[2 * inland + 1])
    ;[w] = addMarker(w, 'port', w.points[2 * coast], w.points[2 * coast + 1])
    // Só 1 porto tem acesso ao mar -> nenhuma rota marítima criada.
    const out = generateSeaRoutes(w)
    expect(out.routes.filter((r) => r.kind === 'sea')).toEqual([])
    expect(findRoutePath(w, 'sea', { x: w.points[2 * inland], y: w.points[2 * inland + 1] }, { x: w.points[2 * coast], y: w.points[2 * coast + 1] })).toBeNull()
  })

  it('conecta cidades em ilhas separadas (sem reinos) e preserva âncora em nó intermediário de grau 2', () => {
    // Grade 10x6 com duas ilhas horizontais separadas por um estreito de água na linha 3.
    const cols = 10
    const rows = 6
    const n = cols * rows
    const points = new Float32Array(n * 2)
    const elevation = new Float32Array(n).fill(0.4)
    const biome = new Uint8Array(n).fill(Biome.Grassland)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        points[2 * idx] = 20 + c * 30
        points[2 * idx + 1] = 20 + r * 30
        if (r === 2) {
          elevation[idx] = 0.05
          biome[idx] = Biome.Ocean
        }
      }
    }
    let w: World = {
      ...baseWorld,
      width: 350,
      height: 220,
      seaLevel: 0.2,
      points,
      elevation,
      biome,
      biomeOverride: new Uint8Array(n).fill(255),
      rivers: [],
      stateId: new Uint16Array(n),
      states: [],
      markers: [],
      labels: [],
      routes: [],
    }
    // Ilha superior (linha 1): 3 cidades em linha; a do meio tem deslocamento (+4, +3) da célula para testar âncora grau 2.
    ;[w] = addMarker(w, 'city', 50, 50)
    ;[w] = addMarker(w, 'city', 144, 53)
    ;[w] = addMarker(w, 'city', 230, 50)
    // Ilha inferior (linha 4): 2 cidades afastadas entre si (mais perto das cidades da ilha de cima através do estreito!).
    ;[w] = addMarker(w, 'city', 50, 140)
    ;[w] = addMarker(w, 'city', 230, 140)

    const out = generateRoads(w)
    // Deve conectar ambas as ilhas (ao menos 2 rotas separadas: 1 na ilha de cima, 1 na ilha de baixo).
    expect(out.routes.length).toBeGreaterThanOrEqual(2)
    const hasTopAnchor = out.routes.some((r) => {
      for (let i = 0; i + 1 < r.points.length; i += 2) {
        if (r.points[i] === 144 && r.points[i + 1] === 53) return true
      }
      return false
    })
    expect(hasTopAnchor).toBe(true)
    const hasBottomRoad = out.routes.some((r) => r.points.some((v, idx) => idx % 2 === 1 && v >= 130))
    expect(hasBottomRoad).toBe(true)
  })
})
