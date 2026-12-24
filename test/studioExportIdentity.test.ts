import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { moveRecords } from '../src/main/studio/move'
import { DATA_DIR, Production } from '../src/main/studio/production'
import { saveCutCopy } from '../src/main/studio/saveCutCopy'
import { requestCutExport } from '../src/main/studio/exportSelection'
import type { ExportState } from '../src/shared/studio'

const ff = spawnSync('ffmpeg', ['-version']).status === 0
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const frames = (file: string) => Number(String(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file])).trim())

async function cutOfFrames(p: Production, target: number, kind: 'working' | 'approved' = 'working') {
  for (let attempt = 0; attempt < 240; attempt++) {
    const c = p.view('', null).cuts[kind]
    if (c?.file && c.key && c.frames === target) return { ...c, key: c.key }
    await sleep(50)
  }
  throw Error(`No ${kind} Cut with ${target} frames`)
}

async function cutWithMusic(p: Production, target = 24) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const c = p.view('', null).cuts.working
    if (c?.file && c.key && c.frames === target && c.music) return { ...c, key: c.key }
    await sleep(50)
  }
  throw Error(`No Working Cut with music at ${target} frames`)
}

async function fixture(run: (p: Production, folder: string) => Promise<void>) {
  const folder = mkdtempSync(join(tmpdir(), 'studio-export-identity-'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=royalblue:s=160x90:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(folder, 'clip.mp4')])
  const p = openFilm(folder)
  try {
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'clip', file: 'clip.mp4', out_s: 1 }] }, { files: true, by: 'tester' })
    await run(p, folder)
  } finally {
    p.close()
    await p.settled()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

function openFilm(folder: string) {
  return new Production({
    folder, tools: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }), watch: false,
    renderer: { render: async () => ({ stale: true }), frames: async () => [] },
    reach: { poke: async () => ({ ok: true }), capabilities: () => ({ live: true, why: '' }) }
  })
}

const longer = (p: Production) => p.setPlanFrom({ edit: [{ id: 'clip', out_s: 2 }] }, { files: true, by: 'tester' })

