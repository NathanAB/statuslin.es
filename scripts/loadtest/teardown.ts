import { and, eq, inArray, like } from 'drizzle-orm'
import { listingPreviews, listings, listingVersions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { assertNotProduction } from '@/lib/env'
import { LOADTEST_AUTHORS, LOADTEST_SLUG_PREFIX } from './seed'

export interface LoadTeardownSummary {
  configs: number
  previews: number
  authors: number
}

export async function teardownLoadConfigs(db: AppDb): Promise<LoadTeardownSummary> {
  const slugPattern = `${LOADTEST_SLUG_PREFIX}%`

  const verRows = await db
    .select({ sha: listingVersions.contentSha256 })
    .from(listingVersions)
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .where(and(eq(listings.kind, 'status_line'), like(listings.slug, slugPattern)))
  const shas = [...new Set(verRows.flatMap((r) => (r.sha ? [r.sha] : [])))]

  let previewsDeleted = 0
  if (shas.length > 0) {
    const del = await db
      .delete(listingPreviews)
      .where(and(inArray(listingPreviews.scriptSha, shas), eq(listingPreviews.surface, 'terminal')))
      .returning({ id: listingPreviews.id })
    previewsDeleted = del.length
  }

  const cfgDel = await db
    .delete(listings)
    .where(and(eq(listings.kind, 'status_line'), like(listings.slug, slugPattern)))
    .returning({ id: listings.id })

  const authorDel = await db
    .delete(user)
    .where(
      inArray(
        user.id,
        LOADTEST_AUTHORS.map((a) => a.id),
      ),
    )
    .returning({ id: user.id })

  return { configs: cfgDel.length, previews: previewsDeleted, authors: authorDel.length }
}

if (import.meta.main) {
  assertNotProduction('loadtest teardown')
  const { db } = await import('@/db')
  console.log('[loadtest teardown] removing all loadtest-* data from DATABASE_URL…')
  const summary = await teardownLoadConfigs(db)
  console.log(
    `[loadtest teardown] done — configs=${summary.configs} previews=${summary.previews} authors=${summary.authors}`,
  )
  process.exit(0)
}
