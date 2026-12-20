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

    // 6. Cobre patch_city, update_iconic, remove_iconic, update_poi, remove_poi, PNG/JSON outputPath e erros
    const patched = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: { markerId: marker.id, action: 'patch_city', name: 'Nova Arcádia', density: 1.2 },
      }),
    ) as { ok: boolean; city: { name: string; density: number } }
    expect(patched.city.name).toBe('Nova Arcádia')
    expect(patched.city.density).toBe(1.2)

    const arenaId = addIc.city.iconics.find((i) => i.name === 'Arena de Bronze')!.id
    const updIc = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: { markerId: marker.id, action: 'update_iconic', id: arenaId, iconicKind: 'citadel', rotation: 30, x: 460, y: 470 },
      }),
    ) as { ok: boolean; city: { iconics: { id: number; kind: string }[] } }
    expect(updIc.city.iconics.find((i) => i.id === arenaId)?.kind).toBe('citadel')

    const grifoId = addPoi.city.pois.find((p) => p.name === 'O Grifo Dourado')!.id
    const updPoi = parseTextContent(
      await client.callTool({
        name: 'edit_city',
        arguments: { markerId: marker.id, action: 'update_poi', id: grifoId, name: 'O Grifo Prateado', notes: 'Reformada' },
      }),
    ) as { ok: boolean; city: { pois: { id: number; name: string; notes: string }[] } }
    expect(updPoi.city.pois.find((p) => p.id === grifoId)?.name).toBe('O Grifo Prateado')

    // Erros: IDs inexistentes e coordenadas parciais devem retornar isError: true
    const badUpdateIc = await client.callTool({
      name: 'edit_city',
      arguments: { markerId: marker.id, action: 'update_iconic', id: 99999, name: 'Fantasma' },
    })
    expect(badUpdateIc.isError).toBe(true)

    const badRemovePoi = await client.callTool({
      name: 'edit_city',
      arguments: { markerId: marker.id, action: 'remove_poi', id: 99999 },
    })
    expect(badRemovePoi.isError).toBe(true)

    const badPartialAdd = await client.callTool({
      name: 'edit_city',
      arguments: { markerId: marker.id, action: 'add_iconic', iconicKind: 'monument', x: 500 },
    })
    expect(badPartialAdd.isError).toBe(true)

    const badPartialGen = await client.callTool({
      name: 'generate_city',
      arguments: { markerId: marker.id, iconics: [{ kind: 'monument', x: 500 }] },
    })
    expect(badPartialGen.isError).toBe(true)

    // Exportação .png e .json via outputPath
    const pngOut = path.join(dir, 'arcadia.png')
    const jsonOut = path.join(dir, 'arcadia.city.json')
    await client.callTool({ name: 'render_city_preview', arguments: { markerId: marker.id, maxWidth: 320, outputPath: pngOut } })
    await client.callTool({ name: 'render_city_preview', arguments: { markerId: marker.id, maxWidth: 320, outputPath: jsonOut } })
    expect((await readFile(pngOut)).subarray(0, 4).toString('hex')).toBe('89504e47')
    expect(JSON.parse(await readFile(jsonOut, 'utf8')).city.name).toBe('Nova Arcádia')

    // remove_iconic, remove_poi e delete_city
    const remIc = parseTextContent(
      await client.callTool({ name: 'edit_city', arguments: { markerId: marker.id, action: 'remove_iconic', id: arenaId } }),
    ) as { ok: boolean; city: { iconics: { id: number }[] } }
    expect(remIc.city.iconics.some((i) => i.id === arenaId)).toBe(false)

    const remPoi = parseTextContent(
      await client.callTool({ name: 'edit_city', arguments: { markerId: marker.id, action: 'remove_poi', id: grifoId } }),
    ) as { ok: boolean; city: { pois: { id: number }[] } }
    expect(remPoi.city.pois.some((p) => p.id === grifoId)).toBe(false)

    const delCity = parseTextContent(
      await client.callTool({ name: 'edit_city', arguments: { markerId: marker.id, action: 'delete_city' } }),
    ) as { ok: boolean; deleted: boolean }
    expect(delCity.deleted).toBe(true)
    expect(session.requireWorld().cities).toBeUndefined()
  }, 15_000)
})
