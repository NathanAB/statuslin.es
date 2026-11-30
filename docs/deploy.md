# Deploy runbook — staging → production

How statuslin.es ships. Same code, three environments; the only thing that differs is
where the values live. Decided 2026-06-13.

## The model

The app reads `process.env` at runtime (via `requireEnv`, `src/lib/env.ts`). How that gets
filled differs per environment:

| | Local | Staging | Production |
|---|---|---|---|
| Runs on | your machine | Fly app `statuslines-staging` | Fly app `statuslines` |
| Database | Neon `dev` branch | Neon `staging` branch | Neon `production` branch |
| GitHub OAuth app | your existing dev app | staging OAuth app | production OAuth app |
| Domain | `localhost` | `staging.statuslin.es` | `statuslin.es` |
| `BETTER_AUTH_URL` | `http://localhost:3100` | `https://staging.statuslin.es` | `https://statuslin.es` |
| Secrets live in | `.env.local` (gitignored) | Fly secret store | Fly secret store |
| E2B | shared key + template | shared key + template | shared key + template |

**Staging and production run the same Docker image.** You validate an image on staging, then
deploy that exact image (by digest) to production — never a separate rebuild.

## Fingerprinted asset retention

Each candidate image is self-contained with the current plus nineteen prior distinct
`/assets/**` generations. The Docker build mounts the previous production image's `.output`
read-only, builds the current generation, then `scripts/retain-build-assets.ts` copies the selected
historical files and writes `.output/public/assets/.asset-generations.json`. Identical generations
and identical files are stored once; malformed manifests, missing files, unsafe paths, symlinks,
and same-name files with different contents fail the build.

Nitro's generated static manifest knows only about the current build. Current assets are served by
Nitro's normal static middleware; on a miss, the explicit method-agnostic `/assets/**` handler runs
before the catch-all renderer and serves retained `GET`/`HEAD` files with immutable caching. Other
methods return 405. Do not add a non-fallthrough `publicAssets` base for this directory: it would
intercept retained paths before the fallback can inspect them safely.

`PREVIOUS_IMAGE` defaults to the Dockerfile's empty `asset-retention-bootstrap` stage so the first
build has a valid `/app/.output/public/assets` mount. Normal staging deploys must override it with
the exact currently running production image; production still promotes the tested staging digest
without rebuilding.

## What runs in each Fly app

One process group, **web** (`bun run .output/server/index.mjs`, declared in `fly.toml` for prod and
`fly.staging.toml` for staging): public, serves site + auth + API. It also renders submitted status
lines through E2B, in the background ([ADR 0006](./adr/0006-renders-run-on-demand.md)):

- A submission, the admin's re-queue and "Run network preview" each start a drain in that machine
  (`src/server/render-drain.ts`).
- Each machine drains once at startup (`src/server/render-drain-plugin.ts`), which picks up jobs
  queued while no machine was running.
- Several machines can render at once; each job is claimed with a conditional update.
- A machine that Fly stops (a deploy, or auto-stop) gets SIGINT and puts the job it is rendering
  back: `queued`, or `held` for a network job. The next drain renders it: the next submission, a
  machine start, or the admin's re-queue, which accepts a job that is already queued and starts a
  drain for it.
- A job left `running` for over 15 minutes (`STALE_RUNNING_JOB_MS`) was cut off by a crash. The next
  drain puts it back the same way, and the admin's re-queue accepts it too. Nothing notices it before
  then: drains only run on the triggers above.
- A job cut off on its third attempt (`MAX_RENDER_ATTEMPTS`), or after its submission was decided,
  fails instead.

There is no worker process. Mod previews and status lines' Claude Desktop previews render from the
operator's machine (`render:mods`, `render:status-line-desktop`).

## The environment variables

