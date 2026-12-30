import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountApiError, type AccountApi, type AccountInfo, type AccountLink, type DocStore, type LocalRecord } from '../core/account'
import { loadAutosave, saveAutosave } from '../core/autosave'
import { addLabel } from '../core/items'
import { DEFAULTS, generate } from '../core/generate'
import type { AccountBoot } from '../core/accountSync'
import { createHistory } from '../core/history'
import { parseMapDoc, toMapDoc } from '../core/mapDoc'
import { createSubmapTree, insertChild, setNodeWorld } from '../core/submapTree'
import type { World } from '../core/world'
import { AccountMenu, AccountNotice } from './AccountMenu'
import { App } from './App'
import { AutosaveInfo } from './FileActions'
import { noteUnsent, recoverAutosave, replacesSameRoot, type AccountController } from './useAccount'

const user = { id: 'u1', email: 'pessoa@example.com' }

const base: AccountController = {
  info: { enabled: true, google: true, email: true, user: null },
  linked: false,
  state: 'off',
  detail: null,
  stuck: [],
  list: null,
  listError: null,
  currentId: null,
  awaitLogin: () => {},
  sendLink: async () => null,
  loadList: () => {},
  open: async () => {},
  openStuck: () => {},
  remove: async () => {},
  saveCopy: () => {},
  retry: () => {},
  signOut: async () => true,
  deleteAccount: async () => {},
  clearLocal: async () => true,
}
const logged: AccountController = {
  ...base,
  state: 'saved',
  info: { ...base.info!, user },
  currentId: 'map-a',
  list: {
    maxMaps: 50,
    maps: [
      { id: 'map-a', name: 'Terra Alta', submaps: 2, rev: 3, bytes: 10, updatedAt: Date.UTC(2026, 0, 15, 12) },
      { id: 'map-b', name: '<b>Ilha</b>', submaps: 0, rev: 1, bytes: 10, updatedAt: Date.UTC(2026, 1, 20, 12) },
    ],
  },
}

const menu = (account: Partial<AccountController>, from = base) => renderToStaticMarkup(<AccountMenu account={{ ...from, ...account }} />)
const notice = (account: Partial<AccountController>) => renderToStaticMarkup(<AccountNotice account={{ ...logged, ...account }} onDone={() => {}} />)

describe('AccountMenu', () => {
  it('some quando as contas estão desligadas, ou sem resposta do servidor e sem item guardado', () => {
    expect(menu({ info: { enabled: false, google: false, email: false, user: null }, linked: true })).toBe('')
    expect(menu({ info: null })).toBe('')
    expect(menu({ info: null, linked: true })).toContain('Sem conexão: guardado neste navegador')
  })

  it('sem conta, oferece só as formas de entrar que o servidor tem', () => {
    const html = menu({})
    expect(html).toContain('<span>Entrar</span>')
    expect(html).toMatch(/<a class="google-button" href="\/api\/auth\/google" target="_blank">/)
    expect(html).toMatch(/<label>Seu e-mail<input type="email"/)
    expect(html).toContain('href="/privacidade.html"')
    expect(menu({ info: { ...base.info!, google: false } })).not.toContain('Entrar com Google')
    expect(menu({ info: { ...base.info!, email: false } })).not.toContain('Seu e-mail')
  })

  it('logado, lista os mapas com data, submapas, contagem e o que está aberto', () => {
    const html = menu({}, logged)
    expect(html).toContain('Meus mapas')
    expect(html).toContain('2 de 50')
    expect(html).toContain('15/01/2026')
    expect(html).toContain('2 submapas')
    expect(html).toContain('aria-label="Excluir da conta: Terra Alta, alterado em ')
    expect(html).toContain('&lt;b&gt;Ilha&lt;/b&gt;')
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html).toContain(user.email)
    expect(html).toContain('Excluir conta')
    expect(html).toMatch(/role="status">Salvo na conta</)
  })

  it('mapa só gerado: diz quando entra na lista e oferece salvar agora', () => {
    const html = menu({ state: 'idle' }, logged)
    expect(html).toContain('Este mapa entra na sua lista na primeira mudança.')
    expect(html).toContain('Salvar agora')
    expect(menu({}, logged)).not.toContain('Salvar agora')
  })

  it('a lista que não carregou diz por quê e deixa tentar de novo', () => {
    const html = menu({ list: null, listError: 'Sem conexão com o servidor.' }, logged)
    expect(html).toMatch(/role="alert">Não foi possível carregar a lista\. Sem conexão com o servidor\./)
    expect(html).toContain('Tentar de novo')
    expect(html).not.toContain('Carregando a lista')
  })

  it('as regiões de status existem antes de haver o que dizer', () => {
    expect(menu({}).match(/<p class="hint" role="status"><\/p>/g)).toHaveLength(2) // a do menu e a do envio do link
  })

  it('sessão expirada mostra o aviso junto do login', () => {
    for (const from of [base, logged]) {
      const html = menu({ state: 'expired' }, from)
      expect(html).toContain('Sessão expirada.')
      expect(html).toContain('Seu e-mail')
      expect(html).not.toContain('Excluir conta')
    }
  })
})

