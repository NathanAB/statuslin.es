export * from './auth-schema'

import { type AnyColumn, isNotNull, type SQL, sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { type CardSurface, TERMINAL_CARD_SURFACE } from '../lib/card-surface'
import type { DesktopRecording } from '../render/mods/desktop/types'
import type { TerminalSetup } from '../render/mods/terminal'
import type { AnsiSegment, BehaviorTrace } from '../render/types'
import {
  THEME_KEY,
  THEME_KEY_MAX,
  THEME_KINDS,
  THEME_NAME_MAX,
  THEME_WINDOWS,
  type ThemeKind,
  type ThemeWindow,
} from '../themes/theme'
import { user } from './auth-schema'

export const LISTING_KINDS = ['status_line', 'mod'] as const
export type ListingKind = (typeof LISTING_KINDS)[number]

export const LISTING_STATUSES = ['draft', 'published', 'removed'] as const
export type ListingStatus = (typeof LISTING_STATUSES)[number]
export type ModStatus = ListingStatus

export const SUBMISSION_STATUSES = ['pending', 'approved', 'rejected', 'superseded'] as const
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number]
export type SubmissionKind = ListingKind

export const PREVIEW_SURFACES = ['terminal', 'desktop'] as const
export type PreviewSurface = (typeof PREVIEW_SURFACES)[number]

export const RENDER_JOB_STATUSES = ['queued', 'held', 'running', 'done', 'failed'] as const
export type RenderJobStatus = (typeof RENDER_JOB_STATUSES)[number]

/** What a mod touches, as `claude plugin validate --json` reports it. */
export type ModFootprint = { events: string[]; calls: string[] }
export type ModInputSteps = unknown[]

/** Claude Code's plugin id rule (src/mods/curation.ts): a slug lands in marketplace entries and shell commands. */
const PLUGIN_ID = '^[A-Za-z0-9][A-Za-z0-9._-]*$'

const inList = (column: AnyColumn, values: readonly string[]): SQL =>
  sql`${column} IN (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`

const pluginIdCheck = (column: AnyColumn): SQL => sql`${column} ~ ${sql.raw(`'${PLUGIN_ID}'`)}`
const commitShaCheck = (column: AnyColumn): SQL => sql`${column} ~ '^[0-9a-f]{40}$'`
const repoUrlCheck = (column: AnyColumn): SQL =>
  sql`${column} ~ '^https://github\\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' AND ${column} !~* '(\\.git|/\\.{1,2})$'`
const pluginPathCheck = (column: AnyColumn): SQL =>
  sql`${column} ~ '^([A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*)?$' AND ${column} !~ '(^|/)\\.{1,2}(/|$)'`

/**
 * 1. Unified catalog table for both status lines (`kind = 'status_line'`) and mods (`kind = 'mod'`).
 * Mod slugs are immutable once out of draft (`listings_slug_immutable` trigger in 0054).
 * `current_version_id` is enforced to belong to this listing via deferred FK `listings_current_version_fk`.
 */
export const listings = pgTable(
  'listings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').$type<ListingKind>().notNull(),
    slug: text('slug').notNull(),
    /** plugin.json's name (mods only; null for status lines). */
    pluginName: text('plugin_name'),
    title: text('title').notNull().default(''),
    description: text('description').notNull().default(''),
    /** Submitter's user id (non-null for status lines; nullable for curated mods). */
    authorId: text('author_id').references(() => user.id, { onDelete: 'cascade' }),
    /** GitHub login of the author (non-empty for mods; optional cache for status lines). */
    authorGithub: text('author_github').notNull().default(''),
    status: text('status').$type<ListingStatus>().notNull().default('draft'),
    currentVersionId: uuid('current_version_id'),
    /** Curated facet tags from src/gallery/facets.ts. */
    tags: jsonb('tags').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Materialized filter tags: curated `tags` ∪ derived tags from the live version. */
    allTags: jsonb('all_tags').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    copyCount: integer('copy_count').notNull().default(0),
    /** Set once at first approval; an update moves only currentVersionId. */
    firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('listings_kind_slug_uq').on(t.kind, t.slug),
    index('listings_kind_status_idx').on(t.kind, t.status),
    index('listings_author_created_idx').on(t.authorId, t.createdAt),
    index('listings_all_tags_gin').using('gin', t.allTags),
    check('listings_kind_check', inList(t.kind, LISTING_KINDS)),
    check('listings_status_check', inList(t.status, LISTING_STATUSES)),
    check(
      'listings_kind_shape_check',
      sql`((${t.kind} = 'status_line' AND ${t.authorId} IS NOT NULL AND ${t.pluginName} IS NULL) OR (${t.kind} = 'mod' AND ${t.pluginName} IS NOT NULL AND ${pluginIdCheck(t.slug)} AND ${pluginIdCheck(t.pluginName)})) IS TRUE`,
    ),
  ],
)

