/**
 * Runs in a chat, after the phone's ChatStepGroup and ChatReviewRun: a turn's
 * progress notes, thinking and tool rows read as one worked section, folded
 * to "Worked for 1m 12s · 4 tools" once the turn is done; consecutive
 * self-improvement reviews read as one line ("5 self-improvement reviews"),
 * folded until opened (#1518).
 */
import { isProgressNote, type AssistantItem, type ReviewItem, type ThinkingItem, type ToolItem, type TranscriptItem } from './transcript'

export type StepItem = ThinkingItem | ToolItem
export type WorkItem = StepItem | AssistantItem

export interface WorkRow {
  type: 'steps'
  id: string
  items: WorkItem[]
  trailing: boolean
  /** The user message that started this turn, for its elapsed time. */
  turnKey?: string
  /** That message's words, seeding its worked sections’ live/history fold keys. */
  turnPrompt?: string
  /** The occurrence of this turn's prompt among turns with the same prompt. */
  turnOrdinal?: number
  /** This worked section's ordinal among worked sections in its turn. */
  sectionOrdinal?: number
  turnStartAt?: number
  turnEndAt?: number
  /** Hermes' own turn duration in seconds (`_turnDuration`). */
  turnDurationS?: number
}

export type Row =
  | { type: 'item'; item: TranscriptItem }
  | WorkRow
  | { type: 'reviews'; id: string; items: ReviewItem[] }

/** A thinking or tool row that joins a step run: a clarify reads as its own question, and a board is part of the reply. */
export function isStep(item: TranscriptItem): item is StepItem {
  if (item.kind === 'thinking') return item.text.length > 0
  return item.kind === 'tool' && !item.board && item.name.toLowerCase() !== 'clarify'
}

/** A progress note or a step: the rows one turn's worked section folds. */
export function isWorkItem(item: TranscriptItem): item is WorkItem {
  return isStep(item) || (item.kind === 'assistant' && isProgressNote(item) && item.text.trim().length > 0)
}

function userTurnOrdinals(items: TranscriptItem[]): Map<number, number> {
  const counts = new Map<string, number>()
  const ordinals = new Map<number, number>()
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.kind !== 'user' || item.steer) continue
    const prompt = item.text.trim()
    const ordinal = (counts.get(prompt) ?? 0) + 1
    counts.set(prompt, ordinal)
    ordinals.set(i, ordinal)
  }
  return ordinals
}

function turnDetails(items: TranscriptItem[], runStart: number, runEnd: number, sectionOrdinal: number, turnOrdinals: ReadonlyMap<number, number>) {
  let turnKey: string | undefined
  let turnPrompt: string | undefined
  let turnOrdinal: number | undefined
  let turnStartAt: number | undefined
  for (let i = runStart - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steer) {
      turnKey = item.key
      turnPrompt = item.text.trim()
      turnOrdinal = turnOrdinals.get(i)
      turnStartAt = item.at
      break
    }
  }
  let turnEndAt: number | undefined
  let turnDurationS: number | undefined
  for (let i = runEnd; i < items.length; i++) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steer) break
    if (item.kind !== 'assistant') continue
    if (typeof item.turnDuration === 'number' && Number.isFinite(item.turnDuration) && item.turnDuration >= 0) turnDurationS = item.turnDuration
    if (item.at != null) turnEndAt = turnEndAt == null ? item.at : Math.max(turnEndAt, item.at)
  }
  return {
    ...(turnKey ? { turnKey } : {}),
    ...(turnPrompt ? { turnPrompt } : {}),
    ...(turnOrdinal != null ? { turnOrdinal } : {}),
    sectionOrdinal,
    ...(turnStartAt != null ? { turnStartAt } : {}),
    ...(turnEndAt != null ? { turnEndAt } : {}),
    ...(turnDurationS != null ? { turnDurationS } : {})
  }
}

