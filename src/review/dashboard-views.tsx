import { CuratedThemeCard } from '@/review/curated-theme-card'
import type { CuratedThemeRow } from '@/review/curated-theme-queue'
import { StatusSummary, SubmissionCard } from '@/review/dashboard-card'
import type { ModReviewRow } from '@/review/mod-queue'
import { ModReviewCard } from '@/review/mod-review-card'
import { MyModCard } from '@/review/my-mod-card'
import type { MyModRow, MySubmissionRow } from '@/review/my-submissions'
import type { DashboardRow, DashboardUser } from '@/review/queue'
import { Stack } from '@/ui/layout'
import { CenteredShell, PageShell } from '@/ui/shell'
import { SignInPrompt } from '@/ui/sign-in-prompt'
import { Heading, Text } from '@/ui/text'

export type DashboardData =
  | { rows: DashboardRow[]; mods: ModReviewRow[]; curated: CuratedThemeRow[]; user: DashboardUser }
  | { forbidden: true }
  | { signedOut: true }

export function DashboardView({ data }: { data: DashboardData }) {
  if ('signedOut' in data) {
    return <SignInPrompt title="Sign in to access the dashboard" />
  }
  if ('forbidden' in data) {
    return (
      <CenteredShell user={null}>
        <Heading level={1}>Admin dashboard</Heading>
        <Text muted size="sm">
          You don't have access to this page.
        </Text>
      </CenteredShell>
    )
  }

  const { rows, mods, curated, user } = data
  return (
    <PageShell user={user}>
      <Stack gap={6}>
        <Heading level={1}>Admin dashboard</Heading>
        {rows.length === 0 && mods.length === 0 && curated.length === 0 ? (
          <Text muted size="sm">
            No submissions in flight.
          </Text>
        ) : (
          <>
            {rows.length > 0 ? (
              <>
                <StatusSummary rows={rows} />
                <Stack gap={4}>
                  {rows.map((row) => (
                    <SubmissionCard key={row.version.id} row={row} />
                  ))}
                </Stack>
              </>
            ) : null}
            {mods.length > 0 ? (
              <Stack gap={4}>
                <Heading level={2}>Mods</Heading>
                {mods.map((row) => (
                  <ModReviewCard key={row.version.id} row={row} />
                ))}
              </Stack>
            ) : null}
            {curated.length > 0 ? (
              <Stack gap={4}>
                <Stack gap={1}>
                  <Heading level={2}>Curated theme plugins</Heading>
                  <Text muted size="sm">
                    Curated plugins whose next version carries themes. Read each theme before you
                    publish it from the CLI.
                  </Text>
                </Stack>
                {curated.map((row) => (
                  <CuratedThemeCard key={row.version.id} row={row} />
                ))}
              </Stack>
            ) : null}
          </>
        )}
      </Stack>
    </PageShell>
  )
}

export function MySubmissionsView({
  rows,
  mods,
  user,
}: {
  rows: MySubmissionRow[]
  mods: MyModRow[]
  user: DashboardUser
}) {
  return (
    <PageShell user={user}>
      <Stack gap={6}>
        <Heading level={1}>My submissions</Heading>
        {rows.length === 0 && mods.length === 0 ? (
          <Text muted size="sm">
            You haven't submitted anything yet.
          </Text>
        ) : (
          <Stack gap={4}>
            {rows.map((row) => {
              const published = row.config.status === 'published'
              return (
                <SubmissionCard
                  key={row.version.id}
                  row={row}
                  showActions={false}
                  statusMode="review"
                  detailSlug={published ? row.config.slug : undefined}
                  updateDetails={
                    published ? { slug: row.config.slug, update: row.update } : undefined
                  }
                />
              )
            })}
            {mods.map((row) => (
              <MyModCard key={row.mod.id} row={row} />
            ))}
          </Stack>
        )}
      </Stack>
    </PageShell>
  )
}
