import { usePostHog } from '@posthog/react'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { useEffect } from 'react'
import { ReadmeBadgeSection } from '@/badge/readme-badge-section'
import { getViewerIsAuthor } from '@/gallery/authorship'
import { DetailPageLayout } from '@/gallery/detail-page-layout'
import { getSession } from '@/lib/auth-functions'
import { canonicalLink } from '@/lib/canonical'
import { jsonLdScript } from '@/lib/json-ld'
import { MOD_NOT_FOUND_TITLE, MOD_SAFETY_GUIDE_PATH } from '@/lib/page-title'
import { modPath, siteUrl } from '@/lib/site'
import { getModDetailFn } from '@/mods/functions'
import { ModInstallPrompt } from '@/mods/install-prompt'
import { modJsonLd } from '@/mods/json-ld'
import { modFactTiles } from '@/mods/mod-fact-tiles'
import { ModHeader } from '@/mods/mod-header'
import { modInstallFacts } from '@/mods/mod-install-facts'
import { ModPreview } from '@/mods/mod-preview'
import { ModRelated } from '@/mods/mod-related'
import { modMetaDescription, modPageTitle } from '@/mods/page-meta'
import { useRecordModCopy } from '@/mods/use-record-mod-copy'
import { modSocialMeta } from '@/og/meta'
import { PluginThemes } from '@/themes/plugin-themes'
import { FaqSection } from '@/ui/faq-section'
import { InstallFacts } from '@/ui/install-facts'
import { PageShell } from '@/ui/shell'
import { Text, TextLink } from '@/ui/text'

export const Route = createFileRoute('/mods/$slug')({
  loader: async ({ params }) => {
    const mod = await getModDetailFn({ data: { slug: params.slug } })
    if (!mod) throw notFound()
    const [user, viewerIsAuthor] = await Promise.all([
      getSession(),
      getViewerIsAuthor({ data: { kind: 'mod', slug: params.slug } }),
    ])
    return { mod, user, viewerIsAuthor, origin: siteUrl() }
  },
  head: ({ loaderData }) => {
    const mod = loaderData?.mod
    if (!mod) return { meta: [{ title: MOD_NOT_FOUND_TITLE }] }
    return {
      meta: [
        {
          title: modPageTitle(mod.title, mod.generatedContent?.headline, {
            themeOnly: mod.themeOnly,
            themeCounts: mod.themeCounts,
          }),
        },
        {
          name: 'description',
          content: modMetaDescription({
            title: mod.title,
            description: mod.description,
            copy: mod.generatedContent,
            themeOnly: mod.themeOnly,
            themeCounts: mod.themeCounts,
          }),
        },
        // Theme plugin pages share most of their text; searches land on /themes and its palettes.
        ...(mod.themeOnly ? [{ name: 'robots', content: 'noindex, follow' } as const] : []),
        ...modSocialMeta(loaderData.origin, mod),
      ],
      links: [canonicalLink(modPath(mod.slug))],
      scripts: modJsonLd(loaderData.origin, mod).map(jsonLdScript),
    }
  },
  notFoundComponent: () => (
    <PageShell user={null}>
      <Text>Mod not found.</Text>
      <TextLink to="/">Back to gallery</TextLink>
    </PageShell>
  ),
  component: ModPage,
})

function ModPage() {
  const posthog = usePostHog()
  const { mod, user, viewerIsAuthor, origin } = Route.useLoaderData()
  const copyController = useRecordModCopy(mod.id, mod.copyCount)
  const faq = mod.generatedContent?.faq ?? []

  useEffect(() => {
    posthog.capture('mod_detail_viewed', { modId: mod.id, slug: mod.slug })
  }, [posthog, mod.id, mod.slug])

  return (
    <PageShell user={user}>
      <DetailPageLayout
        badge={
          viewerIsAuthor ? (
            <ReadmeBadgeSection kind="mod" slug={mod.slug} origin={origin} />
          ) : undefined
        }
        header={<ModHeader mod={mod} />}
        beforeInstall={
          <InstallFacts
            heading={mod.themeOnly ? 'What this theme plugin can do' : 'What this mod can do'}
            {...modInstallFacts(mod)}
            link={
              mod.themeOnly ? undefined : { label: 'Are mods safe?', to: MOD_SAFETY_GUIDE_PATH }
            }
          />
        }
        install={
          <ModInstallPrompt
            origin={origin}
            slug={mod.slug}
            title={mod.title}
            themeOnly={mod.themeOnly}
            controller={copyController}
          />
        }
        preview={mod.themeOnly ? undefined : <ModPreview mod={mod} />}
        themes={mod.themes.length > 0 ? <PluginThemes themes={mod.themes} /> : undefined}
        whatItDoes={{
          copy: mod.generatedContent,
          tiles: modFactTiles(mod),
          // The header leads with the summary, so the author's own words take its place here.
          authorWords: mod.generatedContent ? mod.description : undefined,
        }}
        faq={faq.length > 0 ? <FaqSection entries={faq} /> : undefined}
        related={<ModRelated items={mod.related} />}
      />
    </PageShell>
  )
}
