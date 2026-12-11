import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { getConfigSource } from '@/gallery/config-items'
import { type GalleryItem, mergeGalleryItems } from '@/gallery/gallery-items'
import { legacyPreviewKey, previewImageUrl } from '@/lib/r2'
import {
  getGalleryCatalogueMods,
  getHeroMods,
  getModSource,
  getPublishedModCard,
} from '@/mods/gallery-queries'
import { addPublishedConfig } from '../gallery/seed-configs'
import {
  HOOK_ERROR_WITH_OUTPUT_PREVIEW,
  MODULE_LOAD_ERROR_ONLY_PREVIEW,
} from './fixtures/hook-error-previews'
import {
  addDesktopPreview,
  addMod,
  addVersion,
  openTestDb,
  SEEDED_DESKTOP_SHOT,
  setCurrentVersion,
  sha,
  type TestDb,
} from './seed-mods'

let db: TestDb
let close: () => Promise<void>

beforeAll(async () => {
  ;({ db, close } = await openTestDb())
})
afterAll(async () => {
  await close()
})
beforeEach(async () => {
  await db.delete(schema.listings)
})

const HOUR_MS = 60 * 60 * 1000

async function publishedMod(
  slug: string,
  opts: {
    status?: schema.ModStatus
    allTags?: string[]
    terminal?: boolean
    desktop?: 'shot' | 'nothing'
  } = {},
): Promise<string> {
  const modId = await addMod(db, slug, opts.status ?? 'published')
  const versionId = await addVersion(db, modId, {
    commitSha: sha('a'),
    versionNumber: 1,
    rendered: opts.terminal ?? true,
    repoUrl: `https://github.com/octocat/${slug}`,
  })
  await setCurrentVersion(db, modId, versionId)
  if (opts.desktop) await addDesktopPreview(db, versionId, opts.desktop)
  if (opts.allTags) {
    await db
      .update(schema.listings)
      .set({ allTags: opts.allTags })
      .where(eq(schema.listings.id, modId))
  }
  return modId
}

const slugs = (items: GalleryItem[]) => items.map((item) => `${item.kind}:${item.card.slug}`)

describe('getHeroMods', () => {
  it("shows nothing in the terminal for a Desktop mod whose only output there is Claude Code's error", async () => {
    await publishedMod('abyss', { desktop: 'shot' })
    await db
      .update(schema.listingPreviews)
      .set({ segments: MODULE_LOAD_ERROR_ONLY_PREVIEW })
      .where(eq(schema.listingPreviews.surface, 'terminal'))

    const [hero] = await getHeroMods(db)

    expect(hero).toMatchObject({ slug: 'abyss', render: null })
    expect(hero?.desktop).not.toBeNull()
  })
})

