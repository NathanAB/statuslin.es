import { parseArgs } from 'node:util'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { isPooledUrl } from '@/db/is-pooled'
import * as schema from '@/db/schema'
import type { AppDb } from '@/db/types'
import { configDesktopPreviewJoin, STATUS_LINE_DESKTOP_SCENARIO } from '@/gallery/desktop-preview'
import { requireEnv } from '@/lib/env'
import { forEachConcurrently } from '@/lib/for-each-concurrently'
import { createMemoryPreviewStore, type PreviewImageStore, r2PreviewStoreFromEnv } from '@/lib/r2'
import { STATUSLINE_ANYWHERE_MOD_SLUG } from '@/lib/statusline-anywhere'
import { inputStepsSchema } from '@/mods/curation'
import type { FetchPlugin } from '@/mods/import'
import { terminalLine } from '@/mods/terminal-line'
import type { DesktopVersions } from '@/render/mods/desktop/desktop-sandbox'
import { e2bDesktopRecorder } from '@/render/mods/desktop/recorder'
import { realAnthropicHost } from '@/render/mods/desktop/session'
import type {
  DesktopRecorder,
  DesktopRecording,
  DesktopRecordRequest,
  StatusLineScript,
} from '@/render/mods/desktop/types'
import { createPluginFetcher } from '@/render/mods/plugin-checkout'
import { INTERPRETERS, type Interpreter } from '@/render/types'

/**
 * Record how each published status line looks in Claude Desktop: drawn above the prompt by
 * statusline-anywhere, the mod that runs your `statusLine` command there, at the commit its
 * current mod version pins. Each status line is recorded in its own E2B Desktop sandbox and framed
 * against one no-mod baseline, and the band above the prompt is stored, or the fact that it drew
 * nothing (it printed nothing for Desktop's input). A status line's sandbox reaches only the hosts
 * the admin approved for it (ADR 0008), and the Anthropic usage mock answers a Claude token read.
 *
 * Records the current version of every published status line whose stored result was made with
 * another Desktop, engine or statusline-anywhere commit than now, or that has none. A status line
 * that needs a real Anthropic host is skipped: Desktop holds a fake key, so it never reaches one.
 * Each result is replaced in one statement; a recording that fails keeps the old result.
 * Refuses to run without E2B_API_KEY: a fake run would store "draws nothing" over every real shot.
 *
 * AGENT USAGE (needs DATABASE_URL and E2B_API_KEY; GITHUB_TOKEN is optional):
 *
 *   bun run render:status-line-desktop                 # every status line out of date
 *   bun run render:status-line-desktop --slug <slug>   # one status line, if out of date
 *   bun run render:status-line-desktop --all           # re-record every status line
 *
 * Prints one outcome per published status line. Exit code 0 when every recording stored a shot or
 * drew nothing, 1 when any failed or statusline-anywhere has no current version.
 */

export interface RenderStatusLineDesktopDeps {
  db: AppDb
  desktopRecorder: DesktopRecorder & {
    baseline(inputSteps: DesktopRecordRequest['inputSteps']): Promise<DesktopVersions>
  }
  fetchPlugin: FetchPlugin
  imageStore?: PreviewImageStore
  log: (line: string) => void
}

const CONCURRENCY = 4

type RecordedWith = DesktopVersions & { modCommitSha: string }

async function statuslineAnywhere(db: AppDb) {
  const [row] = await db
    .select({
      pluginName: schema.listings.pluginName,
      repoUrl: schema.listingVersions.repoUrl,
      path: schema.listingVersions.path,
      commitSha: schema.listingVersions.commitSha,
      inputSteps: schema.listingVersions.inputSteps,
    })
    .from(schema.listings)
    .innerJoin(
      schema.listingVersions,
      eq(schema.listingVersions.id, schema.listings.currentVersionId),
    )
    .where(
      and(eq(schema.listings.kind, 'mod'), eq(schema.listings.slug, STATUSLINE_ANYWHERE_MOD_SLUG)),
    )
  if (!row?.pluginName || !row.repoUrl || !row.commitSha) return null
  return {
    pluginName: row.pluginName,
    repoUrl: row.repoUrl,
    path: row.path ?? '',
    commitSha: row.commitSha,
    inputSteps: row.inputSteps,
  }
}

async function targets(db: AppDb, slug: string | undefined) {
  const rows = await db
    .select({
      slug: schema.listings.slug,
      versionId: schema.listingVersions.id,
      source: schema.listingVersions.source,
      interpreter: schema.listingVersions.interpreter,
      networkHosts: schema.listingVersions.networkHosts,
      readsClaudeToken: schema.listingVersions.readsClaudeToken,
      stored: {
        desktopVersion: schema.listingPreviews.desktopVersion,
        engineVersion: schema.listingPreviews.engineVersion,
        modCommitSha: schema.listingPreviews.modCommitSha,
      },
    })
    .from(schema.listings)
    .innerJoin(
      schema.listingVersions,
      and(
        eq(schema.listingVersions.id, schema.listings.currentVersionId),
        eq(schema.listingVersions.listingId, schema.listings.id),
      ),
    )
    .leftJoin(schema.listingPreviews, configDesktopPreviewJoin)
    .where(
      and(
        eq(schema.listings.kind, 'status_line'),
        eq(schema.listings.status, 'published'),
        slug === undefined ? undefined : eq(schema.listings.slug, slug),
      ),
    )
    .orderBy(schema.listings.slug)
  return rows.map((row) => ({
    ...row,
    source: row.source ?? '',
    interpreter: row.interpreter ?? 'bash',
    stored:
      row.stored?.desktopVersion && row.stored.engineVersion && row.stored.modCommitSha
        ? {
            desktopVersion: row.stored.desktopVersion,
            engineVersion: row.stored.engineVersion,
            modCommitSha: row.stored.modCommitSha,
          }
        : null,
  }))
}

