import { and, eq } from 'drizzle-orm'
import { listings, listingVersions, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { HttpError } from '@/lib/http'
import { pickSlug } from './import'

export async function folderHolder(
  db: AppDb,
  folder: { repoUrl: string; path: string },
  { userId, exceptModId }: { userId?: string; exceptModId?: string },
) {
  const rows = await db
    .select({
      id: listings.id,
      slug: listings.slug,
      status: listings.status,
      submittedBy: submissions.submittedBy,
    })
    .from(listingVersions)
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .leftJoin(submissions, eq(submissions.id, listingVersions.id))
    .where(
      and(
        eq(listings.kind, 'mod'),
        eq(listingVersions.repoUrl, folder.repoUrl),
        eq(listingVersions.path, folder.path),
      ),
    )
  return rows.find(
    (row) =>
      row.id !== exceptModId &&
      (row.status !== 'draft' || row.submittedBy === null || row.submittedBy === userId),
  )
}

interface DraftMod {
  id: string
  slug: string
  pluginName: string
  authorGithub: string
}

export async function marketplaceName(
  db: AppDb,
  mod: DraftMod,
  folder: { repoUrl: string; path: string },
): Promise<string> {
  const holder = await folderHolder(db, folder, { exceptModId: mod.id })
  if (holder) throw new HttpError(409, `That plugin is already listed as "${holder.slug}".`)
  const named = [mod.pluginName, `${mod.pluginName}-${mod.authorGithub}`].includes(mod.slug)
  return named ? mod.slug : pickSlug(db, mod.pluginName, mod.authorGithub)
}
