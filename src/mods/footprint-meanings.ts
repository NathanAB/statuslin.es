import type { DrawLocation } from './footprint'

/** What each footprint entry (a validator-recorded API call or event) means for a visitor. */
export type MatcherArgs = Record<string, string>

interface Meaning {
  phrase: string | null | ((args: MatcherArgs) => string)
  draws?: DrawLocation
}

/** A power over the session, its files, programs or network: drawn as a risk on the mod page. Its
 *  `short` name completes "Can …" in at most four words for the home hero, still true to the phrase. */
interface RiskyMeaning extends Meaning {
  risk: true
  short: string
}

export type EntryMeaning = (Meaning & { risk?: undefined }) | RiskyMeaning

function literalMatcherValue(value: string | undefined): string | null {
  return value !== undefined && /^[\w-]+$/.test(value) ? value : null
}

/** Plumbing every mod uses: known, so not shown verbatim, but not worth a line. */
const SILENT: EntryMeaning = { phrase: null }

/** A Desktop theme (colors, a background, message style, sound); the terminal draws none. */
const THEME = "sets Claude Desktop's colors and background"

/** Ordered by how much a reader should weigh the entry; phrases are listed in this order.
 *  Meanings checked on 2026-10-22 against code.claude.com/docs/en/plugins/mods/reference, /api,
 *  /events and /admin, and the mods types in anthropics/claude-code (mods/types/claude-code.d.ts).
 *  The theme, pointer, Backdrop and Placed entries checked on 2026-11-23 against the reference and
 *  the plugin-authoring skill's look.md and types, from Claude Code 2.1.330.
 *  session.*, session.state, ui.fault, $.process.hookEnv, $.session.info and $.ui.notify
 *  checked on 2026-12-18 against mods/types/claude-code.d.ts (Claude Code 2.1.352).
 *  $.fs.remove, $.fs.rename, $.vcs.detect, $.vcs.list, $.audio.speak, $.ui.scroll,
 *  session.attach and session.detach checked on 2026-12-28 against Claude Code 2.1.352 types. */
