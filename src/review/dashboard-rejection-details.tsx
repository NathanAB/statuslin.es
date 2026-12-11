import type { DashboardRow } from '@/review/queue'
import { AnalyticsPrivate } from '@/ui/analytics-private'
import { Stack } from '@/ui/layout'
import { Notice } from '@/ui/notice'
import { Text, TextLink } from '@/ui/text'

type DecidedVersion = Pick<DashboardRow['version'], 'id' | 'status' | 'rejectionReason'>

export function RejectionDetails({
  version,
  slug,
  showActions,
}: {
  version: DecidedVersion
  slug: string
  showActions: boolean
}) {
  if (version.status !== 'rejected') return null
  return (
    <>
      {version.rejectionReason ? (
        <AnalyticsPrivate>
          <Stack gap={1}>
            <Text size="sm">Reviewer reason</Text>
            <Notice tone="error">{version.rejectionReason}</Notice>
          </Stack>
        </AnalyticsPrivate>
      ) : null}
      {!showActions ? (
        <TextLink to="/submit" search={{ resubmit: slug }}>
          Fix and resubmit
        </TextLink>
      ) : null}
    </>
  )
}
