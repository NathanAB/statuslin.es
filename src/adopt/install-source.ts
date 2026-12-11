import { and, eq } from 'drizzle-orm'
import { listings, listingVersions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isUuid } from '@/lib/uuid'
import { INTERPRETERS, type Interpreter } from '@/render/types'

/** What an install prompt is built from: the live version's script, its interpreter and title. */
export interface InstallSource {
  title: string
  source: string
  interpreter: Interpreter
}

/**
 * The live script of a published status line, for a page that offers its install prompt without
 * carrying the script (the home hero). Null when an id is malformed, the listing is missing or not
 * published, or `versionId` is no longer its live version.
 */
export async function findInstallSource(
  db: AppDb,
  listingId: string,
  versionId: string,
): Promise<InstallSource | null> {
  if (!isUuid(listingId) || !isUuid(versionId)) return null
  const [row] = await db
    .select({
      title: listingVersions.title,
      source: listingVersions.source,
      interpreter: listingVersions.interpreter,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(
      and(
        eq(listings.id, listingId),
        eq(listings.kind, 'status_line'),
        eq(listings.status, 'published'),
        eq(listings.currentVersionId, versionId),
      ),
    )
  if (!row?.source) return null
  const interpreter = INTERPRETERS.find((known) => known === row.interpreter) ?? 'bash'
  return { title: row.title, source: row.source, interpreter }
}
