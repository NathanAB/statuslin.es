import type { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '@/db/schema'
import { FakeSandboxRunner } from '@/render/fake-runner'
import { STALE_RUNNING_JOB_MS } from '@/render/job-state'
import {
  approveAndEmailVersion,
  approveVersion,
  findReviewedItem,
  rejectAndEmailVersion,
  rejectVersion,
  requeueRenderJob,
  runNetworkPreview,
  setReadsClaudeToken,
} from '@/review/decide'
import { submitConfig } from '@/submit/submit'
import { processNextRenderJob } from '@/submit/worker'
import { insertSubmission } from '../fixtures/submission'
import { migratedPGlite } from '../helpers/test-db'

async function seedVersionWithJob(
  db: ReturnType<typeof drizzle<typeof schema>>,
  opts: { status: schema.RenderJobStatus; networkHosts: string[] },
): Promise<string> {
  // assumes an author 'u1' is seeded in beforeAll, like the other DB tests
  const [cfg] = await db
    .insert(schema.listings)
    .values({
      kind: 'status_line',
      slug: `s-${Date.now()}-${Math.random()}`,
      authorId: 'u1',
      status: 'draft',
    })
    .returning()
  if (!cfg) throw new Error('no config')
  const [ver] = await db
    .insert(schema.listingVersions)
    .values({
      listingId: cfg.id,
      kind: 'status_line',
      versionNumber: 1,
      title: 'T',
      source: '#!/bin/bash\necho hi',
      interpreter: 'bash',
      contentSha256: `sha-${Math.random()}`,
      networkHosts: opts.networkHosts,
    })
    .returning()
  if (!ver) throw new Error('no version')
  await insertSubmission(db, ver.id, 'u1')
  await db.insert(schema.renderJobs).values({ versionId: ver.id, status: opts.status })
  return ver.id
}

let client: PGlite
let db: ReturnType<typeof drizzle<typeof schema>>
beforeAll(async () => {
  client = await migratedPGlite()
  db = drizzle({ client, schema })
  // Seed the author referenced by the configs FK (author_id → user.id)
  await db
    .insert(schema.user)
    .values({
      id: 'u1',
      name: 'Author One',
      email: 'author1@test.com',
      emailVerified: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
})
afterAll(async () => {
  await client.close()
})
// Each test submits as the shared author 'u1'; clear configs between tests so the per-author
// rate limit doesn't accumulate across them (cascades to versions, render jobs, votes, copies).
beforeEach(async () => {
  await db.delete(schema.listings)
})

describe('approveVersion', () => {
  it('approves the version and publishes the config after render is done', async () => {
    const { configId, versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'A',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await processNextRenderJob(db, new FakeSandboxRunner())
    await approveVersion(db, versionId, 'admin1')
    const vRows = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    const v = vRows[0]
    expect(v?.status).toBe('approved')
    expect(v?.reviewedBy).toBe('admin1')
    const cRows = await db.select().from(schema.listings).where(eq(schema.listings.id, configId))
    const c = cRows[0]
    expect(c?.status).toBe('published')
    expect(c?.currentVersionId).toBe(versionId)
  })

  it('throws if the render job is not done', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'B',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await expect(approveVersion(db, versionId, 'admin1')).rejects.toMatchObject({ status: 409 })
  })
})

describe('approval email delivery', () => {
  it('emails the verified author after publishing and records emailSentAt', async () => {
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, 'u1'))
    const { configId, versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Approved status line',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await processNextRenderJob(db, new FakeSandboxRunner())
    const send = vi.fn().mockResolvedValue({ id: 'email_approved' })

    const result = await approveAndEmailVersion(db, versionId, 'admin1', send)

    expect(result).toEqual({ delivery: 'sent' })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId,
        authorName: 'Author One',
        authorEmail: 'author1@test.com',
        title: 'Approved status line',
      }),
    )
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({
      status: 'approved',
      emailError: null,
    })
    expect(version?.emailSentAt).toBeInstanceOf(Date)
    const [config] = await db.select().from(schema.listings).where(eq(schema.listings.id, configId))
    expect(config?.status).toBe('published')
    expect(config?.currentVersionId).toBe(versionId)
  })

  it('keeps the version published and records emailError when delivery fails', async () => {
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, 'u1'))
    const { configId, versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Published despite email',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await processNextRenderJob(db, new FakeSandboxRunner())

    const result = await approveAndEmailVersion(
      db,
      versionId,
      'admin1',
      vi.fn().mockRejectedValue(new Error('Resend unavailable')),
    )

    expect(result).toEqual({ delivery: 'failed' })
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({
      status: 'approved',
      emailSentAt: null,
      emailError: 'Resend unavailable',
    })
    const [config] = await db.select().from(schema.listings).where(eq(schema.listings.id, configId))
    expect(config?.status).toBe('published')
    expect(config?.currentVersionId).toBe(versionId)
  })

  it('marks delivery unavailable without calling the sender for an unverified email', async () => {
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, 'u1'))
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'No verified approval email',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await processNextRenderJob(db, new FakeSandboxRunner())
    const send = vi.fn()

    const result = await approveAndEmailVersion(db, versionId, 'admin1', send)

    expect(result).toEqual({ delivery: 'unavailable' })
    expect(send).not.toHaveBeenCalled()
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({ status: 'approved', emailSentAt: null, emailError: null })
  })
})

