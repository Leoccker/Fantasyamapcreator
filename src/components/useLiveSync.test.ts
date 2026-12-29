import { describe, expect, it } from 'vitest'
import { generate } from '../core/generate'
import { addLabel, addMarker } from '../core/items'
import { changedWorldKeys, type LiveWorldEvent } from '../core/liveProtocol'
import { parseWorldObject, serializeWorld, serializeWorldKeys, type World } from '../core/world'
import {
  applyRemoteEvent,
  beginPush,
  buildLiveStreamUrl,
  completePush,
  createLiveSyncState,
  markApplied,
  pauseSync,
  queuePush,
  reopenDelay,
  resumeSync,
  sanitizeBridgeUrl,
} from './useLiveSync'

const world = generate({ seed: 'sync-test', width: 800, height: 500, continents: 2, waterPct: 55, cellCount: 1000, kingdoms: 1 })

const fullEvent = (w: World, rev: number): LiveWorldEvent => ({
  rev,
  baseRev: null,
  sessionId: 'sess-a',
  source: 'mcp',
  reason: 'manage_markers',
  replaced: false,
  worldJson: serializeWorld(w),
})

const deltaEvent = (prev: World, next: World, rev: number, baseRev: number): LiveWorldEvent => ({
  rev,
  baseRev,
  sessionId: 'sess-a',
  source: 'mcp',
  reason: 'manage_markers',
  replaced: false,
  worldJson: null,
  delta: { set: serializeWorldKeys(next, changedWorldKeys(prev, next)) },
})

describe('useLiveSync state & stream helpers', () => {
  it('builds SSE URL with token, delta=1, tree=1, and clientId', () => {
    const url = buildLiveStreamUrl('http://127.0.0.1:4175/', 'tok+1', 'tab-abc')
    expect(url).toBe('http://127.0.0.1:4175/events?token=tok%2B1&delta=1&tree=1&clientId=tab-abc')
  })

  it('pushes local edits on resume, drops held-back remote updates, and keeps pre-pause uiRev for conflict detection', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [remoteW] = addMarker(world, 'city', 200, 150)
    expect(applyRemoteEvent(state, deltaEvent(world, remoteW, 4, 3), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })
    expect(state.uiRev).toBe(3)
    expect(state.mirror.rev).toBe(4)

    const [localW] = addLabel(world, 300, 200)
    expect(queuePush(state, localW, 'browser_edit')).toBe(false)
    expect(state.queuedPush?.world).toBe(localW)

    expect(resumeSync(state)).toEqual({ action: 'push' })
    expect(state.paused).toBe(false)
    expect(state.pendingCount).toBe(0)
    expect(state.uiRev).toBe(3) // stale vs server rev 4 so the server reports a conflict

    const firstTry = beginPush(state, 'tab-1')
    expect(firstTry?.baseRev).toBe(3)
    expect(firstTry?.sentFull).toBe(false)

    // Server replies 409 needFull -> client retries full with the exact same baseRev (3)
    const retry = completePush(state, 'tab-1', {
      status: 409,
      response: { ok: false, rev: 4, conflict: true, needFull: true, sessionId: 'sess-a' },
    })
    expect(retry.kind).toBe('retryFull')
    if (retry.kind === 'retryFull') {
      expect(retry.payload.baseRev).toBe(3)
      expect(retry.payload.sentFull).toBe(true)
    }
  })

  it('applies consolidated held-back deltas on resume when no local edit happened during pause', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [w4] = addMarker(world, 'port', 220, 180)
    const [w5] = addLabel(w4, 340, 210)
    expect(applyRemoteEvent(state, deltaEvent(world, w4, 4, 3), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 1 })
    expect(applyRemoteEvent(state, deltaEvent(w4, w5, 5, 4), 'tab-1')).toEqual({ kind: 'queued', pendingCount: 2 })
    expect(state.uiRev).toBe(3)

    const resumed = resumeSync(state)
    expect(resumed.action).toBe('apply')
    if (resumed.action === 'apply') {
      expect(resumed.event.rev).toBe(5)
      expect(parseWorldObject(resumed.worldObj)).toEqual(w5)
      markApplied(state, 5, w5)
    }
    expect(state.paused).toBe(false)
    expect(state.uiRev).toBe(5)
    expect(state.pendingCount).toBe(0)
  })

  it('queues and pushes local edits on resume even when no remote event arrived during pause', () => {
    const state = createLiveSyncState()
    applyRemoteEvent(state, fullEvent(world, 3), 'tab-1')
    markApplied(state, 3, world)
    pauseSync(state)

    const [edited] = addMarker(world, 'castle', 180, 140)
    expect(queuePush(state, edited, 'browser_edit')).toBe(false)
    expect(resumeSync(state)).toEqual({ action: 'push' })
    expect(state.uiRev).toBe(3)
    expect(state.queuedPush?.world).toBe(edited)
  })
})

describe('reopenDelay', () => {
  it('starts at 5 s and doubles up to one minute, however long the server refuses', () => {
    expect([0, 1, 2, 3, 4, 5000].map(reopenDelay)).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000])
  })
})

describe('sanitizeBridgeUrl', () => {
  const origin = 'https://fablemap.app'
  it('accepts only same-origin bridges in production', () => {
    expect(sanitizeBridgeUrl('/mcp-live/abc/', true, origin)).toBe('/mcp-live/abc')
    expect(sanitizeBridgeUrl('https://fablemap.app/mcp-live/abc', true, origin)).toBe('https://fablemap.app/mcp-live/abc')
    expect(sanitizeBridgeUrl('https://evil.example/mcp-live/abc', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('//evil.example/x', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('/\\evil.example/x', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('http://127.0.0.1:4175', true, origin)).toBeNull()
    expect(sanitizeBridgeUrl('   ', true, origin)).toBeNull()
  })
  it('keeps any URL in dev (local bridge on 127.0.0.1)', () => {
    expect(sanitizeBridgeUrl('http://127.0.0.1:4175/', false, origin)).toBe('http://127.0.0.1:4175')
  })
})
