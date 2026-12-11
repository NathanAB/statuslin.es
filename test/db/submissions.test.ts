import { randomUUID } from 'node:crypto'
import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { migratedPGlite } from '../helpers/test-db'

const AUTHOR = 'author-1'

describe('submissions constraints', () => {
  let client: PGlite
  let db: ReturnType<typeof drizzle<typeof schema>>
  let versionId: string

  beforeAll(async () => {
    client = await migratedPGlite()
    db = drizzle({ client, schema })
    await db.insert(schema.user).values({ id: AUTHOR, name: 'Author', email: 'a@test.com' })
    const [listing] = await db
      .insert(schema.listings)
      .values({ kind: 'status_line', slug: 'one', authorId: AUTHOR })
      .returning()
    const [version] = await db
      .insert(schema.listingVersions)
      .values({
        listingId: listing?.id as string,
        kind: 'status_line',
        versionNumber: 1,
        title: 'Title',
        source: 'echo hi',
        interpreter: 'bash',
        contentSha256: 'sha',
      })
      .returning()
    versionId = version?.id as string
  })
  afterAll(async () => {
    await client.close()
  })

  it('rejects a submission whose id does not reference a listing version', async () => {
    await expect(
      db.insert(schema.submissions).values({
        id: randomUUID(),
        kind: 'status_line',
        submittedBy: AUTHOR,
      }),
    ).rejects.toMatchObject({ cause: { constraint: 'submissions_id_listing_versions_id_fk' } })
  })

  it.each([
    ['an unknown kind', { kind: 'theme' as never }, 'submissions_kind_check'],
    ['an unknown status', { status: 'archived' as never }, 'submissions_status_check'],
  ])('rejects %s', async (_name, overrides, constraint) => {
    await expect(
      db.insert(schema.submissions).values({
        id: versionId,
        kind: 'status_line',
        submittedBy: AUTHOR,
        ...overrides,
      }),
    ).rejects.toMatchObject({ cause: { constraint } })
  })

  it('cascades deletion when its listing version is removed', async () => {
    await db.insert(schema.submissions).values({
      id: versionId,
      kind: 'status_line',
      submittedBy: AUTHOR,
    })
    await db.delete(schema.listingVersions).where(eq(schema.listingVersions.id, versionId))
    expect(
      await db.select().from(schema.submissions).where(eq(schema.submissions.id, versionId)),
    ).toEqual([])
  })
})
