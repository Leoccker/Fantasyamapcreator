// Árvore pura de múltiplos submapas: mantém múltiplos irmãos, aninhamento arbitrário,
// histórico undo/redo e estado `edited` por nó, sem acoplamento com DOM ou React.
import { createHistory, type History } from './history'
import { hasHandEdits } from './items'
import type { CropRect } from './kingdoms'
import type { World } from './world'

export interface MapTreeNode {
  id: string
  label: string
  world: World
  history: History<World>
  edited: boolean
  /** Retângulo no sistema de coordenadas do mapa pai (ausente apenas na raiz). */
  crop?: CropRect
  parentId: string | null
  childIds: string[]
}

export interface SubmapTree {
  rootId: string
  activeId: string
  nodes: Record<string, MapTreeNode>
  nextSeq: number
}

export interface ActiveNodeSnapshot {
  world: World
  edited: boolean
  history: History<World>
}

export interface NewChildSubmap {
  world: World
  crop?: CropRect
  label?: string
}

/** Rótulo de exibição de um mapa: título definido pelo usuário ou fallback para a seed. */
export function worldLabel(w: World): string {
  return w.settings.title.trim() || w.seed
}

/** Cria uma árvore com um único nó raiz ativo. */
export function createSubmapTree(world: World, edited: boolean, history: History<World>): SubmapTree {
  const rootId = 'map-0'
  return {
    rootId,
    activeId: rootId,
    nextSeq: 1,
    nodes: {
      [rootId]: {
        id: rootId,
        label: worldLabel(world),
        world,
        history,
        edited,
        parentId: null,
        childIds: [],
      },
    },
  }
}

/** Retorna o nó atualmente ativo. */
export function getActiveNode(tree: SubmapTree): MapTreeNode {
  return tree.nodes[tree.activeId]
}

/** Persiste o snapshot corrente (world, edited, history e rótulo) no nó ativo. */
export function syncActiveNode(tree: SubmapTree, snap: ActiveNodeSnapshot): SubmapTree {
  const active = tree.nodes[tree.activeId]
  return {
    ...tree,
    nodes: {
      ...tree.nodes,
      [active.id]: {
        ...active,
        label: worldLabel(snap.world),
        world: snap.world,
        edited: snap.edited,
        history: snap.history,
      },
    },
  }
}

/**
 * Salva `snap` no nó ativo, cria um novo filho preservando todos os irmãos existentes em `childIds`,
 * inicializa `history` limpo e `edited = false`, e ativa o novo filho.
 */
export function addChildSubmap(tree: SubmapTree, snap: ActiveNodeSnapshot, child: NewChildSubmap): SubmapTree {
  const parent = tree.nodes[tree.activeId]
  const childId = `map-${tree.nextSeq}`
  const label = child.label?.trim() || worldLabel(child.world)
  const newNode: MapTreeNode = {
    id: childId,
    label,
    world: child.world,
    history: createHistory<World>(),
    edited: false,
    ...(child.crop ? { crop: { ...child.crop } } : {}),
    parentId: parent.id,
    childIds: [],
  }
  return {
    rootId: tree.rootId,
    activeId: childId,
    nextSeq: tree.nextSeq + 1,
    nodes: {
      ...tree.nodes,
      [parent.id]: {
        ...parent,
        label: worldLabel(snap.world),
        world: snap.world,
        edited: snap.edited,
        history: snap.history,
        childIds: [...parent.childIds, childId],
      },
      [childId]: newNode,
    },
  }
}

/** Salva `snap` no nó ativo e troca `activeId` para `targetId` (se existir). */
export function selectNode(tree: SubmapTree, targetId: string, snap: ActiveNodeSnapshot): SubmapTree {
  if (!Object.prototype.hasOwnProperty.call(tree.nodes, targetId)) return tree
  const synced = syncActiveNode(tree, snap)
  if (targetId === tree.activeId) return synced
  return {
    ...synced,
    activeId: targetId,
  }
}

/**
 * Remove `nodeId` (nunca remove `rootId`) e toda a sua subárvore descendente.
 * Se `activeId` estiver na subárvore removida, move `activeId` para o pai de `nodeId`.
 */
