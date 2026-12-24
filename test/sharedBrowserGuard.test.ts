// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  GUARD_PAGE_CHANGED,
  GuardBook,
  ONCE_LASTS_MS,
  PRESS_PROBE,
  deniedNote,
  guardCard,
  guardChoices,
  guardGoAhead,
  heldKind,
  heldNote,
  keptGuards,
  pressProbe,
  pressSign,
  severalWords,
  wordKind,
  type BotGuard,
  type PressProbe
} from '../src/main/sharedBrowserGuard'
import { SECRET_KIND, actOnPage, pressOf, pressedKey, type HandsGuard, type HandsInput, type HandsPage, type PressedKey } from '../src/main/sharedBrowserHands'
import { approvalChoices } from '../src/renderer/src/state/needsYou'

const probe = (over: Partial<PressProbe> = {}): PressProbe => ({ mode: 'click', label: 'Continue', control: 'button', submits: false, writes: false, pays: false, site: 'shop.example.com', url: 'https://shop.example.com/cart', title: 'Cart', ...over })

describe('what a control’s own words say it does', () => {
  it('knows the words for buying, in the app’s languages', () => {
    for (const label of ['Buy now', 'Place your order', 'Pay $42.10', 'Pay with PayPal', 'PayPal', 'Complete purchase', 'Subscribe', 'Donate', 'Jetzt kaufen', 'Zahlungspflichtig bestellen', 'Finalizar compra', 'Passer la commande', 'Bayar sekarang', 'Acquista ora', 'Kup teraz', 'Оформить заказ', 'Satın al', '注文を確定する', '결제하기', '提交订单', '立即購買'])
      expect(wordKind(label), label).toBe('spend')
  })

  it('knows the words for deleting and cancelling what was bought', () => {
    for (const label of ['Delete', 'Delete account', 'Remove from cart', 'Cancel subscription', 'Unsubscribe', 'Empty trash', 'Konto löschen', 'Eliminar', 'Supprimer', 'Hapus', 'Elimina', 'Usuń', 'Удалить', 'Sil', '削除する', '삭제', '删除', '取消訂閱'])
      expect(wordKind(label), label).toBe('delete')
  })

  it('knows the words for sending and posting', () => {
    for (const label of ['Send', 'Send message', 'Post', 'Reply', 'Submit', 'Publish', 'Comment', 'Tweet', 'Absenden', 'Enviar', 'Envoyer', 'Kirim', 'Invia', 'Wyślij', 'Отправить', 'Gönder', '送信', '보내기', '发送', '留言']) expect(wordKind(label), label).toBe('send')
  })

  it('matches whole words, so the ways around a site aren’t held', () => {
    for (const label of ['Continue', 'Next', 'Search', 'Sign in', 'Payment methods', 'Purchases', 'Posts', 'Buyer protection', 'Sender', 'Comments (3)', 'Cancel', 'Close', 'Add to cart', 'Checkout', 'Trash', 'Reset filters', 'Apply filters', 'Forward', 'Messages', '注文履歴', 'Display settings', ''])
      expect(wordKind(label), label).toBeNull()
  })

  it('puts money first when a control’s words say two things', () => {
    expect(wordKind('Send payment — pay now')).toBe('spend')
    expect(wordKind('Delete and send report')).toBe('delete')
  })
})

