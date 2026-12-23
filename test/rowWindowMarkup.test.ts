import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

beforeAll(() => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: Object.assign(globalThis.window ?? {}, {
      conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }),
      addEventListener() {},
      removeEventListener() {}
    }),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
})

const summaries = {
  summary: () => null,
  lookingBack: () => false,
  explain: () => undefined
}

describe('a jumped-to step is findable in the drawn window', () => {
  it('carries every step key on its run, and on a lone step', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { StepRun, LoneStep } = (await import(/* @vite-ignore */ path)) as { StepRun: unknown; LoneStep: unknown }
    const step = (key: string) => ({ kind: 'tool', key, toolId: key, name: 'run', status: 'done', at: 0 })
    const run = createElement(StepRun as never, {
      row: { type: 'steps', id: 'k1', items: [step('k1'), step('k2')], trailing: true },
      live: false,
      expandTools: true,
      summaries,
      children: null
    } as never)
    expect(renderToStaticMarkup(run)).toContain('data-step-keys="k1 k2"')

    const lone = createElement(LoneStep as never, { step: step('lone'), live: false, summaries, children: null } as never)
    expect(renderToStaticMarkup(lone)).toContain('data-key="lone"')
  })
})

describe('a running run of steps (issue 1114)', () => {
  it('opens while it runs, unless Open tool cards is When I open them', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { StepRun } = (await import(/* @vite-ignore */ path)) as { StepRun: unknown }
    const step = (key: string) => ({ kind: 'tool', key, toolId: key, name: 'run', status: 'running', at: 0 })
    const draw = (openWhileRunning: boolean, expandTools = false) =>
      renderToStaticMarkup(
        createElement(StepRun as never, {
          row: { type: 'steps', id: 'k1', items: [step('k1'), step('k2')], trailing: true },
          live: true,
          expandTools,
          openWhileRunning,
          summaries,
          children: createElement('span', { className: 'drawn-child' })
        } as never)
      )
    expect(draw(true)).toContain('class="step-run open"')
    expect(draw(true)).toContain('drawn-child')
    const folded = draw(false)
    expect(folded).toContain('class="step-run"')
    expect(folded).toContain('aria-expanded="false"')
    expect(folded).not.toContain('drawn-child')
    expect(folded).toContain('2 steps')
    expect(draw(false, true)).toContain('class="step-run open"')
  })
})

describe('Open thinking (issue 4257)', () => {
  it('opens a run with a thought while its tool cards keep Open tool cards', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { StepRun } = (await import(/* @vite-ignore */ path)) as { StepRun: unknown }
    const tool = (key: string) => ({ kind: 'tool', key, toolId: key, name: 'run', status: 'running', at: 0 })
    const thought = { kind: 'thinking', key: 'r1', text: 'Look it up', streaming: true }
    const draw = (items: unknown[], live: boolean, openThinking: string) =>
      renderToStaticMarkup(
        createElement(StepRun as never, {
          row: { type: 'steps', id: 'k1', items, trailing: true },
          live,
          expandTools: false,
          openWhileRunning: false,
          openThinking,
          summaries,
          children: null
        } as never)
      )
    expect(draw([thought, tool('t1')], true, 'running')).toContain('class="step-run open"')
    expect(draw([thought, tool('t1')], false, 'running')).not.toContain('class="step-run open"')
    expect(draw([thought, tool('t1')], false, 'always')).toContain('class="step-run open"')
    expect(draw([tool('t1'), tool('t2')], true, 'always')).not.toContain('class="step-run open"')
    expect(draw([thought, tool('t1')], true, 'never')).not.toContain('class="step-run open"')
  })
})

describe('a thought under Open thinking (issue 4257)', () => {
  it('opens per the choice, stays open while its turn runs with the reply streaming, and keeps a hand-made pick', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { Transcript } = (await import(/* @vite-ignore */ path)) as { Transcript: unknown }
    const { DEFAULT_DISPLAY } = await import('../src/renderer/src/state/display')
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    const user = { kind: 'user', key: 'u1', text: 'Look it up' }
    const thought = { kind: 'thinking', key: 'r1', text: 'Searching first', streaming: false }
    const reply = { kind: 'assistant', key: 'a1', text: 'Here it is', streaming: true }
    const draw = (items: unknown[], running: boolean, openThinking: string) =>
      renderToStaticMarkup(
        createElement(Transcript as never, { state: { items, running }, loading: false, error: null, chatId: 'c1', display: { ...DEFAULT_DISPLAY, openThinking } } as never)
      )
    const opened = (markup: string) => /<details class="thinking" open/.test(markup)
    expect(opened(draw([user, thought], false, 'always'))).toBe(true)
    expect(opened(draw([user, thought], false, 'never'))).toBe(false)
    expect(opened(draw([user, thought, reply], true, 'running')), 'the reply streaming below keeps it open').toBe(true)
    const steer = { kind: 'user', key: 'u2', text: 'Check the docs too', steer: true }
    const queued = { kind: 'user', key: 'u3', text: 'And then this', pending: true }
    expect(opened(draw([user, thought, steer, queued, reply], true, 'running')), 'a steer or a queued prompt is still the same turn').toBe(true)
    expect(opened(draw([user, thought], false, 'running')), 'folds once the turn is done').toBe(false)
    folds.rememberFold(folds.foldChatKey(undefined, 'c1'), folds.thoughtFoldKeys({ key: 'r1', text: 'Searching first' }), false)
    expect(opened(draw([user, thought], false, 'always')), 'the reader closed it').toBe(false)
  })
})

