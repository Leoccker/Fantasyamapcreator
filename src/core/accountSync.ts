// Sincronizador de "Meus mapas": guarda a árvore em tela no navegador e na conta. Api, armazenamento e relógio são
// injetados, como em autosave.ts. Regra que vale mais que as outras: na dúvida, vira outro item; nunca sobrescreve.
import {
  AccountApiError,
  type AccountApi,
  type AccountInfo,
  type AccountLink,
  type AccountUser,
  type DocStore,
  type LocalRecord,
} from './account'
import { parseMapDoc, toMapDoc, type MapDoc } from './mapDoc'
import { newMapId, type SubmapTree } from './submapTree'
import type { World } from './world'

export type SyncState =
  | 'off'
  /** Mapa só gerado, ainda fora da lista. */
  | 'idle'
  | 'saving'
  | 'saved'
  | 'offline'
  | 'expired'
  | 'conflict'
  | 'deleted'
  | 'full'
  | 'too_large'
  | 'foreign'
  | 'error'

/** Mapa fora da tela cujas mudanças só existem neste navegador e não sobem sozinhas. */
export interface StuckMap {
  itemId: string
  name: string
  state: SyncState
  /** Guarda essas mudanças como item novo da conta. */
  saveCopy(): void
  /** Passa a cuidar do mapa como o que vai para a tela; null se ele não está mais preso. Chamar logo antes de `changed`. */
  open(): SubmapTree | null
  /** Joga essas mudanças fora; o item da conta, se existir, fica como está. */
  discard(): void
}

export interface SyncStore extends DocStore {
  /** Esta aba passou a cuidar do conteúdo deste registro: pode gravar por cima dele. */
  assume(record: LocalRecord): void
  /** Grava `record`, a não ser que um registro do usuário satisfaça `same`: aí só o devolve. Atômico entre abas. */
  putNew(record: LocalRecord, same: (r: LocalRecord) => boolean): Promise<LocalRecord | null>
}

export interface AccountSyncDeps {
  api: AccountApi
  store: SyncStore
  now(): number
  setTimer(fn: () => void, ms: number): () => void
  onState(state: SyncState, detail: string | null): void
  onLink(link: AccountLink | null): void
  onStuck(maps: StuckMap[]): void
}

export interface BoundItem {
  itemId: string
  rev: number
  userId: string
  dirty: boolean
}

export interface AccountSync {
  setUser(user: AccountUser | null, expired?: boolean): void
  /** Árvore em tela, a cada mudança (com o nó ativo já sincronizado). */
  changed(tree: SubmapTree): void
  /** A árvore é só gerada: fica fora da lista até mudar. Chamar antes de `changed`. */
  generated(tree: SubmapTree): void
  /** A IA trocou o mapa inteiro mantendo o rootId: passa a ser outro item. Chamar antes de `changed`. */
  adopted(tree: SubmapTree): void
  /** A árvore veio do item (servidor ou registro local). Chamar antes de `changed`. */
  bind(tree: SubmapTree, item: BoundItem): void
  /** Conflito, excluído, de outra conta ou só gerado: guarda o que está em tela como item novo. */
  saveCopy(): void
  /** O item foi excluído por esta aba: o mapa em tela só volta a ser salvo com `saveCopy` ou ao trocar de mapa. */
  detach(itemId: string): void
  /** Grava local e envia tudo o que estiver pendente; resolve true se nada ficou sem confirmar. */
  flush(): Promise<boolean>
  /** Rede voltou, abriu vaga na conta ou a pessoa pediu para tentar de novo. */
  retry(): void
  /** O servidor confirmou exatamente esta árvore. */
  isSaved(tree: SubmapTree): boolean
  /** Item da árvore em tela. */
  currentItem(): string | null
  /** O item da árvore em tela, se ela tem mudanças de uma conta que o servidor não confirmou. */
  unsent(): BoundItem | null
  dispose(): void
}

const LOCAL_MS = 500
const SEND_MS = 5_000
const SEND_MAX_MS = 30_000
const RETRY_MAX_MS = 60_000
/** Armazenamento que não responde não pode segurar o envio. */
const LOOKUP_MS = 3_000
const LOCAL_FAILED = 'Não foi possível guardar este mapa neste navegador.'

