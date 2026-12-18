import type * as React from 'react'
import { WhatItDoes, type WhatItDoesContent } from '@/gallery/what-it-does'
import { AsideLayout } from '@/ui/aside-layout'
import { Stack } from '@/ui/layout'
import { PageSection } from '@/ui/page-section'
import { RuledSections } from '@/ui/ruled-sections'

/**
 * The section order every status line and mod page shares, so the two can't drift: the header and
 * install button with what to know before installing beside them, then preview, a plugin's themes,
 * "What it does", a mod's FAQ, a status line's source, then related. Each section is its heading on
 * the page, not a card, set apart from the one before it by a rule.
 * `notice` and `badge` sit above it all for the submitter alone (the status line owner's update
 * strip, and the highlighted README badge callout); everyone else sees neither.
 */
export function DetailPageLayout({
  notice,
  badge,
  header,
  install,
  beforeInstall,
  preview,
  themes,
  whatItDoes,
  faq,
  source,
  related,
}: {
  notice?: React.ReactNode
  /** Highlighted README badge callout (ReadmeBadgeSection): shown only to the submitter, at top. */
  badge?: React.ReactNode
  header: React.ReactNode
  install: React.ReactNode
  /** What to know before installing (InstallFacts): beside the header and button on wide screens. */
  beforeInstall: React.ReactNode
  /** Left out for a plugin that only carries themes, whose own preview would show nothing. */
  preview?: React.ReactNode
  /** A plugin's themes, one card each. */
  themes?: React.ReactNode
  whatItDoes: WhatItDoesContent
  /** A mod's reviewed questions (FaqSection). A status line page has none. */
  faq?: React.ReactNode
  /** A status line's script. A mod page has no Source section. */
  source?: React.ReactNode
  related?: React.ReactNode
}) {
  return (
    <Stack gap={6}>
      {notice}
      {badge}
      <RuledSections>
        <AsideLayout aside={beforeInstall}>
          {header}
          {install}
        </AsideLayout>
        {preview && <PageSection title="Preview">{preview}</PageSection>}
        {themes && <PageSection title="Themes">{themes}</PageSection>}
        <WhatItDoes {...whatItDoes} />
        {faq}
        {source && <PageSection title="Source">{source}</PageSection>}
        {related}
      </RuledSections>
    </Stack>
  )
}
