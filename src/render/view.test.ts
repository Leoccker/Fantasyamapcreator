import { describe, expect, it } from 'vitest'
import {
  centerOn,
  childViewToParentView,
  cropScreenMetrics,
  framePad,
  HOME,
  parentViewToChildView,
  screenToWorld,
  transform,
  zoomAt,
  ZOOM_MAX,
  ZOOM_MIN,
} from './view'

const [W, H, cw, ch] = [1600, 1000, 900, 700]

describe.each([0, 60])('view com margem %i', (P) => {
  it('screenToWorld desfaz o transform', () => {
    const v = { x: 37, y: -12, zoom: 2.5 }
    const { s, ox, oy } = transform(v, W, H, P, cw, ch)
    const [wx, wy] = [523, 711]
    const [x, y] = screenToWorld(v, W, H, P, cw, ch, ox + s * wx, oy + s * wy)
    expect(x).toBeCloseTo(wx, 9)
    expect(y).toBeCloseTo(wy, 9)
  })

  it('zoom mantém fixo o ponto do mapa embaixo do cursor', () => {
    const [px, py] = [610, 222]
    const before = screenToWorld(HOME, W, H, P, cw, ch, px, py)
    const v = zoomAt(HOME, W, H, P, cw, ch, px, py, 3)
    const after = screenToWorld(v, W, H, P, cw, ch, px, py)
    expect(after[0]).toBeCloseTo(before[0], 9)
    expect(after[1]).toBeCloseTo(before[1], 9)
  })

  it('zoom fica entre os limites', () => {
    expect(zoomAt(HOME, W, H, P, cw, ch, 0, 0, 1000).zoom).toBe(ZOOM_MAX)
    expect(zoomAt(HOME, W, H, P, cw, ch, 0, 0, 0.001).zoom).toBe(ZOOM_MIN)
  })

  it('centerOn põe o ponto do mapa no meio da tela', () => {
    const v = centerOn(HOME, W, H, P, cw, ch, 300, 700)
    const [x, y] = screenToWorld(v, W, H, P, cw, ch, cw / 2, ch / 2)
    expect(x).toBeCloseTo(300, 9)
    expect(y).toBeCloseTo(700, 9)
    expect(v.zoom).toBe(2)
  })

  it('na vista inicial a folha inteira (mapa + margem) cabe no canvas', () => {
    const { s, ox, oy } = transform(HOME, W, H, P, cw, ch)
    expect(ox - P * s).toBeGreaterThanOrEqual(-1e-9)
    expect(ox + (W + P) * s).toBeLessThanOrEqual(cw + 1e-9)
    expect(oy - P * s).toBeGreaterThanOrEqual(-1e-9)
    expect(oy + (H + P) * s).toBeLessThanOrEqual(ch + 1e-9)
  })
})

it('a margem da moldura é zero quando a moldura está desligada', () => {
  expect(framePad({ width: W, height: H }, false)).toBe(0)
  expect(framePad({ width: W, height: H }, true)).toBeGreaterThan(0)
})

describe('matemática de câmera entre mapa pai e submapa filho', () => {
  const parent = { width: 1600, height: 1000 }
  const child = { width: 1200, height: 750 }
  const crop = { minX: 400, minY: 250, maxX: 1040, maxY: 650 } // 640 x 400 (mesma proporção 1.6)
  const padParent = framePad(parent, true)
  const padChild = framePad(child, true)

  it('cropScreenMetrics mede cobertura, centro e interseção corretamente', () => {
    const full = cropScreenMetrics(HOME, parent.width, parent.height, padParent, cw, ch, crop)
    expect(full.intersects).toBe(true)
    expect(full.centerInside).toBe(true) // centro do pai (800, 500) cai em [400..1040] x [250..650]
    expect(full.coverage).toBeCloseTo(Math.max(full.screenW / cw, full.screenH / ch), 9)
    expect(full.coverage).toBeGreaterThan(0.2)
    expect(full.coverage).toBeLessThan(0.6)

    const zoomed = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 720, 450, 2.5)
    const zm = cropScreenMetrics(zoomed, parent.width, parent.height, padParent, cw, ch, crop)
    expect(zm.centerInside).toBe(true)
    expect(zm.coverage).toBeGreaterThan(0.8)

    const farAway = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 1590, 990, 6)
    const fm = cropScreenMetrics(farAway, parent.width, parent.height, padParent, cw, ch, crop)
    expect(fm.centerInside).toBe(false)
    expect(fm.intersects).toBe(false)
  })

  it('parentViewToChildView e childViewToParentView preservam o centro da tela e fazem ida-e-volta exata', () => {
    const vParent = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 680, 410, 2.5)
    const vChild = parentViewToChildView(vParent, parent, padParent, child, padChild, crop, cw, ch)

    // O ponto no centro da tela no pai deve mapear para o mesmo ponto no centro da tela no filho
    const [wxP, wyP] = screenToWorld(vParent, parent.width, parent.height, padParent, cw, ch, cw / 2, ch / 2)
    const [wxC, wyC] = screenToWorld(vChild, child.width, child.height, padChild, cw, ch, cw / 2, ch / 2)
    const expectedWxC = (wxP - crop.minX) * (child.width / (crop.maxX - crop.minX))
    const expectedWyC = (wyP - crop.minY) * (child.height / (crop.maxY - crop.minY))
    expect(wxC).toBeCloseTo(expectedWxC, 6)
    expect(wyC).toBeCloseTo(expectedWyC, 6)

    // Verifica projeção em pixels CSS (< 1e-6)
    const tC = transform(vChild, child.width, child.height, padChild, cw, ch, 1)
    expect(Math.abs(tC.ox + tC.s * expectedWxC - cw / 2)).toBeLessThan(1e-6)
    expect(Math.abs(tC.oy + tC.s * expectedWyC - ch / 2)).toBeLessThan(1e-6)

    // Ida-e-volta: childViewToParentView(parentViewToChildView(vParent)) === vParent
    const back = childViewToParentView(vChild, child, padChild, parent, padParent, crop, cw, ch)
    expect(Math.abs(back.zoom - vParent.zoom)).toBeLessThan(1e-6)
    expect(Math.abs(back.x - vParent.x)).toBeLessThan(1e-6)
    expect(Math.abs(back.y - vParent.y)).toBeLessThan(1e-6)

    const tP = transform(back, parent.width, parent.height, padParent, cw, ch, 1)
    expect(Math.abs(tP.ox + tP.s * wxP - cw / 2)).toBeLessThan(1e-6)
    expect(Math.abs(tP.oy + tP.s * wyP - ch / 2)).toBeLessThan(1e-6)
  })
})
