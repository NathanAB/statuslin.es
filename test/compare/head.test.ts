import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { comparePageHead } from '@/compare/head'
import { buildComparePage, COMPARE_PATHS } from '@/compare/pages'
import type { GalleryCard } from '@/gallery/queries'

function card(slug: string): GalleryCard {
  return {
    configId: slug,
    slug,
    title: slug,
    description: 'desc',
    interpreter: 'bash',
    copyCount: 0,
    author: null,
    preview: [],
    networkHosts: [],
    readsClaudeToken: false,
    tags: ['git', 'token-usage', 'quota', 'cost', 'bash'],
  }
}

const gallery = [card('one'), card('two'), card('three')]

beforeAll(() => {
  vi.stubEnv('BETTER_AUTH_URL', 'https://statuslin.es')
})
afterAll(() => {
  vi.unstubAllEnvs()
})

// The comparison pages repeat the gallery's listings, so they stay out of Google's index (#352).
describe('comparePageHead', () => {
  it.each(COMPARE_PATHS)('keeps %s out of the index while crawlers follow its links', (path) => {
    const page = buildComparePage(path, gallery)
    if (!page) throw new Error(`${path} is not live for the fixture gallery`)

    expect(comparePageHead(page).meta).toContainEqual({
      name: 'robots',
      content: 'noindex, follow',
    })
  })
})
