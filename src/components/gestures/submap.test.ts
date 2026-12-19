import { describe, expect, it } from 'vitest'
import type { CropRect } from '../../core/kingdoms'
import type { World } from '../../core/world'
import { cursorForSubmapHandle, hitSubmapHandle, startSubmap } from './submap'
import type { GestureEnv } from './types'

function fakeEnv(width = 1000, height = 625, worldPerPx = 1): GestureEnv {
  const world = { width, height } as World
  return {
    world: () => world,
    brush: () => {
      throw new Error('unused')
    },
    layers: () => {
      throw new Error('unused')
    },
    renderer: () => null,
    commit: () => {},
    selection: () => null,
    select: () => {},
    worldPerPx: () => worldPerPx,
  }
}

describe('hitSubmapHandle & cursorForSubmapHandle', () => {
  const rect: CropRect = { minX: 100, minY: 100, maxX: 300, maxY: 250 }

  it('prioriza cantos antes de bordas e interior', () => {
    expect(hitSubmapHandle(rect, 102, 102, 8)).toBe('nw')
    expect(hitSubmapHandle(rect, 302, 98, 8)).toBe('ne')
    expect(hitSubmapHandle(rect, 298, 252, 8)).toBe('se')
    expect(hitSubmapHandle(rect, 99, 251, 8)).toBe('sw')
  })

  it('detecta bordas e interior', () => {
    expect(hitSubmapHandle(rect, 200, 101, 8)).toBe('n')
    expect(hitSubmapHandle(rect, 200, 249, 8)).toBe('s')
    expect(hitSubmapHandle(rect, 101, 175, 8)).toBe('w')
    expect(hitSubmapHandle(rect, 299, 175, 8)).toBe('e')
    expect(hitSubmapHandle(rect, 200, 175, 8)).toBe('move')
    expect(hitSubmapHandle(rect, 50, 50, 8)).toBeNull()
  })

  it('mapeia cada alça para o cursor CSS esperado', () => {
    expect(cursorForSubmapHandle('nw')).toBe('nwse-resize')
    expect(cursorForSubmapHandle('se')).toBe('nwse-resize')
    expect(cursorForSubmapHandle('ne')).toBe('nesw-resize')
    expect(cursorForSubmapHandle('sw')).toBe('nesw-resize')
    expect(cursorForSubmapHandle('n')).toBe('ns-resize')
    expect(cursorForSubmapHandle('s')).toBe('ns-resize')
    expect(cursorForSubmapHandle('e')).toBe('ew-resize')
    expect(cursorForSubmapHandle('w')).toBe('ew-resize')
    expect(cursorForSubmapHandle('move')).toBe('move')
    expect(cursorForSubmapHandle(null)).toBe('crosshair')
  })
})

describe('startSubmap', () => {
  it('cria um novo recorte ao arrastar fora e limpa em clique sem arraste', () => {
    const env = fakeEnv()
    const previews: (CropRect | null)[] = []
    let committed: CropRect | null | undefined

    const g1 = startSubmap(env, null, 100, 100, (r) => previews.push(r), (r) => {
      committed = r
    })
    g1.move(260, 220)
    g1.end(true)
    expect(previews.at(-1)).toEqual({ minX: 100, minY: 100, maxX: 260, maxY: 220 })
    expect(committed).toEqual({ minX: 100, minY: 100, maxX: 260, maxY: 220 })

    committed = undefined
    const g2 = startSubmap(env, null, 100, 100, () => {}, (r) => {
      committed = r
    })
    g2.end(true)
    expect(committed).toBeNull()
  })

  it('move e redimensiona respeitando limites do mapa e lado mínimo', () => {
    const env = fakeEnv(500, 400)
    const initial: CropRect = { minX: 100, minY: 100, maxX: 220, maxY: 200 }
    let committed: CropRect | null = null

    const moveG = startSubmap(env, initial, 160, 150, () => {}, (r) => {
      committed = r
    })
    moveG.move(900, 900)
    moveG.end(true)
    expect(committed).toEqual({ minX: 380, minY: 300, maxX: 500, maxY: 400 })

    committed = null
    const resizeG = startSubmap(env, initial, 100, 100, () => {}, (r) => {
      committed = r
    })
    // Tenta inverter passando minX/minY para além de maxX/maxY: deve travar no mínimo e clampSubmapCrop garante >= 32
    resizeG.move(400, 400)
    resizeG.end(true)
    expect(committed).not.toBeNull()
    expect(committed!.maxX - committed!.minX).toBeGreaterThanOrEqual(32)
    expect(committed!.maxY - committed!.minY).toBeGreaterThanOrEqual(32)
  })
})
