import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseTextContent, setupClient } from '../testHarness'

describe('MCP tools de mapas de cidades', () => {
  const cleanups: (() => Promise<void>)[] = []
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!()
  })

  it('generate_city, get_city_info, edit_city, render_city_preview e undo_redo funcionam ponta a ponta', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-city-mcp-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))

    const { client, server, session } = await setupClient(dir)
    cleanups.push(async () => {
      await client.close()
      await server.close()
    })

    await client.callTool({
      name: 'generate_world',
      arguments: { seed: 'mcp-city', size: 'small', kingdoms: 2 },
    })
    const world = session.requireWorld()
    const marker = world.markers.find((m) => m.kind === 'capital') ?? world.markers[0]
    expect(marker).toBeDefined()

    // 1. Gerar cidade com prédios icônicos explícitos
    const genRes = await client.callTool({
      name: 'generate_city',
      arguments: {
        markerId: marker.id,
        name: 'Arcádia',
        size: 'capital',
        hasWall: true,
        hasCoast: true,
        hasRiver: true,
        iconics: [
          { kind: 'academy', name: 'Academia das Estrelas', notes: 'Torre dos Arquimagos' },
          'cathedral',
          'lighthouse',
        ],
      },
    })
    const genData = parseTextContent(genRes) as {
      ok: boolean
      city: { name: string; iconics: { id: number; name: string }[]; districts: { id: string }[] }
    }
    expect(genData.ok).toBe(true)
    expect(genData.city.name).toBe('Arcádia')
    expect(genData.city.iconics).toHaveLength(3)
    expect(genData.city.iconics[0].name).toBe('Academia das Estrelas')

    // 2. Consultar lista e detalhes
    const listData = parseTextContent(await client.callTool({ name: 'get_city_info', arguments: {} })) as {
      ok: boolean
      cities: { markerId: number; name: string }[]
    }
    expect(listData.cities).toHaveLength(1)
    expect(listData.cities[0].markerId).toBe(marker.id)

    // 3. Editar: adicionar prédio icônico, adicionar POI, renomear bairro
    const addIc = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: {
          markerId: marker.id,
          action: 'add_iconic',
          iconicKind: 'arena',
          name: 'Arena de Bronze',
          notes: 'Torneios mensais',
        },
      }),
    ) as { ok: boolean; city: { iconics: { id: number; name: string }[] } }
    expect(addIc.city.iconics.some((i) => i.name === 'Arena de Bronze')).toBe(true)

    const addPoi = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: {
          markerId: marker.id,
          action: 'add_poi',
          poiKind: 'tavern',
          x: 510,
          y: 495,
          name: 'O Grifo Dourado',
        },
      }),
    ) as { ok: boolean; city: { pois: { id: number; name: string }[] } }
    expect(addPoi.city.pois.some((p) => p.name === 'O Grifo Dourado')).toBe(true)

    const firstWardId = genData.city.districts[0].id
    const renamed = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: {
          markerId: marker.id,
          action: 'rename_district',
          wardId: firstWardId,
          name: 'Bairro dos Sábios',
        },
      }),
    ) as { ok: boolean; city: { districts: { id: string; name: string }[] } }
    expect(renamed.city.districts.find((d) => d.id === firstWardId)?.name).toBe('Bairro dos Sábios')

    // 4. Renderizar preview PNG + salvar SVG em disco
    const svgOut = path.join(dir, 'arcadia.svg')
    const preview = await client.callTool({
      name: 'render_city_preview',
      arguments: {
        markerId: marker.id,
        maxWidth: 640,
        showDistrictTints: true,
        outputPath: svgOut,
      },
    })
    const blocks = preview.content as Array<{ type: string; data?: string; mimeType?: string; text?: string }>
    const img = blocks.find((b) => b.type === 'image')
    expect(img).toBeDefined()
    expect(img!.mimeType).toBe('image/png')
    const pngBytes = Buffer.from(img!.data!, 'base64')
    expect(pngBytes.subarray(0, 4).toString('hex')).toBe('89504e47') // PNG magic header

    const svgText = await readFile(svgOut, 'utf8')
    expect(svgText).toContain('<svg')
    expect(svgText).toContain('Arcádia')
    expect(svgText).toContain('Academia das Estrelas')

    // 5. Undo desfaz o rename do bairro
    await client.callTool({ name: 'undo_redo', arguments: { action: 'undo' } })
    const afterUndo = parseTextContent(await client.callTool({ name: 'get_city_info', arguments: { markerId: marker.id } })) as {
      ok: boolean
      city: { districts: { id: string; name: string }[] }
    }
    expect(afterUndo.city.districts.find((d) => d.id === firstWardId)?.name).not.toBe('Bairro dos Sábios')
  })
})
