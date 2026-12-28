import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ModFootprint } from '@/db/schema'
import { terminalPlacement, writesInToolbar } from '@/mods/draw-placement'
import {
  DRAW_LOCATION_LABEL,
  describeFootprint,
  describeModFootprint,
  footprintRecorded,
  setsTheme,
} from '@/mods/footprint'
import { parseFootprint } from '@/mods/plugin-facts'
import {
  HOOK_ERROR_ONLY_PREVIEW,
  HOOK_ERROR_WITH_OUTPUT_PREVIEW,
  MODULE_BROKEN_PREVIEW,
  MODULE_LOAD_ERROR_ONLY_PREVIEW,
  MODULE_LOAD_ERROR_TIGHT_WRAP_PREVIEW,
} from './fixtures/hook-error-previews'

// filetree's real footprint, from the render spike (spike/results/summary.md).
const FILETREE = {
  events: [
    'classic.CwdChanged',
    'command.run{command=filetree}',
    'session.start',
    'tool.call{tool=Read}',
    'ui.focus{component=Pane, requestId=filetree}',
    'ui.render{component=Pane, requestId=filetree}',
  ],
  calls: [
    '$.clock.after',
    '$.fs.list',
    '$.fs.read',
    '$.process.run',
    '$.session.cwd',
    '$.state.get',
    '$.ui.open',
    '$.ui.resolve',
    '$.ui.toast',
  ],
}

describe('describeFootprint', () => {
  // The install panel tints the powers over the session, files, programs and network. The table
  // marks them, so rewording a phrase can't drop its tint.
  it('names which phrases are risks to weigh', () => {
    const { risks } = describeFootprint({
      events: ['tool.call'],
      calls: ['$.mcp.call', '$.fs.read', '$.command.run'],
    })
    expect(risks).toContain('calls MCP tools')
    expect(risks).toContain('runs slash commands')
    expect(risks).toContain('sees each tool call before it runs and can block or change it')
    expect(risks).not.toContain('reads files')
  })

  it('tells a recorded footprint from one that was never recorded', () => {
    expect(footprintRecorded({ events: [], calls: [] })).toBe(false)
    expect(footprintRecorded({ events: [], calls: ['$.fs.read'] })).toBe(true)
  })

  it('turns a real footprint into plain-words lines, most sensitive first', () => {
    expect(describeFootprint(FILETREE).phrases).toEqual([
      'runs programs',
      'reads files',
      'adds the /filetree command',
      'sees each Read tool call before it runs and can block or change it',
      'runs on a timer',
      'runs on Claude Code hooks, such as session start',
    ])
  })

  it('names each place the mod draws, once, in a fixed order', () => {
    const { draws } = describeFootprint({
      events: [
        'ui.render{component=PromptHint}',
        'ui.render{component=Pane, requestId=a}',
        'ui.render{component=AbovePrompt}',
        'ui.render{component=Spinner}',
        'ui.render{component=Pane, requestId=b}',
      ],
      calls: ['$.ui.status', '$.ui.toast', '$.ui.open'],
    })
    expect(draws.map((d) => DRAW_LOCATION_LABEL[d])).toEqual([
      'above the prompt',
      'under the prompt',
      'a pane',
      'a status entry',
      'a toast',
      'built-in rows',
    ])
  })

  it('shows an entry it does not know verbatim instead of dropping it', () => {
    const result = describeFootprint({
      events: ['session.start', 'weather.change{city=Oslo}'],
      calls: ['$.fs.read', '$.teleport.now'],
    })
    expect(result.phrases).toEqual(['reads files'])
    expect(result.unknown).toEqual(['weather.change{city=Oslo}', '$.teleport.now'])
  })

  it('says nothing about plumbing every mod uses', () => {
    const result = describeFootprint({
      events: ['session.start', 'turn.complete'],
      calls: ['$.state.get', '$.state.set', '$.ui.resolve', '$.ui.invalidate', '$.clock.now'],
    })
    expect(result).toEqual({ phrases: [], risks: [], shortRisks: [], unknown: [], draws: [] })
  })

  // flightdeck's hook only reads each message and after's rewrites one; neither adds any.
  it('says a session.append hook sees and can change messages, not that it adds them', () => {
    const { phrases } = describeFootprint({ events: ['session.append'], calls: [] })
    expect(phrases).toEqual(['sees each message added to the conversation and can change it'])
  })

  it('keeps a matcher it cannot read as plain words generic', () => {
    const { phrases } = describeFootprint({
      events: ['tool.call{tool=/"^mcp__skins__design$"/}', 'command.run'],
      calls: [],
    })
    expect(phrases).toEqual([
      'adds slash commands',
      'sees each tool call before it runs and can block or change it',
    ])
  })

  it("says a mod that calls $.tool.call runs Claude Code's tools, next to running programs", () => {
    const result = describeFootprint({
      events: [],
      calls: ['$.fs.read', '$.tool.call', '$.process.run'],
    })
    expect(result.unknown).toEqual([])
    expect(result.phrases).toEqual([
      'runs programs',
      "runs Claude Code's tools, such as Bash and Edit, which still pass the session's permission check",
      'reads files',
    ])
  })
})

