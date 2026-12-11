import { and, desc, eq, ne } from 'drizzle-orm'
import { listings, listingVersions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { AnsiSegment, Interpreter } from '@/render/types'
import { galleryCardSelection, mapCardRows } from './card-rows'
import {
  coerceInterpreter,
  type GalleryCard,
  hasAnyTag,
  selectCardPreviews,
  sharedTagCount,
} from './queries'

export interface RelatedConfig {
  configId: string
  slug: string
  title: string
  interpreter: Interpreter
  copyCount: number
  preview: AnsiSegment[] | null
}

export const RELATED_LIMIT = 6

function tagOverlap(left: string[], right: Set<string>): number {
  return left.reduce((count, tag) => count + (right.has(tag) ? 1 : 0), 0)
}

export async function getRelatedConfigs(
  db: AppDb,
  slug: string,
  limit = RELATED_LIMIT,
): Promise<RelatedConfig[]> {
  const [viewed] = await db
    .select({ allTags: listings.allTags })
    .from(listings)
    .where(and(eq(listings.kind, 'status_line'), eq(listings.slug, slug)))
  const viewedTags = new Set(viewed?.allTags ?? [])

  const rows = await db
    .select({ config: listings, version: listingVersions })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(
      and(
        eq(listings.kind, 'status_line'),
        eq(listings.status, 'published'),
        ne(listings.slug, slug),
      ),
    )

  const ranked = [...rows]
    .sort((a, b) => {
      const overlapDelta =
        tagOverlap(b.config.allTags ?? [], viewedTags) -
        tagOverlap(a.config.allTags ?? [], viewedTags)
      if (overlapDelta !== 0) return overlapDelta
      if (b.config.copyCount !== a.config.copyCount) return b.config.copyCount - a.config.copyCount
      return b.config.createdAt.getTime() - a.config.createdAt.getTime()
    })
    .slice(0, limit)

  const shas = ranked.flatMap((r) => (r.version.contentSha256 ? [r.version.contentSha256] : []))
  const cardPreviews = await selectCardPreviews(db, shas)

  return ranked.map((r) => ({
    configId: r.config.id,
    slug: r.config.slug,
    title: r.version.title,
    interpreter: coerceInterpreter(r.version.interpreter),
    copyCount: r.config.copyCount,
    preview: r.version.contentSha256 ? (cardPreviews.get(r.version.contentSha256) ?? null) : null,
  }))
}

export async function getConfigsSharingTags(
  db: AppDb,
  tags: string[],
  limit: number,
): Promise<GalleryCard[]> {
  if (tags.length === 0) return []
  const rows = await db
    .select(galleryCardSelection)
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(user, eq(user.id, listings.authorId))
    .where(
      and(
        eq(listings.kind, 'status_line'),
        eq(listings.status, 'published'),
        hasAnyTag(listings.allTags, tags),
      ),
    )
    .orderBy(
      desc(sharedTagCount(listings.allTags, tags)),
      desc(listings.copyCount),
      desc(listings.createdAt),
    )
    .limit(limit)
  const shas = rows.flatMap((row) => (row.version.contentSha256 ? [row.version.contentSha256] : []))
  const cardPreviews = await selectCardPreviews(db, shas)
  return mapCardRows(rows, cardPreviews)
}
