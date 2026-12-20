import { describe, expect, it } from 'vitest'
import {
  addCityIconic,
  addCityPoi,
  findCity,
  generateCityGazetteer,
  ICONIC_KINDS,
  parseStandaloneCity,
  patchCityIconic,
  patchCityPoi,
  patchCityRecord,
  removeCity,
  removeCityIconic,
  removeCityPoi,
  renameCityDistrict,
  serializeStandaloneCity,
  upsertCity,
} from './city'
import {
  buildIconicPrecinctPolygon,
  createCityForMarker,
  extractCityContext,
  generateCityLayout,
  getCityLayout,
  hitTestCity,
  pointInPolygon,
  relocateOverlappingAutoPois,
  WARD_KIND_NAMES,
} from './cityGen'
import { generate } from './generate'
import { addMarker, hasHandEdits, removeItem } from './items'
import { generateKingdoms } from './kingdoms'
import { generatePlaces } from './places'
import { createSubmap } from './submap'
import { parseWorld, serializeWorld, WorldParseError } from './world'

const smallWorld = () =>
  generate({ seed: 'cidade-teste', width: 600, height: 420, continents: 2, waterPct: 55, cellCount: 1800, kingdoms: 3 })

describe('motor de mapas de cidades e prédios icônicos', () => {
  it('extrai contexto geográfico e gera layout determinístico completo com prédios, ruas e muralha', () => {
    const w = smallWorld()
    const marker = w.markers.find((m) => m.kind === 'capital') ?? w.markers[0]
    expect(marker).toBeDefined()

    const ctx = extractCityContext(w, marker)
    expect(ctx.roadAngles.length).toBeGreaterThanOrEqual(2)

    const city = createCityForMarker(w, marker)
    expect(city.markerId).toBe(marker.id)
    expect(city.pois.length).toBeGreaterThanOrEqual(1)

    const layout1 = generateCityLayout(city)
    const layout2 = generateCityLayout(city)
    expect(layout1).toEqual(layout2)
    expect(getCityLayout(city)).toBe(getCityLayout(city)) // WeakMap cache
    expect(layout1.wards.length).toBeGreaterThanOrEqual(4)
    expect(layout1.streets.length).toBeGreaterThan(0)
    const totalBuildings = layout1.wards.reduce((acc, wd) => acc + wd.buildings.length, 0)
    expect(totalBuildings).toBeGreaterThan(25)
    if (city.hasWall) {
      expect(layout1.wall).toBeDefined()
      expect(layout1.wall!.segments.length).toBeGreaterThan(0)
      expect(layout1.wall!.towers.length).toBeGreaterThan(0)
    }
  })

  it('gera costa com píeres/navios e rio com pontes quando ativados', () => {
    const w = smallWorld()
    const [w2, sel] = addMarker(w, 'port', 300, 210)
    const marker = w2.markers.find((m) => m.id === sel.id)!
    const city = createCityForMarker(w2, marker, {
      size: 'city',
      hasWall: true,
      hasCoast: true,
      coastAngle: Math.PI / 2,
      hasRiver: true,
      riverAngle: Math.PI / 2,
      riverWidth: 'wide',
      iconics: ['lighthouse', 'academy', 'cathedral'],
    })

    const layout = generateCityLayout(city)
    expect(layout.coastPoly).toBeDefined()
    expect(layout.coastShoreline).toBeDefined()
    expect(layout.piers.length).toBeGreaterThan(0)
    expect(layout.riverPoly).toBeDefined()
    expect(layout.riverCenterline).toBeDefined()

    const lighthouse = layout.iconics.find((ic) => ic.iconic.kind === 'lighthouse')
    expect(lighthouse).toBeDefined()
    expect(lighthouse!.mole).toBeDefined() // farol costeiro nasce sobre molhe no porto!
  })

  it('suporta todos os 9 tipos de prédios icônicos, limpa casas no entorno e aceita reposicionamento manual', () => {
    const w = smallWorld()
    const [w2, sel] = addMarker(w, 'capital', 280, 200)
    const marker = w2.markers.find((m) => m.id === sel.id)!
    let city = createCityForMarker(w2, marker, {
      size: 'capital',
      hasCoast: true,
      hasRiver: false,
      iconics: [...ICONIC_KINDS],
    })

    const layout = generateCityLayout(city)
    expect(layout.iconics).toHaveLength(ICONIC_KINDS.length)

    // Cada arquitetura recebe seu próprio formato de praça (retângulo, hexágono, octógono, elipse, círculo)
    const byKind = new Map(layout.iconics.map((ic) => [ic.iconic.kind, ic]))
    expect(byKind.get('academy')!.precinctPoly.length / 2).toBe(4)
    expect(byKind.get('cathedral')!.precinctPoly.length / 2).toBe(4)
    expect(byKind.get('citadel')!.precinctPoly.length / 2).toBe(6)
    expect(byKind.get('monument')!.precinctPoly.length / 2).toBe(8)
    expect(byKind.get('library')!.precinctPoly.length / 2).toBe(8)

    // Nenhum prédio comum deve nascer dentro do polígono de praça de um prédio icônico.
    for (const wd of layout.wards) {
      for (const b of wd.buildings) {
        const n = b.polygon.length / 2
        let bx = 0
        let by = 0
        for (let i = 0; i < n; i++) {
          bx += b.polygon[2 * i]
          by += b.polygon[2 * i + 1]
        }
        bx /= n
        by /= n
        for (const ic of layout.iconics) {
          expect(pointInPolygon(bx, by, ic.precinctPoly)).toBe(false)
        }
      }
    }

    // Reposicionamento manual + retorno ao auto-posicionamento + remoção
    const first = city.iconics[0]
    city = patchCityIconic(city, first.id, { x: 420, y: 460, rotation: 35, notes: 'Sede da Ordem' })
    const movedLayout = generateCityLayout(city)
    const moved = movedLayout.iconics.find((ic) => ic.iconic.id === first.id)!
    expect(moved.x).toBe(420)
    expect(moved.y).toBe(460)
    expect(moved.iconic.notes).toBe('Sede da Ordem')

    // Hit-test encontra o prédio icônico na nova posição
    expect(hitTestCity(city, movedLayout, 420, 460)).toEqual({ type: 'iconic', id: first.id })

    // Nenhuma rua passa por dentro da praça poligonal de um prédio icônico terrestre
    for (const ic of movedLayout.iconics) {
      if (ic.mole) continue
      const innerPoly = buildIconicPrecinctPolygon(ic.iconic.kind, ic.x, ic.y, ic.angle, ic.radius, 0.92).poly
      for (const st of movedLayout.streets) {
        for (let i = 0; i + 3 < st.points.length; i += 2) {
          const mx = (st.points[i] + st.points[i + 2]) * 0.5
          const my = (st.points[i + 1] + st.points[i + 3]) * 0.5
          expect(pointInPolygon(mx, my, innerPoly)).toBe(false)
        }
      }
    }

    // Mover prédio icônico sobre um POI automático realoca o POI automático para fora do pátio (sem mexer nos manuais)
    const [withAutoPoi, autoPoi] = addCityPoi(city, 'noble', 420, 460, { name: 'Solar Auto', auto: true })!
    const [withManualPoi, manualPoi] = addCityPoi(withAutoPoi, 'tavern', 422, 462, { name: 'Taverna Manual' })!
    const relocated = relocateOverlappingAutoPois(withManualPoi)
    const afterAuto = relocated.pois.find((p) => p.id === autoPoi.id)!
    const afterManual = relocated.pois.find((p) => p.id === manualPoi.id)!
    expect(Math.hypot(afterAuto.x - 420, afterAuto.y - 460)).toBeGreaterThanOrEqual(moved.precinctR + 12)
    expect(afterManual.x).toBe(422)
    expect(afterManual.y).toBe(462)

    // Voltar para auto-posicionamento
    city = patchCityIconic(city, first.id, { x: null, y: null, rotation: null })
    expect(city.iconics.find((ic) => ic.id === first.id)!.x).toBeUndefined()

    // Remover prédio icônico e adicionar um novo
    city = removeCityIconic(city, first.id)
    expect(city.iconics.some((ic) => ic.id === first.id)).toBe(false)
    const added = addCityIconic(city, 'arena', { name: 'Coliseu Dourado' })
    expect(added).not.toBeNull()
    expect(added![1].name).toBe('Coliseu Dourado')
  })

  it('permite adicionar, editar, mover e remover POIs, renomear bairros e gerar gazetteer', () => {
    const w = smallWorld()
    const [w2, sel] = addMarker(w, 'city', 250, 200)
    const marker = w2.markers.find((m) => m.id === sel.id)!
    let city = createCityForMarker(w2, marker)
    const layout0 = generateCityLayout(city)

    const added = addCityPoi(city, 'tavern', 505, 505, { name: 'Estalagem da Lua', notes: 'Ponto de encontro' })
    expect(added).not.toBeNull()
    city = added![0]
    const poiId = added![1].id

    city = patchCityPoi(city, poiId, { x: 515, y: 520, notes: 'Taverneiro anão' })
    const layout1 = generateCityLayout(city)
    expect(hitTestCity(city, layout1, 515, 520)).toEqual({ type: 'poi', id: poiId })

    const wardId = layout0.wards[0].id
    city = renameCityDistrict(city, wardId, 'Bairro das Lanternas')
    const layout2 = generateCityLayout(city)
    expect(layout2.wards.find((wd) => wd.id === wardId)!.name).toBe('Bairro das Lanternas')

    const md = generateCityGazetteer({
      city,
      districts: layout2.wards.map((wd) => ({ id: wd.id, name: wd.name, kindLabel: WARD_KIND_NAMES[wd.kind] })),
      gates: layout2.wall?.gates ?? [],
    })
    expect(md).toContain(`# ${city.name}`)
    expect(md).toContain('Estalagem da Lua')
    expect(md).toContain('Bairro das Lanternas')

    city = removeCityPoi(city, poiId)
    expect(city.pois.some((p) => p.id === poiId)).toBe(false)
  })

  it('persiste World.cities[] no save/load, valida erros e mantém integridade ao remover marcador ou regenerar', () => {
    const w0 = smallWorld()
    const marker = w0.markers.find((m) => m.kind === 'capital') ?? w0.markers[0]
    const city = patchCityRecord(createCityForMarker(w0, marker), { density: 1.15 })
    const wWithCity = upsertCity(w0, city)

    expect(hasHandEdits(wWithCity)).toBe(true)
    expect(findCity(wWithCity, marker.id)).toEqual(city)

    // Round-trip do World completo
    const reloaded = parseWorld(serializeWorld(wWithCity))
    expect(reloaded).toEqual(wWithCity)

    // Round-trip do arquivo .city.json standalone
    const standalone = parseStandaloneCity(serializeStandaloneCity(city))
    expect(standalone).toEqual(city)

    // Validação rejeita markerId órfão e duplicado
    const raw = JSON.parse(serializeWorld(wWithCity))
    raw.cities[0].markerId = 999999
    expect(() => parseWorld(JSON.stringify(raw))).toThrow(WorldParseError)

    const rawDup = JSON.parse(serializeWorld(wWithCity))
    rawDup.cities.push({ ...rawDup.cities[0] })
    expect(() => parseWorld(JSON.stringify(rawDup))).toThrow(WorldParseError)

    // Regenerar lugares ou reinos preserva o marcador que possui cidade salva!
    const afterPlaces = generatePlaces(wWithCity, { density: 'low' })
    expect(afterPlaces.markers.some((m) => m.id === marker.id)).toBe(true)
    expect(parseWorld(serializeWorld(afterPlaces)).cities).toHaveLength(1)

    const afterKingdoms = generateKingdoms(wWithCity, 2, 1)
    expect(afterKingdoms.markers.some((m) => m.id === marker.id)).toBe(true)
    expect(parseWorld(serializeWorld(afterKingdoms)).cities).toHaveLength(1)

    // Submapa contendo o marcador preserva a cidade ligada a ele!
    const crop = {
      minX: Math.max(0, marker.x - 140),
      maxX: Math.min(wWithCity.width, marker.x + 140),
      minY: Math.max(0, marker.y - 110),
      maxY: Math.min(wWithCity.height, marker.y + 110),
    }
    const sub = createSubmap(wWithCity, { crop, size: 'small', detail: 0.2 })
    expect(findCity(sub, marker.id)).toEqual(city)

    // Remover o marcador limpa sua cidade automaticamente
    const afterRemoveMarker = removeItem(wWithCity, { type: 'marker', id: marker.id })
    expect(afterRemoveMarker.cities).toBeUndefined()

    // Remover só a cidade mantém o marcador no mapa
    const afterRemoveCity = removeCity(wWithCity, marker.id)
    expect(afterRemoveCity.cities).toBeUndefined()
    expect(afterRemoveCity.markers.some((m) => m.id === marker.id)).toBe(true)
  })

  it('impede coordenadas x/y parciais em icônicos e apara rio costeiro fluindo do mar para a terra', () => {
    const w = smallWorld()
    const [w2, sel] = addMarker(w, 'port', 260, 190)
    const marker = w2.markers.find((m) => m.id === sel.id)!

    // Coordenada parcial em buildCityRecordFromContext / addCityIconic / patchCityIconic nunca corrompe save/load
    let city = createCityForMarker(w2, marker, {
      hasCoast: true,
      coastAngle: Math.PI / 2,
      hasRiver: true,
      // Flui do sul (mar) para o norte (terra): início do rio fica em água costeira e deve ser aparado!
      riverAngle: -Math.PI / 2,
      iconics: [{ kind: 'academy', x: 450 }],
    })
    expect(city.iconics[0].x).toBeUndefined()
    expect(city.iconics[0].y).toBeUndefined()

    const [withPartialAdd, added] = addCityIconic(city, 'cathedral', { y: 500 })!
    expect(added.x).toBeUndefined()
    expect(added.y).toBeUndefined()

    city = patchCityIconic(withPartialAdd, added.id, { x: 480 })
    expect(city.iconics.find((i) => i.id === added.id)!.x).toBeUndefined()
    expect(city.iconics.find((i) => i.id === added.id)!.y).toBeUndefined()

    // Save/load funciona sem erro de validação
    expect(() => parseWorld(serializeWorld(upsertCity(w2, city)))).not.toThrow()

    // O rio fluindo do mar para a terra não deve começar fundo em mar aberto (y muito abaixo da costa)
    const layout = generateCityLayout(city)
    if (layout.riverCenterline && layout.coastPoly) {
      let wetVertices = 0
      for (let i = 0; i < layout.riverCenterline.length; i += 2) {
        if (pointInPolygon(layout.riverCenterline[i], layout.riverCenterline[i + 1], layout.coastPoly)) wetVertices++
      }
      // No máximo 1-2 amostras na transição da foz com a baía
      expect(wetVertices).toBeLessThanOrEqual(2)
    }

    // Relocação de POI automático evita cair na água costeira
    const shoreIconic = addCityIconic(city, 'citadel', { x: 500, y: 615 })![0]
    const [withShoreAuto, shorePoi] = addCityPoi(shoreIconic, 'tavern', 500, 625, { auto: true })!
    const relocated = relocateOverlappingAutoPois(withShoreAuto)
    const afterPoi = relocated.pois.find((p) => p.id === shorePoi.id)!
    const relLayout = generateCityLayout(relocated)
    if (relLayout.coastPoly) {
      expect(pointInPolygon(afterPoi.x, afterPoi.y, relLayout.coastPoly)).toBe(false)
    }
  })
})
