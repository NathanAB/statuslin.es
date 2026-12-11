// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardRow } from '@/review/queue'

// AppHeader (inside PageShell) needs the auth client and a router <Link>; stub both so the
// dashboard renders in isolation. We only assert on the header's user, not navigation.
vi.mock('@/lib/auth-client', () => ({ authClient: { signOut: vi.fn() } }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ invalidate: vi.fn() }),
}))

const { DashboardView } = await import('@/review/dashboard-views')

function pendingRow(): DashboardRow {
  return {
    config: {
      id: 'c1',
      slug: 'pending-line',
      status: 'draft',
      authorId: 'u1',
      author: { name: 'Ada', username: 'ada', image: null },
      copyCount: 0,
      createdAt: new Date('2026-07-27T12:00:00Z'),
    },
    version: {
      id: 'v1',
      versionNumber: 1,
      title: 'Pending line',
      description: '',
      interpreter: 'bash',
      source: 'echo hi',
      contentSha256: 'abc123',
      status: 'pending',
      createdAt: new Date('2026-07-27T12:00:00Z'),
      networkHosts: [],
      readsClaudeToken: false,
      rejectionReason: null,
    },
    renderJob: {
      status: 'done',
      attempts: 1,
      error: null,
      createdAt: new Date('2026-07-27T12:00:00Z'),
      finishedAt: new Date('2026-07-27T12:01:00Z'),
    },
    previews: [],
  }
}

describe('DashboardView', () => {
  it('shows the signed-in admin in the header, not a sign-in button', () => {
    render(
      <DashboardView
        data={{
          rows: [],
          mods: [],
          curated: [],
          user: { name: 'Ada Lovelace', username: 'ada', image: null, role: 'admin' },
        }}
      />,
    )
    expect(screen.getByText('@ada')).toBeTruthy()
    expect(screen.queryByText(/sign in/i)).toBeNull()
  })

  it('shows the access notice and a sign-in button on the forbidden view', () => {
    render(<DashboardView data={{ forbidden: true }} />)
    expect(screen.getByText("You don't have access to this page.")).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Sign in with GitHub' }).length).toBeGreaterThan(0)
  })

  it('renders a sign-in prompt for signed-out visitors', () => {
    render(<DashboardView data={{ signedOut: true }} />)
    expect(screen.queryByText('@ada')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Sign in with GitHub' }).length).toBeGreaterThan(0)
  })

  it('renders pending status line submissions with their status summary', () => {
    render(
      <DashboardView
        data={{
          rows: [pendingRow()],
          mods: [],
          curated: [],
          user: { name: 'Ada Lovelace', username: 'ada', image: null, role: 'admin' },
        }}
      />,
    )

    expect(screen.getByText('Pending line')).toBeTruthy()
    expect(screen.getByText('1 ready')).toBeTruthy()
    expect(screen.queryByText('No submissions in flight.')).toBeNull()
  })
})
