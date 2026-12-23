import { describe, expect, it } from 'vitest'
import { foldRuns, span, spanText, workedSpan, workedStart } from '../src/renderer/src/state/runs'
import type { TranscriptItem } from '../src/renderer/src/state/transcript'

const tool = (key: string, at?: number, durationS?: number, name = 'terminal'): TranscriptItem => ({ kind: 'tool', key, toolId: key, name, status: 'done', at, durationS })
const thought = (key: string): TranscriptItem => ({ kind: 'thinking', key, text: 'hmm', streaming: false })
const reply = (key: string): TranscriptItem => ({ kind: 'assistant', key, text: 'ok', streaming: false }) as TranscriptItem
const note = (key: string, at?: number): TranscriptItem => ({ kind: 'assistant', key, text: 'checking', commentaryOf: 'row-9', at, streaming: false })
const user = (key: string, at?: number): TranscriptItem => ({ kind: 'user', key, text: 'hi', at })
const review = (key: string): TranscriptItem => ({ kind: 'review', key, summary: 's', details: [] })

describe('foldRuns', () => {
  it("folds a turn's work items into one run, and a single work item too", () => {
    const rows = foldRuns([thought('t1'), tool('a'), tool('b'), reply('r'), tool('c'), reply('r2')])
    expect(rows.map(r => r.type)).toEqual(['steps', 'item', 'steps', 'item'])
    expect(rows[0]).toMatchObject({ id: 't1', trailing: false })
    expect(rows[2]).toMatchObject({ id: 'c', trailing: false })
  })
  it('folds progress notes with the steps around them and keeps the answer out', () => {
    const answer: TranscriptItem = { kind: 'assistant', key: 'a1', text: 'Done', at: 72_000, streaming: false }
    const rows = foldRuns([user('u1', 1000), note('n1', 2000), tool('t1', 3000, 2), note('n2', 4000), answer])
    expect(rows.map(r => r.type)).toEqual(['item', 'steps', 'item'])
    const run = rows[1]!
    expect(run.type).toBe('steps')
    if (run.type !== 'steps') return
    expect(run.items.map(i => i.kind)).toEqual(['assistant', 'tool', 'assistant'])
    expect(run).toMatchObject({ turnKey: 'u1', turnPrompt: 'hi', turnOrdinal: 1, sectionOrdinal: 0, turnStartAt: 1000, turnEndAt: 72_000 })
    expect(workedSpan(run)).toBe(71)
    expect(workedStart(run)).toBe(1000)
  })
  it('counts repeated prompts and sections so their worked keys stay distinct', () => {
    const first = foldRuns([user('u1', 1000), note('n1', 2000), reply('r1'), user('u2', 5000), note('n2', 6000)])
    const runs = first.filter(r => r.type === 'steps')
    expect(runs[0]).toMatchObject({ turnOrdinal: 1, sectionOrdinal: 0 })
    expect(runs[1]).toMatchObject({ turnOrdinal: 2, sectionOrdinal: 0 })
    const twoSections = foldRuns([user('u1', 1000), note('n1', 2000), reply('r1'), note('n2', 4000)])
    const sectionRuns = twoSections.filter(r => r.type === 'steps')
    expect(sectionRuns).toMatchObject([{ turnOrdinal: 1, sectionOrdinal: 0 }, { turnOrdinal: 1, sectionOrdinal: 1 }])
  })
  it("prefers Hermes' own turn duration to timestamps", () => {
    const answer: TranscriptItem = { kind: 'assistant', key: 'a1', text: 'Done', at: 72_000, streaming: false, turnDuration: 45 }
    const rows = foldRuns([user('u1', 1000), note('n1', 2000), answer])
    expect(workedSpan(rows[1] as never)).toBe(45)
  })
  it('keeps a clarify and a board out of a run', () => {
    const board = { ...tool('b'), board: { cards: [], next: [] } } as unknown as TranscriptItem
    expect(foldRuns([tool('a'), tool('q', undefined, undefined, 'clarify'), tool('c')]).map(r => r.type)).toEqual(['steps', 'item', 'steps'])
    expect(foldRuns([tool('a'), board]).map(r => r.type)).toEqual(['steps', 'item'])
  })
  it('marks a run at the end as trailing', () => {
    const rows = foldRuns([reply('r'), tool('a'), tool('b')])
    expect(rows[1]).toMatchObject({ type: 'steps', trailing: true })
  })
  it('folds consecutive reviews', () => {
    expect(foldRuns([review('1'), review('2'), review('3'), reply('r')]).map(r => r.type)).toEqual(['reviews', 'item'])
    expect(foldRuns([review('1'), reply('r')]).map(r => r.type)).toEqual(['item', 'item'])
  })
})

describe('step time', () => {
  it('runs from the first start to the last end', () => {
    expect(span([tool('a', 1000, 2) as never, tool('b', 5000, 3) as never])).toBe(7)
  })
  it('adds the durations without row times', () => {
    expect(span([tool('a', undefined, 2) as never, tool('b', undefined, 1.5) as never])).toBe(3.5)
    expect(span([thought('t') as never])).toBeNull()
  })
  it('reads as the phone writes it', () => {
    expect(spanText(0.4)).toBeNull()
    expect(spanText(12)).toMatch(/12\s?s/)
    expect(spanText(65)).toMatch(/1\s?m.*5\s?s/)
  })
})
