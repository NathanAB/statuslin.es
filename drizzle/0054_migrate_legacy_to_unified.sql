-- Custom SQL migration file: lossless data migration from the 17 legacy tables into the 7 unified
-- core tables (`listings`, `listing_versions`, `listing_previews`, `listing_copy_events`, `themes`,
-- plus updated `submissions` and `render_jobs`).
--
-- Before running this on staging/production, export existing Desktop preview PNGs to R2 with:
--   bun run with-env <env> scripts/export-previews-to-r2.ts
-- so every `previews/legacy/...` key written below already exists in R2.

-- 1. Status lines: configs -> listings
INSERT INTO "listings" (
  "id", "kind", "slug", "plugin_name", "title", "description", "author_id", "author_github",
  "status", "current_version_id", "tags", "all_tags", "copy_count", "first_published_at", "created_at"
)
SELECT
  c."id",
  'status_line',
  c."slug",
  NULL,
  COALESCE(cv."title", ''),
  COALESCE(cv."description", ''),
  c."author_id",
  COALESCE(u."username", u."name", ''),
  c."status",
  c."current_version_id",
  c."tags",
  c."all_tags",
  c."copy_count",
  c."first_published_at",
  c."created_at"
FROM "configs" c
LEFT JOIN "user" u ON u."id" = c."author_id"
LEFT JOIN LATERAL (
  SELECT v."title", v."description"
  FROM "config_versions" v
  WHERE v."config_id" = c."id"
  ORDER BY (v."id" = c."current_version_id") DESC NULLS LAST, v."version_number" DESC
  LIMIT 1
) cv ON TRUE;--> statement-breakpoint

-- 2. Mods: mods -> listings
INSERT INTO "listings" (
  "id", "kind", "slug", "plugin_name", "title", "description", "author_id", "author_github",
  "status", "current_version_id", "tags", "all_tags", "copy_count", "first_published_at", "created_at"
)
SELECT
  m."id",
  'mod',
  m."slug",
  m."plugin_name",
  m."title",
  m."description",
  NULL,
  m."author_github",
  m."status",
  m."current_version_id",
  m."tags",
  m."all_tags",
  m."copy_count",
  CASE WHEN m."status" = 'published' THEN m."created_at" ELSE NULL END,
  m."created_at"
FROM "mods" m;--> statement-breakpoint

-- 3. Status line versions: config_versions -> listing_versions
INSERT INTO "listing_versions" (
  "id", "listing_id", "kind", "version_number", "title", "description", "license", "generated_content",
  "source", "interpreter", "content_sha256", "source_html", "network_hosts", "reads_claude_token", "source_url",
  "created_at"
)
SELECT
  v."id",
  v."config_id",
  'status_line',
  v."version_number",
  v."title",
  v."description",
  v."license",
  v."generated_content",
  v."source",
  v."interpreter",
  v."content_sha256",
  v."source_html",
  v."network_hosts",
  v."reads_claude_token",
  v."source_url",
  v."created_at"
FROM "config_versions" v;--> statement-breakpoint

-- 4. Mod versions: mod_versions -> listing_versions
INSERT INTO "listing_versions" (
  "id", "listing_id", "kind", "version_number", "title", "description", "license", "generated_content",
  "repo_url", "path", "commit_sha", "plugin_version", "footprint", "hooks_modules", "validated_with",
  "input_steps", "card_surface", "terminal", "created_at"
)
SELECT
  v."id",
  v."mod_id",
  'mod',
  v."version_number",
  m."title",
  m."description",
  v."license",
  v."generated_content",
  v."repo_url",
  v."path",
  v."commit_sha",
  v."plugin_version",
  v."footprint",
  v."hooks_modules",
  v."validated_with",
  v."input_steps",
  v."card_surface",
  v."terminal",
  v."created_at"
FROM "mod_versions" v
INNER JOIN "mods" m ON m."id" = v."mod_id";--> statement-breakpoint

-- 5. Status line terminal previews: previews -> listing_previews
INSERT INTO "listing_previews" (
  "id", "script_sha", "surface", "scenario_key",
  "segments", "raw_stdout", "exit_code", "timed_out", "trace", "created_at"
)
SELECT
  p."id",
  p."script_sha",
  'terminal',
  p."scenario_key",
  p."segments",
  p."raw_stdout",
  p."exit_code",
  (p."timed_out" = 1),
  p."trace",
  p."created_at"
FROM "previews" p;--> statement-breakpoint

-- 6. Status line Desktop previews: config_desktop_previews -> listing_previews (R2 keys)
INSERT INTO "listing_previews" (
  "id", "listing_version_id", "surface", "scenario_key",
  "desktop_kind", "image_key", "width", "height",
  "desktop_version", "engine_version", "mod_commit_sha", "created_at"
)
SELECT
  p."id",
  p."config_version_id",
  'desktop',
  'desktop',
  p."kind",
  CASE WHEN p."kind" = 'shot' THEN 'previews/legacy/config/' || p."id"::text || '.png' ELSE NULL END,
  p."width",
  p."height",
  p."desktop_version",
  p."engine_version",
  p."mod_commit_sha",
  p."created_at"
