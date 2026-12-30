import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { readBody } from './net'

/** IncomingMessage de mentira: emite data/end/error e tem destroy, o que readBody usa. */
function fakeReq(): IncomingMessage {
  const ee = new EventEmitter() as EventEmitter & { destroy: () => void }
  ee.destroy = () => {}
  return ee as unknown as IncomingMessage
}

describe('readBody', () => {
  it('rejeita corpo acima do limite com código BODY_TOO_LARGE', async () => {
    const req = fakeReq()
    const p = readBody(req, 8)
    req.emit('data', Buffer.alloc(16))
    await expect(p).rejects.toMatchObject({ code: 'BODY_TOO_LARGE' })
  })

  it('propaga erro de stream interrompido sem marcá-lo como excesso de tamanho', async () => {
    const req = fakeReq()
    const p = readBody(req, 1024)
    req.emit('data', Buffer.from('ab'))
    req.emit('error', new Error('socket hang up'))
    await expect(p).rejects.toThrow('socket hang up')
    await p.catch((e) => expect((e as NodeJS.ErrnoException).code).toBeUndefined())
  })

  it('junta os pedaços e resolve dentro do limite', async () => {
    const req = fakeReq()
    const p = readBody(req, 1024)
    req.emit('data', Buffer.from('he'))
    req.emit('data', Buffer.from('llo'))
    req.emit('end')
    expect((await p).toString()).toBe('hello')
  })
})
