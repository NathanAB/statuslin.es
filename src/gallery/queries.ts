import { and, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { type ConfigPageCopy, configPageCopySchema, readPageCopy } from '@/content/types'
import { listingPreviews, listings, listingVersions, submissions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { ALL_TAG_SLUGS } from '@/gallery/facets'
import { compactSegments } from '@/render/compact-segments'
import { getPreviews } from '@/render/store'
import type { AnsiSegment, Interpreter, RenderedPreview } from '@/render/types'
import { coerceInterpreter } from './card-rows'
import {
  type ConfigDesktopPreview,
  configDesktopPreview,
  configDesktopPreviewColumns,
  configDesktopPreviewJoin,
} from './desktop-preview'

export const PAGE_SIZE = 10
export const MAX_GALLERY_PAGE = 100
const CARD_SCENARIO = 'clean-main'

export type GallerySort = 'new' | 'top' | 'trending'

const VALID_SORTS = new Set<GallerySort>(['new', 'top', 'trending'])

export function coerceSort(value: unknown): GallerySort {
  if (typeof value === 'string' && VALID_SORTS.has(value as GallerySort)) {
    return value as GallerySort
  }
  return 'trending'
}

export function coerceTags(value: unknown): string[] {
  if (typeof value !== 'string') return []
  const present = new Set(value.split(',').map((s) => s.trim()))
  return ALL_TAG_SLUGS.filter((slug) => present.has(slug))
}

export function coercePage(value: unknown): number {
  const n =
    typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.floor(n)
}

export function galleryPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / PAGE_SIZE))
}

export function galleryPageWindow(
  requestedPage: number,
  total: number,
): { page: number; pageCount: number } | null {
  const pageCount = galleryPageCount(total)
  if (requestedPage > pageCount) return null
  return { page: requestedPage, pageCount }
}

export interface ConfigAuthor {
  name: string
  username: string | null
  image: string | null
}

export interface GalleryCard {
  configId: string
  slug: string
  title: string
  description: string
  interpreter: Interpreter
  copyCount: number
  author: ConfigAuthor | null
  preview: AnsiSegment[] | null
  networkHosts: string[]
  readsClaudeToken: boolean
  tags: string[]
}

function holdsTags(allTags: PgColumn, tags: string[]): SQL {
  return sql`${allTags} @> ${JSON.stringify(tags)}::jsonb`
}

export function hasAllTags(allTags: PgColumn, tags: string[]): SQL | undefined {
  return tags.length > 0 ? holdsTags(allTags, tags) : undefined
}

export function hasAnyTag(allTags: PgColumn, tags: string[]): SQL | undefined {
  return or(...tags.map((tag) => holdsTags(allTags, [tag])))
}

export function sharedTagCount(allTags: PgColumn, tags: string[]): SQL<number> {
  const held = [...new Set(tags)].map((tag) => sql`(${holdsTags(allTags, [tag])})::int`)
  return sql<number>`(${sql.join(held, sql` + `)})`
}

export async function selectCardPreviews(
  db: AppDb,
  shas: string[],
): Promise<Map<string, AnsiSegment[]>> {
  const bySha = new Map<string, AnsiSegment[]>()
  if (shas.length === 0) return bySha
  const rows = await db
    .selectDistinctOn([listingPreviews.scriptSha], {
      scriptSha: listingPreviews.scriptSha,
      segments: listingPreviews.segments,
    })
    .from(listingPreviews)
    .where(and(inArray(listingPreviews.scriptSha, shas), eq(listingPreviews.surface, 'terminal')))
    .orderBy(
      listingPreviews.scriptSha,
      desc(sql`${listingPreviews.scenarioKey} = ${CARD_SCENARIO}`),
      listingPreviews.scenarioKey,
    )
  for (const row of rows) {
    if (row.scriptSha) {
      bySha.set(row.scriptSha, compactSegments((row.segments ?? []) as AnsiSegment[]))
    }
  }
  return bySha
}

