import { and, eq, inArray } from 'drizzle-orm'
import { listings, listingVersions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { GalleryModCard } from '@/gallery/gallery-items'
import { getPublishedModCard } from '@/mods/gallery-queries'
import { type SharedCommand, sharedCommands } from './buddy-pets'

export interface BuddyPets {
  cards: GalleryModCard[]
  clashes: SharedCommand[]
}

export async function buddyPets(db: AppDb, slugs: readonly string[]): Promise<BuddyPets> {
  const [found, footprints] = await Promise.all([
    Promise.all(slugs.map((slug) => getPublishedModCard(db, slug))),
    db
      .select({ slug: listings.slug, footprint: listingVersions.footprint })
      .from(listings)
      .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
      .where(
        and(
          eq(listings.kind, 'mod'),
          eq(listings.status, 'published'),
          inArray(listings.slug, [...slugs]),
        ),
      ),
  ])
  const cards = found.filter((card) => card !== null)
  const footprintOf = new Map(footprints.map((row) => [row.slug, row.footprint]))
  const pets = cards.flatMap((card) => {
    const footprint = footprintOf.get(card.slug)
    return footprint ? [{ title: card.title, footprint }] : []
  })
  return { cards, clashes: sharedCommands(pets) }
}
