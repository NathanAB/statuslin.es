import { and, eq, inArray } from 'drizzle-orm'
import { listingPreviews, listings, listingVersions, user } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { compactSegments } from '@/render/compact-segments'
import type { AnsiSegment } from '@/render/types'
import type { DesktopShotImage } from '@/ui/desktop-shot'
import {
  configDesktopPreview,
  configDesktopPreviewColumns,
  configDesktopPreviewJoin,
} from './desktop-preview'
import type { ConfigAuthor } from './queries'
import { galleryRanking } from './ranking'

export const HERO_SIZE = 8
export const HERO_SCENARIO_KEY = 'clean-main'

export interface HeroLine {
  configId: string
  versionId: string
  slug: string
  title: string
  copyCount: number
  author: ConfigAuthor | null
  networkHosts: string[]
  readsClaudeToken: boolean
  render: AnsiSegment[] | null
  desktop: DesktopShotImage | null
  sortKey: number | null
}

function shotOf(preview: ReturnType<typeof configDesktopPreview>): DesktopShotImage | null {
  return preview?.kind === 'shot' ? preview.shot : null
}

export async function getHeroLines(db: AppDb): Promise<HeroLine[]> {
  const ranking = galleryRanking('status_line', { sort: 'trending' })
  const rows = await db
    .select({
      configId: listings.id,
      versionId: listingVersions.id,
      slug: listings.slug,
      copyCount: listings.copyCount,
      title: listingVersions.title,
      sha: listingVersions.contentSha256,
      networkHosts: listingVersions.networkHosts,
      readsClaudeToken: listingVersions.readsClaudeToken,
      author: { name: user.name, username: user.username, image: user.image },
      desktop: configDesktopPreviewColumns,
      sortKey: ranking.sortKey,
    })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .leftJoin(user, eq(user.id, listings.authorId))
    .leftJoin(listingPreviews, configDesktopPreviewJoin)
    .where(ranking.where)
    .orderBy(...ranking.orderBy)
    .limit(HERO_SIZE)
  if (rows.length === 0) return []

  const shas = rows.flatMap((row) => (row.sha ? [row.sha] : []))
  const rendered =
    shas.length === 0
      ? []
      : await db
          .select({ sha: listingPreviews.scriptSha, segments: listingPreviews.segments })
          .from(listingPreviews)
          .where(
            and(
              inArray(listingPreviews.scriptSha, shas),
              eq(listingPreviews.surface, 'terminal'),
              eq(listingPreviews.scenarioKey, HERO_SCENARIO_KEY),
            ),
          )
  const renderBySha = new Map<string, AnsiSegment[]>()
  for (const row of rendered) {
    if (row.sha) renderBySha.set(row.sha, compactSegments((row.segments ?? []) as AnsiSegment[]))
  }

  return rows.map(({ sha, author, networkHosts, readsClaudeToken, desktop, ...row }) => ({
    ...row,
    desktop: shotOf(configDesktopPreview(desktop)),
    networkHosts: networkHosts ?? [],
    readsClaudeToken: readsClaudeToken ?? false,
    author: author
      ? { name: author.name, username: author.username ?? null, image: author.image ?? null }
      : null,
    render: sha ? (renderBySha.get(sha) ?? null) : null,
  }))
}
