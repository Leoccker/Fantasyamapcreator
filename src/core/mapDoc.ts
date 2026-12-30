// O mapa salvo na conta: a árvore inteira (raiz e submapas) em JSON, sem o desfazer. Usado pelo editor e pelo servidor de contas.
import { createHistory } from './history'
import type { CropRect } from './kingdoms'
import { createSubmapTree, insertChild, type SubmapTree } from './submapTree'
import { parseWorldObject, toSerializable, type World } from './world'

export const MAX_DOC_MAPS = 50
const MAP_ID = /^map-[a-z0-9]{1,32}$/

export interface MapDoc {
  format: 1
  activeId: string
  /** Pais antes dos filhos. */
  maps: { id: string; parentId: string | null; crop?: CropRect; edited: boolean; world: unknown }[]
}

export function toMapDoc(tree: SubmapTree): MapDoc {
  return {
    format: 1,
    activeId: tree.activeId,
    maps: Object.values(tree.nodes).map((n) => ({
      id: n.id,
      parentId: n.parentId,
      ...(n.crop ? { crop: n.crop } : {}),
      edited: n.edited,
      world: toSerializable(n.world),
    })),
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseCrop(raw: unknown): CropRect | undefined {
  if (raw === undefined) return undefined
  if (!isObject(raw)) throw new Error('Recorte de submapa inválido.')
  const { minX, minY, maxX, maxY } = raw as Record<keyof CropRect, unknown>
  const values = [minX, minY, maxX, maxY]
  if (!values.every((n): n is number => typeof n === 'number' && Number.isFinite(n))) throw new Error('Recorte de submapa inválido.')
  const crop = { minX, minY, maxX, maxY } as CropRect
  if (crop.maxX <= crop.minX || crop.maxY <= crop.minY) throw new Error('Recorte de submapa inválido.')
  return crop
}

/** Entrada não confiável: lança se algo estiver fora do formato. */
export function parseMapDoc(raw: unknown): SubmapTree {
  if (!isObject(raw) || raw.format !== 1 || !Array.isArray(raw.maps)) throw new Error('Formato de mapa salvo desconhecido.')
  if (raw.maps.length < 1 || raw.maps.length > MAX_DOC_MAPS) throw new Error(`Um mapa salvo tem de 1 a ${MAX_DOC_MAPS} mapas.`)
  let tree: SubmapTree | null = null
  for (const m of raw.maps as unknown[]) {
    if (!isObject(m) || typeof m.id !== 'string' || !MAP_ID.test(m.id) || typeof m.edited !== 'boolean') throw new Error('Submapa inválido.')
    // a versão 1 recalcula rios e biomas ao abrir: caro demais para o servidor, e o editor nunca a grava
    if (!isObject(m.world) || !(Number(m.world.version) >= 2)) throw new Error('Versão de mapa não aceita.')
    const crop = parseCrop(m.crop)
    const world = parseWorldObject(m.world)
    if (!tree) {
      if (m.parentId !== null) throw new Error('O primeiro mapa tem de ser a raiz.')
      tree = createSubmapTree(world, m.edited, createHistory<World>(), m.id)
    } else {
      if (typeof m.parentId !== 'string') throw new Error('Só pode haver um mapa raiz.')
      tree = insertChild(tree, m.parentId, { id: m.id, world, crop, edited: m.edited }) // recusa pai ausente e id repetido
    }
  }
  if (typeof raw.activeId !== 'string' || !Object.hasOwn(tree!.nodes, raw.activeId)) throw new Error('Mapa ativo inexistente.')
  return { ...tree!, activeId: raw.activeId }
}
