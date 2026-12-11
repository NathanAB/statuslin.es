import { and, desc, eq, max, sql } from 'drizzle-orm'
import { listingCopyEvents, listings, listingVersions, submissions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { galleryCardSelection, mapCardRows } from './card-rows'
import { FACET_BY_SLUG, FACETS, type Facet, facetTopicName } from './facets'
import { type GalleryCard, selectCardPreviews } from './queries'

export const MIN_INDEXABLE_FACET_CONFIGS = 3

export const INDEXABLE_FACET_SLUGS: ReadonlySet<string> = new Set([
  'token-usage',
  'themed',
  'quota',
  'git',
  'cost',
])

export interface FacetMod {
  tags: string[]
  updatedAt?: Date
}

export interface FacetStats {
  count: number
  latest: Date | null
}

function countMatch(s: FacetStats, updatedAt: Date | undefined): void {
  s.count += 1
  if (updatedAt && (!s.latest || updatedAt > s.latest)) s.latest = updatedAt
}

function tallyTags(
  stats: Map<string, FacetStats>,
  tags: Iterable<string>,
  updatedAt: Date | undefined,
): void {
  for (const tag of new Set(tags)) {
    const s = stats.get(tag)
    if (s) countMatch(s, updatedAt)
  }
}

export async function getFacetStats(
  db: AppDb,
  mods: FacetMod[] = [],
): Promise<Map<string, FacetStats>> {
  const rows = await db
    .select({
      allTags: listings.allTags,
      createdAt: listings.createdAt,
      reviewedAt: submissions.reviewedAt,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.status, 'published')))
  const stats = new Map<string, FacetStats>(FACETS.map((f) => [f.slug, { count: 0, latest: null }]))
  for (const row of rows) {
    tallyTags(stats, row.allTags ?? [], row.reviewedAt ?? row.createdAt)
  }
  for (const mod of mods) {
    tallyTags(stats, mod.tags, mod.updatedAt)
  }
  return stats
}

export function getFacetCards(db: AppDb, facet: Facet): Promise<GalleryCard[]> {
  return getCardsByCopies(db, { tag: facet.slug })
}

export async function getCardsByCopies(
  db: AppDb,
  options: { tag?: string; limit?: number } = {},
): Promise<GalleryCard[]> {
  const tagFilter = options.tag
    ? sql`${listings.allTags} @> ${JSON.stringify([options.tag])}::jsonb`
    : undefined
  const query = db
    .select(galleryCardSelection)
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(user, eq(user.id, listings.authorId))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.status, 'published'), tagFilter))
    .orderBy(desc(listings.copyCount), desc(listings.createdAt))
  const rows = await (options.limit === undefined ? query : query.limit(options.limit))
  const shas = rows.flatMap((r) => (r.version.contentSha256 ? [r.version.contentSha256] : []))
  const cardPreviews = await selectCardPreviews(db, shas)
  return mapCardRows(rows, cardPreviews)
}

export async function getLatestCopyAt(db: AppDb): Promise<Date | null> {
  const [row] = await db
    .select({ latest: max(listingCopyEvents.createdAt) })
    .from(listingCopyEvents)
    .innerJoin(listings, eq(listings.id, listingCopyEvents.listingId))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.status, 'published')))
  return row?.latest ?? null
}

export function resolveLiveFacet(slug: string, stats: Map<string, FacetStats>): Facet | null {
  const facet = FACET_BY_SLUG.get(slug)
  if (!facet?.page) return null
  return (stats.get(facet.slug)?.count ?? 0) >= 1 ? facet : null
}

export function isPromotedFacet(slug: string, stats: Map<string, FacetStats>): boolean {
  return (stats.get(slug)?.count ?? 0) >= MIN_INDEXABLE_FACET_CONFIGS
}

export function isIndexableFacet(slug: string, stats: Map<string, FacetStats>): boolean {
  return INDEXABLE_FACET_SLUGS.has(slug) && isPromotedFacet(slug, stats)
}

export function primaryFacet(
  tags: string[],
  stats: Map<string, FacetStats>,
): { slug: string; topic: string } | null {
  for (const slug of tags) {
    const facet = FACET_BY_SLUG.get(slug)
    if (facet?.page && isPromotedFacet(slug, stats)) {
      return { slug, topic: facetTopicName(facet) }
    }
  }
  return null
}

export function liveFacetLinks(
  stats: Map<string, FacetStats>,
  excludeSlug?: string,
): Array<{ slug: string; chipLabel: string }> {
  return FACETS.filter(
    (f) => f.page && f.slug !== excludeSlug && isPromotedFacet(f.slug, stats),
  ).map((f) => ({ slug: f.slug, chipLabel: f.chipLabel }))
}
