import { and, asc, eq, exists, isNull, max, ne, not, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { listings, listingVersions, type ModStatus, submissions, themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { versionIsRendered } from '@/mods/queries'
import { getReviewThemes, type ReviewTheme } from './theme-review'

export interface CuratedThemeRow {
  mod: { slug: string; title: string; authorGithub: string; status: ModStatus }
  version: { id: string; versionNumber: number; repoUrl: string; path: string; commitSha: string }
  rendered: boolean
  themes: ReviewTheme[]
}

const otherVersion = alias(listingVersions, 'other_version')

export async function getCuratedThemeRows(database: AppDb): Promise<CuratedThemeRow[]> {
  const newest = database
    .select({ value: max(otherVersion.versionNumber) })
    .from(otherVersion)
    .where(eq(otherVersion.listingId, listings.id))
  const rows = await database
    .select({
      mod: {
        slug: listings.slug,
        title: listings.title,
        authorGithub: listings.authorGithub,
        status: listings.status,
      },
      currentVersionId: listings.currentVersionId,
      version: {
        id: listingVersions.id,
        versionNumber: listingVersions.versionNumber,
        repoUrl: listingVersions.repoUrl,
        path: listingVersions.path,
        commitSha: listingVersions.commitSha,
      },
      rendered: sql<boolean>`${versionIsRendered}`,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.listingId, listings.id))
    .where(
      and(
        eq(listings.kind, 'mod'),
        eq(listingVersions.versionNumber, newest),
        or(
          eq(listings.status, 'draft'),
          and(
            eq(listings.status, 'published'),
            or(
              isNull(listings.currentVersionId),
              ne(listings.currentVersionId, listingVersions.id),
            ),
          ),
        ),
        exists(
          database
            .select({ id: themes.id })
            .from(themes)
            .where(eq(themes.listingVersionId, listingVersions.id)),
        ),
        not(
          exists(
            database
              .select({ id: submissions.id })
              .from(submissions)
              .innerJoin(otherVersion, eq(otherVersion.id, submissions.id))
              .where(eq(otherVersion.listingId, listings.id)),
          ),
        ),
      ),
    )
    .orderBy(asc(listings.slug))
  const liveId = ({ mod, currentVersionId }: (typeof rows)[number]) =>
    mod.status === 'published' ? currentVersionId : null
  const reviewThemes = await getReviewThemes(
    database,
    rows.map((row) => ({ id: row.version.id, liveId: liveId(row) })),
  )
  return rows.map(({ currentVersionId: _current, version, ...row }) => ({
    ...row,
    version: {
      id: version.id,
      versionNumber: version.versionNumber,
      repoUrl: version.repoUrl ?? '',
      path: version.path ?? '',
      commitSha: version.commitSha ?? '',
    },
    themes: reviewThemes.get(version.id) ?? [],
  }))
}
