// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import type { CutState } from '../src/shared/studio'
import './hookHarness'

const no = () => undefined
const cut = (key: string, fps: number, incomingSeconds: number): CutState => {
  const overlap = Math.round(0.2 * fps)
  const incoming = 2 * fps - overlap
  const length = Math.round(incomingSeconds * fps)
  return {
    key, fps, frames: incoming + length, at: 0, missing: [], starts: [0, incoming],
    file: '/fake/.conduit-studio/cuts/' + key + '.mp4',
    items: [
      { id: 'outgoing', hash: key + '-out', version: 1, in: 0, out: 2 * fps, xfadeIn: 0 },
      { id: 'incoming', hash: key + '-in', version: 2, in: 0, out: length, xfadeIn: overlap }
    ]
  }
}

it.each([[30, 24, false], [24, 30, false], [30, 24, true], [24, 30, true]] as const)(
  'keeps the %s fps Cut and %s fps comparison at the same elapsed shot time (following shot: %s)', async (rateA, rateB, following) => {
  const path = '../src/renderer/src/studio/Cut'
  const { Cut } = await import(/* @vite-ignore */ path) as { Cut: (props: Record<string, unknown>) => null }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: {} }) }
  const working = cut('working', rateA, 3)
  const approved = cut('approved', rateB, 1.5)
  if (following) {
    for (const c of [working, approved]) {
      const overlap = Math.round(0.2 * c.fps!)
      const start = c.frames! - overlap
      c.starts!.push(start)
      c.items.push({ id: 'tail', hash: c.key + '-tail', version: 1, in: 0, out: c.fps!, xfadeIn: overlap })
      c.frames = start + c.fps!
    }
  }
  const fixture = {
    id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [],
    plan: { scenes: working.items.map(({ id }) => ({ id })) }, sources: [], board: [], changes: [], notes: [],
    cuts: { working, approved }
  }
  try {
    await act(async () => {
      root.render(createElement(Cut, { v: fixture, detail: false, onDetail: no, focus: null, onStage: no }))
    })
    const select = div.querySelector<HTMLSelectElement>('select[aria-label="Compare with"]')!
    await act(async () => {
      select.value = 'approved'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const [a, b] = div.querySelectorAll('video')
    expect(b.src).toContain('approved.mp4')
    const startA = working.starts![1]
    const startB = approved.starts![1]
    const seek = (frame: number) => act(() => {
      a.currentTime = frame / rateA
      a.dispatchEvent(new Event('seeked'))
    })

    // At the overlap boundary, the incoming shot is the one Studio reports on both sides.
    seek(startA)
    expect(b.currentTime).toBeCloseTo(startB / rateB + 0.001, 5)
    seek(startA + rateA) // precisely one second into the incoming shot
    expect(b.currentTime).toBeCloseTo(startB / rateB + 1.001, 5)
    if (!following) {
      seek(startA + 2 * rateA) // the comparison's version is shorter
      expect(b.currentTime).toBeCloseTo((approved.frames! - 1) / rateB + 0.001, 5)
      return
    }

    // B is already playing and one frame into its next shot, within the
    // normal drift tolerance. Hold its last matching frame until A catches up.
    let paused = false
    Object.defineProperty(a, 'paused', { get: () => false })
    Object.defineProperties(b, {
      paused: { get: () => paused },
      pause: { value: () => { paused = true } },
      play: { value: async () => { paused = false } }
    })
    const tick = (frame: number) => act(() => {
      a.currentTime = frame / rateA
      a.dispatchEvent(new Event('timeupdate'))
    })
    const nextB = approved.starts![2]
    b.currentTime = nextB / rateB
    tick(startA + 2 * rateA)
    expect(b.paused).toBe(true)
    expect(b.currentTime).toBeCloseTo((nextB - 1) / rateB + 0.001, 5)
    tick(working.starts![2])
    expect(b.paused).toBe(false)
    expect(b.currentTime).toBeCloseTo(nextB / rateB + 0.001, 5)
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})