type Target = Awaited<ReturnType<typeof targets>>[number]

const isCurrent = (stored: RecordedWith | null, now: RecordedWith) =>
  stored !== null &&
  stored.desktopVersion === now.desktopVersion &&
  stored.engineVersion === now.engineVersion &&
  stored.modCommitSha === now.modCommitSha

function interpreterOf(value: string): Interpreter {
  const interpreter = INTERPRETERS.find((known) => known === value)
  if (!interpreter) throw new Error(`unknown interpreter "${value}"`)
  return interpreter
}

function statusLineOf(target: Target): StatusLineScript {
  return {
    source: target.source,
    interpreter: interpreterOf(target.interpreter),
    networkHosts: target.networkHosts,
    readsClaudeToken: target.readsClaudeToken,
  }
}

async function store(
  db: AppDb,
  versionId: string,
  recording: DesktopRecording,
  modCommitSha: string,
  imageStore: PreviewImageStore,
) {
  const card = recording.kind === 'shot' ? recording.card : null
  const imageKey = card ? await imageStore.putPng(card.png) : null
  const preview = {
    desktopKind: recording.kind,
    imageKey,
    width: card?.width ?? null,
    height: card?.height ?? null,
    desktopVersion: recording.desktopVersion,
    engineVersion: recording.engineVersion,
    modCommitSha,
  }
  await db
    .insert(schema.listingPreviews)
    .values({
      listingVersionId: versionId,
      surface: 'desktop',
      scenarioKey: STATUS_LINE_DESKTOP_SCENARIO,
      ...preview,
    })
    .onConflictDoUpdate({
      target: [
        schema.listingPreviews.listingVersionId,
        schema.listingPreviews.surface,
        schema.listingPreviews.scenarioKey,
      ],
      targetWhere: isNotNull(schema.listingPreviews.listingVersionId),
      set: { ...preview, createdAt: sql`now()` },
    })
}

export async function renderStatusLineDesktop(
  options: { slug?: string; all?: boolean },
  deps: RenderStatusLineDesktopDeps,
): Promise<number> {
  const log = (line: string) => deps.log(terminalLine(line))
  const mod = await statuslineAnywhere(deps.db)
  if (!mod) {
    log(
      `the ${STATUSLINE_ANYWHERE_MOD_SLUG} mod has no current version; import it first (import:mods)`,
    )
    return 1
  }
  const published = await targets(deps.db, options.slug)
  if (options.slug !== undefined && published.length === 0) {
    log(`no published status line with slug "${options.slug}"`)
    return 1
  }

  const tarball = await deps.fetchPlugin(mod)
  const request: Omit<DesktopRecordRequest, 'statusLine'> = {
    mod: { source: { tarball, path: mod.path }, pluginName: mod.pluginName },
    inputSteps: inputStepsSchema.parse(mod.inputSteps),
  }
  const now = {
    ...(await deps.desktopRecorder.baseline(request.inputSteps)),
    modCommitSha: mod.commitSha,
  }

  const todo: Target[] = []
  for (const target of published) {
    if (realAnthropicHost(statusLineOf(target))) {
      log(`skipped ${target.slug}: needs an Anthropic host; no Desktop shot`)
    } else if (!options.all && isCurrent(target.stored, now)) {
      log(`up to date ${target.slug} in Claude Desktop`)
    } else {
      todo.push(target)
    }
  }

  const imageStore = deps.imageStore ?? createMemoryPreviewStore()
  let failed = 0
  await forEachConcurrently(todo, CONCURRENCY, async (target) => {
    try {
      const recording = await deps.desktopRecorder.record({
        ...request,
        statusLine: statusLineOf(target),
      })
      await store(deps.db, target.versionId, recording, now.modCommitSha, imageStore)
      log(
        `${recording.kind === 'shot' ? 'rendered' : 'drew nothing'} ${target.slug} in Claude Desktop`,
      )
    } catch (error) {
      failed++
      const reason = error instanceof Error ? error.message : String(error)
      log(`failed ${target.slug} in Claude Desktop: ${reason}`)
    }
  })
  return failed === 0 ? 0 : 1
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { slug: { type: 'string' }, all: { type: 'boolean' } },
    strict: true,
  })
  const url = requireEnv('DATABASE_URL')
  requireEnv('E2B_API_KEY')
  const client = postgres(url, isPooledUrl(url) ? { prepare: false } : {})
  const db = drizzle({ client, schema }) as unknown as AppDb
  try {
    return await renderStatusLineDesktop(values, {
      db,
      desktopRecorder: e2bDesktopRecorder(),
      fetchPlugin: createPluginFetcher(),
      imageStore: r2PreviewStoreFromEnv(),
      log: (line) => console.log(line),
    })
  } finally {
    await client.end()
  }
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(
        terminalLine(`[render-status-line-desktop] ${err instanceof Error ? err.message : err}`),
      )
      process.exit(1)
    },
  )
}
