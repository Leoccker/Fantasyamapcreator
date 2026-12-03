import { describe, expect, it } from 'vitest'
import { parseTextContent, setupClient } from '../testHarness'

describe('MCP query_places tool, resources, and prompts', () => {
  it('registers and executes query_places with text, notes, quadrant/bounds intersection, near, and pagination', async () => {
    const { client } = await setupClient()

    // Without active world, tool reports an error
    const noWorld = await client.callTool({ name: 'query_places', arguments: {} })
    expect(noWorld.isError).toBe(true)

    // Generate a deterministic small map
    await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'mcp-query-places', size: 'small', kingdoms: 3, placesDensity: 'normal' },
    })

    // Add markers with accents and notes in specific quadrants (small map = 1000x625, midpoint = 500x312.5)
    const addMarkers = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            { action: 'add', kind: 'port', x: 150, y: 120, name: 'São Lázaro', notes: 'Porto de pescadores no quadrante noroeste.' },
            { action: 'add', kind: 'castle', x: 850, y: 500, name: 'Cidadela de Ásgard', notes: 'Fortaleza antiga no sudeste.' },
            { action: 'add', kind: 'ruin', x: 165, y: 125, name: 'Torre Quebrada' },
          ],
        },
      }),
    )
    const [mNwId, mSeId, mRuinId] = addMarkers.results.map((r: { id: number }) => r.id)

    // Accent-insensitive search returns full notes
    const byText = parseTextContent(await client.callTool({ name: 'query_places', arguments: { text: 'sao' } }))
    expect(byText.total).toBe(1)
    expect(byText.items[0]).toMatchObject({
      type: 'marker',
      id: mNwId,
      kind: 'port',
      category: 'settlements',
      name: 'São Lázaro',
      notes: 'Porto de pescadores no quadrante noroeste.',
      auto: false,
      icon: null,
    })

    // Quadrant filter (nw) includes NW markers and excludes SE marker
    const nwRes = parseTextContent(
      await client.callTool({ name: 'query_places', arguments: { quadrant: 'nw', ids: [mNwId, mSeId, mRuinId] } }),
    )
    expect(nwRes.items.map((it: { id: number }) => it.id)).toEqual([mNwId, mRuinId])

    // Quadrant intersected with bounds narrows further
    const intersected = parseTextContent(
      await client.callTool({
        name: 'query_places',
        arguments: {
          quadrant: 'nw',
          bounds: { minX: 160, maxX: 900, minY: 100, maxY: 600 },
          ids: [mNwId, mSeId, mRuinId],
        },
      }),
    )
    expect(intersected.items.map((it: { id: number }) => it.id)).toEqual([mRuinId])

    // Disjoint quadrant + bounds yields empty result cleanly
    const disjoint = parseTextContent(
      await client.callTool({
        name: 'query_places',
        arguments: {
          quadrant: 'nw',
          bounds: { minX: 700, maxX: 950, minY: 400, maxY: 600 },
        },
      }),
    )
    expect(disjoint.total).toBe(0)
    expect(disjoint.items).toEqual([])

    // hasNotes filter
    const withNotes = parseTextContent(
      await client.callTool({ name: 'query_places', arguments: { hasNotes: true, ids: [mNwId, mSeId, mRuinId] } }),
    )
    expect(withNotes.items.map((it: { id: number }) => it.id)).toEqual([mNwId, mSeId])

    // near + distance ordering
    const nearRes = parseTextContent(
      await client.callTool({
        name: 'query_places',
        arguments: { near: { x: 164, y: 125, radius: 30 }, ids: [mNwId, mSeId, mRuinId] },
      }),
    )
    expect(nearRes.items.map((it: { id: number }) => it.id)).toEqual([mRuinId, mNwId])
    expect(nearRes.items[0].distance).toBeLessThan(nearRes.items[1].distance)

    // sort: 'distance' without near returns an error
    const badSort = await client.callTool({ name: 'query_places', arguments: { sort: 'distance' } })
    expect(badSort.isError).toBe(true)

    await client.close()
  })

  it('exposes world://summary and world://gazetteer.md resources both before and after world creation', async () => {
    const { client } = await setupClient()

    const listed = await client.listResources()
    const uris = listed.resources.map((r) => r.uri)
    expect(uris).toContain('world://summary')
    expect(uris).toContain('world://gazetteer.md')

    // Before any world is created: both succeed cleanly without JSON-RPC errors
    const emptySummary = await client.readResource({ uri: 'world://summary' })
    expect(emptySummary.contents[0].mimeType).toBe('application/json')
    const emptyJson = JSON.parse((emptySummary.contents[0] as { text: string }).text)
    expect(emptyJson.hasWorld).toBe(false)
    expect(emptyJson.status.hasWorld).toBe(false)
    expect(emptyJson.summary).toBeUndefined()

    const emptyGazetteer = await client.readResource({ uri: 'world://gazetteer.md' })
    expect(emptyGazetteer.contents[0].mimeType).toBe('text/markdown')
    expect((emptyGazetteer.contents[0] as { text: string }).text).toBe(
      '# Nenhum mapa ativo\n\nUse `generate_world` ou `load_world` para iniciar um mapa.\n',
    )

    // After generating a world: both return rich world data
    await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'resource-world', size: 'small', kingdoms: 2, title: 'Terras de Eldoria' },
    })

    const activeSummary = await client.readResource({ uri: 'world://summary' })
    const activeJson = JSON.parse((activeSummary.contents[0] as { text: string }).text)
    expect(activeJson.hasWorld).toBe(true)
    expect(activeJson.status.hasWorld).toBe(true)
    expect(activeJson.rev).toBeGreaterThanOrEqual(1)
    expect(activeJson.summary.meta.seed).toBe('resource-world')
    expect(activeJson.summary.kingdoms.length).toBeGreaterThan(0)

    const activeGazetteer = await client.readResource({ uri: 'world://gazetteer.md' })
    const md = (activeGazetteer.contents[0] as { text: string }).text
    expect(md).toContain('# Terras de Eldoria')
    expect(md).toContain('Gazetteer do Mundo')
    expect(md).toContain('Referência de Viagem')

    await client.close()
  })

  it('lists and renders populate_kingdom, enrich_lore, and audit_and_fix_layout prompts', async () => {
    const { client } = await setupClient()

    const listed = await client.listPrompts()
    const names = listed.prompts.map((p) => p.name)
    expect(names).toEqual(expect.arrayContaining(['populate_kingdom', 'enrich_lore', 'audit_and_fix_layout']))

    // 1. populate_kingdom
    const pop = await client.getPrompt({
      name: 'populate_kingdom',
      arguments: { kingdomId: '2', density: 'high', style: 'alta fantasia marítima' },
    })
    const popText = (pop.messages[0].content as { type: string; text: string }).text
    expect(popText).toContain('kingdomId = 2')
    expect(popText).toContain('alta fantasia marítima')
    expect(popText).toContain('query_places')
    expect(popText).toContain('find_locations')
    expect(popText).toContain('manage_markers')
    expect(popText).toContain('audit_layout')

    // 2. enrich_lore (with and without optional args)
    const enrichAll = await client.getPrompt({ name: 'enrich_lore', arguments: {} })
    const enrichAllText = (enrichAll.messages[0].content as { type: string; text: string }).text
    expect(enrichAllText).toContain('query_places({ hasNotes: false })')
    expect(enrichAllText).toContain('world://gazetteer.md')
    expect(enrichAllText).toContain('manage_markers')

    const enrichOne = await client.getPrompt({
      name: 'enrich_lore',
      arguments: { kingdomId: '1', tone: 'sombrio' },
    })
    const enrichOneText = (enrichOne.messages[0].content as { type: string; text: string }).text
    expect(enrichOneText).toContain('query_places({ hasNotes: false, kingdomId: 1 })')
    expect(enrichOneText).toContain('sombrio')

    // 3. audit_and_fix_layout
    const audit = await client.getPrompt({ name: 'audit_and_fix_layout', arguments: {} })
    const auditText = (audit.messages[0].content as { type: string; text: string }).text
    expect(auditText).toContain('audit_layout')
    expect(auditText).toContain('render_preview')
    expect(auditText).toContain('manage_markers')
    expect(auditText).toContain('manage_labels')

    await client.close()
  })
})
