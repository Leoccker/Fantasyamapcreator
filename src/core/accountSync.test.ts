import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountApiError, type AccountApi, type AccountErrorCode, type AccountInfo, type AccountLink, type LocalRecord } from './account'
import { bootAccount, createAccountSync, type StuckMap, type SyncState, type SyncStore } from './accountSync'
import { generate } from './generate'
import { createHistory } from './history'
import { parseMapDoc, toMapDoc, type MapDoc } from './mapDoc'
import { patchSettings } from './settings'
import { createSubmapTree, insertChild, setNodeWorld, type SubmapTree } from './submapTree'

const world = generate({ seed: 'sync', width: 400, height: 300, continents: 1, waterPct: 50, cellCount: 1000, kingdoms: 1 })
const titled = (title: string) => patchSettings(world, { title })
const map = (title: string) => createSubmapTree(titled(title), false, createHistory())
/** Edita a raiz. */
const edit = (t: SubmapTree, title: string) => setNodeWorld(t, t.rootId, titled(title), true)
const docTitle = (d: MapDoc | undefined) => (d?.maps?.[0].world as typeof world | undefined)?.settings.title
const A = { id: 'ana', email: 'a@example.com' }
const B = { id: 'bia', email: 'b@example.com' }

/** Servidor falso com as regras do contrato (rev, sha igual, conflito, excluído, cheio). */
function fakeServer() {
  const maps = new Map<string, { rev: number; json: string }>()
  const s = {
    maps,
    calls: [] as string[],
    fail: null as AccountErrorCode | null,
    /** Grava, mas a resposta não chega. */
    loseReply: false,
    limit: 50,
    /** Segura as respostas até alguém soltar. */
    hold: null as Promise<void> | null,
    info: { enabled: true, google: true, email: true, user: A } as AccountInfo,
    title: (id: string, user = A.id) => {
      const m = maps.get(`${user}/${id}`)
      return m && docTitle(JSON.parse(m.json))
    },
    /** Outro aparelho gravou. */
    other: (id: string, tree: SubmapTree, user = A.id) => {
      const rev = (maps.get(`${user}/${id}`)?.rev ?? 0) + 1
      maps.set(`${user}/${id}`, { rev, json: JSON.stringify(toMapDoc(tree)) })
      return rev
    },
    titles: (user = A.id) => [...maps.keys()].filter((k) => k.startsWith(`${user}/`)).map((k) => s.title(k.slice(user.length + 1), user)),
  }
  const gate = async (what: string) => {
    s.calls.push(what)
    if (s.hold) await s.hold
    if (s.fail) throw new AccountApiError(s.fail, `erro ${s.fail}`)
  }
  const api: AccountApi = {
    me: async () => (await gate('me'), s.info),
    sendLink: async () => {},
    logout: async () => {},
    deleteAccount: async () => {},
    list: async (u) => {
      await gate('list')
      const mine = [...maps].filter(([k]) => k.startsWith(`${u}/`))
      return { maxMaps: 50, maps: mine.map(([k, m]) => ({ id: k.slice(u.length + 1), name: '', submaps: 0, rev: m.rev, bytes: 1, updatedAt: 0 })) }
    },
    load: async (u, id) => {
      await gate('load')
      const m = maps.get(`${u}/${id}`)
      if (!m) throw new AccountApiError('deleted', 'x')
      return { doc: JSON.parse(m.json), rev: m.rev }
    },
    save: async (u, id, doc, base) => {
      const json = JSON.stringify(doc)
      await gate(`save ${docTitle(doc)} ${base}`)
      const key = `${u}/${id}`
      const m = maps.get(key)
      if (m?.json === json) return { rev: m.rev }
      if (!m && base > 0) throw new AccountApiError('deleted', 'x')
      if (m && m.rev !== base) throw new AccountApiError('conflict', 'x')
      if (!m && maps.size >= s.limit) throw new AccountApiError('full', 'x')
      maps.set(key, { rev: base + 1, json })
      if (s.loseReply) throw new AccountApiError('offline', 'x')
      return { rev: base + 1 }
    },
    remove: async (u, id) => void maps.delete(`${u}/${id}`),
  }
  return Object.assign(s, { api })
}

function fakeStore() {
  const data = new Map<string, LocalRecord>()
  const s = {
    data,
    log: [] as string[],
    broken: false,
    get: (id: string, user = A.id) => data.get(`${user}/${id}`),
    all: async (u: string) => [...data.values()].filter((r) => r.userId === u),
    put: async (r: LocalRecord) => {
      s.log.push(`put ${r.itemId} ${docTitle(r.doc)}`)
      if (s.broken) throw new Error('cheio')
      data.set(`${r.userId}/${r.itemId}`, structuredClone(r))
    },
    remove: async (u: string, id: string) => {
      s.log.push(`remove ${id}`)
      data.delete(`${u}/${id}`)
    },
    clear: async () => data.clear(),
    assumed: [] as string[],
    assume: (r: LocalRecord) => void s.assumed.push(r.itemId),
    putNew: async (r: LocalRecord, same: (r: LocalRecord) => boolean) => {
      await s.all(r.userId) // onde os testes seguram ou derrubam a leitura
      const found = [...data.values()].find((x) => x.userId === r.userId && same(x))
      if (!found) await s.put(r)
      return found ?? null
    },
  }
  return s satisfies SyncStore
}

function setup(server = fakeServer(), store = fakeStore()) {
  const states: SyncState[] = []
  const out = { state: null as SyncState | null, detail: null as string | null, link: undefined as AccountLink | null | undefined, stuck: [] as StuckMap[] }
  const sync = createAccountSync({
    api: server.api,
    store,
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return () => clearTimeout(t)
    },
    onState: (state, detail) => {
      states.push(state)
      Object.assign(out, { state, detail })
    },
    onLink: (link) => (out.link = link),
    onStuck: (maps) => (out.stuck = maps),
  })
  return { server, store, sync, out, states }
}
type Ctx = ReturnType<typeof setup>

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const saves = (c: { server: ReturnType<typeof fakeServer> }) => c.server.calls.filter((x) => x.startsWith('save'))

/** Mapa “um” já salvo na conta e em tela. */
async function opened(c: Ctx = setup()) {
  c.sync.setUser(A)
  const tree = map('um')
  c.sync.changed(tree)
  await wait(5_000)
  const id = c.sync.currentItem()!
  expect([c.out.state, c.server.title(id), c.store.get(id)?.dirty]).toEqual(['saved', 'um', false])
  return { ...c, tree, id }
}

/** O mapa “um” com a edição “meu” em conflito com “deles”. */
async function inConflict() {
  const c = await opened()
  c.server.other(c.id, map('deles'))
  const mine = edit(c.tree, 'meu')
  c.sync.changed(mine)
  await wait(5_000)
  expect(c.out.state).toBe('conflict')
  return { ...c, mine }
}

