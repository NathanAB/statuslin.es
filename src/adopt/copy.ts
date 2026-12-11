import { and, eq, sql } from 'drizzle-orm'
import { type ListingKind, listingCopyEvents, listings } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isUuid } from '@/lib/uuid'

/** A published listing's slug and live version — the ids a copy event carries. */
export interface CopiedConfig {
  slug: string
  versionId: string
}

/**
 * Look up the slug and live version of a published listing, server-side, for its copy event.
 * Null when the id is malformed or the listing is missing/not published.
 */
export async function findCopiedConfig(
  db: AppDb,
  listingId: string,
  kind: ListingKind = 'status_line',
): Promise<CopiedConfig | null> {
  if (!isUuid(listingId)) return null
  const [row] = await db
    .select({ slug: listings.slug, versionId: listings.currentVersionId })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), eq(listings.kind, kind), eq(listings.status, 'published')),
    )
  if (!row?.versionId) return null
  return { slug: row.slug, versionId: row.versionId }
}

/**
 * Count a copy/install of a published listing (status line or mod), deduped per client:
 * `copyCount` goes up at most once per `ipHash` per listing. Returns 0 if the id is malformed
 * or the listing is missing/not published. A null `ipHash` reports the current count without
 * recording anything.
 */
export async function recordCopy(
  db: AppDb,
  listingId: string,
  ipHash: string | null,
  kind?: ListingKind,
): Promise<number> {
  if (!isUuid(listingId)) return 0
  return db.transaction(async (tx) => {
    const [listing] = await tx
      .select({ copyCount: listings.copyCount })
      .from(listings)
      .where(
        and(
          eq(listings.id, listingId),
          eq(listings.status, 'published'),
          kind ? eq(listings.kind, kind) : undefined,
        ),
      )
    if (!listing) return 0
    if (ipHash === null) return listing.copyCount
    const inserted = await tx
      .insert(listingCopyEvents)
      .values({ listingId, ipHash })
      .onConflictDoNothing()
      .returning({ id: listingCopyEvents.id })
    if (inserted.length === 0) return listing.copyCount
    const [updated] = await tx
      .update(listings)
      .set({ copyCount: sql`${listings.copyCount} + 1` })
      .where(eq(listings.id, listingId))
      .returning({ copyCount: listings.copyCount })
    return updated?.copyCount ?? listing.copyCount + 1
  })
}
