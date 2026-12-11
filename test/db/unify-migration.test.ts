import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { legacyPreviewKey } from '@/lib/r2'

const DRIZZLE_DIR = join(process.cwd(), 'drizzle')
const JOURNAL = JSON.parse(readFileSync(join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; tag: string }>
}

async function applyRange(client: PGlite, fromIdx: number, toIdx: number): Promise<void> {
  for (const entry of JOURNAL.entries) {
    if (entry.idx < fromIdx || entry.idx > toIdx) continue
    const sql = readFileSync(join(DRIZZLE_DIR, `${entry.tag}.sql`), 'utf8')
    for (const stmt of sql.split('--> statement-breakpoint')) {
      const trimmed = stmt.trim()
      if (trimmed) await client.exec(trimmed)
    }
  }
}

describe('migrations 0053-0055: lossless unification into 7 core tables', () => {
  let client: PGlite
  let db: ReturnType<typeof drizzle<typeof schema>>

  const USER_ID = 'user-1'
  const CFG_ID = '11111111-1111-4111-8111-111111111111'
  const CFG_VER_ID = '22222222-2222-4222-8222-222222222222'
  const CFG_DESKTOP_ID = '33333333-3333-4333-8333-333333333333'
  const MOD_ID = '44444444-4444-4444-8444-444444444444'
  const MOD_VER_ID = '55555555-5555-4555-8555-555555555555'
  const MOD_DESKTOP_ID = '66666666-6666-4666-8666-666666666666'
  const TERM_THEME_ID = '77777777-7777-4777-8777-777777777777'
  const DESK_THEME_ID = '88888888-8888-4888-8888-888888888888'
  const SHA = 'a'.repeat(40)
  const LOOK_SHA = 'b'.repeat(64)

  beforeAll(async () => {
    client = await PGlite.create()
    // Apply all legacy migrations 0000..0052
    await applyRange(client, 0, 52)

    // Populate every legacy table with realistic rows
    await client.exec(`
      INSERT INTO "user" (id, name, email, email_verified, username, created_at, updated_at)
      VALUES ('${USER_ID}', 'Nate', 'nate@example.com', true, 'nathanab', now(), now());

      INSERT INTO configs (id, slug, author_id, tags, all_tags, status, current_version_id, upvote_count, copy_count, first_published_at)
      VALUES ('${CFG_ID}', 'minimal-bar', '${USER_ID}', '["git"]'::jsonb, '["git","bash"]'::jsonb, 'published', '${CFG_VER_ID}', 9, 42, '2026-09-01T00:00:00Z');

      INSERT INTO config_versions (id, config_id, version_number, title, description, source, interpreter, content_sha256, network_hosts, reads_claude_token, status, reviewed_by, reviewed_at, approval_email_status, approval_email_sent_at)
      VALUES ('${CFG_VER_ID}', '${CFG_ID}', 1, 'Minimal Bar', 'Clean bar', 'echo hi', 'bash', 'sha-cfg-1', '[]'::jsonb, false, 'approved', 'admin-1', '2026-09-01T00:00:00Z', 'sent', '2026-09-01T00:01:00Z');

      INSERT INTO previews (script_sha, scenario_key, segments, raw_stdout, exit_code, timed_out, trace)
      VALUES ('sha-cfg-1', 'opus-4-6-mid', '[{"text":"hi"}]'::jsonb, 'hi', 0, 0, '{}'::jsonb);

      INSERT INTO config_desktop_previews (id, config_version_id, kind, png, width, height, desktop_version, engine_version, mod_commit_sha)
      VALUES ('${CFG_DESKTOP_ID}', '${CFG_VER_ID}', 'shot', '\\x89504e47'::bytea, 600, 80, '1.2.3', '2.1.300', '${SHA}');

      INSERT INTO copy_events (config_id, ip_hash) VALUES ('${CFG_ID}', 'ip-hash-1');
      INSERT INTO votes (user_id, config_id) VALUES ('${USER_ID}', '${CFG_ID}');

      INSERT INTO render_jobs (config_version_id, status, attempts)
      VALUES ('${CFG_VER_ID}', 'done', 1);

      INSERT INTO mods (id, slug, plugin_name, title, description, author_github, status, current_version_id, tags, all_tags, copy_count)
      VALUES ('${MOD_ID}', 'context-meter', 'context-meter', 'Context Meter', 'Shows context', 'octocat', 'published', '${MOD_VER_ID}', '["token-usage"]'::jsonb, '["token-usage"]'::jsonb, 17);

      INSERT INTO mod_versions (id, mod_id, version_number, repo_url, path, commit_sha, plugin_version, license, footprint, hooks_modules, validated_with, input_steps)
      VALUES ('${MOD_VER_ID}', '${MOD_ID}', 1, 'https://github.com/octocat/context-meter', '', '${SHA}', '1.0.0', 'MIT', '{"events":[],"calls":[]}'::jsonb, '["./index.ts"]'::jsonb, '2.1.300', '[]'::jsonb);

      INSERT INTO mod_previews (mod_version_id, scenario_key, segments, claude_code_version)
      VALUES ('${MOD_VER_ID}', 'default', '[{"text":"meter"}]'::jsonb, '2.1.300');

      INSERT INTO mod_desktop_previews (id, mod_version_id, scenario_key, kind, png, width, height, card_png, card_width, card_height, desktop_version, engine_version)
      VALUES ('${MOD_DESKTOP_ID}', '${MOD_VER_ID}', 'default', 'shot', '\\x89504e47'::bytea, 1100, 900, '\\x89504e47'::bytea, 440, 360, '1.2.3', '2.1.300');

      INSERT INTO mod_copy_events (mod_id, ip_hash) VALUES ('${MOD_ID}', 'ip-hash-2');

      INSERT INTO mod_themes (id, mod_version_id, kind, key, name, "window", source)
      VALUES ('${TERM_THEME_ID}', '${MOD_VER_ID}', 'terminal', 'nord', 'Nord', 'dark', '{"name":"Nord"}');
      INSERT INTO mod_theme_previews (theme_id, segments, claude_code_version)
      VALUES ('${TERM_THEME_ID}', '[{"text":"nord"}]'::jsonb, '2.1.300');

      INSERT INTO mod_themes (id, mod_version_id, kind, key, name, "window", switch_steps)
      VALUES ('${DESK_THEME_ID}', '${MOD_VER_ID}', 'desktop', 'reef', 'Night Reef', 'dark', '["/theme reef"]'::jsonb);
      INSERT INTO mod_theme_desktop_previews (theme_id, png, width, height, card_png, card_width, card_height, look_signature, desktop_version, engine_version)
      VALUES ('${DESK_THEME_ID}', '\\x89504e47'::bytea, 1100, 900, '\\x89504e47'::bytea, 440, 360, '${LOOK_SHA}', '1.2.3', '2.1.300');

      INSERT INTO submissions (id, kind, config_version_id, submitted_by, status, reviewed_by, reviewed_at, approval_email_status, approval_email_sent_at)
      VALUES ('${CFG_VER_ID}', 'status_line', '${CFG_VER_ID}', '${USER_ID}', 'approved', 'admin-1', '2026-09-01T00:00:00Z', 'sent', '2026-09-01T00:01:00Z');

      INSERT INTO unreviewed_mods (owner, plugin_name, description, repo_url, path, commit_sha, committed_at, stars, footprint, validated_with)
      VALUES ('octocat', 'raw', 'Raw', 'https://github.com/octocat/raw', '', '${SHA}', now(), 5, '{"events":[],"calls":[]}'::jsonb, '2.1.300');
    `)

    // Now apply 0053..0055
    await applyRange(client, 53, 55)
    db = drizzle({ client, schema })
  }, 60_000)

  afterAll(async () => {
    await client.close()
  })

  it('migrates all listings, versions, previews, copy events, themes, submissions, and render jobs with deterministic R2 keys', async () => {
    const allListings = await db.select().from(schema.listings)
    expect(allListings).toHaveLength(2)
    expect(allListings.find((l) => l.id === CFG_ID)).toMatchObject({
      kind: 'status_line',
      slug: 'minimal-bar',
      title: 'Minimal Bar',
      authorGithub: 'nathanab',
      copyCount: 42,
      currentVersionId: CFG_VER_ID,
    })
    expect(allListings.find((l) => l.id === MOD_ID)).toMatchObject({
      kind: 'mod',
      slug: 'context-meter',
      pluginName: 'context-meter',
      title: 'Context Meter',
      copyCount: 17,
      currentVersionId: MOD_VER_ID,
    })

    const versions = await db.select().from(schema.listingVersions)
    expect(versions).toHaveLength(2)

    const previews = await db.select().from(schema.listingPreviews)
    expect(previews).toHaveLength(4)
    expect(previews.find((p) => p.id === CFG_DESKTOP_ID)?.imageKey).toBe(
      legacyPreviewKey('config', CFG_DESKTOP_ID),
    )
    expect(previews.find((p) => p.id === MOD_DESKTOP_ID)).toMatchObject({
      imageKey: legacyPreviewKey('mod', MOD_DESKTOP_ID, 'shot'),
      cardImageKey: legacyPreviewKey('mod', MOD_DESKTOP_ID, 'card'),
    })

    const copies = await db.select().from(schema.listingCopyEvents)
    expect(copies).toHaveLength(2)

    const allThemes = await db.select().from(schema.themes)
    expect(allThemes).toHaveLength(2)
    expect(allThemes.find((t) => t.id === TERM_THEME_ID)?.terminalSegments).toEqual([
      { text: 'nord' },
    ])
    expect(allThemes.find((t) => t.id === DESK_THEME_ID)).toMatchObject({
      imageKey: legacyPreviewKey('theme', DESK_THEME_ID, 'shot'),
      cardImageKey: legacyPreviewKey('theme', DESK_THEME_ID, 'card'),
      lookSignature: LOOK_SHA,
    })

    const [sub] = await db.select().from(schema.submissions)
    expect(sub).toMatchObject({ id: CFG_VER_ID, kind: 'status_line', status: 'approved' })
    expect(sub?.emailSentAt).toBeInstanceOf(Date)

    const [job] = await db.select().from(schema.renderJobs)
    expect(job).toMatchObject({ versionId: CFG_VER_ID, status: 'done' })
  })

  it('drops all 15 legacy tables and leaves exactly the 7 app tables + 4 auth tables', async () => {
    const res = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    )
    expect(res.rows.map((r) => r.tablename)).toEqual([
      'account',
      'listing_copy_events',
      'listing_previews',
      'listing_versions',
      'listings',
      'render_jobs',
      'session',
      'submissions',
      'themes',
      'user',
      'verification',
    ])
  })

  it('enforces mod slug immutability once published via trigger', async () => {
    let caught: unknown
    try {
      await db
        .update(schema.listings)
        .set({ slug: 'renamed-mod' })
        .where(eq(schema.listings.id, MOD_ID))
    } catch (err) {
      caught = err
    }
    const cause = caught instanceof Error ? caught.cause : null
    expect(cause instanceof Error ? cause.message : '').toMatch(/slug never changes/)
  })
})