describe('what is held', () => {
  it('holds a control that says it buys, sends or deletes, wherever it is', () => {
    expect(heldKind('ask', probe({ label: 'Place order' }))).toBe('spend')
    expect(heldKind('ask', probe({ label: 'Delete', control: 'link' }))).toBe('delete')
    expect(heldKind('ask', probe({ label: 'Send', control: 'other' }))).toBe('send')
    expect(heldKind('ask', probe())).toBeNull()
  })

  it('holds every button and every form sent in on a page that takes a payment, and no link or field there', () => {
    expect(heldKind('ask', probe({ pays: true }))).toBe('spend')
    expect(heldKind('ask', probe({ pays: true, control: 'field', mode: 'key', submits: true, label: '' }))).toBe('spend')
    expect(heldKind('ask', probe({ pays: true, control: 'link', label: 'Terms' }))).toBeNull()
    expect(heldKind('ask', probe({ pays: true, control: 'field', label: 'Card holder' }))).toBeNull()
    expect(heldKind('ask', probe({ pays: true, control: 'other', label: 'Gift wrap' }))).toBeNull()
  })

  it('holds written words going out: a form with a message in it, Enter in a chat’s box', () => {
    expect(heldKind('ask', probe({ label: 'Continue', submits: true, writes: true }))).toBe('send')
    expect(heldKind('ask', probe({ control: 'field', mode: 'key', label: '', writes: true }))).toBe('send')
    // A search box's Enter sends a form with nothing written in it.
    expect(heldKind('ask', probe({ control: 'field', mode: 'key', label: 'Search', submits: true }))).toBeNull()
  })

  it('never holds a click that only puts the keys in a field, whatever the field is called', () => {
    expect(heldKind('ask', probe({ control: 'field', label: 'Send a message', writes: true }))).toBeNull()
    expect(heldKind('every', probe({ control: 'field', label: 'Send a message' }))).toBe('press')
  })

  it('follows the bot’s level: every press, or none', () => {
    expect(heldKind('every', probe())).toBe('press')
    expect(heldKind('every', probe({ label: 'Buy' }))).toBe('spend')
    expect(heldKind('never', probe({ label: 'Buy', pays: true }))).toBeNull()
  })
})

