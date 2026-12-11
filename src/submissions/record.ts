import { and, count, eq, gt, inArray } from 'drizzle-orm'
import { type SubmissionKind, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'

export const SUBMISSION_RATE_LIMIT = 3 // max submissions per submitter per rate window
const RATE_WINDOW_MS = 60 * 60 * 1000 // 1 hour in milliseconds

export async function assertUnderRateLimit(database: AppDb, submittedBy: string): Promise<void> {
  const windowStart = new Date(Date.now() - RATE_WINDOW_MS)
  const [recent] = await database
    .select({ count: count() })
    .from(submissions)
    .where(and(eq(submissions.submittedBy, submittedBy), gt(submissions.createdAt, windowStart)))
  if ((recent?.count ?? 0) >= SUBMISSION_RATE_LIMIT) {
    throw new HttpError(
      429,
      `You can send ${SUBMISSION_RATE_LIMIT} submissions an hour. Try again later.`,
    )
  }
}

/** Opens review of a newly written version. Its id is the version's id. */
export async function insertPendingSubmission(
  database: Pick<AppDb, 'insert'>,
  submission: { kind: SubmissionKind; versionId: string; submittedBy: string },
): Promise<void> {
  await database.insert(submissions).values({
    id: submission.versionId,
    kind: submission.kind,
    submittedBy: submission.submittedBy,
    status: 'pending',
  })
}

/** Marks the still-pending submissions among `versionIds` superseded, returning their ids. */
export async function supersedePending(
  database: Pick<AppDb, 'update'>,
  versionIds: string[],
): Promise<string[]> {
  if (versionIds.length === 0) return []
  const rows = await database
    .update(submissions)
    .set({ status: 'superseded' })
    .where(and(inArray(submissions.id, versionIds), eq(submissions.status, 'pending')))
    .returning({ id: submissions.id })
  return rows.map((r) => r.id)
}
