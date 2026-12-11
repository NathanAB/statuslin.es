// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardRow } from '@/review/queue'

vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ invalidate: vi.fn() }),
}))

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const approveVersionFn = vi.hoisted(() => vi.fn().mockResolvedValue({ delivery: 'sent' }))
const rejectVersionFn = vi.hoisted(() => vi.fn().mockResolvedValue({ delivery: 'sent' }))
const requeueRenderJobFn = vi.hoisted(() => vi.fn())
const runNetworkPreviewFn = vi.hoisted(() => vi.fn())
const setReadsClaudeTokenFn = vi.hoisted(() => vi.fn())
vi.mock('@/review/decide', () => ({
  approveVersionFn,
  REJECTION_REASON_MAX: 2000,
  rejectVersionFn,
  requeueRenderJobFn,
  runNetworkPreviewFn,
  setReadsClaudeTokenFn,
}))

const { SubmissionCard } = await import('@/review/dashboard-card')

function row(versionStatus = 'pending'): DashboardRow {
  return {
    config: {
      id: 'c1',
      slug: 'my-line',
      status: 'draft',
      authorId: 'u1',
      author: { name: 'Test User', username: 'test', image: null },
      copyCount: 0,
      createdAt: new Date('2026-06-13T12:00:00Z'),
    },
    version: {
      id: 'v1',
      versionNumber: 1,
      title: 'My line',
      description: '',
      interpreter: 'bash',
      source: 'echo hi',
      contentSha256: 'abc123',
      status: versionStatus,
      createdAt: new Date('2026-06-13T12:00:00Z'),
      networkHosts: [],
      readsClaudeToken: false,
      rejectionReason: versionStatus === 'rejected' ? 'Remove the updater.' : null,
    },
    renderJob: {
      status: 'done',
      attempts: 1,
      error: null,
      createdAt: new Date('2026-06-13T12:00:00Z'),
      finishedAt: new Date('2026-06-13T12:01:00Z'),
    },
    previews: [],
  }
}

describe('SubmissionCard rejection actions', () => {
  it('reports approval and email delivery outcomes independently', async () => {
    const first = render(<SubmissionCard row={row()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Approved and published, and emailed the author.'),
    )
    first.unmount()

    approveVersionFn.mockResolvedValueOnce({ delivery: 'failed' })
    const second = render(<SubmissionCard row={row()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Approved and published. Email delivery failed.'),
    )
    second.unmount()

    approveVersionFn.mockResolvedValueOnce({ delivery: 'unavailable' })
    render(<SubmissionCard row={row()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Approved and published. The author has no verified email.',
      ),
    )
  })

  it('requires a reason before rejecting and reports the email delivery outcome', async () => {
    const first = render(<SubmissionCard row={row()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    const confirm = screen.getByRole('button', { name: 'Reject and email author' })
    expect(screen.getByLabelText('Reason for rejection')).toBe(document.activeElement)
    expect((confirm as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('Reason for rejection'), {
      target: { value: 'Remove the updater.' },
    })
    expect((confirm as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(confirm)

    await waitFor(() =>
      expect(rejectVersionFn).toHaveBeenCalledWith({
        data: { versionId: 'v1', reason: 'Remove the updater.' },
      }),
    )
    expect(toast.success).toHaveBeenCalledWith('Rejected, and emailed the author.')
    first.unmount()

    rejectVersionFn.mockResolvedValueOnce({ delivery: 'failed' })
    render(<SubmissionCard row={row()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    fireEvent.change(screen.getByLabelText('Reason for rejection'), {
      target: { value: 'Fix it.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reject and email author' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Rejected. Email delivery failed.'),
    )
  })

  it('restores focus to Reject when the inline form is cancelled', () => {
    render(<SubmissionCard row={row()} />)

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Reject' })).toBe(document.activeElement)
  })

  it.each([
    ['failed', 'Re-queue', 'Re-queued and rendering now.'],
    ['held', 'Run network preview', 'Network preview queued with the declared hosts.'],
  ])('confirms a %s render action with a plain toast', async (status, button, message) => {
    const r = row()
    r.renderJob.status = status
    render(<SubmissionCard row={r} />)
    fireEvent.click(screen.getByRole('button', { name: button }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(message))
  })
})