interface Item {
  id: string
  /** Dono; null = de nenhuma conta (sem login, excluído por esta aba ou já substituído por uma cópia). */
  userId: string | null
  /** false = só gerado. */
  listed: boolean
  /** Última revisão confirmada; 0 = nunca enviado. */
  rev: number
  /** Conteúdo atual e o último confirmado pelo servidor (ver `signature`). */
  sig: string
  sentSig: string | null
  /** Conteúdo em si; solto quando o item sai da tela já confirmado. */
  tree: SubmapTree | null
  doc: { sig: string; data: MapDoc } | null
  /** Envio sem resposta definitiva: repetir o mesmo corpo primeiro, senão a resposta perdida vira um conflito falso. */
  unsure: { sig: string; data: MapDoc } | null
  /** Parado até alguém decidir. */
  hold: 'conflict' | 'deleted' | 'full' | 'too_large' | 'foreign' | 'error' | null
  failed: 'offline' | 'busy' | 'error' | null
  fails: number
  detail: string | null
  sending: Promise<void> | null
  /** O que o registro local guarda. */
  stored: string | null
  local: 'none' | 'ok' | 'failed'
  /** Item copiado: o registro dele nesta mesma conta sai quando a cópia estiver guardada. */
  replaces: string | null
  /** Última mudança, e a primeira ainda não enviada. */
  last: number
  since: number | null
  /** Árvore de raiz desconhecida, ou trocada pela IA, como chegou: pode ser um mapa que a conta já tem (ver `lookup`). */
  arrived: SubmapTree | null
  /** Procura em andamento: até ela terminar, nada é gravado nem enviado. */
  looking: Promise<void> | null
  cancelLocal: (() => void) | null
  cancelSend: (() => void) | null
}

