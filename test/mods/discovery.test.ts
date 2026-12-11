import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { PAGE_SIZE } from '@/gallery/queries'
import { addPublishedConfig } from '../gallery/seed-configs'
import {
  addDesktopTheme,
  addMod,
  addTheme,
  addVersion,
  openTestDb,
  SEEDED_THEME_PREVIEW,
  seedMod,
  setCurrentVersion,
  sha,
  type TestDb,
} from './seed-mods'

const testState = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('@/db', () => ({
  get db() {
    return testState.db
  },
}))
vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: (handler: () => unknown) => handler,
  createServerFn: () => {
    const handler = () => () => undefined
    return { handler, validator: () => ({ handler }) }
  },
}))

const BASE = 'https://staging.statuslin.es'
const LINE_COPY = { summary: 'Prints hi.', howItWorks: ['Runs `echo hi`.'], goodToKnow: [] }
const METER_COPY = {
  summary: 'Shows how full the context window is.',
  howItWorks: ['Reads the session usage.'],
  goodToKnow: ['Draws in the terminal only.'],
}

let db: TestDb
let close: () => Promise<void>
let discovery: typeof import('@/mods/discovery')

beforeAll(async () => {
  vi.stubEnv('BETTER_AUTH_URL', `${BASE}/`)
  ;({ db, close } = await openTestDb())
  testState.db = db
  const meter = await seedMod(db, 'context-meter', 'published', 'a')
  await db
    .update(schema.listings)
    .set({
      title: 'Context Meter',
      description: 'Shows how full\n the context is',
      copyCount: 3,
      allTags: ['cost'],
    })
    .where(eq(schema.listings.id, meter.modId))
  await db
    .update(schema.listingVersions)
    .set({ createdAt: new Date('2026-09-30T12:00:00Z') })
    .where(eq(schema.listingVersions.id, meter.versionId))
  // A full first page of status lines, so the one mod alone spills onto page 2. Two of them are
  // tagged cost: with the cost mod that makes three, enough to index the facet.
  for (let i = 0; i < PAGE_SIZE; i++) {
    await addPublishedConfig(db, `line-${i}`, { allTags: i < 2 ? ['cost'] : [] })
  }
  await db
    .update(schema.listings)
    .set({ createdAt: new Date('2026-09-01T00:00:00Z') })
    .where(eq(schema.listings.kind, 'status_line'))
  await setConfigCopy('line-0', LINE_COPY)
  await setConfigCopy('line-1', { summary: 'Copy in an older format.', bullets: ['Old.'] })
  await db
    .update(schema.listingVersions)
    .set({ generatedContent: METER_COPY })
    .where(eq(schema.listingVersions.id, meter.versionId))
  const removedLine = await addPublishedConfig(db, 'removed-line')
  await db
    .update(schema.listings)
    .set({ status: 'removed' })
    .where(eq(schema.listings.id, removedLine))
  // A theme plugin, newer than every mod and status line: themes count toward /themes, never
  // toward the gallery or /mods (ADR 0012).
  const glow = await seedMod(db, 'glow-themes', 'published', 'e')
  await db
    .update(schema.listings)
    .set({ title: 'Glow Themes', description: 'Warm colors for the terminal', copyCount: 2 })
    .where(eq(schema.listings.id, glow.modId))
  await db
    .update(schema.listingVersions)
    .set({ createdAt: new Date('2026-10-05T12:00:00Z') })
    .where(eq(schema.listingVersions.id, glow.versionId))
  await addTheme(db, glow.versionId, { key: 'glow', name: 'Glow' })
  await addTheme(db, glow.versionId, { key: 'nord-glow', name: 'Nord Glow' })
  await seedMod(db, 'draft-mod', 'draft', 'b')
  await seedMod(db, 'removed-mod', 'removed', 'c')
  discovery = await import('@/mods/discovery')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await close()
})

async function setConfigCopy(slug: string, generatedContent: unknown) {
  const [config] = await db
    .select({ versionId: schema.listings.currentVersionId })
    .from(schema.listings)
    .where(and(eq(schema.listings.kind, 'status_line'), eq(schema.listings.slug, slug)))
  await db
    .update(schema.listingVersions)
    .set({ generatedContent })
    .where(eq(schema.listingVersions.id, config?.versionId as string))
}

