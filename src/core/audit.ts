// Auditoria determinística de layout cartográfico (marcadores, portos, rótulos, decorações e capitais).
// Módulo puro, sem Node/DOM e sem dependências de renderização.
import { iconDef } from './icons'
import { labelTracking, type Sel } from './items'
import { getMesh, isLand, type Mesh } from './mesh'
import { resolveRouteCell } from './routes'
import { overlayBoxes, type OverlayBox } from './settings'
import { POINT_DECIMALS, round, type Label, type World } from './world'

export const AUDIT_CHECKS = ['markersInWater', 'portsOffCoast', 'labelOverlap', 'labelDecor', 'capitals'] as const
export type AuditCheck = (typeof AUDIT_CHECKS)[number]
export type AuditSeverity = 'error' | 'warning' | 'info'

export interface AuditRef {
  type: Sel['type']
  id: number
}

export interface AuditIssue {
  check: AuditCheck
  code: string
  severity: AuditSeverity
  refs: AuditRef[]
  message: string
  x: number
  y: number
  hint?: string
}

export interface AuditOptions {
  checks?: readonly AuditCheck[]
  maxIssues?: number
  portMaxDist?: number
}

export interface AuditResult {
  issues: AuditIssue[]
  totalIssues: number
  truncated: boolean
  bySeverity: { error: number; warning: number; info: number }
  byCode: Record<string, number>
}

export interface BBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const SEVERITY_RANK: Record<AuditSeverity, number> = { error: 0, warning: 1, info: 2 }
const CHECK_RANK: Record<AuditCheck, number> = {
  markersInWater: 0,
  portsOffCoast: 1,
  labelOverlap: 2,
  labelDecor: 3,
  capitals: 4,
}
const LABEL_OVERLAP_THRESHOLD = 0.15

