import { requireEnv } from '@/lib/env'

/**
 * Single source of truth for public-facing site details that are the same in every
 * environment and aren't secrets — so by the DRY rule they live in code, not env vars.
 */

/** The site's name, as search results and share cards show it. */
export const SITE_NAME = 'statuslin.es'

/** The square 180x180 brand icon: the iOS home-screen icon and the Organization logo. */
export const BRAND_ICON_PATH = '/apple-touch-icon.png'

/** Contact + abuse-report address (live, forwarding-verified). Used by the site footer. */
export const CONTACT_EMAIL = 'hello@statuslin.es'

/** Public source repository. Linked from the site footer and the header's GitHub link. */
export const REPO_URL = 'https://github.com/NathanAB/statuslin.es'

/** How to report a security hole: the repository's policy. */
export const SECURITY_POLICY_URL = `${REPO_URL}/blob/main/SECURITY.md`

/**
 * License for user-submitted statusline configs (NOT the site's own code, which is MIT).
 * CC0 (public domain): a statusline is a tiny snippet meant to be copied and run, so we skip
 * MIT's attribution friction. Submitters grant this at submit time; the gallery shows it next
 * to the copy actions and the Terms page. Single source so the label never drifts.
 */
export const CONTENT_LICENSE = {
  name: 'CC0 1.0',
  shortLabel: 'CC0',
  url: 'https://creativecommons.org/publicdomain/zero/1.0/',
} as const

/**
 * Absolute site origin (e.g. https://statuslin.es), no trailing slash. Used to build absolute
 * og:image URLs, which scrapers require.
 *
 * Isomorphic on purpose: it's called from route head() functions, which run on BOTH the server
 * (SSR) and the client (during in-app navigation). The browser bundle has no BETTER_AUTH_URL, so
 * on the client we read the live origin instead. Scrapers only ever read the server-rendered HTML,
 * so the server branch stays authoritative; on the server we derive from the one origin source,
 * BETTER_AUTH_URL (see auth.ts), correct in local/staging/prod.
 */
export function siteUrl(): string {
  if (typeof window !== 'undefined') return window.location.origin
  return requireEnv('BETTER_AUTH_URL').replace(/\/+$/, '')
}

export const MODS_PATH = '/mods'

export const THEMES_PATH = '/themes'

/** A named palette's page, such as /themes/catppuccin. */
export const palettePath = (slug: string) => `${THEMES_PATH}/${slug}`

export const MOD_ROUTE = '/mods/$slug'

export function modPath(slug: string): string {
  return MOD_ROUTE.replace('$slug', () => slug)
}

/** A listing is a published status line or a published mod; the words analytics events use. */
export type ListingKind = 'status_line' | 'mod'

/** A listing's URL segment: /c/<slug> and /og/c/<slug>.png, /mods/<slug> and /og/mods/<slug>.png. */
function listingSegment(kind: ListingKind): string {
  return kind === 'mod' ? 'mods' : 'c'
}

export function listingPath(kind: ListingKind, slug: string): string {
  return `/${listingSegment(kind)}/${slug}`
}

/** A listing's Open Graph card image. */
export function listingCardPath(kind: ListingKind, slug: string): string {
  return `/og/${listingSegment(kind)}/${slug}.png`
}

/** A listing's README badge image, with its live install count. */
export function listingBadgePath(kind: ListingKind, slug: string): string {
  return `/badge/${listingSegment(kind)}/${slug}.svg`
}

export const MARKETPLACE_PATH = '/marketplace.json'

/** The reviewed mods as JSON with this site's facts (installs, reach), for tools and an installed mod. */
export const GALLERY_JSON_PATH = '/gallery.json'

/** The full plain-markdown catalog that /llms.txt links (see llmstxt.org). */
export const LLMS_FULL_PATH = '/llms-full.txt'

/** Deterministic key used by migration 0054 and scripts/export-previews-to-r2.ts for legacy rows. */
export function legacyPreviewKey(
  kind: 'config' | 'mod' | 'theme',
  id: string,
  variant: 'shot' | 'card' = 'shot',
): string {
  return `previews/legacy/${kind}/${id}${variant === 'card' ? '-card' : ''}.png`
}

/** Public URL for a stored preview key. Uses R2_PUBLIC_URL when configured, else a site-relative path. */
export function previewImageUrl(key: string): string {
  const base =
    typeof process !== 'undefined' ? process.env.R2_PUBLIC_URL?.replace(/\/+$/, '') : undefined
  return base ? `${base}/${key}` : `/${key}`
}