describe('rejectVersion', () => {
  it('rejects the version, leaves the config unpublished', async () => {
    const { configId, versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'R',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await rejectVersion(db, versionId, 'admin1', 'The script needs changes.')
    const vRows = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    const v = vRows[0]
    expect(v?.status).toBe('rejected')
    const cRows = await db.select().from(schema.listings).where(eq(schema.listings.id, configId))
    const c = cRows[0]
    expect(c?.status).toBe('draft')
  })

  it('requires a non-blank rejection reason', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Blank reason',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })

    await expect(rejectVersion(db, versionId, 'admin1', '   ')).rejects.toMatchObject({
      status: 400,
    })
  })

  it('rejects a reason longer than 2,000 characters', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Long reason',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })

    await expect(rejectVersion(db, versionId, 'admin1', 'x'.repeat(2001))).rejects.toMatchObject({
      status: 400,
    })
  })

  it('stores a trimmed rejection reason', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Stored reason',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })

    await rejectVersion(db, versionId, 'admin1', '  Remove the updater.  ')

    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Remove the updater.',
    })
  })

  it('throws when rejecting a non-existent version', async () => {
    await expect(
      rejectVersion(db, '00000000-0000-0000-0000-000000000000', 'admin1', 'Not accepted.'),
    ).rejects.toThrow('version not in a reviewable (pending) state')
  })
})

describe('rejection email delivery', () => {
  it('emails the verified author and records emailSentAt', async () => {
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, 'u1'))
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Email success',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    const send = vi.fn().mockResolvedValue({ id: 'email_123' })

    const result = await rejectAndEmailVersion(db, versionId, 'admin1', 'Remove the updater.', send)

    expect(result).toEqual({ delivery: 'sent' })
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId,
        authorName: 'Author One',
        authorEmail: 'author1@test.com',
        title: 'Email success',
        reason: 'Remove the updater.',
      }),
    )
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({
      status: 'rejected',
      emailError: null,
    })
    expect(version?.emailSentAt).toBeInstanceOf(Date)
  })

  it('keeps the rejection and records emailError when delivery fails', async () => {
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, 'u1'))
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Email failure',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    const send = vi.fn().mockRejectedValue(new Error('Resend unavailable'))

    const result = await rejectAndEmailVersion(db, versionId, 'admin1', 'Fix it.', send)

    expect(result).toEqual({ delivery: 'failed' })
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Fix it.',
      emailSentAt: null,
      emailError: 'Resend unavailable',
    })
  })

  it('marks delivery unavailable without calling the sender for an unverified email', async () => {
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, 'u1'))
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'No verified email',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    const send = vi.fn()

    const result = await rejectAndEmailVersion(db, versionId, 'admin1', 'Fix it.', send)

    expect(result).toEqual({ delivery: 'unavailable' })
    expect(send).not.toHaveBeenCalled()
    const [version] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(version).toMatchObject({ status: 'rejected', emailSentAt: null, emailError: null })
  })
})

describe('requeueRenderJob', () => {
  it('resets a failed render job to queued, clearing error/attempts/finishedAt', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'Requeue',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await db
      .update(schema.renderJobs)
      .set({ status: 'failed', error: 'boom', attempts: 3, finishedAt: new Date() })
      .where(eq(schema.renderJobs.versionId, versionId))

    await requeueRenderJob(db, versionId)

    const [job] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    expect(job?.status).toBe('queued')
    expect(job?.error).toBeNull()
    expect(job?.attempts).toBe(0)
    expect(job?.finishedAt).toBeNull()
  })

  it('accepts a job already queued, such as one a stopping machine put back, so a drain starts it', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'PutBack',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await db
      .update(schema.renderJobs)
      .set({ attempts: 1 })
      .where(eq(schema.renderJobs.versionId, versionId))

    await expect(requeueRenderJob(db, versionId)).resolves.toBeUndefined()

    const [job] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    expect(job).toMatchObject({ status: 'queued', attempts: 1 })
  })

  it('throws when there is no render job for the version', async () => {
    await expect(requeueRenderJob(db, '00000000-0000-0000-0000-000000000000')).rejects.toThrow()
  })

  it('refuses to re-queue an already-done render job', async () => {
    const { versionId } = await submitConfig(db, {
      authorId: 'u1',
      title: 'AlreadyDone',
      description: '',
      interpreter: 'bash',
      source: 'x',
    })
    await db
      .update(schema.renderJobs)
      .set({ status: 'done', finishedAt: new Date() })
      .where(eq(schema.renderJobs.versionId, versionId))

    await expect(requeueRenderJob(db, versionId)).rejects.toThrow()

    const [job] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    expect(job?.status).toBe('done')
  })
})

