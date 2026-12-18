// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GalleryItem } from '@/gallery/gallery-items'
import { faqPageJsonLd } from '@/lib/json-ld'
import { HOME_TITLE_BASE, MOD_NOT_FOUND_TITLE } from '@/lib/page-title'
import { MOD_INSTALL_MIN_VERSION, modInstallPrompt } from '@/mods/install'
import { modMetaDescription, modPageTitle } from '@/mods/page-meta'
import type { ModDetail } from '@/mods/queries'

const recordModCopyFn = vi.hoisted(() => vi.fn())
vi.mock('@/mods/functions', () => ({ recordModCopyFn, getModDetailFn: vi.fn() }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast }))
const capture = vi.hoisted(() => vi.fn())
// One client across renders, as the real hook returns.
const posthog = vi.hoisted(() => ({
  capture,
  get_distinct_id: () => 'did-test',
  get_session_id: () => 'sid-test',
}))
vi.mock('@posthog/react', () => ({ usePostHog: () => posthog }))
vi.mock('@/ui/shell', () => ({
  PageShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    Link: ({
      to,
      params,
      search,
      children,
      onClick,
    }: {
      to: string
      params?: Record<string, string>
      search?: Record<string, string>
      children: ReactNode
      onClick?: () => void
    }) => {
      const path = params ? to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? '') : to
      return (
        <a href={search ? `${path}?${new URLSearchParams(search)}` : path} onClick={onClick}>
          {children}
        </a>
      )
    },
  }
})

const { Route: ModRoute } = await import('@/routes/mods.$slug')

const ORIGIN = 'https://site.example.test'
const PROMPT_BUTTON = 'Copy install prompt for File Tree'
const SHA = '0123456789abcdef0123456789abcdef01234567'

const MOD: ModDetail = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'filetree',
  pluginName: 'filetree',
  title: 'File Tree',
  description: 'A file tree pane.',
  authorGithub: 'octocat',
  repoUrl: 'https://github.com/octocat/mods',
  path: 'plugins/filetree',
  commitSha: SHA,
  license: 'MIT',
  footprint: {
    events: ['ui.render{component=Pane, requestId=filetree}', 'command.run{command=filetree}'],
    calls: ['$.fs.read', '$.ui.toast', '$.warp.drive'],
  },
  preview: [{ text: 'src/\n  app.ts' }],
  desktop: null,
  generatedContent: null,
  copyCount: 0,
  tags: [],
  updatedAt: '2026-09-30',
  recordedWith: '2.1.0',
  reviewedAt: null,
  themeOnly: false,
  themeCounts: { desktop: 0, terminal: 0 },
  terminalHookError: false,
}

const COPY: NonNullable<ModDetail['generatedContent']> = {
  summary: 'A file tree of the current folder in a pane.',
  howItWorks: ['Run `/filetree` to open it', 'Folders open on click'],
  goodToKnow: [],
  details: { showsUp: 'A file tree pane on the right' },
}

const SEARCH_COPY: NonNullable<ModDetail['generatedContent']> = {
  ...COPY,
  headline: 'Browse your project in a pane',
  faq: [
    {
      question: 'Does it work outside a git repo?',
      answer: 'Yes, it lists the current folder.',
    },
    { question: 'How do I open it?', answer: 'Run `/filetree` in a session.' },
  ],
}

const RELATED: GalleryItem[] = [
  {
    kind: 'mod',
    card: {
      modId: '22222222-2222-4222-8222-222222222222',
      slug: 'meter',
      title: 'Meter',
      description: 'A cost meter.',
      authorGithub: 'octocat',
      copyCount: 2,
      tags: [],
      preview: [{ text: 'meter' }],
      desktopShot: null,
      cardSurface: null,
    },
  },
  {
    kind: 'status-line',
    card: {
      configId: '33333333-3333-4333-8333-333333333333',
      slug: 'cost-bar',
      title: 'Cost Bar',
      description: 'Session cost.',
      interpreter: 'bash',
      copyCount: 5,
      author: null,
      preview: [{ text: '$1.20' }],
      networkHosts: [],
      readsClaudeToken: false,
      tags: [],
    },
  },
]

function renderPage(
  mod: Partial<ModDetail> & { related?: GalleryItem[] } = {},
  viewerIsAuthor = false,
) {
  vi.spyOn(ModRoute, 'useLoaderData').mockReturnValue({
    mod: { ...MOD, related: [], themes: [], ...mod },
    user: null,
    viewerIsAuthor,
    origin: ORIGIN,
  })
  const Page = ModRoute.options.component
  return render(Page ? <Page /> : null)
}