describe('AccountNotice', () => {
  it('não aparece quando está tudo certo ou só sem rede', () => {
    for (const state of ['off', 'idle', 'saving', 'saved', 'offline'] as const) expect(notice({ state })).toBe('')
  })

  it('cada problema tem seu aviso e suas saídas', () => {
    const conflict = notice({ state: 'conflict' })
    expect(conflict).toContain('role="alert"')
    expect(conflict).toContain('Salvar a minha como cópia')
    expect(conflict).toContain('Descartar a minha e abrir a da conta')
    expect(notice({ state: 'deleted' })).toContain('Salvar de novo')
    expect(notice({ state: 'foreign' })).toContain('Salvar uma cópia nesta conta')
    expect(notice({ state: 'full' })).toContain('Conta cheia (até 50 mapas).')
    expect(notice({ state: 'full', detail: 'Os mapas passaram do espaço da conta.' })).toContain('Os mapas passaram do espaço da conta.')
    expect(notice({ state: 'too_large' })).toContain('Exporte o JSON de cada mapa e submapa.')
    expect(notice({ state: 'expired' })).toContain('Entre de novo')
    expect(notice({ state: 'error' })).toContain('Tentar de novo')
  })

  it('mapas fora da tela com mudanças paradas também aparecem; a cópia só é oferecida quando resolve', () => {
    const stuck = (state: 'conflict' | 'full') =>
      notice({ stuck: [{ itemId: 'map-b', name: 'Ilha', state, saveCopy: () => {}, open: () => null, discard: () => {} }] })
    expect(stuck('conflict')).toContain('“Ilha” tem mudanças guardadas só neste navegador.')
    expect(stuck('conflict')).toContain('Salvar como cópia')
    expect(stuck('full')).not.toContain('Salvar como cópia')
    expect(stuck('full')).toContain('>Abrir<')
    expect(stuck('conflict')).not.toContain('>Abrir<')
    expect(stuck('full')).toContain('Descartar…')
    expect(stuck('full')).not.toContain('Descartar mudanças') // só depois de confirmar
  })
})

describe('AutosaveInfo', () => {
  it('avisa que apagar os dados do navegador não apaga os da conta, só para quem está logado', () => {
    const info = (account: boolean) =>
      renderToStaticMarkup(<AutosaveInfo autosave={{ available: true, failing: null, backup: false, account }} onClearSaved={() => {}} />)
    expect(info(true)).toContain('os mapas da conta continuam nela')
    expect(info(false)).not.toContain('conta')
  })
})

