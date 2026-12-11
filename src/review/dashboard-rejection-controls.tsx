import { useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  approveVersionFn,
  type EmailDeliveryResult,
  REJECTION_REASON_MAX,
  rejectVersionFn,
} from '@/review/decide'
import { Button } from '@/ui/button'
import { Label } from '@/ui/label'
import { Row, Stack } from '@/ui/layout'
import { Textarea } from '@/ui/textarea'

function showDecisionToast(decision: 'approved' | 'rejected', delivery: EmailDeliveryResult) {
  const prefix = decision === 'approved' ? 'Approved and published' : 'Rejected'
  if (delivery === 'sent') {
    toast.success(`${prefix}, and emailed the author.`)
  } else if (delivery === 'unavailable') {
    toast.error(`${prefix}. The author has no verified email.`)
  } else {
    toast.error(`${prefix}. Email delivery failed.`)
  }
}

export function ReviewDecisionControls({ versionId }: { versionId: string }) {
  const router = useRouter()
  const [pending, setPending] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const trimmedReason = reason.trim()
  const reasonId = `rejection-reason-${versionId}`
  const rejectButtonId = `reject-version-${versionId}`
  const restoreRejectFocus = useRef(false)

  useEffect(() => {
    if (rejecting) {
      document.getElementById(reasonId)?.focus()
    } else if (restoreRejectFocus.current) {
      restoreRejectFocus.current = false
      document.getElementById(rejectButtonId)?.focus()
    }
  }, [reasonId, rejectButtonId, rejecting])

  async function approve() {
    if (pending) return
    setPending(true)
    try {
      const result = await approveVersionFn({ data: { versionId } })
      showDecisionToast('approved', result.delivery)
      await router.invalidate()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not approve.')
    } finally {
      setPending(false)
    }
  }

  async function reject() {
    if (pending || !trimmedReason || trimmedReason.length > REJECTION_REASON_MAX) return
    setPending(true)
    try {
      const result = await rejectVersionFn({ data: { versionId, reason: trimmedReason } })
      showDecisionToast('rejected', result.delivery)
      setRejecting(false)
      await router.invalidate()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reject.')
    } finally {
      setPending(false)
    }
  }

  if (!rejecting) {
    return (
      <Row gap={2}>
        <Button type="button" onClick={approve} disabled={pending}>
          Approve
        </Button>
        <Button
          id={rejectButtonId}
          type="button"
          variant="destructive"
          onClick={() => setRejecting(true)}
          disabled={pending}
        >
          Reject
        </Button>
      </Row>
    )
  }

  return (
    <Stack gap={2}>
      <Label htmlFor={reasonId}>Reason for rejection</Label>
      <Textarea
        id={reasonId}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={REJECTION_REASON_MAX}
        required
      />
      <Row gap={2}>
        <Button
          type="button"
          variant="destructive"
          onClick={reject}
          disabled={
            pending || trimmedReason.length === 0 || trimmedReason.length > REJECTION_REASON_MAX
          }
        >
          {pending ? 'Rejecting…' : 'Reject and email author'}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            restoreRejectFocus.current = true
            setRejecting(false)
          }}
          disabled={pending}
        >
          Cancel
        </Button>
      </Row>
    </Stack>
  )
}
