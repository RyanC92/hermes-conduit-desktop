/** @vitest-environment happy-dom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY, type ChatDisplay } from '../src/renderer/src/state/display'
import { foldChoice, forgetFolds, rememberFold, runFoldKeys } from '../src/renderer/src/state/foldChoices'
import { lastRun } from '../src/renderer/src/state/stepSummaries'
import { applyEvent, emptyTranscript, fromHistory, type AssistantItem, type TranscriptItem, type TranscriptState } from '../src/renderer/src/state/transcript'

const transcriptPath = '../src/renderer/src/components/Transcript'
let Transcript: Parameters<typeof createElement>[0]
let host: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  Transcript ??= ((await import(/* @vite-ignore */ transcriptPath)) as { Transcript: typeof Transcript }).Transcript
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host?.remove()
  host = null
  vi.useRealTimers()
})

const user = (key: string, at: number): TranscriptItem => ({ kind: 'user', key, text: 'Hi', at })
const note = (key: string, at: number, text = 'Checking'): AssistantItem => ({ kind: 'assistant', key, commentaryOf: 'row-5', text, at, streaming: false })
const tool = (key: string, at: number): TranscriptItem => ({ kind: 'tool', key, toolId: 'call_abcdef123456', name: 'terminal', status: 'done', at, durationS: 1 })
const answer = (key: string, at: number, text = 'Done.'): AssistantItem => ({ kind: 'assistant', key, text, at, streaming: false })

function mount(items: TranscriptItem[], display?: ChatDisplay) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const state: TranscriptState = { ...emptyTranscript, items }
  act(() =>
    root!.render(
      createElement(Transcript as never, {
        state,
        loading: false,
        error: null,
        ...(display ? { display } : {})
      } as never)
    )
  )
}

const stepHead = () => host!.querySelector<HTMLButtonElement>('.step-run-head')!

