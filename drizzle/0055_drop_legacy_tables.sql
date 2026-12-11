ALTER TABLE "submissions" DROP CONSTRAINT "submissions_config_version_id_unique";--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_mod_version_id_unique";--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_id_is_version_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_kind_version_check";--> statement-breakpoint
ALTER TABLE "render_jobs" DROP CONSTRAINT "render_jobs_config_version_id_config_versions_id_fk";--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_config_version_id_config_versions_id_fk";--> statement-breakpoint
ALTER TABLE "submissions" DROP CONSTRAINT "submissions_mod_version_id_mod_versions_id_fk";--> statement-breakpoint
ALTER TABLE "render_jobs" ALTER COLUMN "version_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_id_listing_versions_id_fk" FOREIGN KEY ("id") REFERENCES "public"."listing_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" DROP COLUMN "config_version_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "config_version_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "mod_version_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "rejection_email_status";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "rejection_email_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "rejection_email_error";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "rejection_email_sent_at";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "approval_email_status";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "approval_email_id";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "approval_email_error";--> statement-breakpoint
ALTER TABLE "submissions" DROP COLUMN "approval_email_sent_at";--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_kind_check" CHECK ("submissions"."kind" IN ('status_line', 'mod'));--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_status_check" CHECK ("submissions"."status" IN ('pending', 'approved', 'rejected', 'superseded'));--> statement-breakpoint
ALTER TABLE "config_versions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "configs" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "copy_events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "votes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "config_desktop_previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_copy_events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_desktop_previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_versions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mods" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_theme_desktop_previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_theme_previews" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mod_themes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "unreviewed_mods" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "config_versions" CASCADE;--> statement-breakpoint
DROP TABLE "configs" CASCADE;--> statement-breakpoint
DROP TABLE "copy_events" CASCADE;--> statement-breakpoint
DROP TABLE "previews" CASCADE;--> statement-breakpoint
DROP TABLE "votes" CASCADE;--> statement-breakpoint
DROP TABLE "config_desktop_previews" CASCADE;--> statement-breakpoint
DROP TABLE "mod_copy_events" CASCADE;--> statement-breakpoint
DROP TABLE "mod_desktop_previews" CASCADE;--> statement-breakpoint
DROP TABLE "mod_previews" CASCADE;--> statement-breakpoint
DROP TABLE "mod_versions" CASCADE;--> statement-breakpoint
DROP TABLE "mods" CASCADE;--> statement-breakpoint
DROP TABLE "mod_theme_desktop_previews" CASCADE;--> statement-breakpoint
DROP TABLE "mod_theme_previews" CASCADE;--> statement-breakpoint
DROP TABLE "mod_themes" CASCADE;--> statement-breakpoint
DROP TABLE "unreviewed_mods" CASCADE;
