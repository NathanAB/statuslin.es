import { and, eq, exists, max, not, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import * as schema from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { CardSurface } from '@/lib/card-surface'
import { HttpError } from '@/lib/http'
import type { withModSandbox } from '@/render/mods/mod-sandbox'
import type { TerminalSetup } from '@/render/mods/terminal'
import type { DesktopTheme } from '@/themes/theme'
import type { InputStep } from './curation'
import { setsTheme } from './footprint'
import { inspectPlugin, type PluginFacts } from './plugin-facts'

export interface PinnedSource {
  repoUrl: string
  path: string
  commitSha: string
}

export type FetchPlugin = (source: PinnedSource) => Promise<Uint8Array>

export interface InspectDeps {
  fetchPlugin: FetchPlugin
  withSandbox: typeof withModSandbox
}

const submittedVersion = alias(schema.listingVersions, 'submitted_version')

export function hasSubmission(db: AppDb): SQL {
  return exists(
    db
      .select({ id: schema.submissions.id })
      .from(schema.submissions)
      .innerJoin(submittedVersion, eq(submittedVersion.id, schema.submissions.id))
      .where(eq(submittedVersion.listingId, schema.listings.id)),
  )
}

export async function importedSlug(db: AppDb, source: PinnedSource): Promise<string | undefined> {
  const [row] = await db
    .select({ slug: schema.listings.slug })
    .from(schema.listingVersions)
    .innerJoin(schema.listings, eq(schema.listings.id, schema.listingVersions.listingId))
    .where(
      and(
        eq(schema.listings.kind, 'mod'),
        eq(schema.listingVersions.repoUrl, source.repoUrl),
        eq(schema.listingVersions.path, source.path),
        eq(schema.listingVersions.commitSha, source.commitSha),
        not(hasSubmission(db)),
      ),
    )
  return row?.slug
}

export async function inspectSource(
  source: PinnedSource,
  { fetchPlugin, withSandbox }: InspectDeps,
): Promise<PluginFacts> {
  const tarball = await fetchPlugin(source)
  return withSandbox({ tarball, path: source.path }, inspectPlugin)
}

async function slugTaken(db: AppDb, slug: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.listings.id })
    .from(schema.listings)
    .where(and(eq(schema.listings.kind, 'mod'), eq(schema.listings.slug, slug)))
  return row !== undefined
}

export async function pickSlug(db: AppDb, name: string, owner: string): Promise<string> {
  if (!(await slugTaken(db, name))) return name
  const withOwner = `${name}-${owner}`
  if (!(await slugTaken(db, withOwner))) return withOwner
  throw new HttpError(409, `"${name}" and "${withOwner}" are both taken by other mods`)
}

export interface NewVersion {
  modId: string
  versionId: string
  source: PinnedSource
  facts: PluginFacts
  license: string | null
  inputSteps: InputStep[]
  cardSurface?: CardSurface | undefined
  terminal?: TerminalSetup | undefined
  desktopThemes?: DesktopTheme[] | undefined
}

export function checkDesktopThemes(footprint: schema.ModFootprint, themes: DesktopTheme[]): void {
  if (themes.length > 0 && !setsTheme(footprint)) {
    throw new Error('declares Desktop themes, but its code sets no theme')
  }
}

export async function insertDesktopThemes(
  db: AppDb,
  versionId: string,
  desktopThemes: DesktopTheme[],
): Promise<void> {
  if (desktopThemes.length === 0) return
  await db.insert(schema.themes).values(
    desktopThemes.map((theme) => ({
      listingVersionId: versionId,
      kind: 'desktop' as const,
      ...theme,
    })),
  )
}

export async function insertNextVersion(db: AppDb, version: NewVersion): Promise<number> {
  const [latest] = await db
    .select({ versionNumber: max(schema.listingVersions.versionNumber) })
    .from(schema.listingVersions)
    .where(eq(schema.listingVersions.listingId, version.modId))
  const next = (latest?.versionNumber ?? 0) + 1
  await db.insert(schema.listingVersions).values({
    id: version.versionId,
    listingId: version.modId,
    kind: 'mod',
    versionNumber: next,
    title: version.facts.manifest.name,
    description: version.facts.manifest.description,
    ...version.source,
    pluginVersion: version.facts.manifest.version,
    license: version.license,
    footprint: version.facts.footprint,
    hooksModules: version.facts.hooksModules,
    validatedWith: version.facts.claudeCodeVersion,
    inputSteps: version.inputSteps,
    cardSurface: version.cardSurface,
    terminal: version.terminal,
  })
  if (version.facts.themes.length > 0) {
    await db.insert(schema.themes).values(
      version.facts.themes.map((theme) => ({
        listingVersionId: version.versionId,
        kind: 'terminal' as const,
        ...theme,
      })),
    )
  }
  await insertDesktopThemes(db, version.versionId, version.desktopThemes ?? [])
  return next
}

export interface NewMod {
  modId: string
  slug: string
  title: string
  owner: string
  facts: PluginFacts
  versionId: string
}

export async function insertDraftMod(db: AppDb, mod: NewMod): Promise<void> {
  await db.insert(schema.listings).values({
    id: mod.modId,
    kind: 'mod',
    slug: mod.slug,
    pluginName: mod.facts.manifest.name,
    title: mod.title,
    description: mod.facts.manifest.description,
    authorGithub: mod.owner,
    status: 'draft',
    currentVersionId: mod.versionId,
  })
}
