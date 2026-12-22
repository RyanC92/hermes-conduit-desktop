import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it } from 'vitest'
import { LinkInbox } from '../src/main/linkInbox'
import { listenPending } from '../src/preload/listenPending'
import { IPC } from '../src/shared/ipc'
import { linkUrl, linkUrlFromArgs } from '../src/shared/linkUrls'

const guest = 'conduit://guest#synthetic'
const link = 'conduit://link/synthetic'
const chat = 'conduit://new?text=synthetic&send=1'
const notice = { owner: 'example', ownerName: null, bots: ['test'] }

function setup() {
  const inbox = new LinkInbox()
  const handlers = new Map<string, (event: IpcMainInvokeEvent) => unknown>()
  const main = {} as IpcMainInvokeEvent
  const dashboard = {} as IpcMainInvokeEvent
  const notices = [notice]
  inbox.register({ handle: (channel, listener) => handlers.set(channel, listener) }, event => event === main, () => notices.splice(0))
  const take = (event: IpcMainInvokeEvent, channel: string) => handlers.get(channel)!(event)
  return { inbox, main, dashboard, take, notices }
}

describe('OS links and guest notices belong to the main window', () => {
  it.each(['main', 'dashboard'])('cold launch with %s mounting first', first => {
    const { inbox, main, dashboard, take } = setup()
    inbox.enqueue(linkUrlFromArgs(['Conduit', guest])!)
    inbox.enqueue(linkUrl(link)!)
    inbox.enqueue(linkUrl(chat)!)
    for (const event of first === 'main' ? [main, dashboard] : [dashboard, main]) {
      expect(take(event, IPC.guestTakeInvite)).toEqual(event === main ? [guest] : [])
      expect(take(event, IPC.takeLinkUrl)).toEqual(event === main ? [link, chat] : [])
      expect(take(event, IPC.guestTakeRevoked)).toEqual(event === main ? [notice] : [])
    }
    for (const channel of [IPC.guestTakeInvite, IPC.takeLinkUrl, IPC.guestTakeRevoked]) {
      expect(take(main, channel)).toEqual([])
    }
  })

  it('takes queued and live revocations once even when the wake overlaps mount', async () => {
    const { main, dashboard, take, notices } = setup()
    const received: unknown[] = []
    let wake = () => {}
    const stop = listenPending(listener => {
      wake = listener
      return () => {}
    }, async () => take(main, IPC.guestTakeRevoked) as unknown[], item => received.push(item))
    const next = { ...notice, owner: 'next' }
    notices.push(next)
    expect(take(dashboard, IPC.guestTakeRevoked)).toEqual([])
    wake()
    wake()
    await Promise.resolve()
    expect(received).toEqual([notice, next])
    stop()
  })

  it.each([
    [guest, IPC.guestInvite, IPC.guestTakeInvite],
    [link, IPC.linkUrl, IPC.takeLinkUrl],
    [chat, IPC.linkUrl, IPC.takeLinkUrl]
  ])('delivers %s once per opening across missed, overlapping and warm wakes', async (url, signal, channel) => {
    const { inbox, main, dashboard, take } = setup()
    const received: string[] = []
    let wake: (() => void) | undefined
    const open = () => {
      expect(inbox.enqueue(url)).toBe(signal)
      expect(take(dashboard, channel)).toEqual([])
      wake?.()
    }
    open() // loaded, not subscribed yet
    const stop = listenPending<string>(listener => {
      wake = listener
      return () => { wake = undefined }
    }, async () => {
      expect(wake).toBeDefined()
      return take(main, channel) as string[]
    }, item => received.push(item))
    wake?.() // delayed wake for the item already taken on mount
    await Promise.resolve()
    expect(received).toEqual([url])
    open()
    open()
    await Promise.resolve()
    expect(received).toEqual([url, url, url])
    stop()
    open()
    expect(take(main, channel)).toEqual([url])
  })
})
