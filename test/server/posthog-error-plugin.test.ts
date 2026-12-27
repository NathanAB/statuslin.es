import { H3 } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isClientDisconnect } from '@/server/client-disconnect'

const captureServerException = vi.hoisted(() => vi.fn())

vi.mock('@/lib/posthog-server', () => ({ captureServerException }))
vi.mock('nitro', () => ({
  definePlugin: (plugin: unknown) => plugin,
}))

type ErrorHook = (error: Error, context: Record<string, unknown>) => void

const plugin = (await import('@/server/posthog-error-plugin')).default as unknown as (app: {
  hooks: { hook: (name: 'error', callback: ErrorHook) => void }
}) => void

/** Runs the plugin and returns the callback it registers for Nitro's `error` hook. */
function registeredErrorHook(): ErrorHook {
  const hook = vi.fn<(name: 'error', callback: ErrorHook) => void>()
  plugin({ hooks: { hook } })
  const [name, callback] = hook.mock.calls[0] ?? []
  if (name !== 'error' || !callback) throw new Error('plugin registered no error hook')
  return callback
}

afterEach(() => {
  vi.restoreAllMocks()
  captureServerException.mockClear()
})

describe('PostHog Nitro error plugin', () => {
  it('reports an unhandled request while H3 preserves its generated 500 response', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const reportError = registeredErrorHook()
    const fatalError = new Error('fatal SSR render')
    const app = new H3({
      onError(error, event) {
        reportError(error, { event })
      },
    })
    app.on('GET', '/fatal', () => {
      throw fatalError
    })

    const response = await app.request('https://statuslin.es/fatal')

    expect(response.status).toBe(500)
    expect(captureServerException).toHaveBeenCalledWith(
      expect.objectContaining({ status: 500, cause: fatalError }),
      {
        source: 'ssr',
        properties: {
          path: '/fatal',
          method: 'GET',
        },
      },
    )
  })

  it('drops the 400 H3 answers a malformed URL with instead of forwarding it to PostHog', async () => {
    const reportError = registeredErrorHook()
    const app = new H3({
      onError(error, event) {
        reportError(error, { event })
      },
    })
    app.use(() => 'ok')

    // A scanner probe seen in production: %c0 is not valid UTF-8, so the path can't be decoded.
    const response = await app.request('https://statuslin.es/%c0')

    expect(response.status).toBe(400)
    expect(captureServerException).not.toHaveBeenCalled()
  })

  it('drops a client disconnect instead of forwarding it to PostHog', () => {
    const reportError = registeredErrorHook()
    // srvx raises this when the browser closes the tab mid-request (e.g. a posthog-js flush).
    const aborted = Object.assign(new Error('aborted'), { name: 'HTTPError' })

    reportError(aborted, {
      event: { req: { url: 'https://statuslin.es/ingest/i/v0/e/', method: 'POST' } },
    })

    expect(captureServerException).not.toHaveBeenCalled()
  })
})

describe('isClientDisconnect', () => {
  it('matches the srvx aborted error a tab-close raises', () => {
    expect(isClientDisconnect(Object.assign(new Error('aborted'), { name: 'HTTPError' }))).toBe(
      true,
    )
  })

  it('matches socket resets and broken pipes by error code', () => {
    expect(
      isClientDisconnect(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })),
    ).toBe(true)
    expect(isClientDisconnect(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toBe(
      true,
    )
  })

  it('matches an AbortError by name', () => {
    expect(
      isClientDisconnect(
        Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
      ),
    ).toBe(true)
  })

  it('finds a disconnect wrapped in an error cause', () => {
    const wrapper = new Error('Request failed', {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    })
    expect(isClientDisconnect(wrapper)).toBe(true)
  })

  it('lets a genuine server error through', () => {
    expect(isClientDisconnect(new Error('fatal SSR render'))).toBe(false)
    expect(isClientDisconnect(Object.assign(new Error('nope'), { name: 'HTTPError' }))).toBe(false)
    expect(isClientDisconnect(null)).toBe(false)
  })
})