describe('folding a turn behind its worked row', () => {
  it('folds progress notes and tools into one Worked for row and keeps the answer visible', () => {
    mount([user('u1', 1000), note('n1', 2000), tool('t1', 3000), note('n2', 4000, 'Still checking'), answer('a1', 72_000)])
    expect(host!.innerHTML).toContain('Worked for 1m 11s · 1 tool')
    expect(host!.querySelector('.assistant[data-key="n1"]')).toBeNull()
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
    expect(stepHead().getAttribute('aria-expanded')).toBe('false')

    act(() => stepHead().click())
    expect(stepHead().getAttribute('aria-expanded')).toBe('true')
    expect(host!.textContent).toContain('Checking')
    expect(host!.textContent).toContain('Still checking')
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
  })

  it('does not count hidden tool cards in the worked row', () => {
    mount([user('u1', 1000), note('n1', 2000), tool('t1', 3000), answer('a1', 72_000)], { ...DEFAULT_DISPLAY, toolCards: false })
    expect(host!.innerHTML).toContain('Worked for 1m 11s')
    expect(host!.innerHTML).not.toContain('1 tool')
    act(() => stepHead().click())
    expect(host!.textContent).toContain('Checking')
    expect(host!.textContent).toContain('Done.')
  })

  it('folds a live progress note and keeps the final reply visible', () => {
    const liveNote: AssistantItem = { kind: 'assistant', key: 'n1', progressNote: true, text: 'Looking now.', at: 2000, streaming: false }
    mount([user('u1', 1000), liveNote, answer('a1', 7000)])
    expect(host!.innerHTML).toContain('Worked for 6s')
    expect(host!.querySelector('.assistant[data-key="n1"]')).toBeNull()
    expect(host!.querySelector('.assistant[data-key="a1"]')?.textContent).toContain('Done.')
  })

  it('reads Hermes’ turn duration from history and folds with it', () => {
    const items = fromHistory([
      { role: 'user', content: 'Check', row_id: 1, timestamp: 1_700_000_000 },
      { role: 'assistant', content: '', row_id: 2, timestamp: 1_700_000_002, display_commentary: ['Checking'], _turnDuration: 72 },
      { role: 'assistant', content: 'Done.', row_id: 3, timestamp: 1_700_000_075, _turnDuration: 72 }
    ])
    expect(items[1]).toMatchObject({ commentaryOf: 'row-2', turnDuration: 72 })
    mount(items)
    expect(host!.innerHTML).toContain('Worked for 1m 12s')
  })

  it('keys a worked section by its prompt occurrence, section ordinal and first settled words, independent of live/history ids', () => {
    const keys = runFoldKeys('n1', [note('n1', 2000)], 'Check', 1, 0)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toMatch(/^steps:section:/)
    expect(keys[1]).toBe('steps:n1')
    const liveKeys = runFoldKeys(
      'interim-1',
      [{ kind: 'assistant', key: 'interim-1', progressNote: true, text: 'Checking', streaming: false }],
      'Check',
      1,
      0
    )
    const historyKeys = runFoldKeys('row-5', [note('row-5', 2000)], 'Check', 1, 0)
    expect(liveKeys[0]).toBe(historyKeys[0])
  })

  it('keeps two worked sections in one turn independent even with identical words', () => {
    forgetFolds()
    const first = runFoldKeys('n1', [note('n1', 2000, 'Checking')], 'Check', 1, 0)
    const second = runFoldKeys('n2', [note('n2', 3000, 'Checking')], 'Check', 1, 1)
    expect(first[0]).not.toBe(second[0])
    rememberFold('probe-chat', first, true)
    expect(foldChoice('probe-chat', second)).toBeUndefined()
    forgetFolds()
  })

  it('keeps two turns with the same prompt and words independent', () => {
    forgetFolds()
    const first = runFoldKeys('n1', [note('n1', 2000, 'Checking')], 'Continue', 1, 0)
    const second = runFoldKeys('n2', [note('n2', 3000, 'Checking')], 'Continue', 2, 0)
    expect(first[0]).not.toBe(second[0])
    rememberFold('probe-chat', first, true)
    expect(foldChoice('probe-chat', second)).toBeUndefined()
    forgetFolds()
  })

  it('keeps the section identity when notes grow, a tool joins or the preview leaves', () => {
    forgetFolds()
    const single = note('n1', 2000, 'Checking')
    const grown = [single, note('n2', 3000, 'Still checking')]
    const withTool = [
      note('history-a', 2000, 'Checking'),
      { kind: 'tool' as const, key: 't1', toolId: 'call_abcdef123456', name: 'terminal', status: 'done' as const, at: 3000 }
    ]
    const shrunk = [note('history-b', 4000, 'Checking')]
    const keys = runFoldKeys('n1', [single], 'Check', 1, 0)
    expect(runFoldKeys('interim-2', grown, 'Check', 1, 0)[0]).toBe(keys[0])
    expect(runFoldKeys('tool-1', withTool, 'Check', 1, 0)).toContain(keys[0])
    rememberFold('probe-chat', keys, false)
    const joined = runFoldKeys('tool-1', withTool, 'Check', 1, 0)
    expect(foldChoice('probe-chat', joined)).toBe(false)
    rememberFold('probe-chat', joined, true)
    expect(foldChoice('probe-chat', runFoldKeys('history-row', shrunk, 'Check', 1, 0))).toBe(true)
    forgetFolds()
  })

  it('bounds the last run with progress notes without counting them as steps', () => {
    const run = lastRun([user('u1', 1000), tool('c1', 2000), note('n1', 3000), tool('c2', 4000), answer('a1', 5000)])
    expect(run?.map(item => item.key)).toEqual(['c1', 'c2'])
  })

  it('marks a live message.interim row as a progress note', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    let state = applyEvent(emptyTranscript, { type: 'message.start' })
    state = applyEvent(state, { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: false } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', progressNote: true, text: 'Looking now.' })
  })
})
