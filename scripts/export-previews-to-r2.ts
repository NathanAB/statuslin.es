import postgres from 'postgres'
import { isPooledUrl } from '@/db/is-pooled'
import { requireEnv } from '@/lib/env'
import { forEachConcurrently } from '@/lib/for-each-concurrently'
import { legacyPreviewKey, type PreviewImageStore, r2PreviewStoreFromEnv } from '@/lib/r2'

/**
 * One-time pre-migration export: copies every existing Desktop preview PNG from the legacy
 * Postgres bytea tables (`config_desktop_previews`, `mod_desktop_previews`,
 * `mod_theme_desktop_previews`) to Cloudflare R2 under the exact deterministic keys migration
 * `0053_unify_core_schema.sql` writes into `listing_previews` and `themes`.
 *
 * Run BEFORE `bun run db:migrate` on staging and production:
 *   bun run with-env staging scripts/export-previews-to-r2.ts
 *   bun run with-env production scripts/export-previews-to-r2.ts
 *
 * Idempotent: re-running overwrites the same keys with the same bytes.
 */

const CONCURRENCY = 8

export interface LegacyPngRow {
  kind: 'config' | 'mod' | 'theme'
  id: string
  variant: 'shot' | 'card'
  png: Uint8Array
}

export async function exportLegacyPreviews(
  rows: LegacyPngRow[],
  store: PreviewImageStore,
  log: (line: string) => void = console.log,
): Promise<number> {
  let uploaded = 0
  await forEachConcurrently(rows, CONCURRENCY, async (row) => {
    const key = legacyPreviewKey(row.kind, row.id, row.variant)
    await store.putPng(row.png, key)
    uploaded++
    log(`uploaded ${key} (${row.png.byteLength} bytes)`)
  })
  return uploaded
}

async function main(): Promise<void> {
  const url = requireEnv('DATABASE_URL')
  const store = r2PreviewStoreFromEnv()
  const sql = postgres(url, isPooledUrl(url) ? { prepare: false } : {})
  try {
    const configShots = await sql<{ id: string; png: Uint8Array }[]>`
      SELECT id::text, png FROM config_desktop_previews WHERE kind = 'shot' AND png IS NOT NULL
    `
    const modShots = await sql<{ id: string; png: Uint8Array; cardPng: Uint8Array }[]>`
      SELECT id::text, png, card_png AS "cardPng" FROM mod_desktop_previews WHERE kind = 'shot' AND png IS NOT NULL AND card_png IS NOT NULL
    `
    const themeShots = await sql<{ themeId: string; png: Uint8Array; cardPng: Uint8Array }[]>`
      SELECT theme_id::text AS "themeId", png, card_png AS "cardPng" FROM mod_theme_desktop_previews
    `
    const rows: LegacyPngRow[] = [
      ...configShots.map((r) => ({
        kind: 'config' as const,
        id: r.id,
        variant: 'shot' as const,
        png: new Uint8Array(r.png),
      })),
      ...modShots.flatMap((r) => [
        { kind: 'mod' as const, id: r.id, variant: 'shot' as const, png: new Uint8Array(r.png) },
        {
          kind: 'mod' as const,
          id: r.id,
          variant: 'card' as const,
          png: new Uint8Array(r.cardPng),
        },
      ]),
      ...themeShots.flatMap((r) => [
        {
          kind: 'theme' as const,
          id: r.themeId,
          variant: 'shot' as const,
          png: new Uint8Array(r.png),
        },
        {
          kind: 'theme' as const,
          id: r.themeId,
          variant: 'card' as const,
          png: new Uint8Array(r.cardPng),
        },
      ]),
    ]
    const count = await exportLegacyPreviews(rows, store)
    console.log(`Exported ${count} legacy Desktop preview PNGs to R2.`)
  } finally {
    await sql.end()
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[export-previews-to-r2] ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  })
}