/** 2. Immutable versions of a listing (status line script revision or pinned mod commit). */
export const listingVersions = pgTable(
  'listing_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ListingKind>().notNull(),
    versionNumber: integer('version_number').notNull(),
    title: text('title').notNull().default(''),
    description: text('description').notNull().default(''),
    license: text('license'),
    generatedContent: jsonb('generated_content'),
    // Status line fields (populated when kind = 'status_line')
    source: text('source'),
    interpreter: text('interpreter'),
    contentSha256: text('content_sha256'),
    sourceHtml: text('source_html'),
    networkHosts: jsonb('network_hosts').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    readsClaudeToken: boolean('reads_claude_token').notNull().default(false),
    sourceUrl: text('source_url'),
    // Mod fields (populated when kind = 'mod')
    repoUrl: text('repo_url'),
    path: text('path'),
    commitSha: text('commit_sha'),
    pluginVersion: text('plugin_version'),
    footprint: jsonb('footprint').$type<ModFootprint>(),
    hooksModules: jsonb('hooks_modules').$type<string[]>(),
    validatedWith: text('validated_with'),
    inputSteps: jsonb('input_steps').$type<ModInputSteps>().notNull().default(sql`'[]'::jsonb`),
    cardSurface: text('card_surface').$type<CardSurface>(),
    terminal: jsonb('terminal').$type<TerminalSetup>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('listing_versions_id_listing_uq').on(t.id, t.listingId),
    uniqueIndex('listing_versions_listing_version_uq').on(t.listingId, t.versionNumber),
    uniqueIndex('listing_versions_mod_source_uq')
      .on(t.listingId, t.repoUrl, t.path, t.commitSha)
      .where(sql`${t.kind} = 'mod'`),
    index('listing_versions_sha_idx').on(t.contentSha256).where(isNotNull(t.contentSha256)),
    check('listing_versions_kind_check', inList(t.kind, LISTING_KINDS)),
    check(
      'listing_versions_kind_shape_check',
      sql`((${t.kind} = 'status_line' AND ${t.source} IS NOT NULL AND ${t.interpreter} IS NOT NULL AND ${t.contentSha256} IS NOT NULL AND ${t.repoUrl} IS NULL AND ${t.commitSha} IS NULL) OR (${t.kind} = 'mod' AND ${t.repoUrl} IS NOT NULL AND ${repoUrlCheck(t.repoUrl)} AND ${t.path} IS NOT NULL AND ${pluginPathCheck(t.path)} AND ${t.commitSha} IS NOT NULL AND ${commitShaCheck(t.commitSha)} AND ${t.footprint} IS NOT NULL AND ${t.validatedWith} IS NOT NULL AND ${t.source} IS NULL)) IS TRUE`,
    ),
    check(
      'listing_versions_card_surface_check',
      sql`${t.cardSurface} IS NULL OR ${t.cardSurface} = ${sql.raw(`'${TERMINAL_CARD_SURFACE}'`)}`,
    ),
  ],
)

/**
 * 3. Recorded terminal and Desktop previews for both status lines and mods.
 * Desktop PNGs live in Cloudflare R2 (referenced by `image_key` / `card_image_key`); zero bytea in Postgres.
 */
export const listingPreviews = pgTable(
  'listing_previews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingVersionId: uuid('listing_version_id').references(() => listingVersions.id, {
      onDelete: 'cascade',
    }),
    scriptSha: text('script_sha'),
    surface: text('surface').$type<PreviewSurface>().notNull(),
    scenarioKey: text('scenario_key').notNull(),
    // Terminal preview fields
    segments: jsonb('segments').$type<AnsiSegment[]>(),
    rawStdout: text('raw_stdout'),
    exitCode: integer('exit_code'),
    timedOut: boolean('timed_out'),
    trace: jsonb('trace').$type<BehaviorTrace>(),
    claudeCodeVersion: text('claude_code_version'),
    // Desktop preview fields (R2 object keys)
    desktopKind: text('desktop_kind').$type<DesktopRecording['kind']>(),
    imageKey: text('image_key'),
    width: integer('width'),
    height: integer('height'),
    cardImageKey: text('card_image_key'),
    cardWidth: integer('card_width'),
    cardHeight: integer('card_height'),
    desktopVersion: text('desktop_version'),
    engineVersion: text('engine_version'),
    modCommitSha: text('mod_commit_sha'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('listing_previews_version_idx').on(t.listingVersionId),
    uniqueIndex('listing_previews_sha_scenario_uq')
      .on(t.scriptSha, t.scenarioKey)
      .where(isNotNull(t.scriptSha)),
    uniqueIndex('listing_previews_version_surface_scenario_uq')
      .on(t.listingVersionId, t.surface, t.scenarioKey)
      .where(isNotNull(t.listingVersionId)),
    check('listing_previews_surface_check', inList(t.surface, PREVIEW_SURFACES)),
    check(
      'listing_previews_owner_check',
      sql`((${t.listingVersionId} IS NOT NULL AND ${t.scriptSha} IS NULL) OR (${t.listingVersionId} IS NULL AND ${t.scriptSha} IS NOT NULL AND ${t.surface} = 'terminal')) IS TRUE`,
    ),
    check(
      'listing_previews_desktop_check',
      sql`(${t.surface} = 'terminal' OR ((${t.desktopKind} = 'shot' AND ${t.imageKey} IS NOT NULL AND ${t.width} > 0 AND ${t.height} > 0) OR (${t.desktopKind} = 'nothing' AND ${t.imageKey} IS NULL AND ${t.width} IS NULL AND ${t.height} IS NULL AND ${t.cardImageKey} IS NULL AND ${t.cardWidth} IS NULL AND ${t.cardHeight} IS NULL))) IS TRUE`,
    ),
  ],
)

