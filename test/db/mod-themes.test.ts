import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { legacyPreviewKey } from '@/lib/r2'
import {
  addDesktopTheme,
  addMod,
  addVersion,
  openTestDb,
  SEEDED_THEME_SHOT,
  type TestDb,
} from '../mods/seed-mods'

let client: PGlite
let db: TestDb
let versionId: string

beforeAll(async () => {
  ;({ client, db } = await openTestDb())
  versionId = await addVersion(db, await addMod(db, 'theme-examples', 'draft'), {
    commitSha: 'a'.repeat(40),
    versionNumber: 1,
  })
})
afterAll(async () => {
  await client.close()
})

const violates = (constraint: string) => ({ cause: { constraint } })
const DESKTOP = { kind: 'desktop' as const, window: 'dark' as const }
const TERMINAL = { kind: 'terminal' as const, window: 'dark' as const, source: '{}' }

describe('themes', () => {
  it('keeps a Desktop theme with its switch steps and no file', async () => {
    const id = await addDesktopTheme(db, versionId, {
      key: 'night-reef',
      name: 'Night Reef',
      switchSteps: ['/custom-theme night-reef'],
    })

    const [stored] = await db.select().from(schema.themes).where(eq(schema.themes.id, id))
    expect(stored).toMatchObject({
      kind: 'desktop',
      source: null,
      switchSteps: ['/custom-theme night-reef'],
    })
  })

  it('keeps a Desktop theme its mod sets on its own, with no steps', async () => {
    await expect(
      addDesktopTheme(db, versionId, { key: 'rainy-window', switchSteps: [], rendered: false }),
    ).resolves.toEqual(expect.any(String))
  })

  it.each([
    ['a terminal theme with no file', { ...TERMINAL, key: 't1', name: 't1', source: null }],
    [
      'a terminal theme with switch steps',
      { ...TERMINAL, key: 't2', name: 't2', switchSteps: ['/theme'] },
    ],
    ['a Desktop theme with no switch steps', { ...DESKTOP, key: 'd1', name: 'd1' }],
    [
      'a Desktop theme with a file',
      { ...DESKTOP, key: 'd2', name: 'd2', source: '{}', switchSteps: [] },
    ],
    [
      'Desktop switch steps that are not a list',
      { ...DESKTOP, key: 'd3', name: 'd3', switchSteps: 'x' },
    ],
  ])('refuses %s', async (_name, row) => {
    await expect(
      db.insert(schema.themes).values({ listingVersionId: versionId, ...row } as never),
    ).rejects.toMatchObject(violates('themes_kind_shape_check'))
  })
})

describe('theme inline desktop previews', () => {
  it('goes with its version when deleted', async () => {
    const modId = await addMod(db, 'cascade-themes', 'draft')
    const verId = await addVersion(db, modId, { commitSha: 'b'.repeat(40), versionNumber: 1 })
    const themeId = await addDesktopTheme(db, verId, { key: 'honu-lagoon' })

    await db.delete(schema.listingVersions).where(eq(schema.listingVersions.id, verId))

    expect(await db.select().from(schema.themes).where(eq(schema.themes.id, themeId))).toEqual([])
  })

  it('refuses a duplicate key for the same version and kind', async () => {
    await addDesktopTheme(db, versionId, { key: 'koi-pond' })

    await expect(addDesktopTheme(db, versionId, { key: 'koi-pond' })).rejects.toMatchObject(
      violates('themes_version_key_uq'),
    )
  })

  it('refuses a card with no size', async () => {
    const themeId = await addDesktopTheme(db, versionId, { key: 'sea-sparkle', rendered: false })

    await expect(
      db
        .update(schema.themes)
        .set({
          imageKey: legacyPreviewKey('theme', themeId, 'shot'),
          width: SEEDED_THEME_SHOT.width,
          height: SEEDED_THEME_SHOT.height,
          cardImageKey: legacyPreviewKey('theme', themeId, 'card'),
          cardWidth: 0,
          cardHeight: SEEDED_THEME_SHOT.cardHeight,
        })
        .where(eq(schema.themes.id, themeId)),
    ).rejects.toMatchObject(violates('themes_desktop_preview_check'))
  })
})
