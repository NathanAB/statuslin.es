import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { listingVersions, themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { fetchPreviewPng, previewImageUrl } from '@/lib/r2'
import type { AnsiSegment } from '@/render/types'
import { fenceUntrusted, type VersionPin } from './content-prompt'
import {
  desktopPreviewJoin,
  desktopPreviewTable,
  terminalPreview,
  terminalPreviewJoin,
} from './queries'

export interface ChangedTheme {
  kind: 'terminal' | 'desktop'
  key: string
  name: string
  change: 'new' | 'changed'
}

export interface PreviewReview {
  pin: VersionPin
  readme: string | null
  terminal: AnsiSegment[]
  desktopPng: Uint8Array | null
  desktopImageUrl?: string | null
  themes: {
    terminal: number
    desktop: number
    versionNumber: number
    newestVersionNumber: number
    liveVersionNumber: number | null
    changed: ChangedTheme[]
  }
}

export type PngWriter = (fileName: string, png: Uint8Array) => string

export const writeTmpPng: PngWriter = (fileName, png) => {
  const path = join(tmpdir(), fileName)
  writeFileSync(path, png)
  return path
}

const README_MAX_LINES = 60
const README_MAX_CHARS = 4000

function readmeLines(pin: VersionPin, readme: string | null): string[] {
  if (readme === null) return ['This mod has no README.']
  const excerpt = readme
    .slice(0, README_MAX_CHARS)
    .split('\n')
    .slice(0, README_MAX_LINES)
    .join('\n')
  const fenced = fenceUntrusted(pin, excerpt)
  return [
    ...fenced.warning.split('\n'),
    ...fenced.block.split('\n'),
    ...(excerpt.length < readme.length ? ['(README cut)'] : []),
  ]
}

function terminalLines(segments: AnsiSegment[]): string[] {
  if (segments.length === 0) return ['terminal preview: draws nothing in the terminal']
  const rows = segments
    .map((segment) => segment.text)
    .join('')
    .split('\n')
  return ['terminal preview:', ...rows.map((row) => `  ${row}`)]
}

function desktopLine(
  { pin, desktopPng, desktopImageUrl }: PreviewReview,
  writePng: PngWriter,
): string {
  if (desktopPng) {
    const name = `${pin.slug.replace(/[^a-z0-9-]/gi, '_')}-${pin.commitSha.slice(0, 12)}-desktop.png`
    return `Claude Desktop shot: ${writePng(name, desktopPng)}`
  }
  if (desktopImageUrl) return `Claude Desktop shot: ${desktopImageUrl}`
  return 'Claude Desktop: draws nothing in Claude Desktop'
}

const counted = (count: number, kind: string) =>
  count === 0 ? [] : [`${count} ${kind} ${count === 1 ? 'theme' : 'themes'}`]

const themeWhere = (theme: ChangedTheme) =>
  theme.kind === 'terminal' ? `themes/${theme.key}.json` : `Desktop theme ${theme.key}`

function changedThemeLines({ changed, liveVersionNumber }: PreviewReview['themes']): string[] {
  return changed.map(
    (theme) =>
      `WARN theme-${theme.change}: "${theme.name}" (${themeWhere(theme)}) ${theme.change === 'new' ? 'is new' : 'changed'} since the live version v${liveVersionNumber}. Read it on /admin before --apply.`,
  )
}

function themesLines({ pin, themes: themeInfo }: PreviewReview): string[] {
  const { versionNumber: v, newestVersionNumber: newest } = themeInfo
  const kinds = [
    ...counted(themeInfo.terminal, 'terminal'),
    ...counted(themeInfo.desktop, 'Desktop'),
  ]
  if (kinds.length === 0) return []
  return [
    `themes: ${kinds.join(' and ')} in v${v} at ${pin.commitSha}. Read each theme's preview beside its exact file or switch steps on /admin, under "Curated theme plugins", before --apply.`,
    ...(v < newest
      ? [
          `WARN themes-not-newest: v${v} is not this plugin's newest version (v${newest}), and /admin shows only the newest version's themes. Read v${v}'s theme files at ${pin.commitSha} before --apply.`,
        ]
      : []),
    ...changedThemeLines(themeInfo),
  ]
}

export function previewReviewLines(review: PreviewReview, writePng: PngWriter): string[] {
  return [
    `review ${review.pin.slug} at ${review.pin.commitSha}: does each preview show what the README says the mod draws?`,
    ...readmeLines(review.pin, review.readme),
    ...terminalLines(review.terminal),
    desktopLine(review, writePng),
    ...themesLines(review),
  ]
}

export async function storedPreviews(
  db: AppDb,
  versionId: string,
): Promise<
  Pick<PreviewReview, 'terminal' | 'desktopPng' | 'desktopImageUrl'> & {
    themes: Omit<PreviewReview['themes'], 'liveVersionNumber' | 'changed'>
  }
> {
  const [row] = await db
    .select({
      segments: terminalPreview.segments,
      imageKey: desktopPreviewTable.imageKey,
      terminalThemes: sql<number>`(select count(*) from ${themes} where ${themes.listingVersionId} = ${listingVersions.id} and ${themes.kind} = 'terminal')::int`,
      desktopThemes: sql<number>`(select count(*) from ${themes} where ${themes.listingVersionId} = ${listingVersions.id} and ${themes.kind} = 'desktop')::int`,
      versionNumber: listingVersions.versionNumber,
      newestVersionNumber: sql<number>`(select max(newest.version_number) from ${listingVersions} newest where newest.listing_id = ${listingVersions.listingId})::int`,
    })
    .from(listingVersions)
    .leftJoin(terminalPreview, terminalPreviewJoin)
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .where(eq(listingVersions.id, versionId))
  const desktopPng = row?.imageKey ? await fetchPreviewPng(row.imageKey) : null
  return {
    terminal: row?.segments ?? [],
    desktopPng,
    desktopImageUrl: row?.imageKey ? previewImageUrl(row.imageKey) : null,
    themes: {
      terminal: row?.terminalThemes ?? 0,
      desktop: row?.desktopThemes ?? 0,
      versionNumber: row?.versionNumber ?? 0,
      newestVersionNumber: row?.newestVersionNumber ?? 0,
    },
  }
}
