import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('IPC.saveBytes writes only the bytes it was given', () => {
  it('honours a view’s byteOffset and byteLength, as copyImage does', () => {
    const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    const handler = main.split('ipcMain.handle(IPC.saveBytes')[1]!.split('ipcMain.handle(')[0]!
    const line = handler.split('\n').find(l => l.includes('await writeFile('))!
    // The expression comes from this repo's own source file, not from a page or user.
    const convert = new Function('bytes', `return ${line.trim().slice('await writeFile(picked.filePath, '.length, -1)}`) as (bytes: ArrayBuffer | ArrayBufferView) => Buffer
    const whole = new Uint8Array([1, 2, 3, 4, 5, 6])
    expect([...convert(whole.subarray(2, 5))]).toEqual([3, 4, 5])
    expect([...convert(whole)]).toEqual([1, 2, 3, 4, 5, 6])
    expect([...convert(whole.buffer)]).toEqual([1, 2, 3, 4, 5, 6])
  })
})
