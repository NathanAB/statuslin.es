import { FACET_ANSWER, FACET_FAQ, FACET_INTRO } from '@/gallery/facet-copy'
import type { FaqEntry } from '@/lib/json-ld'
import type { Interpreter } from '@/render/types'

/**
 * The facet registry: the single source of truth for the /status-lines/<facet> pages and the
 * tag vocabulary. A facet page can only exist for an entry here; a tag can only be stored on a
 * config if it is a tag-facet slug (TAG_VOCABULARY). Titles use modified keywords on purpose;
 * the bare head term belongs to the home page. titleBase/heading/metaDescription/intro are SEO
 * copy (intro lives in facet-copy.ts), required only when page: true. The copy is fixed on
 * purpose, so a tag edit can't retitle a ranking page: a topic says "& Mods" only once someone
 * decides it lists mods. */
export interface Facet {
  slug: string
  group: 'interpreter' | 'capability' | 'feature'
  /** true = a /status-lines/<slug> page, in the sitemap when indexable; false = badge + filter. */
  page: boolean
  /** group 'interpreter' only: the live version's interpreter this facet selects. */
  interpreter?: Interpreter
  /** Short label for tag chips / the filter dropdown. Required for every tag. */
  chipLabel: string
  /** group 'capability' only: the chip's words, as a sentence-case fact about the script. Its
   *  chipLabel stays the tag's name for search (JSON-LD keywords). */
  label?: string
  titleBase?: string
  heading?: string
  metaDescription?: string
  intro?: string[]
  answer?: FaqEntry
  faq?: FaqEntry[]
}

export const FACETS: Facet[] = [
  {
    slug: 'git',
    group: 'feature',
    page: true,
    chipLabel: 'git',
    titleBase: 'Claude Code Git Branch Status Lines & Mods',
    heading: 'Claude Code status lines and mods that show git status',
    metaDescription:
      'Claude Code status lines and mods that show your git branch, dirty state, ahead/behind counts or diff stats. Rendered previews, one-paste install.',
    intro: FACET_INTRO.git,
    answer: FACET_ANSWER.git,
    faq: FACET_FAQ.git,
  },
  {
    slug: 'token-usage',
    group: 'feature',
    page: true,
    chipLabel: 'tokens',
    titleBase: 'Claude Code Token Usage Status Lines & Mods',
    heading: 'Claude Code status lines and mods that show token usage',
    metaDescription:
      'Status lines and mods that track context window usage in Claude Code, as token counts or burn bars. Install one in a single paste.',
    intro: FACET_INTRO['token-usage'],
    answer: FACET_ANSWER['token-usage'],
    faq: FACET_FAQ['token-usage'],
  },
  {
    slug: 'cost',
    group: 'feature',
    page: true,
    chipLabel: 'cost',
    titleBase: 'Claude Code Session Cost: Status Lines & Mods',
    heading: 'Claude Code status lines and mods that track cost',
    metaDescription:
      'Claude Code status lines and mods that show session cost, from dollar figures to burn-rate meters.',
    intro: FACET_INTRO.cost,
  },
  {
    slug: 'quota',
    group: 'feature',
    page: true,
    chipLabel: 'limits',
    titleBase: 'Claude Code Usage Limit Status Lines & Mods',
    heading: 'Claude Code status lines and mods that track usage limits',
    metaDescription:
      'Show your Claude Code 5-hour and weekly usage limits in a status line or mod: quota percentages, reset countdowns and overage warnings.',
    intro: FACET_INTRO.quota,
    answer: FACET_ANSWER.quota,
    faq: FACET_FAQ.quota,
  },
  {
    slug: 'burn-rate',
    group: 'feature',
    page: true,
    chipLabel: 'burn rate',
    titleBase: 'Claude Code Burn Rate Status Lines & Mods',
    heading: 'Claude Code status lines and mods that show burn rate',
    metaDescription:
      'Claude Code status lines and mods that show how fast a session burns tokens, cost or quota, from hourly rates to over/under-pace arrows.',
    intro: FACET_INTRO['burn-rate'],
  },
  {
    slug: 'weather',
    group: 'feature',
    page: true,
    chipLabel: 'weather',
    titleBase: 'Claude Code Weather Status Lines & Mods',
    heading: 'Claude Code status lines and mods that show the weather',
    metaDescription:
      'Claude Code status lines and mods that put live weather beside your session, next to model, git and usage.',
    intro: FACET_INTRO.weather,
  },
  {
    slug: 'markets',
    group: 'feature',
    page: true,
    chipLabel: 'markets',
    titleBase: 'Claude Code Status Lines That Show Market Data',
    heading: 'Claude Code status lines that show market data',
    metaDescription:
      'Claude Code status lines that show live crypto prices, stock quotes or exchange rates beside your coding metrics. Rendered previews, one-paste install.',
    intro: FACET_INTRO.markets,
  },
  {
    slug: 'minimal',
    group: 'feature',
    page: true,
    chipLabel: 'minimal',
    titleBase: 'Minimal Claude Code Status Lines & Mods',
    heading: 'Minimal Claude Code status lines and mods',
    metaDescription: 'Single-line Claude Code status lines and mods that show only the essentials.',
    intro: FACET_INTRO.minimal,
  },
  {
    slug: 'multi-line',
    group: 'feature',
    page: true,
    chipLabel: 'multi-line',
    titleBase: 'Multi-Line Claude Code Status Lines & Mods',
    heading: 'Multi-line Claude Code status lines and mods',
    metaDescription:
      'Claude Code status lines and mods that use two or more lines to show tokens, cost and usage limits.',
    intro: FACET_INTRO['multi-line'],
  },
  {
    slug: 'powerline',
    group: 'feature',
    page: true,
    chipLabel: 'powerline',
    titleBase: 'Powerline-Style Claude Code Status Lines',
    heading: 'Powerline-style Claude Code status lines',
    metaDescription:
      'Powerline-style Claude Code status lines with segment separators and Nerd Font glyphs. See rendered previews before you commit to a font.',
    intro: FACET_INTRO.powerline,
  },
  {
    slug: 'themed',
    group: 'feature',
    page: true,
    chipLabel: 'themed',
    titleBase: 'Catppuccin, Dracula & Themed Claude Code Status Lines',
    heading: 'Catppuccin, Dracula, and other themed Claude Code status lines',
    metaDescription:
      'Claude Code status lines built on Catppuccin, Dracula, and other terminal color themes, rendered so you can compare palettes.',
    intro: FACET_INTRO.themed,
  },
  {
    slug: 'bash',
    group: 'interpreter',
    page: true,
    interpreter: 'bash',
    chipLabel: 'bash',
    titleBase: 'Claude Code Status Lines Written in Bash',
    heading: 'Claude Code status lines written in bash',
    metaDescription:
      'Bash Claude Code status lines that run with standard Unix tools, no runtime to install. Rendered previews, one-paste install.',
    intro: FACET_INTRO.bash,
  },
  {
    slug: 'python',
    group: 'interpreter',
    page: true,
    interpreter: 'python',
    chipLabel: 'python',
    titleBase: 'Claude Code Status Lines Written in Python',
    heading: 'Claude Code status lines written in Python',
    metaDescription:
      'Python Claude Code status lines, for richer formatting and logic than a shell one-liner. Rendered previews you can copy.',
    intro: FACET_INTRO.python,
  },
  {
    slug: 'node',
    group: 'interpreter',
    page: true,
    interpreter: 'node',
    chipLabel: 'node',
    titleBase: 'Claude Code Status Lines Written in Node.js',
    heading: 'Claude Code status lines written in Node.js',
    metaDescription:
      'Node.js Claude Code status lines. JSON parsing without jq, and the npm ecosystem when a config needs it. Rendered previews you can copy.',
    intro: FACET_INTRO.node,
  },
  {
    slug: 'network-access',
    group: 'capability',
    page: false,
    chipLabel: 'network access',
    label: 'Connects to the internet',
  },
  {
    slug: 'reads-token',
    group: 'capability',
    page: false,
    chipLabel: 'reads token',
    label: 'Reads your Claude login',
  },
]

