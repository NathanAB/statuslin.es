import { and, eq } from 'drizzle-orm'
import { listingPreviews } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { AnsiSegment, BehaviorTrace, RenderedPreview } from './types'

export async function storePreviews(
  db: AppDb,
  scriptSha: string,
  items: RenderedPreview[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(listingPreviews)
      .where(and(eq(listingPreviews.scriptSha, scriptSha), eq(listingPreviews.surface, 'terminal')))
    if (items.length === 0) return
    await tx.insert(listingPreviews).values(
      items.map((p) => ({
        scriptSha,
        surface: 'terminal' as const,
        scenarioKey: p.scenarioKey,
        segments: p.segments,
        rawStdout: p.rawStdout,
        exitCode: p.exitCode,
        timedOut: p.timedOut,
        trace: p.trace,
      })),
    )
  })
}

export async function getPreviews(db: AppDb, scriptSha: string): Promise<RenderedPreview[]> {
  const rows = await db
    .select()
    .from(listingPreviews)
    .where(and(eq(listingPreviews.scriptSha, scriptSha), eq(listingPreviews.surface, 'terminal')))
  return rows.map((r) => ({
    scenarioKey: r.scenarioKey,
    segments: (r.segments ?? []) as AnsiSegment[],
    rawStdout: r.rawStdout ?? '',
    exitCode: r.exitCode ?? 0,
    timedOut: r.timedOut ?? false,
    trace: (r.trace ?? {}) as BehaviorTrace,
  }))
}
