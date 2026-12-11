import { and, desc, eq } from 'drizzle-orm'
import { listings, listingVersions, renderJobs, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isUniqueViolation } from '@/db/unique-violation'
import { HttpError } from '@/lib/http'
import type { Interpreter } from '@/render/types'
import { insertPendingSubmission } from '@/submissions/record'
import type { SubmitResult } from './submit'

type ResubmissionTarget = {
  config: typeof listings.$inferSelect
  version: typeof listingVersions.$inferSelect
  submission: typeof submissions.$inferSelect
}

export interface ResubmissionDraft {
  kind: 'resubmission'
  versionId: string
  slug: string
  title: string
  description: string
  interpreter: string
  source: string
  networkHosts: string[]
}

export interface PreparedVersion {
  authorId: string
  title: string
  description: string
  interpreter: Interpreter
  source: string
  networkHosts: string[]
  contentSha256: string
  sourceHtml: string | null
  readsClaudeToken: boolean
  license: string | null
  sourceUrl: string | null
}

function assertResubmissionTarget(
  target: ResubmissionTarget,
  latestVersionId: string | undefined,
  authorId: string,
): void {
  if (target.config.authorId !== authorId) {
    throw new HttpError(403, 'cannot resubmit another author’s submission')
  }
  if (target.config.status !== 'draft' || target.config.currentVersionId !== null) {
    throw new HttpError(409, 'published or removed configs cannot be resubmitted')
  }
  if (target.submission.status !== 'rejected' || latestVersionId !== target.version.id) {
    throw new HttpError(409, 'only the latest rejected version can be resubmitted')
  }
}

export async function getResubmissionDraft(
  database: AppDb,
  slug: string,
  authorId: string,
): Promise<ResubmissionDraft> {
  const [row] = await database
    .select({ config: listings, version: listingVersions, status: submissions.status })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.listingId, listings.id))
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(
      and(
        eq(listings.kind, 'status_line'),
        eq(listings.slug, slug),
        eq(listings.authorId, authorId),
      ),
    )
    .orderBy(desc(listingVersions.versionNumber))
    .limit(1)
  if (!row) throw new HttpError(404, 'rejected submission not found')
  if (row.config.status !== 'draft' || row.config.currentVersionId !== null) {
    throw new HttpError(409, 'published or removed configs cannot be resubmitted')
  }
  if (row.status !== 'rejected') {
    throw new HttpError(409, 'only the latest rejected version can be resubmitted')
  }
  return {
    kind: 'resubmission',
    versionId: row.version.id,
    slug: row.config.slug,
    title: row.version.title,
    description: row.version.description,
    interpreter: row.version.interpreter ?? 'bash',
    source: row.version.source ?? '',
    networkHosts: row.version.networkHosts ?? [],
  }
}

export async function createResubmissionVersion(
  database: AppDb,
  rejectedVersionId: string,
  input: PreparedVersion,
): Promise<SubmitResult> {
  try {
    return await database.transaction(async (tx) => {
      const [target] = await tx
        .select({ config: listings, version: listingVersions, submission: submissions })
        .from(listingVersions)
        .innerJoin(listings, eq(listings.id, listingVersions.listingId))
        .innerJoin(submissions, eq(submissions.id, listingVersions.id))
        .where(and(eq(listingVersions.id, rejectedVersionId), eq(listings.kind, 'status_line')))
      if (!target) throw new HttpError(409, 'rejected version not found')
      const [latest] = await tx
        .select({ id: listingVersions.id })
        .from(listingVersions)
        .where(eq(listingVersions.listingId, target.config.id))
        .orderBy(desc(listingVersions.versionNumber))
        .limit(1)
      assertResubmissionTarget(target, latest?.id, input.authorId)
      const [version] = await tx
        .insert(listingVersions)
        .values({
          listingId: target.config.id,
          kind: 'status_line',
          versionNumber: target.version.versionNumber + 1,
          title: input.title,
          description: input.description,
          source: input.source,
          interpreter: input.interpreter,
          contentSha256: input.contentSha256,
          sourceHtml: input.sourceHtml,
          networkHosts: input.networkHosts,
          readsClaudeToken: input.readsClaudeToken,
          license: input.license,
          sourceUrl: input.sourceUrl,
        })
        .returning()
      if (!version) throw new Error('insert listingVersions returned no row')
      await insertPendingSubmission(tx, {
        kind: 'status_line',
        versionId: version.id,
        submittedBy: input.authorId,
      })
      await tx.insert(renderJobs).values({
        versionId: version.id,
        status: input.networkHosts.length > 0 ? 'held' : 'queued',
      })
      return {
        configId: target.config.id,
        versionId: version.id,
        slug: target.config.slug,
      }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, 'submission was already resubmitted')
    }
    throw error
  }
}
