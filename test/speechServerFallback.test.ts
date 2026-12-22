import { afterEach, expect, it, vi } from 'vitest'
import { speakHere } from '../src/renderer/src/state/speechServerSpeech'
import { speakOnComputer } from '../src/renderer/src/state/speechOutput'

vi.mock('../src/renderer/src/state/speechOutput', () => ({
  computerCanSpeak: () => true,
  speakOnComputer: vi.fn(() => ({ done: Promise.resolve(), stop: vi.fn() }))
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const text = 'First sentence. Second sentence.'

async function start(state = 'running') {
  let send!: (event: Record<string, unknown>) => void
  const starts: number[] = []
  const ctx = {
    state,
    currentTime: 2,
    resume: async () => {},
    close: vi.fn(async () => {}),
    createBuffer: () => ({ duration: 1, copyToChannel() {} }),
    createBufferSource: () => ({ connect() {}, start: (at: number) => starts.push(at) })
  }
  vi.stubGlobal('AudioContext', class { constructor() { return ctx } })
  vi.stubGlobal('window', { conduit: {
    liveSend() {}, liveClose() {},
    onLive(fn: typeof send) {
      send = event => fn({ id: 's1', ...event })
      return () => {}
    },
    liveOpen: async () => ({ ok: true, id: 's1' })
  } })
  const spoken = speakHere(text, 'server', undefined, undefined, 1.25)
  await Promise.resolve()
  send({ type: 'open' })
  const chunk = () => send({ type: 'binary', data: new Uint8Array(48000) })
  const drop = () => send({ type: 'close', reason: 'Disconnected' })
  return { ctx, starts, spoken, chunk, drop }
}

it('does not replay a reply after the first frame starts', async () => {
  const { ctx, starts, spoken, chunk, drop } = await start()
  chunk()
  ctx.currentTime = starts[0]! + 0.1
  drop()
  await spoken.done.catch(() => {})
  expect(speakOnComputer).not.toHaveBeenCalled()
  await expect(spoken.done).rejects.toThrow('Disconnected')
})

it('does not replay a partially played reply even with a later chunk queued and the context suspended again', async () => {
  const { ctx, starts, spoken, chunk, drop } = await start()
  chunk()
  ctx.currentTime = starts[0]! + 0.5
  chunk()
  expect(starts[1]).toBeGreaterThan(ctx.currentTime)
  ctx.state = 'suspended'
  drop()
  await expect(spoken.done).rejects.toThrow('Disconnected')
  expect(speakOnComputer).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalled()
})

it.each(['silent', 'suspended', 'running'])('falls back once before playback (%s)', async state => {
  const { ctx, starts, spoken, chunk, drop } = await start(state === 'suspended' ? state : 'running')
  if (state !== 'silent') {
    chunk()
    expect(starts[0]).toBeGreaterThan(ctx.currentTime)
  }
  drop()
  await spoken.done
  expect(ctx.close).toHaveBeenCalledBefore(vi.mocked(speakOnComputer))
  expect(speakOnComputer).toHaveBeenCalledExactlyOnceWith(text, undefined, 1.25)
})

it('does not revive a stopped reading while a disconnect is settling', async () => {
  const { spoken, chunk, drop } = await start('suspended')
  chunk()
  drop()
  spoken.stop()
  await expect(spoken.done).rejects.toThrow('Disconnected')
  expect(speakOnComputer).not.toHaveBeenCalled()
})
