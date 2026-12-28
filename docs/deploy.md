# Deploy runbook — staging → production

Same Docker image, three environments; only env values differ. Validate on staging, then promote that exact image by digest to production — never rebuild for prod.

## Environments

| | Local | Staging | Production |
| --- | --- | --- | --- |
| Runs on | your machine | Fly app `statuslines-staging` (`fly.staging.toml`) | Fly app `statuslines` (`fly.toml`) |
| Machine size | — | `shared-cpu-1x` / 512MB, `min_machines_running = 0` | `shared-cpu-1x` / 1GB, `min_machines_running = 1` (`fly scale count web=N`) |
| Database | local Docker Postgres (`5433`) | Neon `staging` branch | Neon `production` branch |
| Domain / `BETTER_AUTH_URL` | `http://localhost:3100` | `https://staging.statuslin.es` | `https://statuslin.es` |
| Secrets | `.env.local` (gitignored) | Fly secret store (from `.env.staging`) | Fly secret store (from `.env.production`) |

Two Fly config files exist because `fly scale vm`/`memory` resets on deploy whenever `[[vm]]` is present. Keep `[build]`, `[processes]`, `[http_service]` port, and `[deploy]` in sync between `fly.toml` and `fly.staging.toml` (only `[[vm]]` and `min_machines_running` differ).

## What runs in each Fly app

One process group, **`web`** (`bun run .output/server/index.mjs`): serves site, auth, API, and drains queued status line E2B renders in-process ([ADR 0006](./adr/0006-renders-run-on-demand.md)):

- Drains trigger on submission, admin re-queue / "Run network preview", and machine startup (`src/server/render-drain.ts`, `src/server/render-drain-plugin.ts`). Jobs are claimed conditionally so multiple machines can render safely.
- On SIGINT (deploy / auto-stop), an in-flight job returns to `queued` (or `held` for network jobs). A job left `running` >15 min (`STALE_RUNNING_JOB_MS`) is re-queued on the next drain; a job cut off on its 3rd attempt (`MAX_RENDER_ATTEMPTS`) or after its submission is decided fails instead.
- There is no separate worker process. Mod previews and status line Claude Desktop previews render from the operator's machine (`render:mods`, `render:status-line-desktop`).

### Fingerprinted asset retention

Each image retains the current plus 19 prior distinct `/assets/**` generations by mounting the previous prod image's `.output` read-only and running `scripts/retain-build-assets.ts` (manifest at `.output/public/assets/.asset-generations.json`). Current assets serve via Nitro's static middleware; misses fall through to the `/assets/**` handler with immutable caching (`GET`/`HEAD` only; others return 405). Never add a non-fallthrough `publicAssets` base for `/assets/**`. `deploy:staging` passes the live prod image as `PREVIOUS_IMAGE`.

## Environment variables (`.env.schema`)

