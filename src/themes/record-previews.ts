import { isDeepStrictEqual } from 'node:util'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import { boundRecording } from '@/render/mods/bound-recording'
import type { ModRecorder, ModUnderRender, Recording } from '@/render/mods/recorder'
import { terminalThemeSetting } from './theme'
import { themeScreenPreview } from './theme-screen'

export interface ThemeToRecord {
  id: string
  key: string
}

export async function themesToRecord(
  db: AppDb,
  versionId: string,
  { rerecord }: { rerecord: boolean },
): Promise<ThemeToRecord[]> {
  return db
    .select({ id: themes.id, key: themes.key })
    .from(themes)
    .where(
      and(
        eq(themes.listingVersionId, versionId),
        eq(themes.kind, 'terminal'),
        isNull(themes.unlistedReason),
        rerecord ? undefined : isNull(themes.terminalSegments),
      ),
    )
    .orderBy(themes.key)
}

export type NoThemeScreen = (claudeCodeVersion: string) => Promise<Recording>

export async function recordThemePreview(
  db: AppDb,
  recorder: ModRecorder,
  mod: ModUnderRender,
  theme: ThemeToRecord,
  noTheme: NoThemeScreen,
): Promise<void> {
  const setting = terminalThemeSetting(mod.pluginName, theme.key)
  const recording = boundRecording(await recorder.record({ scene: 'theme', mod, theme: setting }))
  const segments = themeScreenPreview(recording.rows)
  const unthemed = await noTheme(recording.claudeCodeVersion)
  if (isDeepStrictEqual(segments, themeScreenPreview(unthemed.rows))) {
    await db
      .update(themes)
      .set({ terminalSegments: null, claudeCodeVersion: null, previewedAt: null })
      .where(eq(themes.id, theme.id))
    throw new Error(
      "looks the same as a session with no theme, so the theme setting likely didn't apply",
    )
  }
  await db
    .update(themes)
    .set({
      terminalSegments: segments,
      claudeCodeVersion: recording.claudeCodeVersion,
      previewedAt: sql`now()`,
    })
    .where(eq(themes.id, theme.id))
}

export interface Lookalike {
  key: string
  matches: string[]
}

export async function refuseLookalikePreviews(db: AppDb, versionId: string): Promise<Lookalike[]> {
  const stored = await db
    .select({ id: themes.id, key: themes.key, segments: themes.terminalSegments })
    .from(themes)
    .where(
      and(
        eq(themes.listingVersionId, versionId),
        eq(themes.kind, 'terminal'),
        isNotNull(themes.terminalSegments),
      ),
    )
    .orderBy(themes.key)
  const byLook = new Map<string, typeof stored>()
  for (const theme of stored) {
    const look = JSON.stringify(theme.segments)
    byLook.set(look, [...(byLook.get(look) ?? []), theme])
  }
  const alike = [...byLook.values()].filter((group) => group.length > 1)
  if (alike.length === 0) return []
  await db
    .update(themes)
    .set({ terminalSegments: null, claudeCodeVersion: null, previewedAt: null })
    .where(
      inArray(
        themes.id,
        alike.flat().map(({ id }) => id),
      ),
    )
  return alike.flatMap((group) =>
    group.map(({ key }) => ({
      key,
      matches: group.flatMap((t) => (t.key === key ? [] : [t.key])),
    })),
  )
}
