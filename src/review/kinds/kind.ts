import type { SubmissionKind } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { createGitHub } from '@/mods/github'
import type { ReviewedChange } from '../review-email'
import { type ModReviewGitHub, modReview } from './mod'
import { statusLineReview } from './status-line'

interface ReviewedVersion {
  noun: string
  title: string
  change: ReviewedChange
}

export interface ApprovalContext extends ReviewedVersion {
  pagePath: string
  live: boolean
}

export interface RejectionContext extends ReviewedVersion {
  nextStepPath: string
}

export type Publish = (tx: AppDb, reviewedAt: Date) => Promise<void>

export interface ReviewKind {
  prepareApproval(db: AppDb, versionId: string): Promise<Publish>
  approvalContext(db: AppDb, versionId: string): Promise<ApprovalContext>
  rejectionContext(db: AppDb, versionId: string): Promise<RejectionContext | null>
}

export function reviewKind(
  kind: SubmissionKind,
  github: ModReviewGitHub = createGitHub(),
): ReviewKind {
  return kind === 'status_line' ? statusLineReview : modReview(github)
}
