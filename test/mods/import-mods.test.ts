import { readFileSync } from 'node:fs'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as schema from '@/db/schema'
import { createMemoryPreviewStore, legacyPreviewKey } from '@/lib/r2'
import type { RepoInfo } from '@/mods/github'
import { getMarketplaceRows } from '@/mods/queries'
import { MAX_INPUT_STEPS } from '@/render/mods/desktop/drive'
import { FakeDesktopRecorder } from '@/render/mods/desktop/fake-recorder'
import { FakeModRecorder } from '@/render/mods/fake-recorder'
import type { ModSandbox, ModSource } from '@/render/mods/mod-sandbox'
import { insertPendingSubmission } from '@/submissions/record'
import type { DesktopTheme } from '@/themes/theme'
import { desktopThemesUnchanged, type ImportDeps, importMods } from '../../scripts/import-mods'
import { runPublish } from '../../scripts/publish-mod'
import { renderMods } from '../../scripts/render-mods'
import baseline from '../render/mods/fixtures/baseline.json'
import skins from '../render/mods/fixtures/skins.json'
import {
  addMod,
  addVersion,
  componentsListing,
  fakeGitHub,
  MODULES_ONLY_LISTING,
  NO_MODULES_VALIDATE,
  openTestDb,
  SEEDED_THEME_SHOT,
  type TestDb,
  themesOnlyListing,
} from './seed-mods'

const SHA = 'c'.repeat(40)
const TARBALL = new Uint8Array([31, 139, 8, 0])
const VALIDATE_OUTPUT = readFileSync(
  new URL('./fixtures/validate-skins.json', import.meta.url),
  'utf8',
)
const THEME_VALIDATE = readFileSync(
  new URL('./fixtures/validate-theme-examples.json', import.meta.url),
  'utf8',
)

let db: TestDb
let close: () => Promise<void>

beforeAll(async () => {
  ;({ db, close } = await openTestDb())
})
beforeEach(async () => {
  await db.delete(schema.listings)
})
afterAll(async () => {
  await close()
})

const entry = (overrides: Record<string, unknown> = {}) => ({
  repoUrl: 'https://github.com/hellosverre/claude-skins',
  path: '',
  commitSha: SHA,
  pluginName: 'skins',
  title: 'Skins',
  inputSteps: [{ type: 'text', text: '/skin', submit: false }],
  ...overrides,
})

interface Fakes {
  fullName?: string
  license?: string | null
  manifest?: Record<string, unknown>
  validate?: string
  components?: string
  sandboxError?: Error
}

function fakes({
  fullName = 'hellosverre/claude-skins',
  license = 'MIT',
  manifest = { name: 'skins', version: '1.4.0', description: 'Reskins Claude Code.' },
  validate = VALIDATE_OUTPUT,
  components = MODULES_ONLY_LISTING,
  sandboxError,
}: Fakes = {}) {
  const calls: string[] = []
  const github: ImportDeps['github'] = {
    async repoInfo(repoUrl): Promise<RepoInfo> {
      calls.push(`repoInfo:${repoUrl}`)
      return { fullName, license, defaultBranch: 'main', stars: 0 }
    },
  }
  const fetchPlugin: ImportDeps['fetchPlugin'] = async ({ repoUrl, commitSha }) => {
    calls.push(`fetch:${repoUrl}@${commitSha}`)
    return TARBALL
  }
  // What each sandbox command prints, matched in order; anything else is "command not found".
  const answers: [(command: string) => boolean, string][] = [
    [(c) => c.endsWith('--version'), '2.1.296 (Claude Code)\n'],
    [(c) => c.includes(' plugin validate --json '), validate],
    [(c) => c.endsWith('/.claude-plugin/plugin.json'), JSON.stringify(manifest)],
    [(c) => c.includes('hooks/hooks.json'), components],
  ]
  const sandbox: ModSandbox = {
    pluginDir: '/home/user/plugins/mod',
    async run(command) {
      const stdout = answers.find(([matches]) => matches(command))?.[1] ?? ''
      return { exitCode: stdout ? 0 : 127, stdout, stderr: '' }
    },
  }
  async function withSandbox<T>(source: ModSource, use: (s: ModSandbox) => Promise<T>) {
    calls.push(`sandbox:${source.path || '(root)'}:${source.tarball.byteLength}`)
    if (sandboxError) throw sandboxError
    return use(sandbox)
  }
  return { calls, github, fetchPlugin, withSandbox }
}

