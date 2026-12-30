// O serviço de contas por HTTP: login, dono de cada mapa, revisões, limites, banco e o bundle de verdade.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import zlib from 'node:zlib'
import { build } from 'rolldown'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generate } from '../core/generate'
import { createHistory } from '../core/history'
import { MAX_DOC_MAPS, toMapDoc, type MapDoc } from '../core/mapDoc'
import { createSubmapTree } from '../core/submapTree'
import type { World } from '../core/world'
import { MAX_LINKS_PER_DAY, normalizeEmail, resendMailer } from './auth'
import { MAX_MAPS, openDb, sha256 } from './db'
import { configFromEnv, createAccountsApp, DOWNLOAD_MS, MAX_GZIP, packMap, type AccountsConfig } from './server'

const ORIGIN = 'https://fablemap.test'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const cleanup: (() => unknown)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-accounts-'))
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const world = generate({ seed: 'conta', width: 1000, height: 625, continents: 1, waterPct: 45, cellCount: 1000, kingdoms: 1 })
const docOf = (w: World = world) => toMapDoc(createSubmapTree(w, true, createHistory(), 'map-root'))
const titled = (title: string) => docOf({ ...world, settings: { ...world.settings, title } })
const gz = (doc: unknown) => zlib.gzipSync(JSON.stringify(doc))

type Claims = Record<string, unknown>

/** Serviço numa porta livre, com relógio, e-mail e Google falsos. */
async function start(overrides: Partial<AccountsConfig> = {}, pack?: typeof packMap, backup?: (db: { backup: () => Promise<void> }) => Promise<void>) {
  const clock = { t: Date.UTC(2026, 0, 10, 12) }
  const mails: { email: string; link: string }[] = []
  const google = { claims: {} as Claims, requests: [] as URLSearchParams[], status: 200 }
  const dir = tempDir()
  const cfg: AccountsConfig = {
    port: 0,
    publicUrl: ORIGIN,
    stateDir: dir,
    google: { id: 'client-id', secret: 'client-secret' },
    sendLink: async (email, link) => void mails.push({ email, link }),
    ...overrides,
  }
  const fakeFetch = (async (_url: unknown, init: RequestInit) => {
    google.requests.push(init.body as URLSearchParams)
    const id_token = `h.${Buffer.from(JSON.stringify(google.claims)).toString('base64url')}.s`
    return new Response(JSON.stringify({ id_token }), { status: google.status })
  }) as typeof fetch
  const app = createAccountsApp(cfg, { now: () => clock.t, fetch: fakeFetch, pack, backup })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  cleanup.push(async () => {
    app.server.closeAllConnections()
    await app.drain(1000)
  })
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  return { app, base, clock, dir, google, mails }
}
type Service = Awaited<ReturnType<typeof start>>

let nextIp = 1
/** Um navegador: guarda cookies e manda Origin e X-User como o editor. */
function browser({ base, clock, google, mails }: Pick<Service, 'base' | 'clock' | 'google' | 'mails'>, origin = ORIGIN) {
  const cookies = new Map<string, string>()
  const ip = `198.51.100.${nextIp++}`
  const b = {
    id: '',
    cookies,
    async call(method: string, url: string, headers: Record<string, string | undefined> = {}, body?: BodyInit) {
      const all: Record<string, string | undefined> = {
        'x-forwarded-for': ip,
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(method === 'GET' ? {} : { origin }),
        ...(b.id ? { 'x-user': b.id } : {}),
        ...headers,
      }
      const res = await fetch(base + url, {
        method,
        body,
        redirect: 'manual',
        headers: Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined),
      })
      for (const c of res.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!
        if (value) cookies.set(name, value)
        else cookies.delete(name)
      }
      return res
    },
    me: async () => (await b.call('GET', '/api/me')).json(),
    askLink: (email: string, headers = {}) =>
      b.call('POST', '/api/auth/email', { 'content-type': 'application/json', ...headers }, JSON.stringify({ email })),
    confirm: (token: string, headers = {}) =>
      b.call('POST', '/api/auth/email/confirm', { 'content-type': 'application/x-www-form-urlencoded', ...headers }, new URLSearchParams({ token }).toString()),
    async login(email: string) {
      expect((await b.askLink(email)).status).toBe(202)
      expect((await b.confirm(tokenOf(mails.at(-1)!.link))).status).toBe(200)
      b.id = (await b.me()).user.id
      return b
    },
    /** Vai ao Google e volta; `patch` estraga as claims, `state` o estado. */
    async googleLogin(patch: Claims = {}, state?: string) {
      const to = new URL((await b.call('GET', '/api/auth/google')).headers.get('location')!)
      google.claims = {
        iss: 'https://accounts.google.com',
        aud: 'client-id',
        exp: clock.t / 1000 + 3600,
        nonce: to.searchParams.get('nonce'),
        sub: 'sub-1',
        email: 'ana@gmail.com',
        email_verified: true,
        ...patch,
      }
      const res = await b.call('GET', `/api/auth/google/callback?code=c0de&state=${state ?? to.searchParams.get('state')}`)
      return { to, status: res.status, html: await res.text() }
    },
    put: (id: string, baseRev: number, body: unknown, headers = {}) =>
      b.call(
        'PUT',
        `/api/maps/${id}`,
        { 'content-type': 'application/json', 'content-encoding': 'gzip', 'x-base-rev': String(baseRev), ...headers },
        (Buffer.isBuffer(body) ? body : gz(body)) as unknown as BodyInit,
      ),
    list: async () => (await b.call('GET', '/api/maps')).json(),
  }
  return b
}