const record = (id: string, title: string, over: Partial<LocalRecord> = {}): LocalRecord => ({
  userId: A.id,
  itemId: id,
  rev: 1,
  dirty: true,
  savedAt: 1,
  doc: toMapDoc(map(title)),
  ...over,
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('quando grava', () => {
  it('local 500 ms depois da mudança; servidor 5 s depois da última', async () => {
    const c = await opened()
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(499)
    expect(docTitle(c.store.get(c.id)!.doc)).toBe('um')
    await wait(1)
    expect([docTitle(c.store.get(c.id)!.doc), c.store.get(c.id)!.dirty]).toEqual(['dois', true])
    await wait(2_500)
    c.sync.changed(edit(c.tree, 'três'))
    await wait(4_999)
    expect(c.server.title(c.id)).toBe('um')
    expect(c.out.state).toBe('saving')
    await wait(1)
    expect([c.server.title(c.id), c.store.get(c.id)!.dirty, c.store.get(c.id)!.rev]).toEqual(['três', false, 2])
    expect(c.out).toMatchObject({ state: 'saved', link: { userId: A.id, itemId: c.id } })
  })

  it('quem não para de editar é salvo a cada 30 s', async () => {
    const c = await opened()
    await wait(120_000) // o tempo parado não conta
    for (let k = 0; k < 9; k++) {
      c.sync.changed(edit(c.tree, `v${k}`))
      await wait(3_000)
    }
    expect(saves(c)).toHaveLength(1)
    c.sync.changed(edit(c.tree, 'v9'))
    await wait(3_000)
    expect(c.server.title(c.id)).toBe('v9')
  })

  it('mapa aberto há muito tempo: a primeira edição também espera 5 s', async () => {
    const c = setup()
    const rev = c.server.other('map-a', map('a'))
    c.sync.setUser(A)
    const tree = map('a')
    c.sync.bind(tree, { itemId: 'map-a', rev, userId: A.id, dirty: false })
    c.sync.changed(tree)
    await wait(120_000)
    c.sync.changed(edit(tree, 'b'))
    await wait(4_999)
    expect(saves(c)).toEqual([])
    await wait(1)
    expect(c.server.title('map-a')).toBe('b')
  })

  it('navegar entre submapas não grava; mexer no submapa grava a árvore inteira', async () => {
    const c = await opened()
    const withChild = insertChild(c.tree, c.tree.rootId, { id: 'map-filho', world })
    c.sync.changed(withChild)
    await wait(5_000)
    expect(saves(c)).toHaveLength(2)
    const writes = c.store.log.length
    c.sync.changed({ ...withChild, activeId: 'map-filho', nodes: { ...withChild.nodes } })
    await wait(60_000)
    expect([saves(c).length, c.store.log.length]).toEqual([2, writes])
    c.sync.changed(setNodeWorld(withChild, 'map-filho', titled('filho')))
    await wait(5_000)
    expect(JSON.parse(c.server.maps.get(`${A.id}/${c.id}`)!.json).maps).toHaveLength(2)
    expect(saves(c)).toHaveLength(3)
  })

  it('mudança durante um envio vai depois, com a rev nova, e nunca dois envios do mesmo item ao mesmo tempo', async () => {
    const c = await opened()
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    c.sync.changed(edit(c.tree, 'três'))
    c.sync.retry()
    void c.sync.flush()
    await wait(40_000)
    expect(saves(c)).toEqual(['save um 0', 'save dois 1'])
    expect(c.sync.isSaved(edit(c.tree, 'três'))).toBe(false)
    c.server.hold = null
    free()
    await wait(5_000)
    expect(saves(c)).toEqual(['save um 0', 'save dois 1', 'save três 2'])
    expect([c.out.state, c.server.title(c.id)]).toEqual(['saved', 'três'])
  })
})

describe('caminhos de troca', () => {
  it('trocar de mapa com envio pendente salva os dois, cada um no seu item', async () => {
    const c = await opened()
    c.sync.changed(edit(c.tree, 'dois'))
    c.sync.changed(map('outro')) // importado: entra na hora
    expect(c.out.link).toBeNull() // recarregar agora não pode reabrir o mapa anterior
    await wait(0)
    expect([docTitle(c.store.get(c.id)!.doc), c.server.title(c.id)]).toEqual(['dois', 'dois']) // o anterior não espera
    await wait(5_000)
    expect(c.server.title(c.id)).toBe('dois')
    expect(c.store.get(c.id)).toMatchObject({ dirty: false, rev: 2 })
    expect(c.server.titles()).toEqual(['dois', 'outro'])
    expect(c.sync.currentItem()).not.toBe(c.id)
    expect(c.out.link?.itemId).toBe(c.sync.currentItem())
  })

  it('trocar de mapa durante um envio não perde a última mudança do anterior', async () => {
    const c = await opened()
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    c.sync.changed(edit(c.tree, 'três'))
    c.sync.changed(map('outro'))
    await wait(0)
    expect(docTitle(c.store.get(c.id)!.doc)).toBe('três')
    c.server.hold = null
    free()
    await wait(10_000)
    expect(c.server.titles()).toEqual(['três', 'outro'])
  })

  it('restaurar o mapa anterior volta ao item dele', async () => {
    const c = await opened()
    c.sync.changed(map('outro'))
    await wait(5_000)
    c.sync.changed(c.tree)
    expect([c.sync.currentItem(), c.sync.isSaved(c.tree)]).toEqual([c.id, true])
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect(c.server.titles()).toEqual(['dois', 'outro'])
  })

  it('só gerado fica fora da lista até a primeira mudança; “Salvar agora” põe na hora', async () => {
    const c = setup()
    c.sync.setUser(A)
    const gen = map('gerado')
    c.sync.generated(gen)
    c.sync.changed(gen)
    await wait(60_000)
    expect([c.out.state, c.out.link, c.sync.currentItem(), c.store.log.length, saves(c).length]).toEqual(['idle', null, null, 0, 0])
    expect(await c.sync.flush()).toBe(true)
    c.sync.changed(edit(gen, 'mexido'))
    await wait(5_000)
    expect(c.server.titles()).toEqual(['mexido'])

    const other = map('outro gerado')
    c.sync.generated(other)
    c.sync.changed(other)
    c.sync.saveCopy()
    await wait(0)
    expect(c.server.titles()).toEqual(['mexido', 'outro gerado'])
    expect(c.out.state).toBe('saved')
  })

  it('IA troca o mapa inteiro com o mesmo rootId: item novo; o anterior fica intacto e pode ser restaurado', async () => {
    const c = await opened()
    const ai = createSubmapTree(titled('da IA'), false, createHistory(), c.tree.rootId)
    c.sync.adopted(ai)
    c.sync.changed(ai)
    await wait(5_000)
    expect(c.server.title(c.id)).toBe('um')
    expect(c.server.titles()).toEqual(['um', 'da IA'])
    c.sync.changed(c.tree)
    expect(c.sync.currentItem()).toBe(c.id)
    c.sync.changed(edit(c.tree, 'um b'))
    await wait(5_000)
    expect(c.server.titles()).toEqual(['um b', 'da IA'])
  })

  it('IA edita o mapa aberto: mesmo item', async () => {
    const c = await opened()
    c.sync.changed(setNodeWorld(c.tree, c.tree.rootId, titled('ajuste da IA')))
    await wait(5_000)
    expect(c.server.titles()).toEqual(['ajuste da IA'])
  })

  it('abrir da lista e editar grava no item aberto, mesmo quando dois itens têm o mesmo rootId', async () => {
    const c = await inConflict()
    c.sync.saveCopy()
    const copy = c.sync.currentItem()!
    await wait(1_000)
    const { doc, rev } = await c.server.api.load(A.id, c.id)
    const theirs = parseMapDoc({ ...doc, activeId: c.tree.rootId, maps: [{ ...doc.maps[0], id: c.tree.rootId }] })
    c.sync.bind(theirs, { itemId: c.id, rev, userId: A.id, dirty: false })
    c.sync.changed(theirs)
    expect([c.sync.currentItem(), c.out.state]).toEqual([c.id, 'saved'])
    c.sync.changed(edit(theirs, 'deles, editado'))
    await wait(5_000)
    // e restaurar a cópia volta à cópia, não ao item que divide o rootId
    c.sync.changed(c.mine)
    expect(c.sync.currentItem()).toBe(copy)
    c.sync.changed(edit(c.mine, 'meu, editado'))
    await wait(5_000)
    expect([c.server.title(c.id), c.server.title(copy)]).toEqual(['deles, editado', 'meu, editado'])
  })

  it('excluir o item aberto: não volta a ser salvo sozinho; saveCopy cria outro', async () => {
    const c = await opened()
    c.server.maps.clear()
    c.sync.detach(c.id)
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(60_000)
    expect([c.server.titles(), c.store.data.size, c.out.state, c.out.link]).toEqual([[], 0, 'deleted', null])
    expect(c.sync.isSaved(c.tree)).toBe(false)
    c.sync.saveCopy()
    await wait(1_000)
    expect(c.server.titles()).toEqual(['dois'])
    expect(c.sync.currentItem()).not.toBe(c.id)
  })

  it('excluir com um envio no ar não traz o item de volta', async () => {
    const c = await opened()
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    c.server.maps.clear()
    c.sync.detach(c.id)
    free()
    c.server.hold = null
    await wait(60_000)
    expect([c.server.titles(), c.store.data.size, c.out.state]).toEqual([[], 0, 'deleted'])
  })
})

describe('conflito, excluído e cheio', () => {
  it('conflito para o envio, sem apagar o registro local nem a marca dirty', async () => {
    const c = await inConflict()
    const sent = saves(c).length
    c.sync.changed(edit(c.tree, 'meu 2'))
    await wait(120_000)
    c.sync.retry()
    expect(await c.sync.flush()).toBe(false)
    expect(saves(c)).toHaveLength(sent)
    expect(c.server.title(c.id)).toBe('deles')
    expect([docTitle(c.store.get(c.id)!.doc), c.store.get(c.id)!.dirty]).toEqual(['meu 2', true])
    expect(c.out.link?.itemId).toBe(c.id)
  })

  it('cópia do conflito: item novo, original intacto, cópia gravada antes de o registro antigo sair', async () => {
    const c = await inConflict()
    c.store.log.length = 0
    c.sync.saveCopy()
    await wait(1_000)
    const copy = c.sync.currentItem()!
    expect(copy).not.toBe(c.id)
    expect(c.store.log.slice(0, 2)).toEqual([`put ${copy} meu`, `remove ${c.id}`])
    expect([c.server.title(c.id), c.server.title(copy), c.out.state]).toEqual(['deles', 'meu', 'saved'])
    // e o próximo boot não repete o conflito
    const next = setup(c.server, c.store)
    next.sync.setUser(A)
    await wait(60_000)
    expect(next.out.stuck).toEqual([])
    expect(c.server.titles()).toEqual(['deles', 'meu'])
  })

  it('se a cópia não puder ser gravada aqui, o registro antigo só sai depois de ela chegar à conta', async () => {
    const c = await inConflict()
    c.store.broken = true
    c.server.fail = 'offline'
    c.sync.saveCopy()
    await wait(1_000)
    expect(docTitle(c.store.get(c.id)?.doc)).toBe('meu')
    c.sync.setUser(null)
    c.sync.setUser(A)
    c.server.fail = null
    await wait(10_000)
    expect(c.out.stuck).toEqual([]) // o registro antigo não é tratado como pendente de outra sessão
    expect(c.server.titles()).toEqual(['deles', 'meu'])
    expect(c.store.get(c.id)).toBeUndefined()
  })

  it('descartar a minha e abrir a da conta', async () => {
    const c = await inConflict()
    const { doc, rev } = await c.server.api.load(A.id, c.id)
    const theirs = parseMapDoc(doc)
    c.sync.bind(theirs, { itemId: c.id, rev, userId: A.id, dirty: false })
    c.sync.changed(theirs)
    await wait(60_000)
    expect([c.out.state, c.server.titles(), docTitle(c.store.get(c.id)!.doc)]).toEqual(['saved', ['deles'], 'deles'])
  })

  it('excluído em outro aparelho não é recriado sozinho', async () => {
    const c = await opened()
    c.server.maps.clear()
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(120_000)
    expect([c.out.state, c.server.titles(), c.store.get(c.id)!.dirty]).toEqual(['deleted', [], true])
    c.sync.saveCopy()
    await wait(1_000)
    expect([c.server.titles(), c.out.state, c.store.data.size]).toEqual([['dois'], 'saved', 1])
  })

  it('conta cheia: guarda local e só tenta de novo com retry', async () => {
    const c = await opened()
    c.server.limit = 1
    c.sync.changed(map('outro'))
    await wait(120_000)
    const id = c.sync.currentItem()!
    expect([c.out.state, saves(c).length, c.store.get(id)!.dirty]).toEqual(['full', 2, true])
    c.server.maps.clear()
    c.sync.retry()
    await wait(0)
    expect([c.out.state, c.server.titles()]).toEqual(['saved', ['outro']])
  })

  it('cheio: o detalhe diz o motivo que o servidor deu, e some quando o mapa é salvo', async () => {
    const c = await opened()
    c.server.fail = 'full'
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect(c.out).toMatchObject({ state: 'full', detail: 'erro full' })
    c.server.fail = null
    c.sync.retry()
    await wait(0)
    expect(c.out).toMatchObject({ state: 'saved', detail: null })
  })

  it('recusado como inválido: não repete sozinho; retry tenta uma vez', async () => {
    const c = await opened()
    c.server.fail = 'invalid'
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(300_000)
    expect([c.out.state, c.out.detail, saves(c).length]).toEqual(['error', 'erro invalid', 2])
    c.sync.retry()
    await wait(300_000)
    expect([c.out.state, saves(c).length]).toEqual(['error', 3])
    c.server.fail = null
    c.sync.retry()
    await wait(0)
    expect([c.out.state, c.server.title(c.id)]).toEqual(['saved', 'dois'])
  })

  it('grande demais: tenta de novo só quando o mapa muda', async () => {
    const c = await opened()
    c.server.fail = 'too_large'
    c.sync.changed(edit(c.tree, 'enorme'))
    await wait(120_000)
    expect([c.out.state, saves(c).length]).toEqual(['too_large', 2])
    c.server.fail = null
    c.sync.changed(edit(c.tree, 'menor'))
    await wait(5_000)
    expect([c.out.state, c.server.title(c.id)]).toEqual(['saved', 'menor'])
  })
})

describe('rede e falhas', () => {
  it('offline e busy: repete de 5 a 60 s; editar não muda a espera', async () => {
    for (const code of ['offline', 'busy'] as const) {
      const c = await opened()
      c.server.fail = code
      const start = Date.now() + 5_000
      const at: number[] = []
      const save = c.server.api.save
      c.server.api.save = (...a) => (at.push((Date.now() - start) / 1000), save(...a))
      c.sync.changed(edit(c.tree, 'dois'))
      await wait(5_000)
      expect(c.out.state).toBe(code === 'offline' ? 'offline' : 'saving')
      await wait(3_000)
      c.sync.changed(edit(c.tree, 'três'))
      await wait(197_000)
      expect(at).toEqual([0, 5, 15, 35, 75, 135, 195])
      c.server.fail = null
      c.sync.retry()
      await wait(5_000)
      expect([c.out.state, c.server.title(c.id)]).toEqual(['saved', 'três'])
    }
  })

  it('resposta perdida não vira conflito nem item repetido, mesmo com edições depois', async () => {
    const c = await opened()
    c.server.loseReply = true
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect(c.out.state).toBe('offline')
    c.sync.changed(edit(c.tree, 'três'))
    c.server.loseReply = false
    await wait(20_000)
    expect([c.out.state, c.server.title(c.id), c.server.maps.size]).toEqual(['saved', 'três', 1])
  })

  it('desfazer depois de uma resposta perdida também chega à conta', async () => {
    const c = await opened()
    c.server.loseReply = true
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    c.server.loseReply = false
    c.sync.changed(c.tree)
    expect(c.sync.isSaved(c.tree)).toBe(false)
    await wait(20_000)
    expect([c.server.title(c.id), c.sync.isSaved(c.tree)]).toEqual(['um', true])
  })

  it('falha ao gravar aqui: sem link, ainda envia, e o estado avisa', async () => {
    const c = await opened()
    c.store.broken = true
    c.server.fail = 'offline'
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect(c.out).toMatchObject({ link: null, state: 'error', detail: 'Não foi possível guardar este mapa neste navegador. erro offline' })
    c.server.fail = null
    await wait(10_000)
    expect(c.server.title(c.id)).toBe('dois')
    expect(c.out).toMatchObject({ link: null, state: 'saved', detail: 'Não foi possível guardar este mapa neste navegador.' })
    c.store.broken = false
    c.sync.changed(edit(c.tree, 'três'))
    await wait(500)
    expect(c.out).toMatchObject({ link: { userId: A.id, itemId: c.id }, detail: null })
  })

  it('flush grava local na hora e envia tudo, inclusive o que mudou durante o envio', async () => {
    const c = await opened()
    c.sync.changed(edit(c.tree, 'dois'))
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    const done = c.sync.flush()
    await wait(0)
    expect(docTitle(c.store.get(c.id)!.doc)).toBe('dois')
    c.sync.changed(edit(c.tree, 'três'))
    c.server.hold = null
    free()
    expect(await done).toBe(true)
    expect(c.server.title(c.id)).toBe('três')
    c.server.fail = 'offline'
    c.sync.changed(edit(c.tree, 'quatro'))
    expect(await c.sync.flush()).toBe(false)
  })

  it('fora da tela, um mapa pendente não segura a árvore nem o desfazer, e ainda é enviado', async () => {
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    const c = await opened()
    c.server.fail = 'offline'
    const undo = (() => {
      const next = edit(c.tree, 'dois')
      const root = { ...next.nodes[next.rootId], history: createHistory<typeof world>() }
      c.sync.changed({ ...next, nodes: { [next.rootId]: root } })
      return new WeakRef(root.history)
    })()
    await wait(5_000)
    c.sync.changed(map('outro'))
    await wait(1_000)
    gc()
    expect(undo.deref()).toBeUndefined()
    c.server.fail = null
    c.sync.retry()
    await wait(1_000)
    expect(c.server.titles()).toEqual(['dois', 'outro'])
  })

  it('resposta que chega depois de dispose não recria o registro apagado', async () => {
    const c = await opened()
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    c.sync.setUser(null)
    c.sync.dispose()
    await c.sync.flush()
    await c.store.clear()
    free()
    await wait(60_000)
    expect(c.store.data.size).toBe(0)
  })

  it('dispose grava o que estava pendente e silencia os avisos', async () => {
    const c = await opened()
    c.sync.changed(edit(c.tree, 'dois'))
    c.states.length = 0
    c.sync.dispose()
    await wait(60_000)
    expect([docTitle(c.store.get(c.id)!.doc), saves(c).length, c.states]).toEqual(['dois', 1, []])
  })
})

describe('conta', () => {
  it('sem conta nada é guardado; ao entrar, só o mapa em tela vira item', async () => {
    const c = setup()
    c.sync.setUser(null)
    c.sync.changed(map('antes'))
    const tree = map('em tela')
    c.sync.changed(tree)
    await wait(60_000)
    expect([c.out.state, c.out.link, c.store.log.length, c.server.calls]).toEqual(['off', null, 0, []])
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.out.state, c.server.titles()]).toEqual(['saved', ['em tela']])
  })

  it('sair: fica o registro do mapa aberto e o que não subiu; o mesmo usuário volta e envia', async () => {
    const c = await opened()
    const second = map('aberto')
    c.sync.changed(second)
    await wait(5_000)
    const openId = c.sync.currentItem()!
    await c.store.put(record('map-pendente', 'pendente', { rev: 0 }))
    c.sync.setUser(null)
    await wait(0)
    expect([...c.store.data.keys()].sort()).toEqual([`${A.id}/${openId}`, `${A.id}/map-pendente`].sort())
    c.sync.changed(edit(second, 'aberto 2'))
    await wait(60_000)
    expect([c.out.state, c.store.get(openId)!.dirty, c.server.title(openId), c.out.link?.itemId]).toEqual(['off', true, 'aberto', openId])
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.out.state, c.server.title(openId), c.server.title('map-pendente')]).toEqual(['saved', 'aberto 2', 'pendente'])
  })

  it('restaurar depois de sair um mapa cujo registro foi apagado guarda-o de novo', async () => {
    const c = await opened()
    c.sync.changed(map('outro'))
    await wait(5_000)
    c.sync.setUser(null)
    await wait(0)
    expect(c.store.get(c.id)).toBeUndefined()
    c.sync.changed(c.tree)
    await wait(500)
    expect([docTitle(c.store.get(c.id)?.doc), c.out.link?.itemId]).toEqual(['um', c.id])
  })

  it('copiar o mapa de outra conta não descarta o que a dona ainda não enviou, nem sem armazenamento local', async () => {
    const c = await opened()
    c.sync.setUser(null)
    c.store.broken = true
    c.sync.changed(edit(c.tree, 'da Ana'))
    c.sync.setUser(B)
    c.sync.saveCopy()
    await wait(1_000)
    expect([c.server.titles(B.id), c.server.title(c.id)]).toEqual([['da Ana'], 'um'])
    c.sync.setUser(A)
    await wait(1_000)
    expect(c.server.title(c.id)).toBe('da Ana')
  })

  it('outra conta: não envia sozinho, não mexe no registro do dono, e a cópia não toca o original', async () => {
    const c = await opened()
    c.sync.setUser(null)
    c.sync.changed(edit(c.tree, 'da Ana'))
    await wait(1_000)
    c.sync.setUser(B)
    await wait(60_000)
    expect([c.out.state, c.server.titles(B.id), saves(c).length]).toEqual(['foreign', [], 1])
    const byB = edit(c.tree, 'da Bia')
    c.sync.changed(byB)
    await wait(60_000)
    expect([c.out.state, c.out.link, c.server.titles(B.id), docTitle(c.store.get(c.id)!.doc)]).toEqual(['foreign', null, [], 'da Ana'])
    c.sync.saveCopy()
    await wait(1_000)
    expect([c.out.state, c.server.titles(B.id), c.server.title(c.id)]).toEqual(['saved', ['da Bia'], 'um'])
    expect(c.store.get(c.id)).toMatchObject({ dirty: true })
    // a dona volta: a mudança dela sobe
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.server.title(c.id), c.server.titles(B.id)]).toEqual(['da Ana', ['da Bia']])
  })

  it('sessão expirada: guarda aqui, para de enviar, e envia ao entrar de novo', async () => {
    const c = await opened()
    c.server.fail = 'session'
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect(c.out.state).toBe('expired')
    c.sync.setUser(null, true)
    const novo = map('feito sem sessão')
    c.sync.changed(novo)
    await wait(60_000)
    expect([c.out.state, saves(c).length, c.store.get(c.sync.currentItem()!)?.dirty]).toEqual(['expired', 2, true])
    c.server.fail = null
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.out.state, c.server.titles()]).toEqual(['saved', ['dois', 'feito sem sessão']])
  })

  it('resposta que chega depois de trocar de usuário não toca no usuário novo', async () => {
    for (const code of [null, 'session'] as const) {
      const c = await opened()
      let free = () => {}
      c.server.hold = new Promise((r) => (free = r))
      c.sync.changed(edit(c.tree, 'dois'))
      await wait(5_000)
      c.sync.setUser(null)
      c.sync.setUser(B)
      const bia = map('da Bia')
      c.sync.changed(bia)
      c.server.fail = code
      c.server.hold = null
      free()
      await wait(0)
      c.server.fail = null
      await wait(10_000)
      expect(c.out.state).toBe('saved')
      expect(c.server.titles(B.id)).toEqual(['da Bia'])
      expect([...c.store.data.values()].filter((r) => r.userId === B.id).map((r) => docTitle(r.doc))).toEqual(['da Bia'])
      expect(c.server.title(c.id)).toBe(code ? 'um' : 'dois')
      // não confirmado fica guardado para a Ana; confirmado sai do navegador
      expect(c.store.get(c.id)?.dirty).toBe(code ? true : undefined)
    }
  })
})

