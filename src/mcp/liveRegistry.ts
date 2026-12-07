// Registro em disco das instâncias ativas do live-preview (um arquivo por porta), lido pelo MCP e pelo Vite.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LIVE_REGISTRY_DIR = os.tmpdir()
const FILE_RE = /^fantasy-map-creator-live-(\d+)\.json$/

export interface LiveInstance {
  url: string
  port: number
  token: string
  appUrl: string
  pid: number
  startedAt: number
}

export function instanceFile(dir: string, port: number): string {
  return path.join(dir, `fantasy-map-creator-live-${port}.json`)
}

export function readInstance(dir: string, port: number): LiveInstance | null {
  try {
    const file = instanceFile(dir, port)
    // tmpdir é compartilhado: ignora arquivos plantados por outro usuário.
    if (process.getuid && fs.lstatSync(file).uid !== process.getuid()) return null
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LiveInstance>
    if (typeof raw.token !== 'string' || !raw.token || typeof raw.pid !== 'number') return null
    process.kill(raw.pid, 0) // lança se o processo dono já morreu
    return {
      url: `http://127.0.0.1:${port}`,
      port,
      token: raw.token,
      appUrl: String(raw.appUrl ?? ''),
      pid: raw.pid,
      startedAt: Number(raw.startedAt) || 0,
    }
  } catch {
    return null
  }
}

/** Instâncias vivas, da mais recente para a mais antiga. */
export function listInstances(dir = LIVE_REGISTRY_DIR): LiveInstance[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names
    .flatMap((name) => {
      const port = FILE_RE.exec(name)?.[1]
      const instance = port ? readInstance(dir, Number(port)) : null
      return instance ? [instance] : []
    })
    .sort((a, b) => b.startedAt - a.startedAt)
}
