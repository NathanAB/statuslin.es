import { createServerOnlyFn } from '@tanstack/react-start'
import { db } from '@/db'
import {
  llmsFullTxtResponseForRoute,
  llmsTxtResponseForRoute,
  sitemapResponseForRoute,
} from '@/gallery/functions'
import { palettePath, THEMES_PATH } from '@/lib/site'
import { newestDate, type SitemapPage } from '@/lib/sitemap'
import { getPalettePages, type PalettePage } from '@/themes/queries'
import { getPublishedModListings, type PublishedModListing } from './published-listings'

async function publishedListings(): Promise<{
  all: PublishedModListing[]
  mods: PublishedModListing[]
}> {
  const all = await getPublishedModListings(db)
  return { all, mods: all.filter((listing) => !listing.themeOnly) }
}

// A palette page of unreviewed themes alone is noindex (ADR 0014), so the sitemap and both llms
// files list only the palette pages with a reviewed theme.
async function reviewedPalettePages(): Promise<PalettePage[]> {
  return (await getPalettePages(db)).filter(({ reviewed }) => reviewed)
}

// /themes is noindex while it has no cards.
function themesPages(all: PublishedModListing[]): SitemapPage[] {
  const updatedAt = newestDate(all.filter((l) => l.hasThemeCards).map((l) => l.updatedAt))
  return updatedAt === null ? [] : [{ path: THEMES_PATH, updatedAt }]
}

// createServerOnlyFn keeps `db` out of the client bundle, as for the gallery's sitemap. The gallery
// cannot query mods, so the published ones are passed in for it to count and list.
// Theme plugins' pages are noindex, so they are left out; they still count toward nothing the
// gallery lists (ADR 0012). Unreviewed mods' pages are noindex, so they are left out (ADR 0011).
export const sitemapWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, palettes] = await Promise.all([publishedListings(), reviewedPalettePages()])
  return sitemapResponseForRoute(mods, [
    ...themesPages(all),
    ...palettes.map(({ palette, updatedAt }) => ({ path: palettePath(palette.slug), updatedAt })),
  ])
})

// llms.txt lists a plugin under Themes when /themes shows it: a theme plugin, or a mod with theme
// cards. Facets still count every mod.
const carriesThemes = (listing: PublishedModListing) => listing.themeOnly || listing.hasThemeCards

export const llmsTxtWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, pages] = await Promise.all([publishedListings(), reviewedPalettePages()])
  const palettes = pages.map(({ palette }) => palette)
  return llmsTxtResponseForRoute(mods, all.filter(carriesThemes), palettes)
})

export const llmsFullTxtWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, pages] = await Promise.all([publishedListings(), reviewedPalettePages()])
  const palettes = pages.map(({ palette }) => palette)
  return llmsFullTxtResponseForRoute(mods, all.filter(carriesThemes), palettes)
})
