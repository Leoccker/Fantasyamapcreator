// A conta opcional no editor: quem está logado, a lista "Meus mapas" e o sincronizador do mapa em tela.
import { useEffect, useRef, useState } from 'react'
import { AccountApiError, type AccountInfo, type AccountLink, type DocStore, type MapList, type MapSummary } from '../core/account'
import { createAccountSync, type AccountBoot, type AccountSync, type BoundItem, type StuckMap, type SyncState } from '../core/accountSync'
import { autosavedAt, loadAutosave, type KV } from '../core/autosave'
import { reuseUnchangedWorldData } from '../core/liveProtocol'
import { parseMapDoc } from '../core/mapDoc'
import { getActiveNode, matchesWorldIdentity, setNodeWorld, type SubmapTree } from '../core/submapTree'
import type { World } from '../core/world'
import { accountApi, readLink, writeLink } from './accountApi'
import { docStore } from './docStore'
import { browserStorage } from './useAutosave'
import { reopenDelay } from './useLiveSync'

function sameWorld(a: World, b: World): boolean {
  const merged = reuseUnchangedWorldData(a, b)
  return (Object.keys(merged) as (keyof World)[]).every((k) => merged[k] === a[k])
}

/** `next` tem a mesma raiz da árvore em tela, mas outro conteúdo: não pode ser gravada por cima do item dela. */
export function replacesSameRoot(shown: SubmapTree, next: SubmapTree): boolean {
  if (shown === next || shown.rootId !== next.rootId) return false
  const ids = Object.keys(next.nodes)
  return (
    ids.length !== Object.keys(shown.nodes).length ||
    ids.some((id) => !Object.hasOwn(shown.nodes, id) || !sameWorld(shown.nodes[id].world, next.nodes[id].world))
  )
}

const UNSENT = 'fmc.account.unsent'

/** Ao sair da página: de que item e revisão é o autosave que acaba de ser gravado, se há mudanças por enviar. */
export function noteUnsent(item: BoundItem | null, storage: KV | null): void {
  if (!item || !storage) return
  try {
    storage.setItem(UNSENT, JSON.stringify({ userId: item.userId, itemId: item.itemId, rev: item.rev, savedAt: autosavedAt(storage) }))
  } catch {
    // sem espaço: sobra o registro local, gravado meio segundo depois de cada edição
  }
}

/**
 * Recarregar logo após editar pode cortar a gravação do registro local, mas não a do autosave: a edição dele entra na
 * árvore do registro e fica por enviar. O autosave é um só para todas as abas, e a cópia de um mapa tem os mesmos nós que
 * ele; por isso só vale o que `noteUnsent` anotou, para o mesmo item. A revisão é a que a aba conhecia: se a conta já tem
 * outra mais nova, o servidor acusa o conflito em vez de perder uma das duas.
 */
export async function recoverAutosave(boot: AccountBoot, link: AccountLink, store: DocStore, storage: KV | null): Promise<AccountBoot> {
  const saved = storage && loadAutosave(storage)
  if (!boot.opened || saved?.kind !== 'ok' || !saved.mapId || saved.savedAt === null) return boot
  let note: { itemId?: string; userId?: string; savedAt?: number | null; rev?: number } | null
  try {
    note = JSON.parse(storage!.getItem(UNSENT) ?? 'null')
  } catch {
    return boot // valor truncado no localStorage
  }
  if (note?.itemId !== link.itemId || note.userId !== link.userId || note.savedAt !== saved.savedAt || typeof note.rev !== 'number') return boot
  const record = (await store.all(link.userId)).find((r) => r.itemId === link.itemId)
  if (!record || saved.savedAt <= record.savedAt) return boot
  let tree: ReturnType<typeof parseMapDoc>
  try {
    tree = parseMapDoc(record.doc)
  } catch {
    return boot // registro inválido no IndexedDB
  }
  if (!Object.hasOwn(tree.nodes, saved.mapId)) return boot
  const node = tree.nodes[saved.mapId]
  if (!matchesWorldIdentity(node.world, saved.world) || sameWorld(node.world, saved.world)) return boot
  return {
    ...boot,
    opened: {
      tree: { ...setNodeWorld(tree, node.id, saved.world, saved.edited || node.edited), activeId: node.id },
      item: { ...link, rev: note.rev, dirty: true },
    },
  }
}

