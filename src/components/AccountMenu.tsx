import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { MapSummary } from '../core/account'
import { closeMenu } from './dom'
import type { AccountController } from './useAccount'

type View = Pick<AccountController, 'info' | 'state' | 'detail'>

const OFFLINE = 'Sem conexão: guardado neste navegador, envio quando voltar.'

/** Problemas que pedem atenção: ficam numa faixa sob o topo (e na linha de status, no mapa urbano). */
export function accountProblem({ info, state, detail }: View): string | null {
  if (info && !info.enabled) return null
  switch (state) {
    case 'expired':
      return 'Sessão expirada. Entre de novo para continuar salvando.'
    case 'conflict':
      return 'Este mapa foi alterado em outro aparelho ou aba.'
    case 'deleted':
      return 'Este mapa foi excluído da conta.'
    case 'foreign':
      return 'Este mapa é de outra conta neste navegador.'
    case 'full':
      return detail ?? 'Conta cheia (até 50 mapas). Exclua um para salvar este.'
    case 'too_large':
      return 'Grande demais para a conta. Exporte o JSON de cada mapa e submapa.'
    case 'error':
      return detail ?? 'Não foi possível salvar na conta.'
    default:
      return null
  }
}

/** Uma linha sobre o mapa em tela, para o menu. */
export function accountStatus(view: View): string | null {
  switch (view.state) {
    case 'idle':
      return 'Este mapa entra na sua lista na primeira mudança.'
    case 'saving':
      return 'Salvando…'
    case 'saved':
      return 'Salvo na conta'
    case 'offline':
      return OFFLINE
    default:
      return accountProblem(view)
  }
}

interface ConfirmProps {
  children: ReactNode
  action: string
  onConfirm(): void
  onCancel(): void
}

/** Pergunta em faixa (sem window.confirm). O foco começa em Cancelar: nada disto tem desfazer. */
export function AccountConfirm({ children, action, onConfirm, onCancel }: ConfirmProps) {
  const id = useId()
  return (
    <div
      className="confirm"
      role="alertdialog"
      aria-labelledby={id}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel()
      }}
    >
      <p id={id}>{children}</p>
      <div className="row">
        <button type="button" onClick={onCancel} autoFocus>
          Cancelar
        </button>
        <button type="button" onClick={onConfirm}>
          {action}
        </button>
      </div>
    </div>
  )
}

/** O "G" oficial, sem recolorir nem redesenhar (regras de marca do Google). */
function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

function SignIn({ account }: { account: AccountController }) {
  const [email, setEmail] = useState('')
  const [sending, setSending] = useState(false)
  const [answer, setAnswer] = useState<{ text: string; error: boolean } | null>(null)
  return (
    <>
      <p className="hint">Salve seus mapas numa conta (opcional). Sem conta, tudo continua como hoje.</p>
      {account.info?.google && (
        <a className="google-button" href="/api/auth/google" target="_blank" onClick={account.awaitLogin}>
          <GoogleG />
          Entrar com Google
        </a>
      )}
      {account.info?.email && (
        <form
          className="account-form"
          onSubmit={(e) => {
            e.preventDefault()
            setSending(true)
            setAnswer(null)
            void account.sendLink(email.trim()).then((error) => {
              setSending(false)
              setAnswer({
                text: error ?? 'Se o endereço estiver certo, o link chega em instantes. Vale 15 minutos. Abra neste navegador.',
                error: error !== null,
              })
            })
          }}
        >
          <label>
            Seu e-mail
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" maxLength={254} required />
          </label>
          <button type="submit" disabled={sending}>
            {sending ? 'Enviando…' : 'Enviar link de acesso'}
          </button>
          {/* sempre montado: um role="status" que nasce com o texto pode não ser lido */}
          <p className={answer?.error ? 'hint error' : 'hint'} role="status">
            {answer?.text}
          </p>
        </form>
      )}
    </>
  )
}

const submapsText = (n: number) => (n === 1 ? '1 submapa' : `${n} submapas`)
const dateText = (ms: number) => new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

