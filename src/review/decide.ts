import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { listings, listingVersions, renderJobs, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'
import { withHttpStatus } from '@/lib/http.server'
import { getPostHogClient } from '@/lib/posthog-server'
import { isCutOff, rerenderStatus, STALE_RUNNING_JOB_MS } from '@/render/job-state'
import { triggerRenderDrain } from '@/server/render-drain'
import { assertAdmin } from './admin'
import { decisionEvent, type ReviewedItem } from './decision-event'
import { approveAndEmailVersion, rejectAndEmailVersion } from './delivery'

export {
  approveAndEmailVersion,
  approveVersion,
  type EmailDeliveryResult,
  REJECTION_REASON_MAX,
  rejectAndEmailVersion,
  rejectVersion,
} from './delivery'

export async function setReadsClaudeToken(
  database: AppDb,
  versionId: string,
  value: boolean,
  reviewerId: string,
): Promise<void> {
  await database.transaction(async (tx) => {
    const [row] = await tx
      .update(listingVersions)
      .set({ readsClaudeToken: value })
      .where(and(eq(listingVersions.id, versionId), eq(listingVersions.kind, 'status_line')))
      .returning({ id: listingVersions.id })
    if (!row) throw new HttpError(404, 'version not found')
    const [reviewed] = await tx
      .update(submissions)
      .set({ reviewedBy: reviewerId, reviewedAt: new Date() })
      .where(and(eq(submissions.id, versionId), eq(submissions.status, 'pending')))
      .returning({ id: submissions.id })
    if (!reviewed) throw new HttpError(409, 'version not in a reviewable (pending) state')
  })
}

export async function findReviewedItem(
  database: AppDb,
  versionId: string,
): Promise<ReviewedItem | undefined> {
  const [row] = await database
    .select({
      kind: listings.kind,
      id: listings.id,
      slug: listings.slug,
    })
    .from(submissions)
    .innerJoin(listingVersions, eq(listingVersions.id, submissions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .where(eq(submissions.id, versionId))
  if (!row) return undefined
  return row.kind === 'status_line'
    ? { kind: 'status_line', configId: row.id, slug: row.slug }
    : { kind: 'mod', modId: row.id, slug: row.slug }
}

export async function requeueRenderJob(database: AppDb, versionId: string): Promise<void> {
  const reset = { error: null, attempts: 0, finishedAt: null }
  const forVersion = eq(renderJobs.versionId, versionId)
  const [failed] = await database
    .update(renderJobs)
    .set({ ...reset, status: 'queued' })
    .where(and(forVersion, eq(renderJobs.status, 'failed')))
    .returning({ id: renderJobs.id })
  if (failed) return
  const [queued] = await database
    .select({ id: renderJobs.id })
    .from(renderJobs)
    .where(and(forVersion, eq(renderJobs.status, 'queued')))
  if (queued) return
  const [version] = await database
    .select({ networkHosts: listingVersions.networkHosts })
    .from(listingVersions)
    .where(eq(listingVersions.id, versionId))
  const [cutOff] = await database
    .update(renderJobs)
    .set({ ...reset, status: rerenderStatus(version?.networkHosts ?? null) })
    .where(and(forVersion, isCutOff()))
    .returning({ id: renderJobs.id })
  if (!cutOff) {
    throw new HttpError(
      409,
      `no re-queueable render job for that version (must be failed, queued, or running for over ${STALE_RUNNING_JOB_MS / 60_000} minutes)`,
    )
  }
}

export async function runNetworkPreview(database: AppDb, versionId: string): Promise<void> {
  const [job] = await database
    .update(renderJobs)
    .set({ status: 'queued', error: null, attempts: 0, finishedAt: null })
    .where(and(eq(renderJobs.versionId, versionId), eq(renderJobs.status, 'held')))
    .returning()
  if (!job) throw new HttpError(409, 'no held render job for that version')
}

export const approveVersionFn = createServerFn({ method: 'POST' })
  .validator((d: { versionId: string }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      const admin = await assertAdmin(getRequestHeaders())
      const reviewed = await findReviewedItem(db, data.versionId)
      const result = await approveAndEmailVersion(db, data.versionId, admin.id)
      getPostHogClient()?.capture(
        decisionEvent({
          adminId: admin.id,
          decision: 'approved',
          versionId: data.versionId,
          reviewed,
        }),
      )
      return result
    }),
  )

export const rejectVersionFn = createServerFn({ method: 'POST' })
  .validator((d: { versionId: string; reason?: string }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      const admin = await assertAdmin(getRequestHeaders())
      const reviewed = await findReviewedItem(db, data.versionId)
      const result = await rejectAndEmailVersion(db, data.versionId, admin.id, data.reason ?? '')
      getPostHogClient()?.capture(
        decisionEvent({
          adminId: admin.id,
          decision: 'rejected',
          versionId: data.versionId,
          reviewed,
        }),
      )
      return result
    }),
  )

export const setReadsClaudeTokenFn = createServerFn({ method: 'POST' })
  .validator((d: { versionId: string; value: boolean }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      const admin = await assertAdmin(getRequestHeaders())
      await setReadsClaudeToken(db, data.versionId, data.value, admin.id)
    }),
  )

export const requeueRenderJobFn = createServerFn({ method: 'POST' })
  .validator((d: { versionId: string }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      await assertAdmin(getRequestHeaders())
      await requeueRenderJob(db, data.versionId)
      triggerRenderDrain()
    }),
  )

export const runNetworkPreviewFn = createServerFn({ method: 'POST' })
  .validator((d: { versionId: string }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      await assertAdmin(getRequestHeaders())
      await runNetworkPreview(db, data.versionId)
      triggerRenderDrain()
    }),
  )