describe('aberto sem rede: o servidor ainda não disse quem está na conta', () => {
  /** “map-a” aberto no boot; depois “importado” e um só gerado. `setUser` ainda não foi chamado. */
  async function offline() {
    const c = setup()
    const tree = map('um')
    c.server.other('map-a', tree)
    c.sync.bind(tree, { itemId: 'map-a', rev: 1, userId: A.id, dirty: false })
    c.sync.changed(tree)
    await wait(5_000)
    c.sync.changed(map('importado'))
    await wait(5_000)
    const importedId = c.sync.currentItem()!
    const gen = map('gerado')
    c.sync.generated(gen)
    c.sync.changed(gen)
    await wait(60_000)
    expect(c.store.get(importedId)).toMatchObject({ dirty: true, rev: 0, userId: A.id })
    expect([c.store.data.size, c.server.calls]).toEqual([2, []])
    return { ...c, importedId, gen }
  }

  it('o mapa novo fica guardado para o dono do item aberto e sobe quando ele é confirmado', async () => {
    const c = await offline()
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.server.titles(), c.out.state]).toEqual([['um', 'importado'], 'idle'])
  })

  it('ninguém na conta: nada é apagado nem enviado', async () => {
    const c = await offline()
    c.sync.setUser(null)
    await wait(60_000)
    expect([...c.store.data.keys()].sort()).toEqual([`${A.id}/${c.importedId}`, `${A.id}/map-a`].sort())
    expect(c.server.calls).toEqual([])
    // agora já se sabe que não há conta: um mapa novo não é de ninguém
    c.sync.changed(edit(c.gen, 'sem conta'))
    await wait(5_000)
    expect([c.store.data.size, c.out.link]).toEqual([2, null])
  })

  it('entrou outra conta: os mapas seguem do dono provisório', async () => {
    const c = await offline()
    c.sync.setUser(B)
    await wait(60_000)
    expect([c.server.titles(B.id), c.store.get(c.importedId)?.dirty]).toEqual([[], true])
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.server.titles(), c.server.titles(B.id)]).toEqual([['um', 'importado'], []])
  })

  it('sessão expirada: o mapa novo continua sendo do dono provisório', async () => {
    const c = await offline()
    c.sync.setUser(null, true)
    c.sync.changed(edit(c.gen, 'mexido'))
    await wait(5_000)
    expect([c.out.state, c.store.get(c.sync.currentItem()!)]).toMatchObject(['expired', { userId: A.id, dirty: true }])
  })
})

