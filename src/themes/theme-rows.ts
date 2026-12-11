import { and, asc, eq, isNotNull, or, type SQL, sql } from 'drizzle-orm'
import { listings, listingVersions, themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { previewImageUrl } from '@/lib/site'
import { versionIsThemeOnly } from '@/mods/queries'
import { compactSegments } from '@/render/compact-segments'

/** Every recorded theme of a published mod's live version. */
export function listedThemes<Extra extends Record<string, SQL | SQL.Aliased>>(
  db: AppDb,
  extra: Extra,
  where?: SQL,
) {
  return db
    .select({
      ...extra,
      id: themes.id,
      key: themes.key,
      kind: themes.kind,
      name: themes.name,
      window: themes.window,
      usesTerminalColors: themes.usesTerminalColors,
      switchSteps: themes.switchSteps,
      segments: themes.terminalSegments,
      shot: {
        imageKey: themes.imageKey,
        width: themes.width,
        height: themes.height,
        cardImageKey: themes.cardImageKey,
        cardWidth: themes.cardWidth,
        cardHeight: themes.cardHeight,
      },
      plugin: {
        id: listings.id,
        slug: listings.slug,
        title: listings.title,
        authorGithub: listings.authorGithub,
      },
      themeOnly: versionIsThemeOnly,
      footprint: listingVersions.footprint,
    })
    .from(themes)
    .innerJoin(listingVersions, eq(listingVersions.id, themes.listingVersionId))
    .innerJoin(
      listings,
      and(
        eq(listings.currentVersionId, listingVersions.id),
        eq(listings.kind, 'mod'),
        eq(listings.status, 'published'),
      ),
    )
    .where(
      and(
        or(
          and(eq(themes.kind, 'terminal'), isNotNull(themes.terminalSegments)),
          and(eq(themes.kind, 'desktop'), isNotNull(themes.imageKey)),
        ),
        where,
      ),
    )
    .$dynamic()
}

/** Themes by name, whatever its case. */
export const byName = [asc(sql`lower(${themes.name})`), asc(themes.key)]

export type ThemeRow = Awaited<ReturnType<typeof listedThemes<Record<never, SQL>>>>[number]

export function toLook({ id, key, name, window, segments, shot, ...row }: ThemeRow) {
  const base = { id, key, name, window }
  if (row.kind === 'terminal') {
    return {
      ...base,
      kind: row.kind,
      preview: compactSegments(segments ?? []),
      usesTerminalColors: row.usesTerminalColors,
    }
  }
  if (
    !shot.imageKey ||
    !shot.width ||
    !shot.height ||
    !shot.cardImageKey ||
    !shot.cardWidth ||
    !shot.cardHeight
  ) {
    throw new Error(`Desktop theme ${id} was listed without its shot`)
  }
  return {
    ...base,
    kind: row.kind,
    preview: {
      shot: { src: previewImageUrl(shot.imageKey), width: shot.width, height: shot.height },
      card: {
        src: previewImageUrl(shot.cardImageKey),
        width: shot.cardWidth,
        height: shot.cardHeight,
      },
    },
  }
}
