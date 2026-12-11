import { listings, listingVersions, user } from '@/db/schema'
import { type AnsiSegment, INTERPRETERS, type Interpreter } from '@/render/types'
import type { GalleryCard } from './queries'

const VALID_INTERPRETERS = new Set<Interpreter>(INTERPRETERS)

export const galleryCardSelection = {
  config: {
    id: listings.id,
    slug: listings.slug,
    copyCount: listings.copyCount,
    allTags: listings.allTags,
  },
  version: {
    title: listingVersions.title,
    description: listingVersions.description,
    interpreter: listingVersions.interpreter,
    contentSha256: listingVersions.contentSha256,
    networkHosts: listingVersions.networkHosts,
    readsClaudeToken: listingVersions.readsClaudeToken,
  },
  author: {
    name: user.name,
    username: user.username,
    image: user.image,
  },
}

type GalleryCardRow = {
  config: Pick<typeof listings.$inferSelect, 'allTags' | 'copyCount' | 'id' | 'slug'>
  version: Pick<
    typeof listingVersions.$inferSelect,
    'contentSha256' | 'description' | 'interpreter' | 'networkHosts' | 'readsClaudeToken' | 'title'
  >
  author: Pick<typeof user.$inferSelect, 'image' | 'name' | 'username'> | null
}

/** Narrows the DB `interpreter` column to the Interpreter union; falls back to 'bash'. */
export function coerceInterpreter(value: string | null): Interpreter {
  return value && VALID_INTERPRETERS.has(value as Interpreter) ? (value as Interpreter) : 'bash'
}

export function mapCardRows(
  rows: GalleryCardRow[],
  cardPreviews: Map<string, AnsiSegment[]>,
): GalleryCard[] {
  return rows.map((row) => mapCardRow(row, cardPreviews))
}

export function mapCardRow(
  row: GalleryCardRow,
  cardPreviews: Map<string, AnsiSegment[]>,
): GalleryCard {
  return {
    configId: row.config.id,
    slug: row.config.slug,
    title: row.version.title,
    description: row.version.description,
    interpreter: coerceInterpreter(row.version.interpreter),
    copyCount: row.config.copyCount,
    author: row.author
      ? {
          name: row.author.name,
          username: row.author.username ?? null,
          image: row.author.image ?? null,
        }
      : null,
    preview: row.version.contentSha256
      ? (cardPreviews.get(row.version.contentSha256) ?? null)
      : null,
    networkHosts: row.version.networkHosts ?? [],
    readsClaudeToken: row.version.readsClaudeToken ?? false,
    tags: row.config.allTags ?? [],
  }
}
