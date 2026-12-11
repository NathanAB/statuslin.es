import { asc, desc, eq, sql } from 'drizzle-orm'
import { listings, listingVersions, type ModFootprint } from '@/db/schema'
import type { AppDb } from '@/db/types'
import type { AnsiSegment } from '@/render/types'
import type { DesktopShotImage } from '@/ui/desktop-shot'
import { findPalette, type Palette, palettesWithThemes, themesInPalette } from './palettes'
import type { ThemeKind, ThemeWindow } from './theme'
import { byName, listedThemes, type ThemeRow, toLook } from './theme-rows'

export interface DesktopThemeShot {
  shot: DesktopShotImage
  card: DesktopShotImage
}

interface ThemeCardBase {
  id: string
  key: string
  name: string
  kind: ThemeKind
  window: ThemeWindow
  plugin: {
    id: string
    slug: string
    title: string
    authorGithub: string
    code: { footprint: ModFootprint } | null
  }
}

export type PublishedTheme =
  | (ThemeCardBase & {
      kind: 'terminal'
      preview: AnsiSegment[]
      usesTerminalColors: boolean
    })
  | (ThemeCardBase & {
      kind: 'desktop'
      preview: DesktopThemeShot
      switchSteps: string[]
    })

export interface HomeThemeRow {
  themes: PublishedTheme[]
  total: number
}

const byPlugin = [desc(listings.copyCount), asc(listings.slug)]

function toCard(row: ThemeRow): PublishedTheme {
  const plugin = {
    ...row.plugin,
    code: row.themeOnly ? null : { footprint: row.footprint ?? { events: [], calls: [] } },
  }
  const look = toLook(row)
  return look.kind === 'terminal'
    ? { ...look, plugin }
    : { ...look, plugin, switchSteps: row.switchSteps ?? [] }
}

const toCards = (rows: ThemeRow[]): PublishedTheme[] => rows.map(toCard)

const pluginTurn = sql`row_number() over (partition by ${listings.id} order by ${sql.join(byName, sql`, `)})`

export async function getThemeCards(db: AppDb): Promise<PublishedTheme[]> {
  return toCards(await listedThemes(db, {}).orderBy(pluginTurn, ...byPlugin))
}

export async function getHomeThemes(db: AppDb, limit: number): Promise<HomeThemeRow> {
  const rows = await listedThemes(db, {
    total: sql<number>`count(*) over ()`.mapWith(Number),
  })
    .orderBy(pluginTurn, ...byPlugin)
    .limit(limit)
  return { themes: toCards(rows), total: rows[0]?.total ?? 0 }
}

export async function homeThemesOrEmpty(
  load: () => Promise<HomeThemeRow>,
  report: (error: unknown) => void,
): Promise<HomeThemeRow> {
  try {
    return await load()
  } catch (error) {
    report(error)
    return { themes: [], total: 0 }
  }
}

export async function getPublishedModThemes(db: AppDb, slug: string): Promise<PublishedTheme[]> {
  return toCards(await listedThemes(db, {}, eq(listings.slug, slug)).orderBy(...byName))
}

export interface PaletteThemes {
  palette: Palette
  themes: PublishedTheme[]
  palettes: Palette[]
}

export async function getPaletteThemes(db: AppDb, slug: string): Promise<PaletteThemes | null> {
  const palette = findPalette(slug)
  if (!palette) return null
  const all = await getThemeCards(db)
  const themes = themesInPalette(all, palette)
  if (themes.length === 0) return null
  return { palette, themes, palettes: palettesWithThemes(all) }
}

export interface PalettePage {
  palette: Palette
  updatedAt: Date
}

export async function getPalettePages(db: AppDb): Promise<PalettePage[]> {
  const shown = listedThemes(db, {
    updatedAt: sql<string>`${listingVersions.createdAt}`.as('updated_at'),
  }).as('shown')
  const rows = await db.select({ name: shown.name, updatedAt: shown.updatedAt }).from(shown)
  const found = rows.map((row) => ({ ...row, updatedAt: new Date(row.updatedAt) }))
  return palettesWithThemes(found).map((palette) => {
    const filed = themesInPalette(found, palette)
    return {
      palette,
      updatedAt: new Date(Math.max(...filed.map((theme) => theme.updatedAt.getTime()))),
    }
  })
}
