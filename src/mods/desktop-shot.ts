import { and, eq } from 'drizzle-orm'
import { listings, listingVersions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { fetchPreviewPng } from '@/lib/r2'
import type { DesktopShotImage } from '@/ui/desktop-shot'
import {
  desktopPreview,
  desktopPreviewColumns,
  desktopPreviewJoin,
  desktopPreviewTable,
} from './queries'

export type ModDesktopShot =
  | { kind: 'unpublished' }
  | { kind: 'no-shot' }
  | { kind: 'shot'; shot: DesktopShotImage }

export async function getModDesktopShot(db: AppDb, slug: string): Promise<ModDesktopShot> {
  const [row] = await db
    .select({ desktop: desktopPreviewColumns })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .where(and(eq(listings.kind, 'mod'), eq(listings.slug, slug), eq(listings.status, 'published')))
  if (!row) return { kind: 'unpublished' }
  const desktop = desktopPreview(row.desktop)
  return desktop?.kind === 'shot' ? { kind: 'shot', shot: desktop.shot } : { kind: 'no-shot' }
}

/** Fetches the PNG bytes of a published mod's Desktop shot from R2 (for Satori OG cards). */
export async function getModDesktopShotPng(
  db: AppDb,
  slug: string,
  fetchFn?: typeof fetch,
): Promise<{ png: Uint8Array; width: number; height: number } | null> {
  const [row] = await db
    .select({
      imageKey: desktopPreviewTable.imageKey,
      width: desktopPreviewTable.width,
      height: desktopPreviewTable.height,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .innerJoin(desktopPreviewTable, desktopPreviewJoin)
    .where(and(eq(listings.kind, 'mod'), eq(listings.slug, slug), eq(listings.status, 'published')))
  if (!row?.imageKey || !row.width || !row.height) return null
  const png = await fetchPreviewPng(row.imageKey, fetchFn)
  if (!png) return null
  return { png, width: row.width, height: row.height }
}