describe('registros de outras sessões', () => {
  it('todos os pendentes sobem depois de entrar', async () => {
    const c = setup()
    c.server.other('map-a', map('a'))
    await c.store.put(record('map-a', 'a editado'))
    await c.store.put(record('map-b', 'b novo', { rev: 0 }))
    await c.store.put(record('map-c', 'c limpo', { dirty: false }))
    c.sync.setUser(A)
    await wait(1_000)
    expect(c.server.titles()).toEqual(['a editado', 'b novo'])
    expect(['map-a', 'map-b'].map((id) => [c.store.get(id)!.dirty, c.store.get(id)!.rev])).toEqual([
      [false, 2],
      [false, 1],
    ])
  })

  it('um em conflito não some: é avisado e pode virar item novo', async () => {
    const c = setup()
    c.server.other('map-a', map('a'))
    c.server.other('map-a', map('a deles'))
    await c.store.put(record('map-a', 'a meu'))
    c.sync.setUser(A)
    await wait(60_000)
    expect(c.server.title('map-a')).toBe('a deles')
    expect(c.store.get('map-a')).toMatchObject({ dirty: true })
    expect(c.out.stuck).toMatchObject([{ itemId: 'map-a', name: 'a meu', state: 'conflict' }])
    expect(await c.sync.flush()).toBe(false)
    c.out.stuck[0].saveCopy()
    await wait(1_000)
    expect([c.server.titles(), c.out.stuck, c.store.get('map-a')]).toEqual([['a deles', 'a meu'], [], undefined])
  })

  it('abrir da lista um item com mudanças presas preserva as duas versões', async () => {
    const c = setup()
    c.server.other('map-a', map('a'))
    const rev = c.server.other('map-a', map('a deles'))
    await c.store.put(record('map-a', 'a meu'))
    c.sync.setUser(A)
    await wait(1_000)
    const theirs = parseMapDoc((await c.server.api.load(A.id, 'map-a')).doc)
    c.sync.bind(theirs, { itemId: 'map-a', rev, userId: A.id, dirty: false })
    c.sync.changed(theirs)
    await wait(1_000)
    expect(c.server.titles()).toEqual(['a deles', 'a meu'])
    expect(c.store.get('map-a')).toMatchObject({ dirty: false, rev })
    expect([...c.store.data.values()].map((r) => docTitle(r.doc)).sort()).toEqual(['a deles', 'a meu'])
  })

  it('descartar um mapa preso apaga só o que está neste navegador', async () => {
    const c = await opened()
    c.server.fail = 'too_large'
    c.sync.changed(edit(c.tree, 'enorme'))
    await wait(5_000)
    c.server.fail = null
    c.sync.changed(map('outro'))
    await wait(5_000)
    expect(c.out.stuck).toMatchObject([{ itemId: c.id, name: 'enorme', state: 'too_large' }])
    const { discard } = c.out.stuck[0]
    discard()
    await wait(60_000)
    expect([c.out.stuck, c.store.get(c.id), c.server.titles()]).toEqual([[], undefined, ['um', 'outro']])
    expect(await c.sync.flush()).toBe(true)
    // de volta à tela por outro caminho, não é mais aquele item
    c.sync.changed(edit(c.tree, 'enorme'))
    discard()
    await wait(5_000)
    expect(c.server.titles()).toEqual(['um', 'outro', 'enorme'])
  })

  it('um mapa que a conta recusou pode ser aberto de novo, no mesmo item', async () => {
    const c = await opened()
    c.server.fail = 'too_large'
    c.sync.changed(edit(c.tree, 'enorme'))
    await wait(5_000)
    c.server.fail = null
    c.sync.changed(map('outro'))
    await wait(5_000)
    const stuck = c.out.stuck[0]
    const tree = stuck.open()!
    c.sync.changed(tree)
    expect([c.sync.currentItem(), c.out.stuck]).toEqual([c.id, []])
    c.sync.changed(edit(tree, 'menor'))
    expect(c.sync.unsent()).toMatchObject({ itemId: c.id, rev: 1, userId: A.id })
    await wait(5_000)
    expect(c.sync.unsent()).toBeNull()
    expect(c.server.titles()).toEqual(['menor', 'outro'])
    expect(c.store.get(c.id)).toMatchObject({ dirty: false })
    expect(stuck.open()).not.toBeNull() // ainda é o mesmo item
    stuck.discard()
    expect(stuck.open()).toBeNull()
  })

  it('só assume o registro que passa a enviar, não o de um item que esta aba já tem', async () => {
    const c = setup()
    const tree = map('um')
    c.sync.bind(tree, { itemId: 'map-a', rev: 1, userId: A.id, dirty: false })
    c.sync.changed(tree)
    await wait(0)
    await c.store.put(record('map-a', 'de outra aba'))
    await c.store.put(record('map-b', 'pendente', { rev: 0 }))
    c.sync.setUser(A)
    await wait(1_000)
    expect(c.store.assumed).toEqual(['map-b'])
  })
})

