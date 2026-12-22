// Markdown gazetteer export (pure): kingdoms, places, notes, geography, and travel reference
// formatted for Obsidian, Notion, or direct printing.
import { Biome, BIOME_NAMES, isWaterBiome } from './biomes'
import { iconDef } from './icons'
import { markerKindName } from './items'
import { formatDistanceKm, TRAVEL_SPEEDS_KM_PER_DAY } from './measure'
import { getMesh } from './mesh'
import { CULTURE_NAMES } from './names'
import { shapeCells } from './shape'
import type { Marker, State, World } from './world'

interface KingdomStats {
  cells: number
  hasCoast: boolean
  neighbors: Set<number>
  biomes: Map<number, number>
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('pt-BR')
}

function fmtPct(part: number, total: number): string {
  if (total <= 0) return '0%'
  const v = Math.round((part / total) * 1000) / 10
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
}

function fmtAreaKm2(cells: number, totalCells: number, totalMapAreaKm2: number): string {
  if (totalCells <= 0 || cells <= 0) return '0 km²'
  const area = (cells / totalCells) * totalMapAreaKm2
  return `${fmtInt(area)} km²`
}

function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function escapeHeading(s: string): string {
  return s.replace(/\r?\n/g, ' ').trim()
}

function formatMarkerEntry(w: World, m: Marker, isCapital: boolean): string[] {
  const mesh = getMesh(w)
  const cell = mesh.delaunay.find(m.x, m.y)
  const biome = BIOME_NAMES[w.biome[cell] as Biome] ?? 'Desconhecido'
  const kindLabel = markerKindName(w, m)
  const title = escapeHeading(m.name) || '(sem nome)'
  const badge = isCapital ? ' · **Capital**' : ''
  const xKm = formatDistanceKm(m.x * w.settings.kmPerUnit)
  const yKm = formatDistanceKm(m.y * w.settings.kmPerUnit)
  const lines = [`### ${title}`, `- **Tipo:** ${kindLabel}${badge}`, `- **Bioma local:** ${biome}`, `- **Posição:** ${xKm} L, ${yKm} S`]
  const notes = m.notes.trim()
  if (notes) {
    lines.push('')
    for (const para of notes.split(/\r?\n/)) {
      lines.push(para.trim() ? `> ${para}` : '>')
    }
  }
  return lines
}

function sortMarkers(markers: Marker[], capitalId: number | null): Marker[] {
  return [...markers].sort((a, b) => {
    if (a.id === capitalId) return -1
    if (b.id === capitalId) return 1
    const aNamed = iconDef(a.kind).named ? 0 : 1
    const bNamed = iconDef(b.kind).named ? 0 : 1
    if (aNamed !== bNamed) return aNamed - bNamed
    return a.name.localeCompare(b.name, 'pt-BR')
  })
}

