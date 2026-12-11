import { createHash } from 'node:crypto'
import type { PGlite } from '@electric-sql/pglite'
import { eq, isNotNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import * as schema from '@/db/schema'
import { legacyPreviewKey } from '@/lib/r2'
import type { CommitComparison, GitHub, GitHubSource } from '@/mods/github'
import { MOD_SCENARIO_KEY } from '@/mods/queries'
import { migratedPGlite } from '../helpers/test-db'

export type TestDb = ReturnType<typeof drizzle<typeof schema>>

export const REPO_URL = 'https://github.com/octocat/meter'

export async function openTestDb(): Promise<{
  db: TestDb
  client: PGlite
  close: () => Promise<void>
}> {
  const client = await migratedPGlite()
  const db = drizzle({ client, schema })
  return { db, client, close: () => client.close() }
}

export function sha(char: string): string {
  return char.repeat(40)
}

export async function addMod(
  db: TestDb,
  slug: string,
  status: schema.ListingStatus,
): Promise<string> {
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
    .returning()
  return mod?.id as string
}

/** The terminal preview `addVersion` stores for a version seeded as rendered. */
export const SEEDED_PREVIEW = { segments: [{ text: 'meter' }], claudeCodeVersion: '2.1.0' }

interface VersionSeed {
  commitSha: string
  versionNumber: number
  rendered?: boolean
  pluginVersion?: string | null
  footprint?: schema.ModFootprint
  /** The hooks modules intake recorded; none by default, as for a plugin of theme files alone. */
  hooksModules?: string[] | null
  repoUrl?: string
  path?: string
}

export async function addVersion(db: TestDb, modId: string, seed: VersionSeed): Promise<string> {
  const [version] = await db
    .insert(schema.listingVersions)
    .values({
      listingId: modId,
      kind: 'mod',
      versionNumber: seed.versionNumber,
      repoUrl: seed.repoUrl ?? REPO_URL,
      path: seed.path ?? '',
      commitSha: seed.commitSha,
      pluginVersion: seed.pluginVersion ?? null,
      footprint: seed.footprint ?? { events: [], calls: [] },
      hooksModules: seed.hooksModules === undefined ? [] : seed.hooksModules,
      validatedWith: '2.1.0',
    })
    .returning()
  const versionId = version?.id as string
  // Rendered means publishable: a result on both surfaces. Desktop drew nothing unless a test adds a shot.
  if (seed.rendered ?? true) {
    await db.insert(schema.listingPreviews).values({
      listingVersionId: versionId,
      surface: 'terminal',
      scenarioKey: MOD_SCENARIO_KEY,
      ...SEEDED_PREVIEW,
    })
    await addDesktopPreview(db, versionId, 'nothing')
  }
  return versionId
}

interface ThemeSeed {
  key: string
  name?: string
  window?: 'light' | 'dark'
  usesTerminalColors?: boolean
  source?: string
  /** Seeds the theme's preview, so its version can render. */
  rendered?: boolean
}

/** The terminal preview `addTheme` stores for a theme seeded as rendered. */
export const SEEDED_THEME_PREVIEW = {
  segments: [{ text: 'themed screen' }],
  claudeCodeVersion: '2.1.0',
}

/** A terminal theme on a version, as intake stores one read from `themes/<key>.json`. */
export async function addTheme(db: TestDb, versionId: string, seed: ThemeSeed): Promise<string> {
  const name = seed.name ?? seed.key
  const rendered = seed.rendered ?? true
  const [theme] = await db
    .insert(schema.themes)
    .values({
      listingVersionId: versionId,
      kind: 'terminal',
      key: seed.key,
      name,
      window: seed.window ?? 'dark',
      usesTerminalColors: seed.usesTerminalColors ?? false,
      source: seed.source ?? JSON.stringify({ name, base: 'dark', overrides: {} }),
      ...(rendered
        ? {
            terminalSegments: SEEDED_THEME_PREVIEW.segments,
            claudeCodeVersion: SEEDED_THEME_PREVIEW.claudeCodeVersion,
            previewedAt: new Date(),
          }
        : {}),
    })
    .returning()
  return theme?.id as string
}

export interface DesktopThemeSeed {
  key: string
  name?: string
  window?: 'light' | 'dark'
  switchSteps?: string[]
  rendered?: boolean
}

export const SEEDED_THEME_SHOT = {
  png: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]),
  width: 1100,
  height: 900,
  cardPng: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 8]),
  cardWidth: 440,
  cardHeight: 360,
  lookSignature: 'a'.repeat(64),
  desktopVersion: '6.28899.6',
  engineVersion: '2.1.330',
}