export type ClientSafePreview = Pick<RenderedPreview, 'scenarioKey' | 'segments'>

export interface ConfigDetail {
  id: string
  slug: string
  title: string
  description: string
  interpreter: Interpreter
  tags: string[]
  copyCount: number
  author: ConfigAuthor | null
  source: string
  sourceHtml: string | null
  contentSha256: string
  networkHosts: string[]
  readsClaudeToken: boolean
  generatedContent: ConfigPageCopy | null
  previews: ClientSafePreview[]
  desktop: ConfigDesktopPreview | null
  license: string | null
  sourceUrl: string | null
  updatedAt: string
}

export async function getConfigBySlug(db: AppDb, slug: string): Promise<ConfigDetail | null> {
  const [row] = await db
    .select({
      config: listings,
      version: listingVersions,
      author: user,
      reviewedAt: submissions.reviewedAt,
      desktop: configDesktopPreviewColumns,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(submissions, eq(submissions.id, listingVersions.id))
    .leftJoin(user, eq(user.id, listings.authorId))
    .leftJoin(listingPreviews, configDesktopPreviewJoin)
    .where(
      and(
        eq(listings.kind, 'status_line'),
        eq(listings.slug, slug),
        eq(listings.status, 'published'),
      ),
    )
    .limit(1)
  if (!row?.version.source || !row.version.contentSha256) return null
  const previews = await getPreviews(db, row.version.contentSha256)
  return {
    id: row.config.id,
    slug: row.config.slug,
    title: row.version.title,
    description: row.version.description,
    interpreter: coerceInterpreter(row.version.interpreter),
    tags: row.config.allTags ?? [],
    copyCount: row.config.copyCount,
    author: row.author
      ? {
          name: row.author.name,
          username: row.author.username ?? null,
          image: row.author.image ?? null,
        }
      : null,
    source: row.version.source,
    sourceHtml: row.version.sourceHtml,
    contentSha256: row.version.contentSha256,
    networkHosts: row.version.networkHosts ?? [],
    readsClaudeToken: row.version.readsClaudeToken ?? false,
    generatedContent: readPageCopy(configPageCopySchema, row.version.generatedContent),
    previews: previews.map((p) => ({
      scenarioKey: p.scenarioKey,
      segments: compactSegments(p.segments),
    })),
    desktop: configDesktopPreview(row.desktop),
    license: row.version.license ?? null,
    sourceUrl: row.version.sourceUrl ?? null,
    updatedAt: (row.reviewedAt ?? row.config.createdAt).toISOString().slice(0, 10),
  }
}

/** When the current version went live, falling back to first submit if `reviewedAt` is missing. */
export const publishedAt = sql`coalesce(${submissions.reviewedAt}, ${listings.createdAt})`

/** Published status line sitemap rows joined to their current version, newest first. */
export async function getPublishedSlugsForSitemap(
  db: AppDb,
): Promise<Array<{ slug: string; updatedAt: Date }>> {
  const rows = await db
    .select({
      slug: listings.slug,
      createdAt: listings.createdAt,
      reviewedAt: submissions.reviewedAt,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.status, 'published')))
    .orderBy(desc(publishedAt))
  return rows.map((row) => ({
    slug: row.slug,
    updatedAt: row.reviewedAt ?? row.createdAt,
  }))
}

export { coerceInterpreter } from './card-rows'
export type { FacetStats } from './facet-queries'
export {
  getCardsByCopies,
  getFacetCards,
  getFacetStats,
  isIndexableFacet,
  liveFacetLinks,
  MIN_INDEXABLE_FACET_CONFIGS,
  primaryFacet,
  resolveLiveFacet,
} from './facet-queries'
export type { RelatedConfig } from './related'
export { getConfigsSharingTags, getRelatedConfigs, RELATED_LIMIT } from './related'