function MyMaps({ account, email }: { account: AccountController; email: string }) {
  const [asking, setAsking] = useState<MapSummary | 'account' | 'signOut' | null>(null)
  const asker = useRef<HTMLElement | null>(null)
  const { list, listError, state, currentId } = account

  const ask = (what: typeof asking, from: HTMLElement) => {
    asker.current = from
    setAsking(what)
  }
  const cancel = () => {
    setAsking(null)
    asker.current?.focus()
  }
  /** O botão que perguntou some junto com o que ele excluiu: o foco vai para o título do menu. */
  const answered = () => {
    setAsking(null)
    asker.current?.closest('details')?.querySelector('summary')?.focus()
  }

  return (
    <>
      {state === 'idle' && (
        <button type="button" onClick={account.saveCopy}>
          Salvar agora
        </button>
      )}
      <h2 className="account-title">
        Meus mapas {list && <small>{`${list.maps.length} de ${list.maxMaps}`}</small>}
      </h2>
      {listError ? (
        <div className="account-list-error">
          <p className="hint error" role="alert">
            Não foi possível carregar a lista. {listError}
          </p>
          <button type="button" onClick={account.loadList}>
            Tentar de novo
          </button>
        </div>
      ) : (
        !list && <p className="hint">Carregando a lista…</p>
      )}
      {list?.maps.length === 0 && <p className="hint">Nenhum mapa salvo ainda.</p>}
      {list && list.maps.length > 0 && (
        <ul className="account-maps">
          {list.maps.map((m) => (
            <li key={m.id} className="submap-item">
              <button
                type="button"
                className="submap-open"
                aria-current={m.id === currentId || undefined}
                onClick={(e) => {
                  closeMenu(e.currentTarget)
                  void account.open(m)
                }}
              >
                <span>{m.name}</span>
                <small>
                  alterado em {dateText(m.updatedAt)}
                  {m.submaps > 0 && ` · ${submapsText(m.submaps)}`}
                  {m.id === currentId && ' · aberto agora'}
                </small>
              </button>
              <button type="button" className="submap-delete" aria-label={`Excluir da conta: ${m.name}, alterado em ${dateText(m.updatedAt)}`} onClick={(e) => ask(m, e.currentTarget)}>
                Excluir
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="hint account-email">{email}</p>
      <div className="row">
        <button
          type="button"
          onClick={(e) => {
            const from = e.currentTarget
            void account.signOut().then((done) => {
              if (!done) ask('signOut', from)
            })
          }}
        >
          Sair
        </button>
        <button type="button" onClick={(e) => ask('account', e.currentTarget)}>
          Excluir conta
        </button>
      </div>
      {asking === 'signOut' ? (
        <AccountConfirm
          action="Sair mesmo assim"
          onCancel={cancel}
          onConfirm={() => {
            answered()
            void account.signOut(true)
          }}
        >
          Há mudanças que ainda não chegaram à conta. Elas ficam só neste navegador. Sair mesmo assim?
        </AccountConfirm>
      ) : asking === 'account' ? (
        <AccountConfirm
          action="Excluir conta e mapas"
          onCancel={cancel}
          onConfirm={() => {
            answered()
            void account.deleteAccount()
          }}
        >
          Excluir a conta e todos os mapas salvos nela? Cópias de backup somem em até 7 dias.
        </AccountConfirm>
      ) : (
        asking && (
          <AccountConfirm
            action="Excluir mapa"
            onCancel={cancel}
            onConfirm={() => {
              answered()
              void account.remove(asking)
            }}
          >
            Excluir “{asking.name}” da conta? Não dá para desfazer.
          </AccountConfirm>
        )
      )}
    </>
  )
}

const DOTS: Partial<Record<AccountController['state'], string>> = { off: '', idle: '', saving: ' paused', saved: ' connected', offline: ' paused' }

/** Conta opcional na barra do topo; some quando o servidor não oferece contas. */
export function AccountMenu({ account }: { account: AccountController }) {
  const { info, state } = account
  const [open, setOpen] = useState(false)
  const user = state === 'expired' ? null : info?.user
  // Ao abrir, e a cada gravação confirmada com o menu aberto (um item novo pode ter entrado).
  useEffect(() => {
    if (open && user && state !== 'saving') account.loadList()
  }, [open, user?.id, state])

  if (info ? !info.enabled : !account.linked) return null
  const status = info ? accountStatus(account) : OFFLINE
  const detail = user && account.detail !== status ? account.detail : null
  return (
    <details className="pop" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="live-summary" title={user && status ? status : 'Conta para guardar seus mapas (opcional)'}>
        {user && <span className={`live-dot${DOTS[state] ?? ' error'}`} aria-hidden="true" />}
        <span>{user || !info ? 'Meus mapas' : 'Entrar'}</span>
      </summary>
      <div className="pop-body account-pop">
        {/* sempre montado, só o texto muda: assim a mudança é lida */}
        <p className={info && accountProblem(account) ? 'hint error' : 'hint'} role="status">
          {[status, detail].filter(Boolean).join(' ')}
        </p>
        {user ? (
          <MyMaps account={account} email={user.email} />
        ) : (
          info && <SignIn account={account} />
        )}
        <a href="/privacidade.html" target="_blank">
          Privacidade
        </a>
      </div>
    </details>
  )
}

/** Faixa sob o topo quando o mapa em tela não está sendo salvo na conta, com as saídas possíveis. */
export function AccountNotice({ account, onDone }: { account: AccountController; onDone(): void }) {
  const problem = accountProblem(account)
  const { state, currentId, stuck } = account
  /** Item cujo descarte espera confirmação. */
  const [discarding, setDiscarding] = useState<string | null>(null)
  /** Item cujo botão de descarte volta a ter o foco depois de cancelar. */
  const refocus = useRef<string | null>(null)
  const button = (text: string, act: () => void) => (
    <button
      type="button"
      onClick={() => {
        act()
        onDone()
      }}
    >
      {text}
    </button>
  )
  const discardButton = (id: string, text: string) => (
    <button
      type="button"
      ref={(el) => {
        if (!el || refocus.current !== id) return
        refocus.current = null
        el.focus()
      }}
      onClick={() => setDiscarding(id)}
    >
      {text}
    </button>
  )
  const confirmDiscard = (id: string, question: string, act: () => void) => (
    <AccountConfirm
      key={id}
      action="Descartar mudanças"
      onCancel={() => {
        refocus.current = id
        setDiscarding(null)
      }}
      onConfirm={() => {
        setDiscarding(null)
        act()
        onDone()
      }}
    >
      {question} Não dá para desfazer.
    </AccountConfirm>
  )
  return (
    <>
      {state === 'conflict' && currentId && discarding === currentId
        ? confirmDiscard(currentId, 'Descartar as mudanças feitas aqui e abrir a versão da conta?', () =>
            void account.open({ id: currentId, name: 'versão da conta' }, true),
          )
        : problem && (
            <div className="confirm" role="region" aria-label="Aviso da conta">
              <p role="alert">{problem}</p>
              <div className="row">
                {state === 'conflict' && button('Salvar a minha como cópia', account.saveCopy)}
                {state === 'conflict' && currentId && discardButton(currentId, 'Descartar a minha e abrir a da conta…')}
                {state === 'deleted' && button('Salvar de novo', account.saveCopy)}
                {state === 'foreign' && button('Salvar uma cópia nesta conta', account.saveCopy)}
                {(state === 'full' || state === 'error') && button('Tentar de novo', account.retry)}
              </div>
            </div>
          )}
      {stuck.map((m) =>
        discarding === m.itemId ? (
          confirmDiscard(m.itemId, `Descartar as mudanças de “${m.name}” guardadas só neste navegador?`, m.discard)
        ) : (
          <div key={m.itemId} className="confirm" role="region" aria-label={`Aviso da conta: ${m.name}`}>
            <p role="alert">
              “{m.name}” tem mudanças guardadas só neste navegador.{' '}
              {m.state === 'conflict'
                ? 'Ele foi alterado em outro aparelho ou aba.'
                : m.state === 'deleted'
                  ? 'Ele foi excluído da conta.'
                  : m.state === 'full'
                    ? 'A conta está cheia: exclua um mapa para salvá-lo.'
                    : m.state === 'too_large'
                      ? 'Ele é grande demais para a conta: abra-o para exportar ou diminuir.'
                      : 'A conta não aceitou o mapa: abra-o para exportar.'}
            </p>
            <div className="row">
              {m.state === 'conflict' || m.state === 'deleted'
                ? button('Salvar como cópia', m.saveCopy)
                : button('Abrir', () => account.openStuck(m))}
              {discardButton(m.itemId, 'Descartar…')}
            </div>
          </div>
        ),
      )}
    </>
  )
}
