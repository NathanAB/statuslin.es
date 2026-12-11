import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { FakeSandboxRunner } from '@/render/fake-runner'
import { getMySubmissionRows } from '@/review/my-submissions'
import { getDashboardRows } from '@/review/queue'
import { submitConfig } from '@/submit/submit'
import { processNextRenderJob } from '@/submit/worker'
import { insertSubmission } from '../fixtures/submission'
import { migratedPGlite } from '../helpers/test-db'

let client: PGlite
let db: ReturnType<typeof drizzle<typeof schema>>
beforeAll(async () => {
  client = await migratedPGlite()
  db = drizzle({ client, schema })
  // Seed the authors referenced by the configs FK (author_id → user.id). Two authors keep us
  // under the 10-submissions-per-author rate limit across the whole file.
  for (const id of ['u1', 'u2']) {
    await db
      .insert(schema.user)
      .values({
        id,
        name: `Author ${id}`,
        email: `${id}@test.com`,
        emailVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing()
  }
})
afterAll(async () => {
  await client.close()
})

function findByVersion(rows: Awaited<ReturnType<typeof getDashboardRows>>, versionId: string) {
  return rows.find((r) => r.version.id === versionId)
}

describe('getDashboardRows', () => {
  it('lists a submission that is still queued (not yet rendered)', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Queued',
      description: '',
      interpreter: 'bash',
      source: '#!/bin/bash\necho hi',
    })
    const row = findByVersion(await getDashboardRows(db), versionId)
    expect(row).toBeDefined()
    expect(row?.renderJob.status).toBe('queued')
    expect(row?.previews).toHaveLength(0)
  })

  it('lists a rendered (done) submission with its previews', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Done',
      description: '',
      interpreter: 'bash',
      source: '#!/bin/bash\necho done',
    })
    // The worker renders oldest-queued first, so drain any earlier queued jobs until ours is done.
    const runner = new FakeSandboxRunner({ 'clean-main': { stdout: 'x' } })
    for (let i = 0; i < 10; i++) {
      const row = findByVersion(await getDashboardRows(db), versionId)
      if (row?.renderJob.status === 'done') break
      if (!(await processNextRenderJob(db, runner))) break
    }
    const row = findByVersion(await getDashboardRows(db), versionId)
    expect(row?.renderJob.status).toBe('done')
    expect(row?.previews.length).toBeGreaterThan(0)
  })

  it('lists a failed submission with its error and attempt count', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Failed',
      description: '',
      interpreter: 'bash',
      source: 'boom',
    })
    await db
      .update(schema.renderJobs)
      .set({ status: 'failed', error: 'sandbox exploded', attempts: 2 })
      .where(eq(schema.renderJobs.versionId, versionId))
    const row = findByVersion(await getDashboardRows(db), versionId)
    expect(row?.renderJob.status).toBe('failed')
    expect(row?.renderJob.error).toBe('sandbox exploded')
    expect(row?.renderJob.attempts).toBe(2)
  })

  it('excludes versions that have been approved or rejected', async () => {
    const approved = await submitConfig(db, {
      authorId: 'u2',
      title: 'Approved',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    const rejected = await submitConfig(db, {
      authorId: 'u2',
      title: 'Rejected',
      description: '',
      interpreter: 'bash',
      source: 'y',
    })
    expect(findByVersion(await getDashboardRows(db), approved.versionId)).toBeDefined()
    expect(findByVersion(await getDashboardRows(db), rejected.versionId)).toBeDefined()
    await db
      .update(schema.submissions)
      .set({ status: 'approved' })
      .where(eq(schema.submissions.id, approved.versionId))
    await db
      .update(schema.submissions)
      .set({ status: 'rejected', rejectionReason: 'Not accepted.' })
      .where(eq(schema.submissions.id, rejected.versionId))
    expect(findByVersion(await getDashboardRows(db), approved.versionId)).toBeUndefined()
    expect(findByVersion(await getDashboardRows(db), rejected.versionId)).toBeUndefined()
  })

  it('returns one row per version even if a second render job exists', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u2',
      title: 'DupJob',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    // Simulate a stray second render-job row for the same version (no DB uniqueness enforces this).
    await db.insert(schema.renderJobs).values({ versionId })
    const matching = (await getDashboardRows(db)).filter((r) => r.version.id === versionId)
    expect(matching).toHaveLength(1)
  })

  it('orders problems first: failed, then running, then queued, then done', async () => {
    await db.delete(schema.listings)
    // Submitted in priority order, so newest-first alone would list them backwards.
    const statuses: schema.RenderJobStatus[] = ['failed', 'running', 'queued', 'done']
    for (const [index, status] of statuses.entries()) {
      const { versionId } = await submitConfig(db, {
        authorId: index < 2 ? 'u1' : 'u2',
        title: `Order ${status}`,
        description: '',
        interpreter: 'bash',
        source: `echo ${status}`,
      })
      await db
        .update(schema.renderJobs)
        .set({ status })
        .where(eq(schema.renderJobs.versionId, versionId))
    }

    const rows = await getDashboardRows(db)

    expect(rows.map((r) => r.renderJob.status)).toEqual(statuses)
  })
})