describe('sitemap with mods', () => {
  it("lists each published mod's page with its current version's date", async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).toContain(
      `<url>\n    <loc>${BASE}/mods/context-meter</loc>\n    <lastmod>2026-09-30</lastmod>\n  </url>\n</urlset>`,
    )
  })

  // A numbered gallery page repeats the home page's listings, so it stays out of the sitemap.
  it('lists no numbered gallery page, though the items fill more than one', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain('?page=')
  })

  it('lists a facet that mods make indexable, dated by its newest mod', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).toContain(`<loc>${BASE}/status-lines/cost</loc>\n    <lastmod>2026-09-30</lastmod>`)
  })

  it('dates the homepage from a mod newer than every status line', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).toContain(`<loc>${BASE}</loc>\n    <lastmod>2026-09-30</lastmod>`)
  })

  it('lists /themes, dated by the newest plugin that carries themes', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).toContain(`<loc>${BASE}/themes</loc>\n    <lastmod>2026-10-05</lastmod>`)
  })

  it('lists the page of each palette with a reviewed theme, dated by its newest theme, and no other', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).toContain(`<loc>${BASE}/themes/nord</loc>\n    <lastmod>2026-10-05</lastmod>`)
    expect(xml).not.toContain(`${BASE}/themes/dracula`)
  })

  // A theme plugin's page is noindex: /themes and the palette pages carry its themes.
  it("leaves a theme plugin's page out, without dating /mods by it", async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain('/mods/glow-themes')
    expect(xml).toContain(`<loc>${BASE}/mods/context-meter</loc>`)
    expect(xml).toContain(`<loc>${BASE}/mods</loc>\n    <lastmod>2026-09-30</lastmod>`)
  })

  it('omits draft and removed mods', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain('/mods/draft-mod')
    expect(xml).not.toContain('/mods/removed-mod')
  })

  it('keeps the sitemap content type and cache header', async () => {
    const response = await discovery.sitemapWithModsForRoute()

    expect(response.headers.get('content-type')).toMatch(/application\/xml/)
    expect(response.headers.get('cache-control')).toBe('max-age=3600')
  })
})

describe('llms.txt with mods', () => {
  it('lists published mods under their own section, then theme plugins under Themes', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).toContain(
      [
        '## Mods',
        '',
        `- [Context Meter](${BASE}/mods/context-meter): Shows how full the context is. Installed 3 times.`,
        '',
        '## Themes',
        '',
        `- [Glow Themes](${BASE}/mods/glow-themes): Warm colors for the terminal. Installed 2 times.`,
        '',
        '## Optional',
      ].join('\n'),
    )
    expect(txt).not.toContain('draft-mod')
    expect(txt).not.toContain('removed-mod')
    expect(txt).not.toContain('unreviewed')
  })

  it('links the page of each palette with a published theme, and no other', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).toContain(
      `## Themes by palette\n\n- [Nord themes](${BASE}/themes/nord): every published Nord theme, each previewed in a real session`,
    )
    expect(txt).not.toContain(`${BASE}/themes/catppuccin`)
  })

  it('links /themes beside the mods page', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).toMatch(
      new RegExp(
        `\\n- \\[Mods\\]\\(${BASE}/mods\\): [^\\n]+\\n- \\[Themes\\]\\(${BASE}/themes\\): `,
      ),
    )
  })

  it('links a facet that mods make indexable, by its page heading', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).toContain(
      `[Claude Code status lines and mods that track cost](${BASE}/status-lines/cost)`,
    )
  })

  it('no longer says every submission is a shell script', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).not.toMatch(/every submission is a shell script/i)
    expect(txt).toContain('Status lines are scripts')
    expect(txt).toContain('mods are Claude Code plugins')
  })

  it('keeps the llms.txt content type', async () => {
    const response = await discovery.llmsTxtWithModsForRoute()

    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  })
})

describe('llms-full.txt with mods', () => {
  it('lists every published status line and mod with its tags and page copy', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    for (let i = 0; i < PAGE_SIZE; i++)
      expect(txt).toContain(`### [line-${i}](${BASE}/c/line-${i})`)
    expect(txt).toContain(
      [
        `### [line-0](${BASE}/c/line-0)`,
        '',
        '- Tags: cost',
        '- Summary: Prints hi.',
        '- How it works:',
        '  1. Runs `echo hi`.',
      ].join('\n'),
    )
    expect(txt).toContain(
      [
        '## Mods',
        '',
        `### [Context Meter](${BASE}/mods/context-meter)`,
        '',
        '- Description: Shows how full the context is',
        '- Installed 3 times.',
        '- Tags: cost',
        '- Summary: Shows how full the context window is.',
        '- How it works:',
        '  1. Reads the session usage.',
        '- Good to know:',
        '  - Draws in the terminal only.',
      ].join('\n'),
    )
  })

  it('lists theme plugins in their own Themes section, after the mods', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt).toContain(
      [
        '## Themes',
        '',
        `### [Glow Themes](${BASE}/mods/glow-themes)`,
        '',
        '- Description: Warm colors for the terminal',
        '- Installed 2 times.',
      ].join('\n'),
    )
    expect(txt.indexOf('## Themes\n')).toBeGreaterThan(txt.indexOf('### [Context Meter]'))
  })

  it('links the page of each palette with a published theme', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt).toContain(`## Themes by palette\n\n- [Nord themes](${BASE}/themes/nord)`)
  })

  it('treats page copy stored in an older format as missing', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt).toContain(`### [line-1](${BASE}/c/line-1)\n\n- Tags: cost\n\n###`)
    expect(txt).not.toContain('Copy in an older format.')
  })

  it('leaves out every status line and mod that is not published', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt).not.toContain('removed-line')
    expect(txt).not.toContain('draft-mod')
    expect(txt).not.toContain('removed-mod')
    expect(txt).not.toContain('token-meter')
  })

  it('links a facet that mods make indexable', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt).toContain(`(${BASE}/status-lines/cost)`)
  })

  it('has the llms.txt content type and cache header', async () => {
    const [full, short] = await Promise.all([
      discovery.llmsFullTxtWithModsForRoute(),
      discovery.llmsTxtWithModsForRoute(),
    ])

    expect(full.headers.get('content-type')).toBe(short.headers.get('content-type'))
    expect(full.headers.get('cache-control')).toBe(short.headers.get('cache-control'))
  })
})

