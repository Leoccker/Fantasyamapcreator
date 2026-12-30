import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalRecord } from '../core/account'

/** O mínimo de um IndexedDB: uma store, chave [userId, itemId], uma transação de cada vez. */
function fakeIndexedDb() {
  const data = new Map<string, LocalRecord>()
  let last = Promise.resolve()
  const idb = {
    data,
    /** Quem responde ao `open`; null = ninguém. */
    answer: ((req: any) => {
      req.result = db
      req.onsuccess()
    }) as ((req: any) => void) | null,
    opens: 0,
    open() {
      idb.opens++
      const req = {}
      queueMicrotask(() => idb.answer?.(req))
      return req
    },
  }
  const inRange = (key: string, range?: string) => range === undefined || key.startsWith(`${range}/`)
  const db = {
    transaction() {
      const tx: any = {}
      const todo: (() => void)[] = []
      const ask = (run: () => unknown) => {
        const req: any = {}
        todo.push(() => {
          req.result = run()
          req.onsuccess?.()
        })
        return req
      }
      tx.objectStore = () => ({
        get: (key: string[]) => ask(() => structuredClone(data.get(key.join('/')))),
        getAll: (range?: string) => ask(() => [...data].filter(([k]) => inRange(k, range)).map(([, r]) => structuredClone(r))),
        put: (r: LocalRecord) => ask(() => data.set(`${r.userId}/${r.itemId}`, structuredClone(r))),
        delete: (key: string | string[]) =>
          ask(() => [...data.keys()].filter((k) => (Array.isArray(key) ? k === key.join('/') : inRange(k, key))).forEach((k) => data.delete(k))),
        clear: () => ask(() => data.clear()),
      })
      last = last.then(async () => {
        while (todo.length) {
          todo.shift()!()
          await null
        }
        tx.oncomplete()
      })
      return tx
    },
  }
  return idb
}