export function removeSubmapNode(tree: SubmapTree, nodeId: string): SubmapTree {
  if (nodeId === tree.rootId) return tree
  const target = tree.nodes[nodeId]
  if (!target) return tree

  const toRemove = new Set<string>()
  const queue: string[] = [nodeId]
  while (queue.length > 0) {
    const id = queue.pop()!
    if (toRemove.has(id)) continue
    toRemove.add(id)
    const node = tree.nodes[id]
    if (node) {
      for (const cid of node.childIds) queue.push(cid)
    }
  }

  const nextNodes: Record<string, MapTreeNode> = {}
  for (const [id, node] of Object.entries(tree.nodes)) {
    if (toRemove.has(id)) continue
    if (id === target.parentId) {
      nextNodes[id] = {
        ...node,
        childIds: node.childIds.filter((cid) => cid !== nodeId),
      }
    } else {
      nextNodes[id] = node
    }
  }

  const nextActiveId = toRemove.has(tree.activeId) ? (target.parentId ?? tree.rootId) : tree.activeId
  return {
    ...tree,
    activeId: nextActiveId,
    nodes: nextNodes,
  }
}

/**
 * Retorna os ancestrais do nó indicado (ou do ativo) do pai imediato até a raiz:
 * `[pai, avô, ..., raiz]`. Assim `ancestors[0]` é o pai imediato e `ancestors.length` é a profundidade do nó.
 */
export function ancestorsOf(tree: SubmapTree, nodeId?: string): MapTreeNode[] {
  const result: MapTreeNode[] = []
  const seen = new Set<string>()
  let cur = tree.nodes[nodeId ?? tree.activeId]
  while (cur && cur.parentId !== null && !seen.has(cur.parentId)) {
    seen.add(cur.parentId)
    const parent = tree.nodes[cur.parentId]
    if (!parent) break
    result.push(parent)
    cur = parent
  }
  return result
}

/** Retorna os filhos diretos do nó indicado (ou do ativo), preservando a ordem em `childIds`. */
export function childrenOf(tree: SubmapTree, nodeId?: string): MapTreeNode[] {
  const node = tree.nodes[nodeId ?? tree.activeId]
  if (!node) return []
  return node.childIds.map((id) => tree.nodes[id]).filter((n): n is MapTreeNode => n !== undefined)
}

/**
 * Verdadeiro se algum nó da árvore possui alterações não salvas.
 * Submapas herdam itens manuais do pai, portanto `hasHandEdits` é verificado apenas na raiz;
 * nos demais nós verifica-se exclusivamente o flag `edited`.
 */
export function hasEditedInTree(tree: SubmapTree, snap: { world: World; edited: boolean }): boolean {
  const active = tree.nodes[tree.activeId]
  if (snap.edited || (active.parentId === null && hasHandEdits(snap.world))) return true
  for (const node of Object.values(tree.nodes)) {
    if (node.id === tree.activeId) continue
    if (node.edited || (node.parentId === null && hasHandEdits(node.world))) return true
  }
  return false
}

/**
 * Verifica `edited` no nó `nodeId` e em todos os seus descendentes (usado antes de excluir um submapa).
 * Não usa `hasHandEdits` porque submapas herdam itens manuais do pai.
 */
export function hasEditedInSubtree(tree: SubmapTree, nodeId: string): boolean {
  const start = tree.nodes[nodeId]
  if (!start) return false
  const visited = new Set<string>()
  const stack: string[] = [nodeId]
  while (stack.length > 0) {
    const id = stack.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const node = tree.nodes[id]
    if (!node) continue
    if (node.edited) return true
    for (const cid of node.childIds) stack.push(cid)
  }
  return false
}

/** Identidade leve de um mundo: compara seed, dimensões e contagem de células. */
export function matchesWorldIdentity(a: World, b: World): boolean {
  return a.seed === b.seed && a.width === b.width && a.height === b.height && a.points.length === b.points.length
}

/** Procura um filho direto do nó indicado (ou do ativo) com a mesma identidade de `world`. */
export function findMatchingChild(tree: SubmapTree, world: World, parentId?: string): MapTreeNode | undefined {
  return childrenOf(tree, parentId).find((child) => matchesWorldIdentity(child.world, world))
}