const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  recordModCopyFn.mockResolvedValue(4)
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('mod page head', () => {
  function head(mod: ModDetail | undefined) {
    const loaderData = mod ? { mod, user: null, origin: ORIGIN } : undefined
    return ModRoute.options.head?.({ loaderData } as never) as {
      meta: Array<Record<string, string>>
      scripts?: Array<{ type: string; children: string }>
    }
  }

  const jsonLd = (mod: ModDetail) =>
    (head(mod).scripts ?? []).map(
      (script) => JSON.parse(script.children) as Record<string, unknown>,
    )

  it('emits the mod as source code and its breadcrumb as JSON-LD on the site origin', () => {
    const nodes = jsonLd(MOD)

    expect(nodes.map((node) => node['@type'])).toEqual(['SoftwareSourceCode', 'BreadcrumbList'])
    expect(nodes[0]).toMatchObject({
      url: `${ORIGIN}/mods/filetree`,
      codeRepository: `https://github.com/octocat/mods/tree/${SHA}/plugins/filetree`,
    })
    expect(JSON.stringify(nodes[1])).toContain(`"item":"${ORIGIN}/mods"`)
  })

  it('adds no FAQPage when the page copy has no FAQ, or an empty one', () => {
    for (const copy of [COPY, { ...SEARCH_COPY, faq: [] }]) {
      expect(jsonLd({ ...MOD, generatedContent: copy }).map((node) => node['@type'])).toEqual([
        'SoftwareSourceCode',
        'BreadcrumbList',
      ])
    }
  })

  it('emits the FAQ the page shows as a FAQPage', () => {
    const nodes = jsonLd({ ...MOD, generatedContent: SEARCH_COPY })

    expect(nodes.map((node) => node['@type'])).toEqual([
      'SoftwareSourceCode',
      'BreadcrumbList',
      'FAQPage',
    ])
    expect(nodes[2]).toEqual(faqPageJsonLd(SEARCH_COPY.faq ?? []))
  })

  it('titles and shares the mod by the problem its headline names', () => {
    const meta = head({ ...MOD, generatedContent: SEARCH_COPY }).meta
    const expected = modPageTitle(MOD.title, SEARCH_COPY.headline)

    expect(meta[0]).toEqual({ title: expected })
    expect(meta.find((m) => m.property === 'og:title')?.content).toBe(expected)
  })

  it('titles and describes the mod through the page-title helpers', () => {
    const long = { ...MOD, description: `A file tree pane ${'with details '.repeat(20)}` }

    expect(head(long).meta.slice(0, 2)).toEqual([
      { title: modPageTitle(MOD.title) },
      {
        name: 'description',
        content: modMetaDescription({
          title: MOD.title,
          description: long.description,
          copy: null,
        }),
      },
    ])
  })

  it('titles, describes and shares a Desktop theme plugin as a Claude Desktop theme', () => {
    const meta = head({
      ...MOD,
      title: 'Nord Look',
      description: '',
      themeCounts: { desktop: 1, terminal: 0 },
    }).meta
    const og = (property: string) => meta.find((m) => m.property === property)?.content
    const title = 'Nord Look — Claude Desktop Theme | statuslin.es'
    const description =
      'A reviewed Claude Desktop theme. See its preview, then install it with one copied prompt.'

    expect(meta.slice(0, 2)).toEqual([{ title }, { name: 'description', content: description }])
    expect(og('og:title')).toBe(title)
    expect(og('og:description')).toBe(description)
  })

  it('shares the mod under its own url, title and description, not the home page', () => {
    const meta = head(MOD).meta
    const og = (property: string) => meta.find((m) => m.property === property)?.content

    expect(og('og:url')).toBe(`${ORIGIN}/mods/filetree`)
    expect(og('og:title')).toBe(modPageTitle(MOD.title))
    expect(og('og:title')).not.toBe(HOME_TITLE_BASE)
    expect(og('og:description')).toBe(
      modMetaDescription({ title: MOD.title, description: MOD.description, copy: null }),
    )
    expect(og('og:image')).toBe(`${ORIGIN}/og/mods/filetree.png`)
  })

  const description = (mod: ModDetail) =>
    head(mod).meta.find((m) => m.name === 'description')?.content

  it('describes the mod by name for Claude Code, then its page summary, whenever it has one', () => {
    const long = 'A file tree of the current folder, in a pane beside the chat.'
    const expected = `File Tree for Claude Code: ${COPY.summary}`
    expect(description({ ...MOD, generatedContent: COPY })).toBe(expected)
    expect(description({ ...MOD, description: '', generatedContent: COPY })).toBe(expected)
    expect(description({ ...MOD, description: long, generatedContent: COPY })).toBe(expected)
  })

  it('drops code marks from the summary and shares the same text in og:description', () => {
    const copy = { ...COPY, summary: 'Run `/burn` to see the session cost in a pane.' }
    const meta = head({ ...MOD, generatedContent: copy }).meta
    const expected = 'File Tree for Claude Code: Run /burn to see the session cost in a pane.'
    expect(meta.find((m) => m.name === 'description')?.content).toBe(expected)
    expect(meta.find((m) => m.property === 'og:description')?.content).toBe(expected)
  })

  it('titles a missing mod as not found', () => {
    expect(head(undefined).meta).toEqual([{ title: MOD_NOT_FOUND_TITLE }])
  })

  // A theme plugin's page repeats what /themes and its palette pages show, so it stays out of
  // Google's index while crawlers follow its links.
  it('keeps a theme plugin out of the index, and a reviewed mod in it', () => {
    const themePlugin = { ...MOD, themeOnly: true, themeCounts: { desktop: 0, terminal: 2 } }

    expect(head(themePlugin).meta).toContainEqual({ name: 'robots', content: 'noindex, follow' })
    expect(head(MOD).meta.filter((m) => m.name === 'robots')).toEqual([])
  })
})

