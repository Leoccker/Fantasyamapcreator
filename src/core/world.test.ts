import { describe, expect, it } from 'vitest'
import { Biome, CLASSIC_BIOMES, NO_BIOME } from './biomes'
import { DEFAULT_SETTINGS, patchSettings } from './settings'
import { generate } from './generate'
import { addIcon, addLabel, addMarker, addRiver, addRoute, patchItem } from './items'
import { generateRoads } from './routes'
import { parseWorld, parseWorldObject, serializeWorld, serializeWorldKeys, TEXT_LIMITS, toSerializable, WORLD_VERSION, WorldParseError } from './world'

const small = { seed: 'teste', width: 400, height: 300, continents: 2, waterPct: 60, cellCount: 1500 }

describe('serialização', () => {
  it('save -> load devolve o mesmo mundo', () => {
    const w = generate(small)
    expect(parseWorld(serializeWorld(w))).toEqual(w)
  })

  it('toSerializable, parseWorldObject e serializeWorldKeys são equivalentes a serializeWorld/parseWorld', () => {
    const baseWorld = generate({ ...small, kingdoms: 2 })
    const [withMarker] = addMarker(baseWorld, 'city', 120, 90)
    const obj = toSerializable(withMarker)
    expect(JSON.stringify(obj)).toBe(serializeWorld(withMarker))
    expect(parseWorldObject(obj)).toEqual(withMarker)

    const partial = serializeWorldKeys(withMarker, ['elevation', 'biome', 'biomeOverride', 'stateId', 'markers', 'nextId', 'settings'])
    expect(Object.keys(partial)).toEqual(['elevation', 'biome', 'biomeOverride', 'stateId', 'markers', 'nextId', 'settings'])
    expect(partial.elevation).toEqual(obj.elevation)
    expect(partial.biome).toEqual(obj.biome)
    expect(partial.biomeOverride).toEqual(obj.biomeOverride)
    expect(partial.stateId).toEqual(obj.stateId)
    expect(partial.markers).toEqual(obj.markers)
    expect(partial.nextId).toBe(withMarker.nextId)
    expect(partial.settings).toEqual(obj.settings)

    const merged = { ...toSerializable(baseWorld), ...serializeWorldKeys(withMarker, ['markers', 'nextId']) }
    expect(parseWorldObject(merged)).toEqual(withMarker)
  })

  it('biomas escolhidos para a geração sobrevivem a save -> load e regeram o mesmo mapa', () => {
    const w = parseWorld(serializeWorld(generate({ ...small, biomes: [Biome.Desert, Biome.Forest, Biome.MagicForest] })))
    expect(w.params.biomes).toEqual([Biome.Forest, Biome.Desert, Biome.MagicForest])
    expect(generate({ seed: w.seed, width: w.width, height: w.height, ...w.params })).toEqual(w)
  })

  it('params importados regeram exatamente o mesmo mapa', () => {
    const w = parseWorld(serializeWorld(generate(small)))
    expect(generate({ seed: w.seed, width: w.width, height: w.height, ...w.params })).toEqual(w)
  })

  it('aceita arquivo sem as listas reservadas', () => {
    const o = JSON.parse(serializeWorld(generate(small)))
    delete o.markers
    expect(parseWorld(JSON.stringify(o)).markers).toEqual([])
  })

  it('mapa sem pintura salva biomeOverride vazio, e arquivo v2 abre sem pintura', () => {
    const o = JSON.parse(serializeWorld(generate(small)))
    expect(o.biomeOverride).toEqual([])
    delete o.biomeOverride
    o.version = 2
    const w = parseWorld(JSON.stringify(o))
    expect(w.version).toBe(WORLD_VERSION)
    expect(w.biomeOverride.every((b) => b === NO_BIOME)).toBe(true)
  })

  const base = () => JSON.parse(serializeWorld(generate(small)))
  const bad: [string, () => string][] = [
    ['texto que não é JSON', () => 'not json'],
    ['objeto vazio', () => '{}'],
    ['lista em vez de objeto', () => '[]'],
    ['versão do futuro', () => JSON.stringify({ ...base(), version: 99 })],
    ['versão zero', () => JSON.stringify({ ...base(), version: 0 })],
    ['points com tamanho errado', () => {
      const o = base()
      o.points.pop()
      return JSON.stringify(o)
    }],
    ['null em elevation', () => {
      const o = base()
      o.elevation[3] = null
      return JSON.stringify(o)
    }],
    ['ponto fora do mapa', () => {
      const o = base()
      o.points[0] = 99999
      return JSON.stringify(o)
    }],
    ['waterPct absurdo', () => {
      const o = base()
      o.params.waterPct = 500
      return JSON.stringify(o)
    }],
    ['continentes acima do limite da UI', () => {
      const o = base()
      o.params.continents = 10
      return JSON.stringify(o)
    }],
    ['seaLevel fora de 0..1', () => JSON.stringify({ ...base(), seaLevel: 7 })],
    ['biomeOverride com número ímpar de valores', () => JSON.stringify({ ...base(), biomeOverride: [1, 2, 3] })],
    ['biomeOverride em célula inexistente', () => JSON.stringify({ ...base(), biomeOverride: [1e9, Biome.Forest] })],
    ['biomeOverride pintando água', () => JSON.stringify({ ...base(), biomeOverride: [0, Biome.Ocean] })],
    ['biomeOverride com célula repetida', () => JSON.stringify({ ...base(), biomeOverride: [0, Biome.Forest, 0, Biome.Desert] })],
    ['markers não é lista', () => JSON.stringify({ ...base(), markers: 'x' })],
    ...([
      ['biomas da geração vazios', []],
      ['água nos biomas da geração', [Biome.Ocean]],
      ['bioma da geração repetido', [Biome.Forest, Biome.Forest]],
      ['bioma da geração desconhecido', [99]],
    ] as const).map(([name, biomes]): [string, () => string] => [name, () => {
      const o = base()
      o.params.biomes = biomes
      return JSON.stringify(o)
    }]),
  ]
  it.each(bad)('rejeita %s', (_, make) => {
    expect(() => parseWorld(make())).toThrow(WorldParseError)
  })
})