async function run(curation: unknown, deps = fakes()) {
  const lines: string[] = []
  const exitCode = await importMods(curation, { db, ...deps, log: (line) => lines.push(line) })
  return { exitCode, lines, output: lines.join('\n'), calls: deps.calls }
}

const OCEAN =
  '{\n  "name": "Ocean",\n  "base": "dark-ansi",\n  "overrides": { "userMessageBackground": "ansi256(252)" }\n}\n'
const DAWN = '{ "name": "Dawn", "base": "light", "overrides": { "claude": "#d97757" } }'
/** register.tsx (validate-skins.json's one module) beside two terminal theme files. */
const THEMES_LISTING = componentsListing(
  [
    ...['d 4096 .claude-plugin', 'f 20 .claude-plugin/plugin.json', 'd 4096 hooks'],
    ...['f 40 hooks/hooks.json', 'f 900 hooks/register.tsx', 'd 4096 themes'],
    ...[`f ${OCEAN.length} themes/ocean.json`, `f ${DAWN.length} themes/dawn.json`],
  ],
  '{ "modules": ["./register.tsx"] }',
  { 'themes/ocean.json': OCEAN, 'themes/dawn.json': DAWN },
)

const themesOf = (versionId: string | undefined) =>
  db
    .select({
      kind: schema.themes.kind,
      key: schema.themes.key,
      name: schema.themes.name,
      window: schema.themes.window,
      usesTerminalColors: schema.themes.usesTerminalColors,
      source: schema.themes.source,
    })
    .from(schema.themes)
    .where(eq(schema.themes.listingVersionId, versionId ?? ''))
    .orderBy(schema.themes.key)

const STORED_THEMES = [
  {
    kind: 'terminal',
    key: 'dawn',
    name: 'Dawn',
    window: 'light',
    usesTerminalColors: false,
    source: DAWN,
  },
  {
    kind: 'terminal',
    key: 'ocean',
    name: 'Ocean',
    window: 'light',
    usesTerminalColors: true,
    source: OCEAN,
  },
]

const NIGHT_REEF = {
  key: 'night-reef',
  name: 'Night Reef',
  window: 'dark',
  switchSteps: ['/custom-theme night-reef'],
}
const HONU_LAGOON = {
  key: 'honu-lagoon',
  name: 'Honu Lagoon',
  window: 'light',
  switchSteps: ['/custom-theme honu-lagoon'],
}

const desktopThemesOf = (versionId: string | undefined) =>
  db
    .select({
      kind: schema.themes.kind,
      key: schema.themes.key,
      name: schema.themes.name,
      window: schema.themes.window,
      source: schema.themes.source,
      switchSteps: schema.themes.switchSteps,
    })
    .from(schema.themes)
    .where(
      and(eq(schema.themes.listingVersionId, versionId ?? ''), eq(schema.themes.kind, 'desktop')),
    )
    .orderBy(schema.themes.key)

const allMods = () => db.select().from(schema.listings)
const allVersions = () =>
  db.select().from(schema.listingVersions).orderBy(schema.listingVersions.versionNumber)