describe('App', () => {
  it('sem conta, monta com o mapa padrão e sem o menu', () => {
    const html = renderToStaticMarkup(<App />)
    expect(html).toContain('células')
    expect(html).not.toContain('Aviso da conta')
    expect(html).not.toMatch(/Meus mapas|<span>Entrar/)
  })

  it('com o boot da conta, monta já no submapa que estava aberto', () => {
    const world = generate({ ...DEFAULTS, cellCount: 1000 })
    const root = createSubmapTree({ ...world, settings: { ...world.settings, title: 'Raiz' } }, true, createHistory<World>(), 'map-root')
    const child = { id: 'map-child', world: { ...world, settings: { ...world.settings, title: 'Vale' } } }
    const tree = { ...insertChild(root, 'map-root', child), activeId: 'map-child' }
    const opened = { tree, item: { itemId: 'map-item', rev: 1, userId: user.id, dirty: false } }
    const html = renderToStaticMarkup(<App boot={{ info: { ...base.info!, user }, opened, expired: false }} />)
    expect(html).toContain('Mapa aberto: Vale')
    expect(html).toContain('Voltar ao mapa pai: Raiz')
    expect(html).toContain('Meus mapas')
  })
})

describe('replacesSameRoot', () => {
  const world = generate({ ...DEFAULTS, cellCount: 1000 })
  const root = createSubmapTree(world, true, createHistory<World>(), 'map-root')
  const shown = insertChild(root, 'map-root', { id: 'map-child', world })
  const reread = () => parseMapDoc(JSON.parse(JSON.stringify(toMapDoc(shown))))

  it('o mesmo mapa vindo de novo do servidor continua no mesmo item', () => {
    expect(replacesSameRoot(shown, shown)).toBe(false)
    expect(replacesSameRoot(shown, reread())).toBe(false)
    expect(replacesSameRoot(shown, { ...reread(), activeId: 'map-child' })).toBe(false) // só mudou o submapa aberto
  })

  it('conteúdo ou submapas diferentes com a mesma raiz viram outro item', () => {
    expect(replacesSameRoot(shown, setNodeWorld(reread(), 'map-child', addLabel(world, 10, 10)[0]))).toBe(true)
    expect(replacesSameRoot(shown, root)).toBe(true)
  })

  it('outra raiz já é outro item sozinha', () => {
    expect(replacesSameRoot(shown, createSubmapTree(world, true, createHistory<World>(), 'map-other'))).toBe(false)
  })
})