/** Generates a complete Markdown gazetteer of the world, ready for Obsidian, Notion, or printing. */
export function generateGazetteer(w: World): string {
  const mesh = getMesh(w)
  const n = mesh.n
  const title = escapeHeading(w.settings.title) || escapeHeading(w.seed) || 'Mapa sem título'
  const widthKm = w.width * w.settings.kmPerUnit
  const heightKm = w.height * w.settings.kmPerUnit
  const totalAreaKm2 = widthKm * heightKm

  const inside = shapeCells(w)
  let total = 0 // células visíveis; a área em km² continua sobre n
  let landCells = 0
  const stats = new Map<number, KingdomStats>()
  for (const st of w.states) {
    stats.set(st.id, { cells: 0, hasCoast: false, neighbors: new Set(), biomes: new Map() })
  }

  for (let i = 0; i < n; i++) {
    if (inside && inside[i] !== 2) continue
    total++
    const b = w.biome[i]
    if (!isWaterBiome(b)) landCells++
    const sid = w.stateId[i]
    if (!sid) continue
    const st = stats.get(sid)
    if (!st) continue
    st.cells++
    st.biomes.set(b, (st.biomes.get(b) ?? 0) + 1)
    for (let k = mesh.nOff[i]; k < mesh.nOff[i + 1]; k++) {
      const j = mesh.nIdx[k]
      if (isWaterBiome(w.biome[j])) st.hasCoast = true
      else if (w.stateId[j] && w.stateId[j] !== sid) st.neighbors.add(w.stateId[j])
    }
  }

  // Group markers by kingdom: capital always belongs to its kingdom; other markers belong to the cell's kingdom.
  const capitalOwner = new Map<number, number>()
  for (const st of w.states) if (st.capital !== null) capitalOwner.set(st.capital, st.id)

  const markersByState = new Map<number, Marker[]>()
  for (const st of w.states) markersByState.set(st.id, [])
  const freeMarkers: Marker[] = []

  for (const m of w.markers) {
    const owner = capitalOwner.get(m.id) ?? w.stateId[mesh.delaunay.find(m.x, m.y)]
    const bucket = owner ? markersByState.get(owner) : undefined
    if (bucket) bucket.push(m)
    else freeMarkers.push(m)
  }

  const stateById = new Map<number, State>(w.states.map((s) => [s.id, s]))
  const stateNamesLower = new Set(w.states.map((s) => s.name.trim().toLowerCase()))
  const seaLabels = w.labels.filter((l) => l.style === 'sea')
  const otherLabels = w.labels.filter((l) => l.style !== 'sea' && !(l.style === 'kingdom' && stateNamesLower.has(l.text.trim().toLowerCase())))

  const out: string[] = []
  out.push(`# ${title}`)
  out.push('')
  out.push(
    `> **Gazetteer do Mundo** · Seed \`${w.seed}\` · ${formatDistanceKm(widthKm)} × ${formatDistanceKm(heightKm)} · ` +
      `${w.states.length} ${w.states.length === 1 ? 'reino' : 'reinos'} · ${w.markers.length} ${w.markers.length === 1 ? 'lugar' : 'lugares'} · ` +
      `${w.rivers.length} ${w.rivers.length === 1 ? 'rio' : 'rios'}`,
  )
  out.push('')
  out.push('| Propriedade | Valor |')
  out.push('| --- | --- |')
  out.push(`| Dimensões | ${formatDistanceKm(widthKm)} × ${formatDistanceKm(heightKm)} (~${fmtInt(totalAreaKm2)} km²) |`)
  out.push(`| Terra / Água | ${fmtPct(landCells, total)} terra · ${fmtPct(total - landCells, total)} água |`)
  out.push(`| Escala | 1 unidade = ${w.settings.kmPerUnit.toLocaleString('pt-BR')} km |`)
  out.push(`| Grade | ${w.settings.gridType === 'hex' ? 'Hexagonal' : 'Quadrada'} (${formatDistanceKm(w.settings.gridKm)} por célula) |`)
  out.push('')

  // Table of contents
  if (w.states.length > 0 || freeMarkers.length > 0 || seaLabels.length > 0 || otherLabels.length > 0) {
    out.push('## Índice')
    out.push('')
    for (const st of w.states) {
      const name = escapeHeading(st.name) || '(sem nome)'
      out.push(`- [${name}](#${slug(name)})`)
    }
    if (freeMarkers.length > 0) out.push('- [Terras Livres e Mares](#terras-livres-e-mares)')
    if (seaLabels.length > 0 || otherLabels.length > 0) out.push('- [Mares e Regiões](#mares-e-regioes)')
    out.push('- [Referência de Viagem](#referencia-de-viagem)')
    out.push('')
  }

  // Kingdoms
  for (const st of w.states) {
    const info = stats.get(st.id)!
    const cap = st.capital !== null ? w.markers.find((m) => m.id === st.capital) : undefined
    const culture = CULTURE_NAMES[st.culture ?? 'classic']
    const neighborNames = [...info.neighbors]
      .map((id) => stateById.get(id)?.name)
      .filter((name): name is string => Boolean(name))
      .sort((a, b) => a.localeCompare(b, 'pt-BR'))
    const topBiomes = [...info.biomes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([b, c]) => `${BIOME_NAMES[b as Biome] ?? String(b)} (${fmtPct(c, info.cells)})`)

    out.push(`## ${escapeHeading(st.name) || '(sem nome)'}`)
    out.push('')
    out.push(`- **Capital:** ${cap ? escapeHeading(cap.name) : 'Nenhuma'}`)
    out.push(`- **Cultura de nomes:** ${culture}`)
    out.push(`- **Território:** ~${fmtAreaKm2(info.cells, n, totalAreaKm2)} (${fmtPct(info.cells, landCells)} das terras)`)
    out.push(`- **Acesso ao mar:** ${info.cells === 0 ? 'Sem território pintado' : info.hasCoast ? 'Sim (costeiro)' : 'Não (interior)'}`)
    out.push(`- **Fronteiras:** ${neighborNames.length ? neighborNames.join(', ') : 'Nenhuma'}`)
    if (topBiomes.length) out.push(`- **Biomas predominantes:** ${topBiomes.join(', ')}`)
    out.push('')

    const places = sortMarkers(markersByState.get(st.id) ?? [], st.capital)
    if (places.length === 0) {
      out.push('_Nenhum marcador registrado neste reino._')
      out.push('')
    } else {
      for (const m of places) {
        out.push(...formatMarkerEntry(w, m, m.id === st.capital))
        out.push('')
      }
    }
  }

  // Unclaimed / sea markers
  if (freeMarkers.length > 0) {
    out.push('## Terras Livres e Mares')
    out.push('')
    for (const m of sortMarkers(freeMarkers, null)) {
      out.push(...formatMarkerEntry(w, m, false))
      out.push('')
    }
  }

  // Geographic labels (seas & regions)
  if (seaLabels.length > 0 || otherLabels.length > 0) {
    out.push('## Mares e Regiões')
    out.push('')
    if (seaLabels.length > 0) {
      out.push('### Mares e Águas')
      out.push('')
      for (const l of seaLabels) out.push(`- *${escapeHeading(l.text)}*`)
      out.push('')
    }
    if (otherLabels.length > 0) {
      out.push('### Regiões e Rótulos')
      out.push('')
      for (const l of otherLabels) out.push(`- ${escapeHeading(l.text)}`)
      out.push('')
    }
  }

  // Travel reference table
  out.push('## Referência de Viagem')
  out.push('')
  out.push('| Meio de transporte | Velocidade | 1 célula da grade |')
  out.push('| --- | --- | --- |')
  const gridKm = w.settings.gridKm
  const fmtCellTime = (speed: number) => {
    const days = gridKm / speed
    if (days < 1) return `~${Math.max(1, Math.round(days * 24))} h`
    return `~${(Math.round(days * 10) / 10).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} dias`
  }
  out.push(`| A pé | ${TRAVEL_SPEEDS_KM_PER_DAY.foot} km/dia | ${fmtCellTime(TRAVEL_SPEEDS_KM_PER_DAY.foot)} |`)
  out.push(`| A cavalo | ${TRAVEL_SPEEDS_KM_PER_DAY.horse} km/dia | ${fmtCellTime(TRAVEL_SPEEDS_KM_PER_DAY.horse)} |`)
  out.push(`| De barco | ${TRAVEL_SPEEDS_KM_PER_DAY.ship} km/dia | ${fmtCellTime(TRAVEL_SPEEDS_KM_PER_DAY.ship)} |`)
  out.push('')

  return out.join('\n')
}
