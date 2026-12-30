// Cópias locais dos itens da conta (IndexedDB: uma árvore com submapas não cabe no localStorage).
import type { LocalRecord } from '../core/account'
import type { SyncStore } from '../core/accountSync'
import { newMapId } from '../core/submapTree'

const STORE = 'maps'
/** Um banco que não abre nem falha não pode travar quem espera a gravação (sair, excluir a conta). */
const OPEN_MS = 3_000

/** `savedAt` do registro que esta aba gravou por último ou assumiu, por item. */
const known = new Map<string, number>()
const keyOf = (userId: string, itemId: string) => `${userId}/${itemId}`

interface Stored extends LocalRecord {
  /** Versão que outra aba deixou neste item e que foi guardada à parte. */
  copyOf?: string
}

/** O registro guarda mudanças não enviadas que esta aba não conhece. */
const isUnknown = (old: Stored | undefined, knownAt: number | undefined): old is Stored =>
  old !== undefined && old.dirty && old.savedAt !== knownAt

/** O que gravar no lugar de `old`, que esta aba não conhece: nada pode sumir. `all` são os registros do usuário. */
export function resolvePut(old: Stored, knownAt: number | undefined, record: LocalRecord, all: Stored[]): Stored[] {
  // as duas abas têm o mesmo mapa (seguem a mesma sessão da IA, por exemplo)
  if (JSON.stringify(old.doc) === JSON.stringify(record.doc)) {
    return [record.dirty ? { ...old, rev: Math.max(old.rev, record.rev) } : record]
  }
  if (!record.dirty) return [] // a minha versão está na conta; a da outra aba só está aqui
  // a cópia que guarda a versão anterior desta mesma aba já foi superada por `record`: o lugar dela serve
  const spare = all.find((r) => r.copyOf === old.itemId && r.savedAt === knownAt)
  return [{ ...old, itemId: spare?.itemId ?? newMapId(), rev: 0, copyOf: old.itemId }, record]
}

let opening: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (opening) return opening
  const req = indexedDB.open('fmc.account', 1)
  opening = new Promise((resolve, reject) => {
    // no prazo, `opening` fica rejeitada: as próximas chamadas não esperam de novo até o banco responder
    const timer = setTimeout(() => reject(new Error('O armazenamento deste navegador não respondeu.')), OPEN_MS)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: ['userId', 'itemId'] })
    req.onerror = () => {
      clearTimeout(timer)
      opening = null // a próxima gravação tenta de novo
      reject(req.error)
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      const db = req.result
      db.onclose = () => (opening = null)
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      opening = Promise.resolve(db)
      resolve(db)
    }
  })
  return opening
}

/** Só resolve quando a transação foi concluída: falta de espaço aparece no commit, não no pedido. */
async function run<T>(mode: IDBTransactionMode, body: (s: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    let value: T
    tx.oncomplete = () => resolve(value)
    tx.onabort = () => reject(tx.error ?? new Error('Gravação local cancelada.'))
    body(tx.objectStore(STORE), (v) => (value = v))
  })
}

export interface LocalStore extends SyncStore {
  /** Só os registros de `userId`, ou todos. */
  clear(userId?: string): Promise<void>
  /** Algum registro, de qualquer conta, guarda mudanças que o servidor não confirmou. */
  hasUnsent(): Promise<boolean>
}

const ofUser = (userId: string) => IDBKeyRange.bound([userId], [userId, []])

export const docStore: LocalStore = {
  // só ler não é assumir: um registro que ninguém usou continua protegido
  all: (userId) =>
    run<LocalRecord[]>('readonly', (s, done) => {
      const req = s.getAll(ofUser(userId))
      req.onsuccess = () => done(req.result)
    }),

  assume(record) {
    known.set(keyOf(record.userId, record.itemId), record.savedAt)
  },

  async put(record) {
    const key = keyOf(record.userId, record.itemId)
    const knownAt = known.get(key)
    const own = await run<Stored | undefined>('readwrite', (s, done) => {
      const write = (records: Stored[]) => {
        for (const r of records) s.put(r)
        done(records.find((r) => r.itemId === record.itemId))
      }
      const req = s.get([record.userId, record.itemId])
      req.onsuccess = () => {
        const old: Stored | undefined = req.result
        if (!isUnknown(old, knownAt)) return write([record])
        const all = s.getAll(ofUser(record.userId))
        all.onsuccess = () => write(resolvePut(old, knownAt, record, all.result))
      }
    })
    if (own) known.set(key, own.savedAt)
  },

  async putNew(record, same) {
    const found = await run<LocalRecord | null>('readwrite', (s, done) => {
      const req = s.getAll(ofUser(record.userId))
      req.onsuccess = () => {
        const old = (req.result as LocalRecord[]).find(same) ?? null
        if (!old) s.put(record)
        done(old)
      }
    })
    if (!found) docStore.assume(record)
    return found
  },

  async remove(userId, itemId) {
    const key = keyOf(userId, itemId)
    await run<void>('readwrite', (s) => {
      const req = s.get([userId, itemId])
      req.onsuccess = () => {
        if (!isUnknown(req.result, known.get(key))) s.delete([userId, itemId])
      }
    })
    known.delete(key)
  },

  async clear(userId) {
    await run<void>('readwrite', (s) => void (userId === undefined ? s.clear() : s.delete(ofUser(userId))))
    for (const key of [...known.keys()]) if (userId === undefined || key.startsWith(keyOf(userId, ''))) known.delete(key)
  },

  async hasUnsent() {
    const records = await run<LocalRecord[]>('readonly', (s, done) => {
      const req = s.getAll()
      req.onsuccess = () => done(req.result)
    })
    return records.some((r) => r.dirty)
  },
}
