import { describe, expect, it, vi } from 'vitest'
import type { RecordingDesktop } from '@/render/mods/desktop/desktop-sandbox'
import { buttonShown, closeSessionDetails, paneShown } from '@/render/mods/desktop/interact'
import { PANE_BORDER_GREY, SESSION_DETAILS_TOGGLE } from '@/render/mods/desktop/screen'

describe('buttonShown', () => {
  it.each([
    { window: 'dark' as const, mean: 0.82, shown: true },
    { window: 'dark' as const, mean: 0.15, shown: false },
    { window: 'light' as const, mean: 0.18, shown: true },
    { window: 'light' as const, mean: 0.97, shown: false },
  ])(
    'reads a probe of grey $mean in a $window window as shown: $shown',
    ({ window, mean, shown }) => {
      expect(buttonShown(window, mean)).toBe(shown)
    },
  )
})

const grey = (mean: number, deviation = 0) => ({ mean, deviation })
const PAGE = 25 / 255

describe('paneShown', () => {
  it('sees an open plugin pane when its border is flat pane-border grey against the page', () => {
    expect(paneShown(grey(PANE_BORDER_GREY), grey(PAGE))).toBe(true)
  })

  it('does not see a pane when chat text crosses that column', () => {
    expect(paneShown(grey(0.103, 0.045), grey(0.1, 0.025))).toBe(false)
  })

  it('does not see a pane in a light window', () => {
    expect(paneShown(grey(0.992, 0.063), grey(0.981, 0.116))).toBe(false)
  })

  it('does not take a flat background of the same grey as the border for a pane', () => {
    expect(paneShown(grey(PANE_BORDER_GREY), grey(PANE_BORDER_GREY))).toBe(false)
  })
})

function fakeDesktop(probeOutput: string, exitCode = 0) {
  const ran: string[] = []
  const desktop: RecordingDesktop = {
    pluginDir: null,
    run: vi.fn(async (command: string) => {
      ran.push(command)
      if (command.includes('%[fx:mean]')) return { exitCode, stdout: probeOutput, stderr: '' }
      return { exitCode: 0, stdout: '', stderr: '' }
    }),
    start: vi.fn(async () => {}),
    readPng: vi.fn(async () => new Uint8Array()),
  }
  return { desktop, ran }
}

describe('closeSessionDetails', () => {
  it('clicks the session details toggle when no plugin pane is open', async () => {
    const { desktop, ran } = fakeDesktop('0.1027 0.0446\n0.0995 0.0251\n')

    await closeSessionDetails(desktop)

    expect(ran).toContainEqual(
      expect.stringContaining(
        `mousemove ${SESSION_DETAILS_TOGGLE.x * 2} ${SESSION_DETAILS_TOGGLE.y * 2} click 1`,
      ),
    )
  })

  it('skips clicking when a plugin pane is already open in place of session details', async () => {
    const { desktop, ran } = fakeDesktop(`${PANE_BORDER_GREY} 0\n${PAGE} 0\n`)

    await closeSessionDetails(desktop)

    expect(ran.some((cmd) => cmd.includes('click 1'))).toBe(false)
  })
})
