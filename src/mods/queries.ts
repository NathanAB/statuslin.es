import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { recordCopy } from '@/adopt/copy'
import { type ModPageCopy, modPageCopySchema, readPageCopy } from '@/content/types'
import {
  listingPreviews,
  listings,
  listingVersions,
  type ModFootprint,
  submissions,
  themes,
} from '@/db/schema'
import type { AppDb } from '@/db/types'
import { previewImageUrl } from '@/lib/site'
import type { AnsiSegment } from '@/render/types'
import type { DesktopShotImage } from '@/ui/desktop-shot'
import { onlyHookError } from './hook-error'
import type { MarketplaceModRow } from './marketplace'

export const MOD_SCENARIO_KEY = 'clean-main'

export const terminalPreview = alias(listingPreviews, 'terminal_preview')
export const desktopPreviewTable = alias(listingPreviews, 'desktop_preview')

/**
 * A mod version counts as rendered once both surfaces have a result for its scenario
 * AND every non-unlisted theme it carries has its preview stored.
 */
export const versionIsRendered = sql`(exists (select 1 from ${listingPreviews} where ${listingPreviews.listingVersionId} = ${listingVersions.id} and ${listingPreviews.surface} = 'terminal' and ${listingPreviews.scenarioKey} = ${MOD_SCENARIO_KEY}) and exists (select 1 from ${listingPreviews} where ${listingPreviews.listingVersionId} = ${listingVersions.id} and ${listingPreviews.surface} = 'desktop' and ${listingPreviews.scenarioKey} = ${MOD_SCENARIO_KEY}) and not exists (select 1 from ${themes} where ${themes.listingVersionId} = ${listingVersions.id} and ${themes.unlistedReason} is null and not (case ${themes.kind} when 'terminal' then ${themes.terminalSegments} is not null when 'desktop' then ${themes.imageKey} is not null else false end)))`

/**
 * A version that carries themes and declares no hooks modules, so installing it runs no code.
 */
export const versionIsThemeOnly = sql<boolean>`(exists (select 1 from ${themes} where ${themes.listingVersionId} = ${listingVersions.id}) and coalesce(${listingVersions.hooksModules} = '[]'::jsonb, false))`

const versionThemeCount = (kind: 'desktop' | 'terminal') =>
  sql<number>`(select count(*) from ${themes} where ${themes.listingVersionId} = ${listingVersions.id} and ${themes.kind} = ${kind})`.mapWith(
    Number,
  )

export const terminalPreviewJoin = and(
  eq(terminalPreview.listingVersionId, listingVersions.id),
  eq(terminalPreview.surface, 'terminal'),
  eq(terminalPreview.scenarioKey, MOD_SCENARIO_KEY),
)

export const desktopPreviewJoin = and(
  eq(desktopPreviewTable.listingVersionId, listingVersions.id),
  eq(desktopPreviewTable.surface, 'desktop'),
  eq(desktopPreviewTable.scenarioKey, MOD_SCENARIO_KEY),
)

export type DesktopPreview =
  | { kind: 'shot'; shot: DesktopShotImage; card: DesktopShotImage }
  | { kind: 'nothing' }

export const desktopPreviewColumns = {
  kind: desktopPreviewTable.desktopKind,
  imageKey: desktopPreviewTable.imageKey,
  width: desktopPreviewTable.width,
  height: desktopPreviewTable.height,
  cardImageKey: desktopPreviewTable.cardImageKey,
  cardWidth: desktopPreviewTable.cardWidth,
  cardHeight: desktopPreviewTable.cardHeight,
}

type Nullable<T> = { [K in keyof T]: T[K] | null }
type DesktopPreviewRow = Nullable<{
  kind: 'shot' | 'nothing'
  imageKey: string
  width: number
  height: number
  cardImageKey: string
  cardWidth: number
  cardHeight: number
}>

export function desktopPreview(row: DesktopPreviewRow | null): DesktopPreview | null {
  if (row?.kind === 'nothing') return { kind: 'nothing' }
  if (
    row?.kind !== 'shot' ||
    !row.imageKey ||
    !row.width ||
    !row.height ||
    !row.cardImageKey ||
    !row.cardWidth ||
    !row.cardHeight
  ) {
    return null
  }
  return {
    kind: 'shot',
    shot: { src: previewImageUrl(row.imageKey), width: row.width, height: row.height },
    card: {
      src: previewImageUrl(row.cardImageKey),
      width: row.cardWidth,
      height: row.cardHeight,
    },
  }
}