describe('the running turn under Open thinking (issue 4257 follow-up)', () => {
  it('begins at its message.start, so a turn with no message of yours counts, and falls back to the last prompt', async () => {
    const { runningTurnStart } = await import('../src/renderer/src/state/transcript')
    const user = { kind: 'user', key: 'u1', text: 'Hi' }
    const reply = { kind: 'assistant', key: 'a1', text: 'Hello', streaming: false }
    const thought = { kind: 'thinking', key: 'r1', text: 'A cron of its own', streaming: false }
    expect(runningTurnStart({ items: [user, reply, thought] as never, turnFrom: 2, turnAt: 1 })).toBe(2)
    expect(runningTurnStart({ items: [user, reply, thought] as never })).toBe(1)
    // A chat opened mid-turn: the resume's turnFrom is past the turn's stored rows, and has no turnAt.
    expect(runningTurnStart({ items: [user, reply, thought] as never, turnFrom: 3 })).toBe(1)
    const steer = { kind: 'user', key: 'u2', text: 'Also this', steer: true }
    const queued = { kind: 'user', key: 'u3', text: 'Then that', pending: true }
    expect(runningTurnStart({ items: [user, thought, steer, queued] as never })).toBe(1)
    expect(runningTurnStart({ items: [thought] as never })).toBe(0)
  })

  it('opens a turn\'s thought with no prompt of yours, keeps the earlier turn\'s folded, and opens a run the reply has passed', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { Transcript } = (await import(/* @vite-ignore */ path)) as { Transcript: unknown }
    const { DEFAULT_DISPLAY } = await import('../src/renderer/src/state/display')
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    const draw = (state: unknown) =>
      renderToStaticMarkup(
        createElement(Transcript as never, { state, loading: false, error: null, chatId: 'c2', display: { ...DEFAULT_DISPLAY, openThinking: 'running', openRunningSteps: false } } as never)
      )
    const user = { kind: 'user', key: 'u1', text: 'Look it up' }
    const earlier = { kind: 'thinking', key: 'r0', text: 'Earlier turn thought', streaming: false }
    const hidden = { kind: 'thinking', key: 'r1', text: 'A cron turn thought', streaming: false }
    // No prompt of yours between them: only message.start's place tells the two turns apart.
    const markup = draw({ items: [user, earlier, hidden], running: true, turnFrom: 2, turnAt: 1 })
    expect(markup.match(/<details class="thinking" open/g)?.length, 'only the running turn\'s thought').toBe(1)
    expect(markup.indexOf('A cron turn thought')).toBeGreaterThan(markup.lastIndexOf('<details class="thinking" open'))
    // A run the reply streaming below has passed is no longer the last row, yet its turn still runs.
    const thought = { kind: 'thinking', key: 'r2', text: 'Run thought', streaming: false }
    const tool = { kind: 'tool', key: 't1', toolId: 't1', name: 'run', status: 'done', at: 0 }
    const streaming = { kind: 'assistant', key: 'a2', text: 'Writing it up', streaming: true }
    const passed = draw({ items: [user, thought, tool, streaming], running: true, turnFrom: 1, turnAt: 1 })
    expect(passed).toContain('class="step-run open"')
    // Opened mid-turn: the resume's turnFrom sits past the stored run, which still opens.
    const resumed = draw({ items: [user, thought, tool, streaming], running: true, turnFrom: 3 })
    expect(resumed).toContain('class="step-run open"')
    expect(draw({ items: [user, thought, tool], running: false })).not.toContain('class="step-run open"')
  })
})

