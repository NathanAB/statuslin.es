import { describe, expect, it } from 'vitest'
import { modMetaDescription, modPageTitle } from '@/mods/page-meta'

describe('modPageTitle', () => {
  it('names the mod as a Claude Code mod on the brand', () => {
    expect(modPageTitle('File Tree')).toBe('File Tree — Claude Code mod | statuslin.es')
  })

  it('drops the brand before truncating a name that only fits with the keyword', () => {
    expect(modPageTitle('Token Weather Forecast Board')).toBe(
      'Token Weather Forecast Board — Claude Code mod',
    )
  })

  it('normalizes whitespace and truncates a name too long even for the keyword alone', () => {
    expect(
      modPageTitle('A very long mod title that would otherwise\nmake the search result unwieldy'),
    ).toBe('A very long mod title that would… — Claude Code mod')
  })

  it('names the mod as a mod, then the problem from the headline, on the brand when it fits', () => {
    expect(modPageTitle('Cache Tax', 'Warm prompt cache')).toBe(
      'Cache Tax mod: Warm prompt cache | statuslin.es',
    )
  })

  it('drops the brand when the headline title would pass 60 characters', () => {
    expect(modPageTitle('Cache Tax', "Keep Claude Code's prompt cache warm")).toBe(
      "Cache Tax mod: Keep Claude Code's prompt cache warm",
    )
  })

  it('keeps a headline that fills the title to exactly 60 characters', () => {
    expect(modPageTitle('Cache Tax', "Keep Claude Code's prompt cache warm all week")).toBe(
      "Cache Tax mod: Keep Claude Code's prompt cache warm all week",
    )
  })

  // A cut headline ended titles mid-phrase, as "Context Meter mod: Know when" did.
  it('names the mod plainly when its headline would not fit whole, never cutting it', () => {
    expect(modPageTitle('Cache Tax', "Keep Claude Code's prompt cache warm all month")).toBe(
      'Cache Tax — Claude Code mod | statuslin.es',
    )
    expect(modPageTitle('Context Meter', 'Know when to /compact a Claude Code session')).toBe(
      'Context Meter — Claude Code mod | statuslin.es',
    )
    expect(modPageTitle('Session HUD', 'Notice when Claude Code is on the main branch')).toBe(
      'Session HUD — Claude Code mod | statuslin.es',
    )
  })

  it('names a theme plugin by its themes when its headline would not fit whole', () => {
    expect(
      modPageTitle('Catppuccin', 'Pastel Mocha and Latte themes for Claude Code', {
        themeOnly: true,
      }),
    ).toBe('Catppuccin — Claude Code Themes | statuslin.es')
    expect(
      modPageTitle('Gruvbox Dark Look', 'Gruvbox dark theme for Claude Desktop', {
        themeCounts: { desktop: 1, terminal: 0 },
      }),
    ).toBe('Gruvbox Dark Look — Claude Desktop Theme | statuslin.es')
  })

  it('falls back to the plain mod title when the name leaves no room for a headline word', () => {
    const name = 'A Mod Whose Name Runs On Long Enough To Fill The Title'
    expect(modPageTitle(name, 'Keep Claude Code warm')).toBe(modPageTitle(name))
  })

  // A theme plugin runs no code, so it is never called a mod (GLOSSARY.md).
  it('names a theme plugin by its themes, never as a mod', () => {
    expect(modPageTitle('Theme Pack', undefined, { themeOnly: true })).toBe(
      'Theme Pack — Claude Code Themes | statuslin.es',
    )
  })

  it('leads a theme plugin headline title with themes, not mod', () => {
    expect(modPageTitle('Catppuccin', 'Soothing pastel looks', { themeOnly: true })).toBe(
      'Catppuccin themes: Soothing pastel looks | statuslin.es',
    )
  })

  // Every Desktop theme plugin has a hooks module, so it is never theme-only; it is still named
  // for its Desktop themes, and never as terminal themes.
  it('names a plugin carrying one Desktop theme a Claude Desktop theme', () => {
    expect(modPageTitle('Nord Look', undefined, { themeCounts: { desktop: 1, terminal: 0 } })).toBe(
      'Nord Look — Claude Desktop Theme | statuslin.es',
    )
  })

  it('names a plugin carrying several Desktop themes Claude Desktop themes', () => {
    expect(modPageTitle('Nord Pack', undefined, { themeCounts: { desktop: 3, terminal: 0 } })).toBe(
      'Nord Pack — Claude Desktop Themes | statuslin.es',
    )
  })

  it('leads a Desktop theme headline title with Claude Desktop theme', () => {
    expect(
      modPageTitle('Nord Look', 'Cold blue Claude', { themeCounts: { desktop: 1, terminal: 0 } }),
    ).toBe('Nord Look Claude Desktop theme: Cold blue Claude')
  })

  it('names a plugin carrying both kinds for Claude Code and Desktop', () => {
    expect(modPageTitle('Nord', undefined, { themeCounts: { desktop: 1, terminal: 2 } })).toBe(
      'Nord — Claude Code & Desktop Themes | statuslin.es',
    )
  })
})

