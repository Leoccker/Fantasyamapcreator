// Recorte não retangular (params.region.outline) no desenho: fora do contorno fica só o pergaminho.
import type { SubmapShape, World } from '../core/world'
import { pal } from './palette'

/** beginPath + os anéis da camada, direto no contexto (serve ao canvas e ao SvgContext). */
export function traceShape(ctx: CanvasRenderingContext2D, shape: SubmapShape): void {
  ctx.beginPath()
  for (const ring of shape) {
    ctx.moveTo(ring[0], ring[1])
    for (let k = 2; k < ring.length; k += 2) ctx.lineTo(ring[k], ring[k + 1])
    ctx.closePath()
  }
}

/** Um clip() por camada (interseção); nada sem outline. */
export function clipToShape(ctx: CanvasRenderingContext2D, w: World): void {
  for (const layer of w.params.region?.outline ?? []) {
    traceShape(ctx, layer)
    ctx.clip()
  }
}

/** Fio de tinta na borda; sob clipToShape só a metade de dentro aparece. */
export function strokeShape(ctx: CanvasRenderingContext2D, w: World): void {
  for (const layer of w.params.region?.outline ?? []) {
    ctx.strokeStyle = pal.ink
    ctx.lineWidth = 3
    traceShape(ctx, layer)
    ctx.stroke()
  }
}
