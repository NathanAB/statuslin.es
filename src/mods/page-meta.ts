import { withoutInlineCode } from '@/lib/inline-code'
import {
  keywordPageTitle,
  metaDescription,
  normalizeWhitespace,
  PAGE_TITLE_BRAND,
  PAGE_TITLE_MAX_LENGTH,
} from '@/lib/search-text'

/**
 * What a plugin page's title and descriptions call it. A theme plugin runs no code, so it is never
 * called a mod (GLOSSARY.md): it is titled by its themes. A plugin carrying Desktop themes is named
 * for Claude Desktop, never as terminal themes, though setting a Desktop theme takes a hooks module.
 */
const PLUGIN_PAGE_WORDS = {
  mod: {
    keyword: ' — Claude Code mod',
    headlineLead: 'mod',
    summaryLead: 'for Claude Code',
    fallback:
      'A reviewed Claude Code mod. See its preview and what it can touch, then install it with one copied prompt.',
  },
  themes: {
    keyword: ' — Claude Code Themes',
    headlineLead: 'themes',
    summaryLead: 'for Claude Code',
    fallback:
      "Reviewed Claude Code terminal themes. See each theme's preview, then install them with one copied prompt.",
  },
  desktopTheme: {
    keyword: ' — Claude Desktop Theme',
    headlineLead: 'Claude Desktop theme',
    summaryLead: 'Claude Desktop theme',
    fallback:
      'A reviewed Claude Desktop theme. See its preview, then install it with one copied prompt.',
  },
  desktopThemes: {
    keyword: ' — Claude Desktop Themes',
    headlineLead: 'Claude Desktop themes',
    summaryLead: 'Claude Desktop themes',
    fallback:
      "Reviewed Claude Desktop themes. See each theme's preview, then install them with one copied prompt.",
  },
  codeAndDesktopThemes: {
    keyword: ' — Claude Code & Desktop Themes',
    headlineLead: 'Claude Code & Desktop themes',
    summaryLead: 'themes for Claude Code and Claude Desktop',
    fallback:
      "Reviewed themes for the Claude Code terminal and Claude Desktop. See each theme's preview, then install them with one copied prompt.",
  },
} as const

/** What a plugin page's wording turns on: whether it runs code, and the themes it carries. */
export interface PluginPageFacts {
  themeOnly?: boolean
  themeCounts?: { desktop: number; terminal: number }
}

type PluginPageKind = keyof typeof PLUGIN_PAGE_WORDS

/** A plugin carrying Desktop themes is named for them, whatever else it does. */
function pluginPageKind({
  themeOnly = false,
  themeCounts = { desktop: 0, terminal: 0 },
}: PluginPageFacts): PluginPageKind {
  if (themeCounts.desktop > 0 && themeCounts.terminal > 0) return 'codeAndDesktopThemes'
  if (themeCounts.desktop > 1) return 'desktopThemes'
  if (themeCounts.desktop === 1) return 'desktopTheme'
  return themeOnly ? 'themes' : 'mod'
}

const pluginPageWords = (facts: PluginPageFacts) => PLUGIN_PAGE_WORDS[pluginPageKind(facts)]

/**
 * True when a plugin's own page is a theme page (terminal-only pack or Desktop theme mod).
 * Theme pages repeat /themes and its palette pages, so they stay noindex and out of the sitemap.
 */
export function isThemePluginPage(facts: PluginPageFacts): boolean {
  return pluginPageKind(facts) !== 'mod'
}

/**
 * With a reviewed headline, the title says what the mod does, not only its name. "mod" follows the
 * name because people search "<name> mod"; a theme plugin's name is followed by "themes" instead.
 * A headline too long to fit whole gives way to the plain title, since a cut one reads as a
 * sentence that stops mid-phrase.
 */
export function modPageTitle(
  title: string,
  headline?: string,
  facts: PluginPageFacts = {},
): string {
  const words = pluginPageWords(facts)
  const plain = keywordPageTitle(title, words.keyword)
  if (!headline) return plain
  const headlined = `${normalizeWhitespace(title)} ${words.headlineLead}: ${headline}`
  const branded = `${headlined}${PAGE_TITLE_BRAND}`
  if (branded.length <= PAGE_TITLE_MAX_LENGTH) return branded
  return headlined.length <= PAGE_TITLE_MAX_LENGTH ? headlined : plain
}

/**
 * With page copy, `<Name> for Claude Code: <summary>`: the name and "Claude Code" match how mods
 * are searched, and the summary is ours, unlike the author's sentence GitHub also shows. A Desktop
 * theme is `<Name> Claude Desktop theme: <summary>`. Without page copy, the author's description.
 * Snippets show plain text, so code marks are dropped.
 */
export function modMetaDescription({
  title,
  description,
  copy,
  ...facts
}: {
  title: string
  description: string
  copy: { summary: string } | null
} & PluginPageFacts): string {
  const words = pluginPageWords(facts)
  const text = copy
    ? `${normalizeWhitespace(title)} ${words.summaryLead}: ${withoutInlineCode(copy.summary)}`
    : description
  return metaDescription(text, words.fallback)
}
