import { and, desc, eq, lt } from 'drizzle-orm'
import { listings, listingVersions, type ModStatus, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'
import { modPath } from '@/lib/site'
import type { CommitComparison, GitHub, GitHubSource } from '@/mods/github'
import { marketplaceName } from '@/mods/listing'
import {
  alreadyCurrentGuard,
  compareBase,
  currentChangedGuard,
  loadCurrentVersion,
  loadVersions,
  type PublishVersion,
  publishedRow,
  publishGuards,
  removedGuard,
} from '@/mods/publish'
import type { ReviewedChange } from '../review-email'
import type { ApprovalContext, Publish, RejectionContext, ReviewKind } from './kind'

export type ModReviewGitHub = Pick<GitHub, 'commitIsOnDefaultBranch' | 'compareCommits'> &
  Pick<GitHubSource, 'pluginDescription'>

const NOUN = 'mod'
const NOT_PENDING = 'version not in a reviewable (pending) state'

async function versionMod(database: AppDb, versionId: string) {
  const [row] = await database
    .select({
      id: listings.id,
      slug: listings.slug,
      pluginName: listings.pluginName,
      authorGithub: listings.authorGithub,
      title: listings.title,
      status: listings.status,
      currentVersionId: listings.currentVersionId,
      versionNumber: listingVersions.versionNumber,
    })
    .from(listingVersions)
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .where(and(eq(listingVersions.id, versionId), eq(listings.kind, 'mod')))
  return row?.pluginName ? { ...row, pluginName: row.pluginName } : undefined
}

interface ReadMod {
  id: string
  slug: string
  pluginName: string
  authorGithub: string
  status: ModStatus
  currentVersionId: string | null
}

function publishStep(target: PublishVersion, description: string, read: ReadMod): Publish {
  return async (tx, reviewedAt) => {
    const [mod] = await tx
      .select({
        status: listings.status,
        currentVersionId: listings.currentVersionId,
        tags: listings.tags,
      })
      .from(listings)
      .where(eq(listings.id, read.id))
      .for('update')
    if (mod?.status !== read.status || mod.currentVersionId !== read.currentVersionId) {
      const guard =
        mod?.status === 'removed' ? removedGuard(read.slug) : currentChangedGuard(read.slug)
      throw new HttpError(409, guard.message)
    }
    const slug = read.status === 'draft' ? await marketplaceName(tx, read, target) : read.slug
    await tx
      .update(listings)
      .set({
        slug,
        ...publishedRow(target, mod.tags, description),
        ...(read.status === 'draft' ? { firstPublishedAt: reviewedAt } : {}),
      })
      .where(eq(listings.id, read.id))
  }
}

async function compareToLive(
  github: ModReviewGitHub,
  current: PublishVersion | null,
  target: PublishVersion,
): Promise<CommitComparison | null> {
  const base = compareBase(current, target)
  return base ? github.compareCommits(target.repoUrl, base.commitSha, target.commitSha) : null
}

async function liveVersionNumber(database: AppDb, liveId: string): Promise<number | undefined> {
  const [live] = await database
    .select({ versionNumber: listingVersions.versionNumber })
    .from(listingVersions)
    .where(eq(listingVersions.id, liveId))
  return live?.versionNumber
}

async function approvedChange(
  database: AppDb,
  modId: string,
  versionNumber: number,
): Promise<ReviewedChange> {
  const [earlier] = await database
    .select({ id: listingVersions.id })
    .from(listingVersions)
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(
      and(
        eq(listingVersions.listingId, modId),
        eq(submissions.status, 'approved'),
        lt(listingVersions.versionNumber, versionNumber),
      ),
    )
    .limit(1)
  return earlier ? 'update' : 'submission'
}

export function modReview(github: ModReviewGitHub): ReviewKind {
  return {
    async prepareApproval(database, versionId) {
      const mod = await versionMod(database, versionId)
      const [target] = await loadVersions(database, eq(listingVersions.id, versionId))
      if (!mod || !target) throw new HttpError(409, NOT_PENDING)
      const current = mod.status === 'published' ? await loadCurrentVersion(database, mod) : null
      if (current?.id === target.id) {
        throw new HttpError(409, alreadyCurrentGuard(mod.slug, target.commitSha).message)
      }
      const live = current ? await liveVersionNumber(database, current.id) : undefined
      if (live !== undefined && live > mod.versionNumber) {
        throw new HttpError(
          409,
          `"${mod.slug}" v${mod.versionNumber} is older than the live v${live}; approve a newer version`,
        )
      }
      const description = await github.pluginDescription(
        target.repoUrl,
        target.path,
        target.commitSha,
      )
      const guards = publishGuards({
        slug: mod.slug,
        modStatus: mod.status,
        description,
        target,
        current,
        onDefaultBranch: await github.commitIsOnDefaultBranch(target.repoUrl, target.commitSha),
        filesChanged: null,
        comparedToLive: await compareToLive(github, current, target),
      })
      const refusals = guards.filter((guard) => guard.level === 'refuse')
      if (refusals.length > 0 || description === null) {
        throw new HttpError(409, refusals.map((guard) => guard.message).join('; '))
      }
      return publishStep(target, description, mod)
    },

    async approvalContext(database, versionId): Promise<ApprovalContext> {
      const mod = await versionMod(database, versionId)
      if (!mod) throw new HttpError(409, 'version is not an email-ready approval')
      return {
        noun: NOUN,
        title: mod.title,
        change: await approvedChange(database, mod.id, mod.versionNumber),
        pagePath: modPath(encodeURIComponent(mod.slug)),
        live: mod.status === 'published',
      }
    },

    async rejectionContext(database, versionId): Promise<RejectionContext | null> {
      const mod = await versionMod(database, versionId)
      if (!mod || mod.status === 'removed') return null
      const [latest] = await database
        .select({ id: listingVersions.id })
        .from(listingVersions)
        .where(eq(listingVersions.listingId, mod.id))
        .orderBy(desc(listingVersions.versionNumber))
        .limit(1)
      if (latest?.id !== versionId) return null
      const change: ReviewedChange = mod.status === 'published' ? 'update' : 'submission'
      const slug = encodeURIComponent(mod.slug)
      return {
        noun: NOUN,
        title: mod.title,
        change,
        nextStepPath:
          change === 'submission'
            ? `/submit?kind=mod&resubmit=${slug}`
            : `/submit?kind=mod&update=${slug}`,
      }
    },
  }
}
