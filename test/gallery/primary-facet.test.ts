import { describe, expect, it } from 'vitest'
import { primaryFacet } from '@/gallery/facet-queries'

const stats = (counts: Record<string, number>) =>
  new Map(Object.entries(counts).map(([slug, count]) => [slug, { count, latest: null }]))

describe('primaryFacet', () => {
  it('picks the first of the config tags that is an indexable facet page', () => {
    const facet = primaryFacet(
      ['git', 'token-usage', 'bash'],
      stats({ git: 2, 'token-usage': 3, bash: 9 }),
    )
    expect(facet).toEqual({ slug: 'token-usage', topic: 'Tokens' })
  })

  // Breadcrumbs follow inventory, not the list of facets Google may index.
  it('picks a facet page with enough inventory that is off the index list', () => {
    expect(primaryFacet(['bash'], stats({ bash: 3 }))).toEqual({ slug: 'bash', topic: 'Bash' })
  })

  it('skips tags without a facet page and returns null when nothing qualifies', () => {
    expect(primaryFacet(['reads-token', 'git'], stats({ 'reads-token': 9, git: 1 }))).toBeNull()
  })
})
