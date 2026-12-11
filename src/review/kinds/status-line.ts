import { and, desc, eq, lt } from 'drizzle-orm'
import { listings, listingVersions, renderJobs, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { computeAllTags } from '@/lib/derived-tags'
import { HttpError } from '@/lib/http'
import type { ReviewedChange } from '../review-email'
import type { ApprovalContext, RejectionContext, ReviewKind } from './kind'

const NOUN = 'status line'
const NOT_PENDING = 'version not in a reviewable (pending) state'

async function publish(tx: AppDb, versionId: string, reviewedAt: Date): Promise<void> {
  const [target] = await tx
    .select({ listingId: listingVersions.listingId })
    .from(listingVersions)
    .where(and(eq(listingVersions.id, versionId), eq(listingVersions.kind, 'status_line')))
  if (!target) throw new HttpError(409, NOT_PENDING)
  const [cfg] = await tx
    .select({
      tags: listings.tags,
      status: listings.status,
      currentVersionId: listings.currentVersionId,
    })
    .from(listings)
    .where(eq(listings.id, target.listingId))
    .for('update')
  if (!cfg) throw new HttpError(409, 'config not found')
  const [ver] = await tx
    .select()
    .from(listingVersions)
    .where(eq(listingVersions.id, versionId))
    .for('update')
  if (!ver?.interpreter) throw new HttpError(409, NOT_PENDING)
  const allTags = computeAllTags({
    curatedTags: cfg.tags,
    interpreter: ver.interpreter,
    networkHosts: ver.networkHosts ?? [],
    readsClaudeToken: ver.readsClaudeToken ?? false,
  })
  const firstPublish =
    cfg.status === 'draft' && cfg.currentVersionId === null
      ? { status: 'published' as const, firstPublishedAt: reviewedAt }
      : {}
  await tx
    .update(listings)
    .set({
      currentVersionId: ver.id,
      title: ver.title,
      description: ver.description,
      allTags,
      ...firstPublish,
    })
    .where(eq(listings.id, ver.listingId))
}

async function approvedChange(
  database: AppDb,
  listingId: string,
  versionNumber: number,
): Promise<ReviewedChange> {
  const [earlier] = await database
    .select({ id: listingVersions.id })
    .from(listingVersions)
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(
      and(
        eq(listingVersions.listingId, listingId),
        eq(submissions.status, 'approved'),
        lt(listingVersions.versionNumber, versionNumber),
      ),
    )
    .limit(1)
  return earlier ? 'update' : 'submission'
}

async function currentRejection(
  database: AppDb,
  row: { configId: string; configStatus: string; currentVersionId: string | null; title: string },
  versionId: string,
): Promise<{ kind: ReviewedChange; title: string } | null> {
  const [latest] = await database
    .select({ id: listingVersions.id })
    .from(listingVersions)
    .where(eq(listingVersions.listingId, row.configId))
    .orderBy(desc(listingVersions.versionNumber))
    .limit(1)
  if (latest?.id !== versionId) return null
  if (row.configStatus === 'draft' && row.currentVersionId === null) {
    return { kind: 'submission', title: row.title }
  }
  if (row.configStatus !== 'published' || row.currentVersionId === null) return null
  const [live] = await database
    .select({ title: listingVersions.title })
    .from(listingVersions)
    .where(eq(listingVersions.id, row.currentVersionId))
  return live ? { kind: 'update', title: live.title } : null
}

async function versionConfig(database: AppDb, versionId: string) {
  const [row] = await database
    .select({
      configId: listings.id,
      configStatus: listings.status,
      currentVersionId: listings.currentVersionId,
      slug: listings.slug,
      title: listingVersions.title,
      versionNumber: listingVersions.versionNumber,
    })
    .from(listingVersions)
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .where(and(eq(listingVersions.id, versionId), eq(listings.kind, 'status_line')))
  return row
}

export const statusLineReview: ReviewKind = {
  async prepareApproval(database, versionId) {
    const [job] = await database
      .select({ status: renderJobs.status })
      .from(renderJobs)
      .where(eq(renderJobs.versionId, versionId))
    if (job?.status !== 'done') throw new HttpError(409, 'version not rendered')
    return (tx, reviewedAt) => publish(tx, versionId, reviewedAt)
  },

  async approvalContext(database, versionId): Promise<ApprovalContext> {
    const row = await versionConfig(database, versionId)
    if (!row) throw new HttpError(409, 'version is not an email-ready approval')
    return {
      noun: NOUN,
      title: row.title,
      change: await approvedChange(database, row.configId, row.versionNumber),
      pagePath: `/c/${encodeURIComponent(row.slug)}`,
      live: row.configStatus === 'published',
    }
  },

  async rejectionContext(database, versionId): Promise<RejectionContext | null> {
    const row = await versionConfig(database, versionId)
    if (!row) return null
    const rejection = await currentRejection(database, row, versionId)
    if (!rejection) return null
    const slug = encodeURIComponent(row.slug)
    return {
      noun: NOUN,
      title: rejection.title,
      change: rejection.kind,
      nextStepPath:
        rejection.kind === 'submission' ? `/submit?resubmit=${slug}` : `/submit?update=${slug}`,
    }
  },
}
