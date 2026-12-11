import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/db'
import { listings, listingVersions, renderJobs, submissions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { withHttpStatus } from '@/lib/http.server'
import { getPreviews } from '@/render/store'
import type { RenderedPreview } from '@/render/types'
import { assertAdmin } from './admin'
import { getCuratedThemeRows } from './curated-theme-queue'
import { getModReviewRows } from './mod-queue'

export interface LiveVersion {
  title: string
  description: string
  interpreter: string
  source: string
  networkHosts: string[]
}

export async function getLiveVersions(
  database: AppDb,
  ids: string[],
): Promise<Map<string, LiveVersion>> {
  if (ids.length === 0) return new Map()
  const rows = await database
    .select({
      id: listingVersions.id,
      title: listingVersions.title,
      description: listingVersions.description,
      interpreter: listingVersions.interpreter,
      source: listingVersions.source,
      networkHosts: listingVersions.networkHosts,
    })
    .from(listingVersions)
    .where(inArray(listingVersions.id, ids))
  return new Map(
    rows.map(({ id, interpreter, source, networkHosts, ...rest }) => [
      id,
      {
        ...rest,
        interpreter: interpreter ?? 'bash',
        source: source ?? '',
        networkHosts: networkHosts ?? [],
      },
    ]),
  )
}

export interface DashboardRow {
  config: {
    id: string
    slug: string
    status: string
    authorId: string
    author: { name: string; username: string | null; image: string | null } | null
    copyCount: number
    createdAt: Date
  }
  version: {
    id: string
    versionNumber: number
    title: string
    description: string
    interpreter: string
    source: string
    contentSha256: string
    status: string
    createdAt: Date
    networkHosts: string[]
    readsClaudeToken: boolean
    rejectionReason: string | null
  }
  renderJob: {
    status: string
    attempts: number
    error: string | null
    createdAt: Date
    finishedAt: Date | null
  }
  previews: RenderedPreview[]
  live?: LiveVersion
}

const RENDER_STATUS_ORDER = sql`case ${renderJobs.status}
  when 'failed' then 0
  when 'running' then 1
  when 'queued' then 2
  else 3 end`

export type RawRow = {
  config: typeof listings.$inferSelect
  version: typeof listingVersions.$inferSelect
  submission: typeof submissions.$inferSelect
  job: Pick<
    typeof renderJobs.$inferSelect,
    'status' | 'attempts' | 'error' | 'createdAt' | 'finishedAt'
  >
  author: typeof user.$inferSelect | null
}

export async function mapRow(database: AppDb, r: RawRow): Promise<DashboardRow> {
  const sha = r.version.contentSha256 ?? ''
  return {
    config: {
      id: r.config.id,
      slug: r.config.slug,
      status: r.config.status,
      authorId: r.config.authorId ?? '',
      author: r.author
        ? {
            name: r.author.name,
            username: r.author.username ?? null,
            image: r.author.image ?? null,
          }
        : null,
      copyCount: r.config.copyCount,
      createdAt: r.config.createdAt,
    },
    version: {
      id: r.version.id,
      versionNumber: r.version.versionNumber,
      title: r.version.title,
      description: r.version.description,
      interpreter: r.version.interpreter ?? 'bash',
      source: r.version.source ?? '',
      contentSha256: sha,
      status: r.submission.status,
      createdAt: r.version.createdAt,
      networkHosts: r.version.networkHosts ?? [],
      readsClaudeToken: r.version.readsClaudeToken ?? false,
      rejectionReason: r.submission.rejectionReason,
    },
    renderJob: {
      status: r.job.status,
      attempts: r.job.attempts,
      error: r.job.error,
      createdAt: r.job.createdAt,
      finishedAt: r.job.finishedAt,
    },
    previews: sha ? await getPreviews(database, sha) : [],
  }
}

export async function getDashboardRows(database: AppDb): Promise<DashboardRow[]> {
  const pendingRows = await database
    .select({
      config: listings,
      version: listingVersions,
      submission: submissions,
      job: renderJobs,
      author: user,
    })
    .from(listingVersions)
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .innerJoin(renderJobs, eq(renderJobs.versionId, listingVersions.id))
    .leftJoin(user, eq(user.id, listings.authorId))
    .where(and(eq(submissions.kind, 'status_line'), eq(submissions.status, 'pending')))
    .orderBy(RENDER_STATUS_ORDER, desc(listingVersions.createdAt))
    .limit(50)
  const out: DashboardRow[] = []
  const seen = new Set<string>()
  const liveVersions = await getLiveVersions(
    database,
    pendingRows.flatMap((r) => liveVersionIdOf(r) ?? []),
  )
  for (const r of pendingRows) {
    if (seen.has(r.version.id)) continue
    seen.add(r.version.id)
    const row = await mapRow(database, r)
    const liveId = liveVersionIdOf(r)
    const live = liveId === undefined ? undefined : liveVersions.get(liveId)
    out.push(live ? { ...row, live } : row)
  }
  return out
}

function liveVersionIdOf(r: RawRow): string | undefined {
  const liveId = r.config.currentVersionId
  return r.submission.status === 'pending' && liveId !== null && liveId !== r.version.id
    ? liveId
    : undefined
}

export interface DashboardUser {
  name: string
  username: string | null
  image: string | null
  role: string | null
}

export const getAdminDashboard = createServerFn({ method: 'GET' }).handler(() =>
  withHttpStatus(async () => {
    const admin = await assertAdmin(getRequestHeaders())
    const [rows, mods, curated] = await Promise.all([
      getDashboardRows(db),
      getModReviewRows(db),
      getCuratedThemeRows(db),
    ])
    const adminUser: DashboardUser = {
      name: admin.name,
      username: admin.username,
      image: admin.image,
      role: admin.role,
    }
    return { user: adminUser, rows, mods, curated }
  }),
)
