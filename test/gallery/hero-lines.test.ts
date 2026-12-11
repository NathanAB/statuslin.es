import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { getConfigSource } from '@/gallery/config-items'
import { getHeroLines, HERO_SCENARIO_KEY, HERO_SIZE } from '@/gallery/hero-lines'
import { legacyPreviewKey, previewImageUrl } from '@/lib/r2'
import { openTestDb, type TestDb } from '../mods/seed-mods'
import {
  addConfigDesktopPreview,
  addPublishedConfig,
  CONFIG_DESKTOP_SHOT,
  currentVersionOf,
} from './seed-configs'

let db: TestDb
let close: () => Promise<void>
let line7VersionId: string

const shaOf = (slug: string) => slug.padEnd(64, '0')

async function addPreview(slug: string, scenarioKey: string, text: string) {
  await db.insert(schema.listingPreviews).values({
    scriptSha: shaOf(slug),
    surface: 'terminal',
    scenarioKey,
    segments: [{ text, fg: null, bg: null, bold: false, italic: false, underline: false }],
    rawStdout: text,
    exitCode: 0,
    timedOut: false,
    trace: { networkAttempts: [], sensitiveReads: [], spawnedProcesses: [] },
  })
}

async function addCopies(listingId: string, count: number) {
  for (let i = 0; i < count; i++) {
    await db.insert(schema.listingCopyEvents).values({ listingId, ipHash: `${listingId}-${i}` })
  }
}

beforeAll(async () => {
  ;({ db, close } = await openTestDb())
  // Ten published lines, copied different amounts, so Trending has an order of its own.
  for (let i = 0; i < 10; i++) {
    const id = await addPublishedConfig(db, `line-${i}`)
    await addCopies(id, (i * 7) % 10)
    if (i === 7) {
      line7VersionId = await currentVersionOf(db, id)
      await addConfigDesktopPreview(db, line7VersionId)
    }
  }
  await addPublishedConfig(db, 'drafted', { status: 'draft' })
  await addPreview('line-7', 'clean-main', 'clean')
  await addPreview('line-7', 'fresh-session', 'fresh')
  await addPreview('line-7', 'dirty-feature', 'dirty')
  await addPreview('line-7', 'big-context', 'big')
  await addPreview('line-7', 'near-full', 'not a hero session')
})
afterAll(async () => {
  await close()
})

describe('getHeroLines', () => {
  it('takes the first eight status lines in the order the home gallery ranks them', async () => {
    const gallery = await getConfigSource(db, { sort: 'trending' })
    const expected = gallery.items.slice(0, HERO_SIZE).map(({ item }) => item.card.slug)

    const lines = await getHeroLines(db)

    expect(HERO_SIZE).toBe(8)
    expect(lines.map((line) => line.slug)).toEqual(expected)
    expect(lines.map((line) => line.slug)).not.toContain('drafted')
  })

  // The hero shows one session, Everyday: mods and Desktop shots are recorded in it too.
  it("loads each line's Everyday render, and no other session's", async () => {
    const lines = await getHeroLines(db)

    expect(HERO_SCENARIO_KEY).toBe('clean-main')
    // Segments go out compact: no default style fields.
    expect(lines.find((l) => l.slug === 'line-7')?.render).toEqual([{ text: 'clean' }])
    expect(lines.find((l) => l.slug === 'line-1')?.render).toBeNull()
  })

  it('carries what the hero names: title, copy count and author', async () => {
    const [first] = await getHeroLines(db)

    expect(first).toMatchObject({
      title: first?.slug,
      copyCount: expect.any(Number),
      author: { name: 'Author', username: null, image: null },
      // What it can reach, said beside the hero's install button.
      networkHosts: [],
      readsClaudeToken: false,
    })
    expect(first?.configId).toEqual(expect.any(String))
  })

  // The hero's Desktop view shows the line as statusline-anywhere draws it in Claude Desktop.
  it("carries each line's Desktop shot, and null for a line without one", async () => {
    const lines = await getHeroLines(db)

    expect(lines.find((l) => l.slug === 'line-7')?.desktop).toEqual({
      src: previewImageUrl(legacyPreviewKey('config', line7VersionId, 'shot')),
      width: CONFIG_DESKTOP_SHOT.width,
      height: CONFIG_DESKTOP_SHOT.height,
    })
    expect(lines.filter((l) => l.slug !== 'line-7').map((l) => l.desktop)).toEqual(
      Array(lines.length - 1).fill(null),
    )
  })

  // So the home page can rank status lines and mods together, as its gallery does.
  it("carries each line's Trending value, largest first", async () => {
    const keys = (await getHeroLines(db)).map((line) => line.sortKey ?? 0)
    expect(keys).toEqual([...keys].sort((a, b) => b - a))
    expect(keys[0]).toBeGreaterThan(0)
  })
})
