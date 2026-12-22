import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generate } from '../core/generate'
import { createSubmap } from '../core/submap'
import { DEFAULT_LAYERS } from './draw'

const iconLoadListeners = new Set<() => void>()
const drawWorldSpy = vi.fn()
const drawMapContentSpy = vi.fn()
const drawMapFurnitureSpy = vi.fn()

vi.mock('./iconImages', () => ({
  iconImage: () => null,
  iconsReady: () => Promise.resolve(),
  onIconLoad: (fn: () => void) => {
    iconLoadListeners.add(fn)
    return () => iconLoadListeners.delete(fn)
  },
}))

vi.mock('./fonts', () => ({
  MAP_FONT: 'serif',
  fontsReady: () => Promise.resolve(),
}))

vi.mock('./draw', async () => {
  const actual = await vi.importActual<typeof import('./draw')>('./draw')
  return {
    ...actual,
    drawWorld: (...args: unknown[]) => drawWorldSpy(...args),
  }
})

vi.mock('./decor', async () => {
  const actual = await vi.importActual<typeof import('./decor')>('./decor')
  return {
    ...actual,
    drawMapContent: (...args: unknown[]) => drawMapContentSpy(...args),
    drawMapFurniture: (...args: unknown[]) => drawMapFurnitureSpy(...args),
  }
})

import { createRenderer } from './renderer'
import { centerOn, framePad, HOME } from './view'

function makeFakeCanvas(clientWidth = 800, clientHeight = 500) {
  const calls: string[] = []
  const ctx = {
    canvas: null as unknown,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(() => calls.push('drawImage')),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    getTransform: vi.fn(() => 'matrix'),
    strokeRect: vi.fn(() => calls.push('strokeRect')),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((t: string) => ({ width: t.length * 6 })),
    setLineDash: vi.fn(),
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingQuality: 'high',
  }
  const canvas = {
    width: clientWidth,
    height: clientHeight,
    clientWidth,
    clientHeight,
    getContext: vi.fn(() => ctx),
    __ctx: ctx,
    __calls: calls,
  }
  ctx.canvas = canvas
  return canvas
}