export const FACET_BY_SLUG = new Map(FACETS.map((f) => [f.slug, f]))

/** Display form of a tag's chipLabel: each word capitalized, so the chips and filter menu read
 * as proper labels. Data (chipLabel, slugs, SEO keywords) stays lowercase — this is presentation
 * only. Word boundaries include hyphens, so `multi-line` → `Multi-Line`. */
export function tagLabel(chipLabel: string): string {
  return chipLabel.replace(/\b\w/g, (c) => c.toUpperCase())
}

/** What a tag's chip says: a capability's own words, else its chipLabel, capitalized. */
export function facetLabel(slug: string): string {
  const facet = FACET_BY_SLUG.get(slug)
  return facet?.label ?? tagLabel(facet?.chipLabel ?? slug)
}

/** Human-readable tag names for a page's JSON-LD keywords: each tag's chip label. */
export function tagKeywords(tags: string[]): string[] {
  return tags.map((slug) => FACET_BY_SLUG.get(slug)?.chipLabel ?? slug)
}

/** Valid values for configs.tags (the classifier's curated column): the feature-group slugs. */
export const TAG_VOCABULARY = FACETS.filter((f) => f.group === 'feature').map((f) => f.slug)

/** Every registry slug in display order — the union order for merged tags + the filter list. */
export const ALL_TAG_SLUGS = FACETS.map((f) => f.slug)

/** Where a tag's badge links: its page when it has one, else the tag-filtered home. */
export function tagHref(
  slug: string,
):
  | { to: '/status-lines/$facet'; params: { facet: string } }
  | { to: '/'; search: { tags: string } } {
  const facet = FACET_BY_SLUG.get(slug)
  return facet?.page
    ? { to: '/status-lines/$facet', params: { facet: slug } }
    : { to: '/', search: { tags: slug } }
}

/** A facet's short name, in its breadcrumb and among the topics: "Git", "Tokens". */
export function facetTopicName(facet: Facet): string {
  return tagLabel(facet.chipLabel)
}

/** A facet page's common questions: its how-to answer first, then its FAQ. */
export function facetQuestions(facet: Facet): FaqEntry[] {
  return [...(facet.answer ? [facet.answer] : []), ...(facet.faq ?? [])]
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** "4 status lines and 1 mod", naming only the kinds present ("2 mods"). */
export function kindCount(statusLines: number, mods: number): string {
  const statusLineCount = counted(statusLines, 'status line', 'status lines')
  const modCount = counted(mods, 'mod', 'mods')
  if (mods === 0) return statusLineCount
  if (statusLines === 0) return modCount
  return `${statusLineCount} and ${modCount}`
}
