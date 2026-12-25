import type { AgentTool, AgentToolContext, DeclaredTool, ToolOutcome } from './agent-loop.js'
import type { PageMove, WebCourier, WebPage } from './web-types.js'
import { findOf, pageReport, str } from './page-report.js'
import { makeMove, pageEachTool } from './page-each.js'
import { LEFT_FOR_PERSON, READER, readerOf } from './people-text.js'

const PAGE_STEPS_MAX = 12

export const WALL_UNREAD = 'That source needs the person (a sign-in or a robot check) and was not read. Read another source; if none has it, name this as the missing part.'

export type SignIn = (url: string, signal?: AbortSignal) => Promise<boolean>

type Reader = Pick<AgentToolContext, 'signal' | 'unattended'>

export async function pastWall(page: WebPage, signIn: SignIn | undefined, again: () => Promise<WebPage>, reader: Reader): Promise<WebPage | undefined> {
  for (let at = page; ; at = await again()) {
    if (!at.wall) return at
    if (!signIn || reader.unattended || !await signIn(at.url, reader.signal)) return undefined
  }
}

export const readPastWall = async (courier: WebCourier, readOpen: NonNullable<WebCourier['readOpen']>, signIn: SignIn | undefined, reader: Reader): Promise<WebPage | undefined> =>
  pastWall(await readOpen(reader.signal), signIn, async () => {
    const page = await readOpen(reader.signal)
    return page.wall ? courier.fetchPage(page.url, reader.signal) : page
  }, reader)

interface PageToolDeps {
  signIn?: SignIn
}

