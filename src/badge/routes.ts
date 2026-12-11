import { and, eq } from 'drizzle-orm'
import { badgeSvg } from '@/badge/badge'
import { db as defaultDb } from '@/db'
import { type ListingKind, listings } from '@/db/schema'
import type { AppDb } from '@/db/types'

const BADGE_CACHE = 'public, max-age=3600'
const BADGE_CSP = "default-src 'none'"

function badgeResponse(copyCount: number | null): Response {
  if (copyCount === null) return new Response('Not found', { status: 404 })
  return new Response(badgeSvg(copyCount), {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': BADGE_CACHE,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': BADGE_CSP,
    },
  })
}

export async function listingBadgeResponse(
  db: AppDb,
  kind: ListingKind,
  slug: string,
): Promise<Response> {
  const [row] = await db
    .select({ copyCount: listings.copyCount })
    .from(listings)
    .where(and(eq(listings.kind, kind), eq(listings.slug, slug), eq(listings.status, 'published')))
  return badgeResponse(row?.copyCount ?? null)
}

export const configBadgeResponse = (db: AppDb, slug: string) =>
  listingBadgeResponse(db, 'status_line', slug)

export const modBadgeResponse = (db: AppDb, slug: string) => listingBadgeResponse(db, 'mod', slug)

export const configBadgeResponseForRoute = (slug: string) => configBadgeResponse(defaultDb, slug)

export const modBadgeResponseForRoute = (slug: string) => modBadgeResponse(defaultDb, slug)