describe('getModSource', () => {
  it('lists only published mods', async () => {
    await publishedMod('live')
    await publishedMod('drafted', { status: 'draft' })
    await publishedMod('pulled', { status: 'removed' })

    const source = await getModSource(db, { sort: 'new' })

    expect(slugs(source.items.map((ranked) => ranked.item))).toEqual(['mod:live'])
    expect(source.total).toBe(1)
  })

  it('carries the clean-main terminal preview and Desktop shot, and no shot for nothing', async () => {
    await publishedMod('terminal')
    const desktopId = await publishedMod('desktop', { terminal: false, desktop: 'shot' })
    await publishedMod('blank-desktop', { desktop: 'nothing' })

    const cards = new Map(
      (await getModSource(db, { sort: 'new' })).items.map(({ item }) => [item.card.slug, item]),
    )

    expect(cards.get('terminal')).toMatchObject({
      kind: 'mod',
      card: { preview: [{ text: 'meter' }], desktopShot: null, authorGithub: 'octocat' },
    })
    const [version] = await db
      .select({ id: schema.listingVersions.id })
      .from(schema.listingVersions)
      .where(eq(schema.listingVersions.listingId, desktopId))
    expect(cards.get('desktop')).toMatchObject({
      card: {
        preview: null,
        desktopShot: {
          src: previewImageUrl(legacyPreviewKey('mod', version?.id as string, 'card')),
          width: SEEDED_DESKTOP_SHOT.cardWidth,
          height: SEEDED_DESKTOP_SHOT.cardHeight,
        },
      },
    })
    expect(cards.get('blank-desktop')).toMatchObject({ card: { desktopShot: null } })
  })

  it("carries the surface its current version's card picks, and null for none", async () => {
    const pickedId = await publishedMod('picked', { desktop: 'shot' })
    await publishedMod('default', { desktop: 'shot' })
    await db
      .update(schema.listingVersions)
      .set({ cardSurface: 'terminal' })
      .where(eq(schema.listingVersions.listingId, pickedId))

    const cards = new Map(
      (await getModSource(db, { sort: 'new' })).items.map(({ item }) => [item.card.slug, item]),
    )

    expect(cards.get('picked')).toMatchObject({ card: { cardSurface: 'terminal' } })
    expect(cards.get('default')).toMatchObject({ card: { cardSurface: null } })
  })

  it('carries no terminal preview for a mod that draws nothing in the terminal', async () => {
    const modId = await publishedMod('blank')
    await db
      .update(schema.listingPreviews)
      .set({ segments: [] })
      .where(eq(schema.listingPreviews.surface, 'terminal'))

    const [ranked] = (await getModSource(db, { sort: 'new' })).items

    expect(ranked?.item).toMatchObject({ card: { modId, preview: null } })
  })

  it("carries no terminal preview for a Desktop mod whose only terminal output is Claude Code's error", async () => {
    await publishedMod('abyss')
    await db
      .update(schema.listingPreviews)
      .set({ segments: MODULE_LOAD_ERROR_ONLY_PREVIEW })
      .where(eq(schema.listingPreviews.surface, 'terminal'))

    const [ranked] = (await getModSource(db, { sort: 'new' })).items

    expect(ranked?.item).toMatchObject({ card: { slug: 'abyss', preview: null } })
  })

  it('keeps the terminal preview of a mod that draws below the error', async () => {
    await publishedMod('multiverse')
    await db
      .update(schema.listingPreviews)
      .set({ segments: HOOK_ERROR_WITH_OUTPUT_PREVIEW })
      .where(eq(schema.listingPreviews.surface, 'terminal'))

    const [ranked] = (await getModSource(db, { sort: 'new' })).items

    expect(ranked?.item.card.preview?.map((segment) => segment.text).join('')).toContain('Low Poly')
  })

  it('lists a mod for a tag only when the mod carries that tag', async () => {
    await publishedMod('tagged', { allTags: ['git', 'cost'] })
    await publishedMod('untagged', { allTags: ['cost'] })

    const source = await getModSource(db, { sort: 'top', tags: ['git'] })

    expect(slugs(source.items.map((ranked) => ranked.item))).toEqual(['mod:tagged'])
    expect(source.total).toBe(1)
  })

  it('leaves out the excluded slug and does not count it', async () => {
    await publishedMod('featured')
    await publishedMod('other')

    const source = await getModSource(db, { sort: 'new', excludeSlug: 'featured' })

    expect(slugs(source.items.map((ranked) => ranked.item))).toEqual(['mod:other'])
    expect(source.total).toBe(1)
  })

  it('stops at the limit but still counts every match', async () => {
    await publishedMod('one')
    await publishedMod('two')
    await publishedMod('three')

    const source = await getModSource(db, { sort: 'new', limit: 2 })

    expect(source.items).toHaveLength(2)
    expect(source.total).toBe(3)
  })
})

describe('getPublishedModCard', () => {
  it('returns the card of a published mod by slug', async () => {
    await publishedMod('meter')
    await publishedMod('other')

    expect((await getPublishedModCard(db, 'meter'))?.slug).toBe('meter')
  })

  it('returns null for a mod that is not published or does not exist', async () => {
    await publishedMod('drafted', { status: 'draft' })

    expect(await getPublishedModCard(db, 'drafted')).toBeNull()
    expect(await getPublishedModCard(db, 'missing')).toBeNull()
  })
})