export function pageTools(deps: PageToolDeps, courier: WebCourier): AgentTool[] {
  const readOpen = courier.readOpen
  if (!readOpen) return []
  const after = async (move: PageMove, what: string, args: Record<string, unknown>, context: AgentToolContext): Promise<string | ToolOutcome> => {
    if (move.committed) context.onCommitted?.()
    if (move.left)
      return `${LEFT_FOR_PERSON}: "${move.refused || what}" was not pressed; the words typed for people stay written there for the person to send`
    if (move.later)
      return `"${move.refused || what}" was not pressed: it waits for the person's approval in their task list. Continue with the rest of the work, and at the end list what waits for approval`
    if (move.theirs)
      return `the person read what "${move.refused || what}" would do and chose to do it themselves - the page is open in front of them; say what is left for them and wait for their word`
    if (move.refused !== undefined)
      return `"${move.refused || what}" was not pressed: it would submit or commit something and the person did not allow it. Say what is left undone, in one line`
    if (!move.ok) return `that did not work: ${move.error ?? `could not ${what}`} - read_open_page lists the page's controls with their numbers; a control is named by its words or its number (#12)`
    const page = await readPastWall(courier, readOpen, deps.signIn, context)
    if (!page) return WALL_UNREAD
    if (!page.text.trim() && !page.dialog && !page.controls?.length && !page.faults?.length && !page.downloads?.length)
      return `${what}: done, but the page shows nothing readable yet - call read_open_page in a moment, or look at it with look`
    const answered = Boolean(page.dialog) || Boolean(page.faults?.length) || Boolean(page.downloads?.length)
    const still =
      move.changed === false && !answered
        ? `${what}: nothing on the page changed, so that was probably not the thing meant - press another of the controls below by its number, or look at the page and press the point\n`
        : ''
    return {
      text: (still || (findOf(args) ? `${what}: action completed; the text search below is not an action result.\n` : '')) + pageReport(page, 1, findOf(args)),
      ...(!still && !findOf(args) ? { page } : {}),
      ...(page.text.trim() && move.changed !== false && !page.faults?.length && !findOf(args) ? { observedAfterAction: true } : {}),
      ...(move.committed ? { committed: true } : {}),
    }
  }
  const tools: (Omit<DeclaredTool, 'run'> & { run(args: Record<string, unknown>, context: AgentToolContext): Promise<string | ToolOutcome> })[] = []
  if (courier.press) {
    const press = courier.press
    tools.push({
      name: 'press', effect: 'act', acts: false,
      description: 'Press a link, tab or button on the open page, by its words or its number in the control list. Anything that would submit, save, send or buy asks the person first. Returns the page after the press.',
      argsSchema: { type: 'object', properties: { target: { type: 'string' }, find: { type: 'string' } }, required: ['target'] },
      async run(args, context) {
        const target = str(args, 'target')
        if (!target) return 'press needs the words on the thing to press, or its number (#12)'
        return after(await press(target, context.signal), `press "${target}"`, args, context)
      },
    })
  }
  if (courier.typeText) {
    const typeText = courier.typeText
    tools.push({
      name: 'type_text', effect: 'act', acts: false,
      description: 'Type into a text field on the open page, by its words or number; enter presses Enter after it and is refused in posting forms. Never a password. Returns the page after it.',
      argsSchema: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' }, reader: READER, enter: { type: 'boolean' }, find: { type: 'string' } }, required: ['target', 'text', 'reader'] },
      async run(args, context) {
        const target = str(args, 'target')
        const text = typeof args['text'] === 'string' ? args['text'] : ''
        const reader = readerOf(args['reader'])
        if (!target || !text || !reader) return 'type_text needs the box (its words or #12), the text and reader: people or app; nothing was typed'
        return after(await typeText(target, text, args['enter'] === true, context.signal, reader), `type into "${target}"`, args, context)
      },
    })
  }
  if (courier.choose) {
    const choose = courier.choose
    tools.push({
      name: 'choose', effect: 'act', acts: false,
      description: 'Pick an entry from a dropdown or list on the open page, by the words on the list or its number and the words on the entry. Returns the page after the choice.',
      argsSchema: { type: 'object', properties: { target: { type: 'string' }, option: { type: 'string' }, find: { type: 'string' } }, required: ['target', 'option'] },
      async run(args, context) {
        const target = str(args, 'target')
        const option = str(args, 'option')
        if (!target || !option) return 'choose needs the list (its words or #12) and the entry'
        return after(await choose(target, option, context.signal), `choose "${option}" in "${target}"`, args, context)
      },
    })
  }
  if (courier.scroll) {
    const scroll = courier.scroll
    tools.push({
      name: 'scroll', effect: 'read', acts: false,
      description: 'Scroll the open page or its open dialog: down, up, left, right, top, bottom, or to given words or a control number. Returns what is then in view.',
      argsSchema: { type: 'object', properties: { to: { type: 'string' }, find: { type: 'string' } }, required: ['to'] },
      async run(args, context) {
        const to = str(args, 'to') || 'down'
        return after(await scroll(to, context.signal), `scroll ${to}`, args, context)
      },
    })
  }
  if (courier.hover) {
    const hover = courier.hover
    tools.push({
      name: 'hover', effect: 'read', acts: false,
      description: 'Rest the pointer on something on the open page, by its words or number, for a menu that opens on hover. Returns the page after it.',
      argsSchema: { type: 'object', properties: { target: { type: 'string' }, find: { type: 'string' } }, required: ['target'] },
      async run(args, context) {
        const target = str(args, 'target')
        if (!target) return 'hover needs the words on the thing, or its number (#12)'
        return after(await hover(target, context.signal), `hover "${target}"`, args, context)
      },
    })
  }
  if (courier.pressKey) {
    const pressKey = courier.pressKey
    tools.push({
      name: 'press_key', effect: 'act', acts: false,
      description: 'Press one key on the open page: Escape, Tab, PageDown, an arrow key, or Enter where it does not post. Returns the page after the key.',
      argsSchema: { type: 'object', properties: { key: { type: 'string' }, find: { type: 'string' } }, required: ['key'] },
      async run(args, context) {
        const key = str(args, 'key')
        if (!key) return 'press_key needs the key'
        return after(await pressKey(key, context.signal), `press ${key}`, args, context)
      },
    })
  }
  if (courier.reveal) {
    const reveal = courier.reveal
    tools.push({
      name: 'reveal', effect: 'read', acts: false,
      description: 'Open the folded part of the open page that holds the given words, such as a closed section or an unselected tab. Returns what came into view.',
      argsSchema: { type: 'object', properties: { find: { type: 'string' } }, required: ['find'] },
      async run(args, context) {
        const word = str(args, 'find')
        if (!word) return 'reveal needs the words that are out of sight'
        return after(await reveal(word, context.signal), `open the part holding "${word}"`, args, context)
      },
    })
  }
  if (courier.pressPoint) {
    const pressPoint = courier.pressPoint
    tools.push({
      name: 'press_point', effect: 'act', acts: false,
      description: 'Press a point on the open page, given as fractions across and down the page picture. Anything that would submit or commit is refused. Returns the page after the press.',
      argsSchema: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, find: { type: 'string' } }, required: ['x', 'y'] },
      async run(args, context) {
        const x = typeof args['x'] === 'number' ? args['x'] : Number.NaN
        const y = typeof args['y'] === 'number' ? args['y'] : Number.NaN
        if (!Number.isFinite(x) || !Number.isFinite(y)) return 'press_point needs x and y as fractions of the picture, between 0 and 1'
        return after(await pressPoint(x, y, context.signal), `press the point ${x.toFixed(2)},${y.toFixed(2)}`, args, context)
      },
    })
  }
  const { press, typeText, choose, pressKey } = courier
  if (press && typeText && choose && pressKey) {
    tools.push({
      name: 'page_steps', effect: 'act', acts: false,
      description:
        `make moves on the open page - one move, or several known moves in order in one call: press a link, tab, date or button; type into a field ("enter": true presses Enter after it, for a search box - refused in posting forms; websites may autosave typed text); choose an entry in a list; rest the pointer on a menu that opens on hover; press a key (Escape, ArrowDown, Tab, PageDown); scroll the page or its dialog ("down", "up", "bottom", "top", or to words or #12). Controls are named by their words or their number from the latest page report. At anything that would submit, save, send or buy, the app asks the person first. The page is read once at the end, so a move that needs what an earlier one reveals (a list that only opens after a press) goes in a new call. Stops at the first move that fails, changes nothing or waits for approval - args: {"steps": [{"do": "press", "target": "Time Report"}, {"do": "choose", "target": "Project", "option": "ChatX"}, {"do": "type", "target": "#12", "text": "4"}, {"do": "hover", "target": "Menu"}, {"do": "scroll", "to": "down"}, {"do": "type", "target": "Search", "text": "invoice", "enter": true}, {"do": "key", "key": "Tab"}]}`,
      argsSchema: { type: 'object', properties: { steps: { type: 'array', maxItems: PAGE_STEPS_MAX, items: { type: 'object', properties: { do: { type: 'string', enum: ['type', 'choose', 'press', 'hover', 'key', 'scroll'] }, target: { type: 'string' }, text: { type: 'string' }, reader: READER, enter: { type: 'boolean' }, option: { type: 'string' }, key: { type: 'string' }, to: { type: 'string' } }, required: ['do'] } } }, required: ['steps'] },
      async run(args, context) {
        const steps = args['steps']
        if (!Array.isArray(steps) || !steps.length || steps.length > PAGE_STEPS_MAX) return `that did not work: page_steps needs a list of moves (at most ${PAGE_STEPS_MAX}); no moves were made`
        const invalid = steps.findIndex(step => {
          if (!step || typeof step !== 'object' || Array.isArray(step)) return true
          const target = str(step, 'target'), kind = str(step, 'do')
          return !(kind === 'type' && target && str(step, 'text') && readerOf((step as Record<string, unknown>)['reader']) || kind === 'choose' && target && str(step, 'option') || kind === 'press' && target || kind === 'hover' && target && courier.hover || kind === 'key' && str(step, 'key') || kind === 'scroll' && str(step, 'to') && courier.scroll)
        })
        if (invalid >= 0) return `that did not work: move ${invalid + 1} is incomplete; no moves were made. type needs target, text and reader, choose needs target and option, press and hover need target, key needs key, scroll needs to`
        const done: string[] = []
        let allMoved = true, committed = false
        let last: { move: PageMove; what: string } | undefined
        for (const [index, step] of steps.entries()) {
          context.signal?.throwIfAborted()
          const target = str(step, 'target'), kind = str(step, 'do')
          const what = kind === 'type' ? `type into "${target}"` : kind === 'choose' ? `choose "${str(step, 'option')}" in "${target}"` : kind === 'press' ? `press "${target}"` : kind === 'hover' ? `hover "${target}"` : kind === 'scroll' ? `scroll ${str(step, 'to')}` : `press ${str(step, 'key')}`
          const move = await makeMove(courier, step, context.signal)
          last = { move, what }
          committed ||= move.committed === true
          if (move.committed) context.onCommitted?.()
          allMoved &&= move.changed !== false
          const stuck = !move.ok || move.later || move.theirs || move.refused !== undefined || (kind === 'press' && move.changed === false)
          if (stuck) {
            const outcome = await after(move, what, args, context)
            const text = typeof outcome === 'string' ? outcome : outcome.text
            const stopped = `that did not work: Stopped at move ${index + 1} of ${steps.length} (${what}); the moves after it were not made.\n${done.length ? `Done in order: ${done.join('; ')}.\n` : ''}${text}`
            return committed ? { text: stopped, committed: true } : stopped
          }
          done.push(what)
        }
        const outcome = await after(last!.move, `${done.length} moves`, args, context)
        return {
          text: `Done in order: ${done.join('; ')}.\n${typeof outcome === 'string' ? outcome : outcome.text}`,
          ...(allMoved && typeof outcome !== 'string' && outcome.observedAfterAction === true ? { observedAfterAction: true } : {}),
          ...(committed ? { committed: true } : {}),
        }
      },
    })
  }
  const each = pageEachTool(courier)
  if (each) tools.push(each)
  if (courier.look) {
    const look = courier.look
    const taken =
      'the page as a picture, the visible part of it: what you read off it, say as read from the picture; where the words of the page and the picture differ, prefer the words; and a thing you can see but cannot name is pressed with press_point, in fractions of this picture'
    tools.push({
      name: 'look', effect: 'read', acts: false,
      description: 'See the open page as a picture, for a canvas or image page, a chart, a map, or a control the words do not name. Returns what the picture shows.',
      argsSchema: { type: 'object', properties: {} },
      async run() {
        return 'a picture of the page can only be looked at by a brain that sees pictures; this one reads words - use read_open_page, scroll and press instead'
      },
      async runRich(_args, context) {
        const image = await look(context.signal)
        if (!image) return { text: 'no picture could be taken of the page' }
        return { text: taken, image }
      },
    })
  }
  return tools.map(tool => ({
    ...tool,
    run: async (args, context) => {
      const result = await tool.run(args, context)
      if (typeof result !== 'string' && result.observedAfterAction === true) context.onObservedAfterAction?.()
      return typeof result === 'string' ? result : result.text
    },
    runRich: tool.runRich ?? (async (args, context) => {
      const result = await tool.run(args, context)
      return typeof result === 'string' ? { text: result } : result
    }),
  }))
}