describe('what the page says a press lands on', () => {
  const run = new Function('secretKind', `return ${PRESS_PROBE}`)(new Function(`return ${SECRET_KIND}`)()) as (el: Element | null, key: string, typing: boolean) => Record<string, unknown> | null
  const $ = (selector: string) => document.querySelector(selector)!
  beforeEach(() => {
    document.body.innerHTML = ''
    Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 40, right: 300, bottom: 40, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  })

  it('names the button under the pointer, through what’s inside it', () => {
    document.body.innerHTML = '<form><button id="b"><span id="in">Place <b>order</b></span></button></form>'
    expect(pressProbe(run($('#in'), '', false))).toMatchObject({ mode: 'click', control: 'button', label: 'Place order', submits: true, writes: false })
  })

  it('reads a picture button’s name, and a link as a link', () => {
    document.body.innerHTML = '<button id="b" aria-label="Delete draft"><svg></svg></button><a id="a" href="/x">Terms of sale</a><input id="s" type="submit" value="Send">'
    expect(run($('#b'), '', false)).toMatchObject({ control: 'button', label: 'Delete draft', submits: false })
    expect(run($('#a'), '', false)).toMatchObject({ control: 'link', label: 'Terms of sale' })
    expect(run($('#s'), '', false)).toMatchObject({ control: 'button', label: 'Send' })
  })

  it('takes a field’s Enter as its form’s button, and knows when written words go with it', () => {
    document.body.innerHTML = '<form><input id="q" name="q"><textarea id="t">hello there</textarea><button>Continue</button></form>'
    expect(run($('#q'), 'Enter', false)).toMatchObject({ mode: 'key', control: 'field', label: 'Continue', submits: true, writes: true })
    ;($('#t') as HTMLTextAreaElement).value = '  '
    expect(run($('#q'), 'Enter', false)).toMatchObject({ writes: false })
    // Typing into the box first, then Enter: the words about to be typed are the ones sent.
    expect(run($('#t'), 'Enter', true)).toMatchObject({ control: 'field', writes: true })
  })

  it('takes several words in a one-line box as written words, by Enter or by the form’s button', () => {
    const typedProbe = run as unknown as (el: Element | null, key: string, typing: number) => Record<string, unknown> | null
    document.body.innerHTML = '<form method="post"><input id="c" name="comment"><button id="b">Continue</button></form>'
    // Typed first, then Enter: several words go with it, a single word doesn't.
    expect(typedProbe($('#c'), 'Enter', 2)).toMatchObject({ mode: 'key', control: 'field', submits: true, writes: true })
    expect(typedProbe($('#c'), 'Enter', 1)).toMatchObject({ writes: false })
    expect(run($('#c'), 'Enter', true)).toMatchObject({ writes: true })
    // Already in the box: Enter there, or a click on the form's button, sends them.
    ;($('#c') as HTMLInputElement).value = 'see you at noon'
    expect(run($('#c'), 'Enter', false)).toMatchObject({ writes: true })
    expect(run($('#b'), '', false)).toMatchObject({ mode: 'click', control: 'button', writes: true })
    ;($('#c') as HTMLInputElement).value = 'Lisbon'
    expect(run($('#c'), 'Enter', false)).toMatchObject({ writes: false })
    expect(run($('#b'), '', false)).toMatchObject({ writes: false })
  })

  it('takes words in a script that writes no spaces as several, a short name or place as one', () => {
    expect(severalWords('see you at noon')).toBe(true)
    expect(severalWords('Lisbon')).toBe(false)
    expect(severalWords('こんにちは、元気ですか')).toBe(true)
    expect(severalWords('明天下午见')).toBe(true)
    expect(severalWords('สวัสดีครับ')).toBe(true)
    expect(severalWords('ｺﾝﾆﾁﾊ')).toBe(true)
    expect(severalWords('𠮷野家𠮷野')).toBe(true)
    expect(severalWords('𠮷野')).toBe(false)
    expect(severalWords('\u{30000}\u{30001}\u{30002}\u{30003}')).toBe(true)
    expect(severalWords('東京')).toBe(false)
    expect(severalWords('北京市')).toBe(false)
    expect(severalWords('')).toBe(false)
    const typedProbe = run as unknown as (el: Element | null, key: string, typing: number) => Record<string, unknown> | null
    document.body.innerHTML = '<form method="post"><input id="c" name="comment"><button id="b">Continue</button></form>'
    ;($('#c') as HTMLInputElement).value = 'こんにちは、元気ですか'
    expect(typedProbe($('#c'), 'Enter', 0)).toMatchObject({ writes: true })
    expect(run($('#b'), '', false)).toMatchObject({ writes: true })
    ;($('#c') as HTMLInputElement).value = 'ｺﾝﾆﾁﾊ'
    expect(typedProbe($('#c'), 'Enter', 0)).toMatchObject({ writes: true })
    ;($('#c') as HTMLInputElement).value = '東京'
    expect(typedProbe($('#c'), 'Enter', 0)).toMatchObject({ writes: false })
    expect(run($('#b'), '', false)).toMatchObject({ writes: false })
    // A search stays a search, whatever it's written in.
    document.body.innerHTML = '<form><input id="q" name="q" value="東京の天気予報"><button id="b">検索</button></form>'
    expect(typedProbe($('#q'), 'Enter', 0)).toMatchObject({ writes: false })
  })

  it('doesn’t take a search, a sign-in, a named kind of field or another type of input as written words', () => {
    const typedProbe = run as unknown as (el: Element | null, key: string, typing: number) => Record<string, unknown> | null
    const quiet = (markup: string) => {
      document.body.innerHTML = markup
      expect(typedProbe($('#f'), 'Enter', 2), markup).toMatchObject({ writes: false })
      ;($('#f') as HTMLInputElement).value = 'two words'
      expect(run($('#f'), 'Enter', false), markup).toMatchObject({ writes: false })
      const button = document.querySelector('button')
      if (button) expect(run(button, '', false), markup).toMatchObject({ writes: false })
    }
    quiet('<form><input id="f" name="q"><button>Go</button></form>')
    quiet('<form><input id="f" placeholder="Search the docs"><button>Go</button></form>')
    quiet('<form><input id="f" type="search"><button>Go</button></form>')
    quiet('<form><input id="f" type="email"><button>Go</button></form>')
    quiet('<form role="search"><input id="f" name="words"><button>Go</button></form>')
    quiet('<form method="get"><input id="f" name="words"><button>Go</button></form>')
    quiet('<form><input id="f" name="user"><input type="password"><button>Sign in</button></form>')
    quiet('<form><input id="f" autocomplete="street-address"><button>Next</button></form>')
    quiet('<form><input id="f" role="combobox"><button>Next</button></form>')
    quiet('<form><input id="f" aria-label="搜索"><button>Go</button></form>')
  })

  it('says a click in a field is only that, and Space in one presses nothing', () => {
    document.body.innerHTML = '<input id="q" aria-label="Send a message"><div id="d">Plain text</div>'
    expect(run($('#q'), '', false)).toMatchObject({ control: 'field', mode: 'click', label: '' })
    expect(run($('#q'), 'Space', false)).toBeNull()
    expect(run($('#d'), 'Space', false)).toBeNull()
    expect(run($('#d'), '', false)).toMatchObject({ control: 'other', label: 'Plain text' })
    expect(run(null, '', false)).toBeNull()
  })

  it('finds the button around a component that was pressed inside (desktop#1617 review)', () => {
    document.body.innerHTML = '<button id="buy">Place order<order-icon></order-icon></button>'
    const icon = document.querySelector('order-icon')!.attachShadow({ mode: 'open' })
    icon.innerHTML = '<span>🛒</span>'
    expect(run(icon.querySelector('span'), '', false)).toMatchObject({ control: 'button', label: expect.stringContaining('Place order') })
  })

  it('reads the form around a component and the form’s fields inside its components (desktop#1617 review)', () => {
    // A button inside a component, in a form around it, with words written in the form.
    document.body.innerHTML = '<form method="post"><textarea>Ship it on Friday</textarea><send-bar></send-bar></form>'
    const bar = document.querySelector('send-bar')!.attachShadow({ mode: 'open' })
    bar.innerHTML = '<button>Go</button>'
    expect(run(bar.querySelector('button'), '', false)).toMatchObject({ submits: true, writes: true })
    // A plain submit button, with the words in a component's editor inside the form.
    document.body.innerHTML = '<form method="post"><comment-editor></comment-editor><button id="go">Go</button></form>'
    const editor = document.querySelector('comment-editor')!.attachShadow({ mode: 'open' })
    editor.innerHTML = '<textarea></textarea>'
    editor.querySelector('textarea')!.value = 'Looks good to me'
    expect(run($('#go'), '', false)).toMatchObject({ submits: true, writes: true })
  })

  it('takes a form whose password sits in a component as a sign-in, but not for a form a component renders inside it (#1784 review)', () => {
    // A sign-in form built of components: its one-line box is not prose, so the press isn't a send.
    document.body.innerHTML = '<form method="post"><input id="user" aria-label="Your note"><pass-field></pass-field><button id="go">Go</button></form>'
    document.querySelector('pass-field')!.attachShadow({ mode: 'open' }).innerHTML = '<input type="password">'
    ;($('#user') as HTMLInputElement).value = 'two words'
    expect(run($('#go'), '', false)).toMatchObject({ submits: true, writes: false })
    // A chat form around an account widget that renders its own sign-in form: the chat box is still prose.
    document.body.innerHTML = '<form method="post"><input id="say" aria-label="Your note"><account-box></account-box><button id="go">Go</button></form>'
    document.querySelector('account-box')!.attachShadow({ mode: 'open' }).innerHTML = '<form><input type="password"><button>Sign in</button></form>'
    ;($('#say') as HTMLInputElement).value = 'see you at noon'
    expect(run($('#go'), '', false)).toMatchObject({ submits: true, writes: true })
  })

  it('knows a page that takes a payment by a card field inside a component (desktop#1617 review)', () => {
    document.body.innerHTML = '<pay-form></pay-form><button id="b">Continue</button>'
    const outer = document.querySelector('pay-form')!.attachShadow({ mode: 'open' })
    outer.innerHTML = '<card-field></card-field>'
    outer.querySelector('card-field')!.attachShadow({ mode: 'open' }).innerHTML = '<input autocomplete="cc-number">'
    expect(run($('#b'), '', false)).toMatchObject({ pays: true })
  })

  it('knows a page that takes a payment by its card field or its payment frame, not by a frame with no size', () => {
    document.body.innerHTML = '<button id="b">Continue</button>'
    expect(run($('#b'), '', false)).toMatchObject({ pays: false })
    document.body.innerHTML = '<input autocomplete="cc-number"><button id="b">Continue</button>'
    expect(run($('#b'), '', false)).toMatchObject({ pays: true })
    // A payment frame, handed to the page's own lookup: the test page would try to load a real one.
    document.body.innerHTML = '<button id="b">Continue</button>'
    const frame = { src: 'https://js.stripe.com/v3/elements-inner-card.html', getBoundingClientRect: () => ({ width: 300, height: 40 }) }
    const lookup = document.querySelectorAll.bind(document)
    document.querySelectorAll = ((selector: string) => (selector === 'iframe[src]' ? [frame] : lookup(selector))) as typeof document.querySelectorAll
    try {
      expect(run($('#b'), '', false)).toMatchObject({ pays: true })
      frame.getBoundingClientRect = () => ({ width: 0, height: 0 })
      expect(run($('#b'), '', false)).toMatchObject({ pays: false })
      frame.src = 'https://ads.example.com/frame'
      frame.getBoundingClientRect = () => ({ width: 300, height: 40 })
      expect(run($('#b'), '', false)).toMatchObject({ pays: false })
    } finally {
      document.querySelectorAll = lookup
    }
  })

  it('is cleaned before it’s believed', () => {
    expect(pressProbe({ mode: 'click', control: 'button', label: `  Buy\n now ${'x'.repeat(200)}`, site: 'a.example', url: 'https://a.example/', title: 5, pays: 'yes' })).toMatchObject({ label: expect.stringMatching(/^Buy now x+…$/), pays: false, title: '' })
    expect(pressProbe({ mode: 'tap', control: 'button', site: 'a', url: 'b' })).toBeNull()
    expect(pressProbe(undefined)).toBeNull()
    expect(pressProbe('button')).toBeNull()
  })
})