export function createAccountSync(deps: AccountSyncDeps): AccountSync {
  const { api, store, now } = deps
  const items = new Map<string, Item>()
  const byRoot = new Map<string, Item>()
  const worldIds = new WeakMap<World, number>()
  let worldSeq = 0
  let user: AccountUser | null = null
  let expired = false
  /** De quem são os mapas novos: o usuário, quem estava aqui antes de a sessão expirar, ou o dono do item aberto no boot. */
  let owner: string | null = null
  /** O servidor já disse quem está na conta; até lá, `owner` é um palpite e nada é enviado nem apagado. */
  let answered = false
  /** Muda a cada troca de usuário: um 401 de antes não derruba a sessão de agora. */
  let epoch = 0
  let current: Item | null = null
  let disposed = false
  /** Todas as gravações locais em fila: a cópia é gravada sempre antes de o original sair. */
  let queue: Promise<unknown> = Promise.resolve()
  let resuming: Promise<unknown> = Promise.resolve()
  let shown: string | undefined
  let linked: string | undefined
  let stuckShown = '[]'

  /** Muda com o conjunto de nós, a referência de um World ou `edited`; navegar não muda. Texto: não segura Worlds na memória. */
  function signature(tree: SubmapTree): string {
    const nodes = Object.values(tree.nodes).map((n) => {
      let id = worldIds.get(n.world)
      if (id === undefined) worldIds.set(n.world, (id = ++worldSeq))
      return `${n.id}:${id}:${n.edited}`
    })
    return `${tree.rootId}|${nodes.join('|')}`
  }

  const dirty = (it: Item) => it.sig !== it.sentSig || it.unsure !== null
  const isForeign = (it: Item) => user !== null && it.userId !== null && it.userId !== user.id
  const canSend = (it: Item) => user !== null && it.userId === user.id && it.listed && !it.hold && !it.looking && dirty(it)

  function add(init: Partial<Item> & Pick<Item, 'sig'>): Item {
    const it: Item = {
      id: newMapId(),
      userId: null,
      listed: true,
      rev: 0,
      sentSig: null,
      tree: null,
      doc: null,
      unsure: null,
      hold: null,
      failed: null,
      fails: 0,
      detail: null,
      sending: null,
      stored: null,
      local: 'none',
      replaces: null,
      last: now(),
      since: now(),
      arrived: null,
      looking: null,
      cancelLocal: null,
      cancelSend: null,
      ...init,
    }
    items.set(it.id, it)
    return it
  }

  /**
   * O mapa restaurado volta igual ao que saiu, então o conteúdo exato vale mais que o rootId, que uma cópia ou uma
   * troca da IA divide com o original.
   */
  function find(rootId: string, sig: string): Item | undefined {
    const root = byRoot.get(rootId)
    if (root?.sig === sig) return root
    for (const it of items.values()) if (it.sig === sig) return it
    return root
  }

  function docOf(it: Item): MapDoc | null {
    if (it.doc?.sig !== it.sig && it.tree) it.doc = { sig: it.sig, data: toMapDoc(it.tree) }
    return it.doc?.sig === it.sig ? it.doc.data : null
  }

  function cancelTimers(it: Item) {
    it.cancelLocal?.()
    it.cancelSend?.()
    it.cancelLocal = it.cancelSend = null
  }

  /** Tira o item de circulação: respostas e gravações dele deixam de valer. */
  function retire(it: Item) {
    cancelTimers(it)
    it.userId = null
    it.sentSig = null
    items.delete(it.id)
    for (const [root, other] of byRoot) if (other === it) byRoot.delete(root)
  }

  const storedKey = (it: Item) => `${it.sig}|${it.rev}|${dirty(it)}`
  /** Depois de `dispose` nada é gravado: uma resposta atrasada recriaria o registro que alguém acabou de apagar. */
  const needsLocal = (it: Item) => !disposed && it.userId !== null && it.listed && !it.looking && it.stored !== storedKey(it)

  function writeLocal(it: Item) {
    it.cancelLocal?.()
    it.cancelLocal = null
    const doc = needsLocal(it) && docOf(it)
    if (!doc) return
    const key = storedKey(it)
    const record: LocalRecord = { userId: it.userId!, itemId: it.id, rev: it.rev, dirty: dirty(it), savedAt: now(), doc }
    it.stored = key
    queue = queue.then(async () => {
      let ok = true
      try {
        await store.put(record)
      } catch {
        ok = false
      }
      if (it.replaces && (ok || !record.dirty)) {
        // se o original voltou a ser aberto, o registro já é o dele
        const gone = items.has(it.replaces) || (await store.remove(record.userId, it.replaces).then(() => true, () => false))
        if (gone) it.replaces = null
      }
      it.local = ok ? 'ok' : 'failed'
      if (!ok && it.stored === key) it.stored = null
      refresh()
    })
  }

  function scheduleLocal(it: Item) {
    if (it.cancelLocal || !needsLocal(it)) return
    it.cancelLocal = deps.setTimer(() => writeLocal(it), LOCAL_MS)
  }

  function scheduleSend(it: Item) {
    if (disposed || it.sending || !canSend(it)) return
    if (it.fails && it.cancelSend) return // uma edição não encurta a espera entre tentativas
    it.cancelSend?.()
    const at = it.fails
      ? now() + Math.min(RETRY_MAX_MS, SEND_MS * 2 ** (it.fails - 1))
      : Math.min(it.last + SEND_MS, (it.since ?? it.last) + SEND_MAX_MS)
    it.cancelSend = deps.setTimer(() => void send(it), Math.max(0, at - now()))
  }

  function send(it: Item): Promise<void> {
    if (it.sending) return it.sending
    if (!canSend(it)) return Promise.resolve()
    it.cancelSend?.()
    it.cancelSend = null
    const doc = docOf(it)
    const job = it.unsure ?? (doc && { sig: it.sig, data: doc })
    if (!job) return Promise.resolve()
    const uid = user!.id
    const sentIn = epoch
    it.unsure = job
    if (job.sig === it.sig) it.since = null
    it.sending = api
      .save(uid, it.id, job.data, it.rev)
      .then(
        ({ rev }) => {
          if (it.userId !== uid) return
          it.rev = rev
          it.sentSig = job.sig
          it.unsure = it.failed = it.detail = null
          it.fails = 0
          // quem saiu da conta só deixa aqui o registro do mapa aberto (e o que não foi enviado)
          if (owner !== uid && it !== current && !dirty(it)) forgetLocal(it, uid)
          else writeLocal(it)
        },
        (e: unknown) => {
          if (it.userId !== uid) return
          const code = e instanceof AccountApiError ? e.code : 'error'
          if (code === 'session' || code === 'other_user') {
            if (sentIn === epoch) expire()
            return
          }
          it.detail = e instanceof Error ? e.message : null
          if (code === 'conflict' || code === 'deleted' || code === 'full' || code === 'too_large' || code === 'invalid') {
            it.hold = code === 'invalid' ? 'error' : code
            it.unsure = it.failed = null
            it.fails = 0
          } else {
            it.failed = code === 'offline' || code === 'busy' ? code : 'error'
            it.fails++
          }
        },
      )
      .then(() => {
        it.sending = null
        writeLocal(it)
        scheduleSend(it)
        release(it)
        refresh()
      })
    refresh()
    return it.sending
  }

  function forgetLocal(it: Item, userId: string) {
    it.cancelLocal?.()
    it.cancelLocal = null
    it.stored = storedKey(it) // não regravar
    it.local = 'none'
    removeLocal(userId, it.id)
  }

  function removeLocal(userId: string, itemId: string) {
    queue = queue.then(() => store.remove(userId, itemId)).catch(() => {})
  }

  /** Fora da tela, a árvore sai da memória com o desfazer dela: fica o documento, se há o que enviar, ou só a identidade. */
  function release(it: Item) {
    if (it === current) return
    if (it.userId && dirty(it)) docOf(it)
    else it.doc = null
    it.tree = it.arrived = null
  }

  function show(it: Item) {
    if (it === current) return
    const prev = current
    current = it
    // de volta à tela, o registro local pode ter sido apagado ao sair da conta
    if (it.local === 'none') it.stored = null
    if (!prev) return
    writeLocal(prev)
    if (!prev.fails) void send(prev)
    release(prev)
  }

  /** Mapa sem dono em tela passa a ser de quem está na conta. */
  function claim(it: Item) {
    if (!owner || it.userId || !it.listed || it.hold) return
    it.userId = owner
    if (it.arrived) it.looking = lookup(it, it.arrived, owner)
  }

  /**
   * Um mapa que volta por outro caminho (a sessão da IA, por exemplo) é o mesmo item, se o conteúdo for o mesmo. Procurar
   * e gravar são um passo só: duas abas recebem a mesma troca da IA ao mesmo tempo.
   */
  async function lookup(it: Item, arrived: SubmapTree, userId: string) {
    const sig = signature(arrived)
    const record: LocalRecord = { userId, itemId: it.id, rev: 0, dirty: true, savedAt: now(), doc: toMapDoc(arrived) }
    const same = (r: LocalRecord) => isFree(r) && sameContent(r, record)
    const work = queue.then(() => store.putNew(record, same))
    queue = work.catch(() => {})
    let cancel = () => {}
    const late = new Promise<undefined>((resolve) => (cancel = deps.setTimer(() => resolve(undefined), LOOKUP_MS)))
    const found = await Promise.race([work, late]).catch(() => undefined)
    cancel()
    it.looking = it.arrived = null
    if (disposed || items.get(it.id) !== it) return
    if (found === null) {
      it.local = 'ok'
      it.stored = `${sig}|0|true` // `storedKey` do que acabou de ser gravado
    }
    // a lista pode ter aberto o item encontrado durante a leitura
    const target = found && isFree(found) ? join(it, items.get(found.itemId) ?? fromRecord(found), sig) : it
    if (target === current) {
      scheduleLocal(target)
      scheduleSend(target)
    } else if (dirty(target)) {
      writeLocal(target)
      void send(target)
    }
    release(target)
    refresh()
  }

  /** O registro não é de um mapa que esta aba já abriu nem de um original esperando a cópia dele. */
  function isFree(r: LocalRecord): boolean {
    const known = items.get(r.itemId)
    return (!known || known.sig === recordSig(r.itemId)) && ![...items.values()].some((i) => i.replaces === r.itemId)
  }

  /** `it` chegou com o conteúdo de `target` (`arrived`) e passa a ser ele; o que mudou desde então é uma edição do item. */
  function join(it: Item, target: Item, arrived: string): Item {
    const was = target.sig
    const stored = target.stored === storedKey(target)
    if (target.sentSig === was) target.sentSig = arrived
    if (target.unsure?.sig === was) target.unsure.sig = arrived // o mesmo objeto do envio no ar
    if (target.doc) target.doc.sig = arrived
    target.sig = arrived
    // quem saiu da conta durante a leitura teve os registros limpos apagados
    target.stored = stored && owner === target.userId ? storedKey(target) : null
    target.sig = it.sig
    target.tree = it.tree
    if (it.doc?.sig === it.sig) target.doc = it.doc
    target.last = it.last
    target.since = it.since
    for (const [root, other] of byRoot) if (other === it) byRoot.set(root, target)
    if (current === it) current = target
    retire(it)
    return target
  }

  const recordSig = (itemId: string) => `registro:${itemId}`

  /** Item de outra sessão: só o registro, sem árvore aberta nesta aba. */
  function fromRecord(r: LocalRecord): Item {
    const sig = recordSig(r.itemId)
    const it = add({ id: r.itemId, userId: r.userId, rev: r.rev, sig, sentSig: r.dirty ? null : sig, doc: { sig, data: r.doc }, local: 'ok' })
    it.stored = storedKey(it)
    store.assume(r)
    return it
  }

  /** Mesmo conteúdo em um item novo. O original só sai se for desta conta: o de outra pessoa fica como está. */
  function fork(old: Item, userId: string): Item {
    const it = add({ sig: old.sig, tree: old.tree, doc: old.doc, userId, replaces: old.id })
    if (!isForeign(old)) retire(old)
    writeLocal(it)
    return it
  }

  function expire() {
    epoch++
    user = null
    expired = true
    for (const it of items.values()) {
      it.cancelSend?.()
      it.cancelSend = null
    }
    refresh()
  }

  /** Ao sair da conta, apaga as cópias já confirmadas, menos a do mapa aberto. O que não foi enviado fica. */
  function leave(userId: string) {
    for (const it of items.values()) {
      if (it.userId !== userId) continue
      writeLocal(it)
      if (it !== current && !dirty(it)) it.local = 'none'
    }
    queue = queue
      .then(async () => {
        for (const r of await store.all(userId)) {
          const it = items.get(r.itemId)
          if (!r.dirty && owner !== userId && !(it && (it === current || dirty(it)))) await store.remove(userId, r.itemId)
        }
      })
      .catch(() => {})
  }

  /** Envia o que ficou de outras sessões neste navegador. */
  async function resume(userId: string) {
    const started = epoch
    await queue
    const records = await store.all(userId).catch((): LocalRecord[] => [])
    if (epoch !== started) return
    const old: Item[] = []
    for (const r of records) {
      if (r.dirty && !items.has(r.itemId) && isFree(r)) old.push(fromRecord(r))
    }
    // um por vez: a conta tem limite de envios por minuto
    for (const it of old) {
      if (epoch !== started) return
      await send(it)
    }
  }

  function stuck(): StuckMap[] {
    return [...items.values()]
      .filter((it) => it !== current && it.hold && user && it.userId === user.id && dirty(it))
      .map((it) => {
        const userId = user!.id
        const valid = () => items.get(it.id) === it && user?.id === userId
        return {
          itemId: it.id,
          name: nameOf(docOf(it)),
          state: it.hold!,
          saveCopy() {
            if (!valid()) return
            void send(fork(it, userId))
            refresh()
          },
          open() {
            const doc = valid() && docOf(it)
            if (!doc) return null
            const tree = parseMapDoc(doc)
            byRoot.set(tree.rootId, it)
            return tree
          },
          discard() {
            if (!valid()) return
            retire(it)
            removeLocal(userId, it.id)
            refresh()
          },
        }
      })
  }

  function stateOf(it: Item | null): SyncState {
    if (!user) return expired ? 'expired' : 'off'
    if (!it) return 'idle'
    if (isForeign(it)) return 'foreign'
    if (it.hold) return it.hold
    if (!it.listed) return 'idle'
    if (!dirty(it)) return 'saved'
    if (it.failed === 'error' || (it.failed && it.local === 'failed')) return 'error'
    return it.failed === 'offline' ? 'offline' : 'saving'
  }

  function refresh() {
    if (disposed) return
    const state = stateOf(current)
    const maps = stuck()
    // "cheio" pode ser a lista, o espaço da conta ou o do servidor: só a resposta diz qual
    const reason = state === 'error' || state === 'full' ? current!.detail : null
    const detail = [current?.local === 'failed' && LOCAL_FAILED, reason].filter(Boolean).join(' ') || null
    const link = current?.userId && current.local === 'ok' ? { userId: current.userId, itemId: current.id } : null
    // sem link, um recarregar cai no autosave; com link, no registro local
    if (current && linked !== JSON.stringify(link)) {
      linked = JSON.stringify(link)
      deps.onLink(link)
    }
    if (shown !== `${state}|${detail}`) {
      shown = `${state}|${detail}`
      deps.onState(state, detail)
    }
    if (stuckShown !== JSON.stringify(maps)) {
      stuckShown = JSON.stringify(maps)
      deps.onStuck(maps)
    }
  }

  return {
    setUser(next, wasExpired = false) {
      if (next && user?.id === next.id) {
        user = next
        return
      }
      const before = answered ? owner : null
      answered = true
      epoch++
      user = next
      expired = !next && wasExpired
      owner = next?.id ?? (expired ? owner : null)
      if (before && before !== owner) leave(before)
      for (const it of items.values()) {
        it.cancelSend?.()
        it.cancelSend = null
        it.failed = null
        it.fails = 0
        if (it.hold === 'full') it.hold = null
      }
      if (current) {
        claim(current)
        scheduleLocal(current)
      }
      for (const it of items.values()) void send(it)
      if (next) resuming = resume(next.id)
      refresh()
    },

    changed(tree) {
      const sig = signature(tree)
      let it = find(tree.rootId, sig)
      if (!it) it = add({ sig, arrived: tree })
      else if (it.sig !== sig) {
        // editar um mapa de outra conta não mexe no registro do dono; só entra nesta conta com saveCopy
        if (isForeign(it)) it = add({ sig, hold: 'foreign' })
        else {
          if (!dirty(it)) it.since = null
          it.sig = sig
          it.listed = true
          it.last = now()
          it.since ??= now()
          if (it.hold === 'too_large' || it.hold === 'error') it.hold = null
        }
      }
      it.tree = tree
      byRoot.set(tree.rootId, it)
      show(it)
      claim(it)
      scheduleLocal(it)
      scheduleSend(it)
      refresh()
    },

    generated(tree) {
      const sig = signature(tree)
      if (find(tree.rootId, sig)?.sig !== sig) byRoot.set(tree.rootId, add({ sig, listed: false }))
    },

    adopted(tree) {
      const sig = signature(tree)
      if (find(tree.rootId, sig)?.sig !== sig) byRoot.set(tree.rootId, add({ sig, arrived: tree }))
    },

    bind(tree, item) {
      const sig = signature(tree)
      const old = items.get(item.itemId)
      if (old?.sig === sig) return
      if (old) {
        // mudanças do mesmo item que não subiram e não estão em tela: ninguém decidiu descartá-las
        if (old !== current && old.userId && dirty(old)) void send(fork(old, old.userId))
        else retire(old)
      }
      const { userId, rev } = item
      if (!answered) owner = userId
      const it = add({ id: item.itemId, sig, tree, userId, rev, sentSig: item.dirty ? null : sig, local: 'ok' })
      byRoot.set(tree.rootId, it)
      writeLocal(it)
    },

    saveCopy() {
      if (!current) return
      let it = current
      if (!it.listed) {
        it.listed = true
        claim(it)
        writeLocal(it)
      } else if (user && (isForeign(it) || it.hold === 'conflict' || it.hold === 'deleted' || it.hold === 'foreign')) {
        const old = it
        it = current = fork(old, user.id)
        byRoot.set(it.tree!.rootId, it)
        release(old)
      }
      void send(it)
      refresh()
    },

    detach(itemId) {
      const it = items.get(itemId)
      const userId = it?.userId ?? user?.id
      if (it) {
        cancelTimers(it)
        it.userId = it.sentSig = it.unsure = null
        it.hold = 'deleted'
        it.stored = null
        it.local = 'none'
        release(it)
      }
      if (userId) removeLocal(userId, itemId)
      refresh()
    },

    async flush() {
      const round = () => Promise.all([...items.values()].filter(canSend).map(send))
      // tudo começa antes do primeiro await: ao fechar a página não há depois
      for (const it of items.values()) writeLocal(it)
      const first = round()
      await resuming
      await Promise.all([...items.values()].map((it) => it.looking))
      for (const it of items.values()) writeLocal(it)
      await first
      // mudanças feitas durante o envio
      for (let n = 0; n < 3 && [...items.values()].some((it) => canSend(it) && !it.failed); n++) await round()
      await queue
      return ![...items.values()].some((it) => it.listed && it.userId && (!owner || it.userId === owner) && dirty(it))
    },

    retry() {
      for (const it of items.values()) {
        if (it.hold === 'full' || it.hold === 'error') it.hold = null
        it.fails = 0
        void send(it)
      }
      refresh()
    },

    isSaved(tree) {
      const sig = signature(tree)
      return [...items.values()].some((it) => it.sig === sig && it.userId !== null && !it.hold && !dirty(it))
    },

    currentItem: () => (current?.userId && current.listed ? current.id : null),

    unsent() {
      const it = current
      return it?.userId && it.listed && dirty(it) ? { itemId: it.id, rev: it.rev, userId: it.userId, dirty: true } : null
    },

    dispose() {
      for (const it of items.values()) {
        it.looking = null
        writeLocal(it)
        cancelTimers(it)
      }
      disposed = true
    },
  }
}