// A Desktop theme is set by a mod, which /themes lists beside the theme plugins.
describe('with a mod that sets a Desktop theme', () => {
  let nightId: string
  beforeAll(async () => {
    nightId = await addMod(db, 'night-desktop', 'published')
    const night = await addVersion(db, nightId, {
      commitSha: sha('9'),
      versionNumber: 1,
      hooksModules: ['./register.ts'],
    })
    await setCurrentVersion(db, nightId, night)
    await db
      .update(schema.listings)
      .set({ title: 'Night Desktop', description: 'A dark Desktop theme', copyCount: 1 })
      .where(eq(schema.listings.id, nightId))
    await addDesktopTheme(db, night, { key: 'night', name: 'Night' })
  })
  afterAll(async () => {
    await db
      .update(schema.listings)
      .set({ status: 'removed' })
      .where(eq(schema.listings.id, nightId))
  })

  it('lists it in llms.txt under Themes, after the theme plugin, and not under Mods', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).toContain(
      [
        '## Mods',
        '',
        `- [Context Meter](${BASE}/mods/context-meter): Shows how full the context is. Installed 3 times.`,
        '',
        '## Themes',
        '',
        `- [Glow Themes](${BASE}/mods/glow-themes): Warm colors for the terminal. Installed 2 times.`,
        `- [Night Desktop](${BASE}/mods/night-desktop): A dark Desktop theme. Installed 1 time.`,
        '',
      ].join('\n'),
    )
  })

  it('lists it in llms-full.txt under Themes, and not under Mods', async () => {
    const txt = await (await discovery.llmsFullTxtWithModsForRoute()).text()

    expect(txt.indexOf('### [Night Desktop]')).toBeGreaterThan(txt.indexOf('## Themes'))
    expect(txt.match(/### \[Night Desktop\]/g)).toHaveLength(1)
  })

  // A Desktop theme mod's page is noindex: /themes and the palette pages carry its themes.
  it('leaves it out of the sitemap', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain('/mods/night-desktop')
  })
})

describe('with a published theme that has no preview', () => {
  beforeAll(async () => {
    await db
      .update(schema.themes)
      .set({ terminalSegments: null, claudeCodeVersion: null })
      .where(eq(schema.themes.kind, 'terminal'))
  })
  afterAll(async () => {
    await db
      .update(schema.themes)
      .set({
        terminalSegments: SEEDED_THEME_PREVIEW.segments,
        claudeCodeVersion: SEEDED_THEME_PREVIEW.claudeCodeVersion,
      })
      .where(eq(schema.themes.kind, 'terminal'))
  })

  // /themes shows no card for it and is noindex, so the sitemap leaves /themes out.
  it('leaves /themes out of the sitemap', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain(`<loc>${BASE}/themes</loc>`)
  })
})

describe('with no theme published', () => {
  beforeAll(async () => {
    await db
      .update(schema.listings)
      .set({ status: 'removed' })
      .where(and(eq(schema.listings.kind, 'mod'), eq(schema.listings.slug, 'glow-themes')))
  })
  afterAll(async () => {
    await db
      .update(schema.listings)
      .set({ status: 'published' })
      .where(and(eq(schema.listings.kind, 'mod'), eq(schema.listings.slug, 'glow-themes')))
  })

  // /themes is noindex while it has no cards, so the sitemap leaves it out.
  it('leaves /themes out of the sitemap', async () => {
    const xml = await (await discovery.sitemapWithModsForRoute()).text()

    expect(xml).not.toContain(`<loc>${BASE}/themes</loc>`)
  })

  it('has no Themes section in llms.txt', async () => {
    const txt = await (await discovery.llmsTxtWithModsForRoute()).text()

    expect(txt).not.toContain('## Themes')
  })
})
