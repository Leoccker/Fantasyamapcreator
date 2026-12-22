import { describe, expect, it, vi } from 'vitest'
import type { SubmapDraft } from '../../render/submapOverlay'
import { createShapeDraft } from './shape'
import type { GestureEnv } from './types'

function setup() {
  const onClose = vi.fn<(p: number[] | null) => void>()
  let draft: SubmapDraft | null = null
  const shape = createShapeDraft({ worldPerPx: () => 1 } as GestureEnv, (d) => (draft = d), onClose)
  const click = (x: number, y: number) => shape.start(x, y).end(true)
  const closed = () => onClose.mock.calls.map((c) => c[0]).filter(Boolean)
  return { shape, click, closed, onClose, draft: () => draft }
}

describe('createShapeDraft', () => {
  it('laço: arrastar e soltar fecha', () => {
    const { shape, closed, draft } = setup()
    const g = shape.start(10, 10)
    g.move(60, 10)
    g.move(60, 60)
    g.end(true)
    expect(closed()).toEqual([[10, 10, 60, 10, 60, 60]])
    expect(draft()).toBeNull()
    expect(shape.hasPoints()).toBe(false)
  })

  it('vértices: clicar no primeiro fecha; Enter (finish) também; menos de 3 não fecha', () => {
    const { shape, click, closed } = setup()
    click(10, 10)
    click(100, 10)
    expect(shape.finish()).toBe(false)
    expect(shape.hasPoints()).toBe(true)
    click(100, 100)
    click(12, 11)
    click(210, 10)
    click(300, 10)
    click(300, 100)
    expect(shape.finish()).toBe(true)
    expect(closed()).toEqual([[10, 10, 100, 10, 100, 100], [210, 10, 300, 10, 300, 100]])
  })

  it('duplo clique no primeiro vértice fecha sem apagar a forma nem começar outra', () => {
    const { shape, click, onClose } = setup()
    click(10, 10)
    click(100, 10)
    click(100, 100)
    onClose.mockClear()
    click(10, 10)
    click(10, 10)
    expect(onClose.mock.calls).toEqual([[[10, 10, 100, 10, 100, 100]]])
    expect(shape.hasPoints()).toBe(false)
  })

  it('duplo clique fecha sem repetir o vértice', () => {
    const { click, closed } = setup()
    click(10, 10)
    click(100, 10)
    click(100, 100)
    click(100, 100)
    expect(closed()).toEqual([[10, 10, 100, 10, 100, 100]])
  })

  it('popPoint desfaz um vértice; arrasto cancelado volta aos pontos de antes', () => {
    const { shape, click, draft } = setup()
    click(10, 10)
    click(100, 10)
    const g = shape.start(100, 100)
    g.move(50, 100)
    g.end(false)
    expect(draft()?.points).toEqual([10, 10, 100, 10])
    shape.popPoint()
    expect(draft()?.points).toEqual([10, 10])
    shape.popPoint()
    expect(draft()).toBeNull()
    expect(shape.popPoint()).toBe(false)
  })

  it('Backspace durante o arrasto é ignorado: pontos e vértices seguem casados', () => {
    const { shape, click, draft } = setup()
    click(10, 10)
    click(100, 10)
    const g = shape.start(100, 100)
    expect(shape.popPoint()).toBe(false)
    g.move(50, 100)
    expect(shape.popPoint()).toBe(false)
    g.end(false)
    expect(draft()).toMatchObject({ points: [10, 10, 100, 10], anchors: [{ x: 10, y: 10 }, { x: 100, y: 10 }] })
    expect(shape.popPoint()).toBe(true)
    expect(draft()).toMatchObject({ points: [10, 10], anchors: [{ x: 10, y: 10 }] })
  })

  it('cancelar no meio do arrasto mata o gesto (troca de mapa)', () => {
    const { shape, closed, draft } = setup()
    const g = shape.start(10, 10)
    g.move(60, 60)
    shape.cancel()
    g.move(90, 10)
    g.end(true)
    expect(draft()).toBeNull()
    expect(closed()).toEqual([])
  })
})