describe('renderer — cache e invalidação de insets LOD', () => {
  const rafQueue: FrameRequestCallback[] = []
  const origWindow = globalThis.window
  const origDocument = globalThis.document
  const origResizeObserver = globalThis.ResizeObserver
  const origMatchMedia = globalThis.matchMedia
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame

  beforeEach(() => {
    rafQueue.length = 0
    iconLoadListeners.clear()
    drawWorldSpy.mockReset()
    drawMapContentSpy.mockReset()
    drawMapFurnitureSpy.mockReset()

    vi.stubGlobal('window', {
      devicePixelRatio: 1,
      setTimeout: globalThis.setTimeout.bind(globalThis),
    })
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') return makeFakeCanvas(400, 300)
        throw new Error(`Unexpected tag ${tag}`)
      },
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', () => ({
      addEventListener() {},
      removeEventListener() {},
    }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (origWindow !== undefined) globalThis.window = origWindow
    if (origDocument !== undefined) globalThis.document = origDocument
    if (origResizeObserver !== undefined) globalThis.ResizeObserver = origResizeObserver
    if (origMatchMedia !== undefined) globalThis.matchMedia = origMatchMedia
    if (origRaf !== undefined) globalThis.requestAnimationFrame = origRaf
    if (origCancelRaf !== undefined) globalThis.cancelAnimationFrame = origCancelRaf
  })

  const flushRaf = () => {
    while (rafQueue.length > 0) {
      const cb = rafQueue.shift()!
      cb(0)
    }
  }

  it('reutiliza cache offscreen do inset LOD e invalida quando onIconLoad dispara ou quando submapas mudam', () => {
    const parent = generate({ seed: 'lod-test', width: 1000, height: 625, continents: 1, waterPct: 45, cellCount: 300, kingdoms: 1 })
    const crop = { minX: 300, minY: 180, maxX: 700, maxY: 430 }
    const child = createSubmap(parent, { crop, size: 'small', detail: 0.2 })

    const mainCanvas = makeFakeCanvas(800, 500)
    const renderer = createRenderer(mainCanvas as unknown as HTMLCanvasElement, DEFAULT_LAYERS)
    renderer.setWorld(parent)
    renderer.setSubmaps([{ id: 'sub-1', label: 'Região', crop, world: child }], true)

    // Zoom na região para coverage > LOD_FADE_START (alpha > 0)
    const pad = framePad(parent, DEFAULT_LAYERS.frame)
    const zoomed = centerOn(HOME, parent.width, parent.height, pad, 800, 500, 500, 305, 1.5)
    renderer.draw(zoomed)
    flushRaf()

    // drawWorld deve ter sido chamado 1x para o pai + 1x para o inset filho
    const childDrawsAfterFirst = drawWorldSpy.mock.calls.filter((c) => c[1] === child).length
    expect(childDrawsAfterFirst).toBe(1)

    // Segundo paint (pan leve) deve reaproveitar o insetCache sem chamar drawWorld para o filho de novo
    renderer.draw({ ...zoomed, x: zoomed.x + 5 })
    flushRaf()
    expect(drawWorldSpy.mock.calls.filter((c) => c[1] === child).length).toBe(1)

    // Quando um ícone customizado termina de carregar, onIconLoad deve invalidar o insetCache e redesenhar o filho
    expect(iconLoadListeners.size).toBe(1)
    for (const fn of iconLoadListeners) fn()
    flushRaf()
    expect(drawWorldSpy.mock.calls.filter((c) => c[1] === child).length).toBe(2)

    // Remover o submapa limpa o cache e não desenha mais o filho
    drawWorldSpy.mockClear()
    renderer.setSubmaps([], true)
    flushRaf()
    expect(drawWorldSpy.mock.calls.filter((c) => c[1] === child).length).toBe(0)

    renderer.destroy()
  })

  it('inset de submapa com forma: recorta pela forma e traça o contorno na moldura', () => {
    const parent = generate({ seed: 'lod-shape', width: 1000, height: 625, continents: 1, waterPct: 45, cellCount: 300, kingdoms: 1 })
    const crop = { minX: 300, minY: 180, maxX: 700, maxY: 430 }
    const plain = createSubmap(parent, { crop, size: 'small', detail: 0.2 })
    const outline = [[[10, 10, 200, 10, 10, 200]]]
    const child = { ...plain, params: { ...plain.params, region: { ...plain.params.region!, outline } } }

    const mainCanvas = makeFakeCanvas(800, 500)
    const ctx = mainCanvas.__ctx
    const renderer = createRenderer(mainCanvas as unknown as HTMLCanvasElement, DEFAULT_LAYERS)
    renderer.setWorld(parent)
    renderer.setSubmaps([{ id: 'sub-1', label: '', crop, world: child }], true)
    const pad = framePad(parent, DEFAULT_LAYERS.frame)
    renderer.draw(centerOn(HOME, parent.width, parent.height, pad, 800, 500, 500, 305, 1.5))
    flushRaf()

    expect(ctx.translate).toHaveBeenCalledWith(crop.minX, crop.minY)
    expect(ctx.scale).toHaveBeenCalledWith(400 / child.width, 250 / child.height)
    expect(ctx.moveTo).toHaveBeenCalledWith(10, 10)
    expect(ctx.setTransform).toHaveBeenCalledWith('matrix') // back to parent units before clip/stroke
    // Sem LOD só a moldura aparece, agora acompanhando o contorno.
    renderer.setSubmaps([{ id: 'sub-1', label: '', crop, world: child }])
    flushRaf()
    expect(ctx.stroke).toHaveBeenCalledTimes(1)
    renderer.destroy()
  })
})
