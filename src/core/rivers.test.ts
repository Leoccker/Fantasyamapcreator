import { describe, expect, it } from 'vitest'
import { Biome, isWaterBiome } from './biomes'
import { commitSession, startSession, strokeTo } from './brush'
import { generate } from './generate'
import { createHistory } from './history'
import { addRiver, addRoute, hasHandEdits, hitTest, patchItem, removeItem } from './items'
import { getMesh, isLand } from './mesh'
import {
  computeManualRiverFlow,
  findRiverCellPath,
  findRiverPath,
  mergeDerivedRivers,
  reconcileManualRivers,
  riverLengthUnits,
  riverMaxFlow,
  riverPolyline,
  riverWidthClass,
  snapRiverTarget,
  stitchRiverCells,
} from './rivers'
import { findRiverCrossings } from './routes'
import { parseWorld, serializeWorld } from './world'

const base = generate({ seed: 'rios-manuais', width: 600, height: 400, continents: 2, waterPct: 50, cellCount: 2000, kingdoms: 2 })

function findHighLandPoint(w: typeof base): { x: number; y: number; cell: number } {
  let best = -1
  let bestElev = -1
  for (let i = 0; i < w.elevation.length; i++) {
    if (!isLand(w, i)) continue
    if (w.elevation[i] > bestElev) {
      bestElev = w.elevation[i]
      best = i
    }
  }
  return { x: w.points[2 * best], y: w.points[2 * best + 1], cell: best }
}