describe('formato v4 (reinos, marcadores, rótulos)', () => {
  const k = generate({ ...small, kingdoms: 3 })

  it('salvar e abrir mantém reinos, marcadores e rótulos', () => {
    expect(k.states.length).toBe(3)
    expect(parseWorld(serializeWorld(k))).toEqual(k)
  })

  it('arquivo v3 abre sem reinos, e os parâmetros ainda regeram o mesmo mapa', () => {
    // A v3 file predates fantasy biomes: it was generated with the classic ones only.
    const o = JSON.parse(serializeWorld(generate({ ...small, biomes: CLASSIC_BIOMES })))
    for (const key of ['stateId', 'nextId']) delete o[key]
    delete o.params.biomes
    delete o.params.kingdoms
    o.version = 3
    const w = parseWorld(JSON.stringify(o))
    expect(w.states).toEqual([])
    expect(w.stateId.every((s) => s === 0)).toBe(true)
    expect(w.params.kingdoms).toBe(0)
    expect(generate({ seed: w.seed, width: w.width, height: w.height, ...w.params })).toEqual(w)
  })

  const bad: [string, (o: any) => void][] = [
    ['reino inexistente em stateId', (o) => (o.stateId[o.stateId.findIndex((s: number) => s > 0)] = 99)],
    ['stateId com tamanho errado', (o) => o.stateId.pop()],
    ['marcador fora do mapa', (o) => (o.markers[0].x = 99999)],
    ['tipo de marcador desconhecido', (o) => (o.markers[0].kind = 'castelo')],
    ['id de marcador repetido', (o) => (o.markers[1].id = o.markers[0].id)],
    ['id acima de nextId', (o) => (o.nextId = 1)],
    ['cor inválida', (o) => (o.states[0].color = 'red')],
    ['capital que não existe', (o) => (o.states[0].capital = 99999)],
    ['nome longo demais', (o) => (o.markers[0].name = 'x'.repeat(500))],
    ['auto: false', (o) => (o.labels[0].auto = false)],
    ['tamanho de rótulo absurdo', (o) => (o.labels[0].size = 5000)],
    ['reinos acima do limite', (o) => (o.params.kingdoms = 50)],
  ]
  it.each(bad)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(k))
    spoil(o)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })

  it('cor de reino em maiúsculas (arquivos de versões antigas do MCP) abre em minúsculas', () => {
    const o = JSON.parse(serializeWorld(k))
    o.states[0].color = '#B5523B'
    expect(parseWorld(JSON.stringify(o)).states[0].color).toBe('#b5523b')
  })

  it('célula de água com reino no arquivo é limpa ao abrir', () => {
    const o = JSON.parse(serializeWorld(k))
    const water = o.biome.findIndex((b: number) => b === 0)
    o.stateId[water] = k.states[0].id
    expect(parseWorld(JSON.stringify(o)).stateId[water]).toBe(0)
  })
})

