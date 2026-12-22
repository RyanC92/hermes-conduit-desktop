// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { settle } from './hookHarness'
import type { Anchor, CutState, StudioView } from '../src/shared/studio'

const makeCut = (key: string, fps = 24): CutState => ({
  key, file: `/fixture/.conduit-studio/cuts/${key}.mp4`, fps, frames: 96, starts: [0], at: 0, missing: [],
  items: [{ id: 'shot', hash: key, version: 1, in: 0, out: 96, xfadeIn: 0 }]
})
const saved = { ...makeCut('exact', 30), id: 'kept', name: 'Exact saved cut' }
const note = { cut: 'approved', cutKey: 'exact', cutFrames: [45, 53] } satisfies Anchor
let root: Root
let div: HTMLDivElement
let v: StudioView
let changed: (id: string) => void
let calls: string[]
let lastChange: unknown
const video = () => div.querySelector('video')!
const tab = (label: string) => [...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent?.trim() === label)!
const choice = () => div.querySelector<HTMLSelectElement>('select[aria-label="Which pass"]')?.value
const click = (button: HTMLButtonElement) => act(() => button.click())
const jump = () => click(div.querySelector<HTMLButtonElement>('button[title="Go there"]')!)
const ready = (el = video()) => {
  Object.defineProperty(el, 'readyState', { value: 1, configurable: true })
  act(() => el.dispatchEvent(new Event('loadedmetadata')))
}
const tick = () => act(async () => void await new Promise(resolve => setTimeout(resolve, 70)))
const draw = async (n: Anchor = note, passes: StudioView['passes'] = [saved], strict = false) => {
  v = {
    id: 'fixture', title: 'Timestamp notes', folder: '/fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x',
    sceneUrl: '', page: '', stageScene: null, scenes: {}, plan: { scenes: [{ id: 'shot' }] },
    cuts: { working: makeCut('working'), approved: makeCut('replacement') }, passes,
    notes: [{ id: 'N-1', text: 'Look here', status: 'sent', to: null, created: 0, ...n }],
    changes: [], shelf: [], needs: [], sources: [], board: [], idea: '', pages: [], facts: [], agents: [],
    log: [], queue: [], rendering: null, problem: null, commands: []
  } as StudioView
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = await import(/* @vite-ignore */ path)
  act(() => root.render(strict ? createElement(StrictMode, null, createElement(StudioApp)) : createElement(StudioApp)))
  await tick()
  click(tab('Your changes'))
  await settle()
}
beforeEach(() => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  calls = []
  lastChange = undefined
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'fixture')
  ;(window as unknown as { studio: unknown }).studio = {
    view: async () => v,
    act: async (_id: string, a: { op: string }) => { calls.push(a.op); if (a.op === 'change') lastChange = a; return { ok: {} } },
    onChanged: (fn: (id: string) => void) => { changed = fn; return () => {} }
  }
})
afterEach(() => { act(() => root.unmount()); div.remove() })

it('opens an exact saved pass, then jumps on that video’s metadata instead of the replacement Approved Cut', async () => {
  await draw()
  jump()
  await tick()
  expect(choice()).toBe('kept')
  expect(video().src).toContain('exact.mp4')
  expect(video().currentTime).toBe(0)
  const el = video()
  Object.defineProperty(el, 'currentSrc', { value: 'http://127.0.0.1:1/stale.mp4', configurable: true })
  ready(el)
  expect(el.currentTime).toBe(0)
  Object.defineProperty(el, 'currentSrc', { value: el.src, configurable: true })
  ready(el)
  expect(el.currentTime).toBeCloseTo(1.501)
  expect(calls.filter(op => !['showing', 'peaks', 'rhythm'].includes(op))).toEqual([])
})

it('does not change current playback or view when the key is gone', async () => {
  await draw(note, [])
  const el = video()
  ready(el)
  act(() => {
    el.currentTime = 0.625
    el.dispatchEvent(new Event('timeupdate'))
  })
  jump()
  await tick()
  expect(tab('Stage').getAttribute('aria-selected')).toBe('true')
  expect(video()).toBe(el)
  expect(el.currentTime).toBe(0.625)
})

it('uses the already-held Working Cut at its own frame rate after refresh', async () => {
  await draw({ ...note, cut: 'working', cutKey: 'working' })
  const el = video()
  ready(el)
  act(() => {
    el.currentTime = 0.5
    el.dispatchEvent(new Event('timeupdate'))
  })
  v = { ...v, cuts: { ...v.cuts, working: makeCut('new-working') } }
  act(() => changed(v.id))
  await tick()
  expect(video().src).toContain('working.mp4')
  jump()
  await tick()
  expect(video()).toBe(el)
  expect(el.currentTime).toBeCloseTo(45 / 24 + 0.001)
})



it('cancels the pending review seek if the person chooses a different Cut while media loads', async () => {
  await draw()
  jump()
  await tick()
  expect(choice()).toBe('kept')
  click(tab('Working'))
  click(div.querySelector<HTMLButtonElement>('.cut-tabs button:last-child')!)
  expect(choice()).toBe('kept')
  ready()
  expect(video().currentTime).toBe(0)
})

it('targets the exact range, not an earlier source selection, after Go there', async () => {
  await draw()
  Object.assign(v.plan.scenes[0], { file: 'talk.mp4' })
  v.sources = [{ file: 'talk.mp4', name: 'Talk', kind: 'video', uses: [], unused: [[4, 6]], seconds: 8, transcript: false }]
  click(tab('Cut'))
  await tick()
  click(div.querySelector<HTMLButtonElement>('.origin .gold-soft')!)
  expect(div.querySelector('.compose .what')?.textContent).toContain('Talk')
  jump()
  await tick()
  expect(div.querySelector('.compose')).toBeNull()
  ready()
  // A second jump to the already loaded pass must retain the range too.
  jump()
  await tick()
  const keep = [...div.querySelectorAll('button')].find(b => b.textContent === 'Keep')!
  await act(async () => keep.click())
  expect(lastChange).toMatchObject({ where: 'cut', cut: 'kept', cutKey: 'exact', range: [45, 53] })
})

it('does not reopen the old Film composer on the first marker after a point jump', async () => {
  await draw({ cut: 'working', cutKey: 'working', cutFrames: [45, 45] })
  ready()
  const mark = (key: string) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  mark('i')
  video().currentTime = 1
  mark('o')
  expect(div.querySelector('.compose')).not.toBeNull()
  jump()
  await tick()
  expect(div.querySelector('.compose')).toBeNull()
  mark('i')
  expect(div.querySelector('.compose')).toBeNull()
})

it('clamps both ends of a note range to the exact saved Cut', async () => {
  await draw({ ...note, cutFrames: [100, 159] })
  jump()
  await tick()
  ready()
  expect(video().currentTime).toBeCloseTo(95 / 30 + 0.001)
})

it('keeps the pre-existing selector jump for notes without an identity key', async () => {
  const legacy = { ...note, cutKey: undefined }
  await draw(legacy)
  jump()
  await tick()
  expect(video().src).toContain('replacement.mp4')
  ready()
  expect(video().currentTime).toBeCloseTo(45 / 24 + 0.001)
})
it('fits the initial film to its actual dimensions after StrictMode replays mount effects', async () => {
  await draw(note, [saved], true)
  const el = video()
  Object.defineProperties(el, { videoWidth: { value: 720 }, videoHeight: { value: 1280 } })
  ready(el)
  const box = div.querySelector<HTMLElement>('.film-box')!
  expect(parseFloat(box.style.width) / parseFloat(box.style.height)).toBeCloseTo(720 / 1280)
})
