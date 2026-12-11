import { and, asc, eq } from 'drizzle-orm'
import z from 'zod'
import { listings, listingVersions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { computeAllTags } from '@/lib/derived-tags'
import { getPreviews } from '@/render/store'
import { buildContentPrompt } from './prompt'
import { buildTagsPrompt, parseSuggestedTags } from './tags'
import { configPageCopySchema, readPageCopy } from './types'

export type ContentGenerationDb = AppDb

export const CONTENT_GENERATION_SCHEMA_VERSION = 2 as const

export interface ContentGenerationRequest {
  schemaVersion: typeof CONTENT_GENERATION_SCHEMA_VERSION
  slug: string
  versionId: string
  contentSha256: string
  contentPrompt: string
  tagsPrompt: string
}

const contentGenerationResponseSchema = z.object({
  schemaVersion: z.literal(CONTENT_GENERATION_SCHEMA_VERSION),
  slug: z.string().min(1),
  versionId: z.string().min(1),
  contentSha256: z.string().min(1),
  generatedContent: configPageCopySchema,
  tags: z.array(z.string()),
})

export type ContentGenerationResponse = z.infer<typeof contentGenerationResponseSchema>

export async function prepareContentGenerationRequest(
  db: ContentGenerationDb,
  slug: string,
): Promise<ContentGenerationRequest> {
  const [row] = await db
    .select({ config: listings, version: listingVersions })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.slug, slug)))
  if (!row) throw new Error(`no config found with slug "${slug}"`)
  const { version } = row
  const { source, interpreter, contentSha256 } = version
  if (!source || !interpreter || !contentSha256) {
    throw new Error(`no config found with slug "${slug}"`)
  }
  const previews = await getPreviews(db, contentSha256)
  return {
    schemaVersion: CONTENT_GENERATION_SCHEMA_VERSION,
    slug,
    versionId: version.id,
    contentSha256,
    contentPrompt: buildContentPrompt({
      title: version.title,
      description: version.description,
      interpreter,
      source,
      networkHosts: version.networkHosts ?? [],
      readsClaudeToken: version.readsClaudeToken ?? false,
      previews,
    }),
    tagsPrompt: buildTagsPrompt({
      title: version.title,
      description: version.description,
      source,
      previewLines: previews.map((preview) =>
        preview.segments.map((segment) => segment.text).join(''),
      ),
    }),
  }
}

export async function listPublishedSlugsMissingContent(db: ContentGenerationDb): Promise<string[]> {
  const rows = await db
    .select({ slug: listings.slug, generatedContent: listingVersions.generatedContent })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(and(eq(listings.kind, 'status_line'), eq(listings.status, 'published')))
    .orderBy(asc(listings.createdAt))
  return rows
    .filter((row) => readPageCopy(configPageCopySchema, row.generatedContent) === null)
    .map((row) => row.slug)
}

export function parseContentGenerationResponses(raw: string): ContentGenerationResponse[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `content generation response is not valid JSON: ${error instanceof Error ? error.message : error}`,
    )
  }
  const result = z
    .array(contentGenerationResponseSchema)
    .min(1)
    .safeParse(Array.isArray(parsed) ? parsed : [parsed])
  if (!result.success) {
    throw new Error(
      `content generation response failed validation:\n${z.prettifyError(result.error)}`,
    )
  }
  const slugs = new Set<string>()
  for (const response of result.data) {
    if (slugs.has(response.slug)) {
      throw new Error(`duplicate content generation response for slug "${response.slug}"`)
    }
    slugs.add(response.slug)
  }
  return result.data
}

export async function applyContentGenerationResponses(
  db: ContentGenerationDb,
  responses: ContentGenerationResponse[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const prepared: Array<{
      configId: string
      response: ContentGenerationResponse
      tags: string[]
      allTags: string[]
    }> = []

    for (const response of responses) {
      const [row] = await tx
        .select({ config: listings, version: listingVersions })
        .from(listings)
        .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
        .where(and(eq(listings.kind, 'status_line'), eq(listings.slug, response.slug)))
      if (
        !row?.version.interpreter ||
        row.version.id !== response.versionId ||
        row.version.contentSha256 !== response.contentSha256
      ) {
        throw new Error(`config "${response.slug}" changed after its content request was prepared`)
      }
      const tags = parseSuggestedTags(JSON.stringify(response.tags))
      prepared.push({
        configId: row.config.id,
        response,
        tags,
        allTags: computeAllTags({
          curatedTags: tags,
          interpreter: row.version.interpreter,
          networkHosts: row.version.networkHosts ?? [],
          readsClaudeToken: row.version.readsClaudeToken ?? false,
        }),
      })
    }

    for (const item of prepared) {
      const [version] = await tx
        .update(listingVersions)
        .set({ generatedContent: item.response.generatedContent })
        .where(
          and(
            eq(listingVersions.id, item.response.versionId),
            eq(listingVersions.contentSha256, item.response.contentSha256),
          ),
        )
        .returning({ id: listingVersions.id })
      const [config] = await tx
        .update(listings)
        .set({ tags: item.tags, allTags: item.allTags })
        .where(
          and(
            eq(listings.id, item.configId),
            eq(listings.currentVersionId, item.response.versionId),
          ),
        )
        .returning({ id: listings.id })
      if (!version || !config) {
        throw new Error(`config "${item.response.slug}" changed while applying generated content`)
      }
    }
  })
}
