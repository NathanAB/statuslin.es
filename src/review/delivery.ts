import { and, eq } from 'drizzle-orm'
import { submissions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'
import { type SendApprovalEmail, sendApprovalEmail } from './approval-email'
import { reviewKind } from './kinds/kind'
import type { ModReviewGitHub } from './kinds/mod'
import { type SendRejectionEmail, sendRejectionEmail } from './rejection-email'

export const REJECTION_REASON_MAX = 2000
export type EmailDeliveryResult = 'sent' | 'failed' | 'unavailable'

/** Runs the kind's checks, then makes the version live and marks it approved in one transaction. */
export async function approveVersion(
  database: AppDb,
  versionId: string,
  reviewerId: string,
  github?: ModReviewGitHub,
): Promise<void> {
  const [submission] = await database
    .select({ kind: submissions.kind })
    .from(submissions)
    .where(eq(submissions.id, versionId))
  if (!submission) throw new HttpError(409, 'version not in a reviewable (pending) state')
  const publish = await reviewKind(submission.kind, github).prepareApproval(database, versionId)
  await database.transaction(async (tx) => {
    const reviewedAt = new Date()
    await publish(tx, reviewedAt)
    const [approved] = await tx
      .update(submissions)
      .set({ status: 'approved', reviewedBy: reviewerId, reviewedAt })
      .where(and(eq(submissions.id, versionId), eq(submissions.status, 'pending')))
      .returning({ id: submissions.id })
    if (!approved) throw new HttpError(409, 'version not in a reviewable (pending) state')
  })
}

export async function rejectVersion(
  database: AppDb,
  versionId: string,
  reviewerId: string,
  reason: string,
): Promise<void> {
  const trimmedReason = reason.trim()
  if (!trimmedReason || trimmedReason.length > REJECTION_REASON_MAX) {
    throw new HttpError(
      400,
      `rejection reason must be between 1 and ${REJECTION_REASON_MAX} characters`,
    )
  }
  const [rejected] = await database
    .update(submissions)
    .set({
      status: 'rejected',
      reviewedBy: reviewerId,
      reviewedAt: new Date(),
      rejectionReason: trimmedReason,
    })
    .where(and(eq(submissions.id, versionId), eq(submissions.status, 'pending')))
    .returning({ id: submissions.id })
  if (!rejected) throw new HttpError(409, 'version not in a reviewable (pending) state')
}

async function recordBestEffortSend(
  database: AppDb,
  versionId: string,
  attempt: () => Promise<unknown>,
): Promise<EmailDeliveryResult> {
  try {
    await attempt()
    await database
      .update(submissions)
      .set({ emailSentAt: new Date(), emailError: null })
      .where(eq(submissions.id, versionId))
    return 'sent'
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Email delivery failed'
    await database
      .update(submissions)
      .set({ emailError: message })
      .where(eq(submissions.id, versionId))
    return 'failed'
  }
}

async function submissionAuthor(database: AppDb, versionId: string) {
  const [row] = await database
    .select({
      kind: submissions.kind,
      status: submissions.status,
      reason: submissions.rejectionReason,
      authorName: user.name,
      authorEmail: user.email,
      emailVerified: user.emailVerified,
    })
    .from(submissions)
    .innerJoin(user, eq(user.id, submissions.submittedBy))
    .where(eq(submissions.id, versionId))
  return row ?? null
}

export async function approveAndEmailVersion(
  database: AppDb,
  versionId: string,
  reviewerId: string,
  send: SendApprovalEmail = sendApprovalEmail,
  github?: ModReviewGitHub,
): Promise<{ delivery: EmailDeliveryResult }> {
  await approveVersion(database, versionId, reviewerId, github)
  const row = await submissionAuthor(database, versionId)
  if (!row?.emailVerified) return { delivery: 'unavailable' }
  const approval = await reviewKind(row.kind).approvalContext(database, versionId)
  if (!approval.live) return { delivery: 'unavailable' }
  const delivery = await recordBestEffortSend(database, versionId, () =>
    send({
      versionId,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      title: approval.title,
      noun: approval.noun,
      pagePath: approval.pagePath,
      kind: approval.change,
    }),
  )
  return { delivery }
}

export async function rejectAndEmailVersion(
  database: AppDb,
  versionId: string,
  reviewerId: string,
  reason: string,
  send: SendRejectionEmail = sendRejectionEmail,
): Promise<{ delivery: EmailDeliveryResult }> {
  await rejectVersion(database, versionId, reviewerId, reason)
  const row = await submissionAuthor(database, versionId)
  if (!row?.emailVerified || !row.reason) return { delivery: 'unavailable' }
  const rejection = await reviewKind(row.kind).rejectionContext(database, versionId)
  if (!rejection) return { delivery: 'unavailable' }
  const trimmedReason = row.reason
  const delivery = await recordBestEffortSend(database, versionId, () =>
    send({
      versionId,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      title: rejection.title,
      reason: trimmedReason,
      noun: rejection.noun,
      nextStepPath: rejection.nextStepPath,
      kind: rejection.change,
    }),
  )
  return { delivery }
}
