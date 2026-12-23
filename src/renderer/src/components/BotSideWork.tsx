import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { timeLabel } from '../state/chats'
import { sideNames, type SideWork, type WorkChat } from '../state/workSide'
import { Icon } from './icons'

/**
 * A bot's workstreams under its row in the Bots list, each a click from its
 * chat (Eric, 2026-12-23, from two sidebar mockups; which ones, and in what
 * order, is state/workSide.ts's). A pinned bot is a tile with no room under
 * it, so its rows follow the tiles, each with the bot's `face`.
 */
export function BotSideWork({
  side,
  chats,
  botName,
  face,
  openIds,
  onOpen,
  onAll
}: {
  side: SideWork
  /** All of the bot's, which a row's name has to be told from. */
  chats: readonly WorkChat[]
  botName: string
  face?: ReactNode
  /** The chat on screen, by every id it goes by. */
  openIds: readonly (string | null | undefined)[]
  onOpen: (chat: WorkChat) => void
  /** Its Work list, with every workstream. */
  onAll: () => void
}) {
  const last = side.finished ? t('{count} finished', { count: side.finished }) : side.more ? t('{count} more', { count: side.more }) : null
  if (!side.rows.length && !last) return null
  const names = sideNames(side.rows, chats)
  return (
    <div className={`bot-side-kids${face ? ' with-face' : ''}`} role="group" aria-label={t('{bot}’s work', { bot: botName })}>
      {side.rows.map(chat => (
        <button
          key={chat.ref}
          className={`row bot-side-kid tone-${chat.tone}`}
          aria-current={openIds.includes(chat.sessionId) ? 'true' : undefined}
          title={`${face ? `${botName} · ` : ''}${chat.title} · ${chat.note || t('Done')}`}
          onClick={() => onOpen(chat)}
        >
          {face}
          <span className="bot-side-kid-mark" aria-hidden="true">
            {chat.tone === 'done' ? <Icon name="check" /> : null}
          </span>
          <span className="bot-side-kid-name">{names.get(chat.ref)}</span>
          <span className="bot-side-kid-note">{chat.note || timeLabel(chat.at)}</span>
        </button>
      ))}
      {last ? (
        <button className="row bot-side-kid bot-side-kid-all" onClick={onAll}>
          {face}
          <span className="bot-side-kid-name">{last}</span>
        </button>
      ) : null}
    </div>
  )
}