describe('modMetaDescription', () => {
  it('normalizes whitespace without changing short descriptions', () => {
    expect(
      modMetaDescription({
        title: 'File Tree',
        description: '  A file\ttree\npane.  ',
        copy: null,
      }),
    ).toBe('A file tree pane.')
  })

  it('caps long descriptions at a whole word', () => {
    const description = modMetaDescription({
      title: 'File Tree',
      description: `A mod with ${'useful details '.repeat(30)}`,
      copy: null,
    })

    expect(description.length).toBeLessThanOrEqual(160)
    expect(description).toMatch(/\S…$/)
  })

  it('names the mod for Claude Code, then its page summary without code marks', () => {
    expect(
      modMetaDescription({
        title: 'Cache Tax',
        description: 'The author says this.',
        copy: { summary: 'Keeps the prompt cache warm while you `/afk`.' },
      }),
    ).toBe('Cache Tax for Claude Code: Keeps the prompt cache warm while you /afk.')
  })

  it('caps a summary description at a whole word', () => {
    const description = modMetaDescription({
      title: 'Cache Tax',
      description: '',
      copy: { summary: `Keeps ${'the prompt cache warm '.repeat(9)}` },
    })

    expect(description.length).toBeLessThanOrEqual(160)
    expect(description).toMatch(/^Cache Tax for Claude Code: Keeps the prompt cache warm .*\S…$/)
  })

  it('falls back to a theme description for a theme plugin with none', () => {
    expect(
      modMetaDescription({ title: 'Theme Pack', description: '', copy: null, themeOnly: true }),
    ).toBe(
      "Reviewed Claude Code terminal themes. See each theme's preview, then install them with one copied prompt.",
    )
  })

  it('falls back to a Desktop theme description, never terminal, for a Desktop theme plugin', () => {
    expect(
      modMetaDescription({
        title: 'Nord Look',
        description: '',
        copy: null,
        themeCounts: { desktop: 1, terminal: 0 },
      }),
    ).toBe(
      'A reviewed Claude Desktop theme. See its preview, then install it with one copied prompt.',
    )
    expect(
      modMetaDescription({
        title: 'Nord Pack',
        description: '',
        copy: null,
        themeCounts: { desktop: 2, terminal: 0 },
      }),
    ).toBe(
      "Reviewed Claude Desktop themes. See each theme's preview, then install them with one copied prompt.",
    )
  })

  it('names a Desktop theme before its page summary', () => {
    expect(
      modMetaDescription({
        title: 'Nord Look',
        description: '',
        copy: { summary: 'Paints Claude Desktop in cold blues.' },
        themeCounts: { desktop: 1, terminal: 0 },
      }),
    ).toBe('Nord Look Claude Desktop theme: Paints Claude Desktop in cold blues.')
  })

  it('falls back to naming both the terminal and Claude Desktop for a plugin with both kinds', () => {
    expect(
      modMetaDescription({
        title: 'Nord',
        description: '',
        copy: null,
        themeCounts: { desktop: 1, terminal: 1 },
      }),
    ).toBe(
      "Reviewed themes for the Claude Code terminal and Claude Desktop. See each theme's preview, then install them with one copied prompt.",
    )
  })

  it('falls back to a generic mod description when there is none', () => {
    expect(modMetaDescription({ title: 'File Tree', description: '', copy: null })).toBe(
      'A reviewed Claude Code mod. See its preview and what it can touch, then install it with one copied prompt.',
    )
  })
})