/** Procura o ancestral mais próximo do nó indicado (ou do ativo) com a mesma identidade de `world`. */
export function findMatchingParent(tree: SubmapTree, world: World, nodeId?: string): MapTreeNode | undefined {
  return ancestorsOf(tree, nodeId).find((anc) => matchesWorldIdentity(anc.world, world))
}

/**
 * Seleciona `targetId` (salvando `snap` no nó ativo anterior) e atualiza o `world`/`label` do nó destino
 * para `nextWorld` — usado na sincronização remota para não descartar edições recebidas de outro cliente/MCP.
 */
export function selectNodeWithWorld(
  tree: SubmapTree,
  targetId: string,
  snap: ActiveNodeSnapshot,
  nextWorld: World,
): SubmapTree {
  const selected = selectNode(tree, targetId, snap)
  const target = selected.nodes[targetId]
  if (!target) return selected
  return syncActiveNode(selected, {
    world: nextWorld,
    edited: target.edited,
    history: target.history,
  })
}

export interface RemoteTreeSyncResult {
  kind: 'tree' | 'in-place'
  tree: SubmapTree
  /** Snapshot efetivo aplicado (usado para `liveSync.markApplied`). */
  appliedWorld: World
}

/**
 * Resolve como um evento remoto (`applyRemoteWorld`) deve atualizar a árvore de submapas:
 * - em navegações que casam com filho/ancestral existente, sincroniza `world` do nó destino com `parsed` via `reuseWorld`;
 * - em `create_submap`/`browser_submap`/`redo` de novo submapa, adiciona filho preservando irmãos;
 * - em substituições totais, recria a árvore na raiz;
 * - nos demais casos (edição no mesmo mapa), devolve `kind: 'in-place'`.
 */
export function resolveRemoteTreeSync(opts: {
  tree: SubmapTree
  snap: ActiveNodeSnapshot
  parsed: World
  mergedWithPrev: World
  reason: string
  replaced: boolean
  isReplaceReason: boolean
  inferCrop?: (parent: World, child: World) => CropRect | undefined
  reuseWorld: (prev: World, next: World) => World
}): RemoteTreeSyncResult {
  const { tree, snap, parsed, mergedWithPrev, reason, replaced, isReplaceReason, inferCrop, reuseWorld } = opts
  const prev = snap.world
  const isChildNav = reason === 'redo' || reason === 'browser_enter_child'
  const matchingChild = isChildNav ? findMatchingChild(tree, mergedWithPrev) : undefined
  const isSubmapPush =
    reason === 'create_submap' ||
    reason === 'browser_submap' ||
    (reason === 'redo' && !matchingChild && mergedWithPrev.points !== prev.points && !!mergedWithPrev.params.region)
  const isParentNav = reason === 'undo' || reason === 'browser_return_parent'
  const matchingParent = isParentNav ? findMatchingParent(tree, mergedWithPrev) : undefined
  const isFullReplace = isReplaceReason || replaced

  if (matchingChild) {
    const synced = reuseWorld(matchingChild.world, parsed)
    return {
      kind: 'tree',
      tree: selectNodeWithWorld(tree, matchingChild.id, snap, synced),
      appliedWorld: synced,
    }
  }
  if (isSubmapPush) {
    return {
      kind: 'tree',
      tree: addChildSubmap(tree, snap, {
        world: mergedWithPrev,
        crop: inferCrop?.(prev, mergedWithPrev),
        label: worldLabel(mergedWithPrev),
      }),
      appliedWorld: mergedWithPrev,
    }
  }
  if (matchingParent) {
    const synced = reuseWorld(matchingParent.world, parsed)
    return {
      kind: 'tree',
      tree: selectNodeWithWorld(tree, matchingParent.id, snap, synced),
      appliedWorld: synced,
    }
  }
  if (reason === 'browser_return_parent' || reason === 'browser_enter_child' || (!isParentNav && isFullReplace)) {
    return {
      kind: 'tree',
      tree: createSubmapTree(mergedWithPrev, false, createHistory<World>()),
      appliedWorld: mergedWithPrev,
    }
  }
  return {
    kind: 'in-place',
    tree,
    appliedWorld: mergedWithPrev,
  }
}
