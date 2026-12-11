import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ConfigPageCopy } from '@/content/types'
import * as schema from '@/db/schema'
import { getConfigBySlug } from '@/gallery/queries'
import { migratedPGlite } from '../helpers/test-db'

let client: PGlite
let db: ReturnType<typeof drizzle<typeof schema>>

const CONTENT: ConfigPageCopy = {
  summary: 'Shows the git branch and the model.',
  howItWorks: ['Runs `git` in the session folder'],
  goodToKnow: ['Shows a * suffix when the working tree is dirty'],
  details: {},
}

async function seedConfig(slug: string, generatedContent: unknown): Promise<void> {
  const [config] = await db
    .insert(schema.listings)
    .values({
      kind: 'status_line',
      slug,
      authorId: 'u1',
      status: 'published',
    })
    .returning()
  if (!config) throw new Error('config seed failed')
  const [version] = await db
    .insert(schema.listingVersions)
    .values({
      listingId: config.id,
      kind: 'status_line',
      versionNumber: 1,
      title: `Config ${slug}`,
      source: 'echo hi',
      interpreter: 'bash',
      contentSha256: `sha-${slug}`,
      generatedContent,
    })
    .returning()
  if (!version) throw new Error('version seed failed')
  await db
    .update(schema.listings)
    .set({ currentVersionId: version.id })
    .where(eq(schema.listings.id, config.id))
}

beforeAll(async () => {
  client = await migratedPGlite()
  db = drizzle({ client, schema })
  await db.insert(schema.user).values({
    id: 'u1',
    name: 'Author One',
    email: 'author1@test.com',
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await seedConfig('with-content', CONTENT)
  await seedConfig('without-content', null)
  await seedConfig('old-format', {
    whatItShows: ['Current git branch'],
    requirements: ['bash'],
    behaviorNotes: [],
  })
})

afterAll(async () => {
  await client.close()
})

describe('ConfigDetail.generatedContent', () => {
  it('returns the stored page copy', async () => {
    const detail = await getConfigBySlug(db, 'with-content')
    expect(detail?.generatedContent).toEqual(CONTENT)
  })

  it('is null when no content has been generated', async () => {
    const detail = await getConfigBySlug(db, 'without-content')
    expect(detail).not.toBeNull()
    expect(detail?.generatedContent).toBeNull()
  })

  it('is null for copy stored in an old format, so the page renders none of it', async () => {
    const detail = await getConfigBySlug(db, 'old-format')
    expect(detail).not.toBeNull()
    expect(detail?.generatedContent).toBeNull()
  })
})