describe('mapa que chega de novo (segunda aba na mesma sessão da IA)', () => {
  const flip = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(flip) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, flip(x)])) : v

  /** “map-a” na conta e no navegador; `tree` é o mesmo mapa remontado, com outros objetos. */
  async function known(over: Partial<LocalRecord> = {}) {
    const c = setup()
    const root = map('um')
    const source = insertChild(root, root.rootId, { id: 'map-filho', world, crop: { minX: 1, minY: 1, maxX: 9, maxY: 9 } })
    c.server.other('map-a', source)
    await c.store.put(record('map-a', '', { dirty: false, doc: flip(toMapDoc(source)) as MapDoc, ...over }))
    await c.store.put(record('map-b', 'outro', { dirty: false }))
    c.store.log.length = 0
    /** Segura a leitura do armazenamento até alguém soltar. */
    const slow = () => {
      const all = c.store.all
      let free = () => {}
      const gate = new Promise<void>((r) => (free = r))
      c.store.all = async (u) => (await gate, all(u))
      return () => {
        c.store.all = all
        free()
      }
    }
    return { ...c, slow, tree: parseMapDoc(JSON.parse(JSON.stringify(toMapDoc(source)))) }
  }

  it('duas abas recebem ao mesmo tempo a troca da IA com o mesmo rootId: um item só', async () => {
    const one = await opened()
    const two = setup(one.server, one.store)
    const reopened = parseMapDoc(one.store.get(one.id)!.doc)
    two.sync.bind(reopened, { itemId: one.id, rev: 1, userId: A.id, dirty: false })
    two.sync.changed(reopened)
    two.sync.setUser(A)
    await wait(1_000)
    const ai = toMapDoc(createSubmapTree(titled('da IA'), false, createHistory(), one.tree.rootId))
    for (const c of [one, two]) {
      const tree = parseMapDoc(ai)
      c.sync.adopted(tree)
      c.sync.changed(tree)
    }
    await wait(10_000)
    expect(one.server.titles()).toEqual(['um', 'da IA'])
    expect([two.sync.currentItem(), two.out.state]).toEqual([one.sync.currentItem(), 'saved'])
    expect(one.store.data.size).toBe(2)
  })

  it('conteúdo igual: é o item que a conta já tem, sem gravar nem enviar; a edição seguinte vai para ele', async () => {
    const c = await known()
    c.sync.setUser(A)
    c.sync.changed(c.tree)
    await wait(60_000)
    expect([c.sync.currentItem(), c.out.state, c.sync.isSaved(c.tree)]).toEqual(['map-a', 'saved', true])
    expect(c.out.link).toEqual({ userId: A.id, itemId: 'map-a' })
    expect([c.store.log, saves(c)]).toEqual([[], []])
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(5_000)
    expect([c.server.titles(), c.store.get('map-a')!.rev, c.store.data.size]).toEqual([['dois'], 2, 2])
  })

  it('editado à mão: a marca `edited` se perde pela sessão da IA, mas o mapa é o mesmo', async () => {
    const c = await known()
    const doc = c.store.get('map-a')!.doc
    c.store.data.set(`${A.id}/map-a`, record('map-a', '', { dirty: false, doc: { ...doc, maps: doc.maps.map((m) => ({ ...m, edited: true })) } }))
    c.sync.setUser(A)
    c.sync.changed(c.tree)
    await wait(60_000)
    expect([c.sync.currentItem(), c.out.state, c.store.log, saves(c)]).toEqual(['map-a', 'saved', [], []])
  })

  it('também quando o mapa aparece antes de se saber quem está na conta', async () => {
    const c = await known()
    c.sync.changed(c.tree)
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(10_000)
    c.sync.setUser(A)
    await wait(5_000)
    expect([c.sync.currentItem(), c.server.titles()]).toEqual(['map-a', ['dois']])
  })

  it('registro igual ainda não enviado: continua pendente e sobe para o mesmo item', async () => {
    const c = await known({ dirty: true })
    c.server.maps.clear()
    c.server.other('map-a', map('versão velha'))
    c.sync.setUser(A)
    c.sync.changed(c.tree)
    await wait(10_000)
    expect([c.sync.currentItem(), c.out.state, c.server.titles(), c.out.stuck]).toEqual(['map-a', 'saved', ['um'], []])
  })

  it('registro igual em conflito: a tela mostra o conflito, não uma cópia', async () => {
    const c = await known({ dirty: true })
    c.server.other('map-a', map('deles'))
    c.sync.setUser(A)
    await wait(1_000)
    expect(c.out.stuck).toHaveLength(1)
    c.sync.changed(c.tree)
    await wait(10_000)
    expect([c.sync.currentItem(), c.out.state, c.out.stuck, c.server.titles()]).toEqual(['map-a', 'conflict', [], ['deles']])
  })

  it('registro igual que já está sendo enviado: um envio só', async () => {
    const c = await known({ dirty: true })
    let free = () => {}
    c.server.hold = new Promise((r) => (free = r))
    c.sync.setUser(A)
    await wait(0)
    c.sync.changed(c.tree)
    await wait(10_000)
    c.server.hold = null
    free()
    await wait(10_000)
    expect([saves(c), c.out.state, c.store.get('map-a')!.dirty]).toEqual([['save um 1'], 'saved', false])
  })

  it.each(['antes', 'depois'])('o item aberto da lista e editado durante a leitura (%s da busca) não é trocado pelo registro', async (when) => {
    const c = await known()
    c.sync.setUser(A)
    await wait(0)
    let free = () => {}
    if (when === 'antes') free = c.slow()
    else {
      const { putNew } = c.store
      const gate = new Promise<void>((r) => (free = r))
      c.store.putNew = async (...args) => {
        const found = await putNew(...args)
        await gate
        return found
      }
    }
    c.sync.changed(c.tree)
    await wait(0)
    const listed = map('um')
    c.sync.bind(listed, { itemId: 'map-a', rev: 1, userId: A.id, dirty: false })
    c.sync.changed(listed)
    c.sync.changed(edit(listed, 'dois'))
    free()
    await wait(10_000)
    expect([c.sync.currentItem(), c.server.title('map-a'), c.server.titles()]).toEqual(['map-a', 'dois', ['dois', 'um']])
  })

  it.each<[string, (t: SubmapTree) => SubmapTree]>([
    ['world', (t) => setNodeWorld(t, 'map-filho', titled('x'))],
    ['crop', (t) => ({ ...t, nodes: { ...t.nodes, 'map-filho': { ...t.nodes['map-filho'], crop: { minX: 2, minY: 1, maxX: 9, maxY: 9 } } } })],
    ['submapa a mais', (t) => insertChild(t, 'map-filho', { id: 'map-neto', world })],
  ])('conteúdo diferente (%s): item novo; o existente fica intacto', async (_, change) => {
    const c = await known()
    const before = [c.server.maps.get(`${A.id}/map-a`), structuredClone(c.store.get('map-a'))]
    c.sync.setUser(A)
    c.sync.changed(change(c.tree))
    await wait(10_000)
    expect([c.out.state, c.server.maps.size, c.store.data.size]).toEqual(['saved', 2, 3])
    expect(c.sync.currentItem()).not.toBe('map-a')
    expect(c.store.log).toHaveLength(2) // ao chegar e ao ser confirmado
    expect([c.server.maps.get(`${A.id}/map-a`), c.store.get('map-a')]).toEqual(before)
  })

  it('edição durante a leitura: vai para o item encontrado e não se perde', async () => {
    const c = await known()
    c.sync.setUser(A)
    await wait(0)
    const free = c.slow()
    c.sync.changed(c.tree)
    c.sync.changed(edit(c.tree, 'dois'))
    await wait(1_000)
    expect(c.store.log).toEqual([]) // nada sai antes de saber de qual item é
    free()
    await wait(10_000)
    expect([c.sync.currentItem(), c.out.state, c.server.titles(), docTitle(c.store.get('map-a')!.doc)]).toEqual(['map-a', 'saved', ['dois'], 'dois'])
  })

  it('trocar de mapa durante a leitura: cada edição chega ao seu item, e o só gerado fica fora da lista', async () => {
    const c = await known()
    c.sync.setUser(A)
    await wait(0)
    const free = c.slow()
    c.sync.changed(c.tree)
    c.sync.changed(edit(c.tree, 'dois'))
    const gen = map('gerado')
    c.sync.generated(gen)
    c.sync.changed(gen)
    free()
    await wait(60_000)
    expect([c.server.titles(), c.out.state, c.out.link]).toEqual([['dois'], 'idle', null])
  })

  it('flush durante a leitura espera por ela e envia', async () => {
    const c = await known()
    c.sync.setUser(A)
    await wait(0)
    const free = c.slow()
    c.sync.changed(c.tree)
    c.sync.changed(edit(c.tree, 'dois'))
    const done = c.sync.flush()
    free()
    expect(await done).toBe(true)
    expect(c.server.titles()).toEqual(['dois'])
  })

  it('trocar de usuário durante a leitura: o mapa continua de quem o abriu', async () => {
    for (const match of [true, false]) {
      const c = await known()
      c.sync.setUser(A)
      await wait(0)
      const free = c.slow()
      const tree = match ? c.tree : edit(c.tree, 'diferente')
      c.sync.changed(tree)
      c.sync.setUser(null)
      c.sync.setUser(B)
      free()
      await wait(60_000)
      expect([c.out.state, c.server.titles(B.id), saves(c)]).toEqual(['foreign', [], []])
      expect([...c.store.data.values()].filter((r) => r.userId === B.id)).toEqual([])
      // o que está em tela continua guardado para a Ana, no item certo
      const id = c.sync.currentItem()!
      expect(id === 'map-a').toBe(match)
      expect([c.out.link, c.store.get(id)?.dirty]).toEqual([{ userId: A.id, itemId: id }, !match])
      c.sync.setUser(A)
      await wait(1_000)
      expect(c.server.titles()).toEqual(match ? ['um'] : ['um', 'diferente'])
    }
  })

  it('leitura que falha ou não responde: item novo, sem perder nada', async () => {
    for (const all of [() => Promise.reject(new Error('bloqueado')), () => new Promise<never>(() => {})]) {
      const c = await known()
      c.sync.setUser(A)
      await wait(0)
      c.store.all = all
      c.sync.changed(c.tree)
      await wait(10_000)
      expect([c.out.state, c.server.titles()]).toEqual(['saved', ['um', 'um']])
      expect(c.sync.currentItem()).not.toBe('map-a')
    }
  })

  it('dispose durante a leitura ainda grava o mapa', async () => {
    const c = await known()
    c.sync.setUser(A)
    await wait(0)
    const free = c.slow()
    c.sync.changed(c.tree)
    c.sync.changed(edit(c.tree, 'dois'))
    c.sync.dispose()
    free()
    await wait(0)
    expect([...c.store.data.values()].map((r) => docTitle(r.doc)).sort()).toEqual(['dois', 'outro', 'um'])
  })
})