export async function addDesktopTheme(
  db: TestDb,
  versionId: string,
  seed: DesktopThemeSeed,
): Promise<string> {
  const rendered = seed.rendered ?? true
  const lookSignature = createHash('sha256').update(seed.key).digest('hex')
  const [theme] = await db
    .insert(schema.themes)
    .values({
      listingVersionId: versionId,
      kind: 'desktop',
      key: seed.key,
      name: seed.name ?? seed.key,
      window: seed.window ?? 'dark',
      switchSteps: seed.switchSteps ?? [`/custom-theme ${seed.key}`],
      ...(rendered
        ? {
            imageKey: legacyPreviewKey('theme', `${versionId}-${seed.key}`, 'shot'),
            width: SEEDED_THEME_SHOT.width,
            height: SEEDED_THEME_SHOT.height,
            cardImageKey: legacyPreviewKey('theme', `${versionId}-${seed.key}`, 'card'),
            cardWidth: SEEDED_THEME_SHOT.cardWidth,
            cardHeight: SEEDED_THEME_SHOT.cardHeight,
            lookSignature,
            desktopVersion: SEEDED_THEME_SHOT.desktopVersion,
            engineVersion: SEEDED_THEME_SHOT.engineVersion,
            previewedAt: new Date(),
          }
        : {}),
    })
    .returning()
  return theme?.id as string
}

/** The shot `addDesktopPreview` stores, with its card. The shot is a real 1x1 PNG, so a card can
 * draw it; the card's bytes only start with the PNG signature. */
export const SEEDED_DESKTOP_SHOT = {
  png: new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOUl5P9DwACGQFbbftqRAAAAABJRU5ErkJggg==',
      'base64',
    ),
  ),
  width: 790,
  height: 52,
  cardPng: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 43]),
  cardWidth: 790,
  cardHeight: 40,
}

/** Sets the version's clean-main Desktop result: a shot, or that it drew nothing. */
export async function addDesktopPreview(
  db: TestDb,
  versionId: string,
  result: 'shot' | 'nothing' = 'shot',
) {
  const row =
    result === 'shot'
      ? {
          desktopKind: 'shot' as const,
          imageKey: legacyPreviewKey('mod', versionId, 'shot'),
          width: SEEDED_DESKTOP_SHOT.width,
          height: SEEDED_DESKTOP_SHOT.height,
          cardImageKey: legacyPreviewKey('mod', versionId, 'card'),
          cardWidth: SEEDED_DESKTOP_SHOT.cardWidth,
          cardHeight: SEEDED_DESKTOP_SHOT.cardHeight,
        }
      : {
          desktopKind: 'nothing' as const,
          imageKey: null,
          width: null,
          height: null,
          cardImageKey: null,
          cardWidth: null,
          cardHeight: null,
        }
  await db
    .insert(schema.listingPreviews)
    .values({
      listingVersionId: versionId,
      surface: 'desktop',
      scenarioKey: MOD_SCENARIO_KEY,
      desktopVersion: '1.0.0',
      engineVersion: '2.1.0',
      ...row,
    })
    .onConflictDoUpdate({
      target: [
        schema.listingPreviews.listingVersionId,
        schema.listingPreviews.surface,
        schema.listingPreviews.scenarioKey,
      ],
      targetWhere: isNotNull(schema.listingPreviews.listingVersionId),
      set: row,
    })
}

export async function setCurrentVersion(db: TestDb, modId: string, versionId: string) {
  await db
    .update(schema.listings)
    .set({ currentVersionId: versionId })
    .where(eq(schema.listings.id, modId))
}

/** A mod whose current version is its only version, rendered with a clean-main preview unless told not to. */
export async function seedMod(
  db: TestDb,
  slug: string,
  status: schema.ListingStatus,
  commitChar: string,
  rendered = true,
): Promise<{ modId: string; versionId: string }> {
  const modId = await addMod(db, slug, status)
  const versionId = await addVersion(db, modId, {
    commitSha: sha(commitChar),
    versionNumber: 1,
    rendered,
  })
  await setCurrentVersion(db, modId, versionId)
  return { modId, versionId }
}

