import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { themes } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { PreviewImageStore } from '@/lib/r2'
import type { DesktopRecorder } from '@/render/mods/desktop/types'
import { DesktopThemeRefused } from '@/render/mods/desktop/window-shot'
import type { ModUnderRender } from '@/render/mods/recorder'
import type { ThemeWindow } from './theme'

export interface DesktopThemeToRecord {
  id: string
  key: string
  window: ThemeWindow
  switchSteps: unknown
}

const switchStepsSchema = z.array(z.string())

const CLEARED_DESKTOP_PREVIEW = {
  imageKey: null,
  width: null,
  height: null,
  cardImageKey: null,
  cardWidth: null,
  cardHeight: null,
  lookSignature: null,
  desktopVersion: null,
  engineVersion: null,
  previewedAt: null,
}

export async function desktopThemesToRecord(
  db: AppDb,
  versionId: string,
  { rerecord }: { rerecord: boolean },
): Promise<DesktopThemeToRecord[]> {
  return db
    .select({
      id: themes.id,
      key: themes.key,
      window: themes.window,
      switchSteps: themes.switchSteps,
    })
    .from(themes)
    .where(
      and(
        eq(themes.listingVersionId, versionId),
        eq(themes.kind, 'desktop'),
        rerecord ? undefined : isNull(themes.imageKey),
      ),
    )
    .orderBy(themes.key)
}

export async function recordDesktopThemePreview(
  db: AppDb,
  recorder: DesktopRecorder,
  mod: ModUnderRender,
  theme: DesktopThemeToRecord,
  imageStore: PreviewImageStore,
): Promise<void> {
  try {
    const shot = await recorder.recordTheme({
      mod,
      window: theme.window,
      switchSteps: switchStepsSchema.parse(theme.switchSteps),
    })
    const [imageKey, cardImageKey] = await Promise.all([
      imageStore.putPng(shot.png),
      imageStore.putPng(shot.card.png),
    ])
    await db
      .update(themes)
      .set({
        imageKey,
        width: shot.width,
        height: shot.height,
        cardImageKey,
        cardWidth: shot.card.width,
        cardHeight: shot.card.height,
        lookSignature: shot.look,
        desktopVersion: shot.desktopVersion,
        engineVersion: shot.engineVersion,
        previewedAt: sql`now()`,
      })
      .where(eq(themes.id, theme.id))
  } catch (error) {
    if (error instanceof DesktopThemeRefused) {
      await db.update(themes).set(CLEARED_DESKTOP_PREVIEW).where(eq(themes.id, theme.id))
    }
    throw error
  }
}

export interface DesktopLookalike {
  key: string
  matches: string[]
}

export async function refuseDesktopLookalikes(
  db: AppDb,
  versionId: string,
): Promise<DesktopLookalike[]> {
  const stored = await db
    .select({ id: themes.id, key: themes.key, look: themes.lookSignature })
    .from(themes)
    .where(
      and(
        eq(themes.listingVersionId, versionId),
        eq(themes.kind, 'desktop'),
        isNotNull(themes.lookSignature),
      ),
    )
  const byLook = new Map<string, typeof stored>()
  for (const theme of stored) {
    if (!theme.look) continue
    byLook.set(theme.look, [...(byLook.get(theme.look) ?? []), theme])
  }
  const alike = [...byLook.values()].filter((group) => group.length > 1)
  if (alike.length === 0) return []
  await db
    .update(themes)
    .set(CLEARED_DESKTOP_PREVIEW)
    .where(
      inArray(
        themes.id,
        alike.flat().map(({ id }) => id),
      ),
    )
  return alike
    .flatMap((group) =>
      group.map(({ key }) => ({
        key,
        matches: group.flatMap((t) => (t.key === key ? [] : [t.key])).sort(),
      })),
    )
    .sort((a, b) => a.key.localeCompare(b.key))
}