describe('bootAccount', () => {
  const link = { userId: A.id, itemId: 'map-a' }
  async function boot(prep: (s: ReturnType<typeof fakeServer>, l: ReturnType<typeof fakeStore>) => unknown) {
    const server = fakeServer()
    const store = fakeStore()
    await prep(server, store)
    let r: Awaited<ReturnType<typeof bootAccount>> | undefined
    void bootAccount(link, server.api, store).then((x) => (r = x))
    await wait(0)
    const early = r !== undefined
    await wait(3_000)
    const title = r!.opened && r!.opened.tree.nodes[r!.opened.tree.rootId].label
    return { ...r!, title, early, server, store }
  }

  it('registro com mudanças: abre o local, mesmo com versão mais nova na conta, e o envio acusa o conflito', async () => {
    const r = await boot(async (s, l) => {
      s.other('map-a', map('a'))
      s.other('map-a', map('deles'))
      await l.put(record('map-a', 'meu'))
    })
    expect(r.store.assumed).toEqual(['map-a'])
    expect([r.title, r.opened!.item, r.info?.user]).toEqual(['meu', { itemId: 'map-a', rev: 1, userId: A.id, dirty: true }, A])
    const c = setup(r.server, r.store)
    c.sync.bind(r.opened!.tree, r.opened!.item)
    c.sync.changed(r.opened!.tree)
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.out.state, r.server.title('map-a'), c.out.link]).toEqual(['conflict', 'deles', link])
  })

  it('registro limpo: servidor só se a rev for maior', async () => {
    const clean = (l: ReturnType<typeof fakeStore>) => l.put(record('map-a', 'local', { dirty: false }))
    const same = await boot((s, l) => (s.other('map-a', map('servidor')), clean(l)))
    expect([same.title, same.server.calls]).toEqual(['local', ['me', 'list']])
    const newer = await boot((s, l) => (s.other('map-a', map('x')), s.other('map-a', map('servidor')), clean(l)))
    expect([newer.title, newer.opened!.item]).toEqual(['servidor', { itemId: 'map-a', rev: 2, userId: A.id, dirty: false }])
  })

  it('registro limpo de item que sumiu da conta: abre o local e a tela diz que foi excluído', async () => {
    const r = await boot((_, l) => l.put(record('map-a', 'local', { dirty: false })))
    expect(r.title).toBe('local')
    const c = setup(r.server, r.store)
    c.sync.bind(r.opened!.tree, r.opened!.item)
    c.sync.changed(r.opened!.tree)
    c.sync.setUser(A)
    await wait(1_000)
    expect([c.out.state, c.sync.isSaved(r.opened!.tree), r.server.titles()]).toEqual(['deleted', false, []])
  })

  it('sem registro: servidor; sem os dois: nada', async () => {
    const r = await boot((s) => s.other('map-a', map('servidor')))
    expect([r.title, r.early]).toEqual(['servidor', true])
    expect((await boot(() => {})).opened).toBeNull()
    expect((await boot((s) => (s.other('map-a', map('x')), (s.fail = 'offline')))).opened).toBeNull()
  })

  it('offline, lento, expirado, deslogado, outra conta ou contas desligadas: registro local', async () => {
    const cases: [string, (s: ReturnType<typeof fakeServer>) => unknown][] = [
      ['offline', (s) => (s.fail = 'offline')],
      ['lento', (s) => (s.hold = new Promise(() => {}))],
      ['deslogado', (s) => (s.info = { ...s.info, user: null })],
      ['outra conta', (s) => (s.info = { ...s.info, user: B })],
      ['desligado', (s) => (s.info = { ...s.info, enabled: false, user: null })],
    ]
    for (const [name, prep] of cases) {
      const r = await boot((s, l) => (prep(s), l.put(record('map-a', 'local', { dirty: false }))))
      expect([name, r.title, r.expired, r.early]).toEqual([name, 'local', false, name !== 'lento'])
    }
    const r = await boot((s, l) => {
      s.api.list = async () => Promise.reject(new AccountApiError('session', 'x'))
      return l.put(record('map-a', 'local', { dirty: false }))
    })
    expect([r.title, r.expired]).toEqual(['local', true])
  })

  it('registro pendente ilegível: não abre a versão da conta por cima dele', async () => {
    const r = await boot((s, l) => {
      s.other('map-a', map('servidor'))
      return l.put({ ...record('map-a', 'x'), doc: { format: 2 } as unknown as MapDoc })
    })
    expect([r.opened, r.store.get('map-a')?.dirty, r.store.assumed]).toEqual([null, true, []])
  })

  it('armazenamento local indisponível: servidor', async () => {
    const r = await boot((s, l) => {
      s.other('map-a', map('servidor'))
      l.all = () => Promise.reject(new Error('bloqueado'))
    })
    expect(r.title).toBe('servidor')
  })
})