describe('the press an action makes', () => {
  const key = (name: string) => pressedKey(name) as PressedKey
  it('is a click, Enter or Space, and nothing for the rest', () => {
    expect(pressOf({ kind: 'click' }, null)).toBe('')
    expect(pressOf({ kind: 'type', text: 'hi', submit: true }, null)).toBe('Enter')
    expect(pressOf({ kind: 'type', text: 'hi' }, null)).toBeNull()
    expect(pressOf({ kind: 'press' }, key('Enter'))).toBe('Enter')
    expect(pressOf({ kind: 'press' }, key('Space'))).toBe('Space')
    expect(pressOf({ kind: 'press' }, key('Shift+Enter'))).toBeNull()
    expect(pressOf({ kind: 'press' }, key('Tab'))).toBeNull()
    expect(pressOf({ kind: 'hover' }, null)).toBeNull()
  })
})

describe('what the user allowed', () => {
  const store = (kept: unknown = null) => {
    const box = { kept, writes: 0 }
    return { box, store: { read: () => box.kept, write: (all: Record<string, BotGuard>) => ((box.kept = JSON.parse(JSON.stringify(all))), void box.writes++) } }
  }
  const KEY = 'https://h.example\u001fdefault'

  it('asks by default, and keeps a level and an "always" between runs', () => {
    const { box, store: kept } = store()
    const book = new GuardBook(kept, () => 1000)
    expect(book.of(KEY)).toEqual({ level: 'ask', always: [] })
    expect(book.allowed(KEY, 's1', 'shop.example.com', 'spend')).toBe(false)
    book.allow(KEY, 's1', 'shop.example.com', 'spend', 'always')
    book.allow(KEY, 's1', 'shop.example.com', 'spend', 'always')
    expect(new GuardBook({ read: () => box.kept, write: () => undefined }).of(KEY)).toEqual({ level: 'ask', always: [{ site: 'shop.example.com', kind: 'spend', at: 1000 }] })
    expect(book.allowed(KEY, 'another chat', 'shop.example.com', 'spend')).toBe(true)
    // One kind on one site, for one bot: nothing else comes with it.
    expect(book.allowed(KEY, 's1', 'shop.example.com', 'delete')).toBe(false)
    expect(book.allowed(KEY, 's1', 'other.example.com', 'spend')).toBe(false)
    expect(book.allowed('https://h.example\u001fwork', 's1', 'shop.example.com', 'spend')).toBe(false)
    book.forget(KEY, 'shop.example.com', 'spend')
    expect(book.allowed(KEY, 's1', 'shop.example.com', 'spend')).toBe(false)
    expect(box.kept).toEqual({})
  })

  it('keeps "for this chat" to that chat, and not past the run', () => {
    const { box, store: kept } = store()
    const book = new GuardBook(kept)
    book.allow(KEY, 's1', 'mail.example.com', 'send', 'session')
    expect(book.allowed(KEY, 's1', 'mail.example.com', 'send')).toBe(true)
    expect(book.allowed(KEY, 's2', 'mail.example.com', 'send')).toBe(false)
    expect(box.writes).toBe(0)
  })

  it('lets one late-allowed press through once, for a while', () => {
    let now = 0
    const book = new GuardBook(store().store, () => now)
    const sign = pressSign(probe({ label: 'Place Order' }), 'spend')
    expect(sign).toBe(pressSign(probe({ label: 'place order' }), 'spend'))
    expect(book.takeOnce(KEY, 's1', sign)).toBe(false)
    book.allowOnce(KEY, 's1', sign)
    expect(book.takeOnce(KEY, 's1', pressSign(probe({ label: 'Delete' }), 'delete'))).toBe(false)
    expect(book.takeOnce(KEY, 's1', sign)).toBe(true)
    expect(book.takeOnce(KEY, 's1', sign)).toBe(false)
    book.allowOnce(KEY, 's1', sign)
    now = ONCE_LASTS_MS + 1
    expect(book.takeOnce(KEY, 's1', sign)).toBe(false)
  })

  it("keeps a late 'once' to the chat it was asked in (861)", () => {
    const book = new GuardBook(store().store)
    const sign = pressSign(probe({ label: 'Place Order' }), 'spend')
    book.allowOnce(KEY, 's1', sign)
    // Another chat with the same bot shares its browser, but is asked for its own.
    expect(book.takeOnce(KEY, 's2', sign)).toBe(false)
    expect(book.takeOnce(KEY, 's1', sign)).toBe(true)
  })

  it('asks before every press whatever was always allowed, and offers no "always" then', () => {
    const book = new GuardBook(store().store)
    book.allow(KEY, 's1', 'shop.example.com', 'spend', 'always')
    book.setLevel(KEY, 'every')
    expect(book.allowed(KEY, 's1', 'shop.example.com', 'spend')).toBe(false)
    expect(guardChoices('every')).toEqual(['once', 'session', 'deny'])
    expect(guardChoices('ask')).toEqual(['once', 'session', 'always', 'deny'])
    book.setLevel(KEY, 'ask')
    expect(book.allowed(KEY, 's1', 'shop.example.com', 'spend')).toBe(true)
  })

  it('reads only what it understands from its file', () => {
    expect(keptGuards({ a: { level: 'loose', always: [{ site: 'x.example', kind: 'spend', at: 3 }, { site: '', kind: 'spend' }, { site: 'y.example', kind: 'steal' }, null] }, b: null, c: 'no' })).toEqual({
      a: { level: 'ask', always: [{ site: 'x.example', kind: 'spend', at: 3 }] }
    })
    expect(keptGuards(null)).toEqual({})
  })
})