describe('importMods', () => {
  it('lands a clean entry as a draft mod with its first version', async () => {
    const { exitCode, calls } = await run([entry()])

    expect(exitCode).toBe(0)
    expect(calls).toEqual([
      'repoInfo:https://github.com/hellosverre/claude-skins',
      `fetch:https://github.com/hellosverre/claude-skins@${SHA}`,
      'sandbox:(root):4',
    ])
    const [mod] = await allMods()
    expect(mod).toMatchObject({
      slug: 'skins',
      pluginName: 'skins',
      title: 'Skins',
      description: 'Reskins Claude Code.',
      authorGithub: 'hellosverre',
      status: 'draft',
    })
    const [version] = await allVersions()
    expect(version).toMatchObject({
      listingId: mod?.id,
      versionNumber: 1,
      repoUrl: 'https://github.com/hellosverre/claude-skins',
      path: '',
      commitSha: SHA,
      pluginVersion: '1.4.0',
      license: 'MIT',
      validatedWith: '2.1.296',
      inputSteps: [{ type: 'text', text: '/skin', submit: false }],
    })
    expect(version?.footprint?.events).toContain('ui.render{component=AbovePrompt}')
    expect(version?.footprint?.calls).toContain('$.ui.toast')
    expect(mod?.currentVersionId).toBe(version?.id)
  })

  it("stores each of a plugin's terminal themes on its version, with its exact file", async () => {
    await run([entry()], fakes({ components: THEMES_LISTING }))

    const [version] = await allVersions()
    expect(await themesOf(version?.id)).toEqual(STORED_THEMES)
  })

  it("stores an entry's Desktop themes on its version, with their switch steps and no file", async () => {
    await run(
      [entry({ desktopThemes: [NIGHT_REEF, { ...HONU_LAGOON, switchSteps: undefined }] })],
      fakes({ validate: THEME_VALIDATE }),
    )

    const [version] = await allVersions()
    expect(await desktopThemesOf(version?.id)).toEqual([
      { kind: 'desktop', ...HONU_LAGOON, switchSteps: [], source: null },
      { kind: 'desktop', ...NIGHT_REEF, source: null },
    ])
  })

  it('refuses Desktop themes for a mod whose code sets no theme, and writes nothing', async () => {
    const { exitCode, output } = await run([entry({ desktopThemes: [NIGHT_REEF] })])

    expect(exitCode).toBe(1)
    expect(output).toMatch(/refused skins: declares Desktop themes, but its code sets no theme/)
    expect(await allMods()).toEqual([])
  })

  it('refuses a Desktop theme with more switch steps than a recording can send, and writes nothing', async () => {
    const steps = Array.from({ length: MAX_INPUT_STEPS + 1 }, (_, i) => `/custom-theme t${i}`)

    const { exitCode, output } = await run(
      [entry({ desktopThemes: [{ ...NIGHT_REEF, switchSteps: steps }] })],
      fakes({ validate: THEME_VALIDATE }),
    )

    expect(exitCode).toBe(1)
    expect(output).toMatch(
      new RegExp(
        `refused skins: Desktop theme "night-reef" has ${MAX_INPUT_STEPS + 1} switch steps; at most ${MAX_INPUT_STEPS} fit in a recording`,
      ),
    )
    expect(await allMods()).toEqual([])
  })

  it('changes nothing on a second run with the same Desktop themes', async () => {
    const theme = fakes({ validate: THEME_VALIDATE })
    await run([entry({ desktopThemes: [NIGHT_REEF] })], theme)
    const [version] = await allVersions()
    const before = await db.select().from(schema.themes)

    const second = await run([entry({ desktopThemes: [NIGHT_REEF] })], theme)

    expect(second.output).toMatch(/unchanged skins/)
    expect(await db.select().from(schema.themes)).toEqual(before)
    expect(await desktopThemesOf(version?.id)).toHaveLength(1)
  })

  it('replaces the Desktop themes of an imported commit in place, and their shots go with them', async () => {
    await run([entry({ desktopThemes: [NIGHT_REEF] })], fakes({ validate: THEME_VALIDATE }))
    const [version] = await allVersions()
    const [reef] = await db.select({ id: schema.themes.id }).from(schema.themes)
    const themeId = reef?.id as string
    await db
      .update(schema.themes)
      .set({
        imageKey: legacyPreviewKey('theme', themeId, 'shot'),
        width: SEEDED_THEME_SHOT.width,
        height: SEEDED_THEME_SHOT.height,
        cardImageKey: legacyPreviewKey('theme', themeId, 'card'),
        cardWidth: SEEDED_THEME_SHOT.cardWidth,
        cardHeight: SEEDED_THEME_SHOT.cardHeight,
        lookSignature: SEEDED_THEME_SHOT.lookSignature,
        desktopVersion: SEEDED_THEME_SHOT.desktopVersion,
        engineVersion: SEEDED_THEME_SHOT.engineVersion,
        previewedAt: new Date(),
      })
      .where(eq(schema.themes.id, themeId))
    const fixed = { ...NIGHT_REEF, switchSteps: ['/custom-theme Night Reef'] }

    const second = await run([entry({ desktopThemes: [fixed, HONU_LAGOON] })])

    expect(second.exitCode).toBe(0)
    expect(second.calls).toEqual([])
    expect(second.output).toMatch(/^updated skins: new Desktop themes.*render it again/)
    expect(await desktopThemesOf(version?.id)).toEqual([
      { kind: 'desktop', ...HONU_LAGOON, source: null },
      { kind: 'desktop', ...fixed, source: null },
    ])
    const rows = await db.select({ imageKey: schema.themes.imageKey }).from(schema.themes)
    expect(rows.filter((r) => r.imageKey !== null)).toEqual([])
  })

  it("refuses to change a live version's Desktop themes in place, and keeps its shots", async () => {
    await run([entry({ desktopThemes: [NIGHT_REEF] })], fakes({ validate: THEME_VALIDATE }))
    const [version] = await allVersions()
    await db.update(schema.listings).set({ status: 'published' })
    const [reef] = await db.select({ id: schema.themes.id }).from(schema.themes)
    const themeId = reef?.id as string
    await db
      .update(schema.themes)
      .set({
        imageKey: legacyPreviewKey('theme', themeId, 'shot'),
        width: SEEDED_THEME_SHOT.width,
        height: SEEDED_THEME_SHOT.height,
        cardImageKey: legacyPreviewKey('theme', themeId, 'card'),
        cardWidth: SEEDED_THEME_SHOT.cardWidth,
        cardHeight: SEEDED_THEME_SHOT.cardHeight,
        lookSignature: SEEDED_THEME_SHOT.lookSignature,
        desktopVersion: SEEDED_THEME_SHOT.desktopVersion,
        engineVersion: SEEDED_THEME_SHOT.engineVersion,
        previewedAt: new Date(),
      })
      .where(eq(schema.themes.id, themeId))

    const second = await run([entry({ desktopThemes: [NIGHT_REEF, HONU_LAGOON] })])

    expect(second.exitCode).toBe(1)
    expect(second.output).toMatch(
      /refused skins: Desktop themes of a live version can't change in place; re-pin to a new version or unpublish first/,
    )
    expect(await desktopThemesOf(version?.id)).toEqual([
      { kind: 'desktop', ...NIGHT_REEF, source: null },
    ])
    const rows = await db.select({ imageKey: schema.themes.imageKey }).from(schema.themes)
    expect(rows.filter((r) => r.imageKey !== null)).toHaveLength(1)
  })

  it('reads stored Desktop themes as unchanged whatever order the database returns them in', () => {
    const declared = [HONU_LAGOON, NIGHT_REEF] as DesktopTheme[]

    expect(desktopThemesUnchanged([NIGHT_REEF, HONU_LAGOON] as DesktopTheme[], declared)).toBe(true)
    expect(desktopThemesUnchanged([NIGHT_REEF] as DesktopTheme[], declared)).toBe(false)
  })

  it('removes the Desktop themes an entry no longer declares', async () => {
    await run([entry({ desktopThemes: [NIGHT_REEF] })], fakes({ validate: THEME_VALIDATE }))
    const [version] = await allVersions()

    const second = await run([entry()])

    expect(second.output).toMatch(/^updated skins: new Desktop themes/)
    expect(await desktopThemesOf(version?.id)).toEqual([])
  })

  it('refuses new Desktop themes on an imported commit whose code sets no theme', async () => {
    await run([entry()])
    const [version] = await allVersions()

    const second = await run([entry({ desktopThemes: [NIGHT_REEF] })])

    expect(second.exitCode).toBe(1)
    expect(second.output).toMatch(
      /refused skins: declares Desktop themes, but its code sets no theme/,
    )
    expect(await desktopThemesOf(version?.id)).toEqual([])
  })

  it('keeps the terminal themes of a version whose Desktop themes change', async () => {
    const both = fakes({ validate: THEME_VALIDATE, components: THEMES_LISTING })
    await run([entry({ desktopThemes: [NIGHT_REEF] })], both)
    const [version] = await allVersions()

    await run([entry({ desktopThemes: [HONU_LAGOON] })], both)

    expect(await themesOf(version?.id)).toEqual([
      expect.objectContaining({ key: 'dawn', kind: 'terminal' }),
      expect.objectContaining({ key: 'honu-lagoon', kind: 'desktop' }),
      expect.objectContaining({ key: 'ocean', kind: 'terminal' }),
    ])
  })

  it('records the hooks modules a plugin declares', async () => {
    await run([entry()], fakes({ components: THEMES_LISTING }))

    const [version] = await allVersions()
    expect(version?.hooksModules).toEqual(['./register.tsx'])
  })

  it('records no hooks modules for a plugin of theme files alone', async () => {
    const components = themesOnlyListing({ 'themes/ocean.json': OCEAN })
    await run([entry()], fakes({ validate: NO_MODULES_VALIDATE, components }))

    const [version] = await allVersions()
    expect(version?.hooksModules).toEqual([])
  })

  it('stores no themes for a plugin of hooks modules alone', async () => {
    await run([entry()])

    const [version] = await allVersions()
    expect(await themesOf(version?.id)).toEqual([])
  })

  it('records a missing plugin version and licence as null', async () => {
    await run([entry()], fakes({ license: null, manifest: { name: 'skins' } }))

    const [version] = await allVersions()
    expect(version).toMatchObject({ pluginVersion: null, license: null })
  })

  it('changes nothing on a second run with the same file', async () => {
    await run([entry()])
    const before = { mods: await allMods(), versions: await allVersions() }

    const second = await run([entry()])

    expect(second.exitCode).toBe(0)
    expect(second.calls).toEqual([])
    expect(second.output).toMatch(/skins.*already imported/)
    expect({ mods: await allMods(), versions: await allVersions() }).toEqual(before)
  })

  it('updates the input steps of an imported commit in place, fetching nothing', async () => {
    await run([entry()])
    const steps = [{ type: 'text', text: '/skin demo' }]

    const second = await run([entry({ inputSteps: steps })])

    expect(second.exitCode).toBe(0)
    expect(second.calls).toEqual([])
    expect(second.output).toMatch(/skins.*input steps.*render/)
    const versions = await allVersions()
    expect(versions).toHaveLength(1)
    expect(versions[0]?.inputSteps).toEqual(steps)
  })

  it('stores the surface an entry picks for its gallery card on the new version', async () => {
    await run([entry({ cardSurface: 'terminal' })])

    const [version] = await allVersions()
    expect(version?.cardSurface).toBe('terminal')
  })

  it('updates the card surface of an imported commit in place, with nothing to render', async () => {
    await run([entry()])

    const second = await run([entry({ cardSurface: 'terminal' })])

    expect(second.exitCode).toBe(0)
    expect(second.calls).toEqual([])
    expect(second.output).toMatch(/^updated skins: .*card.*terminal/)
    expect(second.output).not.toMatch(/render it again/)
    const versions = await allVersions()
    expect(versions).toHaveLength(1)
    expect(versions[0]?.cardSurface).toBe('terminal')
  })

  it('stores the terminal an entry records in on the new version', async () => {
    const terminal = { cols: 120, fullscreen: true }

    await run([entry({ terminal })])

    const [version] = await allVersions()
    expect(version?.terminal).toEqual(terminal)
  })

  it('updates the terminal of an imported commit in place, fetching nothing', async () => {
    await run([entry({ terminal: { cols: 120, fullscreen: true } })])
    const terminal = { cols: 140, fullscreen: false }

    const second = await run([entry({ terminal })])

    expect(second.exitCode).toBe(0)
    expect(second.calls).toEqual([])
    expect(second.output).toMatch(/^updated skins: .*terminal.*render it again/)
    const versions = await allVersions()
    expect(versions).toHaveLength(1)
    expect(versions[0]?.terminal).toEqual(terminal)
  })

  it("leaves a user's submission of the same commit alone when updating input steps", async () => {
    await run([entry()])
    const [curated] = await allVersions()
    await db
      .insert(schema.user)
      .values({ id: 'ada', name: 'Ada', email: 'ada@test.com' })
      .onConflictDoNothing()
    const theirsId = await addMod(db, 'skins-theirs', 'draft')
    const theirs = await addVersion(db, theirsId, {
      repoUrl: entry().repoUrl,
      commitSha: SHA,
      versionNumber: 1,
    })
    await insertPendingSubmission(db, { kind: 'mod', versionId: theirs, submittedBy: 'ada' })
    const before = (await allVersions()).find((v) => v.id === theirs)?.inputSteps

    await run([entry({ inputSteps: [{ type: 'text', text: '/skin demo' }] })])

    const after = await allVersions()
    expect(after.find((v) => v.id === theirs)?.inputSteps).toEqual(before)
    expect(after.find((v) => v.id === curated?.id)?.inputSteps).toEqual([
      { type: 'text', text: '/skin demo' },
    ])
  })

  it('adds a re-pinned entry as the next version of its mod and leaves the current one live', async () => {
    await run([entry()])
    await db.update(schema.listings).set({ status: 'published' })
    const [before] = await allMods()
    const newSha = 'd'.repeat(40)
    const inputSteps = [{ type: 'text', text: '/skin dark', submit: false }]

    const { exitCode, output, calls } = await run(
      [entry({ commitSha: newSha, inputSteps })],
      fakes({ manifest: { name: 'skins', version: '1.5.0', description: 'Reskins it all.' } }),
    )

    expect(exitCode).toBe(0)
    expect(output).toMatch(new RegExp(`^imported skins v2 at ${newSha}: plugin 1\\.5\\.0`))
    expect(calls).toEqual([
      'repoInfo:https://github.com/hellosverre/claude-skins',
      `fetch:https://github.com/hellosverre/claude-skins@${newSha}`,
      'sandbox:(root):4',
    ])
    expect(await allMods()).toEqual([before])
    const versions = await allVersions()
    expect(versions.map((v) => [v.versionNumber, v.commitSha])).toEqual([
      [1, SHA],
      [2, newSha],
    ])
    expect(versions[1]).toMatchObject({ listingId: before?.id, pluginVersion: '1.5.0', inputSteps })
  })

  it('refuses a re-pin with declared Desktop themes not marked as checked at the new commit', async () => {
    const theme = fakes({ validate: THEME_VALIDATE })
    await run([entry({ desktopThemes: [NIGHT_REEF] })], theme)
    const newSha = 'd'.repeat(40)

    const { exitCode, output, calls } = await run(
      [entry({ commitSha: newSha, desktopThemes: [NIGHT_REEF], desktopThemesCheckedAt: SHA })],
      fakes({ validate: THEME_VALIDATE }),
    )

    expect(exitCode).toBe(1)
    expect(output).toBe(
      `refused skins: its desktopThemes aren't marked as checked at ${newSha}; read that commit's themes, fix the declarations, then set desktopThemesCheckedAt to it`,
    )
    expect(calls).toEqual([])
    expect((await allVersions()).map((v) => v.commitSha)).toEqual([SHA])
  })

  it('imports a re-pin whose Desktop themes are marked as checked at the new commit', async () => {
    await run([entry({ desktopThemes: [NIGHT_REEF] })], fakes({ validate: THEME_VALIDATE }))
    const newSha = 'd'.repeat(40)

    const { exitCode } = await run(
      [entry({ commitSha: newSha, desktopThemes: [NIGHT_REEF], desktopThemesCheckedAt: newSha })],
      fakes({ validate: THEME_VALIDATE }),
    )

    expect(exitCode).toBe(0)
    expect((await allVersions()).map((v) => v.commitSha)).toEqual([SHA, newSha])
  })

  it('refuses a re-pin whose plugin.json names another plugin and adds no version', async () => {
    await run([entry()])

    const { exitCode, output } = await run(
      [entry({ commitSha: 'd'.repeat(40) })],
      fakes({ manifest: { name: 'skin-pack' } }),
    )

    expect(exitCode).toBe(1)
    expect(output).toMatch(/plugin\.json names the plugin "skin-pack", not "skins"/)
    expect((await allVersions()).map((v) => v.commitSha)).toEqual([SHA])
  })

  it('imports a same-named plugin from another repository as <name>-<owner>', async () => {
    await run([entry()])
    const other = entry({ repoUrl: 'https://github.com/mallory/skins', commitSha: 'd'.repeat(40) })

    const { exitCode, output } = await run([other], fakes({ fullName: 'mallory/skins' }))

    expect(exitCode).toBe(0)
    expect(output).toMatch(/^imported skins-mallory v1 at d{40}/)
    const mods = await allMods()
    expect(mods.map((m) => [m.slug, m.pluginName, m.authorGithub]).sort()).toEqual([
      ['skins', 'skins', 'hellosverre'],
      ['skins-mallory', 'skins', 'mallory'],
    ])
  })

  it('re-pins the mod from the same repository when two mods share the plugin name', async () => {
    const other = entry({ repoUrl: 'https://github.com/mallory/skins' })
    await run([entry()])
    await run([other], fakes({ fullName: 'mallory/skins' }))
    const newSha = 'e'.repeat(40)

    const { exitCode, output } = await run(
      [{ ...other, commitSha: newSha }],
      fakes({ fullName: 'mallory/skins' }),
    )

    expect(exitCode).toBe(0)
    expect(output).toMatch(/^imported skins-mallory v2 at e{40}/)
    expect((await allMods()).map((m) => m.slug).sort()).toEqual(['skins', 'skins-mallory'])
  })

  it('never re-pins a mod a user submitted, even from the same repository', async () => {
    await db
      .insert(schema.user)
      .values({ id: 'ada', name: 'Ada', email: 'ada@test.com' })
      .onConflictDoNothing()
    await run([entry()])
    const [submitted] = await allMods()
    const [version] = await allVersions()
    await insertPendingSubmission(db, {
      kind: 'mod',
      versionId: version!.id,
      submittedBy: 'ada',
    })

    const { output } = await run([entry({ commitSha: 'e'.repeat(40) })])

    expect(output).toMatch(/^imported skins-hellosverre v1/)
    expect((await allVersions()).filter((v) => v.listingId === submitted?.id)).toHaveLength(1)
  })

  it("imports a curated entry whose commit a user's submission already pins, as its own mod", async () => {
    await db
      .insert(schema.user)
      .values({ id: 'ada', name: 'Ada', email: 'ada@test.com' })
      .onConflictDoNothing()
    const submittedId = await addMod(db, 'skins-3f9a2c', 'draft')
    await db
      .update(schema.listings)
      .set({ pluginName: 'skins' })
      .where(eq(schema.listings.id, submittedId))
    const versionId = await addVersion(db, submittedId, {
      commitSha: SHA,
      versionNumber: 1,
      repoUrl: entry().repoUrl,
    })
    await insertPendingSubmission(db, { kind: 'mod', versionId, submittedBy: 'ada' })

    const { output } = await run([entry()])

    expect(output).toMatch(/^imported skins v1/)
    expect((await allMods()).map((m) => m.slug).sort()).toEqual(['skins', 'skins-3f9a2c'])
  })

  it('names a new mod <name>-<owner> when another mod already has its name as a slug', async () => {
    await db.insert(schema.listings).values({
      kind: 'mod',
      slug: 'skins',
      pluginName: 'skin-pack',
      title: 'Skin Pack',
      authorGithub: 'octocat',
    })

    const { exitCode } = await run([entry()])

    expect(exitCode).toBe(0)
    const [mod] = await db
      .select()
      .from(schema.listings)
      .where(eq(schema.listings.slug, 'skins-hellosverre'))
    expect(mod).toMatchObject({ pluginName: 'skins', authorGithub: 'hellosverre' })
  })

  it('refuses a plugin whose name and <name>-<owner> are both taken', async () => {
    for (const slug of ['skins', 'skins-hellosverre']) {
      await db.insert(schema.listings).values({
        kind: 'mod',
        slug,
        pluginName: `${slug}-pack`,
        title: slug,
        authorGithub: 'octocat',
      })
    }

    const { exitCode, output } = await run([entry()])

    expect(exitCode).toBe(1)
    expect(output).toMatch(/"skins" and "skins-hellosverre" are both taken/)
    expect(await allVersions()).toEqual([])
  })

  it('refuses a plugin.json whose name differs from the curation entry', async () => {
    const { exitCode, output } = await run([entry()], fakes({ manifest: { name: 'skin-pack' } }))

    expect(exitCode).toBe(1)
    expect(output).toMatch(/plugin\.json names the plugin "skin-pack", not "skins"/)
    expect(await allMods()).toEqual([])
  })

  it('refuses a repository URL that is not the canonical one GitHub reports', async () => {
    const { exitCode, output } = await run(
      [entry()],
      fakes({ fullName: 'HelloSverre/claude-skins' }),
    )

    expect(exitCode).toBe(1)
    expect(output).toMatch(/https:\/\/github\.com\/HelloSverre\/claude-skins/)
    expect(await allMods()).toEqual([])
  })

  it('keeps importing the other entries when one is refused', async () => {
    const curation = [
      entry({ pluginName: 'skin-pack', title: 'Skin Pack' }),
      entry({ path: 'other', pluginName: 'skins' }),
    ]

    const { exitCode } = await run(curation)

    expect(exitCode).toBe(1)
    expect((await allMods()).map((m) => m.slug)).toEqual(['skins'])
  })

  it('writes nothing and fetches nothing when any entry is invalid', async () => {
    const { exitCode, output, calls } = await run([
      entry(),
      entry({ pluginName: 'meter', commitSha: 'abc1234' }),
    ])

    expect(exitCode).toBe(1)
    expect(output).toMatch(/entry 2 \(meter\) commitSha/)
    expect(calls).toEqual([])
    expect(await allMods()).toEqual([])
  })

  it('takes a re-pinned commit live only once it has rendered and been published', async () => {
    const newSha = 'd'.repeat(40)
    const deps = fakes()
    const silent = { db, log: () => {} }
    const render = () =>
      renderMods(
        {},
        {
          ...silent,
          fetchPlugin: deps.fetchPlugin,
          recorder: new FakeModRecorder({ baseline, mods: { skins } }),
          desktopRecorder: new FakeDesktopRecorder(),
          imageStore: createMemoryPreviewStore(),
        },
      )
    const publish = (sha: string, ...flags: string[]) =>
      runPublish(['skins', sha, ...flags], {
        ...silent,
        github: fakeGitHub(),
        writePng: () => 'unused.png',
      })
    const liveCommit = async () => (await getMarketplaceRows(db)).map((row) => row.commitSha)
    await run([entry()], deps)
    await render()
    await publish(SHA, '--apply', '--confirm=skins')

    await run([entry({ commitSha: newSha })], deps)
    expect(await publish(newSha)).toBe(1)
    expect(await liveCommit()).toEqual([SHA])

    expect(await render()).toBe(0)
    expect(await liveCommit()).toEqual([SHA])
    expect(await publish(newSha, '--apply', '--confirm=skins')).toBe(0)
    expect(await liveCommit()).toEqual([newSha])
  })

  describe('prints what a mod controls escaped, one line per entry', () => {
    const OSC52 = '\u001b]52;c;cm0gLXJmIH4=\u0007'
    const CRAFTED = `\u001b[2K\r${OSC52}`
    const CONTROL = /[\p{Cc}\p{Cf}]/u

    it('escapes a thrown error message', async () => {
      const sandboxError = new Error(`tar: member${CRAFTED}\nforged line`)
      const { exitCode, lines } = await run([entry()], fakes({ sandboxError }))

      expect(exitCode).toBe(1)
      expect(lines).toHaveLength(1)
      expect(lines[0]).not.toMatch(CONTROL)
      expect(lines[0]).toContain('tar: member\\u001b[2K\\u000d\\u001b]52;c;')
      expect(lines[0]).toContain('\\u000aforged line')
    })

    // Drizzle's "Failed query" error carries the Postgres error, the one that names the fault, as its cause.
    it('prints the cause chain under the refusal, one line each', async () => {
      const postgres = Object.assign(new Error('duplicate key value violates unique constraint'), {
        name: 'PostgresError',
        code: '23505',
        constraint_name: 'mod_themes_version_name',
        detail: 'Key (name)=(night) already exists.',
      })
      const sandboxError = new Error('Failed query: insert into "mod_themes"', { cause: postgres })
      const { lines } = await run([entry()], fakes({ sandboxError }))

      expect(lines).toEqual([
        'refused skins: Failed query: insert into "mod_themes"',
        '  cause: PostgresError | 23505 | mod_themes_version_name | Key (name)=(night) already exists. | duplicate key value violates unique constraint',
      ])
    })

    it('stops following a cause chain after five causes', async () => {
      const sandboxError = new Error('outer')
      sandboxError.cause = sandboxError
      const { lines } = await run([entry()], fakes({ sandboxError }))

      expect(lines).toEqual([
        'refused skins: outer',
        '  cause: Error | outer',
        '  cause: Error | outer',
        '  cause: Error | outer',
        '  cause: Error | outer',
        '  cause: Error | outer',
      ])
    })

    it('truncates a long error message', async () => {
      const sandboxError = new Error(`tar: ${'x'.repeat(10_000)}`)
      const { lines } = await run([entry()], fakes({ sandboxError }))

      expect(lines[0]?.length).toBeLessThanOrEqual(500)
      expect(lines[0]).toMatch(/^refused skins: tar: x+… \(\d+ more characters\)$/)
    })
  })

  // Each limit is tested in test/mods/plugin-facts.test.ts; this checks a refusal writes nothing.
  it('refuses plugin facts past the stored limits and writes nothing', async () => {
    const deps = fakes({ manifest: { name: 'skins', description: 'd'.repeat(1001) } })

    const { exitCode, output } = await run([entry()], deps)

    expect(exitCode).toBe(1)
    expect(output).toMatch(/^refused skins: /)
    expect(output).toMatch(/description.*1000/)
    expect(await allMods()).toEqual([])
    expect(await allVersions()).toEqual([])
  })
})