describe('rios desenhados à mão', () => {
  it('traça rio descendo o relevo sem alterar elevation e termina em água ou outro rio', () => {
    const src = findHighLandPoint(base)
    const cells = findRiverPath(base, [{ x: src.x, y: src.y }], true)
    expect(cells).not.toBeNull()
    expect(cells!.length).toBeGreaterThanOrEqual(2)

    const existing = new Set(base.rivers.flatMap((r) => r.cells))
    const end = cells![cells!.length - 1]
    expect(isWaterBiome(base.biome[end]) || existing.has(end)).toBe(true)

    const added = addRiver(base, cells!, { name: 'Rio das Brumas', width: 'wide' })
    expect(added).not.toBeNull()
    const [next, sel] = added!
    expect(next.elevation).toBe(base.elevation) // não muta relevo
    expect(sel.type).toBe('river')
    expect(hasHandEdits(next)).toBe(true)
    const river = next.rivers.find((r) => r.id === sel.id)!
    expect(river.auto).toBeUndefined()
    expect(river.name).toBe('Rio das Brumas')
    expect(riverLengthUnits(next, river)).toBeGreaterThan(0)
  })

  it('rio manual sobrevive a pincel de elevação e a salvar/abrir; apagar rio e undo funcionam em 1 passo', () => {
    const src = findHighLandPoint(base)
    const cells = findRiverPath(base, [{ x: src.x, y: src.y }], true)!
    const [withManual, sel] = addRiver(base, cells, {
      name: 'Rio Eterno',
      waypoints: [src.x, src.y, base.points[2 * cells[cells.length - 1]], base.points[2 * cells[cells.length - 1] + 1]],
    })!

    // Esculpir relevo ao lado (raise) roda deriveFeatures — o rio manual precisa continuar existindo!
    const s = startSession(withManual, 'raise')
    strokeTo(s, src.x + 20, src.y + 15, { radius: 28, strength: 0.5, biome: Biome.Forest, state: 0, marker: 'city' })
    const sculpted = commitSession(s)!
    expect(sculpted.rivers.some((r) => r.id === sel.id && r.name === 'Rio Eterno' && !r.auto)).toBe(true)

    // Roundtrip salvar/abrir preserva o rio manual
    const reloaded = parseWorld(serializeWorld(sculpted))
    expect(reloaded).toEqual(sculpted)
    expect(reloaded.rivers.some((r) => r.id === sel.id && r.name === 'Rio Eterno')).toBe(true)

    // Hit-test encontra o rio manual e detecta ponte quando uma estrada o cruza
    const manual = reloaded.rivers.find((r) => r.id === sel.id)!
    const poly = riverPolyline(reloaded, manual)
    const midIdx = Math.floor(poly.length / 4) * 2
    const mx = poly[midIdx]
    const my = poly[midIdx + 1]
    expect(hitTest(reloaded, mx, my, 8, { markers: false, labels: false, roads: false, seaRoutes: false, rivers: true })).toEqual(sel)

    const [withCross] = addRoute(reloaded, 'road', [mx - 25, my - 25, mx + 25, my + 25])!
    expect(findRiverCrossings(withCross, [mx - 25, my - 25, mx + 25, my + 25]).length).toBeGreaterThan(0)

    // Apagar rio manual e rio gerado + desfazer/refazer em 1 passo
    const history = createHistory<typeof base>()
    history.push(withManual)
    const afterDelete = removeItem(withManual, sel)
    expect(afterDelete.rivers.some((r) => r.id === sel.id)).toBe(false)
    const undone = history.undo(afterDelete)!
    expect(undone.rivers.some((r) => r.id === sel.id)).toBe(true)
    const redone = history.redo(undone)!
    expect(redone.rivers.some((r) => r.id === sel.id)).toBe(false)

    // Apagar rio automático funciona
    const autoRiver = base.rivers.find((r) => r.auto)!
    const withoutAuto = removeItem(base, { type: 'river', id: autoRiver.id })
    expect(withoutAuto.rivers.some((r) => r.id === autoRiver.id)).toBe(false)
  })

  it('renomear um rio automático remove auto e protege contra edições de relevo', () => {
    const autoRiver = base.rivers.find((r) => r.auto)!
    const renamed = patchItem(base, { type: 'river', id: autoRiver.id }, { name: 'Rio Real' })
    const target = renamed.rivers.find((r) => r.id === autoRiver.id)!
    expect(target.name).toBe('Rio Real')
    expect(target.auto).toBeUndefined()

    const s = startSession(renamed, 'raise')
    strokeTo(s, base.width / 2, base.height / 2, { radius: 24, strength: 0.4, biome: Biome.Forest, state: 0, marker: 'city' })
    const sculpted = commitSession(s)!
    expect(sculpted.rivers.some((r) => r.id === autoRiver.id && r.name === 'Rio Real')).toBe(true)
  })

  it('no template inland, rio manual pode escoar até um lago ou sair pela borda do mapa', () => {
    const inland = generate({ seed: 'inland-rio', width: 500, height: 350, continents: 2, waterPct: 10, cellCount: 1500, template: 'inland' })
    const src = findHighLandPoint(inland)
    const cells = findRiverPath(inland, [{ x: src.x, y: src.y }], true)
    expect(cells).not.toBeNull()
    const mesh = getMesh(inland)
    const existing = new Set(inland.rivers.flatMap((r) => r.cells))
    const end = cells![cells!.length - 1]
    expect(isWaterBiome(inland.biome[end]) || existing.has(end) || mesh.isHull[end] === 1).toBe(true)
  })

  it('pathfinding desvia de morro alto por um vale mais baixo (grade sintética)', () => {
    // Grade regular 7x5 toda de terra: coluna central (x=3) é uma muralha alta (0.95) com um vale raso (0.45) na linha y=4.
    const cols = 7
    const rows = 5
    const n = cols * rows
    const points = new Float32Array(n * 2)
    const elevation = new Float32Array(n).fill(0.45)
    const biome = new Uint8Array(n).fill(Biome.Grassland)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        points[2 * idx] = 20 + c * 20
        points[2 * idx + 1] = 20 + r * 20
        if (c === 3 && r < 4) elevation[idx] = 0.95
      }
    }
    const synthetic = { points, elevation, seaLevel: 0.2, biome, width: 200, height: 140 }
    const start = 1 * cols + 1 // (c=1, r=1)
    const goal = 1 * cols + 5 // (c=5, r=1)
    const path = findRiverCellPath(synthetic, start, goal)
    expect(path).not.toBeNull()
    // Deve contornar pela passagem baixa (r=4, c=3) em vez de subir a muralha de 0.95!
    expect(path!.every((c) => elevation[c] < 0.9)).toBe(true)
    expect(path!).toContain(4 * cols + 3)
  })

  it('multi-âncora, autoDrain: false, corte de laços, nascente em água e foz em água profunda', () => {
    // Nascente em água é rejeitada.
    const waterCell = Array.from(base.biome).findIndex((b) => isWaterBiome(b))
    expect(findRiverPath(base, [{ x: base.points[2 * waterCell], y: base.points[2 * waterCell + 1] }], true)).toBeNull()

    // Ponto final em água profunda (não costeira) é resolvido para a célula costeira mais próxima.
    const mesh = getMesh(base)
    let deepWater = -1
    for (let i = 0; i < mesh.n; i++) {
      if (isLand(base, i)) continue
      let touches = false
      for (let e = mesh.nOff[i]; e < mesh.nOff[i + 1]; e++) if (isLand(base, mesh.nIdx[e])) touches = true
      if (!touches) {
        deepWater = i
        break
      }
    }
    expect(deepWater).toBeGreaterThanOrEqual(0)
    const snapped = snapRiverTarget(base, base.points[2 * deepWater], base.points[2 * deepWater + 1], 14)
    expect(snapped).not.toBeNull()
    expect(snapped!.kind).toBe('water')
    let snappedTouchesLand = false
    for (let e = mesh.nOff[snapped!.cell]; e < mesh.nOff[snapped!.cell + 1]; e++) {
      if (isLand(base, mesh.nIdx[e])) snappedTouchesLand = true
    }
    expect(snappedTouchesLand).toBe(true)

    // Multi-âncora com autoDrain: false respeita o destino escolhido sem estender até o mar.
    const src = findHighLandPoint(base)
    const neighborLand = Array.from(mesh.nIdx.subarray(mesh.nOff[src.cell], mesh.nOff[src.cell + 1])).find((c) => isLand(base, c))!
    const shortPath = findRiverPath(
      base,
      [
        { x: src.x, y: src.y },
        { x: base.points[2 * neighborLand], y: base.points[2 * neighborLand + 1] },
      ],
      false,
    )
    expect(shortPath).toEqual([src.cell, neighborLand])

    // stitchRiverCells remove duplicata na emenda e corta auto-laços.
    expect(stitchRiverCells([[1, 2, 3], [3, 4, 2, 5]])).toEqual([1, 2, 5])
  })

  it('reconcileManualRivers apara foz afundada e descarta rio submerso; mergeDerivedRivers deduplica e evita colisão de IDs', () => {
    const src = findHighLandPoint(base)
    const cells = findRiverPath(base, [{ x: src.x, y: src.y }], true)!
    const [withManual, sel] = addRiver(base, cells, { name: 'Rio Teste', width: 'medium' })!
    const manual = withManual.rivers.find((r) => r.id === sel.id)!

    // Simula rebaixamento que afunda a segunda metade do rio em oceano.
    const halfBiome = Uint8Array.from(base.biome)
    const cut = Math.max(1, Math.floor(manual.cells.length / 2))
    for (let k = cut; k < manual.cells.length; k++) halfBiome[manual.cells[k]] = Biome.Ocean
    const trimmed = reconcileManualRivers(halfBiome, [manual])
    expect(trimmed).toHaveLength(1)
    expect(trimmed[0].cells.length).toBe(cut + 1)
    expect(halfBiome[trimmed[0].cells[trimmed[0].cells.length - 1]]).toBe(Biome.Ocean)

    // Simula submersão total: rio é descartado.
    const allWater = new Uint8Array(base.biome.length).fill(Biome.Ocean)
    expect(reconcileManualRivers(allWater, [manual])).toEqual([])

    // mergeDerivedRivers descarta rio automático sobreposto (>=50%) e aloca IDs sem colidir com o manual.
    const dupAuto = { id: manual.id, cells: [...manual.cells], flow: [...manual.flow], auto: true as const }
    const otherAuto = { id: manual.id, cells: [0, 1, 2], flow: [5, 10, 15], auto: true as const }
    const merged = mergeDerivedRivers([manual], base.biome, [dupAuto, otherAuto])
    expect(merged.some((r) => r.id === manual.id && !r.auto)).toBe(true)
    expect(merged.filter((r) => r.auto)).toHaveLength(1)
    expect(new Set(merged.map((r) => r.id)).size).toBe(merged.length)
  })

  it('larguras narrow/medium/wide escalam vazão, e patchItem/removeItem mantêm identidade referencial em no-op', () => {
    const src = findHighLandPoint(base)
    const cells = findRiverPath(base, [{ x: src.x, y: src.y }], true)!
    const fNarrow = computeManualRiverFlow(base, cells, 'narrow')
    const fMed = computeManualRiverFlow(base, cells, 'medium')
    const fWide = computeManualRiverFlow(base, cells, 'wide')
    expect(fNarrow[fNarrow.length - 1]).toBeLessThan(fMed[fMed.length - 1])
    expect(fMed[fMed.length - 1]).toBeLessThan(fWide[fWide.length - 1])
    const maxFlow = Math.max(riverMaxFlow(base.rivers), fWide[fWide.length - 1])
    expect(riverWidthClass({ flow: fNarrow }, maxFlow)).toBe('narrow')
    expect(riverWidthClass({ flow: fMed }, maxFlow)).toBe('medium')
    expect(riverWidthClass({ flow: fWide }, maxFlow)).toBe('wide')

    const [withRiver, sel] = addRiver(base, cells, { name: 'Rio X' })!
    expect(patchItem(withRiver, sel, { name: 'Rio X' })).toBe(withRiver)
    const cleared = patchItem(withRiver, sel, { name: '' })
    expect(cleared.rivers.find((r) => r.id === sel.id)!.name).toBeUndefined()
    expect(removeItem(withRiver, { type: 'river', id: 999999 })).toBe(withRiver)
  })
})