let idb: ReturnType<typeof fakeIndexedDb>
beforeEach(() => {
  idb = fakeIndexedDb()
  vi.stubGlobal('indexedDB', idb)
  vi.stubGlobal('IDBKeyRange', { bound: ([userId]: string[]) => userId })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Cada carga do módulo é uma aba. */
async function tab() {
  vi.resetModules()
  return (await import('./docStore')).docStore
}
const rec = (text: string, savedAt: number, over: Partial<LocalRecord> = {}): LocalRecord => ({
  userId: 'ana',
  itemId: 'map-a',
  rev: 2,
  dirty: true,
  savedAt,
  doc: { format: 1, activeId: text, maps: [] },
  ...over,
})
const stored = () => [...idb.data.values()].map((r) => [r.itemId === 'map-a' ? 'original' : 'cópia', r.doc.activeId, r.rev])

describe('docStore com duas abas', () => {
  it('ler não é assumir: gravar por cima do que só foi lido guarda uma cópia; do que foi assumido, não', async () => {
    const [a, b] = [await tab(), await tab()]
    await a.put(rec('a1', 1))
    const [read] = await b.all('ana')
    await b.put(rec('b1', 2))
    expect(stored()).toEqual([['original', 'b1', 2], ['cópia', 'a1', 0]])
    idb.data.clear()
    await a.put(rec('a2', 3))
    b.assume({ ...read, savedAt: 3 })
    await b.put(rec('b2', 4))
    expect(stored()).toEqual([['original', 'b2', 2]])
  })

  it('o que a conta já tem não cobre nem apaga mudanças de outra aba', async () => {
    const [a, b] = [await tab(), await tab()]
    await a.put(rec('a1', 1))
    await b.put(rec('b1', 2, { dirty: false }))
    await b.remove('ana', 'map-a')
    expect(stored()).toEqual([['original', 'a1', 2]])
    await a.put(rec('a1', 3, { dirty: false }))
    await b.put(rec('b2', 4))
    expect(stored()).toEqual([['original', 'b2', 2]])
    await b.remove('ana', 'map-a')
    expect(stored()).toEqual([])
  })

  it('edições alternadas usam uma cópia só, sempre com a última versão de cada aba', async () => {
    const [a, b] = [await tab(), await tab()]
    for (let n = 1; n <= 5; n++) {
      await a.put(rec(`a${n}`, n * 10))
      await b.put(rec(`b${n}`, n * 10 + 1))
    }
    expect(stored()).toEqual([['original', 'b5', 2], ['cópia', 'a5', 0]])
    // uma terceira versão não ocupa o lugar de nenhuma das duas
    const c = await tab()
    await c.put(rec('c1', 100))
    expect(stored().map((r) => r[1]).sort()).toEqual(['a5', 'b5', 'c1'])
    await a.put(rec('a6', 110))
    expect(stored().map((r) => r[1]).sort()).toEqual(['a6', 'b5', 'c1'])
  })

  it('a cópia de um item não ocupa o lugar de outro mapa gravado no mesmo instante', async () => {
    const [a, b] = [await tab(), await tab()]
    await a.put(rec('a1', 1))
    await a.put(rec('outro', 1, { itemId: 'map-b', rev: 0 }))
    await b.put(rec('b1', 2))
    idb.data.delete([...idb.data.keys()].find((k) => !/map-[ab]$/.test(k))!)
    await a.put(rec('a2', 3))
    expect(stored().map((r) => r[1]).sort()).toEqual(['a2', 'b1', 'outro'])
  })

  it('as duas abas com o mesmo mapa: nenhuma cópia', async () => {
    const [a, b] = [await tab(), await tab()]
    for (let n = 1; n <= 3; n++) {
      await a.put(rec(`v${n}`, n * 10))
      await b.put(rec(`v${n}`, n * 10 + 1, { rev: 3 }))
    }
    expect(stored()).toEqual([['original', 'v3', 3]])
    await b.put(rec('v4', 40)) // continua do que as duas tinham
    expect(stored()).toEqual([['original', 'v4', 2]])
    await a.put(rec('v4', 50, { dirty: false }))
    expect(await a.hasUnsent()).toBe(false)
  })

  it('putNew ao mesmo tempo: só uma grava, a outra recebe o registro dela', async () => {
    const [a, b] = [await tab(), await tab()]
    const same = (r: LocalRecord) => r.doc.activeId === 'novo'
    const found = await Promise.all([
      a.putNew(rec('novo', 1, { itemId: 'map-x' }), same),
      b.putNew(rec('novo', 2, { itemId: 'map-y' }), same),
    ])
    expect(found.map((r) => r?.itemId)).toEqual([undefined, 'map-x'])
    expect(idb.data.size).toBe(1)
  })
})

it('clear de um usuário não toca nos outros; hasUnsent vê todas as contas', async () => {
  const a = await tab()
  await a.put(rec('ana', 1, { dirty: false }))
  await a.put(rec('bia', 1, { userId: 'bia' }))
  expect(await a.hasUnsent()).toBe(true)
  await a.clear('ana')
  expect([...idb.data.keys()]).toEqual(['bia/map-a'])
  await a.clear()
  expect([idb.data.size, await a.hasUnsent()]).toEqual([0, false])
})

it('banco que não abre: rejeita no prazo, as chamadas seguintes na hora, e volta quando ele responde', async () => {
  vi.useFakeTimers()
  const answer = idb.answer!
  let late: unknown
  idb.answer = (req) => (late = req)
  const store = await tab()
  let failed = 0
  const count = () => void failed++
  store.put(rec('a', 1)).catch(count)
  store.clear('ana').catch(count)
  await vi.advanceTimersByTimeAsync(2_999)
  expect(failed).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(failed).toBe(2)
  await expect(store.all('ana')).rejects.toThrow('não respondeu')
  answer(late)
  await store.put(rec('b', 2))
  expect([stored(), idb.opens]).toEqual([[['original', 'b', 2]], 1])
})
