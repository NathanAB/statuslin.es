import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { listings, listingVersions } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { isUniqueViolation } from '@/db/unique-violation'
import { HttpError } from '@/lib/http'
import { assertUnderRateLimit, insertPendingSubmission } from '@/submissions/record'
import type { GitHub } from './github'
import {
  type InspectDeps,
  insertDraftMod,
  insertNextVersion,
  inspectSource,
  type NewVersion,
  type PinnedSource,
} from './import'
import { type LinkGitHub, parseModLink, resolveModLink } from './link'
import { folderHolder } from './listing'
import { addOwnVersion, findOwnMod, NO_NEW_VERSION, newVersionKind, type OwnMod } from './own-mod'
import { PluginRefusal } from './plugin-facts'
import type { SubmitGuard } from './submit-guard'
import { MOD_TITLE_MAX } from './submit-input'
import { CONTROL_OR_FORMAT } from './terminal-line'

type SubmitGitHub = LinkGitHub & Pick<GitHub, 'compareCommits'>

export type ModSubmitDeps = InspectDeps & {
  github: SubmitGitHub
  guard: SubmitGuard
}

export interface ModSubmitInput {
  submittedBy: string
  link: string
  title?: string
  slug?: string
}

export interface ModSubmitResult {
  modId: string
  versionId: string
  slug: string
  commitSha: string
  ref: string
  isUpdate: boolean
}

const TOO_LARGE = /has more than \d+ files|is larger than \d+ bytes/
const REFUSAL_MAX_CHARS = 1000

function refuseInspection(error: unknown): never {
  if (error instanceof PluginRefusal) {
    const message =
      error.message.length > REFUSAL_MAX_CHARS
        ? `${error.message.slice(0, REFUSAL_MAX_CHARS)}…`
        : error.message
    throw new HttpError(400, `The plugin didn't pass its check: ${message}`)
  }
  if (error instanceof Error && TOO_LARGE.test(error.message)) {
    throw new HttpError(
      400,
      'The plugin folder is over 2,000 files or 20 MB: trim it to what the plugin needs.',
    )
  }
  throw error
}

function provisionalSlug(pluginName: string): string {
  return `${pluginName}-${randomBytes(3).toString('hex')}`
}

function checkedTitle(title: string): string {
  const trimmed = title.trim()
  if (trimmed.length > MOD_TITLE_MAX) {
    throw new HttpError(400, `The title must be at most ${MOD_TITLE_MAX} characters.`)
  }
  if (CONTROL_OR_FORMAT.test(trimmed)) {
    throw new HttpError(400, 'The title must not contain control or format characters.')
  }
  return trimmed
}

async function refuseUnlessAheadOfLive(
  db: AppDb,
  own: OwnMod,
  source: { repoUrl: string; commitSha: string },
  github: SubmitGitHub,
) {
  if (own.status !== 'published') return
  const [live] = await db
    .select({ commitSha: listingVersions.commitSha })
    .from(listings)
    .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
    .where(eq(listings.id, own.id))
  if (!live?.commitSha) return
  const comparison = await github.compareCommits(source.repoUrl, live.commitSha, source.commitSha)
  if (comparison === 'ahead') return
  const commit = source.commitSha.slice(0, 7)
  const liveCommit = live.commitSha.slice(0, 7)
  throw new HttpError(
    409,
    comparison === 'diverged'
      ? `Commit ${commit} doesn't build on the live commit ${liveCommit}. Link to a commit that includes it.`
      : `Commit ${commit} is behind the live commit ${liveCommit}. Link to a newer commit.`,
  )
}

async function pinSource(
  db: AppDb,
  input: ModSubmitInput,
  own: OwnMod | null,
  github: SubmitGitHub,
) {
  const link = await resolveModLink(parseModLink(input.link), github)
  const source = { repoUrl: link.repoUrl, path: link.path, commitSha: link.commitSha }
  if (own) {
    if (link.repoUrl !== own.repoUrl || link.path !== own.path) {
      const folder = own.path === '' ? 'its root' : own.path
      throw new HttpError(400, `Link to a newer commit of ${own.repoUrl}, at ${folder}.`)
    }
    const [same] = await db
      .select({ id: listingVersions.id })
      .from(listingVersions)
      .where(
        and(eq(listingVersions.listingId, own.id), eq(listingVersions.commitSha, source.commitSha)),
      )
    if (same) throw new HttpError(409, 'That commit is already submitted.')
    await refuseUnlessAheadOfLive(db, own, source, github)
    return { link, source }
  }
  const holder = await folderHolder(db, source, { userId: input.submittedBy })
  if (holder) {
    throw new HttpError(
      409,
      holder.status === 'draft' && holder.submittedBy === input.submittedBy
        ? 'That plugin is already submitted. To change your own submission, open it from My submissions.'
        : `That plugin is already listed as "${holder.slug}".`,
    )
  }
  return { link, source }
}

async function inspectFor(own: OwnMod | null, source: PinnedSource, deps: InspectDeps) {
  const facts = await inspectSource(source, deps).catch(refuseInspection)
  if (own?.status === 'published' && facts.manifest.name !== own.pluginName) {
    throw new HttpError(
      400,
      `plugin.json names the plugin "${facts.manifest.name}", not "${own.pluginName}".`,
    )
  }
  return facts
}

async function addNewMod(
  db: AppDb,
  version: Omit<NewVersion, 'modId'>,
  { title, owner, submittedBy }: { title: string | undefined; owner: string; submittedBy: string },
): Promise<{ modId: string; slug: string }> {
  const modId = randomUUID()
  const { facts, versionId } = version
  const slug = provisionalSlug(facts.manifest.name)
  await db.transaction(async (tx) => {
    await insertDraftMod(tx, {
      modId,
      slug,
      title: title || facts.manifest.name,
      owner,
      facts,
      versionId,
    })
    await insertNextVersion(tx, { ...version, modId })
    await insertPendingSubmission(tx, { kind: 'mod', versionId, submittedBy })
  })
  return { modId, slug }
}

export async function submitMod(
  db: AppDb,
  input: ModSubmitInput,
  deps: ModSubmitDeps,
): Promise<ModSubmitResult> {
  const { submittedBy } = input
  await assertUnderRateLimit(db, submittedBy)
  const title = input.title === undefined ? undefined : checkedTitle(input.title)
  const own = input.slug ? await findOwnMod(db, input.slug, submittedBy) : null
  if (own && !(await newVersionKind(db, own))) throw new HttpError(409, NO_NEW_VERSION)
  return deps.guard.run(submittedBy, async () => {
    const { link, source } = await pinSource(db, input, own, deps.github)
    const facts = await inspectFor(own, source, deps)
    const versionId = randomUUID()
    const version = { versionId, source, facts, license: link.license, inputSteps: [] }
    const pinned = { versionId, commitSha: link.commitSha, ref: link.ref }
    try {
      if (own) {
        const newVersion = { ...version, modId: own.id }
        const isUpdate = await addOwnVersion(db, own, newVersion, submittedBy, title || undefined)
        return { ...pinned, modId: own.id, slug: own.slug, isUpdate }
      }
      const added = await addNewMod(db, version, { title, owner: link.owner, submittedBy })
      return { ...pinned, ...added, isUpdate: false }
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'That mod was just submitted; try again.')
      }
      throw error
    }
  })
}