describe('requeueRenderJob on a cut-off render', () => {
  async function seedRunning(networkHosts: string[], startedAt: Date): Promise<string> {
    const versionId = await seedVersionWithJob(db, { status: 'running', networkHosts })
    await db
      .update(schema.renderJobs)
      .set({ startedAt, attempts: 2 })
      .where(eq(schema.renderJobs.versionId, versionId))
    return versionId
  }
  const cutOff = () => new Date(Date.now() - STALE_RUNNING_JOB_MS - 1000)

  async function job(versionId: string) {
    const [row] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    return row
  }

  it('re-queues an offline job running longer than the time limit', async () => {
    const versionId = await seedRunning([], cutOff())

    await requeueRenderJob(db, versionId)

    expect(await job(versionId)).toMatchObject({ status: 'queued', attempts: 0 })
  })

  it('sends a network job running longer than the time limit to held, never queued', async () => {
    const versionId = await seedRunning(['wttr.in'], cutOff())

    await requeueRenderJob(db, versionId)

    expect(await job(versionId)).toMatchObject({ status: 'held', attempts: 0 })
  })

  it('refuses a job that may still be rendering on another machine', async () => {
    const versionId = await seedRunning([], new Date(Date.now() - 60_000))

    await expect(requeueRenderJob(db, versionId)).rejects.toThrow(/15 minutes/)

    expect(await job(versionId)).toMatchObject({ status: 'running', attempts: 2 })
  })
})

describe('runNetworkPreview', () => {
  it('promotes a held job to queued', async () => {
    const versionId = await seedVersionWithJob(db, { status: 'held', networkHosts: ['wttr.in'] })
    await runNetworkPreview(db, versionId)
    const [job] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    expect(job?.status).toBe('queued')
  })

  it('refuses when the job is not held', async () => {
    const versionId = await seedVersionWithJob(db, { status: 'done', networkHosts: ['wttr.in'] })
    await expect(runNetworkPreview(db, versionId)).rejects.toThrow(/held/i)
  })
})

describe('requeueRenderJob held-job invariant', () => {
  it('refuses to re-queue a held job', async () => {
    const versionId = await seedVersionWithJob(db, { status: 'held', networkHosts: ['wttr.in'] })
    await expect(requeueRenderJob(db, versionId)).rejects.toThrow()
    const [job] = await db
      .select()
      .from(schema.renderJobs)
      .where(eq(schema.renderJobs.versionId, versionId))
    expect(job?.status).toBe('held') // untouched
  })
})

describe('setReadsClaudeToken', () => {
  it('setReadsClaudeToken flips the stored flag', async () => {
    const versionId = await seedVersionWithJob(db, { status: 'queued', networkHosts: [] })
    await setReadsClaudeToken(db, versionId, true, 'u1')
    const [ver] = await db
      .select()
      .from(schema.listingVersions)
      .where(eq(schema.listingVersions.id, versionId))
    const [submission] = await db
      .select()
      .from(schema.submissions)
      .where(eq(schema.submissions.id, versionId))
    expect(ver?.readsClaudeToken).toBe(true)
    expect(submission?.reviewedBy).toBe('u1')
  })
})

describe('findReviewedItem', () => {
  it('returns the id and slug of the config a version belongs to', async () => {
    const versionId = await seedVersionWithJob(db, { status: 'done', networkHosts: [] })
    const [ver] = await db
      .select({ configId: schema.listingVersions.listingId, slug: schema.listings.slug })
      .from(schema.listingVersions)
      .innerJoin(schema.listings, eq(schema.listings.id, schema.listingVersions.listingId))
      .where(eq(schema.listingVersions.id, versionId))
    expect(await findReviewedItem(db, versionId)).toEqual({
      kind: 'status_line',
      configId: ver?.configId,
      slug: ver?.slug,
    })
  })
  it('returns undefined for an unknown version', async () => {
    expect(await findReviewedItem(db, '00000000-0000-4000-8000-000000000000')).toBeUndefined()
  })
})
