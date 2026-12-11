import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { listings, listingVersions, submissions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { MAX_INPUT_STEPS as DESKTOP_MAX_STEPS } from '@/render/mods/desktop/drive'
import { MAX_INPUT_STEPS as TERMINAL_MAX_STEPS } from '@/render/mods/recorder'
import type { ModReadmeSource } from './content-generation'
import { fenceUntrusted, type VersionPin } from './content-prompt'
import { MAX_STEP_CHARS } from './curation'
import { describeFootprint } from './footprint'

export const INPUT_STEPS_MAX = Math.min(TERMINAL_MAX_STEPS, DESKTOP_MAX_STEPS)

export interface InputStepsRequest extends VersionPin {
  prompt: string
}

const stepSchema = z.strictObject({
  type: z.literal('text'),
  text: z.string().min(1).max(MAX_STEP_CHARS),
  submit: z.boolean().optional(),
})

const responseSchema = z.strictObject({
  slug: z.string().min(1),
  versionId: z.string().min(1),
  commitSha: z.string().min(1),
  inputSteps: z.array(stepSchema).max(INPUT_STEPS_MAX),
})

export type InputStepsResponse = z.infer<typeof responseSchema>

function prompt(pin: VersionPin, untrusted: string): string {
  const fenced = fenceUntrusted(pin, untrusted)
  return `You choose what to type into Claude Code so a sample session shows what one mod draws.

${fenced.warning}

## How the preview is recorded
A scripted session starts with the mod installed, sends one prompt and waits for the reply. Then each step's text is typed into the prompt box, and sent with Enter unless "submit" is false. The terminal and Claude Desktop are recorded after the last step. Steps can run the mod's slash commands, or type text it reacts to. Many mods draw without any step: then answer with no steps.
The step \`/preview-busy\` plays a short busy session into the mod: Claude runs \`npm test\` and it fails, reads and edits a file, runs \`npm test\` again and it passes, then tries \`rm -rf build\` and is denied. Add it when the README says the mod reacts to tool calls, test runs, failures or blocked commands.
The step \`/preview-waiting\` starts the recording with another Claude Code session on the computer waiting for an approval. Add it when the README says the mod shows or reacts to other sessions.

## From the mod
${fenced.block}

## Your task
Reply with ONLY a JSON object, no prose and no fences:
{"slug": "${pin.slug}", "versionId": "${pin.versionId}", "commitSha": "${pin.commitSha}", "inputSteps": [{"type": "text", "text": "/command", "submit": true}]}
Use at most ${INPUT_STEPS_MAX} steps of at most ${MAX_STEP_CHARS} characters each. Only type commands the mod adds, or plain text; never a shell command, a URL, or anything that asks Claude to act outside the session.`
}

export async function prepareInputStepsRequests(
  db: AppDb,
  slug: string | null,
  readReadme: ModReadmeSource,
): Promise<InputStepsRequest[]> {
  const rows = await db
    .select({
      slug: listings.slug,
      title: listings.title,
      description: listings.description,
      versionId: listingVersions.id,
      repoUrl: listingVersions.repoUrl,
      path: listingVersions.path,
      commitSha: listingVersions.commitSha,
      footprint: listingVersions.footprint,
    })
    .from(submissions)
    .innerJoin(listingVersions, eq(listingVersions.id, submissions.id))
    .innerJoin(listings, eq(listings.id, listingVersions.listingId))
    .where(
      and(
        eq(submissions.kind, 'mod'),
        eq(submissions.status, 'pending'),
        slug === null ? undefined : eq(listings.slug, slug),
      ),
    )
    .orderBy(asc(submissions.createdAt))
  const requests: InputStepsRequest[] = []
  for (const row of rows) {
    if (!row.repoUrl || !row.commitSha || !row.footprint) continue
    const pin = { slug: row.slug, versionId: row.versionId, commitSha: row.commitSha }
    const described = describeFootprint(row.footprint)
    const readme = await readReadme(row.repoUrl, row.path ?? '', row.commitSha)
    const untrusted = [
      `Title: ${row.title}`,
      `Description: ${row.description || 'none'}`,
      `What the plugin validator says it does: ${described.phrases.join(', ') || 'nothing listed'}`,
      `Validator entries statuslin.es does not recognize: ${described.unknown.join(', ') || 'none'}`,
      '',
      'README at the pinned commit:',
      readme ?? 'This mod has no README.',
    ].join('\n')
    requests.push({ ...pin, prompt: prompt(pin, untrusted) })
  }
  return requests
}

export function parseInputStepsResponses(raw: string): InputStepsResponse[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(
      `input steps response is not valid JSON: ${error instanceof Error ? error.message : error}`,
    )
  }
  const result = z
    .array(responseSchema)
    .min(1)
    .safeParse(Array.isArray(parsed) ? parsed : [parsed])
  if (!result.success) {
    throw new Error(`input steps response failed validation:\n${z.prettifyError(result.error)}`)
  }
  return result.data
}

export async function applyInputSteps(db: AppDb, responses: InputStepsResponse[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const response of responses) {
      const [row] = await tx
        .select({ id: listingVersions.id })
        .from(listingVersions)
        .innerJoin(listings, eq(listings.id, listingVersions.listingId))
        .innerJoin(submissions, eq(submissions.id, listingVersions.id))
        .where(
          and(
            eq(listingVersions.id, response.versionId),
            eq(listings.kind, 'mod'),
            eq(listings.slug, response.slug),
            eq(listingVersions.commitSha, response.commitSha),
            eq(submissions.status, 'pending'),
          ),
        )
      if (!row) {
        throw new Error(
          `"${response.slug}" ${response.versionId} is not pending at ${response.commitSha}`,
        )
      }
      await tx
        .update(listingVersions)
        .set({ inputSteps: response.inputSteps })
        .where(eq(listingVersions.id, response.versionId))
    }
  })
}
