import { parseArgs } from 'node:util'
import { and, eq, gt, inArray, isNotNull, ne, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { isPooledUrl } from '@/db/is-pooled'
import * as schema from '@/db/schema'
import type { AppDb } from '@/db/types'
import { requireEnv } from '@/lib/env'
import { forEachConcurrently } from '@/lib/for-each-concurrently'
import { createMemoryPreviewStore, type PreviewImageStore, r2PreviewStoreFromEnv } from '@/lib/r2'
import { type InputStep, inputStepsSchema, terminalSetupSchema } from '@/mods/curation'
import { type Surface, setsTheme } from '@/mods/footprint'
import type { FetchPlugin } from '@/mods/import'
import { MOD_SCENARIO_KEY } from '@/mods/queries'
import { terminalLine } from '@/mods/terminal-line'
import { boundRecording } from '@/render/mods/bound-recording'
import { cropModPreview } from '@/render/mods/crop'
import { e2bDesktopRecorder } from '@/render/mods/desktop/recorder'
import type { DesktopRecorder, DesktopRecording } from '@/render/mods/desktop/types'
import { createPluginFetcher } from '@/render/mods/plugin-checkout'
import {
  e2bModRecorder,
  type ModRecorder,
  type ModUnderRender,
  type Recording,
  type RecordRequest,
} from '@/render/mods/recorder'
import { DEFAULT_TERMINAL_SETUP, type TerminalSetup } from '@/render/mods/terminal'
import type { AnsiSegment } from '@/render/types'
import {
  desktopThemesToRecord,
  recordDesktopThemePreview,
  refuseDesktopLookalikes,
} from '@/themes/record-desktop-previews'
import {
  type NoThemeScreen,
  recordThemePreview,
  refuseLookalikePreviews,
  themesToRecord,
} from '@/themes/record-previews'

/**
 * Render the current version of each mod that is not removed against the `clean-main` scenario and
 * store its preview on both surfaces, the terminal and Claude Desktop, plus the mod's newest version
 * when that is not the current one, so a re-pinned version (import:mods) has previews before
 * publish-mod.ts makes it current. A submitted version whose submission was rejected or replaced is
 * skipped: it will never go live.
 *
 * Terminal: every mod is recorded in its own offline E2B sandbox, in its stored terminal setup, and
 * cropped against a baseline recording (the same session in the same terminal, typing the same
 * input steps, with no mod), shared across the run by mods with the same terminal and input steps
 * while the Claude Code version matches. A crop with no rows of its own is stored as an empty preview, which records that the mod
 * draws nothing in the terminal. Claude Desktop: the Desktop recorder frames what the mod draws
 * there, and stores the PNG, or the fact that it drew nothing. A mod whose footprint sets a theme
 * recolors the whole window, so its Desktop preview is the whole window instead.
 *
 * Themes: each terminal theme the version carries is recorded in that theme in the theme scene
 * (src/render/mods/theme-scene.ts), one session the same for every theme whatever the mod's input
 * steps and terminal, with the version's plugin loaded and every hook off, and stored as its whole
 * screen. A full run records only themes with no preview yet; `--slug` records every theme of that
 * mod again. A theme the operator unlisted (scripts/unlist-theme.ts) is never recorded. A full run records no theme, of either kind, of a version waiting as a user's
 * submission: any signed-in user can submit hundreds, so they record only when `--slug` names it. A theme's preview is refused, and any earlier one removed, when it looks the same as the
 * theme scene's baseline (no plugin, no theme: the setting didn't apply) or as another of the
 * version's themes, so the version can't publish until that is fixed.
 *
 * Desktop themes: each Desktop theme the operator declared for the version is recorded twice in
 * Claude Desktop, in the theme's own light or dark window after its switch steps, and stored as the
 * whole window with a smaller card. As for terminal themes, a full run records only themes with no
 * shot yet and `--slug` records them all again. A shot is refused, and any earlier one removed, when
 * the theme didn't apply, showed the other window, or differed between the two runs.
 *
 * Each surface's result is replaced in one statement. The surfaces are independent: a surface whose
 * run fails keeps whatever result it had, and the other surface is still stored; nothing but a
 * refused theme preview or shot is ever deleted. Refuses to run without E2B_API_KEY: a fake run would store
 * "draws nothing" over every real preview, and those results would satisfy publish's rendered check.
 *
 * AGENT USAGE (needs DATABASE_URL and E2B_API_KEY):
 *
 *   bun run render:mods                 # every mod's current and newest version
 *   bun run render:mods --slug <slug>   # one mod
 *
 * Prints one outcome per mod per surface and per theme recorded. Exit code 0 when every surface
 * rendered or drew nothing and every theme rendered, 1 when any failed.
 */

export interface RenderModsDeps {
  db: AppDb
  recorder: ModRecorder
  desktopRecorder: DesktopRecorder
  fetchPlugin: FetchPlugin
  imageStore?: PreviewImageStore
  log: (line: string) => void
}

const CONCURRENCY = 4
/** How many of one version's themes record at once, so a pack of dozens takes minutes. */
const THEME_CONCURRENCY = 4
const DESKTOP_THEME_CONCURRENCY = 2

type Outcome = { kind: 'rendered' } | { kind: 'drew nothing' } | { kind: 'failed'; reason: string }

const IN_SURFACE: Record<Surface, string> = {
  terminal: 'in the terminal',
  desktop: 'in Claude Desktop',
}

interface Target {
  slug: string
  status: schema.ModStatus
  pluginName: string
  versionId: string
  versionNumber: number
  currentVersionId: string | null
  repoUrl: string
  path: string
  commitSha: string
  /** Stored jsonb, parsed in renderTarget so a malformed row fails only its own mod. */
  inputSteps: unknown
  /** Stored jsonb like inputSteps; null records in the default terminal. */
  terminal: unknown
  footprint: schema.ModFootprint
  /** Waiting on review as a user's submission, whose themes a full run leaves to `--slug`. */
  submitted: boolean
}

async function targets(db: AppDb, slug: string | undefined): Promise<Target[]> {
  const newer = alias(schema.listingVersions, 'newer')
  const rows = await db
    .select({
      slug: schema.listings.slug,
      status: schema.listings.status,
      pluginName: schema.listings.pluginName,
      versionId: schema.listingVersions.id,
      versionNumber: schema.listingVersions.versionNumber,
      currentVersionId: schema.listings.currentVersionId,
      repoUrl: schema.listingVersions.repoUrl,
      path: schema.listingVersions.path,
      commitSha: schema.listingVersions.commitSha,
      inputSteps: schema.listingVersions.inputSteps,
      terminal: schema.listingVersions.terminal,
      footprint: schema.listingVersions.footprint,
      submitted: sql<boolean>`exists (${db
        .select({ id: schema.submissions.id })
        .from(schema.submissions)
        .where(
          and(
            eq(schema.submissions.id, schema.listingVersions.id),
            eq(schema.submissions.status, 'pending'),
          ),
        )})`,
    })
    .from(schema.listings)
    .innerJoin(schema.listingVersions, eq(schema.listingVersions.listingId, schema.listings.id))
    .where(
      and(
        eq(schema.listings.kind, 'mod'),
        ne(schema.listings.status, 'removed'),
        slug === undefined ? undefined : eq(schema.listings.slug, slug),
        notExists(
          db
            .select({ id: schema.submissions.id })
            .from(schema.submissions)
            .where(
              and(
                eq(schema.submissions.id, schema.listingVersions.id),
                inArray(schema.submissions.status, ['rejected', 'superseded']),
              ),
            ),
        ),
        or(
          eq(schema.listingVersions.id, schema.listings.currentVersionId),
          notExists(
            db
              .select({ id: newer.id })
              .from(newer)
              .where(
                and(
                  eq(newer.listingId, schema.listings.id),
                  gt(newer.versionNumber, schema.listingVersions.versionNumber),
                ),
              ),
          ),
        ),
      ),
    )
    .orderBy(schema.listings.slug, schema.listingVersions.versionNumber)
  return rows.map((row) => ({
    ...row,
    pluginName: row.pluginName ?? row.slug,
    repoUrl: row.repoUrl ?? '',
    path: row.path ?? '',
    commitSha: row.commitSha ?? '',
    footprint: row.footprint ?? { events: [], calls: [] },
  }))
}

/** The slug alone for the current version; a newer one is named by its number. */
function label(target: Target): string {
  if (target.versionId === target.currentVersionId) return target.slug
  return `${target.slug} v${target.versionNumber} (not current)`
}

type BaselineFor = (
  version: string,
  inputSteps: readonly InputStep[],
  terminal: TerminalSetup,
) => Promise<Recording>

/**
 * The baseline types the mod's input steps too, in the mod's terminal, so the turns they start crop
 * away and only what the mod drew is left. One per terminal and list of steps, shared by the mods
 * that record in the same terminal and type the same steps.
 */
function sharedBaselines(recorder: ModRecorder): BaselineFor {
  const bySetup = new Map<string, (version: string) => Promise<Recording>>()
  return (version, inputSteps, terminal) => {
    const key = JSON.stringify([terminal, inputSteps])
    const forSetup =
      bySetup.get(key) ??
      baselinesByVersion(recorder, { scene: 'mod', mod: null, inputSteps, terminal })
    bySetup.set(key, forSetup)
    return forSetup(version)
  }
}

/** One baseline per Claude Code version, recorded the first time a recording asks for it. */
function baselinesByVersion(
  recorder: ModRecorder,
  baseline: RecordRequest,
): (version: string) => Promise<Recording> {
  const record = async () => boundRecording(await recorder.record(baseline))
  const byVersion = new Map<string, Promise<Recording>>()
  let first: Promise<Recording> | undefined
  return async (version) => {
    first ??= record()
    const initial = await first
    if (initial.claudeCodeVersion === version) return initial
    const pending = byVersion.get(version) ?? record()
    byVersion.set(version, pending)
    const baseline = await pending
    if (baseline.claudeCodeVersion !== version) {
      throw new Error(
        `the baseline ran Claude Code ${baseline.claudeCodeVersion} but the mod ran ${version}`,
      )
    }
    return baseline
  }
}

/** A mod's baseline for its steps and terminal, and the theme scene's, which every theme shares. */
interface Baselines {
  mod: BaselineFor
  noTheme: NoThemeScreen
}

async function storePreview(
  db: AppDb,
  versionId: string,
  segments: AnsiSegment[],
  claudeCodeVersion: string,
) {
  const preview = { segments, claudeCodeVersion }
  await db
    .insert(schema.listingPreviews)
    .values({
      listingVersionId: versionId,
      surface: 'terminal',
      scenarioKey: MOD_SCENARIO_KEY,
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

async function storeDesktopPreview(
  db: AppDb,
  versionId: string,
  recording: DesktopRecording,
  imageStore: PreviewImageStore,
) {
  const shot = recording.kind === 'shot' ? recording : null
  const [imageKey, cardImageKey] = shot
    ? await Promise.all([imageStore.putPng(shot.png), imageStore.putPng(shot.card.png)])
    : [null, null]
  const preview = {
    desktopKind: recording.kind,
    imageKey,
    width: shot?.width ?? null,
    height: shot?.height ?? null,
    cardImageKey,
    cardWidth: shot?.card.width ?? null,
    cardHeight: shot?.card.height ?? null,
    desktopVersion: recording.desktopVersion,
    engineVersion: recording.engineVersion,
  }
  await db
    .insert(schema.listingPreviews)
    .values({
      listingVersionId: versionId,
      surface: 'desktop',
      scenarioKey: MOD_SCENARIO_KEY,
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

interface ModRequest {
  mod: ModUnderRender
  inputSteps: InputStep[]
}

interface TerminalResult {
  segments: AnsiSegment[]
  claudeCodeVersion: string
}

interface Results {
  terminal(result: TerminalResult): Promise<void>
  desktop(recording: DesktopRecording): Promise<void>
}

const storeResults = (db: AppDb, versionId: string, imageStore: PreviewImageStore): Results => ({
  terminal: (result) => storePreview(db, versionId, result.segments, result.claudeCodeVersion),
  desktop: (recording) => storeDesktopPreview(db, versionId, recording, imageStore),
})

async function renderTerminal(
  request: ModRequest,
  terminal: TerminalSetup,
  { recorder }: RenderModsDeps,
  baselineFor: BaselineFor,
  results: Results,
): Promise<Outcome> {
  const recording = boundRecording(await recorder.record({ scene: 'mod', ...request, terminal }))
  const baseline = await baselineFor(recording.claudeCodeVersion, request.inputSteps, terminal)
  const crop = cropModPreview(baseline.rows, recording.rows)
  const segments = crop.kind === 'rendered' ? crop.segments : []
  await results.terminal({ segments, claudeCodeVersion: recording.claudeCodeVersion })
  return { kind: crop.kind === 'rendered' ? 'rendered' : 'drew nothing' }
}

async function renderDesktop(
  request: ModRequest,
  footprint: schema.ModFootprint,
  { desktopRecorder }: RenderModsDeps,
  results: Results,
): Promise<Outcome> {
  const recording = await desktopRecorder.record(
    setsTheme(footprint) ? { ...request, wholeWindow: true } : request,
  )
  await results.desktop(recording)
  return { kind: recording.kind === 'shot' ? 'rendered' : 'drew nothing' }
}

const failure = (error: unknown): Outcome => ({
  kind: 'failed',
  reason: error instanceof Error ? error.message : String(error),
})

type ThemeOutcome = { key: string; surface: Surface; outcome: Outcome }

/**
 * Each theme's failure is its own: the version's other themes are still recorded. Once they all
 * have, any of the version's stored previews that look alike are refused, so the result is the same
 * whatever order the themes recorded in, and a theme recorded by an earlier run is refused too.
 */
async function renderThemes(
  target: Target,
  mod: ModUnderRender,
  { db, recorder }: RenderModsDeps,
  noTheme: NoThemeScreen,
  rerecord: boolean,
): Promise<ThemeOutcome[]> {
  const themes = await themesToRecord(db, target.versionId, { rerecord })
  const outcomes = new Map<string, Outcome>()
  await forEachConcurrently(themes, THEME_CONCURRENCY, async (theme) => {
    const outcome = await recordThemePreview(db, recorder, mod, theme, noTheme).then(
      (): Outcome => ({ kind: 'rendered' }),
      failure,
    )
    outcomes.set(theme.key, outcome)
  })
  for (const { key, matches } of await refuseLookalikePreviews(db, target.versionId)) {
    const themesNamed = `${matches.length === 1 ? 'theme' : 'themes'} ${matches.join(', ')}`
    outcomes.set(key, { kind: 'failed', reason: `looks the same as ${themesNamed}` })
  }
  return [...outcomes]
    .map(([key, outcome]) => ({ key, surface: 'terminal' as const, outcome }))
    .sort((a, b) => a.key.localeCompare(b.key))
}

async function renderDesktopThemes(
  target: Target,
  mod: ModUnderRender,
  { db, desktopRecorder }: RenderModsDeps,
  imageStore: PreviewImageStore,
  rerecord: boolean,
): Promise<ThemeOutcome[]> {
  const themes = await desktopThemesToRecord(db, target.versionId, { rerecord })
  const outcomes: ThemeOutcome[] = []
  await forEachConcurrently(themes, DESKTOP_THEME_CONCURRENCY, async (theme) => {
    const outcome = await recordDesktopThemePreview(
      db,
      desktopRecorder,
      mod,
      theme,
      imageStore,
    ).then((): Outcome => ({ kind: 'rendered' }), failure)
    outcomes.push({ key: theme.key, surface: 'desktop', outcome })
  })
  const byKey = new Map(outcomes.map((theme) => [theme.key, theme]))
  for (const { key, matches } of await refuseDesktopLookalikes(db, target.versionId)) {
    const themesNamed = `${matches.length === 1 ? 'theme' : 'themes'} ${matches.join(', ')}`
    const outcome: Outcome = { kind: 'failed', reason: `looks the same as ${themesNamed}` }
    byKey.set(key, { key, surface: 'desktop', outcome })
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
}

type TargetOutcomes = Record<Surface, Outcome> & {
  themes: ThemeOutcome[]
  /** Themes a full run left unrecorded because the plugin is a pending submission. */
  skippedThemes: number
}

/**
 * Any signed-in user can submit a plugin of hundreds of themes, and each theme costs sandboxes, so a
 * full run records a pending submission's themes only once the operator names it with `--slug`.
 */
async function submittedThemesLeft(db: AppDb, target: Target): Promise<number> {
  const options = { rerecord: false }
  const [terminal, desktop] = await Promise.all([
    themesToRecord(db, target.versionId, options),
    desktopThemesToRecord(db, target.versionId, options),
  ])
  return terminal.length + desktop.length
}

/**
 * Both surfaces and the themes need the mod's source; past that, no surface's or theme's failure
 * touches another.
 */
async function renderTarget(
  target: Target,
  deps: RenderModsDeps,
  imageStore: PreviewImageStore,
  baselines: Baselines,
  results: Results,
  rerecordThemes: boolean,
): Promise<TargetOutcomes> {
  let request: ModRequest
  let setup: TerminalSetup
  try {
    const inputSteps = inputStepsSchema.parse(target.inputSteps)
    setup =
      target.terminal === null ? DEFAULT_TERMINAL_SETUP : terminalSetupSchema.parse(target.terminal)
    const tarball = await deps.fetchPlugin(target)
    const source = { tarball, path: target.path }
    request = { mod: { source, pluginName: target.pluginName }, inputSteps }
  } catch (error) {
    return { terminal: failure(error), desktop: failure(error), themes: [], skippedThemes: 0 }
  }
  const askedFor = rerecordThemes || !target.submitted
  const [terminal, desktop, themes, desktopThemes, skippedThemes] = await Promise.all([
    renderTerminal(request, setup, deps, baselines.mod, results).catch(failure),
    renderDesktop(request, target.footprint, deps, results).catch(failure),
    askedFor ? renderThemes(target, request.mod, deps, baselines.noTheme, rerecordThemes) : [],
    askedFor ? renderDesktopThemes(target, request.mod, deps, imageStore, rerecordThemes) : [],
    askedFor ? 0 : submittedThemesLeft(deps.db, target),
  ])
  return { terminal, desktop, themes: [...themes, ...desktopThemes], skippedThemes }
}

/** `what` names the mod, or one of its themes. */
function outcomeLine(what: string, surface: Surface, outcome: Outcome): string {
  const reason = 'reason' in outcome ? `: ${outcome.reason}` : ''
  return `${outcome.kind} ${what} ${IN_SURFACE[surface]}${reason}`
}

export async function renderMods(
  options: { slug?: string },
  deps: RenderModsDeps,
): Promise<number> {
  const log = (line: string) => deps.log(terminalLine(line))
  const todo = await targets(deps.db, options.slug)
  if (options.slug !== undefined && todo.length === 0) {
    log(`no mod with slug "${options.slug}" has a current version`)
    return 1
  }

  const baselines: Baselines = {
    mod: sharedBaselines(deps.recorder),
    noTheme: baselinesByVersion(deps.recorder, { scene: 'theme', mod: null, theme: null }),
  }

  let failed = 0
  const report = (what: string, surface: Surface, outcome: Outcome) => {
    if (outcome.kind === 'failed') failed++
    log(outcomeLine(what, surface, outcome))
  }
  const imageStore = deps.imageStore ?? createMemoryPreviewStore()
  await forEachConcurrently(todo, CONCURRENCY, async (target) => {
    const outcomes = await renderTarget(
      target,
      deps,
      imageStore,
      baselines,
      storeResults(deps.db, target.versionId, imageStore),
      options.slug !== undefined,
    )
    for (const surface of ['terminal', 'desktop'] as const) {
      report(label(target), surface, outcomes[surface])
    }
    for (const { key, surface, outcome } of outcomes.themes) {
      report(`${label(target)} theme ${key}`, surface, outcome)
    }
    if (outcomes.skippedThemes > 0) {
      log(
        `skipped ${label(target)} themes: a full run records no theme of a submitted plugin, and this one has ${outcomes.skippedThemes} to record. Record them with: bun run render:mods --slug ${target.slug}`,
      )
    }
  })
  return failed === 0 ? 0 : 1
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { slug: { type: 'string' } }, strict: true })
  const url = requireEnv('DATABASE_URL')
  requireEnv('E2B_API_KEY')
  const client = postgres(url, isPooledUrl(url) ? { prepare: false } : {})
  const db = drizzle({ client, schema }) as unknown as AppDb
  try {
    return await renderMods(values, {
      db,
      recorder: e2bModRecorder,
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
      console.error(terminalLine(`[render-mods] ${err instanceof Error ? err.message : err}`))
      process.exit(1)
    },
  )
}