// O hook sem DOM: as respostas atrasadas e a limpeza vivem em refs, então um React de mentira (um render só) basta.
describe('useAccount', () => {
  const world = generate({ ...DEFAULTS, cellCount: 1000 })
  const treeOf = (id: string, title: string) => {
    const w = { ...world, settings: { ...world.settings, title } }
    return createSubmapTree(w, true, createHistory<World>(), id)
  }
  const opened = treeOf('map-open', 'Aberto')
  const other = treeOf('map-other', 'Outro')
  let link: AccountLink | null
  let shown = opened
  let saveFails = false
  let releaseLoad: () => void
  const records = new Map<string, LocalRecord>()
  const openTree = vi.fn((tree: typeof opened) => void (shown = tree))
  const unlessEdited = vi.fn((action: () => void, _atRisk?: boolean) => action())
  const said: string[] = []
  const info: AccountInfo = { enabled: true, google: true, email: true, user }
  let answer: () => Promise<AccountInfo>
  let cleanups: (() => void)[] = []
  /** Cada setState, na ordem: o valor que o próximo render veria. */
  let sets: unknown[] = []
  const recordOf = (userId: string, itemId: string, dirty: boolean): LocalRecord => ({ userId, itemId, rev: 1, dirty, savedAt: 1, doc: toMapDoc(other) })

  const api: AccountApi = {
    me: () => answer(),
    sendLink: async () => {},
    logout: async () => {},
    deleteAccount: async () => {},
    list: async () => ({ maps: [], maxMaps: 50 }),
    load: () => new Promise((resolve) => (releaseLoad = () => resolve({ doc: toMapDoc(other), rev: 7 }))),
    save: async (_user, _item, _doc, rev) => {
      if (saveFails) throw new Error('fora do ar')
      return { rev: rev + 1 }
    },
    remove: async () => {},
  }

  async function mount(boot?: Partial<AccountBoot>) {
    vi.resetModules()
    vi.doMock('react', () => ({
      useRef: (current: unknown) => ({ current }),
      useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, (v: unknown) => void sets.push(v)],
      useEffect: (run: () => void | (() => void)) => void cleanups.push(run() ?? (() => {})),
    }))
    vi.doMock('./accountApi', () => ({ accountApi: api, readLink: () => link, writeLink: (l: AccountLink | null) => (link = l) }))
    vi.doMock('./docStore', () => ({
      docStore: {
        all: async (id: string) => [...records.values()].filter((r) => r.userId === id),
        put: async (r: LocalRecord) => void records.set(r.itemId, r),
        remove: async (_user: string, id: string) => void records.delete(id),
        clear: async (id?: string) => {
          for (const r of [...records.values()]) if (!id || r.userId === id) records.delete(r.itemId)
        },
        assume: () => {},
        putNew: async (r: LocalRecord) => (records.set(r.itemId, r), null),
        hasUnsent: async () => [...records.values()].some((r) => r.dirty),
      },
    }))
    const { useAccount } = await import('./useAccount')
    const item = { itemId: 'map-item', rev: 3, userId: user.id, dirty: false }
    return useAccount({
      boot: { info, opened: { tree: opened, item }, expired: false, ...boot },
      bootGenerated: false,
      getTree: () => shown,
      openTree,
      unlessEdited,
      say: (text) => void said.push(text),
    })
  }

  beforeEach(() => {
    const target = { addEventListener: () => {}, removeEventListener: () => {} }
    vi.stubGlobal('window', target)
    vi.stubGlobal('document', target)
    link = { userId: user.id, itemId: 'map-item' }
    shown = opened
    saveFails = false
    answer = async () => info
    cleanups = []
    sets = []
    records.clear()
    said.length = 0
    openTree.mockClear()
    unlessEdited.mockClear()
  })
  afterEach(() => {
    for (const clean of cleanups) clean()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    for (const id of ['react', './accountApi', './docStore']) vi.doUnmock(id)
    vi.resetModules()
  })

  const edit = (account: Awaited<ReturnType<typeof mount>>, title: string) => {
    shown = setNodeWorld(shown, shown.rootId, { ...world, settings: { ...world.settings, title } }, true)
    account.changed(shown)
  }
  const loading = () => vi.waitFor(() => expect(releaseLoad).toBeTypeOf('function'))

  it('abre um item da lista e liga a tela a ele', async () => {
    const account = await mount()
    releaseLoad = undefined!
    const done = account.controller.open({ id: 'map-b', name: 'Outro' })
    await loading()
    releaseLoad()
    await done
    expect(openTree).toHaveBeenCalledOnce()
    account.changed(shown)
    expect(link).toEqual({ userId: user.id, itemId: 'map-b' })
    expect(account.isSaved(shown)).toBe(true)
  })

  it('resposta atrasada não troca a tela depois que o mapa mudou', async () => {
    const account = await mount()
    releaseLoad = undefined!
    const done = account.controller.open({ id: 'map-b', name: 'Outro' })
    await loading()
    shown = treeOf('map-new', 'Gerado no meio')
    releaseLoad()
    await done
    expect(openTree).not.toHaveBeenCalled()
    expect(said.at(-1)).toContain('O mapa em tela mudou')
  })

  it('reabrir o próprio item com mudanças não enviadas sempre pergunta', async () => {
    const account = await mount()
    saveFails = true
    edit(account, 'Mudado')
    releaseLoad = undefined!
    const done = account.controller.open({ id: 'map-item', name: 'Aberto' })
    await loading()
    releaseLoad()
    await done
    expect(unlessEdited).toHaveBeenCalledWith(expect.any(Function), true)
  })

  it('apagar os dados salvos não os grava de volta, e o mapa continua no mesmo item quando mudar', async () => {
    const account = await mount()
    edit(account, 'Mudado')
    expect(await account.controller.clearLocal()).toBe(true)
    expect(link).toBeNull()
    expect(records.size).toBe(0)
    edit(account, 'Mudado de novo')
    expect(link).toEqual({ userId: user.id, itemId: 'map-item' })
  })

  it('com mudanças não enviadas, sair e apagar pedem confirmação; confirmado, o item antigo não volta', async () => {
    const account = await mount()
    saveFails = true
    edit(account, 'Mudado')
    expect(await account.controller.signOut()).toBe(false)
    expect(await account.controller.clearLocal()).toBe(false)
    expect(records.has('map-item')).toBe(true)
    expect(await account.controller.clearLocal(true)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(records.size).toBe(0)
    expect(link).toBeNull()
    expect(account.isSaved(shown)).toBe(false)
  })

  it('apagar pergunta também com a sessão expirada, e por mudanças que só existem no navegador', async () => {
    saveFails = true
    answer = async () => ({ ...info, user: null })
    const expired = await mount({ info: { ...info, user: null }, expired: true })
    edit(expired, 'Mudado')
    expect(await expired.controller.clearLocal()).toBe(false)
    expect(records.get('map-item')?.dirty).toBe(true)

    records.clear()
    link = null
    const signedOut = await mount({ info: { ...info, user: null }, opened: null })
    records.set('map-b', recordOf('u2', 'map-b', true))
    expect(await signedOut.controller.clearLocal()).toBe(false)
    expect(records.size).toBe(1)
    expect(await signedOut.controller.clearLocal(true)).toBe(true)
    expect(records.size).toBe(0)
  })

  it('sem conta, apagar não pergunta nada', async () => {
    link = null
    const account = await mount({ info: { ...info, user: null }, opened: null })
    edit(account, 'Mudado')
    expect(await account.controller.clearLocal()).toBe(true)
  })

  it('excluir a conta não toca nas cópias de outra conta deste navegador', async () => {
    records.set('map-b', recordOf('u2', 'map-b', true))
    const account = await mount()
    edit(account, 'Mudado')
    await account.controller.deleteAccount()
    expect([...records.keys()]).toEqual(['map-b'])
    expect(link).toBeNull()
  })

  it('a lista de uma conta some quando a resposta traz outra', async () => {
    const account = await mount()
    const { AccountApiError } = await import('../core/account') // a classe que o módulo recarregado reconhece
    account.controller.loadList()
    await vi.waitFor(() => expect(sets).toContainEqual({ maps: [], maxMaps: 50 }))
    const next = { ...info, user: { id: 'u2', email: 'outra@example.com' } }
    answer = async () => next
    vi.spyOn(api, 'list').mockRejectedValueOnce(new AccountApiError('other_user', 'Outra conta.'))
    sets = []
    account.controller.loadList()
    await vi.waitFor(() => expect(sets).toContain(next))
    expect(sets.slice(sets.indexOf('Outra conta.') + 1, sets.indexOf(next))).toEqual([null, null]) // lista e erro
  })

  it('aberto com o serviço fora do ar, pergunta de novo com espera crescente até ele responder', async () => {
    vi.useFakeTimers()
    const me = vi.fn(async (): Promise<AccountInfo> => Promise.reject(new AccountApiError('offline', 'Fora do ar.')))
    answer = me
    await mount({ info: null })
    expect(me).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(me).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(me).toHaveBeenCalledTimes(2)
    me.mockImplementation(async () => info)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sets).toContain(info)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(me).toHaveBeenCalledTimes(3)
  })

  it('não repete para quem nunca usou a conta, nem depois de desmontar', async () => {
    vi.useFakeTimers()
    const me = vi.fn(async (): Promise<AccountInfo> => Promise.reject(new AccountApiError('offline', 'Fora do ar.')))
    answer = me
    link = null
    await mount({ info: null, opened: null })
    await vi.advanceTimersByTimeAsync(300_000)
    expect(me).toHaveBeenCalledTimes(1)
    link = { userId: user.id, itemId: 'map-item' }
    await mount({ info: null })
    for (const clean of cleanups) clean()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(me).toHaveBeenCalledTimes(2)
  })
})

