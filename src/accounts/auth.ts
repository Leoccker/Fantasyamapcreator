// Entrar na conta: Google (OpenID Connect com PKCE) ou link por e-mail. Terminam em página HTML, em outra aba que não a do editor.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccountUser } from '../core/account'
import { readBody, readJsonBody, sendJson } from '../mcp/net'
import { LINK_MS, newToken, Refusal, SESSION_MS, sha256, type AccountsDb } from './db'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const FLOW_MS = 10 * 60_000
const MAX_FORM = 4096
/** O plano grátis do Resend para em 100 por dia. */
export const MAX_LINKS_PER_DAY = 90
const MAX_LINKS_PER_ADDRESS = 3

export interface GoogleClient {
  id: string
  secret: string
}
export type SendLink = (email: string, link: string) => Promise<void>

export function resendMailer(key: string, from: string, fetchFn: typeof fetch = fetch): SendLink {
  return async (email, link) => {
    const res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'fablemap/1.0' },
      body: JSON.stringify({
        from,
        to: [email],
        subject: 'Seu link para entrar no Fablemap',
        text: `Para entrar no Fablemap, abra este link:\n\n${link}\n\nEle vale por ${LINK_MS / 60_000} minutos e só pode ser usado uma vez.\nSe não foi você que pediu, ignore esta mensagem.\n`,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    // Sem o corpo no erro: a mensagem do Resend pode citar o endereço.
    if (!res.ok) throw new Error(`Resend respondeu ${res.status}`)
  }
}

/** Aceita só ASCII, antes das minúsculas: há letras Unicode que viram ASCII em toLowerCase(). */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const email = raw.trim()
  return email.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email)
    ? email.toLowerCase()
    : null
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c])

/** `body` é HTML: todo valor passa por escapeHtml antes. */
export function sendPage(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'same-origin',
  })
  // A meta vence o `no-referrer` que o Caddy põe no site inteiro; com ele o formulário mandaria `Origin: null`.
  res.end(`<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${title} · Fablemap</title>
<style>
body { margin: 0; background: #c9b58a; color: #3b2a1a; font: 1.1rem/1.5 Georgia, 'Times New Roman', serif; }
main { max-width: 30rem; margin: 12vh auto 0; padding: 1.5rem; background: #f1e4c3; border: 2px solid; overflow-wrap: anywhere; }
h1 { margin-top: 0; }
a { color: inherit; }
button { font: inherit; padding: .5rem 1.5rem; background: #3b2a1a; color: #f1e4c3; border: 0; cursor: pointer; }
</style>
</head>
<body><main><h1>${title}</h1>
${body}
</main></body>
</html>`)
}

/** Secundário de propósito: outra aba do editor salvaria o mesmo mapa como outro item. */
export const BACK_LINK = '<p><small>Fechou a aba? <a href="/">Abrir o editor</a>.</small></p>'

export const isLocal = (publicUrl: string): boolean => /^http:\/\/localhost(:\d+)?$/.test(publicUrl)

/** Em http://localhost os cookies vão sem Secure e, por isso, sem o prefixo `__Host-`, que o exige. */
export function createCookies(publicUrl: string) {
  const dev = isLocal(publicUrl)
  const full = (name: string) => (dev ? name : `__Host-${name}`)
  return {
    read(req: IncomingMessage, name: string): string | null {
      for (const part of (req.headers.cookie ?? '').split(';')) {
        const [key, value] = part.trim().split('=', 2)
        if (key === full(name) && value) return value
      }
      return null
    },
    /** `maxMs` 0 apaga. */
    set(res: ServerResponse, name: string, value: string, maxMs: number): void {
      const age = Math.floor(maxMs / 1000)
      res.appendHeader('Set-Cookie', `${full(name)}=${value}; Path=/; HttpOnly;${dev ? '' : ' Secure;'} SameSite=Lax; Max-Age=${age}`)
    },
  }
}

export interface AuthOptions {
  publicUrl: string
  google: GoogleClient | null
  sendLink: SendLink | null
  db: AccountsDb
  cookies: ReturnType<typeof createCookies>
  now: () => number
  fetch: typeof fetch
  log: (what: string, err: unknown) => void
}