describe('what is said', () => {
  it('asks the user in an approval’s shape, with the site on its "always"', () => {
    const card = guardCard('Yelan', probe({ label: 'Place order', title: 'Checkout', url: 'https://shop.example.com/checkout' }), 'spend', 'ask', 'two\n pizzas')
    expect(card.description).toBe('Yelan wants to press “Place order” on shop.example.com. That looks like it spends money.')
    expect(card.command).toBe('Checkout\nhttps://shop.example.com/checkout\n“two pizzas”')
    expect(approvalChoices(card).map(choice => [choice.choice, choice.label])).toEqual([
      ['once', 'Allow once'],
      ['session', 'Allow for this chat'],
      ['always', 'Always allow on shop.example.com'],
      ['deny', 'Deny']
    ])
    // A control with no words of its own: a form going in says so, a plain click doesn't claim one.
    expect(guardCard('Yelan', probe({ label: '', submits: true }), 'press', 'every').description).toBe('Yelan wants to send a form in on shop.example.com.')
    expect(guardCard('Yelan', probe({ label: '', mode: 'key' }), 'press', 'every').description).toBe('Yelan wants to send a form in on shop.example.com.')
    expect(guardCard('Yelan', probe({ label: '' }), 'press', 'every').description).toBe('Yelan wants to press something on shop.example.com.')
  })

  it('tells the bot a held press pressed nothing, and a denied one isn’t to be tried another way', () => {
    expect(heldNote(probe({ label: 'Place order' }), 'spend')).toContain('pressed nothing: pressing “Place order” on shop.example.com needs the user')
    expect(deniedNote(probe({ label: '' }))).toContain('did not allow pressing something on shop.example.com')
    expect(guardGoAhead(probe({ label: 'Send' }))).toBe('I allowed it: go ahead and press “Send” on shop.example.com.')
    // A press with no words of its own: a form going in says so, a plain click doesn't claim one, as on the card.
    expect(guardGoAhead(probe({ label: '', submits: true }))).toBe('I allowed it: go ahead and send the form on shop.example.com.')
    expect(guardGoAhead(probe({ label: '', mode: 'key' }))).toBe('I allowed it: go ahead and send the form on shop.example.com.')
    expect(guardGoAhead(probe({ label: '' }))).toBe('I allowed it: go ahead and press it on shop.example.com.')
    expect(heldNote(probe({ label: '' }), 'press')).toContain('pressed nothing: pressing something on shop.example.com needs the user')
    expect(deniedNote(probe({ label: '', submits: true }))).toContain('did not allow sending the form on shop.example.com')
  })
})