describe.skipIf(!ff)('exports the displayed Cut identity', () => {
  it.each(['preview save', 'external edit'])('keeps a newer %s made while the full-size shot is rendering', async change => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      const dest = join(folder, 'destination.mp4')
      if (change === 'external edit') cpSync(join(folder, 'clip.mp4'), dest)
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      const fullShot = internal.fullShot
      const newer = readFileSync(shown.file!)
      internal.fullShot = async () => {
        if (change === 'preview save') await saveCutCopy(shown.file!, dest)
        else writeFileSync(dest, newer)
        return false
      }
      const older = await p.exportCut('working', dest, shown.key)
      internal.fullShot = fullShot
      expect(older.error).toMatch(/destination changed/)
      expect(older.done).toBeFalsy()
      expect(readFileSync(dest).equals(newer)).toBe(true)
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true, file: dest })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('honours Stop while the last sound check is pending and allows a new export', async () => {
    await fixture(async (p, folder) => {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=1', join(folder, 'song.wav')])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'existing.mp4')
      cpSync(join(folder, 'clip.mp4'), dest)
      const original = readFileSync(dest)
      const neighbor = join(p.data, 'export', 'run-neighbor', 'other.mp4')
      cpSync(dest, neighbor)
      const internal = p as unknown as { audioIdentity: (...args: unknown[]) => Promise<{ status: () => Promise<string> }> }
      const identify = internal.audioIdentity.bind(p)
      let checks = 0
      internal.audioIdentity = async (...args) => {
        const audio = await identify(...args)
        const status = audio.status
        audio.status = async () => {
          const result = await status()
          if (++checks === 2) p.cancelExport()
          return result
        }
        return audio
      }
      const stopped = await p.exportCut('working', dest, shown.key)
      expect(checks).toBe(2)
      expect(existsSync(neighbor)).toBe(true)
      expect.soft(stopped).toMatchObject({ error: 'Stopped' })
      expect.soft(stopped.done).toBeFalsy()
      expect.soft(readFileSync(dest).equals(original)).toBe(true)
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true, file: dest })
      expect(frames(dest)).toBe(24)
      expect(readFileSync(neighbor).equals(original)).toBe(true)
    })
  }, 45_000)

  it('renders the held earlier Working Cut, not the latest hidden behind Load', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.showing(shown.file!)
      longer(p)
      const newest = await cutOfFrames(p, 48)
      expect(newest.key).not.toBe(shown.key)
      // This signature explicitly exercises the new IPC contract on both main (red) and candidate (green).
      const exportCut = p.exportCut.bind(p) as (kind: 'working' | 'approved', to: string, key: string) => Promise<ExportState>
      const dest = join(folder, 'held-export.mp4')
      expect(await exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
      expect(p.view('', null).cuts.working?.key).toBe(newest.key)
    })
  }, 45_000)

  it('keeps the render identity when a clip in-point is trimmed and restored', async () => {
    await fixture(async p => {
      const old = await cutOfFrames(p, 24)
      p.setPlanFrom({ edit: [{ id: 'clip', in_s: 0.5 }] }, { files: true, by: 'tester' })
      const trimmed = await cutOfFrames(p, 12)
      expect(trimmed.key).not.toBe(old.key)
      expect(trimmed.items[0]).toMatchObject({ hash: old.items[0].hash, version: old.items[0].version, in: 12, out: 24 })
      p.setPlanFrom({ edit: [{ id: 'clip', in_s: null }] }, { files: true, by: 'tester' })
      expect((await cutOfFrames(p, 24)).items[0]).toEqual(old.items[0])
    })
  }, 45_000)

  it('keeps the captured key when the Cut changes while the destination dialog is pending', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      const dest = join(folder, 'after-dialog.mp4')
      let choose!: (file: string) => void
      const request = requestCutExport(p, 'working', shown.key, () => new Promise(resolve => { choose = resolve }))
      expect(existsSync(dest)).toBe(false)
      longer(p)
      const newest = await cutOfFrames(p, 48)
      expect(newest.key).not.toBe(shown.key)
      choose(dest)
      const job = await request
      expect(await job?.completion).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a different render version even if it has the same scene hash', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      // The exact render was pruned while the file played; a similarly hashed later render remains.
      shown.items[0].version += 100
      const dest = join(folder, 'unavailable-render.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('Some shots') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('exports a moved held Cut with its music and sound clips, but not a changed mix', async () => {
    await fixture(async (source, folder) => {
      const sound = (path: string, hz: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=2`, path])
      sound(join(folder, 'song.wav'), 300)
      sound(join(folder, 'hit.wav'), 440)
      source.setPlanFrom({ music: 'song.wav', audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      for (let i = 0; i < 240 && !source.view('', null).cuts.working?.mix?.clips?.length; i++) await sleep(50)
      const shown = await cutOfFrames(source, 24)
      expect(shown.mix?.clips).toHaveLength(1)
      source.close() // flush the debounced state.json write before copying
      await source.settled()
      const moved = mkdtempSync(join(tmpdir(), 'studio-moved-'))
      try {
        cpSync(folder, moved, { recursive: true, preserveTimestamps: true })
        moveRecords(join(moved, DATA_DIR), folder, moved)
        const p = openFilm(moved)
        try {
          const held = p.view('', null).cuts.working!
          expect(held.key).toBe(shown.key)
          expect(held.mix?.clips?.[0].file).toBe(join(moved, 'hit.wav'))
          p.showing(held.file!)
          longer(p)
          await cutOfFrames(p, 48)
          const dest = join(moved, 'held.mp4')
          expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
          expect(frames(dest)).toBe(24)
          sound(join(moved, 'hit.wav'), 880)
          const refused = join(moved, 'changed.mp4')
          expect(await p.exportCut('working', refused, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
          expect(existsSync(refused)).toBe(false)
        } finally {
          p.close()
          await p.settled()
        }
      } finally {
        rmSync(moved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    })
  }, 45_000)

  it('refuses edited soundtrack bytes in an otherwise held exact Cut', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const sound = (hz: number, duration: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=${duration}`, song])
      sound(300, 1)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !shown?.music; i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.music).toBe('song.wav')
      sound(600, 2)
      const dest = join(folder, 'unavailable-mix.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('refuses a lost Approved identity, never silently exporting a different one', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      expect(p.approveCut(shown.key)).toBe(1)
      const approved = await cutOfFrames(p, 24, 'approved')
      const dest = join(folder, 'missing-approved-identity.mp4')
      const exportCut = p.exportCut.bind(p) as (kind: 'working' | 'approved', to: string, key: string) => Promise<ExportState>
      expect(await exportCut('approved', dest, approved.key + '-gone')).toMatchObject({ error: expect.stringMatching(/requested Cut|that Cut|no longer/i) })
      expect(existsSync(dest)).toBe(false)
      expect(p.view('', null).cuts.approved?.key).toBe(approved.key)
      const exact = join(folder, 'approved-exact.mp4')
      const job = await requestCutExport(p, 'approved', approved.key, async () => exact)
      expect(await job?.completion).toMatchObject({ cut: 'approved', done: true })
      expect(frames(exact)).toBe(24)
    })
  }, 45_000)

  it('keeps the displayed held Working Cut exportable through seven or more newer edits', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.showing(shown.file!)
      let newest = shown
      for (const target of [30, 36, 42, 48, 54, 60, 66]) {
        p.setPlanFrom({ edit: [{ id: 'clip', out_s: target / 24 }] }, { files: true, by: 'tester' })
        newest = await cutOfFrames(p, target)
      }
      expect(newest.key).not.toBe(shown.key)
      const dest = join(folder, 'held-after-seven.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
      expect(p.view('', null).cuts.working?.key).toBe(newest.key)
      // a Cut gone from the history gets save-a-copy advice, never the newer Cut
      expect(p.exportRefusal('working', shown.key + '-gone')).toContain('Save a copy')
    })
  }, 120_000)

  it('rejects a same-size soundtrack replacement with preserved timestamps', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const tone = (hz: number) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=1`, song])
        utimesSync(song, 1700000000, 1700000000)
        return statSync(song)
      }
      const first = tone(300)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const second = tone(880)
      expect([second.size, second.mtimeMs]).toEqual([first.size, first.mtimeMs])
      const dest = join(folder, 'replacement.mp4')
      writeFileSync(dest, 'keep me')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
      await p.rebuild('working')
      const rebuilt = await cutWithMusic(p)
      expect(rebuilt.key).not.toBe(shown.key)
      expect(await p.exportCut('working', dest, rebuilt.key)).toMatchObject({ done: true })
    })
  }, 45_000)

  it('exports a held Cut when an encoder upgrade changed its preview audio packets but not its sources', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      // what an FFmpeg upgrade does: the same sources, other AAC packets in the preview file
      const packets = (file: string) => String(execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', '-']))
      const before = packets(shown.file!)
      const upgraded = join(folder, 'cut-upgraded.mp4')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', shown.file!, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', upgraded])
      renameSync(upgraded, shown.file!)
      expect(packets(shown.file!)).not.toBe(before)
      const dest = join(folder, 'upgraded-export.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a held Cut whose preview file vanished while exporting as unavailable, not as changed audio', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'gone-preview.mp4')
      const job = p.exportCut('working', dest, shown.key)
      rmSync(shown.file!, { force: true })
      expect(await job).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('exports a Cut with sound clips but no music even when a leftover musicIn sits on the plan', async () => {
    await fixture(async (p, folder) => {
      const sound = (path: string, hz: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=2`, path])
      sound(join(folder, 'song.wav'), 300)
      sound(join(folder, 'hit.wav'), 440)
      p.setPlanFrom({ music: 'song.wav', musicIn: 0.5, audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      let withSong = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(withSong?.music && withSong.mix?.clips?.length); i++) {
        await sleep(50)
        withSong = p.view('', null).cuts.working
      }
      expect(withSong?.music).toBe('song.wav')
      expect(withSong?.mix?.clips).toHaveLength(1)
      // removing the music leaves musicIn on the plan; assemble ignores it without music and stores no musicIn on the Cut
      p.setPlanFrom({ music: null }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(shown?.key && shown.key !== withSong!.key && !shown.music && shown.mix?.clips?.length); i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.key).not.toBe(withSong!.key)
      expect(p.view('', null).plan.musicIn).toBe(0.5)
      expect(shown?.music).toBeUndefined()
      expect(shown?.mix?.clips).toHaveLength(1)
      const dest = join(folder, 'no-music-export.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a Cut whose sound source became unreadable before rendering as unavailable, not as changed audio', async () => {
    await fixture(async (p, folder) => {
      const hit = join(folder, 'hit.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=2', hit])
      p.setPlanFrom({ audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(shown?.key && shown.mix?.clips?.length); i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.mix?.clips).toHaveLength(1)
      // a source that is really gone before rendering (audioIdentity returns null) is a missing source, not changed audio
      const internal = p as unknown as { audioIdentity: () => Promise<null> }
      internal.audioIdentity = async () => null
      const dest = join(folder, 'unreadable-source.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('does not publish if a sound disappears during the full-size render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'lost.mp4')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        rmSync(song)
        return false // conform the existing preview, then check the sources again
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('treats a metadata-only touch as the same sound and a same-size replacement as changed', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      type Identity = { identity: string; status: () => Promise<'same' | 'changed' | 'unavailable'> }
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<Identity | 'unstable' | null> }
      const id = await internal.audioIdentity(song, 0, shown.mix ?? {}, 24)
      expect(typeof id).toBe('object')
      const held = id as Identity
      // chmod moves ctime only; the bytes are unchanged, so the sound did not change
      chmodSync(song, 0o600)
      expect(await held.status()).toBe('same')
      // a same-size replacement that keeps the timestamps still changes the bytes
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=1', song])
      utimesSync(song, 1700000000, 1700000000)
      expect(await held.status()).toBe('changed')
    })
  }, 45_000)

  it('reports a source replaced while it was read as unstable, not as a read failure', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      await cutWithMusic(p)
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<unknown> }
      const reading = internal.audioIdentity(song, 0, {}, 24)
      // the source's generation was taken before the first read; replacing it with a different length now is a race, not a read failure
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=2', song])
      expect(await reading).toBe('unstable')
    })
  }, 45_000)

  it('tells the rebuild to try again when a sound changes while it is read, keeping the Cut', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const internal = p as unknown as { audioIdentity: () => Promise<'unstable'> }
      internal.audioIdentity = async () => 'unstable'
      await expect(p.rebuild('working')).rejects.toThrow('Try again')
      expect(p.view('', null).cuts.working?.key).toBe(shown.key)
    })
  }, 45_000)

  it('exports a held Cut after a metadata-only touch during the full-size render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'touched.mp4')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        const mode = statSync(song).mode & 0o777
        chmodSync(song, mode === 0o600 ? 0o644 : 0o600) // moves ctime only, the bytes stay the same
        return false // conform the existing preview, then check the sources again
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a same-size soundtrack replacement with preserved timestamps made during the render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const tone = (hz: number) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=1`, song])
        utimesSync(song, 1700000000, 1700000000)
        return statSync(song)
      }
      const first = tone(300)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'mid-render-replacement.mp4')
      writeFileSync(dest, 'keep me')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        const second = tone(880)
        expect([second.size, second.mtimeMs]).toEqual([first.size, first.mtimeMs])
        return false
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
    })
  }, 45_000)

  it('refuses a Cut whose sound changed while it was being read with retry advice, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'unstable.mp4')
      writeFileSync(dest, 'keep me')
      const job = p.exportCut('working', dest, shown.key)
      // the export took the source's generation before its first read; replacing it now makes the read unstable
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=2', song])
      expect(await job).toMatchObject({ error: expect.stringContaining('Try again') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
    })
  }, 45_000)

  it('reports a source that is there but can no longer be read as unstable, not as a missing file', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      type Identity = { identity: string; status: () => Promise<'same' | 'changed' | 'unavailable' | 'unstable'> }
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<Identity | 'unstable' | null> }
      const id = await internal.audioIdentity(song, 0, shown.mix ?? {}, 24)
      expect(typeof id).toBe('object')
      const held = id as Identity
      // the file is still there (its stat reads fine), it just can't be read any more: a locked file, not a missing one
      chmodSync(song, 0o000)
      try {
        expect(await held.status()).toBe('unstable')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('offers a retry when a sound source can no longer be read during the render, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'locked-source.mp4')
      writeFileSync(dest, 'keep me')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        chmodSync(song, 0o000) // the source is there, but a writer's lock keeps it from being read
        return false // conform the existing preview, then check the sources again
      }
      try {
        const result = await p.exportCut('working', dest, shown.key)
        expect(result.error).toContain('Try again')
        expect(result.error).not.toContain('no longer available')
        expect(readFileSync(dest, 'utf8')).toBe('keep me')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('reports a source that is locked before the first read as unstable, not as a missing file', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      await cutWithMusic(p)
      // the file is there (its stat reads fine), it just can't be read: a locked file, not a missing one
      chmodSync(song, 0o000)
      try {
        const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<unknown> }
        expect(await internal.audioIdentity(song, 0, {}, 24)).toBe('unstable')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('offers a retry when the sound source is locked before the export starts, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'locked-before-export.mp4')
      writeFileSync(dest, 'keep me')
      chmodSync(song, 0o000) // a writer's lock on the source, before the export reads it
      try {
        const result = await p.exportCut('working', dest, shown.key)
        expect(result.error).toContain('Try again')
        expect(result.error).not.toContain('no longer available')
        expect(readFileSync(dest, 'utf8')).toBe('keep me')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('refuses a legacy Cut with no saved mix before the dialog and on export, writing nothing', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.close()
      await p.settled()
      const stateFile = join(folder, DATA_DIR, 'state.json')
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { cuts: { working: Record<string, unknown> } }
      delete state.cuts.working.mix
      delete state.cuts.working.audio
      writeFileSync(stateFile, JSON.stringify(state, null, 1))
      const legacy = openFilm(folder)
      try {
        const key = legacy.view('', null).cuts.working?.key
        expect(key).toBe(shown.key)
        const dest = join(folder, 'legacy-export.mp4')
        let asked: string | undefined
        await expect(requestCutExport(legacy, 'working', key!, async () => ((asked = dest), dest))).rejects.toThrow('no saved audio mix')
        expect(asked).toBeUndefined()
        expect(await legacy.exportCut('working', dest, key!)).toMatchObject({ error: expect.stringContaining('no saved audio mix') })
        expect(existsSync(dest)).toBe(false)
      } finally {
        legacy.close()
        await legacy.settled()
      }
    })
  }, 45_000)
})
