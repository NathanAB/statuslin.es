import { eq } from 'drizzle-orm'
import { type ConfigPageCopy, configPageCopySchema, readPageCopy } from '@/content/types'
import { listings, listingVersions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { galleryCardSelection, mapCardRow } from './card-rows'
import type { GallerySource } from './gallery-items'
import { type GalleryCard, type GallerySort, PAGE_SIZE, selectCardPreviews } from './queries'
import { type GallerySourceQuery, galleryRanking, limited } from './ranking'

async function selectRankedCards(
  db: AppDb,
  query: GallerySourceQuery & { offset?: number },
): Promise<{ cards: Array<{ card: GalleryCard; sortKey: number | null }>; total: number }> {
  const ranking = galleryRanking('status_line', query)
  const rows = await limited(
    db
      .select({ ...galleryCardSelection, sortKey: ranking.sortKey, total: ranking.total })
      .from(listings)
      .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
      .leftJoin(user, eq(user.id, listings.authorId))
      .where(ranking.where)
      .orderBy(...ranking.orderBy)
      .offset(query.offset ?? 0)
      .$dynamic(),
    query.limit,
  )
  const shas = rows.flatMap((r) => (r.version.contentSha256 ? [r.version.contentSha256] : []))
  const cardPreviews = await selectCardPreviews(db, shas)
  return {
    cards: rows.map((row) => ({ card: mapCardRow(row, cardPreviews), sortKey: row.sortKey })),
    total: rows[0]?.total ?? 0,
  }
}

export async function getPublishedConfigs(
  db: AppDb,
  sort: GallerySort = 'trending',
  page = 1,
  tags: string[] = [],
): Promise<GalleryCard[]> {
  const { cards } = await selectRankedCards(db, {
    sort,
    tags,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  })
  return cards.map(({ card }) => card)
}

export interface PublishedConfigCatalogRow {
  slug: string
  title: string
  description: string
  copyCount: number
  tags: string[]
  authorGithub: string | null
  generatedContent: ConfigPageCopy | null
}

export async function getPublishedConfigCatalog(db: AppDb): Promise<PublishedConfigCatalogRow[]> {
  const ranking = galleryRanking('status_line', { sort: 'top' })
  const rows = await db
    .select({
      slug: listings.slug,
      title: listingVersions.title,
      description: listingVersions.description,
      copyCount: listings.copyCount,
      tags: listings.allTags,
      authorGithub: user.username,
      generatedContent: listingVersions.generatedContent,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(user, eq(user.id, listings.authorId))
    .where(ranking.where)
    .orderBy(...ranking.orderBy)
  return rows.map((row) => ({
    ...row,
    tags: row.tags ?? [],
    generatedContent: readPageCopy(configPageCopySchema, row.generatedContent),
  }))
}

export async function getConfigSource(
  db: AppDb,
  query: GallerySourceQuery,
): Promise<GallerySource> {
  const { cards, total } = await selectRankedCards(db, query)
  return {
    items: cards.map(({ card, sortKey }) => ({ item: { kind: 'status-line', card }, sortKey })),
    total,
  }
}
