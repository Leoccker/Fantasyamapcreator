// Route measurement and travel planning MCP tool: measure_route.
import { z } from 'zod'
import { formatDistanceKm, formatGridCells, formatTravelDays, type MeasurePoint } from '../../core/measure'
import { planRoute, simplifyPoints, type LandTraveler, type TravelPlan } from '../../core/travel'
import { round, type World } from '../../core/world'
import type { ToolContext } from './context'
import { jsonResult, pointSchema } from './shared'

function formatPlanPayload(plan: TravelPlan, w: World, includePath: boolean, maxPathPoints: number) {
  const legMaxPoints = Math.max(2, Math.ceil(maxPathPoints / Math.max(1, plan.legs.length)))
  return {
    mode: plan.mode,
    traveler: plan.traveler,
    reachable: plan.reachable,
    ...(plan.reason ? { reason: plan.reason } : {}),
    units: round(plan.units, 2),
    km: round(plan.km, 2),
    cells: round(plan.cells, 2),
    transfers: plan.transfers,
    riverCrossings: plan.riverCrossings,
    ports: plan.ports,
    days: {
      foot: round(plan.days.foot, 2),
      horse: round(plan.days.horse, 2),
      ship: round(plan.days.ship, 2),
      total: round(plan.days.total, 2),
    },
    formatted: {
      distance: formatDistanceKm(plan.km),
      grid: formatGridCells(plan.cells, w.settings.gridType),
      total: formatTravelDays(plan.days.total),
      foot: formatTravelDays(plan.days.foot),
      horse: formatTravelDays(plan.days.horse),
      ship: formatTravelDays(plan.days.ship),
    },
    legs: plan.legs.map((leg) => ({
      medium: leg.medium,
      ...(leg.fromPort ? { fromPort: leg.fromPort } : {}),
      ...(leg.toPort ? { toPort: leg.toPort } : {}),
      units: round(leg.units, 2),
      km: round(leg.km, 2),
      cells: round(leg.cells, 2),
      days: round(leg.days, 2),
      riverCrossings: leg.riverCrossings,
      roadFraction: round(leg.roadFraction, 3),
      formatted: {
        distance: formatDistanceKm(leg.km),
        days: formatTravelDays(leg.days),
      },
      ...(includePath ? { path: simplifyPoints(leg.points, legMaxPoints) } : {}),
    })),
    ...(includePath ? { path: simplifyPoints(plan.points, maxPathPoints) } : {}),
  }
}

export function registerMeasureRoute({ server, session }: ToolContext): void {
  server.registerTool(
    'measure_route',
    {
      title: 'Medir rota e tempo de viagem',
      description:
        'Calcula o caminho navegável, distância (km e grade), tempo de viagem (a pé, a cavalo e de navio), cruzamentos de rios, aproveitamento de estradas e baldeações em portos entre pontos ou marcadores. ' +
        'Suporta modos "land" (terrestre), "sea" (marítimo), "both" (compara terra e mar) e "multimodal" (padrão: combina terra e mar usando portos costeiros).',
      inputSchema: {
        points: z
          .array(pointSchema)
          .min(2)
          .max(50)
          .optional()
          .describe('Sequência de coordenadas (x, y) a percorrer (mutuamente exclusivo com `markerIds`).'),
        markerIds: z
          .array(z.number().int().min(1))
          .min(2)
          .max(50)
          .optional()
          .describe('Sequência de IDs de marcadores a percorrer (mutuamente exclusivo com `points`).'),
        mode: z
          .enum(['land', 'sea', 'both', 'multimodal'])
          .optional()
          .describe('Modo de roteamento: "land", "sea", "both" ou "multimodal" (padrão: "multimodal").'),
        traveler: z
          .enum(['foot', 'horse'])
          .optional()
          .describe('Meio terrestre considerado no custo e tempo total: "foot" ou "horse" (padrão: "horse").'),
        includePath: z.boolean().optional().describe('Se true (padrão), inclui a polilinha simplificada da rota e de cada perna.'),
        maxPathPoints: z
          .number()
          .int()
          .min(2)
          .max(500)
          .optional()
          .describe('Número máximo de pontos retornados na polilinha (padrão: 200).'),
      },
    },
    async (args) => {
      const w = session.requireWorld()
      const hasPoints = args.points !== undefined
      const hasMarkers = args.markerIds !== undefined
      if (hasPoints === hasMarkers) {
        throw new Error('Informe exatamente um entre `points` ou `markerIds` (não ambos nem nenhum).')
      }

      let waypoints: MeasurePoint[]
      if (args.markerIds) {
        const byId = new Map(w.markers.map((m) => [m.id, m]))
        waypoints = []
        for (const id of args.markerIds) {
          const marker = byId.get(id)
          if (!marker) throw new Error(`Marcador id=${id} não encontrado.`)
          waypoints.push({ x: marker.x, y: marker.y })
        }
      } else {
        waypoints = args.points!
      }

      const mode = args.mode ?? 'multimodal'
      const traveler: LandTraveler = args.traveler ?? 'horse'
      const includePath = args.includePath ?? true
      const maxPathPoints = args.maxPathPoints ?? 200

      if (mode === 'both') {
        const landPlan = planRoute(w, waypoints, 'land', traveler)
        const seaPlan = planRoute(w, waypoints, 'sea', traveler)
        let fastest: 'land' | 'sea' | null = null
        if (landPlan.reachable && seaPlan.reachable) {
          fastest = landPlan.days.total <= seaPlan.days.total ? 'land' : 'sea'
        } else if (landPlan.reachable) {
          fastest = 'land'
        } else if (seaPlan.reachable) {
          fastest = 'sea'
        }
        return jsonResult({
          ok: true,
          mode: 'both',
          traveler,
          land: formatPlanPayload(landPlan, w, includePath, maxPathPoints),
          sea: formatPlanPayload(seaPlan, w, includePath, maxPathPoints),
          fastest,
        })
      }

      const plan = planRoute(w, waypoints, mode, traveler)
      return jsonResult({
        ok: true,
        ...formatPlanPayload(plan, w, includePath, maxPathPoints),
      })
    },
  )
}