export function createAuth({ publicUrl, google, sendLink, db, cookies, now, fetch: fetchFn, log }: AuthOptions) {
  const redirectUri = `${publicUrl}/api/auth/google/callback`
  const badLink = () => new Refusal('invalid', 'Este link venceu ou já foi usado. Se você ainda não entrou, peça outro no editor.', 400)

  function enter(req: IncomingMessage, res: ServerResponse, user: AccountUser): void {
    const old = cookies.read(req, 'fm_session')
    if (old) db.endSession(old)
    cookies.set(res, 'fm_session', db.startSession(user.id), SESSION_MS)
    sendPage(res, 200, 'Você entrou', `<p>Conta: <strong>${escapeHtml(user.email)}</strong></p><p>Volte à aba do editor.</p>${BACK_LINK}`)
  }

  /** Troca o código pelas claims. A assinatura do id_token é dispensável porque ele vem direto do Google por TLS (OIDC Core 3.1.3.7). */
  async function googleClaims(client: GoogleClient, code: string, verifier: string, nonce: string) {
    const res = await fetchFn(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: client.id,
        client_secret: client.secret,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`token do Google respondeu ${res.status}`)
    const { id_token } = (await res.json()) as { id_token: string }
    const c = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString()) as Record<string, unknown>
    if (c.iss !== 'https://accounts.google.com' && c.iss !== 'accounts.google.com') throw new Error('iss inesperado')
    if (c.aud !== client.id || (c.azp !== undefined && c.azp !== client.id)) throw new Error('aud inesperado')
    if (typeof c.exp !== 'number' || c.exp * 1000 <= now()) throw new Error('id_token vencido')
    if (c.nonce !== nonce) throw new Error('nonce inesperado')
    if (typeof c.sub !== 'string' || !c.sub) throw new Error('sub ausente')
    return { sub: c.sub, email: normalizeEmail(c.email), verified: c.email_verified === true || c.email_verified === 'true', hd: c.hd }
  }

  /** A conta Google é o `sub`; o e-mail só vale quando o Google responde por ele (@gmail.com ou Workspace). */
  function googleUser({ sub, email, verified, hd }: Awaited<ReturnType<typeof googleClaims>>): AccountUser {
    const known = db.userBySub(sub)
    if (known) return known
    // Vale também para criar: senão quem já teve o endereço ficaria na conta que o dono atual abrir por link.
    if (!email || !verified || !(email.endsWith('@gmail.com') || (typeof hd === 'string' && hd))) {
      throw new Refusal('invalid', 'O Google não garante que este e-mail ainda é seu. Volte ao editor e entre com o link por e-mail.', 403)
    }
    const user = db.userByEmail(email)
    if (!user) return db.createUser(email, sub)
    if (user.google_sub) throw new Refusal('invalid', 'Este e-mail já está ligado a outra conta Google. Entre com o link por e-mail.', 403)
    db.linkGoogle(user.id, sub)
    return user
  }

  return {
    startGoogle(res: ServerResponse): void {
      if (!google) throw new Refusal('error', 'Entrar com Google está desligado.', 503)
      const [state, nonce, verifier] = [newToken(), newToken(), newToken()]
      cookies.set(res, 'fm_oauth', `${state}.${nonce}.${verifier}`, FLOW_MS)
      const query = new URLSearchParams({
        client_id: google.id,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email',
        state,
        nonce,
        code_challenge: sha256(verifier).toString('base64url'),
        code_challenge_method: 'S256',
        prompt: 'select_account',
        hl: 'pt-BR',
      })
      res.writeHead(302, { Location: `${AUTH_URL}?${query}`, 'Cache-Control': 'no-store' }).end()
    },

    async googleCallback(req: IncomingMessage, res: ServerResponse, query: URLSearchParams): Promise<void> {
      if (!google) throw new Refusal('error', 'Entrar com Google está desligado.', 503)
      const [state, nonce, verifier] = (cookies.read(req, 'fm_oauth') ?? '').split('.')
      cookies.set(res, 'fm_oauth', '', 0)
      const code = query.get('code')
      if (!state || !nonce || !verifier || query.get('state') !== state || !code) {
        throw new Refusal('invalid', 'O login com o Google foi cancelado ou venceu. Volte ao editor e tente de novo.', 400)
      }
      const claims = await googleClaims(google, code, verifier, nonce).catch((err: unknown) => {
        log('login com Google', err)
        throw new Refusal('error', 'O Google não confirmou o login. Volte ao editor e tente de novo.', 502)
      })
      enter(req, res, db.tx(() => googleUser(claims)))
    },

    /** A resposta é a mesma exista ou não a conta, e também quando o endereço já pediu links demais. */
    async requestLink(req: IncomingMessage, res: ServerResponse): Promise<void> {
      if (!sendLink) throw new Refusal('error', 'Entrar por e-mail está desligado.', 503)
      const body = await readJsonBody(req, MAX_FORM).catch(() => null)
      const email = normalizeEmail((body as { email?: unknown } | null)?.email)
      if (!email) throw new Refusal('invalid', 'E-mail inválido.', 400)
      if (db.linksToday() >= MAX_LINKS_PER_DAY) {
        throw new Refusal('mail', 'O limite de e-mails de hoje acabou. Tente amanhã ou entre com o Google.', 503)
      }
      if (db.linksLastHour(email) < MAX_LINKS_PER_ADDRESS) {
        const token = db.createLink(email) // antes do envio: pedidos simultâneos já contam nos limites
        try {
          await sendLink(email, `${publicUrl}/api/auth/email/confirm?token=${token}`)
        } catch (err) {
          db.dropLink(token)
          log('envio do link', err)
          throw new Refusal('mail', 'Não foi possível enviar o e-mail agora. Tente de novo em instantes.')
        }
      }
      sendJson(res, 202, { ok: true })
    },

    /** Só mostra: leitores de e-mail abrem os links sozinhos e não podem gastar o token. */
    confirmPage(res: ServerResponse, token: string): void {
      const email = db.peekLink(token)
      if (!email) throw badLink()
      sendPage(
        res,
        200,
        'Entrar no Fablemap',
        `<p>Você vai entrar com o e-mail <strong>${escapeHtml(email)}</strong>.</p>
<p>Se este e-mail não é seu ou você não pediu este link, feche esta página.</p>
<form method="post" action="/api/auth/email/confirm"><input type="hidden" name="token" value="${escapeHtml(token)}"><button>Entrar</button></form>`,
      )
    },

    async confirm(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const token = new URLSearchParams((await readBody(req, MAX_FORM)).toString()).get('token') ?? ''
      const user = db.tx(() => {
        const email = db.useLink(token)
        return email === undefined ? null : (db.userByEmail(email) ?? db.createUser(email, null))
      })
      if (!user) throw badLink()
      enter(req, res, user)
    },
  }
}