/** 4. Deduplicated copy/install events across all listings (HMAC of client IP, never raw IP). */
export const listingCopyEvents = pgTable(
  'listing_copy_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    ipHash: text('ip_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('listing_copy_events_listing_ip_uq').on(t.listingId, t.ipHash)],
)

/** 5. Review state for one submitted listing version (status line or mod). `id` IS the version id. */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid('id')
      .primaryKey()
      .references(() => listingVersions.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ListingKind>().notNull(),
    submittedBy: text('submitted_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    status: text('status').$type<SubmissionStatus>().notNull().default('pending'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    emailSentAt: timestamp('email_sent_at', { withTimezone: true }),
    emailError: text('email_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('submissions_submitted_by_created_idx').on(t.submittedBy, t.createdAt),
    index('submissions_status_idx').on(t.status, t.createdAt),
    check('submissions_kind_check', inList(t.kind, LISTING_KINDS)),
    check('submissions_status_check', inList(t.status, SUBMISSION_STATUSES)),
  ],
)

/** 6. Background E2B render jobs for submitted status line versions. */
export const renderJobs = pgTable(
  'render_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => listingVersions.id, { onDelete: 'cascade' }),
    status: text('status').$type<RenderJobStatus>().notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('render_jobs_version_idx').on(t.versionId),
    index('render_jobs_status_idx').on(t.status, t.createdAt),
  ],
)

/**
 * 7. Themes carried by a mod version (terminal JSON themes + Claude Desktop code themes),
 * with their 1:1 recorded preview stored inline (ANSI segments or R2 keys; zero bytea).
 */
export const themes = pgTable(
  'themes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingVersionId: uuid('listing_version_id')
      .notNull()
      .references(() => listingVersions.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ThemeKind>().notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    window: text('window').$type<ThemeWindow>().notNull(),
    usesTerminalColors: boolean('uses_terminal_colors').notNull().default(false),
    source: text('source'),
    switchSteps: jsonb('switch_steps').$type<string[]>(),
    unlistedReason: text('unlisted_reason'),
    // Inline 1:1 preview
    terminalSegments: jsonb('terminal_segments').$type<AnsiSegment[]>(),
    claudeCodeVersion: text('claude_code_version'),
    imageKey: text('image_key'),
    width: integer('width'),
    height: integer('height'),
    cardImageKey: text('card_image_key'),
    cardWidth: integer('card_width'),
    cardHeight: integer('card_height'),
    lookSignature: text('look_signature'),
    desktopVersion: text('desktop_version'),
    engineVersion: text('engine_version'),
    previewedAt: timestamp('previewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('themes_version_key_uq').on(t.listingVersionId, t.kind, t.key),
    uniqueIndex('themes_version_name_uq').on(t.listingVersionId, t.kind, sql`lower(${t.name})`),
    check('themes_kind_check', inList(t.kind, THEME_KINDS)),
    check(
      'themes_kind_shape_check',
      sql`((${t.kind} = 'terminal' AND ${t.source} IS NOT NULL AND ${t.switchSteps} IS NULL) OR (${t.kind} = 'desktop' AND ${t.source} IS NULL AND jsonb_typeof(${t.switchSteps}) = 'array')) IS TRUE`,
    ),
    check('themes_window_check', inList(t.window, THEME_WINDOWS)),
    check(
      'themes_key_check',
      sql`${t.key} ~ ${sql.raw(`'${THEME_KEY.source}'`)} AND length(${t.key}) <= ${sql.raw(String(THEME_KEY_MAX))}`,
    ),
    check(
      'themes_name_check',
      sql`length(${t.name}) BETWEEN 1 AND ${sql.raw(String(THEME_NAME_MAX))}`,
    ),
    check(
      'themes_look_check',
      sql`${t.lookSignature} IS NULL OR ${t.lookSignature} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'themes_desktop_preview_check',
      sql`((${t.imageKey} IS NULL AND ${t.width} IS NULL AND ${t.height} IS NULL AND ${t.cardImageKey} IS NULL AND ${t.cardWidth} IS NULL AND ${t.cardHeight} IS NULL) OR (${t.imageKey} IS NOT NULL AND ${t.width} > 0 AND ${t.height} > 0 AND ${t.cardImageKey} IS NOT NULL AND ${t.cardWidth} > 0 AND ${t.cardHeight} > 0)) IS TRUE`,
    ),
  ],
)