// Each entry's meaning comes from Anthropic's mods reference, API, events and admin pages.
describe('describeFootprint on the calls and events published mods use', () => {
  const STORE = 'remembers data between sessions'
  it.each([
    ['$.store.delete', STORE, false],
    ['$.store.keys', STORE, false],
    [
      '$.model.fork',
      'sends the conversation to Claude with its own requests, which uses your tokens',
      true,
    ],
    ['$.prompt.submit', 'submits prompts for you, which can be sent as your own words', true],
    ['$.prompt.fill', 'puts text in your prompt box, which can replace what you typed', true],
    ['$.config.set', 'changes your settings in /config', true],
    ['$.command.list', 'lists the slash commands you can run', false],
    ['tool.check', 'can approve or deny each tool call before Claude Code asks you', true],
    [
      'tool.check{tool=Bash}',
      'can approve or deny each Bash tool call before Claude Code asks you',
      true,
    ],
    [
      'prompt.context',
      'sees the context sent with your first message, such as CLAUDE.md, and can change it',
      true,
    ],
    ['agent.offer', 'can hide subagent types from Claude', true],
    ['engine.create', 'adds its own methods for other mods to call', false],
    ['ui.status', 'can change or hide the status entries other mods show', false],
    ['ui.log', 'can change or hide the transcript lines other mods add', false],
    ['$.ui.notify', 'sends notifications', false],
    ['$.audio.speak', 'speaks text aloud', false],
    ['$.fs.remove', 'deletes files', true],
    ['$.fs.rename', 'renames or moves files', true],
    ['$.vcs.detect', 'reads repository info', false],
    ['$.vcs.list', 'reads repository info', false],
    ['session.*', 'sees every session event, including messages, and can change them', true],
  ] as const)('describes %s as %j, a risk: %s', (entry, phrase, risk) => {
    const result = describeFootprint({ events: [entry], calls: [] })
    expect(result.unknown).toEqual([])
    expect(result.phrases).toEqual([phrase])
    expect(result.risks).toEqual(risk ? [phrase] : [])
  })

  it('says nothing about plugin hook env, session metadata, UI faults or session state', () => {
    const result = describeFootprint({
      events: ['ui.fault', 'session.state', 'session.attach', 'session.detach'],
      calls: ['$.process.hookEnv', '$.session.info', '$.ui.scroll'],
    })
    expect(result).toEqual({ phrases: [], risks: [], shortRisks: [], unknown: [], draws: [] })
  })

  it('keeps an unmapped single session event unknown instead of treating it as session.*', () => {
    expect(describeFootprint({ events: ['session.futureEvent'], calls: [] }).unknown).toEqual([
      'session.futureEvent',
    ])
  })

  it('ignores trailing validator asides on event entries, such as default matcher key notes', () => {
    const result = describeFootprint({
      events: ['ui.render{component=Pane, requestId=?} (default matcher key: plugin)'],
      calls: [],
    })
    expect(result).toEqual({ phrases: [], risks: [], shortRisks: [], unknown: [], draws: ['pane'] })
  })

  it('says nothing about moving focus inside its own drawing or reading the model name', () => {
    const result = describeFootprint({ events: [], calls: ['$.ui.focus', '$.session.model'] })
    expect(result).toEqual({ phrases: [], risks: [], shortRisks: [], unknown: [], draws: [] })
  })

  // ui.press, ui.input and ui.select fire when someone uses a Button, Input or Select the mod drew
  // itself (code.claude.com/docs/en/plugins/mods/reference), like the ui events already left unsaid.
  it('says nothing about responding to its own buttons, inputs and selects', () => {
    const result = describeFootprint({
      events: [
        'ui.press{plugin=pixel-cat, element=settings}',
        'ui.input{plugin=pixel-cat, element=name}',
        'ui.select{plugin=pixel-cat, element=scene}',
      ],
      calls: [],
    })
    expect(result).toEqual({ phrases: [], risks: [], shortRisks: [], unknown: [], draws: [] })
  })

  // A mod can add its own namespace to the mods API, and calls on it are events; the footprint
  // can't tell one from a Claude Code event this page doesn't know yet, so it stays named.
  it("keeps an event on another mod's own namespace unknown", () => {
    expect(describeFootprint({ events: ['prismantis.markdown'], calls: [] }).unknown).toEqual([
      'prismantis.markdown',
    ])
  })
})

