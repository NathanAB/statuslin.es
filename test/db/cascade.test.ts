import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { migratedPGlite } from '../helpers/test-db'

let client: PGlite
let db: ReturnType<typeof drizzle<typeof schema>>

beforeAll(async () => {
  client = await migratedPGlite()
  db = drizzle({ client, schema })
})
afterAll(async () => {
  await client.close()
})

describe('delete-user cascade across listings → versions → render jobs', () => {
  it('removes listing versions and render jobs when the author user is deleted', async () => {
    await db.insert(schema.user).values({
      id: 'cascade-author',
      name: 'Cascade Author',
      email: 'cascade@test.com',
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const [config] = await db
      .insert(schema.listings)
      .values({
        kind: 'status_line',
        slug: 'cascade-config',
        authorId: 'cascade-author',
        status: 'published',
      })
      .returning()
    const configId = config?.id as string

    const [version] = await db
      .insert(schema.listingVersions)
      .values({
        listingId: configId,
        kind: 'status_line',
        versionNumber: 1,
        title: 'Cascade Config',
        description: '',
        source: '#!/bin/bash\necho hi',
        interpreter: 'bash',
        contentSha256: 'sha-cascade',
      })
      .returning()
    const versionId = version?.id as string

    await db.insert(schema.renderJobs).values({
      versionId,
      status: 'queued',
    })

    // Sanity: rows exist before the delete.
    expect(
      await db.select().from(schema.listings).where(eq(schema.listings.id, configId)),
    ).toHaveLength(1)
    expect(
      await db
        .select()
        .from(schema.listingVersions)
        .where(eq(schema.listingVersions.id, versionId)),
    ).toHaveLength(1)
    expect(
      await db.select().from(schema.renderJobs).where(eq(schema.renderJobs.versionId, versionId)),
    ).toHaveLength(1)

    // Delete the user. listings cascades off user; versions cascade off listings;
    // render jobs cascade off versions. Everything downstream must be gone.
    await db.delete(schema.user).where(eq(schema.user.id, 'cascade-author'))

    expect(
      await db.select().from(schema.listings).where(eq(schema.listings.id, configId)),
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(schema.listingVersions)
        .where(eq(schema.listingVersions.id, versionId)),
    ).toHaveLength(0)
    expect(
      await db.select().from(schema.renderJobs).where(eq(schema.renderJobs.versionId, versionId)),
    ).toHaveLength(0)
  })
})
