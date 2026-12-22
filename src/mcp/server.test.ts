import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseWorld } from '../core/world'
import { PARCHMENT } from '../render/palette'
import { resolveSafePath } from './session'
import { parseTextContent, setupClient } from './testHarness'

describe('MCP server end-to-end', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('exposes all 30 tools, 2 resources and 3 prompts and runs a full worldbuilding workflow', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-mcp-'))
    tempDirs.push(dir)
    const { client, session, liveBridge } = await setupClient(dir)

    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'audit_layout',
      'brush_stroke',
      'create_submap',
      'edit_city',
      'editor_view',
      'find_locations',
      'generate_city',
      'generate_world',
      'get_city_info',
      'import_svg_outline',
      'inspect_world',
      'live_preview',
      'load_world',
      'manage_icons',
      'manage_kingdoms',
      'manage_labels',
      'manage_markers',
      'manage_rivers',
      'manage_routes',
      'manage_submaps',
      'measure_route',
      'query_places',
      'regenerate_kingdoms',
      'regenerate_places',
      'render_city_preview',
      'render_preview',
      'sample_point',
      'save_world',
      'undo_redo',
      'update_settings',
    ])

    for (const name of ['generate_world', 'create_submap', 'import_svg_outline']) {
      const tool = tools.find((t) => t.name === name)!
      const sizeProp = (tool.inputSchema as { properties?: { size?: { enum?: string[] } } }).properties?.size
      expect(sizeProp?.enum, name).toContain('huge')
    }

    const { resources } = await client.listResources()
    expect(resources.map((r) => r.uri).sort()).toEqual(['world://gazetteer.md', 'world://summary'])

    const { prompts } = await client.listPrompts()
    expect(prompts.map((p) => p.name).sort()).toEqual(['audit_and_fix_layout', 'enrich_lore', 'populate_kingdom'])

    // Calling inspect_world without a world returns an MCP tool error.
    const emptyRes = await client.callTool({ name: 'inspect_world', arguments: {} })
    expect(emptyRes.isError).toBe(true)

    // 1. Generate world
    const gen = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'mcp-e2e', size: 'small', continents: 2, waterPct: 55, kingdoms: 3, title: 'Terras de Aethel' },
      }),
    )
    expect(gen.ok).toBe(true)
    expect(gen.summary.meta.width).toBe(1000)
    expect(gen.summary.kingdoms.length).toBe(3)
    expect(gen.summary.settings.title).toBe('Terras de Aethel')

    // 2. Find coastal locations and sample one
    const coasts = parseTextContent(
      await client.callTool({ name: 'find_locations', arguments: { terrain: 'coast', limit: 3 } }),
    )
    expect(coasts.locations.length).toBeGreaterThan(0)
    const portPos = coasts.locations[0]

    const sampled = parseTextContent(
      await client.callTool({ name: 'sample_point', arguments: { x: portPos.x, y: portPos.y } }),
    )
    expect(sampled.isLand).toBe(true)
    expect(sampled.isCoast).toBe(true)

    // 3. Sculpt terrain and paint a fantasy biome
    const sculpt = parseTextContent(
      await client.callTool({
        name: 'brush_stroke',
        arguments: {
          tool: 'raise',
          points: [
            { x: portPos.x, y: portPos.y },
            { x: portPos.x + 25, y: portPos.y + 10 },
          ],
          radius: 40,
          strength: 0.7,
          passes: 2,
        },
      }),
    )
    expect(sculpt.ok).toBe(true)
    expect(sculpt.touchedCells).toBeGreaterThan(0)

    const paint = parseTextContent(
      await client.callTool({
        name: 'brush_stroke',
        arguments: {
          tool: 'biome',
          biome: 'MagicForest',
          points: [{ x: portPos.x, y: portPos.y }],
          radius: 35,
        },
      }),
    )
    expect(paint.ok).toBe(true)
    expect(paint.changed).toBe(true)

    // 4. Add/update kingdom and paint territory
    const newK = parseTextContent(
      await client.callTool({
        name: 'manage_kingdoms',
        arguments: { action: 'add', name: 'Liga dos Corsários', color: '#2f7f74' },
      }),
    )
    expect(newK.kingdom.name).toBe('Liga dos Corsários')
    const kPaint = parseTextContent(
      await client.callTool({
        name: 'brush_stroke',
        arguments: {
          tool: 'kingdom',
          kingdomId: newK.kingdom.id,
          points: [{ x: portPos.x, y: portPos.y }],
          radius: 45,
        },
      }),
    )
    expect(kPaint.ok).toBe(true)

    // 5. Manage markers (including linking a capital to the new kingdom) & labels
    const markers = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            {
              action: 'add',
              kind: 'port',
              x: portPos.x,
              y: portPos.y,
              name: 'Porto da Bruma',
              notes: 'Mercado de especiarias e guilda de navegadores.',
              capitalOfKingdomId: newK.kingdom.id,
            },
            { action: 'add', kind: 'dungeon', x: 500, y: 310, name: 'Abismo Antigo' },
          ],
        },
      }),
    )
    expect(markers.results).toHaveLength(2)
    const portId = markers.results[0].id
    const dungeonId = markers.results[1].id

    // Verify capital linked via manage_markers, then unlink & re-link via manage_kingdoms
    expect(session.world?.states.find((s) => s.id === newK.kingdom.id)?.capital).toBe(portId)
    const unlinked = parseTextContent(
      await client.callTool({ name: 'manage_kingdoms', arguments: { action: 'update', id: newK.kingdom.id, capitalId: null } }),
    )
    expect(unlinked.kingdom.capital).toBeNull()
    const relinked = parseTextContent(
      await client.callTool({ name: 'manage_kingdoms', arguments: { action: 'update', id: newK.kingdom.id, capitalId: portId } }),
    )
    expect(relinked.kingdom.capital).toBe(portId)

    const markerUpdate = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            { action: 'update', id: portId, notes: 'Atualizado com gancho de campanha.' },
            { action: 'remove', id: dungeonId },
          ],
        },
      }),
    )
    expect(markerUpdate.results.every((r: { ok: boolean }) => r.ok)).toBe(true)

    const labels = parseTextContent(
      await client.callTool({
        name: 'manage_labels',
        arguments: {
          operations: [{ action: 'add', x: 180, y: 120, text: 'Mar das Brumas', size: 28, rotation: -12 }],
        },
      }),
    )
    expect(labels.results[0].ok).toBe(true)

    // 6. Update settings & test compact undo/redo
    const settingsRes = parseTextContent(
      await client.callTool({ name: 'update_settings', arguments: { gridType: 'square', gridKm: 100 } }),
    )
    expect(settingsRes.settings.gridType).toBe('square')

    const undoneRaw = await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } })
    const undoneText = (undoneRaw.content as { type: string; text?: string }[])[0].text!
    expect(undoneText.length).toBeLessThan(600) // compact payload, not full map dump
    const undone = JSON.parse(undoneText)
    expect(undone.changed).toBe(true)
    expect(undone.settings.gridType).toBe('hex')
    expect(undone.counts.kingdoms).toBe(4)

    const redone = parseTextContent(await client.callTool({ name: 'undo_redo', arguments: { action: 'redo' } }))
    expect(redone.changed).toBe(true)
    expect(redone.settings.gridType).toBe('square')

    // 7. Render preview (inline PNG + SVG export)
    const previewRes = await client.callTool({
      name: 'render_preview',
      arguments: { maxWidth: 512, outputPath: 'preview.svg', layers: { tint: true } },
    })
    const previewContent = previewRes.content as { type: string; data?: string; mimeType?: string; text?: string }[]
    const imgBlock = previewContent.find((c) => c.type === 'image')
    expect(imgBlock?.mimeType).toBe('image/png')
    expect(imgBlock?.data && Buffer.from(imgBlock.data, 'base64').subarray(0, 4).toString('hex')).toBe('89504e47')
    const svgOnDisk = await readFile(path.join(dir, 'preview.svg'), 'utf8')
    expect(svgOnDisk).toContain('<svg ')
    expect(svgOnDisk).toContain('Porto da Bruma')

    // 8. Save JSON and verify round-trip compatibility with app's parseWorld + load_world
    const saved = parseTextContent(await client.callTool({ name: 'save_world', arguments: { filePath: 'aethel.json' } }))
    expect(saved.ok).toBe(true)
    const rawJson = await readFile(path.join(dir, 'aethel.json'), 'utf8')
    const parsed = parseWorld(rawJson)
    expect(parsed.settings.title).toBe('Terras de Aethel')
    expect(parsed.markers.some((m) => m.name === 'Porto da Bruma')).toBe(true)
    expect(session.filePath).toBe(path.join(dir, 'aethel.json'))

    // Load into a fresh MCP server instance
    const { client: client2 } = await setupClient(dir)
    const loaded = parseTextContent(await client2.callTool({ name: 'load_world', arguments: { filePath: 'aethel.json' } }))
    expect(loaded.ok).toBe(true)
    expect(loaded.summary.settings.title).toBe('Terras de Aethel')
    expect(loaded.summary.markers.items.some((m: { name: string }) => m.name === 'Porto da Bruma')).toBe(true)

    // 9. Regenerate kingdoms preserves hand-made markers
    const regen = parseTextContent(
      await client2.callTool({ name: 'regenerate_kingdoms', arguments: { count: 2, variant: 1 } }),
    )
    expect(regen.ok).toBe(true)
    expect(regen.kingdoms.length).toBeGreaterThan(0)

    // 10. Start/status/stop live-preview bridge tool
    const liveOff = parseTextContent(await client.callTool({ name: 'live_preview', arguments: { action: 'status' } }))
    expect(liveOff.running).toBe(false)
    const liveOn = parseTextContent(await client.callTool({ name: 'live_preview', arguments: { action: 'start', port: 0 } }))
    expect(liveOn.running).toBe(true)
    expect(liveOn.connectUrl).toContain('?mcp=')
    const liveStopped = parseTextContent(await client.callTool({ name: 'live_preview', arguments: { action: 'stop' } }))
    expect(liveStopped.running).toBe(false)
    expect(liveBridge.running).toBe(false)
  }, 15_000)

  it('expands leading ~ in resolveSafePath while preserving workdir jail checks', () => {
    expect(resolveSafePath('~/Documents/mapa.json')).toBe(path.join(os.homedir(), 'Documents', 'mapa.json'))
    expect(resolveSafePath('~')).toBe(os.homedir())
    expect(resolveSafePath('~literal/mapa.json')).toBe(path.resolve('~literal/mapa.json'))
    expect(resolveSafePath('~/Documents/mapa.json', os.homedir())).toBe(path.join(os.homedir(), 'Documents', 'mapa.json'))
    expect(() => resolveSafePath('~/Documents/mapa.json', path.join(os.tmpdir(), 'fmc-jail'))).toThrow(/fora do diretório permitido/)
  })

  it('does not add a marker when capitalOfKingdomId does not exist', async () => {
    const { client, session } = await setupClient()
    await client.callTool({ name: 'generate_world', arguments: { seed: 'marker-check', size: 'small', kingdoms: 1 } })
    const beforeCount = session.world!.markers.length

    const res = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [{ action: 'add', kind: 'city', x: 300, y: 200, name: 'Fantasma', capitalOfKingdomId: 999 }],
        },
      }),
    )
    expect(res.changed).toBe(false)
    expect(res.results).toEqual([{ action: 'add', ok: false, error: expect.stringContaining('999') }])
    expect(session.world!.markers.length).toBe(beforeCount)
    expect(session.world!.markers.some((m) => m.name === 'Fantasma')).toBe(false)
  })

  it('supports biome eraser, kingdom culture/remove, and styled/curved labels via MCP', async () => {
    const { client, session } = await setupClient()
    await client.callTool({ name: 'generate_world', arguments: { seed: 'mcp-new', size: 'small', kingdoms: 2 } })
    const st = session.world!.states[0]

    // Culture update
    const updated = parseTextContent(
      await client.callTool({ name: 'manage_kingdoms', arguments: { action: 'update', id: st.id, culture: 'dwarven' } }),
    )
    expect(updated.kingdom.culture).toBe('dwarven')

    // Styled + curved label
    const lbl = parseTextContent(
      await client.callTool({
        name: 'manage_labels',
        arguments: { operations: [{ action: 'add', x: 200, y: 150, text: 'Mar do Sul', style: 'sea', curve: 40 }] },
      }),
    )
    expect(lbl.results[0].ok).toBe(true)
    expect(session.world!.labels.at(-1)).toMatchObject({ style: 'sea', curve: 40 })

    // Paint biome then erase it back to automatic climate
    const land = parseTextContent(await client.callTool({ name: 'find_locations', arguments: { terrain: 'land', limit: 1 } }))
    const pt = land.locations[0]
    await client.callTool({ name: 'brush_stroke', arguments: { tool: 'biome', biome: 'Desert', points: [{ x: pt.x, y: pt.y }], radius: 30 } })
    expect(session.world!.biomeOverride.some((b) => b !== 255)).toBe(true)
    const erased = parseTextContent(
      await client.callTool({ name: 'brush_stroke', arguments: { tool: 'biome', biome: 'auto', points: [{ x: pt.x, y: pt.y }], radius: 40 } }),
    )
    expect(erased.changed).toBe(true)
    expect(session.world!.biomeOverride.every((b) => b === 255)).toBe(true)

    // Remove kingdom
    const removed = parseTextContent(await client.callTool({ name: 'manage_kingdoms', arguments: { action: 'remove', id: st.id } }))
    expect(removed.changed).toBe(true)
    expect(session.world!.states.some((s) => s.id === st.id)).toBe(false)
    expect(session.world!.stateId.some((id) => id === st.id)).toBe(false)
  })

  it('supports manage_routes generate, add (fromId/toId and points), list, remove and inspect_world count', async () => {
    const { client, session } = await setupClient()
    await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'mcp-routes', size: 'small', continents: 2, waterPct: 50, kingdoms: 3, placesDensity: 'none' },
    })

    // generate_world não cria rotas automaticamente
    const before = parseTextContent(await client.callTool({ name: 'inspect_world', arguments: {} }))
    expect(before.summary.routes.total).toBe(0)

    // generate automático só terrestre (scope: 'land')
    const gen = parseTextContent(await client.callTool({ name: 'manage_routes', arguments: { action: 'generate', scope: 'land' } }))
    expect(gen.ok).toBe(true)
    expect(gen.total).toBeGreaterThan(0)
    expect(gen.ids.length).toBe(gen.total)

    // scope: 'sea' sem portos não deve devolver ids das estradas terrestres
    const genSeaEmpty = parseTextContent(await client.callTool({ name: 'manage_routes', arguments: { action: 'generate', scope: 'sea' } }))
    expect(genSeaEmpty.ids).toEqual([])

    // add entre dois marcadores do mesmo reino
    const st = session.world!.states[0]
    const cap = session.world!.markers.find((m) => m.id === st.capital)!
    const other = session.world!.markers.find((m) => m.id !== cap.id)!
    const added = parseTextContent(
      await client.callTool({
        name: 'manage_routes',
        arguments: { action: 'add', kind: 'trail', name: 'Atalho do Rei', fromId: cap.id, toId: other.id },
      }),
    )
    expect(added.ok).toBe(true)
    expect(added.route.name).toBe('Atalho do Rei')
    expect(added.route.kind).toBe('trail')

    // add por points com snapToTerrain: true e false
    const byPointsSnapped = parseTextContent(
      await client.callTool({
        name: 'manage_routes',
        arguments: {
          action: 'add',
          kind: 'road',
          name: 'Estrada por Pontos',
          points: [
            { x: cap.x, y: cap.y },
            { x: other.x, y: other.y },
          ],
          snapToTerrain: true,
        },
      }),
    )
    expect(byPointsSnapped.ok).toBe(true)
    expect(byPointsSnapped.route.points.length).toBeGreaterThanOrEqual(4)

    const byPointsDirect = parseTextContent(
      await client.callTool({
        name: 'manage_routes',
        arguments: {
          action: 'add',
          kind: 'sea',
          points: [
            { x: 10, y: 10 },
            { x: 40, y: 25 },
          ],
          snapToTerrain: false,
        },
      }),
    )
    expect(byPointsDirect.ok).toBe(true)
    expect(byPointsDirect.route.points).toEqual([10, 10, 40, 25])

    // list e inspect_world refletem a contagem
    const listed = parseTextContent(await client.callTool({ name: 'manage_routes', arguments: { action: 'list' } }))
    expect(listed.total).toBe(gen.total + 3)
    const after = parseTextContent(await client.callTool({ name: 'inspect_world', arguments: {} }))
    expect(after.summary.routes.total).toBe(gen.total + 3)

    // remove
    const rem = parseTextContent(await client.callTool({ name: 'manage_routes', arguments: { action: 'remove', id: added.id } }))
    expect(rem.ok).toBe(true)
    expect(rem.changed).toBe(true)
    expect(session.world!.routes.some((r) => r.id === added.id)).toBe(false)
  })

  it('supports generate_world with template/climate and manage_rivers add, update, list, remove and inspect_world', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-mcp-rivers-'))
    tempDirs.push(dir)
    const { client, session } = await setupClient(dir)

    // waterPct fracionário é rejeitado pelo schema Zod.
    const badWater = await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'bad-water', size: 'small', waterPct: 12.5 },
    })
    expect(badWater.isError).toBe(true)

    const gen = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'mcp-world-types', size: 'small', template: 'inland', climate: 'equatorial', kingdoms: 2 },
      }),
    )
    expect(gen.ok).toBe(true)
    expect(gen.summary.meta.template).toBe('inland')
    expect(gen.summary.meta.climate).toBe('equatorial')
    expect(gen.summary.meta.oceanCells).toBe(0)
    expect(session.world!.params.waterPct).toBe(15)
    expect(gen.summary.rivers.manual).toBe(0)
    const initialTotal = gen.summary.rivers.total

    // Encontrar um ponto alto em terra para nascente
    const w = session.world!
    let best = 0
    for (let i = 0; i < w.elevation.length; i++) if (w.elevation[i] > w.elevation[best]) best = i
    const sx = w.points[2 * best]
    const sy = w.points[2 * best + 1]

    // add rio manual com autoDrain
    const added = parseTextContent(
      await client.callTool({
        name: 'manage_rivers',
        arguments: { action: 'add', name: 'Rio Solis', points: [{ x: sx, y: sy }], width: 'wide', autoDrain: true },
      }),
    )
    expect(added.ok).toBe(true)
    expect(added.river.name).toBe('Rio Solis')
    expect(added.river.auto).toBe(false)
    expect(added.totalRivers).toBe(initialTotal + 1)

    // update sem `name` retorna erro (não apaga nome silenciosamente)
    const badUpdate = await client.callTool({ name: 'manage_rivers', arguments: { action: 'update', id: added.id } })
    expect(badUpdate.isError).toBe(true)

    // render_preview exporta SVG contendo o rio manual em mapa inland
    const svgOut = path.join(dir, 'inland-river.svg')
    const preview = parseTextContent(
      await client.callTool({ name: 'render_preview', arguments: { format: 'svg', outputPath: svgOut, inline: false } }),
    )
    expect(preview.ok).toBe(true)
    const svgText = await readFile(svgOut, 'utf8')
    expect(svgText).toContain(`stroke="${PARCHMENT.river}"`)
    expect(svgText).toContain('mcpLandClip')

    // list e inspect_world refletem a contagem de rios manuais
    const listed = parseTextContent(await client.callTool({ name: 'manage_rivers', arguments: { action: 'list' } }))
    expect(listed.total).toBe(initialTotal + 1)
    expect(listed.manual).toBe(1)

    const inspected = parseTextContent(await client.callTool({ name: 'inspect_world', arguments: {} }))
    expect(inspected.summary.rivers.total).toBe(initialTotal + 1)
    expect(inspected.summary.rivers.manual).toBe(1)

    // update (renomear)
    const updated = parseTextContent(
      await client.callTool({ name: 'manage_rivers', arguments: { action: 'update', id: added.id, name: 'Grande Rio Solis' } }),
    )
    expect(updated.ok).toBe(true)
    expect(updated.river.name).toBe('Grande Rio Solis')

    // Esculpir relevo preserva o rio manual
    await client.callTool({
      name: 'brush_stroke',
      arguments: { tool: 'raise', points: [{ x: sx + 15, y: sy + 15 }], radius: 25, strength: 0.4 },
    })
    expect(session.world!.rivers.some((r) => r.id === added.id && r.name === 'Grande Rio Solis')).toBe(true)

    // remove + undo
    const removed = parseTextContent(await client.callTool({ name: 'manage_rivers', arguments: { action: 'remove', id: added.id } }))
    expect(removed.ok).toBe(true)
    expect(session.world!.rivers.some((r) => r.id === added.id)).toBe(false)

    await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } })
    expect(session.world!.rivers.some((r) => r.id === added.id)).toBe(true)
  }, 15_000)

  it('supports placesDensity in generate_world and regenerate_places by category with undo', async () => {
    const { client, session } = await setupClient()
    const gen = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'mcp-places', size: 'small', continents: 2, waterPct: 55, kingdoms: 3, placesDensity: 'normal' },
      }),
    )
    expect(gen.ok).toBe(true)
    expect(gen.summary.meta.placesDensity).toBe('normal')
    expect(gen.summary.markers.byCategory.settlements).toBeGreaterThan(0)
    expect(
      gen.summary.markers.byCategory.fortifications +
        gen.summary.markers.byCategory.sacred +
        gen.summary.markers.byCategory.dangers,
    ).toBeGreaterThan(0)

    // Add a manual marker and regenerate only dangers -> manual marker + other categories stay intact.
    const manual = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: { operations: [{ action: 'add', kind: 'dungeon', x: 500, y: 300, name: 'Masmorra Manual' }] },
      }),
    )
    const manualId = manual.results[0].id
    const sacredBefore = session.world!.markers.filter((m) => m.kind === 'temple' || m.kind === 'shrine' || m.kind === 'stones')

    const regenDangers = parseTextContent(
      await client.callTool({
        name: 'regenerate_places',
        arguments: { density: 'high', categories: ['dangers'], variant: 2 },
      }),
    )
    expect(regenDangers.ok).toBe(true)
    expect(regenDangers.changed).toBe(true)
    expect(session.world!.markers.some((m) => m.id === manualId && m.name === 'Masmorra Manual')).toBe(true)
    expect(session.world!.markers.filter((m) => m.kind === 'temple' || m.kind === 'shrine' || m.kind === 'stones')).toEqual(sacredBefore)

    // Removing all auto places keeps capitals and manual markers; repeating is a no-op (changed: false).
    const cleared = parseTextContent(
      await client.callTool({ name: 'regenerate_places', arguments: { density: 'none' } }),
    )
    expect(cleared.ok).toBe(true)
    expect(cleared.changed).toBe(true)
    expect(session.world!.markers.some((m) => m.id === manualId)).toBe(true)
    expect(session.world!.markers.every((m) => !m.auto || m.kind === 'capital')).toBe(true)

    const clearedAgain = parseTextContent(
      await client.callTool({ name: 'regenerate_places', arguments: { density: 'none' } }),
    )
    expect(clearedAgain.ok).toBe(true)
    expect(clearedAgain.changed).toBe(false)

    // Omitting density inherits w.params.placesDensity ('normal').
    const inherited = parseTextContent(
      await client.callTool({ name: 'regenerate_places', arguments: { variant: 4 } }),
    )
    expect(inherited.ok).toBe(true)
    expect(inherited.changed).toBe(true)
    expect(inherited.addedCount).toBeGreaterThan(0)

    // regenerate_kingdoms respects placesDensity ('none' vs 'high').
    const rkNone = parseTextContent(
      await client.callTool({ name: 'regenerate_kingdoms', arguments: { count: 2, variant: 1, placesDensity: 'none' } }),
    )
    expect(rkNone.ok).toBe(true)
    expect(session.world!.markers.filter((m) => m.auto && m.kind !== 'capital' && m.kind !== 'town')).toEqual([])

    const rkHigh = parseTextContent(
      await client.callTool({ name: 'regenerate_kingdoms', arguments: { count: 2, variant: 2, placesDensity: 'high' } }),
    )
    expect(rkHigh.ok).toBe(true)
    expect(session.world!.markers.some((m) => m.auto && m.kind !== 'capital' && m.kind !== 'town')).toBe(true)

    // Undo restores the previous snapshot cleanly.
    const beforeUndo = session.world!.markers.length
    await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } })
    expect(session.world!.markers.length).not.toBe(beforeUndo)
  })

  it('supports visual theme in update_settings, generate_world, and import_svg_outline', async () => {
    const { client, session } = await setupClient()
    const islandSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><ellipse cx="100" cy="60" rx="65" ry="38" fill="#1a1a1a"/></svg>'

    // generate_world aceita theme opcional
    const genDark = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'theme-dark', size: 'small', kingdoms: 1, theme: 'dark', title: 'Terras Sombrias' },
      }),
    )
    expect(genDark.ok).toBe(true)
    expect(genDark.summary.settings.theme).toBe('dark')
    expect(session.world!.settings.theme).toBe('dark')

    // generate_world sem theme volta ao padrão (parchment)
    const genDefault = parseTextContent(
      await client.callTool({
        name: 'generate_world',
        arguments: { seed: 'theme-default', size: 'small', kingdoms: 1 },
      }),
    )
    expect(genDefault.ok).toBe(true)
    expect(genDefault.summary.settings.theme).toBe('parchment')

    // update_settings aceita tema válido e rejeita inválido pelo zod
    const updNautical = parseTextContent(
      await client.callTool({
        name: 'update_settings',
        arguments: { theme: 'nautical', title: 'Carta de Solis' },
      }),
    )
    expect(updNautical.ok).toBe(true)
    expect(updNautical.changed).toBe(true)
    expect(updNautical.settings.theme).toBe('nautical')

    const updBad = await client.callTool({
      name: 'update_settings',
      arguments: { theme: 'xyz' },
    })
    expect(updBad.isError).toBe(true)
    expect(session.world!.settings.theme).toBe('nautical')

    // import_svg_outline sem theme preserva settings anteriores (incluindo theme e title)
    const impKeep = parseTextContent(
      await client.callTool({
        name: 'import_svg_outline',
        arguments: { svg: islandSvg, seed: 'svg-keep', size: 'small', kingdoms: 1 },
      }),
    )
    expect(impKeep.ok).toBe(true)
    expect(impKeep.summary.settings.theme).toBe('nautical')
    expect(impKeep.summary.settings.title).toBe('Carta de Solis')

    // import_svg_outline com theme aplica só o novo tema preservando as demais settings
    const impOverride = parseTextContent(
      await client.callTool({
        name: 'import_svg_outline',
        arguments: { svg: islandSvg, seed: 'svg-political', size: 'small', kingdoms: 1, theme: 'political' },
      }),
    )
    expect(impOverride.ok).toBe(true)
    expect(impOverride.summary.settings.theme).toBe('political')
    expect(impOverride.summary.settings.title).toBe('Carta de Solis')
  })

  it('supports create_submap by kingdomId and crop, validates exclusivity, clears filePath, renders/audits, and undoes to exact parent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-mcp-submap-'))
    tempDirs.push(dir)
    const { client, session } = await setupClient(dir)

    await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'mcp-submap', size: 'small', continents: 2, waterPct: 50, kingdoms: 3, title: 'Mapa Pai' },
    })
    const parentFile = path.join(dir, 'pai.json')
    const savedParent = parseTextContent(await client.callTool({ name: 'save_world', arguments: { filePath: 'pai.json' } }))
    expect(savedParent.ok).toBe(true)
    expect(session.filePath).toBe(parentFile)
    const parentSnapshot = session.world!
    const targetKingdom = parentSnapshot.states[0]

    // Erros: passar ambos ou nenhum
    const bothRes = await client.callTool({
      name: 'create_submap',
      arguments: { kingdomId: targetKingdom.id, crop: { minX: 100, minY: 100, maxX: 400, maxY: 300 } },
    })
    expect(bothRes.isError).toBe(true)
    expect(session.filePath).toBe(parentFile)

    const noneRes = await client.callTool({ name: 'create_submap', arguments: {} })
    expect(noneRes.isError).toBe(true)
    expect(session.filePath).toBe(parentFile)

    // Submapa por kingdomId com afluentes e povoados locais
    const subByKingdom = parseTextContent(
      await client.callTool({
        name: 'create_submap',
        arguments: {
          kingdomId: targetKingdom.id,
          margin: 0.12,
          size: 'small',
          detail: 0.5,
          generateTributaries: true,
          generateLocalPlaces: true,
        },
      }),
    )
    expect(subByKingdom.ok).toBe(true)
    expect(subByKingdom.crop.maxX).toBeGreaterThan(subByKingdom.crop.minX)
    expect(subByKingdom.crop.maxY).toBeGreaterThan(subByKingdom.crop.minY)
    expect(subByKingdom.scale.kmPerUnit).toBeLessThan(parentSnapshot.settings.kmPerUnit)
    expect(subByKingdom.scale.gridKm).toBeGreaterThan(0)
    expect(subByKingdom.scale.widthKm).toBeGreaterThan(0)
    expect(subByKingdom.scale.heightKm).toBeGreaterThan(0)
    expect(subByKingdom.summary.settings.title).toBe(targetKingdom.name)

    // Proteção de filePath: mapa-pai não pode ser sobrescrito por save_world sem filePath
    expect(session.filePath).toBeNull()
    const saveWithoutPath = await client.callTool({ name: 'save_world', arguments: {} })
    expect(saveWithoutPath.isError).toBe(true)
    const parentOnDisk = parseWorld(await readFile(parentFile, 'utf8'))
    expect(parentOnDisk.seed).toBe(parentSnapshot.seed)
    expect(parentOnDisk.settings.title).toBe('Mapa Pai')

    // render_preview e audit_layout funcionam normalmente no submapa
    const previewRes = await client.callTool({ name: 'render_preview', arguments: { maxWidth: 400 } })
    expect(previewRes.isError).toBeFalsy()
    const previewContent = previewRes.content as { type: string; mimeType?: string }[]
    expect(previewContent.some((c) => c.type === 'image' && c.mimeType === 'image/png')).toBe(true)

    const auditRes = parseTextContent(await client.callTool({ name: 'audit_layout', arguments: {} }))
    expect(auditRes.ok).toBe(true)

    // undo restaura o mapa-pai exato
    const undone = parseTextContent(await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } }))
    expect(undone.changed).toBe(true)
    expect(session.world).toBe(parentSnapshot)
    expect(session.world!.settings.title).toBe('Mapa Pai')

    // Submapa por crop explícito e título customizado
    const subByCrop = parseTextContent(
      await client.callTool({
        name: 'create_submap',
        arguments: {
          crop: { minX: 100, minY: 100, maxX: 500, maxY: 350 },
          size: 'small',
          detail: 0,
          title: 'Vale do Norte',
        },
      }),
    )
    expect(subByCrop.ok).toBe(true)
    expect(subByCrop.crop).toEqual({ minX: 100, minY: 100, maxX: 500, maxY: 350 })
    expect(subByCrop.summary.settings.title).toBe('Vale do Norte')
    expect(session.world!.params.region).toBeDefined()
    expect(session.filePath).toBeNull()
  }, 20_000)

  it('lists, opens and deletes submaps, and save_world never writes a child over the parent file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-sub-'))
    tempDirs.push(dir)
    const { client, session } = await setupClient(dir)
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      parseTextContent(await client.callTool({ name, arguments: args }))
    const manage = (args: Record<string, unknown>) => client.callTool({ name: 'manage_submaps', arguments: args })
    const crop = { minX: 100, minY: 100, maxX: 500, maxY: 350 }

    await call('generate_world', { seed: 'sub-tools', size: 'small', kingdoms: 1 })
    const parentFile = path.join(dir, 'parent.json')
    await call('save_world', { filePath: 'parent.json' })
    const rootId = session.mapId!
    const created = await call('create_submap', { crop, size: 'small', detail: 0 })
    expect(created).toMatchObject({ mapId: session.mapId, parentId: rootId })
    expect((await client.callTool({ name: 'save_world', arguments: {} })).isError).toBe(true)

    const list = await call('manage_submaps', { action: 'list' })
    expect(list).toMatchObject({ currentMapId: created.mapId, limit: 50 })
    expect(list.maps).toMatchObject([
      { id: rootId, parentId: null, crop: null, current: false, viewedByTabs: 0 },
      { id: created.mapId, parentId: rootId, crop, current: true, edited: false },
    ])

    await call('manage_markers', { operations: [{ action: 'add', kind: 'city', x: 300, y: 200 }] })
    expect(await call('manage_submaps', { action: 'open', mapId: 'parent' })).toMatchObject({ mapId: rootId, parentId: null })
    const saved = await call('save_world')
    expect(saved.filePath).toBe(parentFile)
    expect(parseWorld(await readFile(parentFile, 'utf8')).params.region).toBeUndefined()

    // Edições feitas no editor exigem `force` para excluir.
    session.applyExternal(session.worldOf(created.mapId)!, { mapId: created.mapId })
    expect((await manage({ action: 'delete', mapId: created.mapId })).isError).toBe(true)
    expect((await manage({ action: 'delete', mapId: rootId })).isError).toBe(true)
    expect((await manage({ action: 'open', mapId: 'map-nope' })).isError).toBe(true)
    expect(await call('manage_submaps', { action: 'delete', mapId: created.mapId, force: true })).toEqual({
      ok: true,
      removed: [created.mapId],
      currentMapId: rootId,
    })
  }, 20_000)

  it('creates shaped submaps from polygon and followBorder, keeps queries inside and round-trips save/load', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-shape-'))
    tempDirs.push(dir)
    const { client, session } = await setupClient(dir)
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      parseTextContent(await client.callTool({ name, arguments: args }))

    await call('generate_world', { seed: 'shape-tools', size: 'small', kingdoms: 3, waterPct: 40 })
    const rootId = session.mapId!
    const kingdomId = session.world!.states[0].id
    const polygon = [
      { x: 200, y: 100 },
      { x: 800, y: 150 },
      { x: 450, y: 550 },
    ]
    const crop = { minX: 100, minY: 100, maxX: 500, maxY: 350 }

    for (const [args, message] of [
      [{ polygon, crop }, 'exclusivo'],
      [{ polygon, kingdomId }, 'exclusivo'],
      [{ polygon, followBorder: true }, 'followBorder só vale junto de kingdomId'],
      [{ polygon: polygon.slice(0, 2) }, 'polygon'],
      [{ polygon: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 200 }] }, 'não cobre nenhuma área'],
    ] as const) {
      const res = await client.callTool({ name: 'create_submap', arguments: args })
      expect(res.isError).toBe(true)
      expect((res.content as { text: string }[])[0].text).toContain(message)
      expect(session.mapId).toBe(rootId)
    }

    for (const args of [{ polygon }, { kingdomId, followBorder: true }]) {
      const created = await call('create_submap', { ...args, size: 'small', detail: 0, generateLocalPlaces: true })
      expect(created).toMatchObject({ ok: true, outlined: true, summary: { meta: { outlined: true } } })
      expect((await call('inspect_world')).summary.meta.outlined).toBe(true)

      const { locations } = await call('find_locations', { terrain: 'any', limit: 20, avoidOverlays: false })
      expect(locations.length).toBeGreaterThan(0)
      for (const p of locations) expect((await call('sample_point', { x: p.x, y: p.y })).outsideOutline).toBeUndefined()
      // Um canto da folha fica sempre fora (a margem separa a forma da borda).
      expect((await call('sample_point', { x: 1, y: session.world!.height - 1 })).outsideOutline).toBe(true)

      const outline = session.world!.params.region!.outline
      await call('save_world', { filePath: 'shaped.json' })
      await call('load_world', { filePath: 'shaped.json' })
      expect(session.world!.params.region!.outline).toEqual(outline)
      expect((await call('inspect_world')).summary.meta.outlined).toBe(true)
      // load_world descarta a árvore; recria a raiz para o próximo caso.
      await call('generate_world', { seed: 'shape-tools', size: 'small', kingdoms: 3, waterPct: 40 })
    }

    expect((await call('create_submap', { crop, size: 'small', detail: 0 })).outlined).toBe(false)
  }, 30_000)
})
