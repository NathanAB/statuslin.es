CREATE TABLE "listing_copy_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"ip_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listing_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_version_id" uuid,
	"script_sha" text,
	"surface" text NOT NULL,
	"scenario_key" text NOT NULL,
	"segments" jsonb,
	"raw_stdout" text,
	"exit_code" integer,
	"timed_out" boolean,
	"trace" jsonb,
	"claude_code_version" text,
	"desktop_kind" text,
	"image_key" text,
	"width" integer,
	"height" integer,
	"card_image_key" text,
	"card_width" integer,
	"card_height" integer,
	"desktop_version" text,
	"engine_version" text,
	"mod_commit_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_previews_surface_check" CHECK ("listing_previews"."surface" IN ('terminal', 'desktop')),
	CONSTRAINT "listing_previews_owner_check" CHECK ((("listing_previews"."listing_version_id" IS NOT NULL AND "listing_previews"."script_sha" IS NULL) OR ("listing_previews"."listing_version_id" IS NULL AND "listing_previews"."script_sha" IS NOT NULL AND "listing_previews"."surface" = 'terminal')) IS TRUE),
	CONSTRAINT "listing_previews_desktop_check" CHECK (("listing_previews"."surface" = 'terminal' OR (("listing_previews"."desktop_kind" = 'shot' AND "listing_previews"."image_key" IS NOT NULL AND "listing_previews"."width" > 0 AND "listing_previews"."height" > 0) OR ("listing_previews"."desktop_kind" = 'nothing' AND "listing_previews"."image_key" IS NULL AND "listing_previews"."width" IS NULL AND "listing_previews"."height" IS NULL AND "listing_previews"."card_image_key" IS NULL AND "listing_previews"."card_width" IS NULL AND "listing_previews"."card_height" IS NULL))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "listing_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version_number" integer NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"license" text,
	"generated_content" jsonb,
	"source" text,
	"interpreter" text,
	"content_sha256" text,
	"source_html" text,
	"network_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reads_claude_token" boolean DEFAULT false NOT NULL,
	"source_url" text,
	"repo_url" text,
	"path" text,
	"commit_sha" text,
	"plugin_version" text,
	"footprint" jsonb,
	"hooks_modules" jsonb,
	"validated_with" text,
	"input_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"card_surface" text,
	"terminal" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_versions_id_listing_uq" UNIQUE("id","listing_id"),
	CONSTRAINT "listing_versions_kind_check" CHECK ("listing_versions"."kind" IN ('status_line', 'mod')),
	CONSTRAINT "listing_versions_kind_shape_check" CHECK ((("listing_versions"."kind" = 'status_line' AND "listing_versions"."source" IS NOT NULL AND "listing_versions"."interpreter" IS NOT NULL AND "listing_versions"."content_sha256" IS NOT NULL AND "listing_versions"."repo_url" IS NULL AND "listing_versions"."commit_sha" IS NULL) OR ("listing_versions"."kind" = 'mod' AND "listing_versions"."repo_url" IS NOT NULL AND "listing_versions"."repo_url" ~ '^https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' AND "listing_versions"."repo_url" !~* '(\.git|/\.{1,2})$' AND "listing_versions"."path" IS NOT NULL AND "listing_versions"."path" ~ '^([A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*)?$' AND "listing_versions"."path" !~ '(^|/)\.{1,2}(/|$)' AND "listing_versions"."commit_sha" IS NOT NULL AND "listing_versions"."commit_sha" ~ '^[0-9a-f]{40}$' AND "listing_versions"."footprint" IS NOT NULL AND "listing_versions"."validated_with" IS NOT NULL AND "listing_versions"."source" IS NULL)) IS TRUE),
	CONSTRAINT "listing_versions_card_surface_check" CHECK ("listing_versions"."card_surface" IS NULL OR "listing_versions"."card_surface" = 'terminal')
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"slug" text NOT NULL,
	"plugin_name" text,
	"title" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"author_id" text,
	"author_github" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version_id" uuid,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"all_tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"copy_count" integer DEFAULT 0 NOT NULL,
	"first_published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listings_kind_check" CHECK ("listings"."kind" IN ('status_line', 'mod')),
	CONSTRAINT "listings_status_check" CHECK ("listings"."status" IN ('draft', 'published', 'removed')),
	CONSTRAINT "listings_kind_shape_check" CHECK ((("listings"."kind" = 'status_line' AND "listings"."author_id" IS NOT NULL AND "listings"."plugin_name" IS NULL) OR ("listings"."kind" = 'mod' AND "listings"."plugin_name" IS NOT NULL AND "listings"."slug" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' AND "listings"."plugin_name" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$')) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE "themes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"window" text NOT NULL,
	"uses_terminal_colors" boolean DEFAULT false NOT NULL,
	"source" text,
	"switch_steps" jsonb,
	"unlisted_reason" text,
	"terminal_segments" jsonb,
	"claude_code_version" text,
	"image_key" text,
	"width" integer,
	"height" integer,
	"card_image_key" text,
	"card_width" integer,
	"card_height" integer,
	"look_signature" text,
	"desktop_version" text,
	"engine_version" text,
	"previewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "themes_kind_check" CHECK ("themes"."kind" IN ('terminal', 'desktop')),
	CONSTRAINT "themes_kind_shape_check" CHECK ((("themes"."kind" = 'terminal' AND "themes"."source" IS NOT NULL AND "themes"."switch_steps" IS NULL) OR ("themes"."kind" = 'desktop' AND "themes"."source" IS NULL AND jsonb_typeof("themes"."switch_steps") = 'array')) IS TRUE),
	CONSTRAINT "themes_window_check" CHECK ("themes"."window" IN ('light', 'dark')),
	CONSTRAINT "themes_key_check" CHECK ("themes"."key" ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' AND length("themes"."key") <= 64),
	CONSTRAINT "themes_name_check" CHECK (length("themes"."name") BETWEEN 1 AND 64),
	CONSTRAINT "themes_look_check" CHECK ("themes"."look_signature" IS NULL OR "themes"."look_signature" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "themes_desktop_preview_check" CHECK ((("themes"."image_key" IS NULL AND "themes"."width" IS NULL AND "themes"."height" IS NULL AND "themes"."card_image_key" IS NULL AND "themes"."card_width" IS NULL AND "themes"."card_height" IS NULL) OR ("themes"."image_key" IS NOT NULL AND "themes"."width" > 0 AND "themes"."height" > 0 AND "themes"."card_image_key" IS NOT NULL AND "themes"."card_width" > 0 AND "themes"."card_height" > 0)) IS TRUE)
);
--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "version_id" uuid;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "email_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "email_error" text;--> statement-breakpoint
ALTER TABLE "listing_copy_events" ADD CONSTRAINT "listing_copy_events_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_previews" ADD CONSTRAINT "listing_previews_listing_version_id_listing_versions_id_fk" FOREIGN KEY ("listing_version_id") REFERENCES "public"."listing_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_versions" ADD CONSTRAINT "listing_versions_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "themes" ADD CONSTRAINT "themes_listing_version_id_listing_versions_id_fk" FOREIGN KEY ("listing_version_id") REFERENCES "public"."listing_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_copy_events_listing_ip_uq" ON "listing_copy_events" USING btree ("listing_id","ip_hash");--> statement-breakpoint
CREATE INDEX "listing_previews_version_idx" ON "listing_previews" USING btree ("listing_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "listing_previews_sha_scenario_uq" ON "listing_previews" USING btree ("script_sha","scenario_key") WHERE "listing_previews"."script_sha" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_previews_version_surface_scenario_uq" ON "listing_previews" USING btree ("listing_version_id","surface","scenario_key") WHERE "listing_previews"."listing_version_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_versions_listing_version_uq" ON "listing_versions" USING btree ("listing_id","version_number");--> statement-breakpoint
CREATE UNIQUE INDEX "listing_versions_mod_source_uq" ON "listing_versions" USING btree ("listing_id","repo_url","path","commit_sha") WHERE "listing_versions"."kind" = 'mod';--> statement-breakpoint
CREATE INDEX "listing_versions_sha_idx" ON "listing_versions" USING btree ("content_sha256") WHERE "listing_versions"."content_sha256" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "listings_kind_slug_uq" ON "listings" USING btree ("kind","slug");--> statement-breakpoint
CREATE INDEX "listings_kind_status_idx" ON "listings" USING btree ("kind","status");--> statement-breakpoint
CREATE INDEX "listings_author_created_idx" ON "listings" USING btree ("author_id","created_at");--> statement-breakpoint
CREATE INDEX "listings_all_tags_gin" ON "listings" USING gin ("all_tags");--> statement-breakpoint
CREATE UNIQUE INDEX "themes_version_key_uq" ON "themes" USING btree ("listing_version_id","kind","key");--> statement-breakpoint
CREATE UNIQUE INDEX "themes_version_name_uq" ON "themes" USING btree ("listing_version_id","kind",lower("name"));--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_version_id_listing_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."listing_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "render_jobs_version_idx" ON "render_jobs" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "render_jobs_status_idx" ON "render_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "submissions_status_idx" ON "submissions" USING btree ("status","created_at");