describe('formato v5 (configurações do mapa)', () => {
  const custom = patchSettings(generate(small), { gridType: 'square', gridKm: 12.5, kmPerUnit: 3, scaleCorner: 'tr', compassCorner: 'bl', title: 'Ilhas' })

  it('salvar e abrir mantém as configurações', () => {
    expect(parseWorld(serializeWorld(custom))).toEqual(custom)
  })

  it('arquivo v4 abre com as configurações padrão', () => {
    const o = JSON.parse(serializeWorld(custom))
    delete o.settings
    o.version = 4
    expect(parseWorld(JSON.stringify(o)).settings).toEqual(DEFAULT_SETTINGS)
  })

  it('editar sem mudar nada devolve o mesmo mundo; valores fora do limite são ajustados', () => {
    expect(patchSettings(custom, { gridKm: 12.5 })).toBe(custom)
    expect(patchSettings(custom, { kmPerUnit: 0 }).settings.kmPerUnit).toBe(0.001)
    expect(patchSettings(custom, { kmPerUnit: 0.001 }).settings.kmPerUnit).toBe(0.001)
  })

  const badSettings: [string, (s: any) => void][] = [
    ['tipo de grade desconhecido', (s) => (s.gridType = 'triangular')],
    ['canto inválido', (s) => (s.compassCorner = 'meio')],
    ['escala zero', (s) => (s.kmPerUnit = 0)],
    ['grade absurda', (s) => (s.gridKm = 1e9)],
    ['título longo demais', (s) => (s.title = 'x'.repeat(500))],
  ]
  it.each(badSettings)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(custom))
    spoil(o.settings)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })

  it('rejeita v5 sem settings', () => {
    const o = JSON.parse(serializeWorld(custom))
    delete o.settings
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})

describe('formato v6 (ícones enviados)', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
  const [withIcon, id] = addIcon(generate({ ...small, kingdoms: 2 }), 'Brasão', PNG)!
  const [w] = addMarker(withIcon, 'castle', 50, 50, id)

  it('salvar e abrir mantém os ícones e os marcadores que os usam', () => {
    expect(w.markers.at(-1)).toMatchObject({ kind: 'castle', icon: id, name: 'Brasão' })
    expect(parseWorld(serializeWorld(w))).toEqual(w)
  })

  it('arquivo v5 abre sem ícones', () => {
    const o = JSON.parse(serializeWorld(generate(small)))
    delete o.icons
    o.version = 5
    expect(parseWorld(JSON.stringify(o)).icons).toEqual([])
  })

  const bad: [string, (o: any) => void][] = [
    ['imagem SVG', (o) => (o.icons[0].src = 'data:image/svg+xml;base64,PHN2Zz4=')],
    ['link externo', (o) => (o.icons[0].src = 'https://exemplo.com/a.png')],
    ['script', (o) => (o.icons[0].src = 'javascript:alert(1)')],
    ['aspas no meio do dado', (o) => (o.icons[0].src = PNG + '"/><script>')],
    ['PNG sem a assinatura', (o) => (o.icons[0].src = 'data:image/png;base64,AAAA')],
    ['imagem grande demais', (o) => (o.icons[0].src = PNG + 'A'.repeat(50_000))],
    ['ícones demais', (o) => (o.icons = Array.from({ length: 33 }, (_, k) => ({ id: k + 1, name: 'x', src: PNG })))],
    ['id de ícone repetido', (o) => o.icons.push({ ...o.icons[0] })],
    ['marcador com ícone que não existe', (o) => (o.markers.at(-1).icon = 99)],
    ['tipo de marcador desconhecido', (o) => (o.markers[0].kind = 'disco voador')],
  ]
  it.each(bad)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(w))
    spoil(o)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})