const tokenOf = (link: string) => new URL(link).searchParams.get('token')!
/** Status e código de uma recusa. */
const refusal = async (res: Response | Promise<Response>) => {
  const r = await res
  const body = await r.json()
  expect(body).toMatchObject({ ok: false, error: expect.any(String) })
  return [r.status, body.code]
}

describe('contas desligadas', () => {
  const off = { enabled: false, google: false, email: false, user: null }

  it.each([
    ['sem pasta de estado', { stateDir: null }],
    ['sem método de login', { google: null, sendLink: null }],
  ])('%s, sobe e responde enabled:false', async (_name, cfg) => {
    const b = browser(await start(cfg))
    expect(await b.me()).toEqual(off)
    expect(await refusal(b.call('GET', '/api/maps'))).toEqual([503, 'error'])
  })

  it('não apaga nem recria um banco que não abre', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'accounts.db')
    const junk = 'isto não é um banco SQLite. '.repeat(200)
    fs.writeFileSync(file, junk)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await browser(await start({ stateDir: dir })).me()).toEqual(off)
    expect(fs.readFileSync(file, 'utf8')).toBe(junk)
    expect(errors).toHaveBeenCalledOnce()
  })

  it('lê os segredos dos arquivos e só aceita o e-mail no terminal em localhost', () => {
    const dir = tempDir()
    const env = { CREDENTIALS_DIRECTORY: dir, STATE_DIRECTORY: '/x' }
    fs.writeFileSync(path.join(dir, 'google_client_id'), 'id\n')
    fs.writeFileSync(path.join(dir, 'google_client_secret'), '')
    expect(configFromEnv(env)).toMatchObject({ publicUrl: 'https://fablemap.app', port: 8788, stateDir: '/x', google: null, sendLink: null })
    fs.writeFileSync(path.join(dir, 'google_client_secret'), 'segredo\n')
    fs.writeFileSync(path.join(dir, 'resend_api_key'), 'chave\n')
    expect(configFromEnv(env)).toMatchObject({ google: { id: 'id', secret: 'segredo' }, sendLink: expect.any(Function) })
    expect(configFromEnv({ FABLEMAP_DEV_MAIL: 'console' }).sendLink).toBeNull()
    expect(configFromEnv({ FABLEMAP_DEV_MAIL: 'console', FABLEMAP_PUBLIC_URL: 'http://localhost.evil.test' }).sendLink).toBeNull()
    expect(configFromEnv({ FABLEMAP_DEV_MAIL: 'console', FABLEMAP_PUBLIC_URL: 'http://localhost:5173/' })).toMatchObject({
      publicUrl: 'http://localhost:5173',
      sendLink: expect.any(Function),
    })
  })
})

