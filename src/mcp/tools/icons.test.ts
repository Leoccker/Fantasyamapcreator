import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { afterEach, describe, expect, it } from 'vitest'
import { ICON_LIMITS, isIconSrc } from '../../core/icons'
import { parseTextContent, setupClient } from '../testHarness'

const ISLAND_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120">
  <ellipse cx="100" cy="60" rx="65" ry="38" fill="#1a1a1a"/>
</svg>`

function makePngBuffer(color = '#8e44ad'): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><circle cx="60" cy="40" r="30" fill="${color}"/></svg>`
  return Buffer.from(new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng())
}

describe('S4 MCP tools: import_svg_outline, manage_icons, manage_markers(icon)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('executa fluxo completo: import_svg_outline (inline e filePath), manage_icons e manage_markers com icon', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-s4-'))
    tempDirs.push(dir)
    const { client, session } = await setupClient(dir)

    // 1. import_svg_outline inline
    const impInline = parseTextContent(
      await client.callTool({
        name: 'import_svg_outline',
        arguments: {
          svg: ISLAND_SVG,
          seed: 'ilha-inline',
          size: 'small',
          kingdoms: 2,
          title: 'Ilha de Valoria',
        },
      }),
    )
    expect(impInline.ok).toBe(true)
    expect(impInline.summary.meta.width).toBe(1000)
    expect(impInline.summary.settings.title).toBe('Ilha de Valoria')
    expect(impInline.summary.kingdoms.length).toBe(2)

    // 2. manage_icons add via src (data URL) and via filePath
    const pngBuf = makePngBuffer('#2980b9')
    const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`
    const addIcon1 = parseTextContent(
      await client.callTool({
        name: 'manage_icons',
        arguments: { action: 'add', name: 'Farol', src: dataUrl },
      }),
    )
    expect(addIcon1.ok).toBe(true)
    expect(addIcon1.icon.name).toBe('Farol')
    expect(addIcon1.count).toBe(1)
    expect(addIcon1.limit).toBe(ICON_LIMITS.count)
    const iconId1: number = addIcon1.icon.id

    const iconFile = path.join(dir, 'guilda.png')
    await writeFile(iconFile, makePngBuffer('#27ae60'))
    const addIcon2 = parseTextContent(
      await client.callTool({
        name: 'manage_icons',
        arguments: { action: 'add', filePath: 'guilda.png' },
      }),
    )
    expect(addIcon2.ok).toBe(true)
    expect(addIcon2.icon.name).toBe('guilda')
    expect(addIcon2.count).toBe(2)
    const iconId2: number = addIcon2.icon.id
    expect(session.world!.icons.every((ic) => isIconSrc(ic.src))).toBe(true)

    // 3. import_svg_outline via filePath preserves settings & icons from active world
    const svgFile = path.join(dir, 'contorno.svg')
    await writeFile(svgFile, ISLAND_SVG, 'utf8')
    const impFile = parseTextContent(
      await client.callTool({
        name: 'import_svg_outline',
        arguments: { filePath: 'contorno.svg', seed: 'ilha-arquivo', size: 'small', kingdoms: 1 },
      }),
    )
    expect(impFile.ok).toBe(true)
    expect(impFile.summary.settings.title).toBe('Ilha de Valoria')
    expect(session.world!.icons.length).toBe(2)

    // 4. manage_markers: add with valid icon + add with invalid icon in one batch
    const batchAdd = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            { action: 'add', kind: 'tower', x: 500, y: 300, name: 'Farol Sul', icon: iconId1 },
            { action: 'add', kind: 'poi', x: 520, y: 310, name: 'Invalido', icon: 999 },
          ],
        },
      }),
    )
    expect(batchAdd.ok).toBe(true)
    expect(batchAdd.results[0].ok).toBe(true)
    expect(batchAdd.results[1].ok).toBe(false)
    expect(batchAdd.results[1].error).toMatch(/999/)
    const markerId: number = batchAdd.results[0].id
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBe(iconId1)

    // 5. manage_icons list omits src and reports usedBy
    const listed = parseTextContent(
      await client.callTool({
        name: 'manage_icons',
        arguments: { action: 'list' },
      }),
    )
    expect(listed.ok).toBe(true)
    expect(listed.count).toBe(2)
    expect(listed.limit).toBe(ICON_LIMITS.count)
    const listed1 = listed.icons.find((ic: { id: number }) => ic.id === iconId1)
    expect(listed1).toMatchObject({ id: iconId1, name: 'Farol', usedBy: [markerId] })
    expect(listed1.src).toBeUndefined()
    expect(listed1.bytes).toBeGreaterThan(0)

    // 6. manage_markers update: invalid icon fails per-item, valid icon updates, 0 and null clear icon
    const batchUpdate = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: {
          operations: [
            { action: 'update', id: markerId, icon: 777 },
            { action: 'update', id: markerId, icon: iconId2 },
          ],
        },
      }),
    )
    expect(batchUpdate.results[0].ok).toBe(false)
    expect(batchUpdate.results[0].error).toMatch(/777/)
    expect(batchUpdate.results[1].ok).toBe(true)
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBe(iconId2)

    const clearWithZero = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: { operations: [{ action: 'update', id: markerId, icon: 0 }] },
      }),
    )
    expect(clearWithZero.results[0].ok).toBe(true)
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBeUndefined()

    // Re-assign iconId1, then clear with null
    await client.callTool({
      name: 'manage_markers',
      arguments: { operations: [{ action: 'update', id: markerId, icon: iconId1 }] },
    })
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBe(iconId1)

    const clearWithNull = parseTextContent(
      await client.callTool({
        name: 'manage_markers',
        arguments: { operations: [{ action: 'update', id: markerId, icon: null }] },
      }),
    )
    expect(clearWithNull.results[0].ok).toBe(true)
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBeUndefined()

    // 7. Assign iconId2, then remove it via manage_icons -> marker falls back to kind icon
    await client.callTool({
      name: 'manage_markers',
      arguments: { operations: [{ action: 'update', id: markerId, icon: iconId2 }] },
    })
    const removed = parseTextContent(
      await client.callTool({
        name: 'manage_icons',
        arguments: { action: 'remove', id: iconId2 },
      }),
    )
    expect(removed.ok).toBe(true)
    expect(removed.affectedMarkers).toBe(1)
    expect(removed.count).toBe(1)
    expect(session.world!.markers.find((m) => m.id === markerId)?.icon).toBeUndefined()
  })

  it('valida erros de XOR, segurança de caminho e SVG perigoso', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fmc-s4-err-'))
    tempDirs.push(dir)
    const { client } = await setupClient(dir)

    // Both svg and filePath -> error
    const xorErr = await client.callTool({
      name: 'import_svg_outline',
      arguments: { svg: ISLAND_SVG, filePath: 'a.svg' },
    })
    expect(xorErr.isError).toBe(true)

    // Unsafe SVG -> error
    const unsafeErr = await client.callTool({
      name: 'import_svg_outline',
      arguments: { svg: '<svg viewBox="0 0 100 100"><image href="/etc/passwd" width="50" height="50"/></svg>' },
    })
    expect(unsafeErr.isError).toBe(true)

    // Path traversal outside workdir -> error
    const escapeErr = await client.callTool({
      name: 'import_svg_outline',
      arguments: { filePath: '../outside.svg' },
    })
    expect(escapeErr.isError).toBe(true)

    // Generate a world, add icon via raw base64 (no data URL prefix), reject nonexistent remove & XOR errors
    await client.callTool({ name: 'generate_world', arguments: { seed: 'icon-edge', size: 'small', kingdoms: 0 } })
    const rawB64 = makePngBuffer('#e67e22').toString('base64')
    const addedRaw = parseTextContent(
      await client.callTool({
        name: 'manage_icons',
        arguments: { action: 'add', name: 'Puro', src: rawB64 },
      }),
    )
    expect(addedRaw.ok).toBe(true)
    expect(addedRaw.icon.name).toBe('Puro')

    const missingRemove = await client.callTool({
      name: 'manage_icons',
      arguments: { action: 'remove', id: 999 },
    })
    expect(missingRemove.isError).toBe(true)

    const missingBoth = await client.callTool({
      name: 'manage_icons',
      arguments: { action: 'add', name: 'Nada' },
    })
    expect(missingBoth.isError).toBe(true)
  })
})
