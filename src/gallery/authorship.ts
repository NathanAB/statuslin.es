import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { and, eq } from 'drizzle-orm'
import { db } from '@/db'
import { listings } from '@/db/schema'
import { auth } from '@/lib/auth'
import { withHttpStatus } from '@/lib/http.server'

/**
 * Whether the signed-in viewer wrote the published status line at `slug`.
 */
export const getViewerIsAuthor = createServerFn({ method: 'GET' })
  .validator((d: { slug: string }) => d)
  .handler(({ data }) =>
    withHttpStatus(async () => {
      const session = await auth.api.getSession({ headers: getRequestHeaders() })
      if (!session?.user) return false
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
