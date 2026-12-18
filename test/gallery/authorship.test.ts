import type { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { migratedPGlite } from '../helpers/test-db'

const getSession = vi.hoisted(() => vi.fn())
const database = vi.hoisted(() => ({ current: undefined as unknown }))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({
    validator: (validator: (data: never) => unknown) => ({
      handler: (handler: (args: { data: unknown }) => unknown) => (args: { data: never }) =>
        handler({ data: validator(args.data) }),
    }),
  }),
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/db', () => ({
  get db() {
    return database.current
  },
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession } } }))
vi.mock('@/lib/http.server', () => ({ withHttpStatus: (run: () => unknown) => run() }))

const { getViewerIsAuthor } = await import('@/gallery/authorship')

let client: PGlite

async function seedUser(id: string) {
  const db = database.current as ReturnType<typeof drizzle<typeof schema>>
  await db.insert(schema.user).values({
    id,
    name: id,
    username: id,
    email: `${id}@test.com`,
    emailVerified: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
}

async function seedConfig(slug: string, status: schema.ListingStatus) {
  const db = database.current as ReturnType<typeof drizzle<typeof schema>>
  await db.insert(schema.listings).values({ kind: 'status_line', slug, authorId: 'owner', status })
}

async function seedMod(
  slug: string,
  status: schema.ListingStatus,
  versions: Array<{ versionNumber: number; submittedBy?: string }> = [],
) {
  const db = database.current as ReturnType<typeof drizzle<typeof schema>>
  const [mod] = await db
    .insert(schema.listings)
    .values({
      kind: 'mod',
      slug,
      pluginName: slug,
      title: slug,
      authorGithub: 'octocat',
      status,
    })
    .returning({ id: schema.listings.id })
  if (!mod) throw new Error('expected mod id')
  for (const v of versions) {
    const [version] = await db
      .insert(schema.listingVersions)
      .values({
        listingId: mod.id,
        kind: 'mod',
        versionNumber: v.versionNumber,
        repoUrl: `https://github.com/octocat/${slug}`,
        path: '',
        commitSha: String(v.versionNumber).padStart(40, 'a'),
        footprint: { events: [], calls: [] },
        validatedWith: '2.1.0',
      })
      .returning({ id: schema.listingVersions.id })
    if (!version) throw new Error('expected version id')
    if (v.submittedBy) {
      await db.insert(schema.submissions).values({
        id: version.id,
        kind: 'mod',
        submittedBy: v.submittedBy,
        status: status === 'published' ? 'approved' : 'pending',
      })
    }
  }
}

beforeAll(async () => {
  client = await migratedPGlite()
  const db = drizzle({ client, schema })
  database.current = db
  await seedUser('owner')
  await seedUser('someone-else')
  await seedConfig('owned-line', 'published')
  await seedConfig('owned-removed', 'removed')
  await seedMod('owned-mod', 'published', [{ versionNumber: 1, submittedBy: 'owner' }])
  await seedMod('updated-mod', 'published', [
    { versionNumber: 1, submittedBy: 'owner' },
    { versionNumber: 2, submittedBy: 'owner' },
  ])
  await seedMod('curated-mod', 'published', [{ versionNumber: 1 }])
  await seedMod('removed-mod', 'removed', [{ versionNumber: 1, submittedBy: 'owner' }])
  await seedMod('draft-mod', 'draft', [{ versionNumber: 1, submittedBy: 'owner' }])
})
afterAll(async () => {
  await client.close()
})
beforeEach(() => {
  getSession.mockReset()
})

const isAuthor = (slug: string, kind?: schema.ListingKind) =>
  getViewerIsAuthor({ data: kind ? { slug, kind } : { slug } })

describe('getViewerIsAuthor', () => {
  it('is true for the signed-in author of a published config', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('owned-line')).resolves.toBe(true)
  })

  it('is false for a signed-in user who did not write the config', async () => {
    getSession.mockResolvedValue({ user: { id: 'someone-else' } })
    await expect(isAuthor('owned-line')).resolves.toBe(false)
  })

  it('is false when signed out', async () => {
    getSession.mockResolvedValue(null)
    await expect(isAuthor('owned-line')).resolves.toBe(false)
  })

  it('is false for the author of a config that is no longer published', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('owned-removed')).resolves.toBe(false)
  })

  it('is true for the signed-in submitter of a published mod', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('owned-mod', 'mod')).resolves.toBe(true)
    await expect(isAuthor('updated-mod', 'mod')).resolves.toBe(true)
  })

  it('is false for another user or a signed-out visitor on a submitted mod', async () => {
    getSession.mockResolvedValue({ user: { id: 'someone-else' } })
    await expect(isAuthor('owned-mod', 'mod')).resolves.toBe(false)
    getSession.mockResolvedValue(null)
    await expect(isAuthor('owned-mod', 'mod')).resolves.toBe(false)
  })

  it('is false for a curated mod with no submitter', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('curated-mod', 'mod')).resolves.toBe(false)
  })

  it('is false for a submitted mod that is draft or removed', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('draft-mod', 'mod')).resolves.toBe(false)
    await expect(isAuthor('removed-mod', 'mod')).resolves.toBe(false)
  })

  it('keeps status lines and mods separate by kind', async () => {
    getSession.mockResolvedValue({ user: { id: 'owner' } })
    await expect(isAuthor('owned-line', 'mod')).resolves.toBe(false)
    await expect(isAuthor('owned-mod', 'status_line')).resolves.toBe(false)
  })
})