// Theme entries checked against code.claude.com/docs/en/plugins/mods/reference and the
// plugin-authoring skill's look.md and types. Desktop draws a theme and the terminal draws none.
describe('describeFootprint on a Desktop theme mod', () => {
  const THEME = "sets Claude Desktop's colors and background"
  const OTHERS = 'can change or block the themes other mods set'
  const drawn = (footprint: ModFootprint) =>
    describeFootprint(footprint).draws.map((d) => DRAW_LOCATION_LABEL[d])

  it.each([
    ['$.theme.set', THEME],
    ['$.theme.clear', THEME],
    ['$.ui.backdrop', THEME],
    ['theme.set', OTHERS],
    ['theme.clear', OTHERS],
    ['ui.pointer', 'responds when you click the window background'],
  ] as const)('describes %s as %j, not a risk', (entry, phrase) => {
    const result = describeFootprint({ events: [entry], calls: [] })
    expect(result.unknown).toEqual([])
    expect(result.phrases).toEqual([phrase])
    expect(result.risks).toEqual([])
  })

  it('says a theme draws on the window background, not built-in rows', () => {
    expect(drawn({ events: ['ui.render{component=Backdrop}'], calls: [] })).toEqual([
      'the window background',
    ])
    expect(drawn({ events: [], calls: ['$.theme.set'] })).toEqual(['the window background'])
  })

  it('says a placed row draws in the conversation, not built-in rows', () => {
    expect(drawn({ events: ['ui.render{component=Placed}'], calls: ['$.ui.place'] })).toEqual([
      'a row in the conversation',
    ])
  })

  // Anthropic's theme-examples at 7b7a29e, as Claude Code 2.1.309 (the mod template's) validates it.
  it("reads theme-examples' real footprint as a theme, with nothing left undescribed", () => {
    const footprint = parseFootprint(
      JSON.parse(
        readFileSync(new URL('./fixtures/validate-theme-examples.json', import.meta.url), 'utf8'),
      ),
    )
    const result = describeFootprint(footprint)
    expect(result.unknown).toEqual([])
    expect(result.phrases).toContain(THEME)
    expect(drawn(footprint)).toEqual([
      'above the prompt',
      'a row in the conversation',
      'a toast',
      'the window background',
    ])
  })
})