From `.env.schema` (the committed contract, which [varlock](https://varlock.dev) validates):

| var | differs per env? | notes |
|---|---|---|
| `DATABASE_URL` | yes | the env's Neon branch; use the **pooled** connection string, and add **`sslmode=require`** (or verify-ca / verify-full) so the connection is encrypted — staging and prod refuse to boot without it (`src/db/assert-tls.ts`) |
| `BETTER_AUTH_SECRET` | yes | a distinct random secret per env (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL` | yes | the env's public origin; everything else (dev port, auth origins) derives from this |
| `GITHUB_CLIENT_ID` | yes | the env's OAuth app |
| `GITHUB_CLIENT_SECRET` | yes | the env's OAuth app |
| `E2B_API_KEY` | no | one E2B account serves all envs |
| `RENDER_RUNNER` | — | **local only**: `fake` renders submissions without E2B. Leave unset on staging and production, which refuse it (`NODE_ENV=production`) |
| `RESEND_API_KEY` | yes | server-only key used to email submission review decisions |
| `NOINDEX_SITE` | yes | `true` only on staging, set in `fly.staging.toml` `[env]` (not a secret): every response then carries `X-Robots-Tag: noindex, nofollow` so search engines drop staging. Off when unset or any value but `true`, so production (`fly.toml` leaves it out) stays indexable. robots.txt still allows crawling, or crawlers would never see the header |
| `GITHUB_TOKEN` | yes, for mod submissions | the web server calls GitHub when a user submits a mod and when an admin approves one; without it those calls share GitHub's 60-requests-an-hour anonymous limit per IP, and run out after a handful of submissions. The operator mod scripts (`import:mods`, `render:mods`, `input-steps:mods`, `publish-mod`, `check-mods`, …) read it from `.env.local` or the shell too. A fine-grained token with public-repository read access (the default, no extra permissions) is enough: never one that can read private repositories |
| `POSTHOG_API_KEY` | production only, build time | a PostHog personal API key, limited to the statuslin.es project with `error_tracking:write` only. The image build uses it to upload the browser bundle's source maps, so error tracking shows `src/` files; the maps are then deleted, so none is served. Not a Fly secret: `deploy:staging` reads it from `.env.production` and hands it to the Docker build as a build secret. Unset, the build makes no source maps |

No R2 keys — preview data is stored in Postgres (`previews` table), and OG card images are rendered on
the fly by the app (`src/og`), not stored. R2 isn't used.

## One-time setup (per environment)

### Neon
Branch the existing project: `dev` (your current DB), `staging`, `production`. Grab each
branch's **pooled** connection string for that env's `DATABASE_URL`.

### GitHub OAuth apps
A GitHub OAuth app holds exactly one callback URL, so each host needs its own app: the **dev**
app already exists (callback `http://localhost:3100/...`), and you create **staging** + **prod**.
For each new one:
- Homepage: the env's origin.
- Authorization callback URL: `<origin>/api/auth/callback/github`
  (e.g. `https://staging.statuslin.es/api/auth/callback/github`).
- Copy its client ID + secret into that env's secrets.

### E2B (once, account-wide)
1. Sign up at e2b.dev, put the API key in your local `.env.local`.
2. Build the custom sandbox template: `bun run build:e2b-template` (bakes in jq/bc/gawk/column/strace).
   Serves every environment since they share the E2B account.

### Resend (once, account-wide)
1. Add and verify the `statuslin.es` sending domain in Resend, including its DNS records.
2. Create separate API keys for staging and production, then set each environment's
   `RESEND_API_KEY`.
3. Approval and rejection emails are sent from `statuslin.es reviews <reviews@statuslin.es>` with replies going to
   `hello@statuslin.es`.

### Fly apps
```sh
fly apps create statuslines-staging
fly apps create statuslines      # production
```
Set each app's secrets (per-env values from above) from a gitignored local file, `.env.staging` or
`.env.production`. They're the *source you push from*, never read by the servers. Each holds that
env's values for the variables in `.env.schema`, and its secrets are encrypted with a key in your
Mac's Secure Enclave, so reading them back asks for Touch ID:
```sh
APP_ENV=staging bunx varlock encrypt --file .env.staging   # after adding or changing a plaintext secret
bun run secrets:push staging --dry-run                     # validate, and list what would change
bun run secrets:push staging                               # make the staging app's secrets match
```
Use `production` the same way. `secrets:push` targets the app in `fly.staging.toml` / `fly.toml`. It
reads only `.env.schema` and the env file, never `.env.local`, `.env.development` or your shell. It
refuses while a required value is missing, a value fails its type, an unknown argument is passed, a
secret in the env file is still plaintext, or `DATABASE_URL` lacks an encrypting `sslmode` (the same
rule the app enforces at boot, `src/db/assert-tls.ts`, so a bad URL never restarts the app into a
crash). It manages the variables tagged `fly` in the schema: it
sets each one the file sets, through `fly secrets import`, and unsets each one the file no longer sets
but Fly still has. Each of those steps restarts the app's machines. Fly secrets the schema doesn't tag
`fly` are listed and left alone. Never pipe an env file into `fly secrets import` yourself: Fly would
store the encrypted text.

To run a script against staging or production, such as `generate:content`, use
`bun run with-env staging scripts/generate-content.ts --all --prepare`. It runs the script with that
env's config and nothing from `.env.local` or `.env.development`.

Both commands decrypt with Touch ID, so run them from a real terminal. From an agent's sandboxed
tool shell the prompt never appears and varlock gives up after 60 seconds.

## Per-environment machine size

Staging and prod use **separate Fly config files** so each sizes its machines independently:

- **`fly.toml`** — production (`app = "statuslines"`): web `shared-cpu-2x` / 2GB,
  `min_machines_running = 1`. Add web headroom with `fly scale count web=N`.
- **`fly.staging.toml`** — staging (`app = "statuslines-staging"`): `shared-cpu-1x` / 512MB,
  `min_machines_running = 0` — the web process scales to zero when idle. Stopping can cut a render
  off; the next drain after the 15-minute limit re-queues it.

Fly can't include one file from another, so `[build]`, `[processes]`, `[http_service]` port, and
`[deploy]` are duplicated in both — a header comment in each lists what must stay in sync. Only the
`[[vm]]` size/memory and `min_machines_running` differ on purpose.

**Why two files instead of `fly scale vm`:** a `fly scale vm` / `fly scale memory` change is **reset
on the next deploy** whenever a `[[vm]]` block is in the config. Prod ships by promoting the staging
image, so that promote would shrink prod back every time — the size has to live in the config file.
The sizing rationale: local repeated-wave profiling reproduced large transient SSR peaks before
delayed collection. The 2GB allocation provides operational headroom; the lower `soft_limit` makes
Fly add a machine before the box is in trouble.

## Deploying

Staging:
```sh
bun run deploy:staging
```
This command reads every production machine's full image reference and requires unanimous agreement
on the registry, repository, and digest. It then passes that exact reference to the staging build as
`PREVIOUS_IMAGE`. Missing, malformed, or mixed production images abort before `fly deploy`; do not
replace this command with a direct staging deploy, because doing so drops the previous generation
that the Docker build uses to retain hashed assets.

Before any of that, it runs `scripts/check-docker-context.ts`, which needs a running Docker daemon.
The Dockerfile copies the whole build context into the image, so the check builds the context
locally and aborts if any file in it is git-ignored (a nested worktree's `.env.local`, private
notes). Fix a failure by adding the listed paths to `.dockerignore`, using `**/` for anything nested.

It also reads `POSTHOG_API_KEY` from `.env.production`, which asks for Touch ID, so run it from a
real terminal. The build uploads the browser source maps with it: this build makes the image that
production later runs by digest, so it is the only build that can. If the file doesn't set the key,
the deploy says so and goes ahead without source maps. If the upload fails, the build fails. The
build also fails if any `.map` file is left in `.output/public`.

The `release_command` in the Fly config runs `bun run src/db/migrate.ts` against that env's DB before
the new version goes live. That script applies migrations via `drizzle-orm`'s runtime migrator
(`drizzle-orm/postgres-js/migrator`) reading the committed `drizzle/` SQL folder — it does **not**
use the `drizzle-kit` CLI. So the only things the image must keep are `drizzle-orm` (a runtime
dependency, never pruned) and the `drizzle/` folder (copied in) — verify the `drizzle/` copy
survives when editing the generated Dockerfile.

**Rolling back past the `submissions` table (#83) keeps review state correct.** Until the release
that drops them, every review write lands on `submissions` and on the old review columns of
`config_versions`, in one transaction, so an image from before #83 reads correct review state. After
rolling forward again, run `scripts/reconcile-submissions.ts` as in step 1 of the mods launch runbook
below, to copy what the older image reviewed. Once a release drops those columns, nothing older than
it can run.

**One-time backfill for the `configs.all_tags` release (migration `0018`):** the migration adds the
column with a `'[]'` default, so **existing** published configs start with an empty `all_tags` until
it's populated. Every read path (facet pages, the home tag filter, the sitemap/llms facet list) now
derives from `all_tags`, so until the backfill runs the live facet pages 404 and the tag filter
matches nothing. Immediately after the migrate (before considering the env live), run the pure
re-derivation pass (no model call) against that env's DB:
```sh
DATABASE_URL='<env pooled url>' bun run scripts/backfill-tags.ts --all-tags
```
Run it on **staging first, then production**, same as the other backfill scripts. New submissions get
`all_tags` automatically on publish — this pass is only for rows that existed before the migration.

**One-time backfill for the `burn-rate` tag:** the `burn-rate` facet was added after its configs were
already classified, and the model classifier only (re)tags configs whose tags are still empty — so the
five existing burn-rate configs need a targeted pass. After deploying, run (dry run first, then `--write`):
```sh
DATABASE_URL='<env pooled url>' bun run scripts/tag-burn-rate.ts          # preview
DATABASE_URL='<env pooled url>' bun run scripts/tag-burn-rate.ts --write  # persist + recompute all_tags
```
Idempotent and matches by title, so it's safe to re-run. **Staging first, then production.** New
submissions get `burn-rate` from the classifier, which now knows the criterion.

**One-time backfill for the `weather` + `markets` tags:** same story — these feature facets were added
after their configs were classified, so the existing ones need a targeted pass. After deploying, run
(dry run first, then `--write`):
```sh
DATABASE_URL='<env pooled url>' bun run scripts/tag-weather-markets.ts          # preview
DATABASE_URL='<env pooled url>' bun run scripts/tag-weather-markets.ts --write  # persist + recompute all_tags
```
Idempotent, matches by title. **Staging first, then production.** New submissions get the tags from
the classifier, which now knows both criteria.

**One-time copy regeneration for the "What it does" release:** page copy is now one format for
status lines and mods (summary, steps, notes and tile wording; see "Generated page copy" in
`CLAUDE.md`). Copy stored in the old three-section format no longer renders, so after deploying,
every published status line and mod shows only its fact tiles until its copy is regenerated. Run the
workflow for both kinds against that env's DB; `--all --prepare` lists every version whose copy is
missing or in the old format:
```sh
DATABASE_URL='<env pooled url>' bun run generate:content --all --prepare
DATABASE_URL='<env pooled url>' bun run generate:content --apply          # response JSON on stdin
DATABASE_URL='<env pooled url>' bun run generate:content --all --prepare --mod
DATABASE_URL='<env pooled url>' bun run generate:content --apply --mod    # response JSON on stdin
```
**Staging first, then production.** Rerun `--all --prepare` (and `--mod`) afterwards: it prints `[]`
once nothing is left.

Promote to production with the **gated** command — never promote by hand:
```sh
bun run deploy:prod
```
`scripts/deploy-prod.ts` gates the promotion as one operation:

1. It saves the current production asset URLs referenced by `/`, `/resources`, `/terms`, and one
   linked `/c/<slug>` detail page.
2. It runs a real-browser smoke against staging. The browser requires the expected homepage title,
   exact root canonical, H1, and non-error body; it also fetches every same-origin initial script,
   stylesheet, and modulepreload and requires at least one and success for all.
3. It requests every saved production asset from staging and requires status 200, a file-extension
   appropriate non-HTML content type/body, and one-year immutable caching without contradictory
   `no-cache` or `no-store` directives. Every required production page must reference at least one
   qualifying same-origin asset.
4. Immediately before promotion it re-reads both production and staging image references. Either
   changing during validation aborts. The exact staging image is promoted by digest, without a
   rebuild.
5. After promotion, every saved asset must pass the same status, type/body, and caching checks on
   production.

**Why this is mandatory, not optional:** every source gate (tsc/lint/vitest) passes while the client
bundle is dead — a server-only import leaking into the browser throws `Buffer is not defined`,
hydration fails, every button goes dead, and SSR still returns 200 so nothing alerts. That shipped
to prod for ~2.5h on 2026-06-29. Staging runs the **exact same image** we promote, so smoking staging
smokes the real production bundle. The smoke uses the signed-out checks only (the signed-in half mints
a session against the local dev DB, which staging doesn't share). **Do not** run the two `fly deploy`
commands by hand and skip the smoke — that's the hole that let the crash ship.

## Mods

Mods are Claude Code plugins listed in `/marketplace.json` and shown at `/mods/<slug>`. The slug is
also the mod's marketplace entry name: the plugin's own name, or `<name>-<owner>` when another mod
already has that name (ADR 0005). It never changes once published. Every script below prints its
full usage in its header comment.

`/gallery.json` lists the same published mods in the order `/mods` ranks them, with the facts only
this site has: each mod's install count (null below the count its page hides) and the "what it can
reach" tiles its page shows. `/marketplace.json` can't carry these, since it follows Claude Code's
marketplace schema. Tools, writers and installed mods read it, so bump its `version` on any change
an old reader would misread, such as a renamed or removed field. Its strings are plain text that an
author may have written, with control characters removed and nothing else escaped: a reader escapes
them before putting them into HTML or Markdown. A fact value keeps the backticks its page shows as
code.

### The mods E2B template

Mods render in their own E2B template, separate from the status line template:
```sh
bun run build:e2b-mod-template
```
It prints an immutable snapshot ID. Commit that value as `E2B_MOD_TEMPLATE_ID` in
`src/render/e2b-template.ts` before deploying. Rebuild only when the Claude Code or headless-terminal
version in `scripts/build-e2b-mod-template.ts` changes, or the canned model server
(`src/render/sandbox-anthropic-usage-server.py`) does, since the template holds a copy of it. It
leaves `E2B_TEMPLATE_ID` alone.

### The Desktop E2B template

Claude Desktop previews render in a third template, with Claude Desktop for Linux and its bundled
engine on a virtual display (ADR 0004):
```sh
bun run scripts/build-e2b-desktop-template.ts
```
Commit what it prints as its header comment says. Rebuild it for a Desktop upgrade (below) or a
change to `managedSettings()`, which the build bakes in. After either, re-render every mod and
re-record every status line's Desktop preview with `--all` (below): a settings-only rebuild keeps
the Desktop and engine versions, so the default run counts every stored preview as current.

### Desktop upgrade runbook

The Desktop recorder drives the session by clicking fixed screen positions, so a new Claude Desktop
can move what it clicks. For each Desktop upgrade:
1. Bump the Desktop version in `scripts/build-e2b-desktop-template.ts`, rebuild the template and
   commit its new ID.
2. Check that the scripted clicks still land. It records the no-mod baseline and every curated mod
   (or the plugin names you give it) and writes each PNG to the folder you name; look at them. When
   a position has moved, re-measure `src/render/mods/desktop/screen.ts` and run it again:
   ```sh
   bun run smoke:desktop <out-dir> [plugin-name...]
   ```
   Until then, recording a Desktop theme fails and saves no shot when Desktop's own window has no
   prompt box edge where `screen.ts` puts it, since the theme checks compare fixed regions of it.
3. Re-render every mod (launch runbook step 3), then every status line's Desktop preview (below), on
   staging, then production, so each Desktop preview comes from the new Desktop.

### Status line Desktop previews

A status line's page shows how it looks in Claude Desktop, drawn above the prompt by
statusline-anywhere at the commit its current mod version pins. Like mod previews, these record
from your machine, never on a deployed server. Run it against staging first, then production; it
needs `E2B_API_KEY`, and statusline-anywhere imported (launch runbook step 2):
```sh
DATABASE_URL='<env pooled url>' bun run render:status-line-desktop
```
It records every published status line with no Desktop result, or one recorded with another
Desktop, engine or statusline-anywhere commit, and prints one outcome per status line. `--slug
<slug>` limits it to one; `--all` records every one again. Run it after you publish a status line or
approve an update, after a Desktop upgrade, and after re-pinning statusline-anywhere one step at a
time (`run-repin-mods.ts` runs it for you). A status line's
sandbox reaches only the hosts the admin approved for it, and the Anthropic usage mock answers a
Claude token read, as in the terminal render (ADR 0008). A status line that needs a real Anthropic
host is skipped (`needs an Anthropic host; no Desktop shot`): Desktop holds a fake key. A failed recording keeps its earlier result; rerun it.

### Launch runbook

Run every step against **staging first, then production**, from your machine. `<env pooled url>` is
that environment's `DATABASE_URL`. The import and render steps also need `E2B_API_KEY`.

1. Apply the migrations (`0026` to `0030` add the mods tables and the Desktop previews, plus anything
   newer). `0031` deletes Desktop shots recorded before each shot had a card image, so run step 3
   again after it. The deploy's `release_command` already applies them, so on a deployed environment
   this only confirms it:
   ```sh
   DATABASE_URL='<env pooled url>' bun run db:migrate
   ```
   `0035` and `0036` move status line review state from `config_versions` into the new `submissions`
   table. The `release_command` copies it while machines on the old code are still serving, and they
   write review state only to `config_versions` until the deploy replaces them. Once `fly deploy` has
   finished, copy what they wrote, dry run first:
   ```sh
   DATABASE_URL='<env pooled url>' bun run scripts/reconcile-submissions.ts
   DATABASE_URL='<env pooled url>' bun run scripts/reconcile-submissions.ts --apply
   ```
   Until it has run, /admin is missing submissions the old machines took and shows their decisions
   as pending. A review action on any version they changed is refused (409), so nothing is decided
   twice. A `CONFLICT` line is a difference the old code can't cause: a submission decided
   differently from `config_versions`, or with email state ahead of it. The script leaves it alone
   and exits 1, so settle it by hand.
2. Import the curated mods in `src/mods/curation.json` as drafts. Rerunning skips mods already
   imported at the same commit:
   ```sh
   DATABASE_URL='<env pooled url>' bun run import:mods
   ```
   No two entries may share a plugin name (ADR 0005: a user with both gets one working). Check a
   candidate's plugin.json `name` against the file before reading it: palette plugins are often
   named for the bare palette.
3. Render each mod's previews. One run records every mod in the terminal and in Claude Desktop and
   prints one outcome per mod per surface: rendered, drew nothing, or failed. A failed surface keeps
   its earlier result and leaves the other surface alone. Exit code 1 means a surface failed; rerun
   it, or a single mod with `--slug <slug>`. A mod publishes only once both surfaces have a result.
   The same run records each terminal theme a plugin carries, in that theme, as one outcome line
   per theme. Every terminal theme is recorded in the theme scene (`src/render/mods/theme-scene.ts`):
   a reply, an edit with its diff, and a prompt asking to run a command, the same for every terminal
   theme whatever the plugin's input steps and terminal. Every hook is off in it, so a terminal
   theme's preview never runs the plugin's own code; its hooks show only in the mod's own previews.
   A full run skips themes that already have a preview, and `--slug` records all of that plugin's
   themes again, which is how published themes move to a changed theme scene. A plugin publishes
   only once every theme has a preview. A terminal theme whose screen looks the same as the baseline
   (Claude Code ignored its `theme` setting), or as another theme of the same version, fails with
   that reason and loses its preview, whichever run stored it. Check the plugin name and the theme
   file, then rerun.
   When one terminal theme still can't be recorded, such as one that only changes colours the
   theme scene never draws, leave it unlisted so the plugin's other themes publish:
   ```sh
   DATABASE_URL='<env pooled url>' bun run scripts/unlist-theme.ts <slug> <theme-key> --reason "<why>"
   ```
   It acts on the plugin's newest version and keeps the reason on the theme. The theme stays in the
   plugin people install, so read its file as you would any other, but it shows no card, loses any
   preview it had, `render:mods` no longer records it, and publish no longer waits for it. A re-pin
   lists every theme of the new version again.
   Desktop themes are recorded in the same run, each as a whole-window still of Claude Desktop in the
   theme's own window, after its switch steps. A mod has Desktop themes only once its curation entry
   declares them (`desktopThemes`, one per theme: `key`, `name` as the mod titles it, `window`, and
   `switchSteps`, the commands that switch to it, left out when the mod sets its one theme itself;
   a twin is a theme of its own; each switch step is one slash command with its arguments). Rerun
   `import:mods` after editing them: a version that isn't live yet has its Desktop themes replaced,
   and they need rendering again. A live version's are refused; re-pin the mod to a new commit, or
   unpublish it first. A re-pin of a mod that declares Desktop themes imports only once its
   `desktopThemesCheckedAt` names the new commit (see "Re-pin a mod"). Each theme is recorded twice, and fails with the reason when its window looks
   like Desktop's own, or a theme with switch steps looks like the mod with none (check the steps),
   when it shows the other window than its `window` says, when it differs between the two runs (a
   background that moves can't be listed as a still), when two themes come out as one look, or when
   its shot is over 4 MB (its card over 1 MB). These checks catch a wrong declaration, not code that
   behaves differently in the sandbox: read the pinned code before you publish.
   Run one `render:mods` at a time. Our E2B key allows 20 sandboxes at once. One run never starts
   more than that (`E2B_SANDBOX_LIMIT` in `src/render/mods/sandbox-places.ts`; the rest wait their
   turn), but runs side by side, or alongside `smoke:desktop`, add up past it and fail their themes
   with "Rate limit exceeded". Don't stop a run partway: its Desktop sandboxes live on for up to 25
   minutes and keep holding their slots.
   A published mod's live previews are replaced as soon as it renders:
   ```sh
   DATABASE_URL='<env pooled url>' bun run render:mods
   ```
   `bun run dev` shows the stored Desktop images on mod pages and cards, like staging and production.
4. Generate the page copy. `--all --prepare --mod` prints a request for every published mod and
   curated draft without content in the current format or without a headline (that copy keeps
   rendering until the new copy is applied); a submitted mod gets its copy once it is approved. Answer it per the "Generated page copy" convention in `CLAUDE.md`, and send
   the response JSON to apply on stdin, without writing it to a file:
   ```sh
   DATABASE_URL='<env pooled url>' bun run generate:content --all --prepare --mod
   DATABASE_URL='<env pooled url>' bun run generate:content --apply --mod   # response JSON on stdin
   ```
5. Publish each mod. `<sha>` is the entry's `commitSha` in `src/mods/curation.json`. Run the dry
   run first: check that each preview it prints (the Desktop shot is a PNG under the temp folder)
   shows what the README beside it says the mod draws, and read its WARN lines. Then apply with the
   slug typed back:
   ```sh
   DATABASE_URL='<env pooled url>' bun run scripts/publish-mod.ts <slug> <sha>
   DATABASE_URL='<env pooled url>' bun run scripts/publish-mod.ts <slug> <sha> --apply --confirm=<slug>
   ```
   The issue that tells the author their mod is listed should offer the README badge Markdown from
   the "Badge for your README" section of the mod's page.
   To move a published mod to a newer commit, follow "Re-pin a mod" below.

### Change a mod's input steps

A curated mod's `inputSteps` are what its previews type, and they should show what the mod is for,
the way its README presents it, not an empty first-run state. To change them without moving its
commit, edit the entry in `src/mods/curation.json`, then, on staging and then production:
```sh
DATABASE_URL='<env pooled url>' bun run import:mods                 # prints "updated <slug>: new input steps"
DATABASE_URL='<env pooled url>' bun run render:mods --slug <slug>
```
For a published mod, `render:mods` replaces its live previews as soon as it renders; nothing needs
publishing. A preview types at most 13 steps (`INPUT_STEPS_MAX`, set by the recording's time limit).

Set these in the entry before the first import, since each one found later costs a pull request
and a render:
- **A mod that fetches data.** A render has no network, so the preview records the mod's failure
  state. Give it an input step that opens a demo with built-in data, such as `/burn demo` or
  `/gallery demo`. A mod without one needs its author to add it.
- **A mod that draws a pane.** Recorded inline in the default 100x30 terminal, a pane has room for
  about one row. Give the entry `"terminal": {"cols": 144, "rows": 36, "fullscreen": true}`, as
  Flightdeck and Mod Gallery have.

A step is text to type, `{"type": "text", "text": "/arcade doom"}` (add `"submit": false` to leave
it unsent), or a left click on one terminal cell, `{"type": "click", "row": 21, "col": 50}`. Use a
click for a mod that waits for one, such as cc-arcade's Doom, which shows "CLICK HERE TO PLAY".
`row` and `col` count from 1 at the top left of the 100x30 recording terminal, and the import
refuses a cell outside it. A click is for the terminal preview only: it names no place in the Desktop
window, so the Desktop recording skips it and types the text steps alone. When a key would also
start the mod, prefer the click anyway: a typed key is a text step, so the no-mod baseline types it
into its prompt too. The text step `/preview-waiting` starts both recordings with another Claude Code
session waiting for an approval, for a mod that shows other sessions.

### Record a mod's terminal preview wider, taller or fullscreen

A mod's terminal preview is recorded in a 100x30 terminal with Claude Code's default layout. Some
mods draw only in a wider terminal or in the fullscreen layout (`/tui fullscreen`). filetree's
sidebar, for example, needs both and at least 110 columns. For such a mod, set the entry's
`terminal` in `src/mods/curation.json`, as in `"terminal": {"cols": 120, "fullscreen": true}`.
`cols` runs from 100 to 160; the import refuses a width outside that range, since a wider row can
pass the recording's size limit. A mod whose pane runs past the bottom of the terminal also sets
`rows`, from 30 to 60 (the default is 30). flightdeck's session log needs at least 35. A click step
still names a cell of the 100x30 area. The Claude Desktop recording ignores the field, because Desktop docks panes on its own.
Leave the field out to keep the default.

Run this only after the change that added `terminal` has deployed to that environment. Like input
steps, the import stores a changed `terminal` on the imported version in place, and the previews
need rendering again. On staging and then production:
```sh
DATABASE_URL='<env pooled url>' bun run import:mods                 # prints "updated <slug>: new terminal"
DATABASE_URL='<env pooled url>' bun run render:mods --slug <slug>
```

### Pick a mod's card preview

A mod's gallery card shows its Claude Desktop shot, or its terminal preview while it has no shot.
When the terminal reads better, set the entry's `cardSurface` to `"terminal"` in
`src/mods/curation.json`. Leave the field out to keep the default. The card falls back to the other
surface when the one it picks has nothing to show. The mod page shows both either way.

Run this only after the change that added `cardSurface` has deployed to that environment. The
operator scripts on this code fail against a database that lacks the column. The choice is stored on
the version built from the entry's pinned commit, so set it while the entry pins the live commit.
After a re-pin, it lands on the new version and takes effect when that version publishes.
Then, on staging and then production:
```sh
DATABASE_URL='<env pooled url>' bun run import:mods                 # prints "updated <slug>: its card shows terminal first"
```
Nothing needs rendering or publishing: the card reads the stored choice.

### Re-pin a mod

An update is a new version of the mod. The current version stays live until you publish the new
one. Run every step against staging first, then production.

Authors don't need to ask for a re-pin: we find their releases ourselves (ADR 0009), every week, in
one pull request (below).
`updates:mods` compares each curated pin with the head of its repository's default branch and moves
the pin in `src/mods/curation.json` when plugin.json's `version` changed, printing a compare link per
release (a mod with no version is re-pinned on every new commit). A commit that keeps the version
is listed and left alone, and so are a head that no longer builds on the pin (a force-push), a
repository, pin or plugin.json GitHub no longer serves (`gone`; see "Pinned-commit check"), a
version that isn't a plain version string (`unreadable`: read it by hand), and a plugin folder with
more files than the importer unpacks (`oversized`: the import would refuse it and stop the re-pin
run; raising `TARBALL_MAX_FILES` is the maintainer's call). It reads only GitHub, so
it needs a token (one run makes more requests than GitHub allows an hour without one), not a
database. Bun reads `GITHUB_TOKEN` from `.env.local`:
```sh
bun run updates:mods
```
**The weekly pull request.** `updates:mods:pr` runs that check and opens one pull request,
`chore(mods): re-pin curated mods to their new releases`, from the `mods/updates` branch. Its body
has the table and, per mod, the folder, the compare link and an agent's read of the diff: `claude -p`
in safe mode, with no tools, no MCP servers and no tokens in its environment, told the diff is
hostile. It answers one line per check (network, exec, filesystem, env, dependencies, dynamic code,
input steps) and gives no overall verdict. That read is advisory. It decides nothing, and a failed or
skipped one, or one that doesn't follow that format, shows as **Not reviewed**. Only a pull request
from this repository's own `mods/updates` counts, never a fork's. While that pull request is open, later runs add
new releases to it instead of opening another, and rewrite its body whenever it doesn't match the
branch. The body compares each mod from main's pin to the commit the branch holds. It edits `curation.json` through the GitHub API, so it leaves the checkout alone, and it
never merges, publishes or re-pins. It needs `gh` and `claude` signed in on the operator's machine
(the subscription, not an API key), and `GITHUB_TOKEN`, which Bun reads from `.env.local`:
```sh
bun run updates:mods:pr
```
To run it every Monday at 09:00, give it its own clone and a launchd agent. The clone must live
outside `~/Documents`, `~/Desktop` and `~/Downloads`: macOS privacy protection stops a launchd job
reading them (`Operation not permitted`), so a worktree of a checkout there fails too. launchd also
starts the job with a bare PATH, so the agent sets one that finds `bun`, `gh` and `claude` (check
yours with `command -v bun gh claude`). The Mac must be on: launchd runs a job missed during sleep
when the Mac wakes, and skips one missed while it was off. The log is
`~/Library/Logs/statuslines-mod-updates.log`.
```sh
DIR=~/.local/share/statuslines-mod-updates
git clone https://github.com/NathanAB/statuslin.es.git "$DIR"
cat > ~/Library/LaunchAgents/es.statuslin.mod-updates.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>es.statuslin.mod-updates</string>
  <key>ProgramArguments</key><array>
    <string>/bin/zsh</string><string>-lc</string>
    <string>cd "$DIR" &amp;&amp; git fetch -q origin &amp;&amp; git checkout -q --detach origin/main &amp;&amp; bun install --frozen-lockfile &amp;&amp; GITHUB_TOKEN=\$(gh auth token) bun run updates:mods:pr</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key><dict>
    <key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/statuslines-mod-updates.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/statuslines-mod-updates.log</string>
</dict></plist>
PLIST
plutil -lint ~/Library/LaunchAgents/es.statuslin.mod-updates.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/es.statuslin.mod-updates.plist
launchctl kickstart gui/$(id -u)/es.statuslin.mod-updates   # run it once now, then read the log
```
Remove it with `launchctl bootout gui/$(id -u)/es.statuslin.mod-updates`.

Read each compare link yourself for network, exec, filesystem, env, dependency and dynamic-code
changes, in the mod's folder for a shared repository, add `inputSteps` to the pull request if a new
version needs them, and merge it: that merge is the review. A mod that declares Desktop themes
(`desktopThemes`) is listed under **Desktop themes to check**: a release can add, rename or drop a
theme, and `import:mods` refuses the re-pin until you have read the new commit's themes, fixed the
mod's `desktopThemes` (name, window, switch steps) to match, and set its `desktopThemesCheckedAt` to
the new commit. Make those edits on the pull request before you merge it. Then pull main and re-pin with the one
command below: it refuses a `curation.json` that isn't the one on `origin/main`, so nothing unmerged
goes live.

To re-pin by hand instead, change each entry's `commitSha` in `src/mods/curation.json` (and
`inputSteps` if the new version needs them, and for a mod with `desktopThemes`, check them against
the new commit and set `desktopThemesCheckedAt` to it) and merge that as a pull request too. Keep `pluginName` and `repoUrl`: an entry from another
repository imports as a new mod, named `<name>-<owner>`. The mod's title stays as it was first
imported. Its description is the published version's plugin.json `description`: publishing reads
it at the pinned commit, prints it in the dry run, and refuses a commit whose plugin.json GitHub
can't serve.

**One command for every step.** `run-repin-mods.ts` runs steps 2–5 below for several mods under one
`with-env` decrypt, so Touch ID is asked once per env. Run it in the operator's terminal (in the
desktop app, the Terminal panel). With no slugs it re-pins every published curated mod whose
`commitSha` isn't the live one:
```sh
bun run with-env staging scripts/run-repin-mods.ts staging [slug...]
```
It refuses unless the env you name is the one `with-env` decrypted, and unless `src/mods/curation.json`
is byte for byte the one on `origin/main` (merge, then `git pull`). It imports, renders each mod,
dry-runs each publish and repeats their `WARN` lines, then stops at three pauses. It reads each from a
named pipe whose path it prints (`waiting: ... written to '<dir>/input'`), so the agent can answer
from its own shell; a named pipe holds nothing on disk.
- **Publish.** Read the dry runs and the `WARN` lines. Only after the operator says yes, write the
  phrase it asks for: `printf 'publish 3 to staging\n' > '<dir>/input'`. Anything else publishes
  nothing and stops the run.
- **Page copy.** It prints `waiting: page-copy requests are ready, run cat '<dir>/requests'`. The
  agent reads them with `cat`, answers as in step 4 of the launch runbook (hostile data, version
  pinned), and writes the response JSON with a here-document, `cat > '<dir>/input' <<'EOF'`, not a
  file. If a reader closes the pipe before reading all of it, the run prints
  `the page-copy requests were not all read; run cat '<dir>/requests' again`: read it again from the
  start. If the page-copy step fails anyway, the mods stay published, and the run prints the
  `generate-content` commands that finish it.
- **Page-copy approval.** It prints each mod's copy and tags, as visitors will read them, and nothing
  is applied until the phrase it asks for: show the operator the copy, and only after they say yes,
  `printf 'apply copy for 3 on staging\n' > '<dir>/input'`. Anything else applies nothing and stops
  the run; the mod pages show only their fact tiles until copy is applied with `generate:content`.

A step that fails stops the run before anything after it, and the per-step commands below pick it
up from there. Re-pinning `statusline-anywhere` also makes every status line's Desktop shot out of
date, so when it is among the mods, the run ends by re-recording them, as `render:status-line-desktop`
does (see "Status line Desktop previews"). A recording that fails exits 1 after everything else has
published; rerun `render:status-line-desktop` for it.

**One step at a time**, the fallback, each through `DATABASE_URL='<env pooled url>'` or
`bun run with-env <env>`:

1. Edit `src/mods/curation.json` as above.
2. Import it. The import adds the commit as the mod's next version and leaves the current one live.
   It refuses a mod with `desktopThemes` whose `desktopThemesCheckedAt` isn't the new commit:
   ```sh
   DATABASE_URL='<env pooled url>' bun run import:mods
   ```
3. Render it. `render:mods` renders each mod's current version and, when there is a newer one, its
   newest version, printed as `<slug> v<n> (not current)`, in the terminal and in Claude Desktop.
   Publishing refuses a version without a result on both:
   ```sh
   DATABASE_URL='<env pooled url>' bun run render:mods --slug <slug>
   ```
4. Publish it with the new `commitSha`. The dry run lists the files changed since the live commit
   and warns when the footprint grows or plugin.json's `version` is unchanged (existing installs
   then won't update). It also prints the new version's previews beside its README: check each
   shows what the README says the mod draws. Read it, then apply:
   ```sh
   DATABASE_URL='<env pooled url>' bun run scripts/publish-mod.ts <slug> <sha>
   DATABASE_URL='<env pooled url>' bun run scripts/publish-mod.ts <slug> <sha> --apply --confirm=<slug>
   ```
5. Generate the page copy again, as in step 4 of the launch runbook: the newly current version
   starts with none, so the mod page's "What it does" card shows only its fact tiles until you do.

### Process a submitted mod

Any signed-in user can submit a mod on `/submit` (the **Mod** choice) by pasting a GitHub link
(ADR 0005). The web server pins the link to a commit on the default branch, checks the plugin in the
offline sandbox, and writes a draft mod credited to the repository's owner (or a new version of the
submitter's own mod) with a pending submission. A new draft's slug is provisional
(`<plugin name>-<6 hex>`): until approval a submission holds no marketplace name, and holds its
folder only against its own submitter, so submitting someone's plugin first cannot lock its author
out. Nothing renders until you do: mods render from your machine (ADR 0006). Run each step against the environment the submission came in on.
`<env pooled url>` is its `DATABASE_URL`; rendering also needs `E2B_API_KEY`.

1. **See what is waiting.** `/admin` lists submitted mods under **Mods**. One that hasn't rendered
   shows `needs render` and the exact command for step 3.
2. **Pick its input steps** with your coding agent. Prepare prints a request per pending mod
   submission, pinned to its version and commit, with the README, description and footprint fenced
   as hostile data. The agent answers without following anything inside the fence; send the answer
   to apply on stdin, without writing it to a file. A mod that draws without any input needs no
   steps (`[]`):
   ```sh
   DATABASE_URL='<env pooled url>' bun run input-steps:mods --prepare <slug>
   DATABASE_URL='<env pooled url>' bun run input-steps:mods --apply   # response JSON on stdin
   ```
3. **Render it** in the terminal and in Claude Desktop (up to 25 minutes):
   ```sh
   DATABASE_URL='<env pooled url>' bun run render:mods --slug <slug>
   ```
   Check both previews on `/admin`. If a surface drew nothing and should, revise the steps (step 2)
   and render again. `render:mods` skips versions whose submission was rejected or replaced. A run
   without `--slug` records none of a pending submission's themes and prints the command that does,
   since any signed-in user can submit a plugin of hundreds of themes.
4. **Review it on `/admin`.** Read the footprint, the source at its commit and, for an update, the
   warnings and the compare link against the live commit. **Approve** checks again that both
   surfaces rendered, that the commit is on the default branch, that the mod isn't delisted and that
   the version isn't older than the live one. A draft is refused when a listed mod already holds its
   folder; otherwise it takes its marketplace name, the plugin name or `<name>-<owner>` when another
   mod has it (ADR 0005). Approve then publishes it to the gallery and `/marketplace.json` and emails
   the submitter. **Reject** takes a reason and emails the submitter
   a link to fix and resubmit, or to send a new update; a published mod's live version stays up.
5. **Generate its page copy** after approving, as in step 4 of the launch runbook, for the one mod:
   ```sh
   DATABASE_URL='<env pooled url>' bun run generate:content <slug> --prepare --mod
   DATABASE_URL='<env pooled url>' bun run generate:content --apply --mod   # response JSON on stdin
   ```

The submitter follows the mod on `/me` and sends fixes and updates from there; each is a new
version, reviewed again, while the live one keeps serving. Curated mods have no submitter and keep
the command-line re-pin. To take a submitted mod down, use the emergency delist below.

To delete a draft that will never be approved (spam, or a submission its author abandoned), with
its versions and submissions, run the dry run first, then type the slug back. A published or
removed mod is refused:
```sh
DATABASE_URL='<env pooled url>' bun run scripts/delete-mod-draft.ts <slug>
DATABASE_URL='<env pooled url>' bun run scripts/delete-mod-draft.ts <slug> --confirm=<slug>
```

### Emergency delist

Delisting removes a mod from `/marketplace.json`. The marketplace sets `forceRemoveDeletedPlugins`,
so **delisting uninstalls the mod for every subscriber** at their next session start. Restoring
re-lists it but reinstalls it for no one.
```sh
fly ssh console --app statuslines --command "bun run scripts/delist-mod.ts <slug> --confirm=<slug>"
fly ssh console --app statuslines --command "bun run scripts/delist-mod.ts <slug> --restore --confirm=<slug>"
```

### Pinned-commit check

Claude Code installs each mod from the commit the marketplace pins. A force-pushed or deleted commit
breaks every new install. `scripts/check-mods.ts` lists each published mod whose commit GitHub no
longer serves, and exits 1 when any is missing:
```sh
fly ssh console --app statuslines --command "bun run scripts/check-mods.ts"
```
Re-pin a listed mod to a fetchable commit (see "Re-pin a mod"), or delist it.

### Unreviewed mods

An unreviewed mod (ADR 0011) has a facts-only page at `/mods/unreviewed/<owner>/<plugin name>` and
nothing to install. `src/mods/unreviewed.json` lists them, one `{ repoUrl, path, commitSha,
pluginName }` entry each, and `import:unreviewed-mods` makes the `unreviewed_mods` table match it. A
page shows what was fetched at the merged commit, so a later change by the author appears only after
a new merge and import.

1. Edit `src/mods/unreviewed.json` in a pull request, and merge it. The import refuses a file that
   isn't the one on `origin/main`, so `git pull` first.
2. Import on staging, in your terminal (it needs `E2B_API_KEY`):
   ```sh
   bun run with-env staging scripts/import-unreviewed-mods.ts
   ```
   Each new or changed entry costs two sandbox runs (one that fetches the plugin from GitHub, one
   offline that inspects it) and three GitHub API requests (the repository, a compare that checks
   the commit is on the default branch, and the commit's date). An unchanged entry is skipped
   without a request. A `refused` line names an entry that keeps no page: it failed the inspection
   a submitted mod passes, its plugin.json names another plugin, its repository is private, its
   commit isn't on the default branch, or statuslin.es removed or rejected that folder. Exit code 1
   means at least one was refused.
3. Go on only when staging exits 0. A `refused` line can be a passing GitHub or sandbox error, so
   run the import once more. If the entry is refused again, remove it from the file in a new pull
   request, merge, and import on staging again. Otherwise production would import a page that
   failed on staging, and nobody would have looked at it before it went live (quality bar rule 8).
4. Look at every new or changed page on staging before promoting: the name, the description and
   what the tiles say it can reach.
5. Import on production the same way, with `production` in place of `staging`.

To remove a page, on the author's request or ours, delete its entry, merge, and import again on
both environments: the import deletes rows whose entry left the file. Once a mod is reviewed and
published, its unreviewed address redirects to the listing. While the entry's row exists, the
listing must pin the same repository and folder. Once the entry has left the file, it must have
the same repository owner and plugin name. Once any mod that pinned that repository and folder is
delisted, the unreviewed page is hidden, with its `/mods` entry and its sitemap line, even while its
entry is still in the file. The next import refuses that entry and deletes its row.

The "Request a review" button sends `unreviewed_mod_review_requested` to PostHog with `owner` and
`pluginName`. Nothing on the site counts it. Read the totals there to pick which mods to review next,
and curate them as usual. Search Console clicks for these pages are their own group,
`/mods/unreviewed/*`, in `docs/redesign/home-a/seo/search_console.py`.

### Unreviewed Desktop theme mods

A curated mod that carries Desktop themes can go live before anyone reads its code, as an
unreviewed mod with its recorded previews (ADR 0014). Its page is at
`/mods/unreviewed/<owner>/<plugin name>`, and its theme cards are in the "Not reviewed" section of
`/themes` and of palette pages. None of them shows an install or switch steps, and nothing that
counts listings counts them. The mod stays a draft until it is published.

1. Import and record it as in the launch runbook's steps 2 and 3. The command refuses a mod whose
   draft doesn't pin its curation entry's commit, a mod with no Desktop theme or a theme without
   its recording, a user's submission, a folder statuslin.es removed or rejected, and an address
   another unreviewed mod already has. A `refused` line says why, and exit code 1 means at least
   one was refused.
2. Show it on staging, dry run first. Several slugs can go in one run:
   ```sh
   bun run with-env staging scripts/show-unreviewed-mod.ts <slug>...
   bun run with-env staging scripts/show-unreviewed-mod.ts <slug>... --apply
   ```
3. Look at every new page on staging, and at its cards on `/themes`: each theme's still, the name,
   the "Not reviewed" label, and no install command.
4. Run the same command on production, with `production` in place of `staging`.

To take a page down, on the author's request or ours, run the command with `--hide --apply` on both
environments. Re-recording the mod replaces its page's stills on that environment at once.

**From not reviewed to a full listing.** Read the pinned code, write its page copy (launch runbook
step 4), and publish it with `publish-mod.ts` as usual (step 5). Publishing clears the unreviewed
page: the theme cards move into the reviewed list with their install, and the unreviewed address
redirects permanently to the listing.

## Community status line seeds

`scripts/seed-data/community-configs.ts` lists MIT status lines vendored from GitHub, each credited to
its author (a placeholder account their first GitHub sign-in takes over). `seed:community` submits
them through the normal submit path, so each one renders and waits on `/admin` like any submission.
Rerunning skips an entry its author already has under that title, in any status, so wave 1's entries
are skipped. Run it on staging first, then production, from your machine (`with-env` asks for
Touch ID). Each run checks every author's GitHub id against the one pinned in the file.

1. Submit the entries. Each prints `[submitted]`, `[skipped]` or `[error]` with the reason:
   ```sh
   bun run with-env staging scripts/run-seed-community.ts seed
   ```
2. Entries without network hosts are queued, and entries with hosts are held. Release the held ones,
   which is the batched "Run network preview":
   ```sh
   bun run with-env staging scripts/run-seed-community.ts release-held
   ```
3. A CLI can't start the web server's render drain. Press Re-queue on one seeded entry on `/admin`
   (the drain then renders every queued job), or restart the app (`fly apps restart
   statuslines-staging`). `/admin` then shows each preview.
4. Review each one on `/admin` against its pinned `sourceUrl` and approve or reject it there. On
   staging only, `publish-rendered` approves every seeded draft whose render finished, without
   looking. Never run it on production: there, each entry is approved on `/admin` after review.
   ```sh
   bun run with-env staging scripts/run-seed-community.ts publish-rendered   # staging only
   ```
5. Generate the page copy for the newly published entries, per the "Generated page copy" convention in
   `CLAUDE.md`:
   ```sh
   bun run with-env staging scripts/generate-content.ts --all --prepare
   bun run with-env staging scripts/generate-content.ts --apply   # response JSON on stdin
   ```
6. Repeat 1–5 with `production` (app `statuslines`), except `publish-rendered`: approve each entry on
   `/admin`.

## DNS (Cloudflare, after the first Fly deploy)

For each subdomain, point Cloudflare at the Fly app. First deploy **DNS-only** (gray cloud) so
Fly can issue its TLS cert; once green, switch to **proxied** (orange) for CDN + WAF.
- `staging` → `statuslines-staging`
- `@` (apex) + `www` → `statuslines`

## Local `.env.development` and `.env.local`

Bun auto-loads the committed `.env.development` and your gitignored `.env.local` for local dev, with
`.env.local` winning. `.env.development` points `DATABASE_URL` at a **local Postgres** (there's no
hosted dev DB), the Docker `postgres` container from the README; then `bun run db:migrate` creates
the schema and `bun run seed:gallery` adds sample data. Auth runs at its `BETTER_AUTH_URL`. Override
either in `.env.local`. `.env.staging` / `.env.production` are *not* auto-loaded: they're only the
source you push to Fly secrets. `bunx varlock load` checks your dev config against `.env.schema`
with secrets redacted. Unit/integration tests don't need any of this — they run on
PGlite against the committed migrations.

## Order of operations (first launch)

1. Sign up: Fly, E2B. (Neon already exists.)
2. Neon `staging` branch; build the E2B template; create the staging GitHub OAuth app.
3. `fly launch --no-deploy` — generates the `Dockerfile` + `fly.toml` and creates the staging app.
   Then edit `fly.toml` for the `web` process group + `release_command`, and the `Dockerfile` for
   the migration caveat above. Add `.dockerignore`.
4. Set staging secrets (`bun run secrets:push staging`).
5. `fly deploy --config fly.staging.toml`; verify on the `*.fly.dev` URL, then point `staging`
   DNS in Cloudflare and verify on `staging.statuslin.es`.
6. Shake out kinks on staging.
7. Create the prod app + OAuth app; set production secrets; promote the validated image; point
   apex DNS; verify the full signed-in round trip on `statuslin.es`.

## Render-queue alerts (PostHog)

The web server's render drain emits two PostHog events the maintainer can alert on. Both are
**fail-soft and prod-only**: `captureServerEvent` is a no-op without a `POSTHOG_PROJECT_TOKEN`, so
local and staging never emit them. Both use `distinctId: 'render-worker'`, kept from the old worker
so the history stays one series.

- **`render_queue_drained`** — emitted at the end of every drain, with
  `{ processed, cutOffJobs, queuedRemaining, oldestQueuedAgeSec }`. `cutOffJobs` counts the jobs this
  drain found `running` past the 15-minute limit and put back.
- **`statusline_render_completed`** — emitted once per render job, with
  `{ outcome, errorClass?, durationMs, configId, versionId, slug }`. `outcome` is `'failure'` when the
  job threw (`errorClass: 'job_failed'`) or any scenario hit a sandbox error, timed out, or exited
  non-zero (`'sandbox_error'` / `'timeout'` / `'nonzero_exit'`). Never carries script output.
  `sandbox_error` keys off the runner's infra exit code (125), which a script can also return
  itself, so don't alert on it as a pure infra signal.

A drain that throws (database or E2B unreachable, `E2B_API_KEY` missing) goes to PostHog error
tracking with `source: 'render-drain'`, and to the server log.

### PostHog alert facts (verified against the docs, 2026-06-25)

- Alerts attach to **trends**, **funnels** and **SQL** insights, not retention (rechecked 2026-11-30).
  A SQL alert reads one numeric column, and "increases by" / "decreases by" compares the last
  row with the row before it.
- Check interval options: **every 15 min** (requires a paid Boost/Scale/Enterprise plan), **hourly**,
  daily, weekly, monthly. On the free plan the floor is **hourly**.
- Insight-based alerts are **delayed up to ~1 hour** regardless of the check interval (PostHog's own
  caveat) — so treat detection latency as roughly an hour, not the window size. For a faster signal
  you'd need a different mechanism (e.g. an external uptime check), out of scope here.
- Notify via email, Slack, Discord, or webhook. These email the maintainer.

### The alert

**Queue stuck** — trends insight on `render_queue_drained` with two series, and one alert on each →
email:

- **max(`oldestQueuedAgeSec`)** over the **last 30 minutes**; alert when **> 900** (15 min of the
  oldest queued job sitting unrendered).
- **sum(`cutOffJobs`)** over the **last hour**; alert when **> 0** (a render sat `running` for 15
  minutes after its machine crashed).

Drains run only on submissions, admin actions and machine starts, so this catches a drain that
leaves old jobs behind or finds a stuck render, not a queue nothing drains.

Create it in the PostHog UI (insight → Alerts → New alert) or through Composio, which holds the
PostHog connection: `composio proxy` against the PostHog API, posting the insight to
`https://us.posthog.com/api/projects/<project id>/insights/` and then its alert to `.../alerts/`
(`--toolkit posthog -X POST -H 'content-type: application/json' -d @<file>.json`). Re-create it from
this section if the project is ever rebuilt. The old **Worker down** alert counted
`render_worker_heartbeat`, which no longer exists; it was deleted on 2026-10-15.

## Search traffic alert (PostHog)

**Google traffic fell by more than 60%** emails the maintainer when Google-referred pageviews over
the last 2 complete days fall below 40% of the same 2 days a week before. The November 2026 core
update cut Google traffic by about 75% from 2026-11-21, and nobody noticed for nine days (#351).
This rule fires on the second morning of a drop that size. It compares the same weekdays, so a
quiet weekend alone does not fire it.

- The insight is [Google pageviews: last 2 days vs the same 2 days a week before](https://us.posthog.com/project/475282/insights/wzofmaz1),
  a SQL insight. It returns two rows, oldest first. Its days follow the project's timezone, US
  Eastern.
- The alert on it checks **daily**. It is a **Threshold** alert, **decreases by** a percentage of
  more than **60%**, on value column `google_pageviews` with label column `period`, reading the
  **last row**. The maintainer is its subscribed user. PostHog fires only when the fall is strictly
  above the bound.
- The alert form's **Preview** says "Would fire" whenever the last 2 days had a pageview. It
  compares the raw count with the bound and ignores **decreases by**. Read the **History** tab
  instead, which shows each real check's fall.

```sql
SELECT period, google_pageviews
FROM (
  SELECT
    countIf(toDate(timestamp) >= today() - 9 AND toDate(timestamp) < today() - 7) AS earlier,
    countIf(toDate(timestamp) >= today() - 2) AS recent
  FROM events
  WHERE event = '$pageview'
    AND properties.$referring_domain ILIKE '%google%'
    AND coalesce(toString(properties.isBot), '') != 'true'
    AND timestamp >= now() - INTERVAL 10 DAY
    AND toDate(timestamp) < today()
)
ARRAY JOIN [1, 2] AS n, ['same 2 days a week before', 'last 2 days'] AS period, [earlier, recent] AS google_pageviews
ORDER BY n
```

Both counts come from one row turned into two, so a window with no pageviews still returns a row
of 0 and the alert can compare it. The rule excludes events tagged `isBot` and leaves the rest of
the test-account filter (`docs/analytics-filter.md`) off.

**Why 2 days and 40%.** A HogQL replay over the same events checked each day from 2026-10-24 to
2026-11-30. The ratio of the last 2 days to the same 2 days a week before read 0.33 on Nov 23, so
the alert would have fired. Before the drop its lowest reading was 0.56, on Nov 16, after a quiet
Sunday. The spec's first idea compared the last 7 days with the 7 before, and it first fell by
half on Nov 28. A 75% drop halves a 7-day sum only about five days in. Once a drop has run a week,
both windows sit after it and the alert stops firing, so treat the first email as the signal.

Re-create the insight and alert from this section if the project is ever rebuilt, through the UI
or `composio proxy` as above (`.../insights/` with a `DataVisualizationNode` around the
`HogQLQuery`, then `.../alerts/` with a `HogQLAlertConfig`).

## Not yet (later)

- GitHub Action: auto-deploy staging on merge to main, manual approval to promote to prod.
