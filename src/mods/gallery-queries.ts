import { and, asc, desc, eq, ne, not } from 'drizzle-orm'
import type { SelectedFields } from 'drizzle-orm/pg-core'
import { modPageCopySchema, readPageCopy } from '@/content/types'
import { listings, listingVersions, type ModFootprint } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { GalleryItem, GalleryModCard, GallerySource } from '@/gallery/gallery-items'
import { HERO_SIZE } from '@/gallery/hero-lines'
import { hasAnyTag, sharedTagCount } from '@/gallery/queries'
import { type GallerySourceQuery, galleryRanking, limited } from '@/gallery/ranking'
import { STATUSLINE_ANYWHERE_MOD_SLUG } from '@/lib/statusline-anywhere'
import { compactSegments } from '@/render/compact-segments'
import type { AnsiSegment } from '@/render/types'
import type { DesktopShotImage } from '@/ui/desktop-shot'
import type { GalleryCatalogueMod } from './gallery-catalogue'
import { onlyHookError } from './hook-error'
import {
  desktopPreview,
  desktopPreviewColumns,
  desktopPreviewJoin,
  desktopPreviewTable,
  terminalPreview,
  terminalPreviewJoin,
  versionIsThemeOnly,
} from './queries'

function selectModCards<Extra extends SelectedFields>(db: AppDb, extra: Extra) {
  return db
    .select({
      modId: listings.id,
      slug: listings.slug,
      title: listings.title,
      description: listings.description,
      authorGithub: listings.authorGithub,
      copyCount: listings.copyCount,
      tags: listings.allTags,
      preview: terminalPreview.segments,
      desktop: desktopPreviewColumns,
      cardSurface: listingVersions.cardSurface,
      ...extra,
    })
    .from(listings)
    .innerJoin(
      listingVersions,
      and(eq(listingVersions.id, listings.currentVersionId), not(versionIsThemeOnly)),
    )
    .leftJoin(terminalPreview, terminalPreviewJoin)
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .$dynamic()
}

type ModCardRow = Omit<GalleryModCard, 'preview' | 'desktopShot'> & {
  preview: AnsiSegment[] | null
  desktop: Parameters<typeof desktopPreview>[0]
}

function terminalDrawing(preview: AnsiSegment[] | null): AnsiSegment[] | null {
  return preview && preview.length > 0 && !onlyHookError(preview) ? compactSegments(preview) : null
}

function modItem({ preview, desktop, ...card }: ModCardRow): GalleryItem {
  const shot = desktopPreview(desktop)
  return {
    kind: 'mod',
    card: {
      ...card,
      preview: terminalDrawing(preview),
      desktopShot: shot?.kind === 'shot' ? shot.card : null,
    },
  }
}

export async function getModSource(db: AppDb, query: GallerySourceQuery): Promise<GallerySource> {
  const ranking = galleryRanking('mod', query)
  const rows = await limited(
    selectModCards(db, { sortKey: ranking.sortKey, total: ranking.total })
      .where(ranking.where)
      .orderBy(...ranking.orderBy),
    query.limit,
  )
  return {
    items: rows.map(({ sortKey, total: _total, ...row }) => ({ item: modItem(row), sortKey })),
    total: rows[0]?.total ?? 0,
  }
}

export interface HeroMod {
  modId: string
  slug: string
  title: string
  authorGithub: string
  copyCount: number
  render: AnsiSegment[] | null
  desktop: DesktopShotImage | null
  footprint: ModFootprint
  sortKey: number | null
}

export async function getHeroMods(db: AppDb): Promise<HeroMod[]> {
  const ranking = galleryRanking('mod', {
    sort: 'trending',
    excludeSlug: STATUSLINE_ANYWHERE_MOD_SLUG,
  })
  const rows = await selectModCards(db, {
    sortKey: ranking.sortKey,
    footprint: listingVersions.footprint,
  })
    .where(ranking.where)
    .orderBy(...ranking.orderBy)
    .limit(HERO_SIZE)
  return rows.map(({ modId, slug, title, authorGithub, copyCount, preview, desktop, ...row }) => {
    const shot = desktopPreview(desktop)
    return {
      modId,
      slug,
      title,
      authorGithub,
      copyCount,
      render: terminalDrawing(preview),
      desktop: shot?.kind === 'shot' ? shot.card : null,
      footprint: row.footprint ?? { events: [], calls: [] },
      sortKey: row.sortKey,
    }
  })
}

export async function getGalleryCatalogueMods(db: AppDb): Promise<GalleryCatalogueMod[]> {
  const ranking = galleryRanking('mod', { sort: 'top' })
  const rows = await selectModCards(db, {
    license: listingVersions.license,
    footprint: listingVersions.footprint,
    generatedContent: listingVersions.generatedContent,
  })
    .where(ranking.where)
    .orderBy(...ranking.orderBy)
  return rows.map((row) => ({
    ...row,
    footprint: row.footprint ?? { events: [], calls: [] },
    desktop: desktopPreview(row.desktop),
    generatedContent: readPageCopy(modPageCopySchema, row.generatedContent),
  }))
}

export async function getPublishedModCard(db: AppDb, slug: string): Promise<GalleryModCard | null> {
  const [row] = await selectModCards(db, {})
    .where(and(eq(listings.kind, 'mod'), eq(listings.status, 'published'), eq(listings.slug, slug)))
    .limit(1)
  if (!row) return null
  const item = modItem(row)
  return item.kind === 'mod' ? item.card : null
}

export async function getModsSharingTags(
  db: AppDb,
  mod: { slug: string; tags: string[] },
  limit: number,
): Promise<GalleryItem[]> {
  if (mod.tags.length === 0) return []
  const rows = await selectModCards(db, {})
    .where(
      and(
        eq(listings.kind, 'mod'),
        eq(listings.status, 'published'),
        ne(listings.slug, mod.slug),
        hasAnyTag(listings.allTags, mod.tags),
      ),
    )
    .orderBy(
      desc(sharedTagCount(listings.allTags, mod.tags)),
      desc(listings.copyCount),
      asc(listings.slug),
    )
    .limit(limit)
  return rows.map(modItem)
}
