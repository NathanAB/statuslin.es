import { createServerOnlyFn } from '@tanstack/react-start'
import { db } from '@/db'
import {
  llmsFullTxtResponseForRoute,
  llmsTxtResponseForRoute,
  sitemapResponseForRoute,
} from '@/gallery/functions'
import { palettePath, THEMES_PATH } from '@/lib/site'
import { newestDate, type SitemapPage } from '@/lib/sitemap'
import { getPalettePages } from '@/themes/queries'
import { isThemePluginPage } from './page-meta'
import { getPublishedModListings, type PublishedModListing } from './queries'

async function publishedListings(): Promise<{
  all: PublishedModListing[]
  mods: PublishedModListing[]
}> {
  const all = await getPublishedModListings(db)
  return { all, mods: all.filter((listing) => !listing.themeOnly) }
}

// /themes is noindex while it has no cards.
function themesPages(all: PublishedModListing[]): SitemapPage[] {
  const updatedAt = newestDate(all.filter((l) => l.hasThemeCards).map((l) => l.updatedAt))
  return updatedAt === null ? [] : [{ path: THEMES_PATH, updatedAt }]
}

// createServerOnlyFn keeps `db` out of the client bundle, as for the gallery's sitemap.
// Theme plugin pages (terminal or Desktop) are noindex, so they are left out (ADR 0012).
export const sitemapWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, palettes] = await Promise.all([publishedListings(), getPalettePages(db)])
  const indexableMods = mods.filter(
    (listing) =>
      !isThemePluginPage({
        themeOnly: listing.themeOnly,
        themeCounts: { desktop: listing.desktopThemes, terminal: 0 },
      }),
  )
  return sitemapResponseForRoute(indexableMods, [
    ...themesPages(all),
    ...palettes.map(({ palette, updatedAt }) => ({ path: palettePath(palette.slug), updatedAt })),
  ])
})

// llms.txt lists a plugin under Themes when /themes shows it: a theme plugin, or a mod with theme
// cards. Facets still count every mod.
const carriesThemes = (listing: PublishedModListing) => listing.themeOnly || listing.hasThemeCards

export const llmsTxtWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, pages] = await Promise.all([publishedListings(), getPalettePages(db)])
  const palettes = pages.map(({ palette }) => palette)
  return llmsTxtResponseForRoute(mods, all.filter(carriesThemes), palettes)
})

export const llmsFullTxtWithModsForRoute = createServerOnlyFn(async (): Promise<Response> => {
  const [{ all, mods }, pages] = await Promise.all([publishedListings(), getPalettePages(db)])
  const palettes = pages.map(({ palette }) => palette)
  return llmsFullTxtResponseForRoute(mods, all.filter(carriesThemes), palettes)
})