const SHOT = {
  kind: 'shot' as const,
  shot: { src: '/mod-previews/v1/desktop.png?r=1', width: 790, height: 520 },
  card: { src: '/mod-previews/v1/desktop.png?r=1&image=card', width: 790, height: 52 },
}

/** The card holding the section whose h2 is `title`. */
function section(title: string) {
  const heading = screen.getByRole('heading', { level: 2, name: title })
  const card = heading.closest('section')
  if (!(card instanceof HTMLElement)) throw new Error(`no card around ${title}`)
  return within(card)
}

/** The panel's lines in sight, then each fold: its summary, whether it's open, and its lines. */
function panelLines(panel: HTMLElement) {
  const text = (line: Element) => line.textContent
  return {
    shown: [...panel.querySelectorAll('li')].filter((line) => !line.closest('details')).map(text),
    folded: [...panel.querySelectorAll('details')].map((fold) => [
      fold.querySelector('summary')?.textContent,
      fold.open,
      [...fold.querySelectorAll('li')].map(text),
    ]),
  }
}

describe('mod page', () => {
  // A mod can hook tool calls and prompts: that sits beside the install button in plain words,
  // from the footprint, for every mod, not only in the AI-written copy further down.
  it('says what the mod can do right after the install button, its plain powers folded', () => {
    renderPage()

    const panel = screen.getByRole('region', { name: 'What this mod can do' })
    expect(panelLines(panel)).toEqual({
      shown: [
        `Reviewed at commit ${SHA.slice(0, 7)}`,
        "Also uses $.warp.drive, which this page doesn't describe yet",
      ],
      folded: [['2 more things it can do', false, ['Reads files', 'Adds the /filetree command']]],
    })
    expect(
      within(panel)
        .getByRole('link', { name: /Are mods safe\?/ })
        .getAttribute('href'),
    ).toBe('/guide/are-claude-code-mods-safe')
  })

  // Sixteen lines at once was too much: the risks stay in sight, and what can wait opens on a click.
  it('keeps the risks in sight and folds the plain powers and the notes until opened', () => {
    renderPage({
      footprint: { events: ['tool.call', 'command.run{command=filetree}'], calls: ['$.fs.read'] },
      generatedContent: { ...COPY, goodToKnow: ['Needs `git` on your PATH', 'Works offline'] },
    })

    const panel = screen.getByRole('region', { name: 'What this mod can do' })
    expect(panelLines(panel)).toEqual({
      shown: [
        `Reviewed at commit ${SHA.slice(0, 7)}`,
        'Sees each tool call before it runs and can block or change it',
      ],
      folded: [
        ['2 more things it can do', false, ['Reads files', 'Adds the /filetree command']],
        ['Good to know (2)', false, ['Needs git on your PATH', 'Works offline']],
      ],
    })
    fireEvent.click(within(panel).getByText('Good to know (2)'))
    expect(panelLines(panel).folded.map(([summary, open]) => [summary, open])).toEqual([
      ['2 more things it can do', false],
      ['Good to know (2)', true],
    ])
  })

  it('folds nothing when every power is a risk and there are no notes', () => {
    renderPage({ footprint: { events: ['tool.call'], calls: [] } })

    const panel = screen.getByRole('region', { name: 'What this mod can do' })
    expect(panelLines(panel).folded).toEqual([])
  })

  // One mod's page is about that mod: the whole-marketplace command was clutter here, so it lives
  // on /mods and /resources, where a visitor browses many at once.
  it('leaves the whole-marketplace command to /mods and /resources', () => {
    renderPage()

    expect(screen.queryByText(/plugin marketplace add/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy marketplace command' })).toBeNull()
  })

  // Nested boxes read as clutter: no section is a card, so only the rows themselves are surfaces.
  it('puts none of its sections in a card', () => {
    const { container } = renderPage()
    expect(container.querySelector('[data-slot="card"]')).toBeNull()
  })

  it('breadcrumbs home › Mods › the mod, linking Mods to the mods page', () => {
    renderPage()

    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(nav.textContent).toBe('statuslin.es›Mods›File Tree')
    expect(within(nav).getByRole('link', { name: 'Mods' }).getAttribute('href')).toBe('/mods')
  })

  it('runs header, install, preview, then what it does, like a status line page', () => {
    renderPage({ generatedContent: COPY })

    const order = [
      screen.getByRole('heading', { level: 1, name: 'File Tree' }),
      screen.getByRole('button', { name: PROMPT_BUTTON }),
      screen.getByRole('heading', { level: 2, name: 'Preview' }),
      screen.getByRole('heading', { level: 2, name: 'What it does' }),
    ]
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'What this mod can do',
      'Preview',
      'What it does',
    ])
    for (let i = 1; i < order.length; i++) {
      const earlier = order[i - 1] as Node
      expect(
        earlier.compareDocumentPosition(order[i] as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    }
  })

  it("leads the header with the page summary and shows the author's words lower, labeled", () => {
    renderPage({ generatedContent: COPY })

    const summary = screen.getByText(COPY.summary)
    const button = screen.getByRole('button', { name: PROMPT_BUTTON })
    expect(summary.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const what = section('What it does')
    expect(what.queryByText(COPY.summary)).toBeNull()
    const label = what.getByRole('heading', { level: 3, name: "In the author's words" })
    const authorWords = what.getByText(MOD.description)
    expect(
      label.compareDocumentPosition(authorWords) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getAllByText(MOD.description)).toHaveLength(1)
  })

  it("leads the header with the author's description when the mod has no page copy", () => {
    renderPage()

    const authorWords = screen.getByText(MOD.description)
    const button = screen.getByRole('button', { name: PROMPT_BUTTON })
    expect(
      authorWords.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.queryByRole('heading', { name: "In the author's words" })).toBeNull()
  })

  it('shows the byline facts cleanly without middots that wrap as orphans on mobile', () => {
    renderPage()

    expect(screen.queryByText('·')).toBeNull()
    expect(screen.getByText(/source at/)).toBeTruthy()
    expect(screen.getByText('MIT license')).toBeTruthy()
  })

  it('credits the author with their GitHub avatar', () => {
    renderPage()

    expect(
      document.querySelector('img[src="https://avatars.githubusercontent.com/octocat?s=40"]'),
    ).toBeTruthy()
  })

  it('renders the labelled terminal preview, rows and all, and no Desktop slot without a result', () => {
    renderPage()

    const preview = section('Preview')
    expect(preview.getByText('Terminal')).toBeTruthy()
    expect(preview.getByText(/src\/\s+app\.ts/)).toBeTruthy()
    expect(preview.queryByText('Claude Desktop')).toBeNull()
  })

  it('says so when the mod draws nothing in the terminal', () => {
    renderPage({ preview: [] })

    expect(section('Preview').getByText('Draws nothing in the terminal.')).toBeTruthy()
    expect(screen.queryByText('No preview.')).toBeNull()
  })

  // A Desktop theme mod calls $.theme.set, which the terminal lacks, so Claude Code prints its
  // hook's error there. The page states that fact instead of showing the error as a preview.
  it("states that a mod whose only terminal output is its hook's error draws nothing there", () => {
    renderPage({ preview: [], terminalHookError: true, desktop: SHOT })

    const preview = section('Preview')
    expect(preview.getByText('Terminal')).toBeTruthy()
    expect(
      preview.getByText(
        'Draws nothing in the terminal. Claude Code prints a one-line error there when a session starts.',
      ),
    ).toBeTruthy()
    const what = section('What it does')
    const tile = (label: string) => what.getByText(label).closest('dt')?.nextElementSibling
    expect(tile('Works in')?.textContent).toBe('Claude Desktop')
  })

  it('stacks the Desktop shot under the terminal, whole and at its CSS size', () => {
    renderPage({ desktop: SHOT })

    const preview = section('Preview')
    const terminal = preview.getByText('Terminal')
    const desktop = preview.getByText('Claude Desktop')
    const image = preview.getByRole('img', { name: 'File Tree in Claude Desktop' })
    expect(image.getAttribute('src')).toBe(SHOT.shot.src)
    expect(image.getAttribute('width')).toBe('790')
    expect(image.getAttribute('height')).toBe('520')
    expect(
      terminal.compareDocumentPosition(desktop) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('says so when the mod draws nothing in Claude Desktop', () => {
    renderPage({ desktop: { kind: 'nothing' } })

    const preview = section('Preview')
    expect(preview.getByText('Claude Desktop')).toBeTruthy()
    expect(preview.getByText('Draws nothing in Claude Desktop.')).toBeTruthy()
    expect(preview.queryByRole('img')).toBeNull()
  })

  it('shows only the Desktop shot when the terminal has no result yet', () => {
    renderPage({ preview: null, desktop: SHOT })

    const preview = section('Preview')
    expect(preview.queryByText('Terminal')).toBeNull()
    expect(preview.getByRole('img', { name: 'File Tree in Claude Desktop' })).toBeTruthy()
  })

  it('says there is no preview when neither surface has a result', () => {
    renderPage({ preview: null, desktop: null })

    expect(section('Preview').getByText('No preview.')).toBeTruthy()
  })

  it('shows the mod’s tag chips in the header, like a status line page', () => {
    renderPage({ tags: ['cost'] })

    const title = screen.getByRole('heading', { level: 1, name: 'File Tree' })
    const chip = screen.getByRole('link', { name: 'Cost' })
    expect(title.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      chip.compareDocumentPosition(screen.getByRole('button', { name: PROMPT_BUTTON })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('installs by the mod slug, the marketplace entry name, not the plugin name', async () => {
    renderPage({ slug: 'filetree-ada', pluginName: 'filetree' })

    fireEvent.click(screen.getByRole('button', { name: PROMPT_BUTTON }))

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0]?.[0]).toBe(modInstallPrompt(ORIGIN, 'filetree-ada'))
    expect(writeText.mock.calls[0]?.[0]).toContain('plugin install filetree-ada@statuslines')
  })

  it('copies the install prompt from one primary button, like a status line page', async () => {
    renderPage()

    const button = screen.getByRole('button', { name: PROMPT_BUTTON })
    expect(button.dataset.variant).toBe('default')
    expect(within(button).getByText('Copy install prompt').getAttribute('aria-hidden')).toBeNull()
    fireEvent.click(button)

    await waitFor(() => expect(recordModCopyFn).toHaveBeenCalledTimes(1))
    expect(writeText).toHaveBeenCalledWith(modInstallPrompt(ORIGIN, 'filetree'))
    expect(recordModCopyFn).toHaveBeenCalledWith({
      data: {
        modId: MOD.id,
        kind: 'prompt',
        surface: 'page',
        distinctId: 'did-test',
        sessionId: 'sid-test',
      },
    })
    expect(toast).toHaveBeenCalledWith('Prompt copied', {
      description: `Paste it into Claude Code or Claude Desktop. Mods need Claude Code ${MOD_INSTALL_MIN_VERSION} or later.`,
    })
  })

  it('shows the copy count beside the button and counts a copy, like a status line page', async () => {
    recordModCopyFn.mockResolvedValue(4)
    renderPage({ copyCount: 3 })

    expect(screen.getByText('3 installs')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: PROMPT_BUTTON }))

    expect(await screen.findByText('4 installs')).toBeTruthy()
  })

  // Installs count only through the copy button, so the page shows no command to run by hand.
  it('shows no install commands to run by hand', () => {
    const { container } = renderPage({ slug: 'filetree-ada' })

    expect(screen.queryByText(/run it yourself/i)).toBeNull()
    expect(container.textContent).not.toMatch(/claude plugin/)
  })

  it('shows only the button and its count: no install heading or app links', () => {
    renderPage()

    expect(screen.queryByRole('heading', { name: 'Install' })).toBeNull()
    expect(document.querySelector('a[href^="claude"]')).toBeNull()
  })

  it('names the mod’s jobs under the title, in a fixed job order whatever the tag order', () => {
    renderPage({ tags: ['quota', 'multi-line', 'cost', 'network-access'] })

    const title = screen.getByRole('heading', { level: 1, name: 'File Tree' })
    const subtitle = screen.getByText('A Claude Code mod that shows session cost and usage limits')
    expect(title.compareDocumentPosition(subtitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names one job, or three in a list', () => {
    const { unmount } = renderPage({ tags: ['token-usage'] })
    expect(screen.getByText('A Claude Code mod that shows context window usage')).toBeTruthy()
    unmount()

    renderPage({ tags: ['git', 'weather', 'markets'] })
    expect(
      screen.getByText(
        'A Claude Code mod that shows git state, live weather, and live market prices',
      ),
    ).toBeTruthy()
  })

  it('subtitles the mod with its headline over the job its tags name', () => {
    renderPage({ tags: ['cost'], generatedContent: SEARCH_COPY })

    const title = screen.getByRole('heading', { level: 1, name: 'File Tree' })
    const subtitle = screen.getByText('Browse your project in a pane')
    expect(title.compareDocumentPosition(subtitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText(/A Claude Code mod that shows/)).toBeNull()
  })

  it('shows the reviewed FAQ after what it does, each question with its answer', () => {
    renderPage({ generatedContent: SEARCH_COPY, related: RELATED })

    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'What this mod can do',
      'Preview',
      'What it does',
      'Common questions',
      'More like this',
    ])
    const questions = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(questions).toContain('Does it work outside a git repo?')
    expect(questions).toContain('How do I open it?')
    expect(screen.getByText('Yes, it lists the current folder.')).toBeTruthy()
  })

  it('shows no FAQ when the copy has none, or an empty one', () => {
    for (const copy of [COPY, { ...SEARCH_COPY, faq: [] }]) {
      const { unmount } = renderPage({ generatedContent: copy })
      expect(screen.queryByRole('heading', { name: 'Common questions' })).toBeNull()
      unmount()
    }
  })

  it('shows no subtitle when no tag names a job', () => {
    renderPage({ tags: ['minimal', 'multi-line', 'network-access'] })

    expect(screen.queryByText(/A Claude Code mod that shows/)).toBeNull()
  })

  it('states the reviewed commit and the recording version as tiles', () => {
    renderPage({ reviewedAt: '2026-10-02' })

    const what = section('What it does')
    const tile = (label: string) => what.getByText(label).closest('dt')?.nextElementSibling
    expect(tile('Reviewed commit')?.textContent).toBe('0123456 on Oct 2, 2026')
    expect(tile('Preview recorded with')?.textContent).toBe('Claude Code 2.1.0')
  })

  it('states the footprint’s facts as tiles in What it does', () => {
    renderPage()

    const what = section('What it does')
    const tile = (label: string) => what.getByText(label).closest('dt')?.nextElementSibling
    expect(tile('What you see')?.textContent).toBe('A pane and a toast')
    expect(tile('Works in')?.textContent).toBe('Terminal')
    expect(tile('Slash commands')?.textContent).toBe('/filetree')
    expect(tile('Uses your tokens')?.textContent).toBe('No')
    expect(tile('Changes files')?.textContent).toBe('Nothing')
    expect(tile('Network access')?.textContent).toBe('None')
  })

  it('credits the author with a link to the source at the pinned commit', () => {
    renderPage()

    const link = screen.getByRole('link', { name: '0123456' })
    expect(link.getAttribute('href')).toBe(
      `https://github.com/octocat/mods/tree/${SHA}/plugins/filetree`,
    )
    expect(screen.getByRole('link', { name: /@octocat/ }).getAttribute('href')).toBe(
      'https://github.com/octocat',
    )
    expect(screen.getByText('MIT license')).toBeTruthy()
  })

  it('links a root-level plugin to the repo tree at the commit', () => {
    renderPage({ path: '' })

    expect(screen.getByRole('link', { name: '0123456' }).getAttribute('href')).toBe(
      `https://github.com/octocat/mods/tree/${SHA}`,
    )
  })

  it('renders the steps and tile wording in What it does when the version has page copy', () => {
    renderPage({ generatedContent: COPY })

    const what = section('What it does')
    expect(what.getByRole('heading', { level: 3, name: 'How it works' })).toBeTruthy()
    expect(what.getByText('Folders open on click')).toBeTruthy()
    expect(what.getByText('A file tree pane on the right')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Good to know' })).toBeNull()
  })

  it('still states the facts, with no page copy, when the version has none', () => {
    renderPage()

    expect(section('What it does').getByText('What you see')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'How it works' })).toBeNull()
  })

  it('ends with more like this: related mods, then status lines, each linking to its page', () => {
    renderPage({ generatedContent: COPY, related: RELATED })

    const what = screen.getByRole('heading', { level: 2, name: 'What it does' })
    const more = screen.getByRole('heading', { level: 2, name: 'More like this' })
    expect(what.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const links = section('More like this')
      .getAllByRole('link')
      .filter((link) => ['Meter', 'Cost Bar'].includes(link.textContent ?? ''))
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Meter', '/mods/meter'],
      ['Cost Bar', '/c/cost-bar'],
    ])
  })

  // Related cards describe other pages, so they stay out of this page's search snippet.
  it('keeps more like this out of search snippets', () => {
    renderPage({ related: RELATED })

    const more = screen.getByRole('region', { name: 'More like this' })
    expect(more.hasAttribute('data-nosnippet')).toBe(true)
  })

  it('has no more like this section when nothing shares a tag', () => {
    renderPage({ related: [] })

    expect(screen.queryByRole('heading', { name: 'More like this' })).toBeNull()
  })

  it('says so when there is no license', () => {
    renderPage({ license: null })

    expect(screen.getByText('No license')).toBeTruthy()
  })
})

describe('mod page analytics', () => {
  it('captures the view of the mod page', () => {
    renderPage()

    expect(capture).toHaveBeenCalledWith('mod_detail_viewed', { modId: MOD.id, slug: 'filetree' })
  })

  it('captures a click on the source link at the pinned commit', () => {
    renderPage()

    fireEvent.click(screen.getByRole('link', { name: SHA.slice(0, 7) }))

    expect(capture).toHaveBeenCalledWith('mod_source_clicked', { modId: MOD.id, slug: 'filetree' })
  })

  it('captures the view once, however often the page re-renders', () => {
    const { rerender } = renderPage()
    const Page = ModRoute.options.component
    if (Page) rerender(<Page />)

    const views = capture.mock.calls.filter(([event]) => event === 'mod_detail_viewed')
    expect(views).toHaveLength(1)
  })

  it('captures clicks on more like this as mod-page related cards, by position', () => {
    renderPage({ related: RELATED })

    fireEvent.click(screen.getByRole('link', { name: 'Meter' }))
    fireEvent.click(screen.getByRole('link', { name: 'Cost Bar' }))

    expect(capture).toHaveBeenCalledWith('mod_card_clicked', {
      modId: '22222222-2222-4222-8222-222222222222',
      slug: 'meter',
      surface: 'mod_related',
      position: 1,
    })
    expect(capture).toHaveBeenCalledWith('statusline_card_clicked', {
      configId: '33333333-3333-4333-8333-333333333333',
      slug: 'cost-bar',
      surface: 'mod_related',
      position: 2,
    })
  })
})

describe('mod page README badge', () => {
  const LINK = `${ORIGIN}/mods/filetree?utm_source=readme-badge`
  const BADGE_MARKDOWN = `[![Reviewed on statuslin.es](${ORIGIN}/badge/mods/filetree.svg)](${LINK})`
  const CARD_MARKDOWN = `[![Preview on statuslin.es](${ORIGIN}/og/mods/filetree.png)](${LINK})`

  it('hides the badge section from visitors who did not submit the mod', () => {
    renderPage()

    expect(screen.queryByRole('region', { name: 'Badge for your README' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Badge for your README' })).toBeNull()
  })

  it('highlights the badge at the top for the submitter, with fixed alt text and never the title', () => {
    renderPage({ title: 'Evil ](javascript:x) Title' }, true)

    const region = screen.getByRole('region', { name: 'Badge for your README' })
    expect(region.getAttribute('data-slot')).toBe('callout')
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(
      region.compareDocumentPosition(breadcrumb) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const section = within(region)
    expect(section.getByRole('img', { name: 'Reviewed on statuslin.es' }).getAttribute('src')).toBe(
      `${ORIGIN}/badge/mods/filetree.svg`,
    )
    expect(section.getByText(BADGE_MARKDOWN)).toBeTruthy()
    expect(section.getByText(CARD_MARKDOWN)).toBeTruthy()
  })

  it('shows the preview card its snippet embeds, after the badge and before the card snippet', () => {
    renderPage({}, true)

    const section = within(screen.getByRole('region', { name: 'Badge for your README' }))
    const card = section.getByRole('img', { name: 'Preview on statuslin.es' })
    expect(card.getAttribute('src')).toBe(`${ORIGIN}/og/mods/filetree.png`)
    expect(card.getAttribute('width')).toBe('1200')
    expect(card.getAttribute('height')).toBe('630')
    const follows = (earlier: Node, later: Node) =>
      earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(follows(section.getByText(BADGE_MARKDOWN), card)).toBeTruthy()
    expect(follows(card, section.getByText(CARD_MARKDOWN))).toBeTruthy()
  })

  it.each([
    ['badge', 'Copy badge Markdown', BADGE_MARKDOWN],
    ['card', 'Copy preview card Markdown', CARD_MARKDOWN],
  ])('copies the %s snippet as an event, never as an install', async (snippet, button, text) => {
    renderPage({}, true)

    fireEvent.click(screen.getByRole('button', { name: button }))

    await waitFor(() =>
      expect(capture).toHaveBeenCalledWith('badge_snippet_copied', {
        kind: 'mod',
        slug: 'filetree',
        snippet,
      }),
    )
    expect(writeText).toHaveBeenCalledWith(text)
    expect(recordModCopyFn).not.toHaveBeenCalled()
  })
})

// A theme plugin runs no code, so its page never calls it a mod (GLOSSARY.md): it sits under
// /themes, and its install prompt and toast say how to pick one of its themes.
describe('theme plugin page', () => {
  const PACK = { themeOnly: true, preview: [], footprint: { events: [], calls: [] } }

  it('says what the theme plugin can do, with no link to the mod safety guide', () => {
    renderPage(PACK)

    expect(screen.getByRole('region', { name: 'What this theme plugin can do' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'What this mod can do' })).toBeNull()
    expect(screen.queryByRole('link', { name: /Are mods safe\?/ })).toBeNull()
  })

  it('breadcrumbs home › Themes › the plugin, linking Themes to the themes page', () => {
    renderPage(PACK)

    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(nav.textContent).toBe('statuslin.es›Themes›File Tree')
    expect(within(nav).getByRole('link', { name: 'Themes' }).getAttribute('href')).toBe('/themes')
  })

  it('never subtitles it as a mod from a job tag', () => {
    renderPage({ ...PACK, tags: ['git'] })

    expect(screen.queryByText(/Claude Code mod/)).toBeNull()
  })

  it('copies a prompt that names a theme plugin, and says to pick a theme with /theme and the version it needs', async () => {
    renderPage(PACK)

    fireEvent.click(screen.getByRole('button', { name: PROMPT_BUTTON }))

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prompt = writeText.mock.calls[0]?.[0] ?? ''
    expect(prompt).toMatch(/^Install the filetree theme plugin from site\.example\.test\. /)
    expect(prompt).toContain('plugin install filetree@statuslines')
    expect(prompt).not.toMatch(/\bmod\b/)
    expect(toast).toHaveBeenCalledWith('Prompt copied', {
      description:
        'Paste it into Claude Code or Claude Desktop, then pick a theme with /theme in the terminal. Theme plugins need Claude Code 2.1.118 or later.',
    })
  })

  it('titles, describes, shares and breadcrumbs it as themes in the head', () => {
    const head = ModRoute.options.head?.({
      loaderData: { mod: { ...MOD, ...PACK, description: '' }, user: null, origin: ORIGIN },
    } as never) as {
      meta: Array<Record<string, string>>
      scripts: Array<{ children: string }>
    }
    const { meta, scripts } = head

    expect(meta.slice(0, 2)).toEqual([
      { title: 'File Tree — Claude Code Themes | statuslin.es' },
      {
        name: 'description',
        content:
          "Reviewed Claude Code terminal themes. See each theme's preview, then install them with one copied prompt.",
      },
    ])
    expect(meta.find((m) => m.property === 'og:title')?.content).toBe(
      'File Tree — Claude Code Themes | statuslin.es',
    )
    const crumbs = scripts
      .map((s) => JSON.parse(s.children))
      .find((n) => n['@type'] === 'BreadcrumbList')
    expect(crumbs.itemListElement[1]).toEqual({
      '@type': 'ListItem',
      position: 2,
      name: 'Themes',
      item: `${ORIGIN}/themes`,
    })
  })
})
