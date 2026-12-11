import { asc, inArray, sql } from 'drizzle-orm'
import { themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { previewImageUrl } from '@/lib/site'
import type { AnsiSegment } from '@/render/types'
import type { ThemeWindow } from '@/themes/theme'
import type { DesktopShotImage } from '@/ui/desktop-shot'

export type ThemeChange = 'new' | 'changed'

interface ReviewThemeBase {
  id: string
  key: string
  name: string
  window: ThemeWindow
  change: ThemeChange | null
}

export type ReviewTheme =
  | (ReviewThemeBase & {
      kind: 'terminal'
      source: string
      preview: AnsiSegment[] | null
      usesTerminalColors: boolean
    })
  | (ReviewThemeBase & {
      kind: 'desktop'
      switchSteps: string[]
      preview: DesktopShotImage | null
    })

function reviewThemeRows(database: AppDb, versionIds: string[]) {
  return database
    .select({
      versionId: themes.listingVersionId,
      id: themes.id,
      kind: themes.kind,
      key: themes.key,
      name: themes.name,
      window: themes.window,
      usesTerminalColors: themes.usesTerminalColors,
      source: themes.source,
      switchSteps: themes.switchSteps,
      segments: themes.terminalSegments,
      imageKey: themes.imageKey,
      width: themes.width,
      height: themes.height,
    })
    .from(themes)
    .where(inArray(themes.listingVersionId, versionIds))
    .orderBy(asc(sql`lower(${themes.name})`), asc(themes.key))
}

type ReviewRow = Omit<Awaited<ReturnType<typeof reviewThemeRows>>[number], 'versionId'>

function toReviewTheme({
  source,
  switchSteps,
  segments,
  imageKey,
  width,
  height,
  usesTerminalColors,
  ...theme
}: ReviewRow): ReviewTheme {
  if (theme.kind === 'terminal') {
    return {
      ...theme,
      kind: theme.kind,
      source: source ?? '',
      preview: segments,
      usesTerminalColors,
      change: null,
    }
  }
  return {
    ...theme,
    kind: theme.kind,
    switchSteps: switchSteps ?? [],
    preview: imageKey && width && height ? { src: previewImageUrl(imageKey), width, height } : null,
    change: null,
  }
}

function themeContent(theme: ReviewTheme): string {
  const { kind, name, window } = theme
  const what = theme.kind === 'terminal' ? theme.source : theme.switchSteps
  return JSON.stringify([kind, name, window, what])
}

function markChanges(items: ReviewTheme[], live: ReviewTheme[] | undefined): ReviewTheme[] {
  if (live === undefined) return items
  const liveContent = new Map(live.map((theme) => [theme.key, themeContent(theme)]))
  return items.map((theme) => {
    const before = liveContent.get(theme.key)
    const change = before === undefined ? 'new' : before === themeContent(theme) ? null : 'changed'
    return { ...theme, change }
  })
}

export async function getReviewThemes(
  database: AppDb,
  versions: { id: string; liveId: string | null }[],
): Promise<Map<string, ReviewTheme[]>> {
  const byVersion = new Map<string, ReviewTheme[]>()
  if (versions.length === 0) return byVersion
  const ids = versions.flatMap(({ id, liveId }) => (liveId === null ? [id] : [id, liveId]))
  for (const { versionId, ...theme } of await reviewThemeRows(database, [...new Set(ids)])) {
    byVersion.set(versionId, [...(byVersion.get(versionId) ?? []), toReviewTheme(theme)])
  }
  return new Map(
    versions.map(({ id, liveId }) => [
      id,
      markChanges(
        byVersion.get(id) ?? [],
        liveId === null ? undefined : (byVersion.get(liveId) ?? []),
      ),
    ]),
  )
}