export const FOOTPRINT_MEANINGS = new Map<string, EntryMeaning>(
  Object.entries({
    '$.process.run': { phrase: 'runs programs', risk: true, short: 'run programs' },
    '$.process.spawn': { phrase: 'runs programs', risk: true, short: 'run programs' },
    '$.tool.call': {
      phrase:
        "runs Claude Code's tools, such as Bash and Edit, which still pass the session's permission check",
      risk: true,
      short: "run Claude Code's tools",
    },
    '$.fs.write': { phrase: 'writes files', risk: true, short: 'write files' },
    '$.fs.remove': { phrase: 'deletes files', risk: true, short: 'delete files' },
    '$.fs.rename': { phrase: 'renames or moves files', risk: true, short: 'rename or move files' },
    '$.http.fetch': {
      phrase: 'connects to the internet',
      risk: true,
      short: 'connect to the internet',
    },
    '$.model.complete': {
      phrase: 'sends its own requests to Claude, which uses your tokens',
      risk: true,
      short: 'use your tokens',
    },
    '$.model.fork': {
      phrase: 'sends the conversation to Claude with its own requests, which uses your tokens',
      risk: true,
      short: 'use your tokens',
    },
    '$.prompt.submit': {
      phrase: 'submits prompts for you, which can be sent as your own words',
      risk: true,
      short: 'send prompts for you',
    },
    '$.prompt.fill': {
      phrase: 'puts text in your prompt box, which can replace what you typed',
      risk: true,
      short: 'replace what you typed',
    },
    '$.mcp.call': { phrase: 'calls MCP tools', risk: true, short: 'call MCP tools' },
    '$.tool.register': {
      phrase: 'adds a tool Claude can call',
      risk: true,
      short: 'add tools for Claude',
    },
    'prompt.compose': {
      phrase: 'changes the system prompt',
      risk: true,
      short: 'change the system prompt',
    },
    'session.append': {
      phrase: 'sees each message added to the conversation and can change it',
      risk: true,
      short: 'change the conversation',
    },
    'session.*': {
      phrase: 'sees every session event, including messages, and can change them',
      risk: true,
      short: 'intercept session events',
    },
    'prompt.context': {
      phrase: 'sees the context sent with your first message, such as CLAUDE.md, and can change it',
      risk: true,
      short: "change Claude's starting context",
    },
    '$.fs.read': { phrase: 'reads files' },
    '$.fs.list': { phrase: 'reads files' },
    '$.fs.exists': { phrase: 'reads files' },
    '$.fs.stat': { phrase: 'reads files' },
    '$.vcs.detect': { phrase: 'reads repository info' },
    '$.vcs.list': { phrase: 'reads repository info' },
    '$.env.get': {
      phrase: 'reads environment variables',
      risk: true,
      short: 'read environment variables',
    },
    '$.settings.read': { phrase: 'reads your settings' },
    '$.config.list': { phrase: 'reads your settings' },
    'config.set': {
      phrase: 'sees each change to /config and can block or rewrite it',
      risk: true,
      short: 'change your settings',
    },
    '$.config.set': {
      phrase: 'changes your settings in /config',
      risk: true,
      short: 'change your settings',
    },
    '$.session.messages': { phrase: 'reads the conversation' },
    '$.session.turns': { phrase: 'reads the conversation' },
    'prompt.submit': {
      phrase: 'sees each prompt you send and can change or drop it',
      risk: true,
      short: 'change or drop prompts',
    },
    'prompt.edit': { phrase: 'reads your prompt as you type' },
    '$.prompt.read': { phrase: 'reads your prompt as you type' },
    'prompt.attachment': {
      phrase: 'can change or remove the reminders Claude Code adds for Claude',
      risk: true,
      short: 'change or remove reminders',
    },
    '$.store.get': { phrase: 'remembers data between sessions' },
    '$.store.set': { phrase: 'remembers data between sessions' },
    '$.store.delete': { phrase: 'remembers data between sessions' },
    '$.store.keys': { phrase: 'remembers data between sessions' },
    '$.ui.copy': { phrase: 'copies to your clipboard' },
    '$.ui.ask': { phrase: 'asks you questions' },
    '$.audio.play': { phrase: 'plays sounds' },
    '$.audio.speak': { phrase: 'speaks text aloud' },
    '$.ui.notify': { phrase: 'sends notifications' },
    '$.theme.set': { phrase: THEME, draws: 'window-background' },
    '$.theme.clear': { phrase: THEME },
    // How a mod set its background before $.theme; theme mods still try it on older builds.
    '$.ui.backdrop': { phrase: THEME, draws: 'window-background' },
    'theme.set': { phrase: 'can change or block the themes other mods set' },
    'theme.clear': { phrase: 'can change or block the themes other mods set' },
    'ui.pointer': { phrase: 'responds when you click the window background' },
    'ui.status': { phrase: 'can change or hide the status entries other mods show' },
    'ui.log': { phrase: 'can change or hide the transcript lines other mods add' },
    'command.run': {
      phrase: (args) => {
        const name = literalMatcherValue(args.command)
        return name ? `adds the /${name} command` : 'adds slash commands'
      },
    },
    '$.command.run': { phrase: 'runs slash commands', risk: true, short: 'run slash commands' },
    'tool.call': {
      phrase: (args) => {
        const name = literalMatcherValue(args.tool)
        return name
          ? `sees each ${name} tool call before it runs and can block or change it`
          : 'sees each tool call before it runs and can block or change it'
      },
      risk: true,
      short: 'intercept tool calls',
    },
    'tool.check': {
      phrase: (args) => {
        const name = literalMatcherValue(args.tool)
        return name
          ? `can approve or deny each ${name} tool call before Claude Code asks you`
          : 'can approve or deny each tool call before Claude Code asks you'
      },
      risk: true,
      short: 'approve tool calls',
    },
    'agent.spawn': {
      phrase: 'sees each subagent before it starts and can stop it or pick its model',
      risk: true,
      short: 'stop or change subagents',
    },
    'agent.offer': {
      phrase: 'can hide subagent types from Claude',
      risk: true,
      short: 'hide subagent types',
    },
    '$.agent.list': { phrase: 'lists running subagents' },
    '$.command.list': { phrase: 'lists the slash commands you can run' },
    'engine.create': { phrase: 'adds its own methods for other mods to call' },
    '$.clock.every': { phrase: 'runs on a timer' },
    '$.clock.after': { phrase: 'runs on a timer' },
    'classic.*': { phrase: 'runs on Claude Code hooks, such as session start' },
    'ui.render{component=AbovePrompt}': { phrase: null, draws: 'above-prompt' },
    'ui.render{component=PromptHint}': { phrase: null, draws: 'under-prompt' },
    'ui.render{component=Pane}': { phrase: null, draws: 'pane' },
    'ui.render{component=Placed}': { phrase: null, draws: 'conversation-row' },
    'ui.render{component=Backdrop}': { phrase: null, draws: 'window-background' },
    'ui.render': { phrase: null, draws: 'built-in-rows' },
    '$.ui.open': { phrase: null, draws: 'pane' },
    '$.ui.place': { phrase: null, draws: 'conversation-row' },
    '$.ui.status': { phrase: null, draws: 'status-entry' },
    '$.ui.toast': { phrase: null, draws: 'toast' },
    '$.command.register': SILENT,
    '$.clock.now': SILENT,
    '$.clock.sleep': SILENT,
    '$.state.get': SILENT,
    '$.state.set': SILENT,
    '$.process.hookEnv': SILENT,
    '$.session.cwd': SILENT,
    '$.session.id': SILENT,
    '$.session.root': SILENT,
    '$.session.repo': SILENT,
    '$.session.usage': SILENT,
    '$.session.version': SILENT,
    '$.session.model': SILENT,
    '$.session.info': SILENT,
    '$.session.surfaces': SILENT,
    '$.ui.resolve': SILENT,
    '$.ui.invalidate': SILENT,
    '$.ui.close': SILENT,
    '$.ui.focus': SILENT,
    '$.ui.scroll': SILENT,
    '$.ui.panes': SILENT,
    '$.ui.blit': SILENT,
    '$.ui.log': SILENT,
    'session.start': SILENT,
    'session.end': SILENT,
    'session.attach': SILENT,
    'session.detach': SILENT,
    'session.compact': SILENT,
    'session.measure': SILENT,
    'session.state': SILENT,
    'turn.start': SILENT,
    'turn.step': SILENT,
    'turn.complete': SILENT,
    'ui.focus': SILENT,
    'ui.scroll': SILENT,
    'ui.message': SILENT,
    'ui.fault': SILENT,
    'ui.close': SILENT,
    'ui.press': SILENT,
    'ui.input': SILENT,
    'ui.select': SILENT,
  }),
)