describe('getGalleryCatalogueMods', () => {
  const setCopies = (modId: string, copyCount: number) =>
    db.update(schema.listings).set({ copyCount }).where(eq(schema.listings.id, modId))

  it('lists only published mods: never a draft or a removed mod', async () => {
    await publishedMod('live')
    await publishedMod('drafted', { status: 'draft' })
    await publishedMod('pulled', { status: 'removed' })

    expect((await getGalleryCatalogueMods(db)).map((mod) => mod.slug)).toEqual(['live'])
  })

  it('ranks the mods as /mods does: most installed first, then by slug', async () => {
    await setCopies(await publishedMod('few'), 2)
    await setCopies(await publishedMod('many'), 9)
    await setCopies(await publishedMod('also-few'), 2)

    const catalogue = (await getGalleryCatalogueMods(db)).map((mod) => mod.slug)
    const page = (await getModSource(db, { sort: 'top' })).items.map(({ item }) => item.card.slug)

    expect(catalogue).toEqual(['many', 'also-few', 'few'])
    expect(catalogue).toEqual(page)
  })

  it('carries what the page facts are built from: footprint, previews and page copy', async () => {
    const modId = await publishedMod('meter', { desktop: 'shot' })
    await db
      .update(schema.listingVersions)
      .set({
        license: 'MIT',
        footprint: { events: ['command.run{command=meter}'], calls: [] },
        generatedContent: { summary: 'A meter.', howItWorks: [], goodToKnow: [], details: {} },
      })
      .where(eq(schema.listingVersions.listingId, modId))

    const [mod] = await getGalleryCatalogueMods(db)

    expect(mod).toMatchObject({
      license: 'MIT',
      footprint: { events: ['command.run{command=meter}'], calls: [] },
      preview: [{ text: 'meter' }],
      desktop: { kind: 'shot' },
      generatedContent: { summary: 'A meter.' },
    })
  })
})

describe('trending across kinds', () => {
  it('weighs a mod copy the same as a config copy of the same age', async () => {
    const now = Date.now()
    const modId = await publishedMod('mod-copied-now')
    const configId = await addPublishedConfig(db, 'config-copied-now')
    await db
      .insert(schema.listingCopyEvents)
      .values({ listingId: modId, ipHash: 'a', createdAt: new Date(now) })
    await db
      .insert(schema.listingCopyEvents)
      .values({ listingId: configId, ipHash: 'a', createdAt: new Date(now) })

    const [mods, configs] = await Promise.all([
      getModSource(db, { sort: 'trending' }),
      getConfigSource(db, { sort: 'trending' }),
    ])

    expect(mods.items[0]?.sortKey).toBeGreaterThan(0)
    expect(mods.items[0]?.sortKey).toBeCloseTo(configs.items[0]?.sortKey ?? 0, 3)
  })

  it('ranks a recently copied mod above a config copied a week ago', async () => {
    const now = Date.now()
    const modId = await publishedMod('fresh-mod')
    const configId = await addPublishedConfig(db, 'stale-config')
    await publishedMod('never-copied')
    await db
      .insert(schema.listingCopyEvents)
      .values({ listingId: modId, ipHash: 'a', createdAt: new Date(now - HOUR_MS) })
    await db
      .insert(schema.listingCopyEvents)
      .values({ listingId: configId, ipHash: 'a', createdAt: new Date(now - 7 * 24 * HOUR_MS) })

    const merged = mergeGalleryItems([
      (await getConfigSource(db, { sort: 'trending' })).items,
      (await getModSource(db, { sort: 'trending' })).items,
    ])

    expect(slugs(merged)).toEqual(['mod:fresh-mod', 'status-line:stale-config', 'mod:never-copied'])
  })
})
