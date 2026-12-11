import { and, eq, type SQL, sql } from 'drizzle-orm'
import { listings, listingVersions, renderJobs, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isCutOff, rerenderStatus } from '@/render/job-state'
import { renderConfig } from '@/render/pipeline'
import { storePreviews } from '@/render/store'
import type { Interpreter, SandboxRunner } from '@/render/types'
import type { RenderJobReport } from '@/submit/render-completed-event'

export const MAX_RENDER_ATTEMPTS = 3

export function requeueStaleJobs(db: AppDb): Promise<number> {
  return releaseCutOffJobs(db, isCutOff())
}

async function releaseCutOffJobs(db: AppDb, which: SQL | undefined): Promise<number> {
  const jobs = await db
    .select({
      id: renderJobs.id,
      attempts: renderJobs.attempts,
      networkHosts: listingVersions.networkHosts,
      submissionStatus: submissions.status,
    })
    .from(renderJobs)
    .innerJoin(listingVersions, eq(listingVersions.id, renderJobs.versionId))
    .leftJoin(submissions, eq(submissions.id, renderJobs.versionId))
    .where(which)
  let moved = 0
  for (const job of jobs) {
    const updated = await db
      .update(renderJobs)
      .set(afterCutOff(job))
      .where(and(eq(renderJobs.id, job.id), which))
      .returning({ id: renderJobs.id })
    moved += updated.length
  }
  return moved
}

function afterCutOff(job: {
  attempts: number
  networkHosts: string[] | null
  submissionStatus: string | null
}): Partial<typeof renderJobs.$inferInsert> {
  if (job.submissionStatus !== 'pending') {
    return {
      status: 'failed',
      error: 'cut off after its submission was decided',
      finishedAt: new Date(),
    }
  }
  if (job.attempts >= MAX_RENDER_ATTEMPTS) {
    return { status: 'failed', error: `cut off ${job.attempts} times`, finishedAt: new Date() }
  }
  return { status: rerenderStatus(job.networkHosts) }
}

type DrainOptions = {
  onJobFinished?: (report: RenderJobReport) => void
  stop?: AbortSignal
}

export async function processNextRenderJob(
  db: AppDb,
  runner: SandboxRunner,
  { onJobFinished, stop }: DrainOptions = {},
): Promise<string | null> {
  if (stop?.aborted) return null
  const claimed = await claimNextJob(db)
  if (!claimed) return null
  const startedMs = Date.now()
  let config: { configId: string; slug: string } | null = null
  let scenarios: RenderJobReport['scenarios'] = null
  try {
    const [row] = await db
      .select({ ver: listingVersions, slug: listings.slug })
      .from(listingVersions)
      .innerJoin(listings, eq(listings.id, listingVersions.listingId))
      .where(eq(listingVersions.id, claimed.versionId))
    if (!row) throw new Error(`status line version ${claimed.versionId} not found`)
    const { ver } = row
    const { source, interpreter, contentSha256 } = ver
    if (!source || !interpreter || !contentSha256) {
      throw new Error(`status line version ${claimed.versionId} not found`)
    }
    config = { configId: ver.listingId, slug: row.slug }
    const previews = await untilStopped(
      renderConfig(
        {
          script: source,
          interpreter: interpreter as Interpreter,
          networkHosts: ver.networkHosts ?? [],
          readsClaudeToken: ver.readsClaudeToken ?? false,
        },
        runner,
      ),
      stop,
    )
    await storePreviews(db, contentSha256, previews)
    await db
      .update(renderJobs)
      .set({ status: 'done', finishedAt: new Date() })
      .where(isStillClaimed(claimed))
    scenarios = previews.map(({ exitCode, timedOut }) => ({ exitCode, timedOut }))
  } catch (error) {
    if (error instanceof DrainStopped) {
      await releaseCutOffJobs(db, isStillClaimed(claimed))
      return null
    }
    await db
      .update(renderJobs)
      .set({ status: 'failed', error: failureMessage(error), finishedAt: new Date() })
      .where(isStillClaimed(claimed))
  }
  onJobFinished?.({
    configId: config?.configId ?? null,
    versionId: claimed.versionId,
    slug: config?.slug ?? null,
    durationMs: Date.now() - startedMs,
    scenarios,
  })
  return claimed.id
}

export async function drainRenderJobs(
  db: AppDb,
  runner: SandboxRunner,
  options: DrainOptions = {},
): Promise<{ processed: number; cutOff: number }> {
  const cutOff = await requeueStaleJobs(db)
  let processed = 0
  while (await processNextRenderJob(db, runner, options)) processed++
  return { processed, cutOff }
}

class DrainStopped extends Error {}

function failureMessage(error: unknown): string {
  const message = String(error instanceof Error && error.cause !== undefined ? error.cause : error)
  return message.replaceAll('\u0000', '').slice(0, 2000)
}

function untilStopped<T>(work: Promise<T>, stop: AbortSignal | undefined): Promise<T> {
  if (!stop) return work
  return new Promise((resolve, reject) => {
    const onStop = () => reject(new DrainStopped())
    if (stop.aborted) return onStop()
    stop.addEventListener('abort', onStop, { once: true })
    work.then(resolve, reject).finally(() => stop.removeEventListener('abort', onStop))
  })
}

export async function queueDepthStats(
  db: AppDb,
): Promise<{ queuedRemaining: number; oldestQueuedAgeSec: number }> {
  const rows = await db
    .select({
      count: sql<number>`count(*)::int`,
      oldest: sql<Date | null>`min(${renderJobs.createdAt})`,
    })
    .from(renderJobs)
    .where(eq(renderJobs.status, 'queued'))
  const { count, oldest } = rows[0] ?? { count: 0, oldest: null }
  const oldestQueuedAgeSec = oldest
    ? Math.floor((Date.now() - new Date(oldest).getTime()) / 1000)
    : 0
  return { queuedRemaining: count, oldestQueuedAgeSec }
}

async function claimNextJob(db: AppDb): Promise<JobClaim | null> {
  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: renderJobs.id })
      .from(renderJobs)
      .where(eq(renderJobs.status, 'queued'))
      .orderBy(renderJobs.createdAt)
      .limit(1)
      .for('update', { skipLocked: true })
    if (!next) return null
    const startedAt = new Date()
    const [claimed] = await tx
      .update(renderJobs)
      .set({ status: 'running', startedAt, attempts: sql`${renderJobs.attempts} + 1` })
      .where(eq(renderJobs.id, next.id))
      .returning({ id: renderJobs.id, versionId: renderJobs.versionId })
    return claimed ? { ...claimed, startedAt } : null
  })
}

type JobClaim = { id: string; versionId: string; startedAt: Date }

function isStillClaimed(claim: JobClaim) {
  return and(
    eq(renderJobs.id, claim.id),
    eq(renderJobs.status, 'running'),
    eq(renderJobs.startedAt, claim.startedAt),
  )
}