FROM "config_desktop_previews" p;--> statement-breakpoint

-- 7. Mod terminal previews: mod_previews -> listing_previews
INSERT INTO "listing_previews" (
  "id", "listing_version_id", "surface", "scenario_key",
  "segments", "claude_code_version", "created_at"
)
SELECT
  p."id",
  p."mod_version_id",
  'terminal',
  p."scenario_key",
  p."segments",
  p."claude_code_version",
  p."created_at"
FROM "mod_previews" p;--> statement-breakpoint

-- 8. Mod Desktop previews: mod_desktop_previews -> listing_previews (R2 keys)
INSERT INTO "listing_previews" (
  "id", "listing_version_id", "surface", "scenario_key",
  "desktop_kind", "image_key", "width", "height",
  "card_image_key", "card_width", "card_height",
  "desktop_version", "engine_version", "created_at"
)
SELECT
  p."id",
  p."mod_version_id",
  'desktop',
  p."scenario_key",
  p."kind",
  CASE WHEN p."kind" = 'shot' THEN 'previews/legacy/mod/' || p."id"::text || '.png' ELSE NULL END,
  p."width",
  p."height",
  CASE WHEN p."kind" = 'shot' THEN 'previews/legacy/mod/' || p."id"::text || '-card.png' ELSE NULL END,
  p."card_width",
  p."card_height",
  p."desktop_version",
  p."engine_version",
  p."created_at"
FROM "mod_desktop_previews" p;--> statement-breakpoint

-- 9. Copy events: copy_events + mod_copy_events -> listing_copy_events
INSERT INTO "listing_copy_events" ("id", "listing_id", "ip_hash", "created_at")
SELECT "id", "config_id", "ip_hash", "created_at" FROM "copy_events"
UNION ALL
SELECT "id", "mod_id", "ip_hash", "created_at" FROM "mod_copy_events";--> statement-breakpoint

-- 10. Themes + inline previews: mod_themes + mod_theme_previews + mod_theme_desktop_previews -> themes
INSERT INTO "themes" (
  "id", "listing_version_id", "kind", "key", "name", "window", "uses_terminal_colors",
  "source", "switch_steps", "unlisted_reason",
  "terminal_segments", "claude_code_version",
  "image_key", "width", "height", "card_image_key", "card_width", "card_height",
  "look_signature", "desktop_version", "engine_version", "previewed_at", "created_at"
)
SELECT
  t."id",
  t."mod_version_id",
  t."kind",
  t."key",
  t."name",
  t."window",
  t."uses_terminal_colors",
  t."source",
  t."switch_steps",
  t."unlisted_reason",
  tp."segments",
  tp."claude_code_version",
  CASE WHEN dp."id" IS NOT NULL THEN 'previews/legacy/theme/' || t."id"::text || '.png' ELSE NULL END,
  dp."width",
  dp."height",
  CASE WHEN dp."id" IS NOT NULL THEN 'previews/legacy/theme/' || t."id"::text || '-card.png' ELSE NULL END,
  dp."card_width",
  dp."card_height",
  dp."look_signature",
  dp."desktop_version",
  dp."engine_version",
  COALESCE(dp."created_at", tp."created_at"),
  t."created_at"
FROM "mod_themes" t
LEFT JOIN "mod_theme_previews" tp ON tp."theme_id" = t."id"
LEFT JOIN "mod_theme_desktop_previews" dp ON dp."theme_id" = t."id";--> statement-breakpoint

-- 11. Point render_jobs at listing_versions
UPDATE "render_jobs" SET "version_id" = "config_version_id" WHERE "version_id" IS NULL;--> statement-breakpoint

-- 12. Collapse submissions email tracking into email_sent_at + email_error
UPDATE "submissions"
SET
  "email_sent_at" = COALESCE("approval_email_sent_at", "rejection_email_sent_at"),
  "email_error" = COALESCE("approval_email_error", "rejection_email_error");--> statement-breakpoint

-- 13. Deferred composite FK: a listing's current_version_id must be one of its own versions
ALTER TABLE "listings" ADD CONSTRAINT "listings_current_version_fk"
  FOREIGN KEY ("current_version_id", "id") REFERENCES "listing_versions" ("id", "listing_id")
  DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint

-- 14. Mod slug immutability trigger (ADR 0005): once a mod leaves draft, its slug never changes
CREATE FUNCTION "listings_refuse_mod_slug_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'mod "%" is %; its slug never changes once it leaves draft', OLD."slug", OLD."status"
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = 'listings_slug_immutable', TABLE = 'listings', COLUMN = 'slug';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "listings_slug_immutable"
  BEFORE UPDATE OF "slug" ON "listings"
  FOR EACH ROW
  WHEN (OLD."kind" = 'mod' AND OLD."status" <> 'draft' AND NEW."slug" IS DISTINCT FROM OLD."slug")
  EXECUTE FUNCTION "listings_refuse_mod_slug_change"();--> statement-breakpoint
DROP TRIGGER IF EXISTS "mods_slug_immutable" ON "mods";--> statement-breakpoint
DROP FUNCTION IF EXISTS "mods_refuse_slug_change"();
