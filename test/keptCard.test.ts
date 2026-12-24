// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { FunctionComponent } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import type { CardChat } from '../src/renderer/src/state/cardActions'
import { parseKeptCard } from '../src/renderer/src/state/livePages'

// A reply's card kept as a Live Page, drawn as the card it is.
const card = (text: string) => ({ type: 'composed', title: 'Queue', sections: [{ items: [{ kind: 'text', text }] }] })
const kept = (text: string, more = {}) => ({ ok: true, page: { card: card(text), markdown: text, filled: ['wait'], version: 1, refreshed_at: 1_790_000_000, problems: [], ...more } })
const META = { ok: true, page: { id: 'queue', title: 'Queue', kind: 'card', current: 1, versions: [{ n: 1, created_at: 1_790_000_000 }] } }

let asked: { method: string; path: string; body: unknown }[] = []
let answer: (method: string, path: string) => unknown

async function show(module: string, name: string, props: Record<string, unknown>, chat?: Partial<CardChat>) {
  // By path, as the other component tests do: the tests' typecheck draws no JSX.
  const path = `../src/renderer/src/components/${module}.tsx`
  const Component = ((await import(/* @vite-ignore */ path)) as Record<string, FunctionComponent<Record<string, unknown>>>)[name]!
  const { CardChatContext } = await import('../src/renderer/src/state/cardActions')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(CardChatContext.Provider, { value: (chat ?? null) as CardChat | null }, createElement(Component, props))))
  await settle()
  return {
    press: async (label: string) => {
      const button = [...document.querySelectorAll('button')].find(each => each.textContent === label || each.getAttribute('aria-label') === label)
      expect(button, label).toBeTruthy()
      await act(async () => button!.click())
      await settle()
    },
    unmount: () => act(async () => root.unmount())
  }
}

const calls = (method: string, end: string) => asked.filter(each => each.method === method && each.path.split('?')[0]!.endsWith(end))

beforeEach(() => {
  asked = []
  answer = (method, path) => (path.includes('/card') ? kept('12 minutes') : method === 'POST' && path.includes('/refresh') ? kept('9 minutes') : path.includes('/data') ? { ok: true, data: {}, rev: 0 } : META)
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: async (method: string, path: string, body: unknown) => {
      asked.push({ method, path, body })
      return { ok: true, result: answer(method, path) }
    }
  }
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('a kept card', () => {
  it('reads what the plugin sends, and nothing else', () => {
    expect(parseKeptCard(kept('Hi'))).toEqual({ card: card('Hi'), markdown: 'Hi', filled: ['wait'], version: 1, refreshedAt: 1_790_000_000, problems: [] })
    expect(parseKeptCard({ ok: true, page: { markdown: 'Hi' } })).toBeNull()
    expect(parseKeptCard({ ok: true, page: { card: { type: 'weather' } } })).toBeNull()
    expect(parseKeptCard('<html>')).toBeNull()
  })

  it('opens as its card, asks for its live values, and asks again on Refresh', async () => {
    const view = await show('LivePages', 'LivePageFull', { store: { host: null, profile: 'default' }, id: 'queue', title: 'Queue', card: true, onClose: () => undefined })
    expect(document.body.textContent).toContain('9 minutes')
    expect(calls('POST', '/refresh').map(each => each.body)).toEqual([{ max_age: 300 }])
    expect(calls('GET', '/html')).toEqual([])
    await view.press('Refresh')
    expect(calls('POST', '/refresh').at(-1)?.body).toEqual({ max_age: 0 })
    await view.unmount()
  })

  it('says when a Refresh fails, and keeps the card', async () => {
    const view = await show('LivePages', 'LivePageFull', { store: { host: null, profile: 'default' }, id: 'queue', title: 'Queue', card: true, onClose: () => undefined })
    const rest = answer
    answer = (method, path) => {
      if (path.includes('/refresh')) throw new Error('No answer from the host')
      return rest(method, path)
    }
    await view.press('Refresh')
    expect(document.body.textContent).toContain('9 minutes')
    expect(document.body.textContent).toContain('couldn’t be updated')
    answer = rest
    await view.press('Refresh')
    expect(document.body.textContent).not.toContain('couldn’t be updated')
    await view.unmount()
  })

  it('leaves asking to the full screen while that is open', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const view = await show('LivePages', 'LivePageCard', { page: { id: 'queue', version: null } })
    await view.press('Open full screen')
    const before = calls('POST', '/refresh').length
    await act(async () => void vi.advanceTimersByTime(300_000))
    await settle()
    expect(calls('POST', '/refresh').length).toBe(before + 1)
    await view.unmount()
    vi.useRealTimers()
  })

  it('without live values asks nothing more', async () => {
    answer = (_method, path) => (path.includes('/card') ? kept('Boil first', { filled: [] }) : path.includes('/data') ? { ok: true, data: {}, rev: 0 } : META)
    const view = await show('LivePages', 'LivePageFull', { store: { host: null, profile: 'default' }, id: 'queue', title: 'Queue', card: true, onClose: () => undefined })
    expect(document.body.textContent).toContain('Boil first')
    expect(calls('POST', '/refresh')).toEqual([])
    await view.unmount()
  })
})

describe('Keep as Live Page', () => {
  const chat = { chat: 'c', host: '', profile: 'default', sessionIds: ['s1', 's2'], canSend: true, taps: true, drops: true, states: true, written: true, keeps: true, send: async () => true, latest: () => null } as unknown as CardChat
  const markup = '<Text>12 minutes</Text>'
  const compiled = { cards: [{ card: card('12 minutes'), markdown: '12 minutes' }] }

  it('keeps the card with its chat, then opens the page', async () => {
    const rest = answer
    answer = (method, path) => (path.includes('/boards/ui') ? compiled : rest(method, path))
    const view = await show('ReplyCard', 'ReplyCardView', { markup, complete: true }, chat)
    await view.press('Keep as Live Page')
    expect(calls('POST', '/pages').map(each => each.body)).toEqual([{ markup, sessions: ['s1', 's2'] }])
    await view.press('Open Live Page')
    expect(document.body.textContent).toContain('9 minutes')
    await view.unmount()
  })

  it('isn’t offered while the reply is written, or by a plugin without it', async () => {
    answer = () => compiled
    for (const [complete, keeps] of [[false, true], [true, false]]) {
      const view = await show('ReplyCard', 'ReplyCardView', { markup, complete }, { ...chat, keeps: keeps! })
      expect(document.body.textContent).toContain('12 minutes')
      expect(document.body.textContent).not.toContain('Keep as Live Page')
      await view.unmount()
    }
  })
})