describe('formato v8 (culturas de reino e rótulos curvos/estilizados)', () => {
  let w = generate({ ...small, kingdoms: 2 })
  w = patchItem(w, { type: 'state', id: w.states[0].id }, { culture: 'elven' })
  const [withLabel, sel] = addLabel(w, 200, 150)
  w = patchItem(withLabel, sel, { text: 'Mar do Norte', style: 'sea', curve: -45 })

  it('salvar e abrir mantém cultura do reino, estilo e curvatura do rótulo', () => {
    expect(parseWorld(serializeWorld(w))).toEqual(w)
  })

  it('arquivo v7 sem cultura/estilo/curvatura abre normalmente', () => {
    const o = JSON.parse(serializeWorld(w))
    o.version = 7
    for (const s of o.states) delete s.culture
    for (const l of o.labels) {
      delete l.style
      delete l.curve
    }
    const loaded = parseWorld(JSON.stringify(o))
    expect(loaded.version).toBe(WORLD_VERSION)
    expect(loaded.states[0].culture).toBeUndefined()
    expect(loaded.labels.at(-1)!.style).toBeUndefined()
    expect(loaded.labels.at(-1)!.curve).toBeUndefined()
  })

  const badV8: [string, (o: any) => void][] = [
    ['cultura desconhecida', (o) => (o.states[0].culture = 'alien')],
    ['estilo de rótulo desconhecido', (o) => (o.labels[0].style = 'neon')],
    ['curvatura fora do limite', (o) => (o.labels[0].curve = 500)],
  ]
  it.each(badV8)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(w))
    spoil(o)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})

describe('formato v9 (estradas e rotas marítimas)', () => {
  let w = generateRoads(generate({ ...small, kingdoms: 3 }))
  w = addRoute(w, 'sea', [10, 10, 50, 50, 90, 60], 'Rota do Sul')![0]

  it('roundtrip serializeWorld/parseWorld preserva rotas auto e manuais', () => {
    expect(w.routes.length).toBeGreaterThan(1)
    expect(parseWorld(serializeWorld(w))).toEqual(w)
  })

  it('arquivo v8 sem routes abre com routes: [] e sobe para a versão atual', () => {
    const o = JSON.parse(serializeWorld(w))
    o.version = 8
    delete o.routes
    const loaded = parseWorld(JSON.stringify(o))
    expect(loaded.version).toBe(WORLD_VERSION)
    expect(loaded.routes).toEqual([])
  })

  const badV9: [string, (o: any) => void][] = [
    ['tipo de rota desconhecido', (o) => (o.routes[0].kind = 'aerea')],
    ['ponto de rota fora do mapa', (o) => (o.routes[0].points[0] = 99999)],
    ['rota com menos de 2 pontos', (o) => (o.routes[0].points = [10, 10])],
    ['rota com número ímpar de coordenadas', (o) => (o.routes[0].points = [10, 10, 20])],
    ['id de rota repetido com outra rota', (o) => o.routes.push({ ...o.routes[0] })],
    ['id de rota repetido com marcador', (o) => (o.routes[0].id = o.markers[0].id)],
    ['id de rota maior ou igual a nextId', (o) => (o.routes[0].id = o.nextId)],
    [
      'lista de rotas acima do limite',
      (o) => {
        o.nextId = TEXT_LIMITS.routes + 100
        o.routes = Array.from({ length: TEXT_LIMITS.routes + 1 }, (_, k) => ({ id: k + 1, kind: 'road', points: [0, 0, 10, 10] }))
      },
    ],
    [
      'rota com pontos acima do limite',
      (o) => (o.routes[0].points = Array.from({ length: (TEXT_LIMITS.routePoints + 1) * 2 }, () => 10)),
    ],
  ]
  it.each(badV9)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(w))
    spoil(o)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})

