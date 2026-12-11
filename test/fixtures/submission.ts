import { eq, getTableColumns } from 'drizzle-orm'
import * as schema from '@/db/schema'
import type { AppDb } from '@/db/types'

/** Inserts a submission row for a listing version. Pending by default unless `review` overrides. */
export async function insertSubmission(
  db: AppDb,
  versionId: string,
  submittedBy: string,
  review: Partial<typeof schema.submissions.$inferInsert> = {},
): Promise<void> {
  await db.insert(schema.submissions).values({
    id: versionId,
    kind: 'status_line',
    submittedBy,
    ...review,
  })
}

/** Updates a submission's review fields in place. */
export async function setReviewState(
  db: AppDb,
  versionId: string,
  state: Partial<typeof schema.submissions.$inferInsert>,
): Promise<void> {
  await db.update(schema.submissions).set(state).where(eq(schema.submissions.id, versionId))
}

const { submissions } = schema

/** Listing versions, each joined with its submission's review state. */
export function selectVersionsWithReview(db: AppDb) {
  return db
    .select({
      ...getTableColumns(schema.listingVersions),
      status: submissions.status,
      reviewedBy: submissions.reviewedBy,
      reviewedAt: submissions.reviewedAt,
      rejectionReason: submissions.rejectionReason,
      emailSentAt: submissions.emailSentAt,
      emailError: submissions.emailError,
    })
    .from(schema.listingVersions)
    .innerJoin(submissions, eq(submissions.id, schema.listingVersions.id))
}