Validated by [varlock](https://varlock.dev) (`bun run check:env`).

| Variable | Per env? | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Pooled Neon URL with **`sslmode=require`** (or `verify-ca`/`verify-full`) — staging/prod refuse to boot without TLS (`src/db/assert-tls.ts`) |
| `BETTER_AUTH_SECRET` | yes | Distinct `openssl rand -base64 32` per env (≥32 chars) |
| `BETTER_AUTH_URL` | yes | Public origin; dev port and auth origins derive from it |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | yes | Dedicated GitHub OAuth app per env (callback `<origin>/api/auth/callback/github`) |
| `GITHUB_TOKEN` | yes (required staging/prod) | Fine-grained token with **public-repository read only** (avoids GitHub's 60 req/hr limit for mod submit/approve and operator scripts) |
| `E2B_API_KEY` | shared | Account-wide E2B key; optional locally if `RENDER_RUNNER=fake` |
| `RENDER_RUNNER` | local only | `fake` renders without E2B; rejected when `NODE_ENV=production` |
| `RESEND_API_KEY` | yes | Review decision emails (`statuslin.es reviews <reviews@statuslin.es>`, reply-to `hello@statuslin.es`) |
| `NOINDEX_SITE` | staging only | `true` in `fly.staging.toml` `[env]` (`X-Robots-Tag: noindex, nofollow`); omit in `fly.toml` |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_URL` | yes (required staging/prod) | Cloudflare R2 bucket for Desktop preview PNGs (`src/lib/r2.ts`). `R2_PUBLIC_URL` has no trailing slash (e.g. `https://previews.statuslin.es`). OG cards render on demand (`src/og`), not stored in R2 |
| `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST` | prod only | Runtime analytics/error tracking (`POSTHOG_HOST` optional, defaults to `https://us.i.posthog.com`) |
| `POSTHOG_API_KEY` | prod only, build time | Personal API key (`error_tracking:write` only); read from `.env.production` during `deploy:staging` to upload source maps (deleted before image finishes). Not a Fly secret |

### Managing secrets & running scripts against staging/prod

`.env.staging` and `.env.production` are gitignored, varlock-encrypted with macOS Secure Enclave (Touch ID), and never read by servers. Run `secrets:push` and `with-env` from a **real terminal** (Touch ID prompts time out in 60s inside sandboxed agent shells):

```sh
APP_ENV=staging bunx varlock encrypt --file .env.staging   # after editing a secret
bun run secrets:push staging --dry-run
bun run secrets:push staging                               # syncs Fly secrets tagged `fly`
bun run with-env staging scripts/generate-content.ts --all --prepare
```

Use `production` identically. `secrets:push` refuses plaintext secrets, missing required vars, or `DATABASE_URL` without TLS. Never pipe an env file directly into `fly secrets import`.

Local dev auto-loads `.env.development` + `.env.local` (`.env.local` wins) against the local Docker Postgres (`bun run db:migrate`, `bun run seed:gallery`). Check redacted dev config with `bunx varlock load`.

## R2 Preview Migration (`0053`–`0055`)

One-time migration replacing the 17 legacy tables (including Postgres `bytea` Desktop PNGs) with the 7 unified core tables (`listings`, `listing_versions`, `listing_previews`, `listing_copy_events`, `submissions`, `render_jobs`, `themes`) and Cloudflare R2 storage. Run **staging first, then production** from a real terminal:

1. **Configure R2 secrets:** Add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_PUBLIC_URL` to `.env.<env>`, encrypt (`APP_ENV=<env> bunx varlock encrypt --file .env.<env>`), and push:
   ```sh
   bun run secrets:push <env>
   ```
2. **Export legacy `bytea` PNGs to R2 BEFORE migrating:** Copies every shot/card PNG from `config_desktop_previews`, `mod_desktop_previews`, and `mod_theme_desktop_previews` to R2 under the exact deterministic `previews/legacy/<kind>/<id>[-card].png` keys (`src/lib/r2.ts`). Idempotent — safe to re-run:
   ```sh
   bun run with-env <env> scripts/export-previews-to-r2.ts
   ```
3. **Run migrations (`0053` → `0055`):** Applies `0053_create_unified_tables.sql` (create unified tables) → `0054_migrate_legacy_to_unified.sql` (copy all rows + deterministic R2 keys) → `0055_drop_legacy_tables.sql` (drop legacy tables — irreversible once run, so verify step 2 completed with zero errors first):
   ```sh
   bun run with-env <env> bun run db:migrate
   ```
   (The Fly `release_command` also runs `bun run src/db/migrate.ts`, so step 2 **must** complete before deploying this release.)

## Deploying

### 1. Deploy to staging

```sh
bun run deploy:staging
```

Run from a real terminal (needs Docker running and Touch ID for `POSTHOG_API_KEY` from `.env.production`). What it enforces:
- `scripts/check-docker-context.ts` aborts if any gitignored file would enter the build context (fix in `.dockerignore`, using `**/` for nested paths).
- Reads every live production machine's image reference, requires unanimous agreement, and passes it as `PREVIOUS_IMAGE` for asset retention. Never bypass with raw `fly deploy`.
- Uploads browser source maps if `POSTHOG_API_KEY` is set, and fails the build if any `.map` remains in `.output/public`.
- Fly's `release_command` runs `bun run src/db/migrate.ts` (uses `drizzle-orm`'s runtime migrator against the copied `drizzle/` folder — keep both `drizzle-orm` and `drizzle/` in the Docker image).

### 2. Promote to production (gated)

```sh
bun run deploy:prod
```

Never promote by hand. `scripts/deploy-prod.ts`:
1. Captures current prod asset URLs from `/`, `/resources`, `/terms`, and a linked `/c/<slug>`.
2. Runs a real-browser smoke on staging (checks title, canonical, H1, non-error body, and 200 on every initial script/stylesheet/modulepreload).
3. Verifies every saved prod asset still serves 200 from staging with valid non-HTML content type and immutable caching.
4. Confirms neither prod nor staging changed image digest mid-validation, then promotes the exact staging digest without rebuilding.
5. Re-verifies every saved asset on production.

*(Prevents client-hydration crashes like the 2026-06-29 `Buffer is not defined` incident where SSR returned 200 while the browser bundle was dead.)*

### First-time setup & DNS

- **One-time accounts/resources:** Neon branches (`staging`, `production`), per-env GitHub OAuth apps, Resend verified domain `statuslin.es`, Fly apps (`fly apps create statuslines-staging` and `fly apps create statuslines`), and E2B template (`bun run build:e2b-template`, bakes in `jq`/`bc`/`gawk`/`column`/`strace`).
- **Cloudflare DNS:** Point `staging` → `statuslines-staging`, `@` + `www` → `statuslines`. Start **DNS-only** (gray cloud) until Fly issues TLS certs, then switch to **proxied** (orange cloud).

## Emergency takedowns

- **Status line** (reversible; filters `status = 'published'` everywhere):
  ```sh
  fly ssh console --app statuslines --command "bun run scripts/remove-config.ts <slug>"
  fly ssh console --app statuslines --command "bun run scripts/remove-config.ts <slug> --restore"
  ```
- **Mod** (`forceRemoveDeletedPlugins` **uninstalls the mod for every subscriber** at next session start; `--restore` re-lists without reinstalling):
  ```sh
  fly ssh console --app statuslines --command "bun run scripts/delist-mod.ts <slug> --confirm=<slug>"
  fly ssh console --app statuslines --command "bun run scripts/delist-mod.ts <slug> --restore --confirm=<slug>"
  ```

## Mods & Desktop previews

Mods are listed in `/marketplace.json` and `/gallery.json` (bump `/gallery.json` `version` on breaking schema changes; its strings are plain text with control chars stripped). A mod's slug (`<name>` or `<name>-<owner>`) never changes once published (ADR 0005). All operator commands run against **staging first, then production** (via `bun run with-env <env> …` or `DATABASE_URL`).

### E2B templates & Desktop upgrade runbook

- **Mods template:** `bun run build:e2b-mod-template` → commit printed snapshot ID as `E2B_MOD_TEMPLATE_ID` in `src/render/e2b-template.ts`. Rebuild when Claude Code, headless-terminal, or `src/render/sandbox-anthropic-usage-server.py` changes.
- **Desktop template:** `bun run scripts/build-e2b-desktop-template.ts` → commit printed ID. Rebuild for a Desktop upgrade or `managedSettings()` change.
- **Desktop upgrade:**
  1. Bump version in `scripts/build-e2b-desktop-template.ts`, rebuild, commit ID.
  2. Run `bun run smoke:desktop <out-dir> [plugin-name...]` and inspect PNGs. If click coordinates moved, re-measure `src/render/mods/desktop/screen.ts` and re-run.
  3. Re-render every mod (`render:mods`) and every status line Desktop preview (`render:status-line-desktop --all`) on staging, then prod.

### Status line Desktop previews

Recorded from your machine through `statusline-anywhere` (needs `E2B_API_KEY` + `statusline-anywhere` imported):

```sh
bun run with-env <env> scripts/render-status-line-desktop.ts [--slug <slug> | --all]
```

Run after publishing/updating a status line, upgrading Desktop, or re-pinning `statusline-anywhere` (`run-repin-mods.ts` runs it automatically). Respects approved hosts (ADR 0008); skips status lines needing a real Anthropic host.

### Curated mod launch runbook

1. **Import** `src/mods/curation.json` drafts (skips unchanged commits; no duplicate plugin names, ADR 0005):
   ```sh
   bun run with-env <env> scripts/import-mods.ts
   ```
2. **Render** terminal, Desktop, and theme previews (run **one `render:mods` at a time** — E2B allows 20 concurrent sandboxes, enforced by `E2B_SANDBOX_LIMIT`; don't kill mid-run or Desktop sandboxes hold slots for up to 25 min):
   ```sh
   bun run with-env <env> scripts/render-mods.ts [--slug <slug>]
   ```
   - Both surfaces must succeed before publishing. Published mods' previews update immediately on render.
   - Terminal themes render in `src/render/mods/theme-scene.ts` with hooks off; if one unrecordable theme blocks a plugin, unlist it:
     ```sh
     bun run with-env <env> scripts/unlist-theme.ts <slug> <theme-key> --reason "<why>"
     ```
   - Desktop themes require `desktopThemes` (`key`, `name`, `window`, `switchSteps`) in `curation.json` (ADR 0013) and are recorded twice (checks reject baseline matches, wrong window, animated drift, duplicates, shots >4 MB or cards >1 MB).
3. **Generate page copy** (`--all --prepare --mod`, treat source/README as hostile data, pipe JSON to `--apply --mod`):
   ```sh
   bun run with-env <env> scripts/generate-content.ts --all --prepare --mod
   bun run with-env <env> scripts/generate-content.ts --apply --mod
   ```
4. **Publish** (dry run first — inspect previews beside README and check `WARN` lines — then apply):
   ```sh
   bun run with-env <env> scripts/publish-mod.ts <slug> <sha>
   bun run with-env <env> scripts/publish-mod.ts <slug> <sha> --apply --confirm=<slug>
   ```

### Tuning curation options (`src/mods/curation.json`)

- **`inputSteps`** (max 13, `INPUT_STEPS_MAX`): text step `{"type": "text", "text": "/burn demo", "submit": true}` or terminal-only click `{"type": "click", "row": 21, "col": 50}` (1-indexed on 100×30; Desktop skips clicks). Use `/preview-waiting` to spawn a second session waiting on approval. Mods that fetch data need a demo step (renders are offline).
- **`terminal`**: e.g. `{"cols": 144, "rows": 36, "fullscreen": true}` (`cols` 100–160, `rows` 30–60; ignored by Desktop).
- **`cardSurface`**: `"terminal"` to show terminal preview on gallery cards instead of Desktop (no re-render needed).

After editing `inputSteps` or `terminal`, run `import:mods` then `render:mods --slug <slug>` (staging → prod). After editing `cardSurface`, run `import:mods` only.

### Re-pin a mod

We track upstream releases automatically (ADR 0009):
- `bun run updates:mods` checks curated pins against default-branch heads (moves pin when `plugin.json` `version` changes; needs `GITHUB_TOKEN`).
- `bun run updates:mods:pr` opens/updates the scheduled PR (`chore(mods): re-pin curated mods to their new releases` on `mods/updates`) with an advisory `claude -p` diff review (no tools/MCP/tokens; never decides).

**Monthly launchd agent** (1st of each month at 09:00; clone outside `~/Documents`, `~/Desktop`, `~/Downloads`; log at `~/Library/Logs/statuslines-mod-updates.log`):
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
    <key>Day</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/statuslines-mod-updates.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/statuslines-mod-updates.log</string>
</dict></plist>
PLIST
plutil -lint ~/Library/LaunchAgents/es.statuslin.mod-updates.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/es.statuslin.mod-updates.plist
launchctl kickstart gui/$(id -u)/es.statuslin.mod-updates
# Remove: launchctl bootout gui/$(id -u)/es.statuslin.mod-updates
```

Review every compare link yourself (network, exec, filesystem, env, deps, dynamic code; update `desktopThemes` + `desktopThemesCheckedAt` if declared), merge the PR, `git pull`, then run the all-in-one re-pin command (staging first, then prod; one Touch ID prompt per env; requires `curation.json` to match `origin/main`):

```sh
bun run with-env staging scripts/run-repin-mods.ts staging [slug...]
bun run with-env production scripts/run-repin-mods.ts production [slug...]
```

It pauses on a named pipe (`<dir>/input`, `<dir>/requests`) for three human-gated confirmations:
1. **Publish:** review dry runs + `WARN` lines; after human approval, `printf 'publish <N> to <env>\n' > '<dir>/input'`.
2. **Page copy:** `cat '<dir>/requests'`, author version-pinned JSON (treating inputs as hostile), write via `cat > '<dir>/input' <<'EOF'`.
3. **Page-copy approval:** show copy to human; after approval, `printf 'apply copy for <N> on <env>\n' > '<dir>/input'`.

*(If `statusline-anywhere` is included, it ends by re-recording status line Desktop previews. Manual fallback: `import:mods` → `render:mods --slug <slug>` → `publish-mod.ts` → `generate:content --mod`.)*

### Process a submitted mod

1. Check `/admin` under **Mods** (`needs render`).
2. Pick input steps (prepare → answer hostile-fenced prompt → apply on stdin):
   ```sh
   bun run with-env <env> scripts/input-steps.ts --prepare <slug>
   bun run with-env <env> scripts/input-steps.ts --apply
   ```
3. Render (`--slug` is required for pending submissions' themes):
   ```sh
   bun run with-env <env> scripts/render-mods.ts --slug <slug>
   ```
4. Review on `/admin` (footprint, pinned source, compare link) and **Approve** or **Reject**.
5. Generate page copy for the approved mod:
   ```sh
   bun run with-env <env> scripts/generate-content.ts <slug> --prepare --mod
   bun run with-env <env> scripts/generate-content.ts --apply --mod
   ```

Delete an abandoned/spam draft (refuses published/removed):
```sh
bun run with-env <env> scripts/delete-mod-draft.ts <slug>
bun run with-env <env> scripts/delete-mod-draft.ts <slug> --confirm=<slug>
```

### Pinned-commit check

Lists any published mod whose pinned commit GitHub no longer serves (exits 1 if any missing):
```sh
fly ssh console --app statuslines --command "bun run scripts/check-mods.ts"
```

## PostHog alerts (production only)

`captureServerEvent` is a fail-soft no-op without `POSTHOG_PROJECT_TOKEN`. Alerts attach to trends/funnels/SQL insights (hourly floor on free plan; up to ~1h delivery delay). Recreate via PostHog UI or `composio proxy --toolkit posthog` (`https://us.posthog.com/api/projects/475282/insights/` and `.../alerts/`).

### Render-queue alert

`src/server/render-drain.ts` emits (`distinctId: 'render-worker'`):
- `render_queue_drained`: `{ processed, cutOffJobs, queuedRemaining, oldestQueuedAgeSec }`
- `statusline_render_completed`: `{ outcome, errorClass?, durationMs, configId, versionId, slug }` (never carries script output; don't alert on `sandbox_error` alone since scripts can exit 125)

**Queue stuck** (trends insight on `render_queue_drained` → email):
- `max(oldestQueuedAgeSec)` over last 30m **> 900**
- `sum(cutOffJobs)` over last 1h **> 0**

### Search traffic alert (PostHog)

**Google traffic fell by more than 60%** — daily threshold alert (**decreases by > 60%** on `google_pageviews`, label `period`, reading last row) on [insight `wzofmaz1`](https://us.posthog.com/project/475282/insights/wzofmaz1) (US Eastern). Read the **History** tab rather than Preview (Preview ignores "decreases by").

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
