import { describe, expect, it } from 'vitest'
import { generate } from './generate'
import { createHistory } from './history'
import { addMarker } from './items'
import type { CropRect } from './kingdoms'
import { reuseUnchangedWorldData } from './liveProtocol'
import { patchSettings } from './settings'
import {
  addChildSubmap,
  ancestorsOf,
  childrenOf,
  createSubmapTree,
  findMatchingChild,
  findMatchingParent,
  getActiveNode,
  hasEditedInSubtree,
  hasEditedInTree,
  matchesWorldIdentity,
  removeSubmapNode,
  resolveRemoteTreeSync,
  selectNode,
  selectNodeWithWorld,
  syncActiveNode,
  worldLabel,
} from './submapTree'
import type { World } from './world'

const makeWorld = (seed: string, width = 1000, height = 625, cellCount = 200, title = ''): World => {
  const w = generate({ seed, width, height, continents: 1, waterPct: 45, cellCount, kingdoms: 1 })
  return title ? patchSettings(w, { title }) : w
}

describe('submapTree', () => {
  it('worldLabel usa o título (trimado) ou faz fallback para a seed', () => {
    expect(worldLabel(makeWorld('alfa', 400, 300, 100, ''))).toBe('alfa')
    expect(worldLabel(makeWorld('alfa', 400, 300, 100, '   '))).toBe('alfa')
    expect(worldLabel(makeWorld('alfa', 400, 300, 100, '  Terras do Norte  '))).toBe('Terras do Norte')
  })

  it('cria árvore inicial com raiz ativa e sincroniza snapshot sem mutar a anterior', () => {
    const rootW = makeWorld('raiz')
    const rootHist = createHistory<World>()
    const tree = createSubmapTree(rootW, false, rootHist)

    expect(tree.activeId).toBe(tree.rootId)
    expect(getActiveNode(tree).parentId).toBeNull()
    expect(getActiveNode(tree).childIds).toEqual([])
    expect(ancestorsOf(tree)).toEqual([])
    expect(childrenOf(tree)).toEqual([])

    const renamed = patchSettings(rootW, { title: 'Continente' })
    const nextHist = createHistory<World>()
    const synced = syncActiveNode(tree, { world: renamed, edited: true, history: nextHist })

    expect(getActiveNode(tree).label).toBe('raiz')
    expect(getActiveNode(tree).edited).toBe(false)
    expect(getActiveNode(synced).label).toBe('Continente')
    expect(getActiveNode(synced).edited).toBe(true)
    expect(getActiveNode(synced).history).toBe(nextHist)
  })

  it('suporta múltiplos irmãos preservando childIds e crop de cada filho', () => {
    const rootW = makeWorld('raiz', 1000, 625, 200, 'Mundo')
    const rootHist = createHistory<World>()
    const cropA: CropRect = { minX: 100, minY: 100, maxX: 400, maxY: 300 }
    const cropB: CropRect = { minX: 500, minY: 150, maxX: 850, maxY: 420 }
    const worldA = makeWorld('sub-a', 800, 500, 200, 'Reino A')
    const worldB = makeWorld('sub-b', 800, 500, 200)

    let tree = createSubmapTree(rootW, false, rootHist)
    const rootEditedW = patchSettings(rootW, { title: 'Mundo Atualizado' })
    tree = addChildSubmap(tree, { world: rootEditedW, edited: true, history: rootHist }, { world: worldA, crop: cropA })
    const idA = tree.activeId

    expect(getActiveNode(tree).label).toBe('Reino A')
    expect(getActiveNode(tree).crop).toEqual(cropA)
    expect(getActiveNode(tree).edited).toBe(false)
    expect(getActiveNode(tree).history.canUndo()).toBe(false)
    expect(tree.nodes[tree.rootId].label).toBe('Mundo Atualizado')
    expect(tree.nodes[tree.rootId].edited).toBe(true)

    // Volta para a raiz e cria o segundo irmão
    tree = selectNode(tree, tree.rootId, { world: worldA, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: rootEditedW, edited: true, history: rootHist }, { world: worldB, crop: cropB, label: '  Vale B  ' })
    const idB = tree.activeId

    expect(idB).not.toBe(idA)
    expect(tree.nodes[tree.rootId].childIds).toEqual([idA, idB])
    expect(childrenOf(tree, tree.rootId).map((n) => n.id)).toEqual([idA, idB])
    expect(getActiveNode(tree).label).toBe('Vale B')
    expect(getActiveNode(tree).crop).toEqual(cropB)

    // Imutabilidade do crop passado
    cropB.minX = 0
    expect(getActiveNode(tree).crop?.minX).toBe(500)
  })

  it('suporta aninhamento de 3 níveis e ancestorsOf ordena [pai, avô, raiz]', () => {
    const w0 = makeWorld('nivel-0')
    const w1 = makeWorld('nivel-1')
    const w2 = makeWorld('nivel-2')
    const w3 = makeWorld('nivel-3')

    let tree = createSubmapTree(w0, false, createHistory())
    const id0 = tree.rootId
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: w1 })
    const id1 = tree.activeId
    tree = addChildSubmap(tree, { world: w1, edited: false, history: getActiveNode(tree).history }, { world: w2 })
    const id2 = tree.activeId
    tree = addChildSubmap(tree, { world: w2, edited: false, history: getActiveNode(tree).history }, { world: w3 })
    const id3 = tree.activeId

    const anc = ancestorsOf(tree)
    expect(anc.map((n) => n.id)).toEqual([id2, id1, id0])
    expect(anc[0].id).toBe(id2)
    expect(anc.length).toBe(3)
    expect(ancestorsOf(tree, id3).map((n) => n.id)).toEqual([id2, id1, id0])
    expect(ancestorsOf(tree, id1).map((n) => n.id)).toEqual([id0])
  })

  it('selectNode salva snapshot no nó ativo, alterna para alvo e ignora id inexistente', () => {
    const w0 = makeWorld('raiz')
    const w1 = makeWorld('filho')
    const h0 = createHistory<World>()
    let tree = createSubmapTree(w0, false, h0)
    tree = addChildSubmap(tree, { world: w0, edited: false, history: h0 }, { world: w1 })
    const childId = tree.activeId

    const childHist = getActiveNode(tree).history
    childHist.push(w1)
    const w1Edited = patchSettings(w1, { title: 'Filho Editado' })

    // Ignora destino inválido
    const unchanged = selectNode(tree, 'nao-existe', { world: w1Edited, edited: true, history: childHist })
    expect(unchanged).toBe(tree)

    // Troca para a raiz preservando estado do filho
    tree = selectNode(tree, tree.rootId, { world: w1Edited, edited: true, history: childHist })
    expect(tree.activeId).toBe(tree.rootId)
    expect(tree.nodes[childId].label).toBe('Filho Editado')
    expect(tree.nodes[childId].edited).toBe(true)
    expect(tree.nodes[childId].history.canUndo()).toBe(true)
  })

  it('removeSubmapNode remove descendentes, protege a raiz e move activeId para o pai', () => {
    const w0 = makeWorld('raiz')
    const wA = makeWorld('a')
    const wB = makeWorld('b')
    const wA1 = makeWorld('a1')
    const wA2 = makeWorld('a2')

    let tree = createSubmapTree(w0, false, createHistory())
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: wA })
    const idA = tree.activeId
    tree = addChildSubmap(tree, { world: wA, edited: false, history: getActiveNode(tree).history }, { world: wA1 })
    const idA1 = tree.activeId
    tree = selectNode(tree, idA, { world: wA1, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: wA, edited: false, history: getActiveNode(tree).history }, { world: wA2 })
    const idA2 = tree.activeId
    tree = selectNode(tree, tree.rootId, { world: wA2, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: wB })
    const idB = tree.activeId

    // Nunca remove a raiz
    expect(removeSubmapNode(tree, tree.rootId)).toBe(tree)
    // Ignora nó inexistente
    expect(removeSubmapNode(tree, 'inexistente')).toBe(tree)

    // Ativa um neto dentro de A e remove A -> ativo deve virar o pai de A (raiz)
    tree = selectNode(tree, idA1, { world: wB, edited: false, history: getActiveNode(tree).history })
    const afterRemoveA = removeSubmapNode(tree, idA)

    expect(afterRemoveA.nodes[idA]).toBeUndefined()
    expect(afterRemoveA.nodes[idA1]).toBeUndefined()
    expect(afterRemoveA.nodes[idA2]).toBeUndefined()
    expect(afterRemoveA.nodes[idB]).toBeDefined()
    expect(afterRemoveA.nodes[afterRemoveA.rootId].childIds).toEqual([idB])
    expect(afterRemoveA.activeId).toBe(afterRemoveA.rootId)

    // Remover um irmão inativo mantém o activeId atual
    const withBActive = selectNode(tree, idB, { world: wA1, edited: false, history: getActiveNode(tree).history })
    const afterRemoveA2 = removeSubmapNode(withBActive, idA)
    expect(afterRemoveA2.activeId).toBe(idB)
  })

  it('hasEditedInTree checa hasHandEdits apenas na raiz e edited em todos os nós', () => {
    const rootClean = makeWorld('raiz-limpa')
    const [rootWithMarker] = addMarker(rootClean, 'town', 200, 200)
    const [childWithInheritedMarker] = addMarker(makeWorld('filho'), 'town', 150, 150)

    let tree = createSubmapTree(rootClean, false, createHistory())
    expect(hasEditedInTree(tree, { world: rootClean, edited: false })).toBe(false)
    expect(hasEditedInTree(tree, { world: rootWithMarker, edited: false })).toBe(true)

    // Filho com marcador manual herdado (edited = false) não conta como editado se a raiz está limpa
    tree = addChildSubmap(tree, { world: rootClean, edited: false, history: getActiveNode(tree).history }, { world: childWithInheritedMarker })
    expect(hasEditedInTree(tree, { world: childWithInheritedMarker, edited: false })).toBe(false)
    expect(hasEditedInTree(tree, { world: childWithInheritedMarker, edited: true })).toBe(true)

    // Raiz inativa com hand-edits deve ser detectada
    tree = createSubmapTree(rootWithMarker, false, createHistory())
    tree = addChildSubmap(tree, { world: rootWithMarker, edited: false, history: getActiveNode(tree).history }, { world: childWithInheritedMarker })
    expect(hasEditedInTree(tree, { world: childWithInheritedMarker, edited: false })).toBe(true)

    // Filho inativo com edited = true deve ser detectado estando na raiz limpa
    tree = createSubmapTree(rootClean, false, createHistory())
    tree = addChildSubmap(tree, { world: rootClean, edited: false, history: getActiveNode(tree).history }, { world: childWithInheritedMarker })
    tree = selectNode(tree, tree.rootId, { world: childWithInheritedMarker, edited: true, history: getActiveNode(tree).history })
    expect(hasEditedInTree(tree, { world: rootClean, edited: false })).toBe(true)
  })

  it('hasEditedInSubtree verifica edited no nó e em todos os descendentes', () => {
    const w0 = makeWorld('raiz')
    const wA = makeWorld('a')
    const wA1 = makeWorld('a1')
    const wB = makeWorld('b')

    let tree = createSubmapTree(w0, false, createHistory())
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: wA })
    const idA = tree.activeId
    tree = addChildSubmap(tree, { world: wA, edited: false, history: getActiveNode(tree).history }, { world: wA1 })
    const idA1 = tree.activeId
    tree = selectNode(tree, tree.rootId, { world: wA1, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: wB })
    const idB = tree.activeId

    expect(hasEditedInSubtree(tree, idA)).toBe(false)
    expect(hasEditedInSubtree(tree, 'inexistente')).toBe(false)

    // Marca neto idA1 como edited = true -> subárvore de idA e raiz passam a true, idB continua false
    tree = selectNode(tree, idA1, { world: wB, edited: false, history: getActiveNode(tree).history })
    tree = syncActiveNode(tree, { world: wA1, edited: true, history: getActiveNode(tree).history })

    expect(hasEditedInSubtree(tree, idA1)).toBe(true)
    expect(hasEditedInSubtree(tree, idA)).toBe(true)
    expect(hasEditedInSubtree(tree, tree.rootId)).toBe(true)
    expect(hasEditedInSubtree(tree, idB)).toBe(false)
  })

  it('matchesWorldIdentity, findMatchingChild e findMatchingParent encontram mapas correspondentes', () => {
    const w0 = makeWorld('raiz', 1000, 625, 200)
    const w0Copy = makeWorld('raiz', 1000, 625, 200)
    const w0Diff = makeWorld('raiz', 1000, 625, 250)
    const w1 = makeWorld('filho-1', 800, 500, 200)
    const w2 = makeWorld('filho-2', 800, 500, 200)
    const w1Child = makeWorld('neto-1', 600, 400, 200)

    expect(matchesWorldIdentity(w0, w0Copy)).toBe(true)
    expect(matchesWorldIdentity(w0, w0Diff)).toBe(false)

    let tree = createSubmapTree(w0, false, createHistory())
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: w1 })
    const id1 = tree.activeId
    tree = addChildSubmap(tree, { world: w1, edited: false, history: getActiveNode(tree).history }, { world: w1Child })
    const id1Child = tree.activeId
    tree = selectNode(tree, tree.rootId, { world: w1Child, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: w0, edited: false, history: getActiveNode(tree).history }, { world: w2 })

    expect(findMatchingChild(tree, w1, tree.rootId)?.id).toBe(id1)
    expect(findMatchingChild(tree, w1Child, id1)?.id).toBe(id1Child)
    expect(findMatchingChild(tree, w1Child, tree.rootId)).toBeUndefined()

    expect(findMatchingParent(tree, w1, id1Child)?.id).toBe(id1)
    expect(findMatchingParent(tree, w0Copy, id1Child)?.id).toBe(tree.rootId)
    expect(findMatchingParent(tree, w2, id1Child)?.id).toBeUndefined()
  })

  it('selectNodeWithWorld e resolveRemoteTreeSync atualizam edições remotas ao casar nó existente na árvore', () => {
    const root = makeWorld('raiz-remota', 1000, 625, 200, 'Mundo')
    const subA = makeWorld('sub-a', 800, 500, 200, 'Reino A')
    const subB = makeWorld('sub-b', 800, 500, 200, 'Reino B')

    let tree = createSubmapTree(root, false, createHistory())
    tree = addChildSubmap(tree, { world: root, edited: false, history: getActiveNode(tree).history }, { world: subA })
    const idA = tree.activeId
    tree = selectNode(tree, tree.rootId, { world: subA, edited: false, history: getActiveNode(tree).history })
    tree = addChildSubmap(tree, { world: root, edited: false, history: getActiveNode(tree).history }, { world: subB })
    const idB = tree.activeId

    // Outro cliente/MCP editou a raiz (novo marcador) e disparou undo/browser_return_parent de volta à raiz
    const [rootEdited] = addMarker(root, 'city', 400, 300)
    const backRes = resolveRemoteTreeSync({
      tree,
      snap: { world: subB, edited: false, history: getActiveNode(tree).history },
      parsed: rootEdited,
      mergedWithPrev: reuseUnchangedWorldData(subB, rootEdited),
      reason: 'undo',
      replaced: true,
      isReplaceReason: false,
      reuseWorld: reuseUnchangedWorldData,
    })

    expect(backRes.kind).toBe('tree')
    expect(backRes.tree.activeId).toBe(tree.rootId)
    expect(getActiveNode(backRes.tree).world.markers.length).toBe(rootEdited.markers.length)
    expect(backRes.appliedWorld).toBe(getActiveNode(backRes.tree).world)
    expect(childrenOf(backRes.tree, tree.rootId).map((c) => c.id)).toEqual([idA, idB])

    // Evento remoto entra em subA levando título e marcador novos
    const [subAEdited] = addMarker(patchSettings(subA, { title: 'Reino A Atualizado' }), 'fort', 200, 200)
    const enterRes = resolveRemoteTreeSync({
      tree: backRes.tree,
      snap: { world: backRes.appliedWorld, edited: false, history: getActiveNode(backRes.tree).history },
      parsed: subAEdited,
      mergedWithPrev: reuseUnchangedWorldData(backRes.appliedWorld, subAEdited),
      reason: 'browser_enter_child',
      replaced: true,
      isReplaceReason: false,
      reuseWorld: reuseUnchangedWorldData,
    })

    expect(enterRes.kind).toBe('tree')
    expect(enterRes.tree.activeId).toBe(idA)
    expect(getActiveNode(enterRes.tree).world.markers.length).toBe(subAEdited.markers.length)
    expect(getActiveNode(enterRes.tree).label).toBe('Reino A Atualizado')
    expect(enterRes.appliedWorld).toBe(getActiveNode(enterRes.tree).world)

    const direct = selectNodeWithWorld(backRes.tree, idA, { world: rootEdited, edited: false, history: createHistory() }, subAEdited)
    expect(getActiveNode(direct).world).toBe(subAEdited)

    // Substituição total recria a árvore limpa
    const fresh = makeWorld('novo-mundo', 1000, 625, 200)
    const replaceRes = resolveRemoteTreeSync({
      tree: enterRes.tree,
      snap: { world: subAEdited, edited: false, history: getActiveNode(enterRes.tree).history },
      parsed: fresh,
      mergedWithPrev: fresh,
      reason: 'generate_world',
      replaced: true,
      isReplaceReason: true,
      reuseWorld: reuseUnchangedWorldData,
    })
    expect(replaceRes.kind).toBe('tree')
    expect(childrenOf(replaceRes.tree)).toEqual([])
    expect(getActiveNode(replaceRes.tree).world).toBe(fresh)
  })
})
