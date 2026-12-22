import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { addMarker, addRoute } from './items'
import { changedWorldKeys, describeLiveReason, highlightCenter, reuseUnchangedWorldData, WORLD_KEYS } from './liveProtocol'
import { patchSettings } from './settings'
import { parseWorld, serializeWorld } from './world'

describe('liveProtocol', () => {
  it('reuses unchanged typed arrays, rivers, states, routes, markers, labels, icons, and settings after JSON round-trip', () => {
    const base = generate({ seed: 'proto-1', width: 1000, height: 625, cellCount: 1500, continents: 2, waterPct: 55, kingdoms: 3 })
    const [withMarker] = addMarker(base, 'city', 400, 300)
    const deserialized = parseWorld(serializeWorld(withMarker))

    // parseWorld normally allocates new typed arrays
    expect(deserialized.points).not.toBe(base.points)

    const merged = reuseUnchangedWorldData(base, deserialized)
    expect(merged.points).toBe(base.points)
    expect(merged.elevation).toBe(base.elevation)
    expect(merged.biome).toBe(base.biome)
    expect(merged.biomeOverride).toBe(base.biomeOverride)
    expect(merged.stateId).toBe(base.stateId)
    expect(merged.rivers).toBe(base.rivers)
    expect(merged.states).toBe(base.states)
    expect(merged.routes).toBe(base.routes)
    expect(merged.labels).toBe(base.labels)
    expect(merged.icons).toBe(base.icons)
    expect(merged.settings).toBe(base.settings)
    expect(merged.params).toBe(base.params)
    expect(merged.markers).not.toBe(base.markers)
    expect(merged.markers.length).toBe(base.markers.length + 1)

    const [withRoute] = addRoute(base, 'road', [50, 50, 150, 100])!
    const mergedRoute = reuseUnchangedWorldData(base, parseWorld(serializeWorld(withRoute)))
    expect(mergedRoute.routes).not.toBe(base.routes)
    expect(mergedRoute.markers).toBe(base.markers)
    expect(mergedRoute.routes.length).toBe(1)
  })

  it('replaces changed arrays while still keeping unchanged points when terrain changes', () => {
    const base = generate({ seed: 'proto-2', width: 1000, height: 625, cellCount: 1500, continents: 2, waterPct: 55, kingdoms: 2 })
    const deserialized = parseWorld(serializeWorld(base))
    deserialized.elevation[0] = deserialized.elevation[0] > 0.5 ? 0.1 : 0.9

    const merged = reuseUnchangedWorldData(base, deserialized)
    expect(merged.points).toBe(base.points)
    expect(merged.elevation).not.toBe(base.elevation)
    expect(merged.biome).toBe(base.biome)
  })

  it('detects changedWorldKeys by reference identity across WORLD_KEYS', () => {
    const base = generate({ seed: 'proto-3', width: 1000, height: 625, cellCount: 1500, continents: 2, waterPct: 55, kingdoms: 2 })
    expect(new Set(WORLD_KEYS)).toEqual(new Set([...Object.keys(base), 'cities']))
    expect(changedWorldKeys(base, base)).toEqual([])

    const [withMarker] = addMarker(base, 'port', 250, 200)
    expect(changedWorldKeys(base, withMarker)).toEqual(['markers', 'nextId'])

    const withTitle = patchSettings(base, { title: 'Terras Novas' })
    expect(changedWorldKeys(base, withTitle)).toEqual(['settings'])
  })

  it('computes highlightCenter and friendly descriptions including new reason labels', () => {
    expect(highlightCenter({ kind: 'point', x: 10, y: 20 })).toEqual({ x: 10, y: 20 })
    expect(highlightCenter({ kind: 'area', x: 50, y: 60, radius: 30 })).toEqual({ x: 50, y: 60 })
    expect(
      highlightCenter({
        kind: 'stroke',
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 40 },
        ],
        radius: 20,
      }),
    ).toEqual({ x: 50, y: 20 })

    expect(describeLiveReason('manage_markers', { kind: 'point', x: 0, y: 0, label: 'Porto Sul' })).toContain('Porto Sul')
    expect(describeLiveReason('manage_routes')).toContain('estradas e rotas')
    expect(describeLiveReason('generate_world')).toContain('novo mapa')
    expect(describeLiveReason('import_svg_outline')).toContain('SVG')
    expect(describeLiveReason('manage_icons')).toContain('ícones')
    expect(describeLiveReason('create_submap')).toContain('submapa')
    expect(describeLiveReason('browser_submap')).toContain('Submapa')
    expect(describeLiveReason('browser_undo')).toContain('desfeita')
    expect(describeLiveReason('browser_redo')).toContain('refeita')
    expect(describeLiveReason('browser_replace')).toContain('Novo mapa')
    expect(describeLiveReason('browser_sync')).toContain('navegador')
    expect(describeLiveReason('browser_keep')).toContain('mantidas')
    expect(describeLiveReason('resync')).toContain('ressincronizado')
  })

  it('reuses params reference when params.region is structurally identical after JSON round-trip', () => {
    const base = generate({ seed: 'proto-reg', width: 1000, height: 625, cellCount: 1500, continents: 2, waterPct: 55, kingdoms: 2 })
    const withRegion = {
      ...base,
      params: {
        ...base.params,
        region: {
          u0: 0.2,
          v0: 0.2,
          u1: 0.6,
          v1: 0.6,
          rootSeed: 'proto-reg',
          rootAspect: 1.6,
          borderDist: [0, 1.5, 2, 0.5] as [number, number, number, number],
          cellScale: 0.4,
          oceanEdges: [{ side: 'w' as const, from: 0.1, to: 0.9 }],
          lakeEdges: [{ side: 'e' as const, from: 0.3, to: 0.5, level: 0.55 }],
        },
      },
    }
    const deserialized = parseWorld(serializeWorld(withRegion))
    expect(deserialized.params).not.toBe(withRegion.params)
    const merged = reuseUnchangedWorldData(withRegion, deserialized)
    expect(merged.params).toBe(withRegion.params)

    // Changing a nested edge run replaces params reference
    deserialized.params.region!.oceanEdges[0].to = 0.8
    const changed = reuseUnchangedWorldData(withRegion, deserialized)
    expect(changed.params).not.toBe(withRegion.params)

    const shaped = (x: number) => ({
      ...withRegion,
      params: { ...withRegion.params, region: { ...withRegion.params.region, outline: [[[0, 0, x, 0, 0, 10]]] } },
    })
    const a = shaped(10)
    expect(reuseUnchangedWorldData(a, parseWorld(serializeWorld(a))).params).toBe(a.params)
    expect(reuseUnchangedWorldData(a, shaped(20)).params).not.toBe(a.params)
    expect(reuseUnchangedWorldData(withRegion, a).params).not.toBe(withRegion.params)
  })
})
