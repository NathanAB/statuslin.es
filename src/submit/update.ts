import { and, eq, inArray, lte, max, ne } from 'drizzle-orm'
import { listings, listingVersions, renderJobs } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isUniqueViolation } from '@/db/unique-violation'
import { HttpError } from '@/lib/http'
import { insertPendingSubmission, supersedePending } from '@/submissions/record'
import type { PreparedVersion } from './resubmit'
import type { SubmitResult } from './submit'

/** The published status line an update targets, its live version, and its highest version number. */
export interface UpdateBase {
  config: typeof listings.$inferSelect
  live: typeof listingVersions.$inferSelect
  latestVersionNumber: number
}

export interface UpdateDraft {
  kind: 'update'
  slug: string
  title: string
  description: string
  interpreter: string
  source: string
  networkHosts: string[]
}

interface ListedFields {
  title: string
  description: string
  interpreter: string
  source: string
  networkHosts: string[]
}

const NOT_PUBLISHED = 'only a published status line can be updated'

function sameHosts(a: string[], b: string[]): boolean {
  const sortedB = [...b].sort()
  return a.length === b.length && [...a].sort().every((host, i) => host === sortedB[i])
}

function sameAsLive(live: ListedFields, input: ListedFields): boolean {
  return (
    live.title === input.title &&
    live.description === input.description &&
    live.interpreter === input.interpreter &&
    live.source === input.source &&
    sameHosts(live.networkHosts, input.networkHosts)
  )
}

export async function findUpdateBase(
  database: AppDb,
  slug: string,
  authorId: string,
): Promise<UpdateBase> {
  const [config] = await database
    .select()
    .from(listings)
    .where(
      and(
        eq(listings.kind, 'status_line'),
        eq(listings.slug, slug),
        eq(listings.authorId, authorId),
      ),
    )
  if (!config) throw new HttpError(404, 'status line not found')
  if (config.status !== 'published' || config.currentVersionId === null) {
    throw new HttpError(409, NOT_PUBLISHED)
  }
  const [live] = await database
    .select()
    .from(listingVersions)
    .where(eq(listingVersions.id, config.currentVersionId))
  if (!live) throw new HttpError(409, NOT_PUBLISHED)
  const [latest] = await database
    .select({ versionNumber: max(listingVersions.versionNumber) })
    .from(listingVersions)
    .where(eq(listingVersions.listingId, config.id))
  return { config, live, latestVersionNumber: latest?.versionNumber ?? live.versionNumber }
}

export async function getUpdateDraft(
  database: AppDb,
  slug: string,
  authorId: string,
): Promise<UpdateDraft> {
  const { config, live } = await findUpdateBase(database, slug, authorId)
  return {
    kind: 'update',
    slug: config.slug,
    title: live.title,
    description: live.description,
    interpreter: live.interpreter ?? 'bash',
    source: live.source ?? '',
    networkHosts: live.networkHosts ?? [],
  }
}

export async function findChangedUpdateBase(
  database: AppDb,
  slug: string | undefined,
  authorId: string,
  input: ListedFields,
): Promise<UpdateBase | null> {
  if (!slug) return null
  const base = await findUpdateBase(database, slug, authorId)
  if (
    sameAsLive(
      {
        title: base.live.title,
        description: base.live.description,
        interpreter: base.live.interpreter ?? 'bash',
        source: base.live.source ?? '',
        networkHosts: base.live.networkHosts ?? [],
      },
      input,
    )
  ) {
    throw new HttpError(400, 'Nothing changed from the live version')
  }
  return base
}

export async function createUpdateVersion(
  database: AppDb,
  base: UpdateBase,
  input: PreparedVersion,
): Promise<SubmitResult> {
  try {
    return await database.transaction(async (tx) => {
      const [config] = await tx
        .select({ status: listings.status })
        .from(listings)
        .where(eq(listings.id, base.config.id))
        .for('update')
      if (config?.status !== 'published') throw new HttpError(409, NOT_PUBLISHED)
      const earlier = await tx
        .select({ id: listingVersions.id })
        .from(listingVersions)
        .where(
          and(
            eq(listingVersions.listingId, base.config.id),
            lte(listingVersions.versionNumber, base.latestVersionNumber),
          ),
        )
      const superseded = await supersedePending(
        tx,
        earlier.map((version) => version.id),
      )
      if (superseded.length > 0) {
        await tx
          .delete(renderJobs)
          .where(and(inArray(renderJobs.versionId, superseded), ne(renderJobs.status, 'done')))
      }
      const [version] = await tx
        .insert(listingVersions)
        .values({
          listingId: base.config.id,
          kind: 'status_line',
          versionNumber: base.latestVersionNumber + 1,
          title: input.title,
          description: input.description,
          source: input.source,
          interpreter: input.interpreter,
          contentSha256: input.contentSha256,
          sourceHtml: input.sourceHtml,
          networkHosts: input.networkHosts,
          readsClaudeToken: input.readsClaudeToken,
          license: base.live.license,
          sourceUrl: base.live.sourceUrl,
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
      return { configId: base.config.id, versionId: version.id, slug: base.config.slug }
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, 'another update to this status line was just submitted')
    }
    throw error
  }
}