describe('getMySubmissionRows', () => {
  it('returns only the given author’s configs, with render state, any status', async () => {
    for (const id of ['me1', 'other1']) {
      await db
        .insert(schema.user)
        .values({
          id,
          name: id,
          email: `${id}@test.com`,
          emailVerified: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoNothing()
    }
    const mine = await submitConfig(db, {
      authorId: 'me1',
      title: 'Mine',
      description: '',
      interpreter: 'bash',
      source: '#!/bin/bash\necho mine',
    })
    await submitConfig(db, {
      authorId: 'other1',
      title: 'Theirs',
      description: '',
      interpreter: 'bash',
      source: '#!/bin/bash\necho theirs',
    })
    const rows = await getMySubmissionRows(db, 'me1')
    expect(rows.every((r) => r.config.authorId === 'me1')).toBe(true)
    expect(rows.some((r) => r.config.id === mine.configId)).toBe(true)
    expect(rows.some((r) => r.version.title === 'Theirs')).toBe(false)
    // render state is attached
    expect(rows.find((r) => r.config.id === mine.configId)?.renderJob.status).toBe('queued')
  })

  it('returns the latest version when a config has more than one', async () => {
    const { configId } = await submitConfig(db, {
      authorId: 'me1',
      title: 'Versioned',
      description: '',
      interpreter: 'bash',
      source: 'v1',
    })
    const [v2] = await db
      .insert(schema.listingVersions)
      .values({
        listingId: configId,
        kind: 'status_line',
        versionNumber: 2,
        title: 'Versioned',
        source: 'v2',
        interpreter: 'bash',
        contentSha256: 'sha-v2-aaaaaaaa',
      })
      .returning()
    await insertSubmission(db, v2!.id, 'me1')
    await db.insert(schema.renderJobs).values({ versionId: v2!.id })
    const row = (await getMySubmissionRows(db, 'me1')).find((r) => r.config.id === configId)
    expect(row?.version.versionNumber).toBe(2)
    expect(row?.version.source).toBe('v2')
  })

  it('returns the rejection reason without serializing admin-only email delivery fields', async () => {
    await db.insert(schema.user).values({
      id: 'me-rejected',
      name: 'Rejected author',
      email: 'me-rejected@test.com',
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const { versionId } = await submitConfig(db, {
      authorId: 'me-rejected',
      title: 'Private delivery state',
      description: '',
      interpreter: 'bash',
      source: 'echo rejected',
    })
    await db
      .update(schema.submissions)
      .set({
        status: 'rejected',
        rejectionReason: 'Remove the updater.',
        emailError: 'provider failed',
      })
      .where(eq(schema.submissions.id, versionId))

    const row = (await getMySubmissionRows(db, 'me-rejected')).find(
      (candidate) => candidate.version.id === versionId,
    )
    expect(row?.version.rejectionReason).toBe('Remove the updater.')
    expect(row?.version).not.toHaveProperty('emailError')
    expect(row?.version).not.toHaveProperty('emailSentAt')
  })
})
