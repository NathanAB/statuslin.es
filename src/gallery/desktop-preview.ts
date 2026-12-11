import { and, eq } from 'drizzle-orm'
import { listingPreviews, listingVersions } from '@/db/schema'
import { previewImageUrl } from '@/lib/site'
import type { DesktopShotImage } from '@/ui/desktop-shot'

/** How a status line looks in Claude Desktop through statusline-anywhere, or that it drew nothing. */
export type ConfigDesktopPreview = { kind: 'shot'; shot: DesktopShotImage } | { kind: 'nothing' }

export const STATUS_LINE_DESKTOP_SCENARIO = 'desktop'

/** Joins a status line version's Desktop preview result. */
export const configDesktopPreviewJoin = and(
  eq(listingPreviews.listingVersionId, listingVersions.id),
  eq(listingPreviews.surface, 'desktop'),
  eq(listingPreviews.scenarioKey, STATUS_LINE_DESKTOP_SCENARIO),
)

export const configDesktopPreviewColumns = {
  kind: listingPreviews.desktopKind,
  imageKey: listingPreviews.imageKey,
  width: listingPreviews.width,
  height: listingPreviews.height,
}

type Nullable<T> = { [K in keyof T]: T[K] | null }
type ConfigDesktopPreviewRow = Nullable<{
  kind: 'shot' | 'nothing'
  imageKey: string
  width: number
  height: number
}>

/** The left-joined `configDesktopPreviewColumns`, or null when the version has no result yet. */
export function configDesktopPreview(
  row: ConfigDesktopPreviewRow | null,
): ConfigDesktopPreview | null {
  if (row?.kind === 'nothing') return { kind: 'nothing' }
  if (row?.kind !== 'shot' || !row.imageKey || !row.width || !row.height) return null
  return {
    kind: 'shot',
    shot: { src: previewImageUrl(row.imageKey), width: row.width, height: row.height },
  }
}
