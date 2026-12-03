import { describe, expect, it } from 'vitest'
import { overlayBoxes } from '../../core/settings'
import { parseTextContent, setupClient } from '../testHarness'

describe('MCP tool audit_layout', () => {
  it('exige mapa ativo e audita problemas introduzidos via ferramentas MCP', async () => {
    const { client, session } = await setupClient()

    const { tools } = await client.listTools()
    expect(tools.some((t) => t.name === 'audit_layout')).toBe(true)

    // Sem mundo carregado deve retornar erro MCP.
    const noWorld = await client.callTool({ name: 'audit_layout', arguments: {} })
    expect(noWorld.isError).toBe(true)

    // Gera mundo pequeno com água e terra.
    const gen = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'mcp-audit-s3', size: 'small', continents: 1, waterPct: 50, kingdoms: 2, placesDensity: 'none' },
      }),
    )
    expect(gen.ok).toBe(true)

    // Busca um ponto de oceano e um ponto de terra distante do mar (ou interior) para injetar problemas.
    const waterLocs = parseTextContent(
      await client.callTool({ name: 'find_locations', arguments: { terrain: 'ocean', limit: 2, avoidOverlays: false } }),
    )
    expect(waterLocs.locations.length).toBeGreaterThan(0)
    const waterPt = waterLocs.locations[0]

    // Adiciona cidade em água e porto em água aberta (sem terra próxima).
    const addedMarkers = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            { action: 'add', kind: 'city', x: waterPt.x, y: waterPt.y, name: 'Cidade Submersa' },
            { action: 'add', kind: 'port', x: waterPt.x, y: waterPt.y, name: 'Porto no Oceano' },
          ],
        },
      }),
    )
    expect(addedMarkers.results.every((r: { ok: boolean }) => r.ok)).toBe(true)

    // Adiciona rótulos sobrepostos e um rótulo sobre a rosa dos ventos.
    const { compass } = overlayBoxes(session.world!, 0)
    const compassX = (compass.minX + compass.maxX) / 2
    const compassY = (compass.minY + compass.maxY) / 2
    const addedLabels = parseTextContent(
      await client.callTool({
        name: 'manage_labels',
        arguments: {
          operations: [
            { action: 'add', x: 500, y: 300, text: 'Planície Central', size: 26, rotation: 0 },
            { action: 'add', x: 505, y: 304, text: 'Vale Central', size: 26, rotation: 0 },
            { action: 'add', x: compassX, y: compassY, text: 'Rosa Coberta', size: 20, rotation: 0 },
          ],
        },
      }),
    )
    expect(addedLabels.results.every((r: { ok: boolean }) => r.ok)).toBe(true)

    // Adiciona um reino vazio (sem território e sem capital).
    const emptyKingdom = parseTextContent(
      await client.callTool({
        name: 'manage_kingdoms',
        arguments: { action: 'add', name: 'Reino Perdido', color: '#7a6a3a' },
      }),
    )
    expect(emptyKingdom.ok).toBe(true)

    // Auditoria completa encontra todos os problemas injetados.
    const full = parseTextContent(await client.callTool({ name: 'audit_layout', arguments: {} }))
    expect(full.ok).toBe(true)
    expect(full.truncated).toBe(false)
    expect(full.totalIssues).toBeGreaterThanOrEqual(6)
    expect(full.byCode.marker_in_water).toBeGreaterThanOrEqual(1)
    expect(full.byCode.port_off_coast).toBeGreaterThanOrEqual(1)
    expect(full.byCode.label_overlap).toBeGreaterThanOrEqual(1)
    expect(full.byCode.label_on_compass).toBeGreaterThanOrEqual(1)
    expect(full.byCode.kingdom_without_territory).toBeGreaterThanOrEqual(1)
    expect(full.byCode.kingdom_without_capital).toBeGreaterThanOrEqual(1)

    // Filtro checks e maxIssues funcionam via schema MCP.
    const filtered = parseTextContent(
      await client.callTool({
        name: 'audit_layout',
        arguments: { checks: ['markersInWater', 'portsOffCoast'], maxIssues: 1 },
      }),
    )
    expect(filtered.ok).toBe(true)
    expect(filtered.issues).toHaveLength(1)
    expect(filtered.truncated).toBe(true)
    expect(filtered.totalIssues).toBeGreaterThanOrEqual(2)
    expect(filtered.issues[0].severity).toBe('error')

    // Validação Zod rejeita checks vazio ou maxIssues fora do intervalo.
    const badChecks = await client.callTool({ name: 'audit_layout', arguments: { checks: [] } })
    expect(badChecks.isError).toBe(true)
    const badMax = await client.callTool({ name: 'audit_layout', arguments: { maxIssues: 0 } })
    expect(badMax.isError).toBe(true)
  })
})