export interface AccountController {
  /** null enquanto o servidor não respondeu. */
  info: AccountInfo | null
  /** Havia um item aberto nesta aba: o menu aparece mesmo sem resposta do servidor. */
  linked: boolean
  state: SyncState
  detail: string | null
  /** Outros mapas com mudanças que não sobem sozinhas. */
  stuck: StuckMap[]
  list: MapList | null
  /** Por que a última leitura da lista falhou. */
  listError: string | null
  /** Item do mapa em tela. */
  currentId: string | null
  /** A pessoa foi entrar em outra aba: ao voltar para esta, pergunta ao servidor. */
  awaitLogin(): void
  /** Devolve a mensagem de erro, ou null se o pedido foi aceito. */
  sendLink(email: string): Promise<string | null>
  loadList(): void
  open(map: Pick<MapSummary, 'id' | 'name'>, discard?: boolean): Promise<void>
  openStuck(map: StuckMap): void
  remove(map: Pick<MapSummary, 'id' | 'name'>): Promise<void>
  saveCopy(): void
  retry(): void
  /** False se há mudanças não enviadas e `force` não foi pedido: nada foi feito. */
  signOut(force?: boolean): Promise<boolean>
  deleteAccount(): Promise<void>
  /** Apaga o que as contas guardaram neste navegador. False como em `signOut`, também para mudanças de outra conta ou de antes de sair. */
  clearLocal(force?: boolean): Promise<boolean>
}

interface Options {
  boot: AccountBoot | null
  /** O mapa inicial é só gerado (padrão, ou autosave sem edições). */
  bootGenerated: boolean
  /** Árvore em tela, com o nó ativo sincronizado. */
  getTree(): SubmapTree
  openTree(tree: SubmapTree): void
  /** Roda a ação, perguntando antes se ela perderia edições (com `atRisk`, pergunta sempre). */
  unlessEdited(action: () => void, atRisk?: boolean): void
  say(text: string, error?: boolean): void
}

const setTimer = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Erro inesperado.')