describe('formato v10 (tipos de mundo, climas e rios manuais)', () => {
  const baseWorld = generate({ ...small, template: 'inland', waterPct: 15, climate: 'equatorial', kingdoms: 2 })
  const [withRiver] = addRiver(baseWorld, [0, 1, 2], { name: 'Rio Dourado', waypoints: [10, 10, 80, 90] })!

  it('roundtrip preserva template, climate e rios manuais/automáticos', () => {
    expect(withRiver.params.template).toBe('inland')
    expect(withRiver.params.climate).toBe('equatorial')
    expect(parseWorld(serializeWorld(withRiver))).toEqual(withRiver)
    expect(generate({ seed: baseWorld.seed, width: baseWorld.width, height: baseWorld.height, ...baseWorld.params })).toEqual(baseWorld)
  })

  it('arquivo v9 sem template/climate e com rios antigos (sem id/auto) abre normalmente', () => {
    const v9base = generate({ ...small, kingdoms: 2 })
    const o = JSON.parse(serializeWorld(v9base))
    o.version = 9
    delete o.params.template
    delete o.params.climate
    o.rivers = o.rivers.map((r: { cells: number[]; flow: number[] }) => ({ cells: r.cells, flow: r.flow }))
    const loaded = parseWorld(JSON.stringify(o))
    expect(loaded.version).toBe(WORLD_VERSION)
    expect(loaded.params.template).toBeUndefined()
    expect(loaded.params.climate).toBeUndefined()
    expect(loaded.rivers.every((r) => r.auto === true && Number.isInteger(r.id) && r.id >= 1)).toBe(true)
    expect(loaded).toEqual(v9base)
  })

  it('roundtrip preserva params.placesDensity e omite normal', () => {
    const low = generate({ ...small, kingdoms: 2, placesDensity: 'low' })
    expect(low.params.placesDensity).toBe('low')
    expect(parseWorld(serializeWorld(low))).toEqual(low)

    const norm = generate({ ...small, kingdoms: 2, placesDensity: 'normal' })
    expect(norm.params.placesDensity).toBeUndefined()
    expect(parseWorld(serializeWorld(norm))).toEqual(norm)
  })

  const badV10: [string, (o: any) => void][] = [
    ['template desconhecido', (o) => (o.params.template = 'planeta')],
    ['climate desconhecido', (o) => (o.params.climate = 'vulcanico')],
    ['placesDensity desconhecido', (o) => (o.params.placesDensity = 'extremo')],
    ['id de rio repetido', (o) => o.rivers.push({ ...o.rivers[o.rivers.length - 1] })],
    ['rio v10 sem id', (o) => delete o.rivers[o.rivers.length - 1].id],
    ['rio com auto: false', (o) => (o.rivers[o.rivers.length - 1].auto = false)],
    ['waypoints fora do mapa', (o) => (o.rivers[o.rivers.length - 1].waypoints = [10, 10, 99999, 10])],
    ['waypoints com número ímpar de coordenadas', (o) => (o.rivers[o.rivers.length - 1].waypoints = [10, 10, 20])],
    ['waypoints com menos de 2 pontos', (o) => (o.rivers[o.rivers.length - 1].waypoints = [10, 10])],
    [
      'rios acima do limite',
      (o) => {
        o.rivers = Array.from({ length: TEXT_LIMITS.rivers + 1 }, (_, k) => ({ id: k + 1, cells: [0, 1], flow: [10, 20] }))
      },
    ],
  ]
  it.each(badV10)('rejeita %s', (_, spoil) => {
    const o = JSON.parse(serializeWorld(withRiver))
    spoil(o)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})

describe('formato v11 (temas visuais)', () => {
  const baseWorld = generate(small)

  it('arquivo v10 sem settings.theme abre como parchment', () => {
    const o = JSON.parse(serializeWorld(baseWorld))
    o.version = 10
    delete o.settings.theme
    const loaded = parseWorld(JSON.stringify(o))
    expect(loaded.version).toBe(WORLD_VERSION)
    expect(loaded.settings.theme).toBe('parchment')
    expect(loaded).toEqual(baseWorld)
  })

  it('v11 faz ida e volta com theme dark', () => {
    const dark = patchSettings(baseWorld, { theme: 'dark' })
    expect(dark.settings.theme).toBe('dark')
    expect(parseWorld(serializeWorld(dark))).toEqual(dark)
  })

  it('v11 rejeita theme desconhecido ou ausente', () => {
    const unknown = JSON.parse(serializeWorld(baseWorld))
    unknown.settings.theme = 'neon'
    expect(() => parseWorld(JSON.stringify(unknown))).toThrow(WorldParseError)

    const missing = JSON.parse(serializeWorld(baseWorld))
    delete missing.settings.theme
    expect(() => parseWorld(JSON.stringify(missing))).toThrow(WorldParseError)
  })

  it('v11 faz ida e volta com params.region e omite region quando ausente', () => {
    const plain = JSON.parse(serializeWorld(baseWorld))
    expect(plain.params.region).toBeUndefined()

    const withRegion = {
      ...baseWorld,
      params: {
        ...baseWorld.params,
        region: {
          u0: 0.2,
          v0: 0.1,
          u1: 0.6,
          v1: 0.7,
          rootSeed: 'mundo-pai',
          rootAspect: 1.6,
          borderDist: [0, 2.5, 4, 1.2] as [number, number, number, number],
          cellScale: 0.25,
          oceanEdges: [{ side: 'n' as const, from: 0, to: 0.5 }],
          lakeEdges: [{ side: 'e' as const, from: 0.2, to: 0.4, level: 0.62 }],
        },
      },
    }
    expect(parseWorld(serializeWorld(withRegion))).toEqual(withRegion)

    const shaped = {
      ...withRegion,
      params: {
        ...withRegion.params,
        region: { ...withRegion.params.region, outline: [[[-5, 0, 100.25, 0, 50, 90]], [[0, 0, 80, 0, 80, 80]]] },
      },
    }
    expect(parseWorld(serializeWorld(shaped))).toEqual(shaped)
  })

  const badRegion: [string, (r: any) => void][] = [
    ['u0 >= u1', (r) => (r.u0 = 0.8)],
    ['v0 < 0', (r) => (r.v0 = -0.1)],
    ['v1 > 1', (r) => (r.v1 = 1.2)],
    ['rootSeed vazio', (r) => (r.rootSeed = '')],
    ['rootSeed longo demais', (r) => (r.rootSeed = 'a'.repeat(201))],
    ['rootAspect <= 0', (r) => (r.rootAspect = 0)],
    ['borderDist com tamanho errado', (r) => (r.borderDist = [0, 1, 2])],
    ['borderDist negativo', (r) => (r.borderDist = [0, -1, 2, 3])],
    ['cellScale <= 0', (r) => (r.cellScale = 0)],
    ['oceanEdges side inválido', (r) => (r.oceanEdges = [{ side: 'x', from: 0, to: 1 }])],
    ['oceanEdges from >= to', (r) => (r.oceanEdges = [{ side: 'n', from: 0.7, to: 0.3 }])],
    ['lakeEdges level fora de 0..1', (r) => (r.lakeEdges = [{ side: 's', from: 0.1, to: 0.4, level: 1.5 }])],
    ['oceanEdges acima do limite', (r) => (r.oceanEdges = Array.from({ length: 513 }, () => ({ side: 'n', from: 0, to: 0.5 })))],
    ['oceanEdges ausente', (r) => delete r.oceanEdges],
    ['outline vazio', (r) => (r.outline = [])],
    ['outline com camadas demais', (r) => (r.outline = Array.from({ length: 9 }, () => [[0, 0, 1, 0, 0, 1]]))],
    ['outline com camada sem anel', (r) => (r.outline = [[]])],
    ['outline com anel ímpar', (r) => (r.outline = [[[0, 0, 1, 0, 0, 1, 2]]])],
    ['outline com menos de 3 pontos', (r) => (r.outline = [[[0, 0, 1, 0]]])],
    ['outline com valor inválido', (r) => (r.outline = [[[0, 0, 1, 0, 0, null]]])],
    ['outline acima do limite de pontos', (r) => (r.outline = [[Array(8002).fill(0)]])],
  ]
  it.each(badRegion)('v11 rejeita params.region inválido (%s)', (_, spoil) => {
    const o = JSON.parse(serializeWorld(baseWorld))
    o.params.region = {
      u0: 0.1,
      v0: 0.1,
      u1: 0.5,
      v1: 0.5,
      rootSeed: 'pai',
      rootAspect: 1.6,
      borderDist: [0, 1, 2, 3],
      cellScale: 0.5,
      oceanEdges: [],
      lakeEdges: [],
    }
    spoil(o.params.region)
    expect(() => parseWorld(JSON.stringify(o))).toThrow(WorldParseError)
  })
})