describe('link por e-mail', () => {
  it('mostra o e-mail sem gastar o link, entra uma vez só e guarda apenas hashes', async () => {
    const s = await start()
    const b = browser(s)
    expect(await b.me()).toEqual({ enabled: true, google: true, email: true, user: null })
    expect((await b.askLink("  O'Brien&co@Exemplo.TEST ")).status).toBe(202)
    const [{ email, link }] = s.mails
    expect(email).toBe("o'brien&co@exemplo.test")
    expect(link.startsWith(`${ORIGIN}/api/auth/email/confirm?token=`)).toBe(true)

    for (let i = 0; i < 2; i++) {
      const page = await b.call('GET', link.slice(ORIGIN.length))
      const html = await page.text()
      expect(page.status).toBe(200)
      expect(html).toContain('<strong>o&#39;brien&amp;co@exemplo.test</strong>')
      expect(html).toContain('<meta name="referrer" content="same-origin">')
      expect(page.headers.get('referrer-policy')).toBe('same-origin')
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")
      expect(page.headers.get('cache-control')).toBe('no-store')
      expect(page.headers.getSetCookie()).toEqual([])
    }

    const res = await b.confirm(tokenOf(link))
    const entered = await res.text()
    expect(entered).toContain('Você entrou')
    expect(entered).toContain('Volte à aba do editor.')
    expect(entered).toContain('Fechou a aba? <a href="/">Abrir o editor</a>.')
    expect(res.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-fm_session=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/),
    ])
    expect((await b.me()).user.email).toBe(email)

    const again = await browser(s).confirm(tokenOf(link))
    expect([again.status, again.headers.getSetCookie()]).toEqual([400, []])
    expect((await b.call('GET', link.slice(ORIGIN.length))).status).toBe(400)

    const files = fs.readdirSync(s.dir).filter((n) => n.startsWith('accounts.db')).map((n) => fs.readFileSync(path.join(s.dir, n), 'latin1')).join()
    expect(files).toContain(email)
    expect(files).not.toContain(tokenOf(link))
    expect(files).not.toContain(b.cookies.get('__Host-fm_session'))
  })

  it('recusa o link vencido e um token inventado, sem repetir HTML de quem pediu', async () => {
    const s = await start()
    const b = browser(s)
    await b.askLink('ana@exemplo.test')
    s.clock.t += 15 * MINUTE
    expect((await b.call('GET', `/api/auth/email/confirm?token=${tokenOf(s.mails[0].link)}`)).status).toBe(400)
    expect((await b.confirm(tokenOf(s.mails[0].link))).status).toBe(400)
    const res = await b.confirm('<script>')
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain('<script>')
  })

  it.each(['', 'ana', 'ana@exemplo', 'a na@exemplo.test', 'Ana <ana@exemplo.test>', 'a@b.test,c@d.test', '\u212Aelvin@exemplo.test', null, ['a@b.test'], `${'a'.repeat(250)}@b.test`])(
    'não aceita %j como e-mail',
    (raw) => expect(normalizeEmail(raw)).toBeNull(),
  )

  it('limita pedidos por endereço (calado), por IP e por dia', async () => {
    const s = await start()
    for (let i = 0; i < 4; i++) expect((await browser(s).askLink('ana@exemplo.test')).status).toBe(202)
    expect(s.mails).toHaveLength(3)
    s.clock.t += 61 * MINUTE
    const b = browser(s)
    expect((await b.askLink('ana@exemplo.test')).status).toBe(202)
    expect(s.mails).toHaveLength(4)

    for (let i = 0; i < 4; i++) await b.askLink(`p${i}@exemplo.test`)
    expect(await refusal(b.askLink('p5@exemplo.test'))).toEqual([429, 'busy'])
    s.clock.t += 11 * MINUTE
    expect((await b.askLink('p5@exemplo.test')).status).toBe(202)

    for (let i = s.mails.length; i < MAX_LINKS_PER_DAY; i++) await browser(s).askLink(`d${i}@exemplo.test`)
    expect(await refusal(browser(s).askLink('fim@exemplo.test'))).toEqual([503, 'mail'])
    s.clock.t += DAY
    expect((await browser(s).askLink('fim@exemplo.test')).status).toBe(202)
  })

  it('um IP sozinho não gasta os links do dia de todos', async () => {
    const s = await start()
    const b = browser(s)
    for (let i = 0; i < 15; i++) {
      if (i % 5 === 0) s.clock.t += 11 * MINUTE
      expect((await b.askLink(`p${i}@exemplo.test`)).status).toBe(202)
    }
    s.clock.t += 11 * MINUTE
    expect(await refusal(b.askLink('mais@exemplo.test'))).toEqual([429, 'busy'])
    expect((await browser(s).askLink('outro@exemplo.test')).status).toBe(202)
  })

  it('manda pelo Resend e não registra endereço, link nem resposta quando falha', async () => {
    const requests: RequestInit[] = []
    let status = 200
    const sendLink = resendMailer('chave', 'Fablemap <entrar@mail.test>', (async (_url: unknown, init: RequestInit) => {
      requests.push(init)
      return new Response('{"message":"ana@exemplo.test inválido"}', { status })
    }) as typeof fetch)
    const s = await start({ sendLink })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await browser(s).askLink('ana@exemplo.test')).status).toBe(202)
    expect(JSON.parse(requests[0].body as string)).toMatchObject({ to: ['ana@exemplo.test'], text: expect.stringContaining('/api/auth/email/confirm?token=') })
    status = 422
    for (let i = 0; i < 4; i++) expect(await refusal(browser(s).askLink('ana@exemplo.test'))).toEqual([502, 'mail']) // a falha não gasta o limite do endereço
    s.google.status = 400
    expect((await browser(s).googleLogin()).status).toBe(502)
    expect(errors.mock.calls.flat()).toEqual([
      ...Array(4).fill('[fablemap-accounts] envio do link: Resend respondeu 422'),
      '[fablemap-accounts] login com Google: token do Google respondeu 400',
    ])
  })

  it('em http://localhost usa cookie sem Secure e sem o prefixo', async () => {
    const s = await start({ publicUrl: 'http://localhost:5173' })
    const b = await browser(s, 'http://localhost:5173').login('ana@exemplo.test')
    expect([...b.cookies.keys()]).toEqual(['fm_session'])
  })
})

