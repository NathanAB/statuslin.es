/**
 * Re-render every published/pending config's current version against the current SCENARIOS and
 * replace its stored previews. Run this after changing src/render/scenario-list.ts so existing gallery
 * entries pick up new scenarios. Uses real E2B when E2B_API_KEY is set, else the fake runner.
 *
 *   bun run rerender:previews
 *
 * Network configs (networkHosts non-empty) are SKIPPED: their preview is a frozen snapshot captured
 * once at admin review, and re-rendering them here would (a) run the script offline and overwrite the
 * good snapshot with broken/empty output, and (b) re-run untrusted network code with egress outside
 * the admin-approval flow. Both are wrong, so we leave their snapshot untouched.
 */
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { listings, listingVersions } from '@/db/schema'
import { E2BSandboxRunner } from '@/render/e2b-runner'
import { FakeSandboxRunner } from '@/render/fake-runner'
import { renderConfig } from '@/render/pipeline'
import { storePreviews } from '@/render/store'
import type { Interpreter, SandboxRunner } from '@/render/types'

const versions = await db
  .select({
    slug: listings.slug,
    interpreter: listingVersions.interpreter,
    contentSha256: listingVersions.contentSha256,
    source: listingVersions.source,
    networkHosts: listingVersions.networkHosts,
  })
  .from(listings)
  .innerJoin(listingVersions, eq(listingVersions.id, listings.currentVersionId))
  .where(eq(listings.kind, 'status_line'))
  .orderBy(listings.createdAt)

const runner: SandboxRunner = process.env.E2B_API_KEY
  ? new E2BSandboxRunner()
  : new FakeSandboxRunner()

console.log(`re-rendering ${versions.length} config version(s)…`)
for (const v of versions) {
  if (!v.source || !v.interpreter || !v.contentSha256) continue
  if ((v.networkHosts ?? []).length > 0) {
    console.log(`  ${v.slug}: SKIPPED (network config — frozen snapshot preserved)`)
    continue
  }
  const previews = await renderConfig(
    { script: v.source, interpreter: v.interpreter as Interpreter },
    runner,
  )
  await storePreviews(db, v.contentSha256, previews)
  const bad = previews.filter((p) => p.exitCode !== 0 || p.timedOut).length
  console.log(`  ${v.slug}: ${previews.length} previews${bad ? `  ⚠ ${bad} nonzero/timeout` : ''}`)
}
process.exit(0)
