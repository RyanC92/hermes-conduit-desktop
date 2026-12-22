import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DEFAULT_DISPLAY } from '../src/renderer/src/state/display'
import { liveDoing } from '../src/renderer/src/state/liveDoing'
import { applyEvent, emptyTranscript } from '../src/renderer/src/state/transcript'

const fixtures = [
  { label: 'both fields missing', running: 'Tool…', completed: 'Tool' },
  { label: 'empty current name', name: '', running: 'Tool…', completed: 'Tool' },
  { label: 'whitespace current name', name: ' \t ', running: 'Tool…', completed: 'Tool' },
  { label: 'both fields blank', name: ' ', alias: '\t', running: 'Tool…', completed: 'Tool' },
  { label: 'empty name with usable alias', name: '', alias: 'read_file', running: 'Reading a file', completed: 'Read a file' },
  { label: 'whitespace name with usable alias', name: '\t', alias: 'read_file', running: 'Reading a file', completed: 'Read a file' },
  { label: 'nonblank current name takes precedence', name: 'terminal', alias: 'read_file', running: 'Running a command', completed: 'Ran a command' }
]

it.each(fixtures)('shows a title while running and completed: $label', async ({ name, alias, running, completed }) => {
  const store = new Map<string, string>()
  vi.stubGlobal('window', {
    conduit: { platform: 'linux', onEvent: () => () => {} },
    addEventListener() {},
    removeEventListener() {}
  })
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
  try {
    const path = '../src/renderer/src/components/Transcript.tsx'
    const { Transcript } = await import(/* @vite-ignore */ path)
    const active = applyEvent(emptyTranscript, { type: 'tool.start', payload: { tool_id: 'fixture', name, tool_name: alias } })
    const done = applyEvent(active, { type: 'tool.complete', payload: { tool_id: 'fixture' } })
    const state = applyEvent(done, { type: 'message.complete', payload: {} })
    const title = (snapshot: typeof active) => {
      const markup = renderToStaticMarkup(createElement(Transcript, {
        state: snapshot, loading: false, error: null, display: { ...DEFAULT_DISPLAY, toolCards: true, expandTools: true }
      }))
      const match = markup.match(/<span class="card-title">([^<]*)<\/span>/)
      expect(match).not.toBeNull()
      return match?.[1]?.trim()
    }
    expect([liveDoing(active.items), title(active), title(state)]).toEqual([running, running, completed])
    expect(state.items[0]).toMatchObject({ name: name ?? 'tool' })
  } finally {
    vi.unstubAllGlobals()
  }
})