export function useAccount(options: Options) {
  const opts = useRef(options)
  opts.current = options
  const [info, setInfo] = useState<AccountInfo | null>(options.boot?.info ?? null)
  const [linked] = useState(() => readLink() !== null)
  const [sync, setSync] = useState<{ state: SyncState; detail: string | null }>({ state: 'off', detail: null })
  const [stuck, setStuck] = useState<StuckMap[]>([])
  const [list, setList] = useState<MapList | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [awaiting, setAwaiting] = useState(false)
  const engine = useRef<AccountSync>(null)
  /** Conta em uso, também entre uma resposta e o próximo render. */
  const user = useRef<AccountInfo['user']>(null)
  const expired = useRef(false)
  // Só a última pergunta de cada tipo vale; uma resposta atrasada é ignorada.
  const authSeq = useRef(0)
  const listSeq = useRef(0)
  const openSeq = useRef(0)
  const link = useRef<AccountLink | null>(null)
  /** O link foi apagado a pedido, mas o sincronizador ainda o dá por gravado: volta com a próxima mudança do mapa. */
  const relink = useRef(false)

  function keepLink(next: AccountLink | null) {
    link.current = next
    relink.current = false
    writeLink(next)
  }

  function create(): AccountSync {
    return createAccountSync({
      api: accountApi,
      store: docStore,
      now: Date.now,
      setTimer,
      onLink: keepLink,
      onStuck: setStuck,
      onState(state, detail) {
        setSync({ state, detail })
        if (state === 'saving' && relink.current) keepLink(link.current)
        // A sessão caiu, ou o cookie passou a ser de outra pessoa: o servidor diz qual dos dois.
        if (state === 'expired' && user.current) void refresh()
      },
    })
  }

  function forgetList() {
    setList(null)
    setListError(null)
  }

  function applyInfo(next: AccountInfo, wasExpired = false) {
    expired.current = !next.user && (wasExpired || expired.current || user.current !== null)
    if (next.user?.id !== user.current?.id) forgetList()
    user.current = next.user
    setInfo(next)
    if (next.user) setAwaiting(false)
    engine.current?.setUser(next.user, expired.current)
  }

  /** False se o servidor não respondeu: fica como está, e quem chamou decide se repete. */
  async function refresh(): Promise<boolean> {
    const n = ++authSeq.current
    try {
      const next = await accountApi.me()
      if (n === authSeq.current) applyInfo(next)
      return true
    } catch {
      return false
    }
  }

  /** A mensagem do erro; se foi a sessão que caiu, pergunta ao servidor quem está logado. */
  function explain(err: unknown): string {
    if (err instanceof AccountApiError && (err.code === 'session' || err.code === 'other_user')) void refresh()
    return messageOf(err)
  }

  const fail = (err: unknown) => opts.current.say(explain(err), true)

  useEffect(() => {
    if (engine.current) return // StrictMode monta duas vezes
    const { boot, bootGenerated, getTree } = opts.current
    engine.current = create()
    if (boot?.opened) engine.current.bind(boot.opened.tree, boot.opened.item)
    else if (bootGenerated) engine.current.generated(getTree())
    engine.current.changed(getTree()) // antes do usuário: o sincronizador já sabe de quem é o mapa em tela
    if (boot?.info) applyInfo(boot.info, boot.expired)
    else void refresh()
  }, [])

  // Aberto com o serviço fora do ar: insiste até ele responder. Quem nunca usou a conta não tem link nem repetição.
  const unanswered = linked && info === null
  useEffect(() => {
    if (!unanswered) return
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const wait = () => {
      timer = setTimeout(async () => {
        if (!(await refresh()) && !stopped) wait()
      }, reopenDelay(failures++))
    }
    wait()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [unanswered])

  // Quem entrou por outra aba é percebido ao voltar para esta.
  const askOnReturn = info === null || (info.enabled && (sync.state === 'expired' || (!info.user && awaiting)))
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'hidden') void engine.current?.flush()
      else if (askOnReturn) void refresh()
    }
    const hide = () => {
      void engine.current?.flush()
      noteUnsent(engine.current?.unsent() ?? null, browserStorage()) // o autosave escuta antes e já gravou
    }
    const online = () => {
      engine.current?.retry()
      if (askOnReturn) void refresh()
    }
    window.addEventListener('focus', back)
    window.addEventListener('pagehide', hide)
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', back)
    }
  }, [askOnReturn])

  async function loadList() {
    const owner = user.current
    if (!owner) return
    const n = ++listSeq.current
    setListError(null)
    try {
      const next = await accountApi.list(owner.id)
      if (n === listSeq.current && user.current?.id === owner.id) setList(next)
    } catch (err) {
      if (n === listSeq.current && user.current?.id === owner.id) setListError(explain(err))
    }
  }

  async function open(map: Pick<MapSummary, 'id' | 'name'>, discard = false) {
    const owner = user.current
    if (!owner) return
    const n = ++openSeq.current
    const from = opts.current.getTree().rootId
    const stale = () => n !== openSeq.current || user.current?.id !== owner.id
    opts.current.say(`Abrindo “${map.name}”…`)
    try {
      await engine.current!.flush()
      const { doc, rev } = await accountApi.load(owner.id, map.id)
      const tree = parseMapDoc(doc)
      if (stale()) return
      if (opts.current.getTree().rootId !== from) {
        return opts.current.say(`O mapa em tela mudou enquanto “${map.name}” carregava. Abra de novo, se quiser.`)
      }
      const own = map.id === engine.current!.currentItem() && !engine.current!.isSaved(opts.current.getTree())
      const show = () => {
        if (user.current?.id !== owner.id) return
        engine.current!.bind(tree, { itemId: map.id, rev, userId: owner.id, dirty: false })
        opts.current.openTree(tree)
        opts.current.say(`Mapa aberto: ${getActiveNode(tree).label}`)
      }
      // A pergunta vem depois de carregar, junto da troca: edições feitas durante a espera também contam.
      if (discard) show()
      else opts.current.unlessEdited(show, own) // o mesmo item: o que não subiu seria trocado pela versão da conta
    } catch (err) {
      if (!stale()) fail(err)
    }
  }

  /** Abre a cópia local de um mapa que a conta não aceitou, para a pessoa poder exportar ou diminuir. */
  function openStuck(map: StuckMap) {
    opts.current.unlessEdited(() => {
      const tree = map.open()
      if (!tree) return
      opts.current.openTree(tree)
      opts.current.say(`Mapa aberto: ${getActiveNode(tree).label}`)
    })
  }

  async function remove(map: Pick<MapSummary, 'id' | 'name'>) {
    const owner = user.current
    if (!owner) return
    try {
      await accountApi.remove(owner.id, map.id)
    } catch (err) {
      return fail(err)
    }
    engine.current!.detach(map.id)
    engine.current!.retry() // abriu vaga
    opts.current.say(`“${map.name}” excluído da conta.`)
    void loadList()
  }

  /** Envia tudo; false (já avisado) se algo ficou só neste navegador. */
  async function sendAll(): Promise<boolean> {
    if (user.current) opts.current.say('Enviando o que falta para a conta…')
    const sent = await engine.current!.flush()
    if (user.current && !sent) opts.current.say('Nem tudo chegou à conta.', true)
    return sent
  }

  function leave() {
    authSeq.current++
    expired.current = false
    user.current = null
    setAwaiting(false)
    forgetList()
    setInfo((i) => i && { ...i, user: null })
  }

  /**
   * Esquece o que foi guardado neste navegador (só de `ownerId`, ou de todas as contas); o mapa em tela só volta a ser
   * gravado quando mudar.
   */
  async function wipe(ownerId?: string) {
    const old = engine.current!
    old.setUser(null)
    old.dispose()
    setStuck([])
    const next = create()
    engine.current = next
    next.generated(opts.current.getTree())
    next.changed(opts.current.getTree())
    await old.flush() // sem usuário, só termina as gravações locais: uma ainda na fila cairia depois da limpeza
    await docStore.clear(ownerId).catch(() => {})
    browserStorage()?.removeItem(UNSENT)
    next.setUser(user.current, expired.current)
  }

  const controller: AccountController = {
    info,
    linked,
    ...sync,
    stuck,
    list,
    listError,
    currentId: engine.current?.currentItem() ?? null,
    awaitLogin: () => setAwaiting(true),
    async sendLink(email) {
      try {
        await accountApi.sendLink(email)
        setAwaiting(true)
        return null
      } catch (err) {
        return messageOf(err)
      }
    },
    loadList: () => void loadList(),
    open,
    openStuck,
    remove,
    saveCopy: () => engine.current!.saveCopy(),
    retry: () => engine.current!.retry(),
    async signOut(force = false) {
      const owner = user.current
      if (!owner) return true
      if (!(await sendAll()) && !force) return false
      try {
        await accountApi.logout()
      } catch (err) {
        fail(err)
        return true
      }
      leave()
      engine.current!.setUser(null)
      opts.current.say('Você saiu da conta. O mapa continua aberto neste navegador.')
      return true
    },
    async deleteAccount() {
      const owner = user.current
      if (!owner) return
      await engine.current!.flush() // nenhum envio no ar pode terminar depois da exclusão
      try {
        await accountApi.deleteAccount(owner.id)
      } catch (err) {
        return fail(err)
      }
      leave()
      await wipe(owner.id)
      opts.current.say('Conta excluída, com todos os mapas salvos nela. O mapa em tela continua aberto neste navegador.')
    },
    async clearLocal(force = false) {
      const sent = await sendAll()
      // sem armazenamento legível, não há cópia a perder
      if (!force && (!sent || (await docStore.hasUnsent().catch(() => false)))) return false
      if (user.current && sent) {
        // Tudo confirmado: o sincronizador não tem o que regravar e continua sabendo de qual item é o mapa em tela.
        writeLink(null)
        relink.current = true
        await docStore.clear().catch(() => {})
        browserStorage()?.removeItem(UNSENT)
      } else await wipe()
      return true
    },
  }

  return {
    controller,
    changed: (tree: SubmapTree) => engine.current?.changed(tree),
    generated: (tree: SubmapTree) => engine.current?.generated(tree),
    adopted: (tree: SubmapTree) => engine.current?.adopted(tree),
    isSaved: (tree: SubmapTree) => engine.current?.isSaved(tree) ?? false,
  }
}