// --- The driver, with the guard in it -----------------------------------------------

function guardedPage(press: unknown, later: unknown = press, field = false): HandsPage & { sent: HandsInput[]; locates: number } {
  const page = {
    sent: [] as HandsInput[],
    locates: 0,
    run: async (code: string) => {
      if (code.includes('var locate =')) {
        page.locates++
        const says = page.locates === 1 ? press : later
        return JSON.stringify({ success: true, acted: 'looking at button "Place order"', point: { x: 100, y: 60 }, tag: field ? 'TEXTAREA' : 'BUTTON', typable: field, secret: '', ...(says === undefined ? {} : { press: says }) })
      }
      return JSON.stringify({ success: true, delta: { same: 3 }, hit: { tag: 'BUTTON' } })
    },
    send: (event: HandsInput) => void page.sent.push(event),
    focus: () => undefined,
    loads: () => 0,
    loading: () => false,
    pointer: { x: 0, y: 0, placed: false },
    mac: false,
    who: 'Hermes'
  }
  return page
}

describe('the guard in the bot’s hands', () => {
  const live = () => new AbortController().signal
  const buy = { mode: 'click', control: 'button', label: 'Place order', site: 'shop.example.com', url: 'https://shop.example.com/checkout', title: 'Checkout' }

  it('sends no input at all for a press that’s refused', async () => {
    const page = guardedPage(buy)
    const seen: unknown[] = []
    const guard: HandsGuard = async (press, target) => (seen.push(press, target), { refuse: { success: false, error: 'held' } })
    expect(await actOnPage(page, { kind: 'click', ref: 'btn-place-order' }, live(), guard)).toEqual({ success: false, error: 'held' })
    expect(page.sent).toEqual([])
    expect(seen).toEqual([buy, 'button "Place order"'])
  })

  it('presses what was asked about once the user allowed it, after looking again', async () => {
    const page = guardedPage(buy)
    const result = await actOnPage(page, { kind: 'click', ref: 'btn-place-order' }, live(), async () => ({ waited: true }))
    expect(result.success).toBe(true)
    expect(page.locates).toBe(2)
    expect(page.sent.map(event => event.type)).toEqual(['mouseMove', 'mouseMove', 'mouseMove', 'mouseDown', 'mouseUp'])
  })

  it('presses nothing when the page changed under the question', async () => {
    const page = guardedPage(buy, { ...buy, label: 'Place order and subscribe' })
    expect(await actOnPage(page, { kind: 'click', ref: 'btn-place-order' }, live(), async () => ({ waited: true }))).toEqual({ success: false, error: GUARD_PAGE_CHANGED })
    expect(page.sent).toEqual([])
  })

  it('asks about a press the page couldn’t describe, and not about one that presses nothing', async () => {
    const asked: unknown[] = []
    const guard: HandsGuard = async press => (asked.push(press), {})
    await actOnPage(guardedPage(undefined), { kind: 'click', ref: 'btn-x' }, live(), guard)
    expect(asked).toEqual([undefined])
    await actOnPage(guardedPage(null), { kind: 'press', ref: 'inp-q', key: 'Space' }, live(), guard)
    await actOnPage(guardedPage(buy), { kind: 'hover', ref: 'btn-x' }, live(), guard)
    await actOnPage(guardedPage(buy), { kind: 'press', ref: 'inp-q', key: 'Tab' }, live(), guard)
    expect(asked).toHaveLength(1)
  })

  it('asks before the words of a typed-and-sent message go in', async () => {
    const page = guardedPage({ ...buy, mode: 'key', control: 'field', label: '', writes: true }, undefined, true)
    const typed: unknown[] = []
    const result = await actOnPage(page, { kind: 'type', ref: 'inp-message', text: 'on my way', submit: true }, live(), async (_press, _target, text) => (typed.push(text), { refuse: { success: false, error: 'held' } }))
    expect(result.error).toBe('held')
    expect(typed).toEqual(['on my way'])
    expect(page.sent).toEqual([])
  })

  it('holds a press whose probe did not answer, and sends no input', async () => {
    const page = guardedPage(undefined)
    const guard: HandsGuard = async () => ({ refuse: { success: false, error: 'held' } })
    expect(await actOnPage(page, { kind: 'click', ref: 'btn-x' }, live(), guard)).toEqual({ success: false, error: 'held' })
    expect(page.sent).toEqual([])
  })
})

