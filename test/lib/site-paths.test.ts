import { createRouter } from '@tanstack/react-router'
import { describe, expect, it } from 'vitest'
import { GALLERY_JSON_PATH, MARKETPLACE_PATH, MOD_ROUTE, modPath } from '@/lib/site'
import { Route as GalleryJsonRoute } from '@/routes/gallery[.]json'
import { Route as MarketplaceRoute } from '@/routes/marketplace[.]json'
import { Route as ModRoute } from '@/routes/mods.$slug'
import { routeTree } from '@/routeTree.gen'

const { routesByPath } = createRouter({ routeTree })

describe('site paths', () => {
  it('names the route that serves mod pages', () => {
    expect(routesByPath[MOD_ROUTE]).toBe(ModRoute)
  })

  it("fills the mod route's slug", () => {
    expect(modPath('filetree')).toBe('/mods/filetree')
  })

  it('fills the slug as written, not as a replacement pattern', () => {
    expect(modPath("a$'b")).toBe("/mods/a$'b")
  })

  it('names the route that serves the marketplace', () => {
    expect(routesByPath[MARKETPLACE_PATH]).toBe(MarketplaceRoute)
  })

  it('names the route that serves the machine-readable catalogue', () => {
    expect(routesByPath[GALLERY_JSON_PATH]).toBe(GalleryJsonRoute)
  })
})
