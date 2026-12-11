import { eq, isNotNull } from 'drizzle-orm'
import * as schema from '@/db/schema'
import { legacyPreviewKey } from '@/lib/r2'
import type { TestDb } from '../mods/seed-mods'

const AUTHOR_ID = 'seed-configs-author'

interface ConfigSeed {
  allTags?: string[]
  status?: schema.ListingStatus
  source?: string
  interpreter?: string
  networkHosts?: string[]
  readsClaudeToken?: boolean
}

/**
 * A status line listing with one approved current version, published unless told otherwise, its
 * author created on first use.
 */
export async function addPublishedConfig(
  db: TestDb,
  slug: string,
  opts: ConfigSeed = {},
): Promise<string> {
  await db
    .insert(schema.user)
    .values({
      id: AUTHOR_ID,
      name: 'Author',
      email: 'seed-configs@test.com',
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
  const [listing] = await db
    .insert(schema.listings)
    .values({
      kind: 'status_line',
      slug,
      authorId: AUTHOR_ID,
      status: opts.status ?? 'published',
      allTags: opts.allTags ?? [],
      firstPublishedAt: new Date(),
    })
    .returning({ id: schema.listings.id })
  if (!listing) throw new Error(`listing ${slug} was not inserted`)
  const [version] = await db
    .insert(schema.listingVersions)
    .values({
      listingId: listing.id,
      kind: 'status_line',
      versionNumber: 1,
      title: slug,
      description: '',
      source: opts.source ?? 'echo hi',
      interpreter: opts.interpreter ?? 'bash',
      networkHosts: opts.networkHosts ?? [],
      readsClaudeToken: opts.readsClaudeToken ?? false,
      contentSha256: slug.padEnd(64, '0'),
    })
    .returning({ id: schema.listingVersions.id })
  if (!version) throw new Error(`listing ${slug} has no version`)
  await db
    .update(schema.listings)
    .set({ currentVersionId: version.id })
    .where(eq(schema.listings.id, listing.id))
  return listing.id
}

export async function currentVersionOf(db: TestDb, listingId: string): Promise<string> {
  const [listing] = await db
    .select({ versionId: schema.listings.currentVersionId })
    .from(schema.listings)
    .where(eq(schema.listings.id, listingId))
  if (!listing?.versionId) throw new Error(`listing ${listingId} has no current version`)
  return listing.versionId
}

/** The shot `addConfigDesktopPreview` stores: a deterministic R2 key + dimensions. */
export const CONFIG_DESKTOP_SHOT = {
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 42]),
  width: 790,
  height: 40,
}

/** Sets the status line version's Desktop result: a shot, or that it drew nothing. */
export async function addConfigDesktopPreview(
  db: TestDb,
  versionId: string,
  result: 'shot' | 'nothing' = 'shot',
) {
  const row =
    result === 'shot'
      ? {
          desktopKind: 'shot' as const,
          imageKey: legacyPreviewKey('config', versionId, 'shot'),
          width: CONFIG_DESKTOP_SHOT.width,
          height: CONFIG_DESKTOP_SHOT.height,
        }
      : { desktopKind: 'nothing' as const, imageKey: null, width: null, height: null }
  await db
    .insert(schema.listingPreviews)
    .values({
      listingVersionId: versionId,
      surface: 'desktop',
      scenarioKey: 'desktop',
      desktopVersion: '1.0.0',
      engineVersion: '2.1.0',
      modCommitSha: 'a'.repeat(40),
      ...row,
    })
    .onConflictDoUpdate({
      target: [
        schema.listingPreviews.listingVersionId,
        schema.listingPreviews.surface,
        schema.listingPreviews.scenarioKey,
      ],
      targetWhere: isNotNull(schema.listingPreviews.listingVersionId),
      set: row,
    })
}