describe('Google', () => {
  it('usa PKCE, state e nonce, e reconhece a conta pelo sub', async () => {
    const s = await start()
    const b = browser(s)
    const { to, status, html } = await b.googleLogin()
    expect([status, html.includes('Você entrou')]).toEqual([200, true])
    expect(to.origin + to.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: 'client-id',
      redirect_uri: `${ORIGIN}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email',
      code_challenge_method: 'S256',
    })
    const sent = Object.fromEntries(s.google.requests[0])
    expect(sent).toMatchObject({ grant_type: 'authorization_code', code: 'c0de', client_secret: 'client-secret' })
    expect(sha256(sent.code_verifier).toString('base64url')).toBe(to.searchParams.get('code_challenge'))
    expect([...b.cookies.keys()]).toEqual(['__Host-fm_session']) // o cookie do fluxo foi apagado

    const { user } = await b.me()
    const other = browser(s)
    await other.googleLogin({ email: 'novo@exemplo.test', email_verified: false }) // o e-mail mudou no Google
    expect((await other.me()).user).toEqual(user)
  })

  it('não troca o código com state errado, sem cookie ou depois de cancelado', async () => {
    const s = await start()
    expect((await browser(s).googleLogin({}, 'outro')).status).toBe(400)
    const b = browser(s)
    expect((await b.call('GET', '/api/auth/google/callback?code=c&state=')).status).toBe(400)
    await b.call('GET', '/api/auth/google')
    expect((await b.call('GET', '/api/auth/google/callback?error=access_denied')).status).toBe(400)
    expect(s.google.requests).toEqual([])
    expect((await b.me()).user).toBeNull()
  })

  it.each<[string, Claims]>([
    ['iss', { iss: 'https://evil.test' }],
    ['aud', { aud: 'outro' }],
    ['azp', { azp: 'outro' }],
    ['exp', { exp: 1 }],
    ['nonce', { nonce: 'outro' }],
    ['sub', { sub: undefined }],
  ])('recusa %s errado', async (_name, patch) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = browser(await start())
    expect((await b.googleLogin(patch)).status).toBe(502)
    expect((await b.me()).user).toBeNull()
  })

  it('só confia no e-mail verificado de @gmail.com ou do Workspace', async () => {
    const s = await start()
    for (const patch of [{ email_verified: false }, { email: 'bia@exemplo.test' }, { email: undefined }]) {
      const b = browser(s)
      expect((await b.googleLogin(patch)).status).toBe(403)
      expect((await b.me()).user).toBeNull()
    }
    const bia = await browser(s).login('bia@exemplo.test')
    expect((await browser(s).googleLogin({ email: 'bia@exemplo.test' })).status).toBe(403)
    const linked = browser(s)
    expect((await linked.googleLogin({ email: 'Bia@exemplo.test', hd: 'exemplo.test', email_verified: 'true' })).status).toBe(200)
    expect((await linked.me()).user.id).toBe(bia.id)
    expect((await browser(s).googleLogin({ sub: 'sub-2', email: 'bia@exemplo.test', hd: 'exemplo.test' })).status).toBe(403)
  })
})

describe('sessão', () => {
  it('renova no máximo uma vez por dia, para nos 180 dias e acaba ao sair', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    const renewed = async () => (await b.call('GET', '/api/me')).headers.getSetCookie().length
    s.clock.t += DAY - MINUTE
    expect(await renewed()).toBe(0)
    s.clock.t += MINUTE
    expect([await renewed(), await renewed()]).toEqual([1, 0])
    for (let day = 1; day < 179; day += 20) {
      s.clock.t += 20 * DAY
      if (day < 161) expect((await b.me()).user?.id).toBe(b.id)
    }
    expect((await b.me()).user).toBeNull()

    await b.login('ana@exemplo.test')
    const old = new Map(b.cookies)
    expect((await b.call('POST', '/api/auth/logout', { 'content-type': 'application/json' }, '{}')).status).toBe(204)
    expect(b.cookies.size).toBe(0)
    old.forEach((v, k) => b.cookies.set(k, v))
    expect((await b.me()).user).toBeNull()
  })

  it('entrar de novo encerra a sessão anterior do navegador', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    const old = b.cookies.get('__Host-fm_session')!
    await b.login('bia@exemplo.test')
    b.cookies.set('__Host-fm_session', old)
    expect((await b.me()).user).toBeNull()
  })

  it('exige a origem do site em toda mudança', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    await b.put('map-a', 0, docOf())
    await b.askLink('bia@exemplo.test')
    for (const origin of [undefined, 'null', 'https://evil.test', `${ORIGIN}.evil.test`]) {
      expect(await refusal(b.askLink('x@exemplo.test', { origin }))).toEqual([403, 'origin'])
      expect((await b.confirm(tokenOf(s.mails.at(-1)!.link), { origin })).status).toBe(403)
      expect(await refusal(b.put('map-a', 1, titled('X'), { origin }))).toEqual([403, 'origin'])
      for (const [method, url] of [['POST', '/api/auth/logout'], ['DELETE', '/api/maps/map-a'], ['DELETE', '/api/account']]) {
        expect(await refusal(b.call(method, url, { origin }))).toEqual([403, 'origin'])
      }
    }
    expect((await b.list()).maps).toMatchObject([{ id: 'map-a', rev: 1 }])
    expect(s.mails).toHaveLength(2)
    expect(await refusal(b.askLink('x@exemplo.test', { 'content-type': 'text/plain' }))).toEqual([415, 'invalid'])
  })
})

describe('mapas', () => {
  it('cada conta só vê, grava e apaga os seus', async () => {
    const s = await start()
    const ana = await browser(s).login('ana@exemplo.test')
    const bia = await browser(s).login('bia@exemplo.test')
    const nobody = browser(s)
    expect((await ana.put('map-a', 0, titled('Da Ana'))).status).toBe(200)

    expect((await bia.list()).maps).toEqual([])
    expect(await refusal(bia.call('GET', '/api/maps/map-a'))).toEqual([404, 'deleted'])
    expect(await refusal(bia.put('map-a', 1, titled('Da Bia')))).toEqual([404, 'deleted'])
    expect((await bia.put('map-a', 0, titled('Da Bia'))).status).toBe(200) // mesmo id, outra conta
    expect((await bia.call('DELETE', '/api/maps/map-a')).status).toBe(204)

    for (const call of [
      nobody.call('GET', '/api/maps'),
      nobody.call('GET', '/api/maps/map-a'),
      nobody.put('map-a', 1, docOf()),
      nobody.call('DELETE', '/api/maps/map-a'),
      nobody.call('DELETE', '/api/account'),
    ]) expect(await refusal(call)).toEqual([401, 'session'])

    // o cookie é da Bia, mas a aba ainda mostra a conta da Ana
    for (const id of [ana.id, undefined]) {
      const x = { 'x-user': id }
      expect(await refusal(bia.call('GET', '/api/maps', x))).toEqual([401, 'other_user'])
      expect(await refusal(bia.call('GET', '/api/maps/map-a', x))).toEqual([401, 'other_user'])
      expect(await refusal(bia.put('map-a', 0, docOf(), x))).toEqual([401, 'other_user'])
      expect(await refusal(bia.call('DELETE', '/api/maps/map-a', x))).toEqual([401, 'other_user'])
      expect(await refusal(bia.call('DELETE', '/api/account', x))).toEqual([401, 'other_user'])
    }
    expect((await ana.list()).maps).toMatchObject([{ id: 'map-a', name: 'Da Ana', rev: 1 }])
  })

  it('grava com revisão, devolve o mesmo documento e nunca sobrescreve uma base velha', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    const rev = async (id: string, base: number, doc: unknown) => (await (await b.put(id, base, doc)).json()).rev
    expect(await rev('map-a', 0, titled('Um'))).toBe(1)
    s.clock.t += MINUTE
    expect(await rev('map-a', 1, titled('Dois'))).toBe(2)

    const res = await b.call('GET', '/api/maps/map-a')
    expect([res.headers.get('x-rev'), res.headers.get('content-encoding')]).toEqual(['2', 'gzip'])
    expect(await res.json()).toEqual(JSON.parse(JSON.stringify(titled('Dois'))))

    // resposta perdida: o mesmo conteúdo com base velha e chaves noutra ordem não é conflito
    const reordered = titled('Dois')
    reordered.maps[0].world = Object.fromEntries(Object.entries(reordered.maps[0].world as object).reverse())
    expect(await rev('map-a', 0, reordered)).toBe(2)
    expect(await rev('map-a', 1, titled('Dois'))).toBe(2)

    for (const base of [0, 1, 3]) expect(await refusal(b.put('map-a', base, titled('Três')))).toEqual([409, 'conflict'])
    expect(await refusal(b.put('map-b', 1, titled('Três')))).toEqual([404, 'deleted'])
    expect(await b.list()).toEqual({
      maps: [{ id: 'map-a', name: 'Dois', submaps: 0, rev: 2, bytes: expect.any(Number), updatedAt: s.clock.t }],
      maxMaps: 50,
    })

    for (let i = 0; i < 2; i++) expect((await b.call('DELETE', '/api/maps/map-a')).status).toBe(204)
    expect(await refusal(b.put('map-a', 2, titled('Três')))).toEqual([404, 'deleted'])
  })

  it('para nos 50 mapas e nas cotas de espaço, mas ainda deixa salvar os que já existem', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    expect((await b.put('map-a', 0, docOf())).status).toBe(200)
    const raw = new DatabaseSync(path.join(s.dir, 'accounts.db'))
    cleanup.push(() => raw.close())
    const copy = raw.prepare('INSERT INTO maps SELECT user_id, ?, name, submaps, rev, sha, bytes, created_at, updated_at, data FROM maps WHERE id = ?')
    for (let i = 1; i < MAX_MAPS; i++) copy.run(`map-n${i}`, 'map-a')
    expect(await refusal(b.put('map-b', 0, titled('Outro')))).toEqual([409, 'full'])
    expect((await b.put('map-a', 1, titled('Outro'))).status).toBe(200)

    await b.call('DELETE', '/api/maps/map-n1')
    raw.prepare('UPDATE maps SET bytes = ? WHERE id = ?').run(50 * 1024 * 1024, 'map-n2')
    expect(await refusal(b.put('map-b', 0, titled('Outro')))).toEqual([409, 'full'])
    await b.call('DELETE', '/api/maps/map-n2')
    expect((await b.put('map-b', 0, titled('Outro'))).status).toBe(200)
  })

  it('recusa corpo grande, bomba de gzip, listas demais e o que não é mapa', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    expect(await refusal(b.put('map-a', 0, Buffer.alloc(MAX_GZIP + 1)))).toEqual([413, 'too_large'])
    expect(await refusal(b.put('map-a', 0, zlib.gzipSync(Buffer.alloc(200 * 1024 * 1024))))).toEqual([413, 'too_large'])
    expect(await refusal(b.put('map-a', 0, zlib.gzipSync('['.repeat(8_000_000))))).toEqual([413, 'too_large'])
    const spoiled = docOf() as MapDoc
    spoiled.maps[0].id = '__proto__'
    for (const body of [Buffer.from('{}'), gz('{'), gz({}), gz(spoiled), zlib.gzipSync('{"a')]) {
      expect(await refusal(b.put('map-a', 0, body))).toEqual([422, 'invalid'])
    }
    expect(await refusal(b.put('map-a', 0, docOf(), { 'content-type': 'text/plain' }))).toEqual([415, 'invalid'])
    expect(await refusal(b.put('map-a', 0, docOf(), { 'content-encoding': undefined }))).toEqual([415, 'invalid'])
    expect(await refusal(b.put('map-a', 0, docOf(), { 'x-base-rev': '-1' }))).toEqual([400, 'invalid'])
    for (const id of ['mapa', 'map-A', 'map-', `map-${'a'.repeat(33)}`, 'map-a%2f..']) expect(await refusal(b.put(id, 0, docOf()))).toEqual([404, 'error'])
    expect((await b.list()).maps).toEqual([])
  })

  it('limita os downloads abertos e corta quem não lê a resposta', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    const bia = await browser(s).login('bia@exemplo.test')
    for (const x of [b, bia]) expect((await x.put('map-a', 0, docOf())).status).toBe(200)
    const raw = new DatabaseSync(path.join(s.dir, 'accounts.db'))
    cleanup.push(() => raw.close())
    raw.prepare('UPDATE maps SET data = ? WHERE user_id = ?').run(Buffer.alloc(32 * 1024 * 1024), b.id) // não cabe nos buffers do sistema

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cleanup.push(() => vi.useRealTimers())
    const closed = [1, 2, 3, 4].map((i) => {
      const socket = net.connect(Number(new URL(s.base).port), '127.0.0.1').pause()
      const cookie = [...b.cookies].map(([k, v]) => `${k}=${v}`).join()
      socket.write(`GET /api/maps/map-a HTTP/1.1\r\nhost: x\r\nx-forwarded-for: 192.0.2.${i}\r\ncookie: ${cookie}\r\nx-user: ${b.id}\r\n\r\n`)
      return { socket, done: once(socket, 'readable') }
    })
    await Promise.all(closed.map((c) => c.done)) // a resposta começou a chegar
    expect(await refusal(b.call('GET', '/api/maps/map-a'))).toEqual([503, 'busy'])
    expect((await bia.call('GET', '/api/maps/map-a')).status).toBe(200) // o teto é por conta

    vi.advanceTimersByTime(DOWNLOAD_MS)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await refusal(b.call('GET', '/api/maps/map-z'))).toEqual([404, 'deleted']))
    for (const { socket } of closed) socket.destroy()
  })

  it('confere a sessão de novo ao gravar: a conta pode ter sido excluída durante o envio', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const s = await start({}, async (body) => (await gate, packMap(body)))
    const b = await browser(s).login('ana@exemplo.test')
    const saving = [1, 2, 3, 4].map((i) => b.put(`map-${i}`, 0, docOf()))
    await vi.waitFor(async () => expect(await refusal(b.put('map-5', 0, docOf()))).toEqual([503, 'busy'])) // quatro por vez
    expect((await b.call('DELETE', '/api/account')).status).toBe(204)
    release()
    for (const res of saving) expect(await refusal(res)).toEqual([401, 'session'])
    expect((await (await b.login('ana@exemplo.test')).list()).maps).toEqual([])
  })

  it('limita gravações por conta e requisições por IP', async () => {
    const s = await start()
    const b = await browser(s).login('ana@exemplo.test')
    for (let i = 0; i < 30; i++) expect((await b.put('map-a', i, titled(`t${i}`))).status).toBe(200)
    const res = await b.put('map-a', 30, titled('fim'))
    expect(res.headers.get('retry-after')).toBe('30')
    expect(await refusal(res)).toEqual([429, 'busy'])
    s.clock.t += MINUTE
    expect((await b.put('map-a', 30, titled('fim'))).status).toBe(200)

    const flood = browser(s)
    for (let i = 0; i < 120; i++) expect((await flood.call('GET', '/api/me')).status).toBe(200)
    expect(await refusal(flood.call('GET', '/api/me'))).toEqual([429, 'busy'])
    expect((await b.call('GET', '/api/me')).status).toBe(200)
  })

  it('excluir a conta apaga tudo do disco e não devolve o teto diário de e-mails', async () => {
    const s = await start()
    const ana = await browser(s).login('ana@exemplo.test')
    const other = await browser(s).login('ana@exemplo.test') // segundo aparelho
    const bia = await browser(s).login('bia@exemplo.test')
    await ana.put('map-a', 0, titled('Segredo da Ana'))
    await bia.put('map-b', 0, titled('Da Bia'))
    expect((await ana.call('DELETE', '/api/account')).status).toBe(204)
    expect(ana.cookies.size).toBe(0)
    expect((await other.me()).user).toBeNull()
    expect((await bia.list()).maps).toHaveLength(1)

    const raw = new DatabaseSync(path.join(s.dir, 'accounts.db'))
    cleanup.push(() => raw.close())
    const count = (table: string) => raw.prepare(`SELECT count(*) n FROM ${table}`).get()!.n
    expect(['users', 'sessions', 'maps', 'login_tokens'].map(count)).toEqual([1, 1, 1, 3])
    const files = fs.readdirSync(s.dir).filter((n) => n.startsWith('accounts.db')).map((n) => fs.readFileSync(path.join(s.dir, n), 'latin1')).join()
    expect(files).toContain('bia@exemplo.test')
    expect(files).not.toMatch(/ana@exemplo\.test|Segredo da Ana/)
  })
})

describe('banco', () => {
  it('aceita um esquema mais novo e volta a abrir o que já tinha', () => {
    const dir = tempDir()
    const first = openDb(dir)
    const { id } = first.createUser('ana@exemplo.test', null)
    first.close()
    const raw = new DatabaseSync(path.join(dir, 'accounts.db'))
    for (const table of ['users', 'sessions', 'login_tokens', 'maps']) raw.exec(`ALTER TABLE ${table} ADD COLUMN futuro TEXT`)
    raw.exec('PRAGMA user_version=7')
    raw.close()
    const db = openDb(dir)
    expect(db.userByEmail('ana@exemplo.test')).toMatchObject({ id })
    const bia = db.createUser('bia@exemplo.test', null)
    const token = db.startSession(bia.id)
    db.createLink(bia.email)
    expect(db.putMap(token, bia.id, 'map-a', 0, { name: 'A', submaps: 0, sha: sha256('a'), data: Buffer.from('a') })).toBe(1)
    db.close()
    const after = new DatabaseSync(path.join(dir, 'accounts.db'))
    expect(after.prepare('PRAGMA user_version').get()).toEqual({ user_version: 7 })
    after.close()
  })

  it('cheio, recusa mapa novo ou maior, mas salva a edição que não aumenta', () => {
    const db = openDb(tempDir(), Date.now, 200_000)
    const ana = db.createUser('ana@exemplo.test', null)
    const token = db.startSession(ana.id)
    const put = (id: string, rev: number, size: number) =>
      db.putMap(token, ana.id, id, rev, { name: id, submaps: 0, sha: sha256(`${id}${rev}`), data: Buffer.alloc(size, rev + 1) })
    expect(put('map-a', 0, 100_000)).toBe(1)
    expect(() => put('map-b', 0, 100_000)).toThrow('sem espaço')
    expect(() => put('map-a', 1, 200_000)).toThrow('sem espaço')
    expect(put('map-a', 1, 100_000)).toBe(2)
    db.close()
  })

  it('faz uma cópia por dia que abre sozinha, guarda 7 e limpa o que venceu', async () => {
    const s = await start()
    await browser(s).login('ana@exemplo.test')
    const backups = path.join(s.dir, 'backups')
    fs.writeFileSync(path.join(backups, '2026-01-01.db.tmp'), 'cópia interrompida noutro dia')
    for (let day = 0; day < 9; day++) {
      await s.app.sweep()
      await s.app.sweep()
      s.clock.t += DAY
    }
    expect(fs.readdirSync(backups)).toEqual(['12', '13', '14', '15', '16', '17', '18'].map((d) => `2026-01-${d}.db`))

    const restored = tempDir()
    fs.copyFileSync(path.join(backups, '2026-01-18.db'), path.join(restored, 'accounts.db'))
    const copy = openDb(restored, () => s.clock.t)
    expect(copy.userByEmail('ana@exemplo.test')).toBeDefined()
    copy.close()

    s.clock.t += 30 * DAY
    await s.app.sweep()
    const raw = new DatabaseSync(path.join(s.dir, 'accounts.db'))
    expect(raw.prepare('SELECT (SELECT count(*) FROM sessions) s, (SELECT count(*) FROM login_tokens) l').get()).toEqual({ s: 0, l: 0 })
    raw.close()
  })

  it('não cria um banco vazio no lugar de um que sumiu', () => {
    const dir = tempDir()
    openDb(dir).close()
    fs.renameSync(path.join(dir, 'accounts.db'), path.join(dir, 'backups', '2026-01-01.db'))
    expect(() => openDb(dir)).toThrow(/restaure/)
    expect(fs.readdirSync(dir)).toEqual(['backups'])
  })

  it('ao desligar, espera o envio em andamento antes de fechar o banco', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let packing = false
    const s = await start({}, async (body) => ((packing = true), await gate, packMap(body)))
    const b = await browser(s).login('ana@exemplo.test')
    const saving = b.put('map-a', 0, docOf())
    await vi.waitFor(() => expect(packing).toBe(true))
    let drained = false
    const draining = s.app.drain(20_000).then(() => (drained = true))
    await new Promise((r) => setTimeout(r, 200))
    expect(drained).toBe(false)
    release()
    expect((await saving).status).toBe(200)
    await draining
    const db = openDb(s.dir, () => s.clock.t)
    expect(db.listMaps(b.id)).toHaveLength(1)
    db.close()
  })

  it('ao desligar, espera o backup diário em andamento antes de fechar o banco', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let backing = false
    const s = await start({}, undefined, async (db) => {
      backing = true
      await gate
      await db.backup()
    })
    await browser(s).login('ana@exemplo.test')
    void s.app.sweep() // dispara a limpeza e o backup do dia
    await vi.waitFor(() => expect(backing).toBe(true))
    let drained = false
    const draining = s.app.drain(20_000).then(() => (drained = true))
    await new Promise((r) => setTimeout(r, 200))
    expect(drained).toBe(false) // não fecha o banco enquanto o backup corre
    release()
    await draining
    expect(fs.readdirSync(path.join(s.dir, 'backups')).some((n) => /^\d{4}-\d\d-\d\d\.db$/.test(n))).toBe(true)
  })
})

describe('bundle', () => {
  async function bundle(dir: string): Promise<string> {
    const file = path.join(dir, 'accounts.mjs')
    await build({ input: 'src/accounts/server.ts', platform: 'node', output: { file, format: 'esm' }, logLevel: 'silent' })
    return file
  }

  it('com um banco que não abre, registra o motivo e sai com código 1 sem tocar no arquivo', async () => {
    const dir = tempDir()
    const db = path.join(dir, 'accounts.db')
    const junk = 'isto não é um banco SQLite. '.repeat(200)
    fs.writeFileSync(db, junk)
    const child = spawn(process.execPath, [await bundle(dir)], {
      env: { STATE_DIRECTORY: dir, FABLEMAP_PUBLIC_URL: 'http://localhost:1', FABLEMAP_DEV_MAIL: 'console' },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (d) => (stderr += d))
    expect(await once(child, 'close')).toEqual([1, null])
    expect(stderr).toContain('banco não abriu')
    expect(fs.readFileSync(db, 'utf8')).toBe(junk)
  })

  it('entra, grava o maior documento sem parar de responder, sobrevive a um que esgota a memória e encerra', async () => {
    const dir = tempDir()
    const file = await bundle(dir)
    const port = 20_000 + (process.pid % 20_000)
    const base = `http://localhost:${port}`
    const child = spawn(process.execPath, [file], {
      env: { PATH: process.env.PATH, STATE_DIRECTORY: path.join(dir, 'state'), FABLEMAP_PUBLIC_URL: base, FABLEMAP_DEV_MAIL: 'console', FABLEMAP_ACCOUNTS_PORT: String(port) },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    cleanup.push(() => child.kill('SIGKILL'))
    let stderr = ''
    child.stderr.on('data', (d) => (stderr += d))
    await vi.waitFor(() => expect(stderr).toContain('ouvindo'), 10_000)

    const none = { claims: {}, requests: [], status: 200 }
    const b = browser({ base: `http://127.0.0.1:${port}`, clock: { t: 0 }, google: none, mails: [] }, base)
    expect((await b.askLink('ana@exemplo.test')).status).toBe(202)
    await b.confirm(tokenOf(/link de acesso: (\S+)/.exec(stderr)![1]))
    b.id = (await b.me()).user.id

    // 50 mapas com milhares de marcadores: perto dos 16 MB de JSON
    const markers = Array.from({ length: 4000 }, (_, i) => ({ id: i + 1, kind: 'city' as const, x: i % 1000, y: 1, name: `n${i}`, notes: '' }))
    const big = docOf({ ...world, nextId: 5000, markers, labels: [], states: [], stateId: new Uint16Array(world.stateId.length) })
    const crop = { minX: 0, minY: 0, maxX: 9, maxY: 9 }
    big.maps = Array.from({ length: MAX_DOC_MAPS }, (_, i) => ({ ...big.maps[0], id: `map-${i}`, parentId: i ? 'map-0' : null, ...(i ? { crop } : {}) }))
    big.activeId = 'map-0'
    expect(JSON.stringify(big).length).toBeGreaterThan(14_000_000)
    let saved = false
    const saving = b.put('map-big', 0, big).finally(() => (saved = true))
    let slowest = 0
    while (!saved) {
      const t = performance.now()
      await b.me()
      slowest = Math.max(slowest, performance.now() - t)
      await new Promise((r) => setTimeout(r, 100))
    }
    expect((await saving).status).toBe(200)
    expect(slowest).toBeLessThan(1000) // folga para o CI
    expect((await b.list()).maps).toMatchObject([{ submaps: 49, rev: 1 }])

    const keys = `{${Array.from({ length: 1_350_000 }, (_, i) => `"${i.toString(36)}":0`).join()}}`
    expect((await refusal(b.put('map-x', 0, zlib.gzipSync(keys))))[1]).toMatch(/invalid|too_large/)
    expect((await b.me()).user.id).toBe(b.id)

    child.kill('SIGTERM')
    expect(await once(child, 'exit')).toEqual([0, null])
    expect(fs.readdirSync(path.join(dir, 'state')).sort()).toEqual(['accounts.db', 'backups']) // WAL incorporado ao fechar
    expect(stderr).not.toMatch(/warning|erro/i)
  }, 60_000)
})
