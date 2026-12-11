import type { PGlite } from '@electric-sql/pglite'
import { and, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { legacyPreviewKey, previewImageUrl } from '@/lib/r2'
import { buildMarketplace } from '@/mods/marketplace'
import {
  getMarketplaceRows,
  getModDetail,
  hasAnyMods,
  MOD_SCENARIO_KEY,
  recordModCopy,
  versionIsRendered,
} from '@/mods/queries'
import type { AnsiSegment } from '@/render/types'
import { migratedPGlite } from '../helpers/test-db'
import {
  HOOK_ERROR_ONLY_PREVIEW,
  HOOK_ERROR_WITH_OUTPUT_PREVIEW,
  MODULE_LOAD_ERROR_ONLY_PREVIEW,
} from './fixtures/hook-error-previews'
import { addDesktopPreview, addDesktopTheme, addTheme, SEEDED_DESKTOP_SHOT } from './seed-mods'

let client: PGlite
let db: ReturnType<typeof drizzle<typeof schema>>
let shaSeed = 0

beforeAll(async () => {
  client = await migratedPGlite()
  db = drizzle({ client, schema })
})
beforeEach(async () => {
  await db.delete(schema.listings)
})
afterAll(async () => {
  await client.close()
})

function nextSha(): string {
  shaSeed += 1
  return shaSeed.toString(16).padStart(40, '0')
}

type Rendering = 'scenario-preview' | 'other-scenario' | 'none'

async function addVersion(modId: string, versionNumber: number, rendering: Rendering, path = '') {
  const [version] = await db
    .insert(schema.listingVersions)
    .values({
      listingId: modId,
      kind: 'mod',
      versionNumber,
      repoUrl: 'https://github.com/octocat/mods',
      path,
      commitSha: nextSha(),
      license: 'MIT',
      footprint: { events: [], calls: [] },
      validatedWith: '2.1.0',
    })
    .returning()
  const versionId = version?.id as string
  if (rendering === 'scenario-preview' || rendering === 'other-scenario') {
    await db.insert(schema.listingPreviews).values({
      listingVersionId: versionId,
      surface: 'terminal',
      scenarioKey: rendering === 'scenario-preview' ? MOD_SCENARIO_KEY : 'git-dirty',
      segments: [{ text: 'meter' }],
      claudeCodeVersion: '2.1.0',
    })
  }
  return versionId
}

async function addMod(
  slug: string,
  status: schema.ModStatus,
  rendering: Rendering,
  path = '',
): Promise<{ modId: string; versionId: string }> {
  const [mod] = await db
    .insert(schema.listings)
    .values({ kind: 'mod', slug, pluginName: slug, title: slug, authorGithub: 'octocat', status })
    .returning()
  const modId = mod?.id as string
  const versionId = await addVersion(modId, 1, rendering, path)
  await db
    .update(schema.listings)
    .set({ currentVersionId: versionId })
    .where(eq(schema.listings.id, modId))
  return { modId, versionId }
}

async function listedSlugs(): Promise<string[]> {
  return (await getMarketplaceRows(db)).map((r) => r.slug)
}

describe('getMarketplaceRows', () => {
  it('gives every listed plugin an https .git source pinned to a 40-hex sha', async () => {
    await addMod('at-root', 'published', 'scenario-preview')
    await addMod('in-folder', 'published', 'none', 'plugins/meter')

    const { plugins } = buildMarketplace('https://statuslin.es', await getMarketplaceRows(db))

    expect(plugins.map((p) => p.source.source)).toEqual(['url', 'git-subdir'])
    for (const { source } of plugins) {
      expect(source.url).toMatch(/^https:\/\/.+\.git$/)
      expect(source.sha).toMatch(/^[0-9a-f]{40}$/)
    }
  })

  it('lists a published mod whose current version has no preview and no screenshot', async () => {
    await addMod('unrendered', 'published', 'none')

    expect(await listedSlugs()).toEqual(['unrendered'])
  })

  it.each([
    ['a draft mod', 'draft'],
    ['a removed mod', 'removed'],
  ] as const)('leaves out %s', async (_name, status) => {
    await addMod('excluded', status, 'scenario-preview')

    expect(await listedSlugs()).toEqual([])
  })

  it("serves the current version's commit, not an older one", async () => {
    const { modId, versionId: older } = await addMod('repinned', 'published', 'none')
    const current = await addVersion(modId, 2, 'none')
    await db
      .update(schema.listings)
      .set({ currentVersionId: current })
      .where(eq(schema.listings.id, modId))
    const shaOf = async (id: string) =>
      (await db.query.listingVersions.findFirst({ where: eq(schema.listingVersions.id, id) }))
        ?.commitSha

    const [row] = await getMarketplaceRows(db)

    expect(row?.commitSha).toBe(await shaOf(current))
    expect(row?.commitSha).not.toBe(await shaOf(older))
  })

  it('returns the fields the marketplace entry needs, ordered by slug', async () => {
    await addMod('zeta', 'published', 'scenario-preview')
    await addMod('alpha', 'published', 'none')
    await db
      .update(schema.listings)
      .set({ description: 'First', tags: ['minimal'] })
      .where(eq(schema.listings.slug, 'alpha'))

    const rows = await getMarketplaceRows(db)

    expect(rows.map((r) => r.slug)).toEqual(['alpha', 'zeta'])
    expect(rows[0]).toEqual({
      slug: 'alpha',
      description: 'First',
      authorGithub: 'octocat',
      tags: ['minimal'],
      repoUrl: 'https://github.com/octocat/mods',
      path: '',
      commitSha: expect.stringMatching(/^[0-9a-f]{40}$/),
      license: 'MIT',
    })
  })
})

describe('hasAnyMods', () => {
  it('is false when the mods table has no rows', async () => {
    expect(await hasAnyMods(db)).toBe(false)
  })

  it.each(['removed', 'draft'] as const)(
    'is true when the only mod is %s, though none is listed',
    async (status) => {
      await addMod('lonely', status, 'scenario-preview')

      expect(await listedSlugs()).toEqual([])
      expect(await hasAnyMods(db)).toBe(true)
    },
  )
})

describe('versionIsRendered', () => {
  async function renderedVersionIds(): Promise<string[]> {
    const rows = await db
      .select({ id: schema.listingVersions.id })
      .from(schema.listingVersions)
      .where(versionIsRendered)
    return rows.map((r) => r.id)
  }

  it.each([
    ['a clean-main preview and a Desktop shot', 'scenario-preview', 'shot', true],
    ['a clean-main preview and a Desktop nothing', 'scenario-preview', 'nothing', true],
    ['only a clean-main preview', 'scenario-preview', null, false],
    ['only a Desktop shot', 'none', 'shot', false],
    ['a preview in another scenario and a Desktop shot', 'other-scenario', 'shot', false],
    ['no results', 'none', null, false],
  ] as const)('judges a version with %s', async (_name, rendering, desktop, rendered) => {
    const { versionId } = await addMod('judged', 'published', rendering)
    if (desktop) await addDesktopPreview(db, versionId, desktop)

    expect(await renderedVersionIds()).toEqual(rendered ? [versionId] : [])
  })

  it('counts a mod that drew nothing in the terminal and a shot in Claude Desktop', async () => {
    const { versionId } = await addMod('anywhere', 'published', 'scenario-preview')
    await db
      .update(schema.listingPreviews)
      .set({ segments: [] })
      .where(eq(schema.listingPreviews.surface, 'terminal'))
    await addDesktopPreview(db, versionId)

    expect(await renderedVersionIds()).toEqual([versionId])
  })
})

describe('getModDetail', () => {
  it('returns a published mod with its current version and clean-main preview', async () => {
    const { modId } = await addMod('meter', 'published', 'scenario-preview', 'plugins/meter')
    const footprint = { events: ['ui.render{component=AbovePrompt}'], calls: ['$.fs.read'] }
    await db
      .update(schema.listingVersions)
      .set({ footprint })
      .where(eq(schema.listingVersions.listingId, modId))

    expect(await getModDetail(db, 'meter')).toEqual({
      id: modId,
      slug: 'meter',
      pluginName: 'meter',
      title: 'meter',
      description: '',
      authorGithub: 'octocat',
      repoUrl: 'https://github.com/octocat/mods',
      path: 'plugins/meter',
      commitSha: expect.stringMatching(/^[0-9a-f]{40}$/),
      license: 'MIT',
      footprint,
      preview: [{ text: 'meter' }],
      desktop: null,
      generatedContent: null,
      copyCount: 0,
      tags: [],
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      recordedWith: '2.1.0',
      reviewedAt: null,
      themeOnly: false,
      themeCounts: { desktop: 0, terminal: 0 },
      terminalHookError: false,
    })
  })

  // A Desktop theme plugin has a hooks module, so it is not theme-only; its page is still named
  // for its Desktop themes, from these counts.
  it("counts the Desktop and terminal themes on the mod's own current version", async () => {
    const { versionId } = await addMod('looks', 'published', 'scenario-preview')
    await addDesktopTheme(db, versionId, { key: 'nord' })
    await addDesktopTheme(db, versionId, { key: 'dawn' })
    await addTheme(db, versionId, { key: 'ink' })
    const other = await addMod('other-looks', 'published', 'scenario-preview')
    await addTheme(db, other.versionId, { key: 'paper' })

    expect((await getModDetail(db, 'looks'))?.themeCounts).toEqual({ desktop: 2, terminal: 1 })
  })

  async function recordTerminal(modId: string, segments: AnsiSegment[]) {
    const [version] = await db
      .select({ id: schema.listingVersions.id })
      .from(schema.listingVersions)
      .where(eq(schema.listingVersions.listingId, modId))
    await db
      .update(schema.listingPreviews)
      .set({ segments })
      .where(
        and(
          eq(schema.listingPreviews.listingVersionId, version?.id as string),
          eq(schema.listingPreviews.surface, 'terminal'),
        ),
      )
  }

  // A Desktop theme mod's terminal recording is only Claude Code's error for its hook. The page
  // states that fact, so the recording itself never reaches it.
  it('sends no hook-error recording, only that the terminal output was a hook error', async () => {
    const { modId } = await addMod('crashed', 'published', 'scenario-preview')
    await recordTerminal(modId, HOOK_ERROR_ONLY_PREVIEW)

    const detail = await getModDetail(db, 'crashed')
    expect(detail).toMatchObject({ preview: [], terminalHookError: true })
    expect(JSON.stringify(detail)).not.toContain('hook skipped')
  })

  it('sends no recording of a module the terminal refused for want of a Desktop API', async () => {
    const { modId } = await addMod('abyss', 'published', 'scenario-preview')
    await recordTerminal(modId, MODULE_LOAD_ERROR_ONLY_PREVIEW)

    const detail = await getModDetail(db, 'abyss')
    expect(detail).toMatchObject({ preview: [], terminalHookError: true })
    expect(JSON.stringify(detail)).not.toContain('did not load')
  })

  it("keeps a recording with the mod's own output beside its hook's error", async () => {
    const { modId } = await addMod('multiverse', 'published', 'scenario-preview')
    await recordTerminal(modId, HOOK_ERROR_WITH_OUTPUT_PREVIEW)

    expect(await getModDetail(db, 'multiverse')).toMatchObject({
      preview: HOOK_ERROR_WITH_OUTPUT_PREVIEW,
      terminalHookError: false,
    })
  })

  it('carries the Claude Code version its terminal preview was recorded with, or null', async () => {
    await addMod('recorded', 'published', 'scenario-preview')
    await addMod('unrecorded', 'published', 'other-scenario')

    expect((await getModDetail(db, 'recorded'))?.recordedWith).toBe('2.1.0')
    expect((await getModDetail(db, 'unrecorded'))?.recordedWith).toBeNull()
  })

  it('dates the review of an approved submission of the current version, as an ISO date', async () => {
    const { versionId } = await addMod('reviewed', 'published', 'scenario-preview')
    await db
      .insert(schema.user)
      .values({ id: 'submitter', name: 'Sub', email: 'sub@test.com', emailVerified: false })
      .onConflictDoNothing()
    await db.insert(schema.submissions).values({
      id: versionId,
      kind: 'mod',
      submittedBy: 'submitter',
      status: 'approved',
      reviewedAt: new Date('2026-10-02T23:30:00Z'),
    })

    expect((await getModDetail(db, 'reviewed'))?.reviewedAt).toBe('2026-10-02')
  })

  it('dates the mod by its current version, as an ISO date', async () => {
    const { versionId } = await addMod('dated', 'published', 'scenario-preview')
    await db
      .update(schema.listingVersions)
      .set({ createdAt: new Date('2026-09-30T12:00:00Z') })
      .where(eq(schema.listingVersions.id, versionId))

    expect((await getModDetail(db, 'dated'))?.updatedAt).toBe('2026-09-30')
  })

  it('carries every tag the gallery card shows, for the header chips', async () => {
    const { modId } = await addMod('tagged', 'published', 'scenario-preview')
    await db
      .update(schema.listings)
      .set({ allTags: ['cost', 'limits'] })
      .where(eq(schema.listings.id, modId))

    expect((await getModDetail(db, 'tagged'))?.tags).toEqual(['cost', 'limits'])
  })

  it('carries the mod’s copy count, for the count next to the install button', async () => {
    const { modId } = await addMod('counted', 'published', 'scenario-preview')
    await db.update(schema.listings).set({ copyCount: 7 }).where(eq(schema.listings.id, modId))

    expect((await getModDetail(db, 'counted'))?.copyCount).toBe(7)
  })

  it('returns a Desktop shot and its card as image paths and CSS sizes, never their bytes', async () => {
    const { versionId } = await addMod('anywhere', 'published', 'none')
    await addDesktopPreview(db, versionId)

    expect(await getModDetail(db, 'anywhere')).toMatchObject({
      preview: null,
      desktop: {
        kind: 'shot',
        shot: {
          src: previewImageUrl(legacyPreviewKey('mod', versionId, 'shot')),
          width: SEEDED_DESKTOP_SHOT.width,
          height: SEEDED_DESKTOP_SHOT.height,
        },
        card: {
          src: previewImageUrl(legacyPreviewKey('mod', versionId, 'card')),
          width: SEEDED_DESKTOP_SHOT.cardWidth,
          height: SEEDED_DESKTOP_SHOT.cardHeight,
        },
      },
    })
    expect((await getModDetail(db, 'anywhere'))?.desktop).not.toHaveProperty('shot.png')
    expect((await getModDetail(db, 'anywhere'))?.desktop).not.toHaveProperty('card.png')
  })

  it('gives a re-rendered Desktop shot a new image URL', async () => {
    const { versionId } = await addMod('rerendered', 'published', 'none')
    await addDesktopPreview(db, versionId)
    const before = (await getModDetail(db, 'rerendered'))?.desktop
    await db
      .update(schema.listingPreviews)
      .set({ imageKey: 'previews/rerendered.png' })
      .where(
        and(
          eq(schema.listingPreviews.listingVersionId, versionId),
          eq(schema.listingPreviews.surface, 'desktop'),
        ),
      )
    const after = (await getModDetail(db, 'rerendered'))?.desktop

    expect(before?.kind === 'shot' && after?.kind === 'shot').toBe(true)
    if (before?.kind !== 'shot' || after?.kind !== 'shot') return
    expect(after.shot.src).not.toBe(before.shot.src)
  })

  it('returns that a mod drew nothing in Claude Desktop', async () => {
    const { versionId } = await addMod('blank', 'published', 'scenario-preview')
    await addDesktopPreview(db, versionId, 'nothing')

    expect((await getModDetail(db, 'blank'))?.desktop).toEqual({ kind: 'nothing' })
  })

  it('returns the version page copy, and null for a stored value in an old format', async () => {
    const content = { summary: 'A meter.', howItWorks: [], goodToKnow: [], details: {} }
    const { versionId } = await addMod('copy', 'published', 'none')
    const { versionId: badId } = await addMod('bad-copy', 'published', 'none')
    await db
      .update(schema.listingVersions)
      .set({ generatedContent: content })
      .where(eq(schema.listingVersions.id, versionId))
    await db
      .update(schema.listingVersions)
      .set({ generatedContent: { whatItShows: ['A meter'], requirements: [], behaviorNotes: [] } })
      .where(eq(schema.listingVersions.id, badId))

    expect((await getModDetail(db, 'copy'))?.generatedContent).toEqual(content)
    expect((await getModDetail(db, 'bad-copy'))?.generatedContent).toBeNull()
  })

  it('ignores a preview from another scenario', async () => {
    await addMod('other', 'published', 'other-scenario')

    expect((await getModDetail(db, 'other'))?.preview).toBeNull()
  })

  it.each([
    ['a draft mod', 'draft'],
    ['a removed mod', 'removed'],
  ] as const)('returns null for %s', async (_name, status) => {
    await addMod('hidden', status, 'scenario-preview')

    expect(await getModDetail(db, 'hidden')).toBeNull()
  })

  it('returns null for an unknown slug', async () => {
    expect(await getModDetail(db, 'nope')).toBeNull()
  })
})

describe('recordModCopy', () => {
  async function copyRows(modId: string) {
    return db
      .select()
      .from(schema.listingCopyEvents)
      .where(eq(schema.listingCopyEvents.listingId, modId))
  }

  it('counts one copy per IP hash and records one row', async () => {
    const { modId } = await addMod('meter', 'published', 'scenario-preview')

    expect(await recordModCopy(db, modId, 'hash-a')).toBe(1)
    expect(await recordModCopy(db, modId, 'hash-a')).toBe(1)
    expect(await recordModCopy(db, modId, 'hash-b')).toBe(2)

    expect((await copyRows(modId)).map((r) => r.ipHash).sort()).toEqual(['hash-a', 'hash-b'])
  })

  it('reports the count without recording when there is no trustworthy IP', async () => {
    const { modId } = await addMod('meter', 'published', 'scenario-preview')

    expect(await recordModCopy(db, modId, null)).toBe(0)
    expect(await copyRows(modId)).toEqual([])
  })

  it.each(['draft', 'removed'] as const)('records nothing for a %s mod', async (status) => {
    const { modId } = await addMod('hidden', status, 'scenario-preview')

    expect(await recordModCopy(db, modId, 'hash-a')).toBe(0)
    expect(await copyRows(modId)).toEqual([])
  })

  it('returns 0 for a malformed id', async () => {
    expect(await recordModCopy(db, 'not-a-uuid', 'hash-a')).toBe(0)
  })
})
