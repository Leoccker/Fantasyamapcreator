import { describe, expect, it, vi } from 'vitest'
import { createSubmapOverlay } from './submapOverlay'

function mockCtx(scale = 2) {
  const calls: string[] = []
  const ctx = {
    getTransform: () => ({ a: scale }),
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    rect: () => calls.push('rect'),
    moveTo: () => calls.push('moveTo'),
    lineTo: () => calls.push('lineTo'),
    closePath: () => calls.push('closePath'),
    arc: () => calls.push('arc'),
    setLineDash: () => calls.push('setLineDash'),
    fill: (rule?: string) => calls.push(`fill:${rule ?? 'nonzero'}`),
    stroke: () => calls.push('stroke'),
    strokeRect: () => calls.push('strokeRect'),
    fillRect: () => calls.push('fillRect'),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillText: vi.fn((text: string) => calls.push(`text:${text}`)),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

describe('createSubmapOverlay', () => {
  it('não desenha nada quando estado é null ou retângulo vazio', () => {
    const ov = createSubmapOverlay()
    const { ctx, calls } = mockCtx()
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })
    expect(calls).toHaveLength(0)

    ov.setState({ rect: { minX: 10, minY: 10, maxX: 10, maxY: 50 }, widthKm: 0, heightKm: 40 })
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })
    expect(calls).toHaveLength(0)
  })

  it('desenha máscara evenodd, moldura, 8 alças e badge de dimensões em km', () => {
    const ov = createSubmapOverlay()
    const { ctx, calls } = mockCtx(2)
    ov.setState({
      rect: { minX: 100, minY: 80, maxX: 400, maxY: 280 },
      widthKm: 300,
      heightKm: 200,
      activeHandle: 'se',
      worldWidth: 1000,
      worldHeight: 625,
    })
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })

    expect(calls).toContain('fill:evenodd')
    // Halo + borda + 8 alças + badge = 11 strokeRect
    expect(calls.filter((c) => c === 'strokeRect')).toHaveLength(11)
    expect(calls).toContain('text:300 km × 200 km')
  })

  it('pula a máscara externa quando worldWidth/worldHeight não são informados', () => {
    const ov = createSubmapOverlay()
    const { ctx, calls } = mockCtx(1)
    ov.setState({
      rect: { minX: 20, minY: 20, maxX: 120, maxY: 100 },
      widthKm: 1.5,
      heightKm: 0.75,
    })
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })

    expect(calls).not.toContain('fill:evenodd')
    expect(calls).toContain('text:1,5 km × 0,75 km')
  })

  it('forma fechada: preenchimento nonzero e badge, sem máscara nem alças', () => {
    const ov = createSubmapOverlay()
    const { ctx, calls } = mockCtx()
    ov.setState({ rect: { minX: 10, minY: 10, maxX: 100, maxY: 90 }, shape: [[10, 10, 100, 10, 50, 90]], widthKm: 90, heightKm: 80, worldWidth: 1000, worldHeight: 625 })
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })
    expect(calls).toContain('fill:nonzero')
    expect(calls).not.toContain('fill:evenodd')
    expect(calls.filter((c) => c === 'strokeRect')).toHaveLength(1) // só o badge
  })

  it('desenha o rascunho com uma âncora por vértice clicado, mesmo sem estado fechado', () => {
    const ov = createSubmapOverlay()
    const { ctx, calls } = mockCtx()
    ov.setDraft({ points: [10, 10, 100, 10], anchors: [{ x: 10, y: 10 }, { x: 100, y: 10 }], cursor: [50, 50] })
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })
    expect(calls.filter((c) => c === 'arc')).toHaveLength(2)

    calls.length = 0
    ov.setDraft(null)
    ov.overlay(ctx, { x: 0, y: 0, zoom: 1 })
    expect(calls).toHaveLength(0)
  })
})