/** The rows the transcript draws: runs of work items or reviews as one row each. */
export function foldRuns(items: TranscriptItem[]): Row[] {
  const rows: Row[] = []
  const turnOrdinals = userTurnOrdinals(items)
  let sectionsInTurn = 0
  let i = 0
  while (i < items.length) {
    const item = items[i]!
    if (isWorkItem(item)) {
      let j = i
      while (j < items.length && isWorkItem(items[j]!)) j++
      const run = items.slice(i, j) as WorkItem[]
      rows.push({
        type: 'steps',
        id: run[0]!.key,
        items: run,
        trailing: j === items.length,
        ...turnDetails(items, i, j, sectionsInTurn, turnOrdinals)
      })
      sectionsInTurn++
      i = j
    } else if (item.kind === 'review') {
      let j = i
      while (j < items.length && items[j]!.kind === 'review') j++
      const run = items.slice(i, j) as ReviewItem[]
      if (run.length >= 2) rows.push({ type: 'reviews', id: run[0]!.key, items: run })
      else rows.push({ type: 'item', item })
      i = j
    } else {
      if (item.kind === 'user' && !item.steer) sectionsInTurn = 0
      rows.push({ type: 'item', item })
      i++
    }
  }
  return rows
}

/** From the first work item's start to the last one's end, in seconds; null without usable times. */
export function span(items: readonly WorkItem[]): number | null {
  let first: number | null = null
  let last: number | null = null
  for (const item of items) {
    if (item.at == null) continue
    const duration = 'durationS' in item && typeof item.durationS === 'number' ? item.durationS : 0
    const end = item.at + duration * 1000
    first = first === null ? item.at : Math.min(first, item.at)
    last = last === null ? end : Math.max(last, end)
  }
  if (first !== null && last !== null) return (last - first) / 1000
  const durations = items.flatMap(item => ('durationS' in item && typeof item.durationS === 'number' ? [item.durationS] : []))
  return durations.length ? durations.reduce((a, b) => a + b, 0) : null
}

/** How long a worked section took: Hermes' own turn duration, else the turn's timestamps, else its work rows. */
export function workedSpan(row: WorkRow): number | null {
  if (row.turnDurationS != null) return row.turnDurationS
  if (row.turnStartAt != null && row.turnEndAt != null && row.turnEndAt >= row.turnStartAt) {
    return (row.turnEndAt - row.turnStartAt) / 1000
  }
  return span(row.items)
}

/** When a running worked section started, for its timer; null without a usable time. */
export function workedStart(row: WorkRow): number | null {
  if (row.turnStartAt != null) return row.turnStartAt
  return runStart(row.items)
}

/** When a run's first timed work item started; null without one. */
export function runStart(items: readonly WorkItem[]): number | null {
  let first: number | null = null
  for (const item of items) if (item.at != null) first = first === null ? item.at : Math.min(first, item.at)
  return first
}

/**
 * When the running turn began, for the status line's timer: your newest message that started a turn, as the
 * phone's ChatView.turnStart reads it. A steer went into the turn already running, so it never restarts the count.
 */
export function turnStart(items: readonly TranscriptItem[]): number | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steer) return item.at ?? null
  }
  return null
}

/** A running timer's face, "0:07", "1:05", "1:02:03", as the phone's working line counts. */
export function clockText(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const two = (n: number) => String(n).padStart(2, '0')
  return hours ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`
}

/** "12s", "1m 5s"; null under a second, which reads as no time at all. */
export function spanText(seconds: number | null, locale?: string): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 1) return null
  const total = Math.round(seconds)
  const parts = { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 }
  const Format = (Intl as unknown as { DurationFormat?: new (locale?: string, options?: object) => { format(d: object): string } }).DurationFormat
  if (Format) {
    try {
      return new Format(locale, { style: 'narrow' }).format(Object.fromEntries(Object.entries(parts).filter(([, v]) => v > 0)))
    } catch {
      // The plain form below.
    }
  }
  return [parts.hours ? `${parts.hours}h` : '', parts.minutes ? `${parts.minutes}m` : '', parts.seconds ? `${parts.seconds}s` : ''].filter(Boolean).join(' ')
}