/** Estima a AABB em unidades do mapa para um rótulo rotacionado, coerente com hitTest de items.ts. */
export function labelBoundingBox(l: Label): BBox {
  // shortcut: ignora curvatura do arco; usar OBB/arco se surgirem falsos positivos
  const chars = Math.max(1, [...l.text].length)
  const width = chars * l.size * 0.52 + Math.max(0, chars - 1) * l.size * labelTracking(l.style)
  const hw = width / 2
  const hh = l.size / 2
  const rad = (l.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const sx of [-hw, hw]) {
    for (const sy of [-hh, hh]) {
      const px = l.x + sx * cos - sy * sin
      const py = l.y + sx * sin + sy * cos
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  return { minX, minY, maxX, maxY }
}

function boxesIntersect(a: BBox, b: OverlayBox): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY
}

function hasWaterNeighbor(w: World, mesh: Mesh, cell: number): boolean {
  for (let e = mesh.nOff[cell]; e < mesh.nOff[cell + 1]; e++) {
    if (!isLand(w, mesh.nIdx[e])) return true
  }
  return false
}

/** Executa auditoria determinística de coerência geográfica e cartográfica sobre o mapa. */
export function auditLayout(w: World, opts?: AuditOptions): AuditResult {
  const enabled = new Set<AuditCheck>(opts?.checks ?? AUDIT_CHECKS)
  const issues: AuditIssue[] = []
  let cachedMesh: Mesh | null = null
  const ensureMesh = () => (cachedMesh ??= getMesh(w))

  if (enabled.has('markersInWater')) {
    const mesh = ensureMesh()
    for (const m of w.markers) {
      const cell = mesh.delaunay.find(m.x, m.y)
      const land = isLand(w, cell)
      if (!land) {
        if (m.kind !== 'shipwreck' && m.kind !== 'port') {
          issues.push({
            check: 'markersInWater',
            code: 'marker_in_water',
            severity: 'error',
            refs: [{ type: 'marker', id: m.id }],
            message: `Marcador "${m.name}" (${iconDef(m.kind).name}) está posicionado sobre água.`,
            x: m.x,
            y: m.y,
            hint: 'Mova o marcador para uma célula de terra firme ou consulte find_locations(terrain="land").',
          })
        }
      } else if (m.kind === 'shipwreck' && !hasWaterNeighbor(w, mesh, cell)) {
        issues.push({
          check: 'markersInWater',
          code: 'shipwreck_inland',
          severity: 'warning',
          refs: [{ type: 'marker', id: m.id }],
          message: `Naufrágio "${m.name}" está em terra firme sem água adjacente.`,
          x: m.x,
          y: m.y,
          hint: 'Mova o naufrágio para uma célula de água costeira ou litoral.',
        })
      }
    }
  }

  if (enabled.has('portsOffCoast')) {
    const mesh = ensureMesh()
    const portMaxDist = opts?.portMaxDist ?? 2 * Math.sqrt((w.width * w.height) / Math.max(1, mesh.n))
    for (const m of w.markers) {
      if (m.kind !== 'port') continue
      const cell = mesh.delaunay.find(m.x, m.y)
      const seaCell = resolveRouteCell(w, mesh, m.x, m.y, 'sea')
      if (seaCell < 0) {
        issues.push({
          check: 'portsOffCoast',
          code: 'port_off_coast',
          severity: 'error',
          refs: [{ type: 'marker', id: m.id }],
          message: `Porto "${m.name}" está longe da costa e não alcança água navegável.`,
          x: m.x,
          y: m.y,
          hint: 'Reposicione o porto em uma célula costeira usando find_locations(terrain="coast").',
        })
        continue
      }
      if (!isLand(w, cell) && resolveRouteCell(w, mesh, m.x, m.y, 'land') < 0) {
        issues.push({
          check: 'portsOffCoast',
          code: 'port_off_coast',
          severity: 'error',
          refs: [{ type: 'marker', id: m.id }],
          message: `Porto "${m.name}" está sobre água sem terra firme próxima.`,
          x: m.x,
          y: m.y,
          hint: 'Reposicione o porto sobre a linha de costa em terra firme.',
        })
        continue
      }
      const dist = Math.hypot(w.points[2 * seaCell] - m.x, w.points[2 * seaCell + 1] - m.y)
      if (dist > portMaxDist) {
        issues.push({
          check: 'portsOffCoast',
          code: 'port_far_from_water',
          severity: 'warning',
          refs: [{ type: 'marker', id: m.id }],
          message: `Porto "${m.name}" está a ${round(dist, 1)} u da água navegável (limite ${round(portMaxDist, 1)} u).`,
          x: m.x,
          y: m.y,
          hint: 'Aproxime o porto da margem para evitar trechos terrestres em rotas marítimas.',
        })
      }
    }
  }

  const needLabelBoxes = enabled.has('labelOverlap') || enabled.has('labelDecor')
  const labelEntries = needLabelBoxes
    ? w.labels.map((label) => {
        const box = labelBoundingBox(label)
        const area = Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxY - box.minY)
        return { label, box, area }
      })
    : []

  if (enabled.has('labelOverlap') && labelEntries.length >= 2) {
    // Sweep-and-prune ordenado por minX evita comparações O(n²) em mapas com muitos rótulos.
    const sorted = [...labelEntries].sort(
      (a, b) => a.box.minX - b.box.minX || a.box.minY - b.box.minY || a.label.id - b.label.id,
    )
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i]
      if (a.area <= 0) continue
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j]
        if (b.box.minX >= a.box.maxX) break
        if (b.area <= 0) continue
        const oy = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY)
        if (oy <= 0) continue
        const ox = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX)
        if (ox <= 0) continue
        const interArea = ox * oy
        const minArea = Math.min(a.area, b.area)
        if (interArea / minArea > LABEL_OVERLAP_THRESHOLD) {
          const [first, second] = a.label.id <= b.label.id ? [a.label, b.label] : [b.label, a.label]
          const pct = Math.round((interArea / minArea) * 100)
          issues.push({
            check: 'labelOverlap',
            code: 'label_overlap',
            severity: 'warning',
            refs: [
              { type: 'label', id: first.id },
              { type: 'label', id: second.id },
            ],
            message: `Rótulos "${first.text}" e "${second.text}" se sobrepõem (${pct}% da menor caixa).`,
            x: round((Math.max(a.box.minX, b.box.minX) + Math.min(a.box.maxX, b.box.maxX)) / 2, POINT_DECIMALS),
            y: round((Math.max(a.box.minY, b.box.minY) + Math.min(a.box.maxY, b.box.maxY)) / 2, POINT_DECIMALS),
            hint: 'Desloque, redimensione ou rotacione um dos rótulos para melhorar a legibilidade.',
          })
        }
      }
    }
  }

  if (enabled.has('labelDecor') && labelEntries.length > 0) {
    const overlays = overlayBoxes(w, 0)
    for (const { label, box } of labelEntries) {
      if (boxesIntersect(box, overlays.compass)) {
        issues.push({
          check: 'labelDecor',
          code: 'label_on_compass',
          severity: 'warning',
          refs: [{ type: 'label', id: label.id }],
          message: `Rótulo "${label.text}" sobrepõe a rosa dos ventos.`,
          x: label.x,
          y: label.y,
          hint: 'Mova o rótulo ou altere compassCorner em update_settings.',
        })
      }
      if (boxesIntersect(box, overlays.scaleBar)) {
        issues.push({
          check: 'labelDecor',
          code: 'label_on_scale',
          severity: 'warning',
          refs: [{ type: 'label', id: label.id }],
          message: `Rótulo "${label.text}" sobrepõe a barra de escala.`,
          x: label.x,
          y: label.y,
          hint: 'Mova o rótulo ou altere scaleCorner em update_settings.',
        })
      }
    }
  }

  if (enabled.has('capitals') && w.states.length > 0) {
    const mesh = ensureMesh()
    let maxStateId = 0
    for (const st of w.states) if (st.id > maxStateId) maxStateId = st.id
    const cellCount = new Int32Array(maxStateId + 1)
    const sumX = new Float64Array(maxStateId + 1)
    const sumY = new Float64Array(maxStateId + 1)
    for (let i = 0; i < w.stateId.length; i++) {
      const sid = w.stateId[i]
      if (sid > 0 && sid <= maxStateId) {
        cellCount[sid]++
        sumX[sid] += w.points[2 * i]
        sumY[sid] += w.points[2 * i + 1]
      }
    }

    const markerById = new Map(w.markers.map((m) => [m.id, m]))
    const stateById = new Map(w.states.map((s) => [s.id, s]))

    for (const st of w.states) {
      const count = cellCount[st.id]
      const cx = count > 0 ? round(sumX[st.id] / count, POINT_DECIMALS) : round(w.width / 2, POINT_DECIMALS)
      const cy = count > 0 ? round(sumY[st.id] / count, POINT_DECIMALS) : round(w.height / 2, POINT_DECIMALS)

      if (count === 0) {
        issues.push({
          check: 'capitals',
          code: 'kingdom_without_territory',
          severity: 'warning',
          refs: [{ type: 'state', id: st.id }],
          message: `Reino "${st.name}" não possui território pintado no mapa.`,
          x: cx,
          y: cy,
          hint: 'Pinte células com brush_stroke(tool="kingdom") ou remova o reino.',
        })
      }

      if (st.capital === null) {
        issues.push({
          check: 'capitals',
          code: 'kingdom_without_capital',
          severity: 'info',
          refs: [{ type: 'state', id: st.id }],
          message: `Reino "${st.name}" não possui capital definida.`,
          x: cx,
          y: cy,
          hint: 'Vincule um marcador como capital via manage_kingdoms ou manage_markers.',
        })
        continue
      }

      const cap = markerById.get(st.capital)
      if (!cap) {
        issues.push({
          check: 'capitals',
          code: 'capital_missing_marker',
          severity: 'error',
          refs: [{ type: 'state', id: st.id }],
          message: `Capital do reino "${st.name}" aponta para um marcador inexistente (id=${st.capital}).`,
          x: cx,
          y: cy,
          hint: 'Atualize capitalId em manage_kingdoms para um marcador existente ou null.',
        })
        continue
      }

      const capCell = mesh.delaunay.find(cap.x, cap.y)
      const ownerId = w.stateId[capCell]
      if (ownerId !== st.id && (count > 0 || isLand(w, capCell))) {
        const ownerName = ownerId ? stateById.get(ownerId)?.name : undefined
        const detail = !isLand(w, capCell)
          ? 'sobre água'
          : ownerName
            ? `no território de "${ownerName}"`
            : 'em terra sem reino'
        issues.push({
          check: 'capitals',
          code: 'capital_outside_kingdom',
          severity: 'error',
          refs: [
            { type: 'state', id: st.id },
            { type: 'marker', id: cap.id },
          ],
          message: `Capital "${cap.name}" do reino "${st.name}" está fora do território do reino (${detail}).`,
          x: cap.x,
          y: cap.y,
          hint: 'Mova a capital para dentro do reino ou pinte o território ao redor com brush_stroke(tool="kingdom").',
        })
      }
    }
  }

  issues.sort((a, b) => {
    const ds = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    if (ds !== 0) return ds
    const dc = CHECK_RANK[a.check] - CHECK_RANK[b.check]
    if (dc !== 0) return dc
    if (a.code !== b.code) return a.code < b.code ? -1 : 1
    const ra = a.refs[0]?.id ?? 0
    const rb = b.refs[0]?.id ?? 0
    if (ra !== rb) return ra - rb
    return a.x - b.x || a.y - b.y
  })

  const bySeverity = { error: 0, warning: 0, info: 0 }
  const byCode: Record<string, number> = {}
  for (const issue of issues) {
    bySeverity[issue.severity]++
    byCode[issue.code] = (byCode[issue.code] ?? 0) + 1
  }

  const maxIssues = opts?.maxIssues ?? 100
  const truncated = issues.length > maxIssues
  return {
    issues: truncated ? issues.slice(0, maxIssues) : issues,
    totalIssues: issues.length,
    truncated,
    bySeverity,
    byCode,
  }
}
