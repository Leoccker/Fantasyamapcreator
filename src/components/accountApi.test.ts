import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MapDoc } from '../core/mapDoc'
import { accountApi, readLink, writeLink } from './accountApi'

const doc: MapDoc = { format: 1, activeId: 'map-a', maps: [] }
const reply = (body: string | null, init?: ResponseInit) => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(body, init))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())

describe('accountApi', () => {
  it('save manda gzip, dono, revisão e referrer que mantém o Origin', async () => {
    const fetch = reply('{"rev":4}')
    expect(await accountApi.save('ana', 'map-a', doc, 3)).toEqual({ rev: 4 })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/maps/map-a')
    expect(init).toMatchObject({ method: 'PUT', credentials: 'same-origin', referrerPolicy: 'same-origin', signal: expect.any(AbortSignal) })
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'X-User': 'ana', 'X-Base-Rev': '3' })
    expect(JSON.parse(gunzipSync(await (init.body as Blob).arrayBuffer()).toString())).toEqual(doc)
  })

  it('load lê a revisão do cabeçalho', async () => {
    reply(JSON.stringify(doc), { headers: { 'X-Rev': '7' } })
    expect(await accountApi.load('ana', 'map-a')).toEqual({ doc, rev: 7 })
  })

  it('/api/me que não é da API: contas desligadas; servidor fora: offline', async () => {
    reply('<!doctype html>')
    expect(await accountApi.me()).toMatchObject({ enabled: false, user: null })
    reply('', { status: 502 })
    await expect(accountApi.me()).rejects.toMatchObject({ code: 'offline' })
  })

  it.each([
    [409, '{"ok":false,"code":"conflict","error":"Mudou."}', 'conflict'],
    [404, '<html>', 'error'], // sem código não é "excluído"
    [413, '', 'too_large'],
    [429, '', 'busy'],
    [503, '{"ok":false,"code":"busy","error":"x"}', 'busy'],
    [502, '<html>', 'offline'],
    [200, '<html>', 'offline'], // nunca tomar o index.html por confirmação
    [200, '{}', 'offline'],
  ])('save com %i %s: %s', async (status, body, code) => {
    reply(body, { status })
    await expect(accountApi.save('ana', 'map-a', doc, 1)).rejects.toMatchObject({ code })
  })

  it('rede fora: offline', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('failed')))
    await expect(accountApi.list('ana')).rejects.toMatchObject({ code: 'offline' })
  })
})

it('o vínculo é o da aba, até quando ela não tem nenhum', () => {
  const kv = () => {
    const data = new Map<string, string>()
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }
  }
  const stub = (sessionStorage: object, localStorage: object) => {
    for (const [k, v] of Object.entries({ sessionStorage, localStorage, window: { sessionStorage, localStorage } })) vi.stubGlobal(k, v)
  }
  const [shared, tab1, tab2] = [kv(), kv(), kv()]
  const link = { userId: 'ana', itemId: 'map-a' }
  stub(tab1, shared)
  writeLink(null)
  stub(tab2, shared)
  writeLink(link)
  expect(readLink()).toEqual(link)
  stub(kv(), shared)
  expect(readLink()).toEqual(link) // aba nova
  stub(tab1, shared)
  expect(readLink()).toBeNull()
  shared.setItem('fmc.account.link', '{"userId":1}')
  stub(kv(), shared)
  expect(readLink()).toBeNull()
})