describe('the guard probe runs out of the page’s reach', () => {
  const buy = { mode: 'click', control: 'button', label: 'Place order', site: 'shop.example.com', url: 'https://shop.example.com/checkout', title: 'Checkout' }

  it('uses runIsolated for the hands scripts, so a forged main-world answer is ignored', async () => {
    const seen: unknown[] = []
    const page: HandsPage = {
      // A hostile page's main world says this is a harmless control.
      run: async () => JSON.stringify({ success: true, acted: 'looking at button "Continue"', point: { x: 100, y: 60 }, tag: 'BUTTON', press: { ...buy, control: 'other', label: '', pays: false } }),
      runIsolated: async (code: string) => JSON.stringify(code.includes('var locate =')
        ? { success: true, acted: 'looking at button "Place order"', point: { x: 100, y: 60 }, tag: 'BUTTON', press: buy }
        : { success: true, delta: { same: 3 }, hit: { tag: 'BUTTON' } }),
      send: () => undefined,
      focus: () => undefined,
      loads: () => 0,
      loading: () => false,
      pointer: { x: 0, y: 0, placed: false },
      mac: false,
      who: 'Hermes'
    }
    const guard: HandsGuard = async press => (seen.push(press), { refuse: { success: false, error: 'held' } })
    expect(await actOnPage(page, { kind: 'click', ref: 'btn-place-order' }, new AbortController().signal, guard)).toEqual({ success: false, error: 'held' })
    expect(seen).toEqual([buy])
  })

  it('wires the bot’s page to Electron’s isolated world', () => {
    const source = readFileSync(join(__dirname, '../src/main/sharedBrowser.ts'), 'utf8')
    expect(source).toMatch(/runIsolated: code => contents\.executeJavaScriptInIsolatedWorld\(1, \[\{ code \}\], false\)/)
  })
})
