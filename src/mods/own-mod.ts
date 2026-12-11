import { and, asc, desc, eq } from 'drizzle-orm'
import { listings, listingVersions, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'
import { insertPendingSubmission, supersedePending } from '@/submissions/record'
import { insertNextVersion } from './import'

export interface OwnMod {
  id: string
  slug: string
  status: string
  pluginName: string
  repoUrl: string
  path: string
}

export async function findOwnMod(db: AppDb, slug: string, userId: string): Promise<OwnMod> {
  const [first] = await db
    .select({
      id: listings.id,
      slug: listings.slug,
      status: listings.status,
      pluginName: listings.pluginName,
      repoUrl: listingVersions.repoUrl,
      path: listingVersions.path,
      submittedBy: submissions.submittedBy,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.listingId, listings.id))
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(and(eq(listings.kind, 'mod'), eq(listings.slug, slug)))
    .orderBy(asc(listingVersions.versionNumber))
    .limit(1)
  if (!first || first.submittedBy !== userId || !first.pluginName || !first.repoUrl) {
    throw new HttpError(404, 'mod not found')
  }
  return {
    id: first.id,
    slug: first.slug,
    status: first.status,
    pluginName: first.pluginName,
    repoUrl: first.repoUrl,
    path: first.path ?? '',
  }
}

export interface ModDraft {
  kind: 'update' | 'resubmission'
  slug: string
  title: string
  link: string
}

export async function newVersionKind(db: AppDb, own: OwnMod): Promise<ModDraft['kind'] | null> {
  if (own.status === 'published') return 'update'
  if (own.status !== 'draft') return null
  const [latest] = await db
    .select({ status: submissions.status })
    .from(listingVersions)
    .innerJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(eq(listingVersions.listingId, own.id))
    .orderBy(desc(listingVersions.versionNumber))
    .limit(1)
  return latest?.status === 'rejected' ? 'resubmission' : null
}

export async function getOwnModDraft(
  db: AppDb,
  slug: string,
  kind: ModDraft['kind'],
  userId: string,
): Promise<ModDraft> {
  const own = await findOwnMod(db, slug, userId)
  if ((await newVersionKind(db, own)) !== kind) {
    throw new HttpError(
      409,
      kind === 'update'
        ? 'only a published mod can be updated'
        : 'only a rejected submission can be resubmitted',
    )
  }
  const [mod] = await db
    .select({ title: listings.title })
    .from(listings)
    .where(eq(listings.id, own.id))
  const link = own.path === '' ? own.repoUrl : `${own.repoUrl}/tree/HEAD/${own.path}`
  return { kind, slug: own.slug, title: mod?.title ?? own.slug, link }
}

export const NO_NEW_VERSION =
  'only a published mod, or one whose last version was rejected, takes a new version'

export async function addOwnVersion(
  db: AppDb,
  own: OwnMod,
  version: Parameters<typeof insertNextVersion>[1],
  submittedBy: string,
  title: string | undefined,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [mod] = await tx
      .select({ status: listings.status })
      .from(listings)
      .where(eq(listings.id, own.id))
      .for('update')
    const [latest] = await tx
      .select({ submission: submissions })
      .from(listingVersions)
      .innerJoin(submissions, eq(submissions.id, listingVersions.id))
      .where(eq(listingVersions.listingId, own.id))
      .orderBy(desc(listingVersions.versionNumber))
      .limit(1)
    const isUpdate = mod?.status === 'published'
    if (!isUpdate && (mod?.status !== 'draft' || latest?.submission.status !== 'rejected')) {
      throw new HttpError(409, NO_NEW_VERSION)
    }
    const earlier = await tx
      .select({ id: listingVersions.id })
      .from(listingVersions)
      .where(eq(listingVersions.listingId, own.id))
    await supersedePending(
      tx,
      earlier.map((row) => row.id),
    )
    await insertNextVersion(tx, version)
    await insertPendingSubmission(tx, { kind: 'mod', versionId: version.versionId, submittedBy })
    if (!isUpdate) {
      await tx
        .update(listings)
        .set({ pluginName: version.facts.manifest.name, ...(title ? { title } : {}) })
        .where(eq(listings.id, own.id))
    }
    return isUpdate
  })
}
