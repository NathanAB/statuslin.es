import { and, asc, eq, ne, type SQL, sql } from 'drizzle-orm'
import type { PgSelect } from 'drizzle-orm/pg-core'
import { type ListingKind, listings } from '@/db/schema'
import {
  coercePage,
  coerceSort,
  coerceTags,
  type GallerySort,
  hasAllTags,
  MAX_GALLERY_PAGE,
  PAGE_SIZE,
} from './queries'

export const TRENDING_HALF_LIFE_SECONDS = 7 * 24 * 60 * 60

/**
 * Sum time-decayed, deduplicated copies for one listing, so status lines and mods rank on one
 * scale. Submission time never enters the score.
 */
export function trendingScore(): SQL<number> {
  return sql<number>`coalesce((
    select sum(
      power(
        0.5,
        extract(epoch from (now() - "listing_copy_events"."created_at")) / ${TRENDING_HALF_LIFE_SECONDS}
      )
    )
    from "listing_copy_events"
    where "listing_copy_events"."listing_id" = "listings"."id"
  ), 0)`
}

export interface GallerySourceQuery {
  sort: GallerySort
  tags?: string[]
  limit?: number
  /** One item to leave out, such as the mod the home page already features above the grid. */
  excludeSlug?: string
}

const SORT_KEYS: Record<GallerySort, () => SQL> = {
  top: () => sql`${listings.copyCount}`,
  trending: () => trendingScore(),
  new: () => sql`extract(epoch from coalesce(${listings.firstPublishedAt}, ${listings.createdAt}))`,
}

/**
 * The sort key, filter and order every gallery kind uses on the unified `listings` table,
 * so status lines and mods rank on one scale.
 */
export function galleryRanking(kind: ListingKind, query: GallerySourceQuery) {
  const sortKey = sql<number | null>`(${SORT_KEYS[query.sort]()})::float8`
  return {
    sortKey,
    total: sql<number>`(count(*) over ())::int`,
    where: and(
      eq(listings.kind, kind),
      eq(listings.status, 'published'),
      hasAllTags(listings.allTags, query.tags ?? []),
      query.excludeSlug === undefined ? undefined : ne(listings.slug, query.excludeSlug),
    ),
    orderBy: [sql`${sortKey} desc nulls last`, asc(listings.slug)] as const,
  }
}

export function limited<T extends PgSelect>(select: T, limit: number | undefined): T {
  return limit === undefined ? select : select.limit(limit)
}

/** Server-fn input is untrusted. */
export function coerceSourceQuery(query: GallerySourceQuery): GallerySourceQuery {
  return {
    sort: coerceSort(query.sort),
    tags: coerceTags(Array.isArray(query.tags) ? query.tags.join(',') : undefined),
    ...(query.limit === undefined
      ? {}
      : { limit: Math.min(coercePage(query.limit), MAX_GALLERY_PAGE * PAGE_SIZE) }),
    ...(typeof query.excludeSlug === 'string' ? { excludeSlug: query.excludeSlug } : {}),
  }
}
