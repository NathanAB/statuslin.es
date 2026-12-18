import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, asc, eq } from 'drizzle-orm'
import { db } from '@/db'
import { type ListingKind, listings, listingVersions, submissions } from '@/db/schema'
import { auth } from '@/lib/auth'
import { withHttpStatus } from '@/lib/http.server'

/**
 * Whether the signed-in viewer submitted the published listing (`status_line` or `mod`) at `slug`.
 */
export const getViewerIsAuthor = createServerFn({ method: 'GET' })
  .validator((d: { slug: string; kind?: ListingKind }) => ({
    slug: d.slug,
    kind: (d.kind === 'mod' ? 'mod' : 'status_line') satisfies ListingKind,
  }))
  .handler(({ data }) =>
    withHttpStatus(async () => {
      const session = await auth.api.getSession({ headers: getRequestHeaders() })
      if (!session?.user) return false
      if (data.kind === 'mod') {
        const [first] = await db
          .select({ submittedBy: submissions.submittedBy })
          .from(listings)
          .innerJoin(listingVersions, eq(listingVersions.listingId, listings.id))
          .innerJoin(submissions, eq(submissions.id, listingVersions.id))
          .where(
            and(
              eq(listings.kind, 'mod'),
              eq(listings.slug, data.slug),
              eq(listings.status, 'published'),
            ),
          )
          .orderBy(asc(listingVersions.versionNumber))
          .limit(1)
        return first?.submittedBy === session.user.id
      }
      const [owned] = await db
        .select({ id: listings.id })
        .from(listings)
        .where(
          and(
            eq(listings.kind, 'status_line'),
            eq(listings.slug, data.slug),
            eq(listings.authorId, session.user.id),
            eq(listings.status, 'published'),
          ),
        )
      return owned !== undefined
    }),
  )