describe('recoverAutosave', () => {
  const world = generate({ ...DEFAULTS, cellCount: 1000 })
  const retitled = (title: string) => ({ ...world, settings: { ...world.settings, title } })
  const tree = insertChild(createSubmapTree(world, false, createHistory<World>(), 'map-root'), 'map-root', { id: 'map-child', world })
  const link = { userId: user.id, itemId: 'map-item' }
  const record: LocalRecord = { ...link, rev: 3, dirty: false, savedAt: 100, doc: toMapDoc(tree) }
  const store = { all: async () => [record] } as unknown as DocStore
  /** A conta tem a revisão 4, mais nova que a do registro. */
  const boot: AccountBoot = { info: null, expired: false, opened: { tree, item: { ...link, rev: 4, dirty: false } } }
  const recover = (w: World, savedAt: number, mapId?: string, item: AccountLink | null = link, later?: number) => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
    saveAutosave(storage, w, true, savedAt, mapId)
    expect(loadAutosave(storage)).toMatchObject({ kind: 'ok', savedAt })
    noteUnsent(item && { ...item, rev: 2, dirty: true }, storage)
    if (later) saveAutosave(storage, w, true, later, mapId) // outra aba gravou depois
    return recoverAutosave(boot, link, store, storage)
  }

  it('a edição que só chegou ao autosave volta ao nó dela, por enviar sobre a revisão que a aba conhecia', async () => {
    const { opened } = await recover(retitled('Depois'), 101, 'map-child')
    expect(opened?.item).toEqual({ ...link, rev: 2, dirty: true })
    expect(opened?.tree.activeId).toBe('map-child')
    expect(opened?.tree.nodes['map-child']).toMatchObject({ edited: true, label: 'Depois' })
    expect(opened?.tree.nodes['map-root'].label).not.toBe('Depois')
  })

  it('o autosave de outra aba nunca entra neste item, mesmo sendo uma cópia do mesmo mapa', async () => {
    expect(await recover(retitled('Cópia'), 101, 'map-root', { ...link, itemId: 'map-copia' })).toBe(boot)
    expect(await recover(retitled('Só navegou'), 101, 'map-root', null)).toBe(boot) // aba sem nada por enviar não anota
    expect(await recover(retitled('Outra aba'), 101, 'map-root', link, 102)).toBe(boot)
  })

  it('não mexe no boot com autosave mais velho, igual, de outro mapa ou sem saber de qual', async () => {
    expect(await recover(retitled('Antes'), 100, 'map-root')).toBe(boot)
    expect(await recover(world, 101, 'map-root')).toBe(boot)
    expect(await recover(retitled('Outro'), 101, 'map-other')).toBe(boot)
    expect(await recover(retitled('Outro'), 101)).toBe(boot)
    expect(await recover({ ...retitled('Outro'), seed: 'outra' }, 101, 'map-root')).toBe(boot)
  })

  it('devolve o boot sem mexer quando o fmc.account.unsent está truncado ou o registro é inválido', async () => {
    const data = new Map<string, string>()
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
    saveAutosave(storage, retitled('Depois'), true, 101, 'map-child')
    noteUnsent({ ...link, rev: 2, dirty: true }, storage)
    data.set('fmc.account.unsent', '{"itemId":"map-item","userId"') // escrita cortada pela cota do localStorage
    expect(await recoverAutosave(boot, link, store, storage)).toBe(boot)
    data.set('fmc.account.unsent', JSON.stringify({ userId: user.id, itemId: 'map-item', rev: 2, savedAt: 101 }))
    const badStore = { all: async () => [{ ...record, doc: {} as unknown as LocalRecord['doc'] }] } as unknown as DocStore
    expect(await recoverAutosave(boot, link, badStore, storage)).toBe(boot)
  })
})