describe('describeModFootprint', () => {
  const PLAIN = { events: ['ui.render{component=AbovePrompt}'], calls: [] }
  const PREVIEW = [{ text: 'row' }]

  it('is the terminal for a mod with a terminal preview', () => {
    expect(
      describeModFootprint({ footprint: PLAIN, preview: PREVIEW, desktop: null }).surfaces,
    ).toEqual(['terminal'])
  })

  it('leaves out the terminal for a mod that draws nothing there', () => {
    expect(describeModFootprint({ footprint: PLAIN, preview: [], desktop: null }).surfaces).toEqual(
      [],
    )
  })

  it('is Desktop alone for a mod whose only drawing is a Desktop shot', () => {
    expect(
      describeModFootprint({ footprint: PLAIN, preview: [], desktop: { kind: 'shot' } }).surfaces,
    ).toEqual(['desktop'])
  })

  it('leaves out Desktop without a Desktop shot, even when the footprint targets it', () => {
    const footprint = { events: ['ui.render{component=AbovePrompt, surface=desktop}'], calls: [] }
    expect(
      describeModFootprint({ footprint, preview: PREVIEW, desktop: { kind: 'nothing' } }).surfaces,
    ).toEqual(['terminal'])
  })

  // A Desktop theme mod's terminal recording is Claude Code's error for its hook: it drew nothing.
  it("leaves out the terminal for a mod whose only output there is its hook's error", () => {
    expect(
      describeModFootprint({
        footprint: PLAIN,
        preview: HOOK_ERROR_ONLY_PREVIEW,
        desktop: { kind: 'shot' },
      }).surfaces,
    ).toEqual(['desktop'])
  })

  // Claude Code refuses to load a hooks module that registers a Desktop-only API in the terminal.
  it.each([
    ['after a space', MODULE_LOAD_ERROR_ONLY_PREVIEW],
    ['with no space', MODULE_LOAD_ERROR_TIGHT_WRAP_PREVIEW],
  ])(
    'leaves out the terminal for a module refused for want of a Desktop API, wrapped %s',
    (_, preview) => {
      expect(
        describeModFootprint({ footprint: PLAIN, preview, desktop: { kind: 'shot' } }).surfaces,
      ).toEqual(['desktop'])
    },
  )

  it('keeps the terminal for a module that failed to load for a reason of its own', () => {
    expect(
      describeModFootprint({
        footprint: PLAIN,
        preview: MODULE_BROKEN_PREVIEW,
        desktop: { kind: 'shot' },
      }).surfaces,
    ).toEqual(['terminal', 'desktop'])
  })

  it("keeps the terminal for a mod that draws there beside its hook's error", () => {
    expect(
      describeModFootprint({
        footprint: PLAIN,
        preview: HOOK_ERROR_WITH_OUTPUT_PREVIEW,
        desktop: { kind: 'shot' },
      }).surfaces,
    ).toEqual(['terminal', 'desktop'])
  })

  it('carries the plain-words footprint alongside the surfaces', () => {
    const described = describeModFootprint({
      footprint: FILETREE,
      preview: PREVIEW,
      desktop: null,
    })
    expect(described).toMatchObject(describeFootprint(FILETREE))
  })
})

// Where the home hero's terminal draws a mod.
describe('terminalPlacement', () => {
  const at = (events: string[]) => terminalPlacement({ events, calls: [] }, null)
  const rows = (count: number) => [{ text: Array.from({ length: count }, () => 'row').join('\n') }]

  // filetree's pane, 26 rows, was stacked above the prompt as a band: taller than the hero's
  // screen, so its top was cut off and the conversation was gone.
  it('draws a pane-tall render of a mod that opens a pane beside the conversation', () => {
    expect(terminalPlacement(FILETREE, rows(26))).toBe('side-pane')
    expect(terminalPlacement(FILETREE, rows(15))).toBe('side-pane')
  })

  it('keeps a short render, or a tall one from a mod with no pane, above the prompt', () => {
    expect(terminalPlacement(FILETREE, rows(14))).toBe('above-prompt')
    expect(terminalPlacement(FILETREE, null)).toBe('above-prompt')
    expect(
      terminalPlacement({ events: ['ui.render{component=AbovePrompt}'], calls: [] }, rows(26)),
    ).toBe('above-prompt')
  })

  it('draws a prompt hint under the prompt, and everything else above it', () => {
    expect(at(['ui.render{component=PromptHint}'])).toBe('under-prompt')
    expect(at(['ui.render{component=AbovePrompt}'])).toBe('above-prompt')
    expect(at(['ui.render{component=AbovePrompt}', 'ui.render{component=PromptHint}'])).toBe(
      'above-prompt',
    )
    expect(at(['$.ui.open'])).toBe('above-prompt')
  })
})

// Desktop records a toolbar write by its pixels; a mod's footprint names it as the session-mode
// label or a status entry.
describe('writesInToolbar', () => {
  const writes = (events: string[]) => writesInToolbar({ events, calls: [] })

  it('counts the session-mode label and a status entry as toolbar writes, and nothing else', () => {
    expect(writes(['ui.render{component=SessionMode}'])).toBe(true)
    expect(writes(['$.ui.status'])).toBe(true)
    expect(writes(['ui.render{component=AbovePrompt}', '$.ui.open'])).toBe(false)
  })
})

describe('setsTheme', () => {
  it.each([
    { what: 'sets a theme', calls: ['$.theme.set'], events: ['session.start'], sets: true },
    {
      what: 'draws a backdrop scene',
      calls: [],
      events: ['ui.render{component=Backdrop}'],
      sets: true,
    },
    {
      what: 'draws above the prompt',
      calls: [],
      events: ['ui.render{component=AbovePrompt}'],
      sets: false,
    },
    { what: 'was never recorded', calls: [], events: [], sets: false },
  ])('is $sets for a mod that $what', ({ calls, events, sets }) => {
    expect(setsTheme({ calls, events })).toBe(sets)
  })
})
