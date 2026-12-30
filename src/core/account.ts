// Tipos compartilhados da conta opcional ("Meus mapas"): o que o servidor responde e o que o editor guarda no navegador.
import type { MapDoc } from './mapDoc'

export interface AccountUser {
  id: string
  email: string
}

/** `GET /api/me`. `enabled: false` esconde a conta na interface. */
export interface AccountInfo {
  enabled: boolean
  /** Entrar com Google está configurado. */
  google: boolean
  /** Entrar por link de e-mail está configurado. */
  email: boolean
  user: AccountUser | null
}

export interface MapSummary {
  id: string
  name: string
  submaps: number
  rev: number
  bytes: number
  updatedAt: number
}

export interface MapList {
  maps: MapSummary[]
  maxMaps: number
}

/** Campo `code` das respostas de erro; `offline` é do navegador (rede fora ou 5xx sem código). */
export type AccountErrorCode =
  | 'offline'
  | 'session'
  | 'other_user'
  | 'origin'
  | 'conflict'
  | 'deleted'
  | 'full'
  | 'too_large'
  | 'busy'
  | 'invalid'
  | 'mail'
  | 'error'

export class AccountApiError extends Error {
  constructor(
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface AccountApi {
  me(): Promise<AccountInfo>
  sendLink(email: string): Promise<void>
  logout(): Promise<void>
  deleteAccount(userId: string): Promise<void>
  list(userId: string): Promise<MapList>
  load(userId: string, itemId: string): Promise<{ doc: MapDoc; rev: number }>
  /** `baseRev` 0 cria o item. */
  save(userId: string, itemId: string, doc: MapDoc, baseRev: number): Promise<{ rev: number }>
  remove(userId: string, itemId: string): Promise<void>
}

/** Cópia local de um item, para não perder submapas offline nem ao recarregar. */
export interface LocalRecord {
  userId: string
  itemId: string
  /** Última revisão do servidor em que esta cópia se baseia; 0 = nunca enviada. */
  rev: number
  /** Há mudanças que o servidor ainda não confirmou. */
  dirty: boolean
  savedAt: number
  doc: MapDoc
}

export interface DocStore {
  all(userId: string): Promise<LocalRecord[]>
  put(record: LocalRecord): Promise<void>
  remove(userId: string, itemId: string): Promise<void>
  clear(): Promise<void>
}

/** O item aberto por último nesta aba. */
export interface AccountLink {
  userId: string
  itemId: string
}