export async function modState(db: TestDb, slug: string) {
  const [row] = await db
    .select({ status: schema.listings.status, currentVersionId: schema.listings.currentVersionId })
    .from(schema.listings)
    .where(eq(schema.listings.slug, slug))
  return row
}

export interface FakeGitHub extends GitHub, Pick<GitHubSource, 'readme' | 'pluginDescription'> {
  calls: string[]
}

interface FakeGitHubOptions {
  onDefaultBranch?: boolean
  filesChanged?: string[]
  comparedToLive?: CommitComparison
  readme?: string | null
  /** plugin.json's description at the commit; null when GitHub can't serve a readable plugin.json. */
  pluginDescription?: string | null
  /** Runs inside the default-branch lookup, between the script's reads and its write. */
  meanwhile?: () => Promise<void>
}

export function fakeGitHub(opts: FakeGitHubOptions = {}): FakeGitHub {
  const calls: string[] = []
  return {
    calls,
    async commitIsOnDefaultBranch(_repo, commit) {
      calls.push(`on-default:${commit}`)
      await opts.meanwhile?.()
      return opts.onDefaultBranch ?? true
    },
    async filesChanged(_repo, base, head) {
      calls.push(`files:${base}...${head}`)
      return opts.filesChanged ?? []
    },
    async compareCommits(_repo, base, head) {
      calls.push(`compare:${base}...${head}`)
      return opts.comparedToLive ?? 'ahead'
    },
    async commitIsFetchable() {
      throw new Error('publish and restore never ask whether a commit is fetchable')
    },
    async pluginFileCount() {
      throw new Error('publish and restore never count a plugin folder')
    },
    async readme() {
      return opts.readme ?? null
    },
    async pluginDescription(_repo, _path, commit) {
      calls.push(`description:${commit}`)
      return opts.pluginDescription === undefined ? 'Tokens at a glance.' : opts.pluginDescription
    },
  }
}

/**
 * What the inspect sandbox's components command prints (src/mods/plugin-components.ts): a NUL-ended
 * `<type> <size> <path>` record per file, each theme file's path and base64 bytes (`themes`, by
 * path), then hooks/hooks.json.
 */
export function componentsListing(
  records: string[],
  hooksJson: string,
  themes: Record<string, string> = {},
): string {
  const files = records.map((record) => `${record}\0`).join('')
  const themeFiles = Object.entries(themes)
    .map(([path, text]) => `${path}\0${Buffer.from(text).toString('base64')}\0`)
    .join('')
  return `${files}\0--- themes/ ---\0${themeFiles}\0--- hooks/hooks.json ---\0${hooksJson}`
}

/** A plugin made of one hooks module, with plugin.json and hooks/hooks.json, plus `records`. */
export function modulesOnlyListing(
  module: string,
  records: string[] = [],
  hooksJson = `{ "modules": ["${module}"] }`,
  hooksSize = hooksJson.length,
): string {
  const files = ['d 4096 .claude-plugin', 'f 20 .claude-plugin/plugin.json', 'd 4096 hooks']
  const hooks = [`f ${hooksSize} hooks/hooks.json`, `f 900 hooks/${module.slice(2)}`]
  return componentsListing([...files, ...hooks, ...records], hooksJson)
}

/** The listing for the skins validate report's one module (test/mods/fixtures/validate-skins.json). */
export const MODULES_ONLY_LISTING = modulesOnlyListing('./register.tsx')

/** A plugin of plugin.json and theme files alone (`themes`, by path), with no hooks folder. */
export function themesOnlyListing(themes: Record<string, string>): string {
  const files = Object.entries(themes).map(([path, text]) => `f ${text.length} ${path}`)
  const base = ['d 4096 .claude-plugin', 'f 20 .claude-plugin/plugin.json', 'd 4096 themes']
  return componentsListing([...base, ...files], '', themes)
}

/** What `claude plugin validate --json` prints for a plugin with no hooks modules. */
export const NO_MODULES_VALIDATE = JSON.stringify({ success: true, contents: [] })
