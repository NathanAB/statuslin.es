import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import {
  listings,
  listingVersions,
  type ModFootprint,
  type ModStatus,
  submissions,
  user,
} from '@/db/schema'
import type { AppDb } from '@/db/types'
import { previewImageUrl } from '@/lib/site'
import { publishGuards } from '@/mods/publish'
import {
  desktopPreviewJoin,
  desktopPreviewTable,
  terminalPreview,
  terminalPreviewJoin,
  versionIsRendered,
} from '@/mods/queries'
import type { AnsiSegment } from '@/render/types'
import { getReviewThemes, type ReviewTheme } from './theme-review'

export interface ModReviewVersion {
  id: string
  versionNumber: number
  repoUrl: string
  path: string
  commitSha: string
  pluginVersion: string | null
  license: string | null
  footprint: ModFootprint
}

export interface ModReviewRow {
  mod: {
    id: string
    slug: string
    pluginName: string
    title: string
    description: string
    status: ModStatus
    authorGithub: string
  }
  version: ModReviewVersion & {
    status: string
    createdAt: Date
    rejectionReason: string | null
  }
  submitter: { name: string; username: string | null; image: string | null } | null
  rendered: boolean
  preview: AnsiSegment[] | null
  desktop: { kind: 'shot'; src: string; width: number; height: number } | { kind: 'nothing' } | null
  live?: ModReviewVersion
  warnings: string[]
  themes: ReviewTheme[]
}

const versionColumns = {
  id: listingVersions.id,
  versionNumber: listingVersions.versionNumber,
  repoUrl: listingVersions.repoUrl,
  path: listingVersions.path,
  commitSha: listingVersions.commitSha,
  pluginVersion: listingVersions.pluginVersion,
  license: listingVersions.license,
  footprint: listingVersions.footprint,
}

type DesktopColumns = {
  kind: 'shot' | 'nothing' | null
  imageKey: string | null
  width: number | null
  height: number | null
}

function desktopFor(desktop: DesktopColumns | null): ModReviewRow['desktop'] {
  if (desktop?.kind === 'nothing') return { kind: 'nothing' }
  if (desktop?.kind !== 'shot' || !desktop.imageKey || !desktop.width || !desktop.height) {
    return null
  }
  return {
    kind: 'shot',
    src: previewImageUrl(desktop.imageKey),
    width: desktop.width,
    height: desktop.height,
  }
}

function toReviewVersion(row: {
  id: string
  versionNumber: number
  repoUrl: string | null
  path: string | null
  commitSha: string | null
  pluginVersion: string | null
  license: string | null
  footprint: ModFootprint | null
}): ModReviewVersion {
  return {
    id: row.id,
    versionNumber: row.versionNumber,
    repoUrl: row.repoUrl ?? '',
    path: row.path ?? '',
    commitSha: row.commitSha ?? '',
    pluginVersion: row.pluginVersion,
    license: row.license,
    footprint: row.footprint ?? { events: [], calls: [] },
  }
}

function updateWarnings(
  row: { mod: ModReviewRow['mod']; version: ModReviewVersion; rendered: boolean },
  live: ModReviewVersion,
): string[] {
  const guards = publishGuards({
    slug: row.mod.slug,
    modStatus: row.mod.status,
    description: row.mod.description,
    target: { ...row.version, rendered: row.rendered },
    current: { ...live, rendered: true },
    onDefaultBranch: true,
    filesChanged: null,
    comparedToLive: null,
  })
  return guards.filter((guard) => guard.level === 'warn').map((guard) => guard.message)
}

export async function getModReviewRows(database: AppDb): Promise<ModReviewRow[]> {
  const rows = await database
    .select({
      mod: {
        id: listings.id,
        slug: listings.slug,
        pluginName: listings.pluginName,
        title: listings.title,
        description: listings.description,
        status: listings.status,
        authorGithub: listings.authorGithub,
        currentVersionId: listings.currentVersionId,
      },
      version: {
        ...versionColumns,
        status: submissions.status,
        createdAt: submissions.createdAt,
        rejectionReason: submissions.rejectionReason,
      },
      submitter: { name: user.name, username: user.username, image: user.image },
      rendered: sql<boolean>`${versionIsRendered}`,
      preview: terminalPreview.segments,
      desktop: {
        kind: desktopPreviewTable.desktopKind,
        imageKey: desktopPreviewTable.imageKey,
        width: desktopPreviewTable.width,
        height: desktopPreviewTable.height,
      },
    })
    .from(submissions)
    .innerJoin(listingVersions, eq(listingVersions.id, submissions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .leftJoin(user, eq(user.id, submissions.submittedBy))
    .leftJoin(terminalPreview, terminalPreviewJoin)
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .where(and(eq(submissions.kind, 'mod'), eq(submissions.status, 'pending')))
    .orderBy(desc(submissions.createdAt))
    .limit(50)
  const liveIds = rows.flatMap(({ mod, version }) =>
    mod.status === 'published' && mod.currentVersionId && mod.currentVersionId !== version.id
      ? [mod.currentVersionId]
      : [],
  )
  const liveRows =
    liveIds.length > 0
      ? await database
          .select(versionColumns)
          .from(listingVersions)
          .where(inArray(listingVersions.id, liveIds))
      : []
  const liveById = new Map(liveRows.map((version) => [version.id, toReviewVersion(version)]))
  const reviewed = rows.map((row) => ({
    row,
    live:
      row.version.status === 'pending' && row.mod.currentVersionId
        ? liveById.get(row.mod.currentVersionId)
        : undefined,
  }))
  const themes = await getReviewThemes(
    database,
    reviewed.map(({ row, live }) => ({ id: row.version.id, liveId: live?.id ?? null })),
  )
  return reviewed.map(
    ({
      row: {
        mod: { currentVersionId: _current, ...modRaw },
        version: versionRaw,
        desktop,
        ...rest
      },
      live,
    }) => {
      const mod = { ...modRaw, pluginName: modRaw.pluginName ?? modRaw.slug }
      const version = {
        ...toReviewVersion(versionRaw),
        status: versionRaw.status,
        createdAt: versionRaw.createdAt,
        rejectionReason: versionRaw.rejectionReason,
      }
      return {
        ...rest,
        mod,
        version,
        desktop: desktopFor(desktop),
        ...(live ? { live } : {}),
        warnings: live ? updateWarnings({ mod, version, rendered: rest.rendered }, live) : [],
        themes: themes.get(version.id) ?? [],
      }
    },
  )
}
