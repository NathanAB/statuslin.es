import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '@/db'
import { listings, listingVersions, renderJobs, submissions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { auth } from '@/lib/auth'
import { HttpError } from '@/lib/http'
import { withHttpStatus } from '@/lib/http.server'
import { type DashboardRow, type DashboardUser, mapRow } from './queue'

export interface UpdateSummary {
  versionNumber: number
  status: string
  renderStatus: string
  rejectionReason: string | null
}

export type MySubmissionRow = DashboardRow & { update: UpdateSummary | null }

const joinedRow = {
  config: listings,
  version: listingVersions,
  submission: submissions,
  job: renderJobs,
  author: user,
}

export async function getMySubmissionRows(
  database: AppDb,
  userId: string,
): Promise<MySubmissionRow[]> {
  const latestRows = await database
    .selectDistinctOn([listingVersions.listingId], joinedRow)
    .from(listingVersions)
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .innerJoin(renderJobs, eq(renderJobs.versionId, listingVersions.id))
    .leftJoin(user, eq(user.id, listings.authorId))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.authorId, userId)))
    .orderBy(listingVersions.listingId, desc(listingVersions.versionNumber))
  latestRows.sort((a, b) => b.config.createdAt.getTime() - a.config.createdAt.getTime())
  const liveIds = latestRows.flatMap((r) =>
    r.config.currentVersionId && r.config.currentVersionId !== r.version.id
      ? [r.config.currentVersionId]
      : [],
  )
  const liveRows =
    liveIds.length > 0
      ? await database
          .select(joinedRow)
          .from(listingVersions)
          .innerJoin(submissions, eq(submissions.id, listingVersions.id))
          .innerJoin(listings, eq(listings.id, listingVersions.listingId))
          .leftJoin(renderJobs, eq(renderJobs.versionId, listingVersions.id))
          .leftJoin(user, eq(user.id, listings.authorId))
          .where(inArray(listingVersions.id, liveIds))
      : []
  const liveById = new Map(
    liveRows.map((r) => [
      r.version.id,
      {
        ...r,
        job: r.job ?? {
          status: 'done' as const,
          attempts: 0,
          error: null,
          createdAt: r.version.createdAt,
          finishedAt: null,
        },
      },
    ]),
  )
  const out: MySubmissionRow[] = []
  for (const latest of latestRows) {
    const liveRow = latest.config.currentVersionId
      ? liveById.get(latest.config.currentVersionId)
      : undefined
    const update =
      liveRow && latest.version.versionNumber > liveRow.version.versionNumber
        ? {
            versionNumber: latest.version.versionNumber,
            status: latest.submission.status,
            renderStatus: latest.job.status,
            rejectionReason: latest.submission.rejectionReason,
          }
        : null
    out.push({ ...(await mapRow(database, liveRow ?? latest)), update })
  }
  return out
}

export interface MyModRow {
  mod: { id: string; slug: string; title: string; status: string }
  latest: {
    versionNumber: number
    status: string
    rejectionReason: string | null
  }
  liveVersionNumber: number | null
}

export async function getMyModRows(database: AppDb, userId: string): Promise<MyModRow[]> {
  const live = alias(listingVersions, 'live')
  const rows = await database
    .selectDistinctOn([listings.id], {
      mod: {
        id: listings.id,
        slug: listings.slug,
        title: listings.title,
        status: listings.status,
        createdAt: listings.createdAt,
      },
      latest: {
        versionNumber: listingVersions.versionNumber,
        status: submissions.status,
        rejectionReason: submissions.rejectionReason,
      },
      liveVersionNumber: live.versionNumber,
    })
    .from(submissions)
    .innerJoin(listingVersions, eq(listingVersions.id, submissions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .leftJoin(live, and(eq(live.id, listings.currentVersionId), eq(listings.status, 'published')))
    .where(and(eq(submissions.kind, 'mod'), eq(submissions.submittedBy, userId)))
    .orderBy(listings.id, desc(listingVersions.versionNumber))
  rows.sort((a, b) => b.mod.createdAt.getTime() - a.mod.createdAt.getTime())
  return rows.map(({ mod: { createdAt: _createdAt, ...mod }, ...row }) => ({ ...row, mod }))
}

export const getMySubmissions = createServerFn({ method: 'GET' }).handler(() =>
  withHttpStatus(async () => {
    const session = await auth.api.getSession({ headers: getRequestHeaders() })
    if (!session?.user) throw new HttpError(401, 'sign in required')
    const u = session.user as {
      id: string
      name: string
      username?: string | null
      image?: string | null
      role?: string | null
    }
    const [rows, mods] = await Promise.all([getMySubmissionRows(db, u.id), getMyModRows(db, u.id)])
    const currentUser: DashboardUser = {
      name: u.name,
      username: u.username ?? null,
      image: u.image ?? null,
      role: u.role ?? null,
    }
    return { user: currentUser, rows, mods }
  }),
)