describe('a run or card folded by hand (foldChoices)', () => {
  beforeEach(async () => {
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
  })

  it('stays folded when its chat opens again, and only in that chat', async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { StepRun } = (await import(/* @vite-ignore */ path)) as { StepRun: unknown }
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    const step = (key: string) => ({ kind: 'tool', key, toolId: key, name: 'run', status: 'running', at: 0 })
    const draw = (chat: string | undefined) =>
      renderToStaticMarkup(
        createElement(
          folds.FoldChat.Provider,
          { value: chat },
          createElement(StepRun as never, {
            row: { type: 'steps', id: 'row-3', items: [step('row-3'), step('row-4')], trailing: true },
            live: true,
            expandTools: false,
            openWhileRunning: true,
            summaries,
            children: null
          } as never)
        )
      )
    const a = folds.foldChatKey('default', 'chat-a')
    expect(draw(a)).toContain('class="step-run open"')
    folds.rememberFold(a, 'steps:row-3', false)
    expect(draw(a)).toContain('class="step-run"')
    expect(draw(folds.foldChatKey('default', 'chat-b'))).toContain('class="step-run open"')
    expect(draw(folds.foldChatKey('other', 'chat-a'))).toContain('class="step-run open"')
    expect(draw(undefined)).toContain('class="step-run open"')
    expect(folds.foldChatKey('default', undefined)).toBeUndefined()
  })

  it("keeps a card's toggle only once it differs from Settings or the reader picked", async () => {
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    const chat = folds.foldChatKey('default', 'chat-a')
    folds.noteFoldToggle(chat, 'row-1', true, true)
    expect(folds.foldChoice(chat, 'row-1')).toBeUndefined()
    folds.noteFoldToggle(chat, 'row-1', false, true)
    expect(folds.foldChoice(chat, 'row-1')).toBe(false)
    folds.noteFoldToggle(chat, 'row-1', true, true)
    expect(folds.foldChoice(chat, 'row-1')).toBe(true)
  })

  it("finds a live run's pick under its history row key, by its tool call's id", async () => {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { StepRun } = (await import(/* @vite-ignore */ path)) as { StepRun: unknown }
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    const step = (key: string, toolId: string) => ({ kind: 'tool', key, toolId, name: 'run', status: 'running', at: 0 })
    const chat = folds.foldChatKey('default', 'chat-a')
    const draw = (rowId: string, ids: [string, string]) =>
      renderToStaticMarkup(
        createElement(
          folds.FoldChat.Provider,
          { value: chat },
          createElement(StepRun as never, {
            row: { type: 'steps', id: rowId, items: [step(rowId, ids[0]), step(`${rowId}-2`, ids[1])], trailing: true },
            live: true,
            expandTools: false,
            openWhileRunning: true,
            summaries,
            children: null
          } as never)
        )
      )
    // Folded live, under the stream's key.
    folds.rememberFold(chat, folds.runFoldKeys('tool-live-1', [step('tool-live-1', 'call_abcdef123456') as never]), false)
    // The chat opened again draws the run from history, under another key.
    expect(draw('row-7', ['call_abcdef123456', 'call_zyxwvu654321'])).toContain('class="step-run"')
    // A numbered id repeats across turns, so it never carries a pick.
    folds.rememberFold(chat, folds.runFoldKeys('tool-live-2', [step('tool-live-2', 'functions.run:0') as never]), false)
    expect(draw('row-9', ['functions.run:0', 'functions.run:1'])).toContain('class="step-run open"')
  })

  it('a chat read again stays among those kept', async () => {
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    folds.rememberFold('first', 'k', false)
    for (let i = 0; i < folds.FOLD_CHAT_LIMIT - 1; i++) folds.rememberFold(`chat-${i}`, 'k', false)
    expect(folds.foldChoice('first', 'k')).toBe(false)
    folds.rememberFold('newest', 'k', false)
    expect(folds.foldChoice('first', 'k')).toBe(false)
    expect(folds.foldChoice('chat-0', 'k')).toBeUndefined()
  })

  it("finds a thought by its words, and a card by its call's id alone", async () => {
    const folds = await import('../src/renderer/src/state/foldChoices')
    const chat = folds.foldChatKey('default', 'chat-a')
    // Opened live as t-3; history reads it back as row-41-r, its words trimmed.
    folds.noteFoldToggle(chat, folds.thoughtFoldKeys({ key: 't-3', text: 'Check the config first.\n' }), true, false)
    expect(folds.foldChoice(chat, folds.thoughtFoldKeys({ key: 'row-41-r', text: 'Check the config first.' }))).toBe(true)
    expect(folds.foldChoice(chat, folds.thoughtFoldKeys({ key: 'row-42-r', text: 'Something else.' }))).toBeUndefined()
    // After /undo a new card can take an old card's row key: a card with its own call id never reads it.
    folds.rememberFold(chat, folds.foldKeys('row-7', 'functions.run:0'), false)
    expect(folds.foldChoice(chat, folds.foldKeys('row-7', 'call_newcall123456'))).toBeUndefined()
    expect(folds.foldKeys('row-7', 'call_newcall123456')).toEqual(['call:call_newcall123456'])
  })

  it('keeps only the most recent chats', async () => {
    const folds = await import('../src/renderer/src/state/foldChoices')
    folds.forgetFolds()
    folds.rememberFold('first', 'k', false)
    for (let i = 0; i < folds.FOLD_CHAT_LIMIT; i++) folds.rememberFold(`chat-${i}`, 'k', false)
    expect(folds.foldChoice('first', 'k')).toBeUndefined()
    expect(folds.foldChoice(`chat-${folds.FOLD_CHAT_LIMIT - 1}`, 'k')).toBe(false)
  })
})
