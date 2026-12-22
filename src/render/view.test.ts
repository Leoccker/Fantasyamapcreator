import { describe, expect, it } from 'vitest'
import {
  centerOn,
  childViewToParentView,
  cropScreenMetrics,
  decideSemanticZoom,
  framePad,
  HOME,
  parentViewToChildView,
  screenToWorld,
  SEMANTIC_ZOOM_EXIT_ZOOM,
  transform,
  zoomAt,
  ZOOM_MAX,
  ZOOM_MIN,
} from './view'
import type { World } from '../core/world'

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

  it('evita NaN quando canvas ou crop têm dimensão zero', () => {
    expect(cropScreenMetrics(HOME, parent.width, parent.height, padParent, 0, ch, crop)).toEqual({
      coverage: 0,
      screenW: 0,
      screenH: 0,
      centerInside: false,
      intersects: false,
    })
    const cView = parentViewToChildView(HOME, parent, padParent, child, padChild, crop, 0, 0)
    expect(cView).toEqual(HOME)
    expect(Number.isFinite(cView.zoom) && Number.isFinite(cView.x) && Number.isFinite(cView.y)).toBe(true)

    const pView = childViewToParentView(HOME, child, padChild, parent, padParent, crop, 0, ch)
    expect(pView).toEqual(HOME)
    expect(Number.isFinite(pView.zoom) && Number.isFinite(pView.x) && Number.isFinite(pView.y)).toBe(true)

    expect(
      decideSemanticZoom({
        factor: 1.2,
        view: HOME,
        world: parent,
        pad: padParent,
        frameOn: true,
        cssW: 0,
        cssH: 0,
        px: 0,
        py: 0,
        submaps: [{ id: 'a', crop, world: child }],
      }),
    ).toBeNull()
  })

  it('decideSemanticZoom não entra num submapa com forma a partir do pergaminho em branco', () => {
    const crop = { minX: 300, minY: 180, maxX: 700, maxY: 430 }
    const [w, h] = [child.width, child.height]
    // Triângulo na metade superior esquerda do filho.
    const outline = [[[0, 0, w, 0, 0, h]]]
    const shaped = { width: w, height: h, params: { region: { outline } } as unknown as World['params'] }
    const at = (x: number, y: number) =>
      decideSemanticZoom({
        factor: 1.2,
        view: centerOn(HOME, parent.width, parent.height, padParent, cw, ch, x, y, 4),
        world: parent,
        pad: padParent,
        frameOn: true,
        cssW: cw,
        cssH: ch,
        px: cw / 2,
        py: ch / 2,
        submaps: [{ id: 'shaped', crop, world: shaped }],
      })
    expect(at(660, 400)).toBeNull()
    expect(at(360, 220)?.kind).toBe('enter')
  })

  it('decideSemanticZoom respeita limiares de histerese, ZOOM_MAX em ilhas pequenas e menor área em sobreposição', () => {
    const bigCrop = { minX: 400, minY: 200, maxX: 900, maxY: 550 }
    const smallCrop = { minX: 520, minY: 280, maxX: 760, maxY: 450 }
    const tinyCrop = { minX: 700, minY: 400, maxX: 780, maxY: 450 } // 5% da largura do pai

    // Zoom baixo (coverage < 0.55): não entra
    const lowView = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 640, 365, 1)
    expect(
      decideSemanticZoom({
        factor: 1.2,
        view: lowView,
        world: parent,
        pad: padParent,
        frameOn: true,
        cssW: cw,
        cssH: ch,
        px: cw / 2,
        py: ch / 2,
        submaps: [{ id: 'small', crop: smallCrop, world: child }],
      }),
    ).toBeNull()

    // Com coverage >= 0.55 e sobreposição entre bigCrop e smallCrop: escolhe o menor (small)
    const highView = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 640, 365, 4)
    const enterOverlap = decideSemanticZoom({
      factor: 1.2,
      view: highView,
      world: parent,
      pad: padParent,
      frameOn: true,
      cssW: cw,
      cssH: ch,
      px: cw / 2,
      py: ch / 2,
      submaps: [
        { id: 'big', crop: bigCrop, world: child },
        { id: 'small', crop: smallCrop, world: child },
      ],
    })
    expect(enterOverlap?.kind).toBe('enter')
    if (enterOverlap?.kind === 'enter') {
      expect(enterOverlap.id).toBe('small')
      expect(Number.isFinite(enterOverlap.nextView.zoom)).toBe(true)
    }

    // Ilha minúscula atingindo ZOOM_MAX (coverage ~ 0.35 < 0.55 mas >= 0.18): entra ao tentar dar zoom in
    const maxZoomView = centerOn(HOME, parent.width, parent.height, padParent, cw, ch, 740, 425, ZOOM_MAX)
    const enterTiny = decideSemanticZoom({
      factor: 1.2,
      view: maxZoomView,
      world: parent,
      pad: padParent,
      frameOn: true,
      cssW: cw,
      cssH: ch,
      px: cw / 2,
      py: ch / 2,
      submaps: [{ id: 'tiny', crop: tinyCrop, world: child }],
    })
    expect(enterTiny?.kind).toBe('enter')
    if (enterTiny?.kind === 'enter') expect(enterTiny.id).toBe('tiny')

    // Saída no zoom out: acima de SEMANTIC_ZOOM_EXIT_ZOOM não sai; abaixo/igual sai para o pai
    expect(
      decideSemanticZoom({
        factor: 0.8,
        view: { x: 0, y: 0, zoom: 0.7 },
        world: child,
        pad: padChild,
        frameOn: true,
        cssW: cw,
        cssH: ch,
        px: cw / 2,
        py: ch / 2,
        parent: { world: parent, crop },
      }),
    ).toBeNull()

    const exitRes = decideSemanticZoom({
      factor: 0.8,
      view: { x: 0, y: 0, zoom: SEMANTIC_ZOOM_EXIT_ZOOM },
      world: child,
      pad: padChild,
      frameOn: true,
      cssW: cw,
      cssH: ch,
      px: cw / 2,
      py: ch / 2,
      parent: { world: parent, crop },
    })
    expect(exitRes?.kind).toBe('exit')
    if (exitRes?.kind === 'exit') {
      expect(Number.isFinite(exitRes.nextView.zoom)).toBe(true)
    }
  })
})