export async function getMarketplaceRows(db: AppDb): Promise<MarketplaceModRow[]> {
  const rows = await db
    .select({
      slug: listings.slug,
      description: listings.description,
      authorGithub: listings.authorGithub,
      tags: listings.tags,
      repoUrl: listingVersions.repoUrl,
      path: listingVersions.path,
      commitSha: listingVersions.commitSha,
      license: listingVersions.license,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(and(eq(listings.kind, 'mod'), eq(listings.status, 'published')))
    .orderBy(asc(listings.slug))
  return rows.map((row) => ({
    ...row,
    repoUrl: row.repoUrl ?? '',
    path: row.path ?? '',
    commitSha: row.commitSha ?? '',
  }))
}

export async function hasAnyMods(db: AppDb): Promise<boolean> {
  const [row] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(eq(listings.kind, 'mod'))
    .limit(1)
  return row !== undefined
}

export interface ModDetail {
  id: string
  slug: string
  pluginName: string
  title: string
  description: string
  authorGithub: string
  repoUrl: string
  path: string
  commitSha: string
  license: string | null
  footprint: ModFootprint
  preview: AnsiSegment[] | null
  desktop: DesktopPreview | null
  generatedContent: ModPageCopy | null
  copyCount: number
  tags: string[]
  updatedAt: string
  recordedWith: string | null
  reviewedAt: string | null
  themeOnly: boolean
  themeCounts: { desktop: number; terminal: number }
  terminalHookError: boolean
}

const isoDate = (date: Date) => date.toISOString().slice(0, 10)

export async function getModDetail(db: AppDb, slug: string): Promise<ModDetail | null> {
  const [row] = await db
    .select({
      id: listings.id,
      slug: listings.slug,
      pluginName: listings.pluginName,
      title: listings.title,
      description: listings.description,
      authorGithub: listings.authorGithub,
      repoUrl: listingVersions.repoUrl,
      path: listingVersions.path,
      commitSha: listingVersions.commitSha,
      license: listingVersions.license,
      footprint: listingVersions.footprint,
      preview: terminalPreview.segments,
      desktop: desktopPreviewColumns,
      generatedContent: listingVersions.generatedContent,
      copyCount: listings.copyCount,
      tags: listings.allTags,
      updatedAt: listingVersions.createdAt,
      recordedWith: terminalPreview.claudeCodeVersion,
      reviewedAt: submissions.reviewedAt,
      themeOnly: versionIsThemeOnly,
      desktopThemes: versionThemeCount('desktop'),
      terminalThemes: versionThemeCount('terminal'),
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(terminalPreview, terminalPreviewJoin)
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .leftJoin(
      submissions,
      and(eq(submissions.id, listingVersions.id), eq(submissions.status, 'approved')),
    )
    .where(and(eq(listings.kind, 'mod'), eq(listings.slug, slug), eq(listings.status, 'published')))
  if (!row?.pluginName || !row.repoUrl || !row.commitSha || !row.footprint) return null
  const { desktopThemes, terminalThemes, ...detail } = row
  const terminalHookError = row.preview !== null && onlyHookError(row.preview)
  return {
    ...detail,
    pluginName: row.pluginName,
    repoUrl: row.repoUrl,
    path: row.path ?? '',
    commitSha: row.commitSha,
    footprint: row.footprint,
    themeCounts: { desktop: desktopThemes, terminal: terminalThemes },
    preview: terminalHookError ? [] : row.preview,
    terminalHookError,
    desktop: desktopPreview(row.desktop),
    generatedContent: readPageCopy(modPageCopySchema, row.generatedContent),
    updatedAt: isoDate(row.updatedAt),
    reviewedAt: row.reviewedAt ? isoDate(row.reviewedAt) : null,
  }
}

export function recordModCopy(db: AppDb, modId: string, ipHash: string | null): Promise<number> {
  return recordCopy(db, modId, ipHash, 'mod')
}

export interface PublishedModListing {
  slug: string
  title: string
  description: string
  copyCount: number
  tags: string[]
  authorGithub: string
  updatedAt: Date
  generatedContent: ModPageCopy | null
  themeOnly: boolean
  desktopThemes: number
  hasThemeCards: boolean
}

const versionHasThemeCards = sql<boolean>`exists (select 1 from ${themes} where ${themes.listingVersionId} = ${listingVersions.id} and (${themes.terminalSegments} is not null or ${themes.imageKey} is not null))`

export async function getPublishedModListings(db: AppDb): Promise<PublishedModListing[]> {
  const rows = await db
    .select({
      slug: listings.slug,
      title: listings.title,
      description: listings.description,
      copyCount: listings.copyCount,
      tags: listings.allTags,
      authorGithub: listings.authorGithub,
      updatedAt:
        sql<Date>`coalesce(${submissions.reviewedAt}, ${listingVersions.createdAt})`.mapWith(
          listingVersions.createdAt,
        ),
      generatedContent: listingVersions.generatedContent,
      themeOnly: versionIsThemeOnly,
      desktopThemes: versionThemeCount('desktop'),
      hasThemeCards: versionHasThemeCards,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(and(eq(listings.kind, 'mod'), eq(listings.status, 'published')))
    .orderBy(desc(listings.copyCount), asc(listings.slug))
  return rows.map((row) => ({
    ...row,
    generatedContent: readPageCopy(modPageCopySchema, row.generatedContent),
  }))
}
