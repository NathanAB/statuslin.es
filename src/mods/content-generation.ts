import { and, asc, eq, exists, inArray, not, type SQL, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import z from 'zod'
import { modPageCopySchema, readPageCopy } from '@/content/types'
import { listings, listingVersions, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { TAG_VOCABULARY } from '@/gallery/facets'
import { buildModContentPrompt, buildModTagsPrompt } from './content-prompt'
import { describeModFootprint } from './footprint'
import { footprintFacts } from './footprint-facts'
import { modAllTags } from './publish'
import {
  desktopPreviewJoin,
  desktopPreviewTable,
  terminalPreview,
  terminalPreviewJoin,
  versionIsThemeOnly,
} from './queries'

export const MOD_CONTENT_SCHEMA_VERSION = 2 as const

export type ModReadmeSource = (
  repoUrl: string,
  path: string,
  commitSha: string,
) => Promise<string | null>

export interface ModContentGenerationRequest {
  schemaVersion: typeof MOD_CONTENT_SCHEMA_VERSION
  kind: 'mod'
  slug: string
  versionId: string
  commitSha: string
  contentPrompt: string
  tagsPrompt: string
}

const TAGS = new Set(TAG_VOCABULARY)

const modContentResponseSchema = z.object({
  schemaVersion: z.literal(MOD_CONTENT_SCHEMA_VERSION),
  kind: z.literal('mod'),
  slug: z.string().min(1),
  versionId: z.string().min(1),
  commitSha: z.string().min(1),
  generatedContent: modPageCopySchema,
  tags: z
    .array(
      z
        .string()
        .refine((tag) => TAGS.has(tag), { error: (issue) => `unknown tag "${issue.input}"` }),
    )
    .transform((tags) => [...new Set(tags)]),
})

export type ModContentGenerationResponse = z.infer<typeof modContentResponseSchema>

const currentVersion = eq(listingVersions.id, listings.currentVersionId)
const submittedVersion = alias(listingVersions, 'submitted_version')

function inReview(db: AppDb): SQL {
  const submitted = exists(
    db
      .select({ id: submissions.id })
      .from(submissions)
      .innerJoin(submittedVersion, eq(submittedVersion.id, submissions.id))
      .where(eq(submittedVersion.listingId, listings.id)),
  )
  return sql`(${eq(listings.status, 'draft')} and ${submitted})`
}

export async function prepareModContentGenerationRequest(
  db: AppDb,
  slug: string,
  readReadme: ModReadmeSource,
): Promise<ModContentGenerationRequest> {
  const [row] = await db
    .select({
      mod: listings,
      version: listingVersions,
      preview: terminalPreview.segments,
      desktop: desktopPreviewTable.desktopKind,
      themeOnly: versionIsThemeOnly,
    })
    .from(listings)
    .innerJoin(listingVersions, currentVersion)
    .leftJoin(terminalPreview, terminalPreviewJoin)
    .leftJoin(desktopPreviewTable, desktopPreviewJoin)
    .where(and(eq(listings.kind, 'mod'), eq(listings.slug, slug)))
  if (!row) throw new Error(`no mod found with slug "${slug}"`)
  const { mod, version, preview, desktop, themeOnly } = row
  const { repoUrl, commitSha, footprint } = version
  if (!repoUrl || !commitSha || !footprint) {
    throw new Error(`no mod found with slug "${slug}"`)
  }
  const [waiting] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(and(eq(listings.id, mod.id), inReview(db)))
  if (waiting) {
    throw new Error(`mod "${slug}" is still in review: generate its copy after it is approved`)
  }

  const described = describeModFootprint({
    footprint,
    preview,
    desktop: desktop ? { kind: desktop } : null,
  })
  const readme = await readReadme(repoUrl, version.path ?? '', commitSha)
  const pin = { slug, versionId: version.id, commitSha }
  const list = (items: string[]) => (items.length > 0 ? items.join(', ') : 'nothing listed')
  const untrusted = [
    `Title: ${mod.title}`,
    `Plugin name: ${mod.pluginName}`,
    `Description: ${mod.description || 'none'}`,
    `What the plugin validator says it does (command and tool names are the author's): ${list(described.phrases)}`,
    `Validator entries statuslin.es does not recognize, as written: ${list(described.unknown)}`,
    '',
    'Preview (what it drew in a sample session):',
    preview?.map((s) => s.text).join('') ||
      (preview ? 'It drew nothing in the terminal.' : 'No terminal preview is available.'),
    '',
    'README at the pinned commit:',
    readme ?? 'This mod has no README.',
  ].join('\n')
  const checks = { described, facts: footprintFacts(footprint), themeOnly }
  return {
    schemaVersion: MOD_CONTENT_SCHEMA_VERSION,
    kind: 'mod',
    ...pin,
    contentPrompt: buildModContentPrompt(pin, untrusted, checks),
    tagsPrompt: buildModTagsPrompt(pin, untrusted, checks),
  }
}

export async function listModSlugsMissingContent(db: AppDb): Promise<string[]> {
  const rows = await db
    .select({ slug: listings.slug, generatedContent: listingVersions.generatedContent })
    .from(listings)
    .innerJoin(listingVersions, currentVersion)
    .where(
      and(
        eq(listings.kind, 'mod'),
        inArray(listings.status, ['draft', 'published']),
        not(inReview(db)),
      ),
    )
    .orderBy(asc(listings.createdAt), asc(listings.slug))
  return rows
    .filter((row) => !readPageCopy(modPageCopySchema, row.generatedContent)?.headline)
    .map((row) => row.slug)
}

export function parseModContentGenerationResponses(raw: string): ModContentGenerationResponse[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `mod content response is not valid JSON: ${error instanceof Error ? error.message : error}`,
    )
  }
  const result = z
    .array(modContentResponseSchema)
    .min(1)
    .safeParse(Array.isArray(parsed) ? parsed : [parsed])
  if (!result.success) {
    throw new Error(`mod content response failed validation:\n${z.prettifyError(result.error)}`)
  }
  const slugs = new Set<string>()
  for (const response of result.data) {
    if (slugs.has(response.slug)) {
      throw new Error(`duplicate mod content response for slug "${response.slug}"`)
    }
    slugs.add(response.slug)
  }
  return result.data
}

export async function applyModContentGenerationResponses(
  db: AppDb,
  responses: ModContentGenerationResponse[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const response of responses) {
      const [row] = await tx
        .select({ modId: listings.id, footprint: listingVersions.footprint })
        .from(listings)
        .innerJoin(listingVersions, currentVersion)
        .where(
          and(
            eq(listings.kind, 'mod'),
            eq(listings.slug, response.slug),
            eq(listingVersions.id, response.versionId),
            eq(listingVersions.commitSha, response.commitSha),
            not(inReview(tx)),
          ),
        )
      if (!row?.footprint) {
        throw new Error(
          `mod "${response.slug}" is in review or at a different version than the response (changed after its request was prepared)`,
        )
      }
      await tx
        .update(listingVersions)
        .set({ generatedContent: response.generatedContent })
        .where(eq(listingVersions.id, response.versionId))
      const [updated] = await tx
        .update(listings)
        .set({ tags: response.tags, allTags: modAllTags(response.tags, row.footprint) })
        .where(and(eq(listings.id, row.modId), eq(listings.currentVersionId, response.versionId)))
        .returning({ id: listings.id })
      if (!updated) throw new Error(`mod "${response.slug}" changed while applying its content`)
    }
  })
}