/**
 * Mesmos mapas, com o mesmo conteúdo. Não contam a ordem das chaves, que muda ao reabrir, nem `edited`, que se perde
 * no caminho pela sessão da IA.
 */
function sameContent(a: LocalRecord, b: LocalRecord): boolean {
  const maps = a.doc?.maps
  if (!Array.isArray(maps) || maps[0]?.id !== b.doc.maps[0].id || maps.length !== b.doc.maps.length) return false
  const plain = (doc: MapDoc) => Object.fromEntries((JSON.parse(JSON.stringify(doc)) as MapDoc).maps.map((m) => [m.id, { ...m, edited: null }]))
  return sameValue(plain(a.doc), plain(b.doc))
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a === b
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  )
}

/** O registro local pode estar estragado: o nome é só para o aviso. */
function nameOf(doc: MapDoc | null): string {
  const world = doc?.maps?.[0]?.world as Partial<World> | undefined
  return world?.settings?.title?.trim() || world?.seed || 'mapa sem nome'
}

export interface AccountBoot {
  info: AccountInfo | null
  opened: { tree: SubmapTree; item: BoundItem } | null
  expired: boolean
}

/** Limite do boot inteiro: depois disso vale o que está neste navegador. */
const BOOT_MS = 3_000

export async function bootAccount(link: AccountLink, api: AccountApi, store: SyncStore): Promise<AccountBoot> {
  const { userId, itemId } = link
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AccountApiError('offline', 'O servidor demorou a responder.')), BOOT_MS)
  })
  late.catch(() => {})
  const within = <T>(p: Promise<T>) => Promise.race([p, late])
  let info: AccountInfo | null = null
  let expired = false
  const onServer = async <T>(call: Promise<T>): Promise<T | null> => {
    try {
      return await within(call)
    } catch (e) {
      if (e instanceof AccountApiError && e.code === 'session') expired = true
      return null
    }
  }

  try {
    const [me, records] = await Promise.all([onServer(api.me()), within(store.all(userId)).catch((): LocalRecord[] => [])])
    info = me
    const record = records.find((r) => r.itemId === itemId)
    let local: AccountBoot['opened'] = null
    if (record) {
      try {
        local = { tree: parseMapDoc(record.doc), item: { itemId, rev: record.rev, userId, dirty: record.dirty } }
        store.assume(record)
      } catch {
        // mudanças ilegíveis (de uma versão mais nova?): abrir o item por cima apagaria o registro
        if (record.dirty) return { info, opened: null, expired }
      }
    }
    if (local?.item.dirty || info?.user?.id !== userId) return { info, opened: local, expired }

    if (local) {
      const list = await onServer(api.list(userId))
      const saved = list?.maps.find((m) => m.id === itemId)
      // sumiu da conta: vai como pendente, para o servidor responder "excluído" em vez de a tela dizer "salvo"
      if (list && !saved) local.item.dirty = true
      if (!saved || saved.rev <= local.item.rev) return { info, opened: local, expired }
    }
    const loaded = await onServer(api.load(userId, itemId))
    if (loaded) {
      try {
        return { info, opened: { tree: parseMapDoc(loaded.doc), item: { itemId, rev: loaded.rev, userId, dirty: false } }, expired }
      } catch {
        // versão que este app não lê: fica a local
      }
    }
    return { info, opened: local, expired }
  } finally {
    clearTimeout(timer)
  }
}
