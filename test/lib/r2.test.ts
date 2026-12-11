import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  contentAddressedPreviewKey,
  createMemoryPreviewStore,
  createR2PreviewStore,
  legacyPreviewKey,
  previewImageUrl,
} from '@/lib/r2'

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const SAMPLE_SHA = createHash('sha256').update(SAMPLE_PNG).digest('hex')

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('preview image keys and URLs', () => {
  it('builds deterministic content-addressed keys from sha256', () => {
    expect(contentAddressedPreviewKey(SAMPLE_PNG)).toBe(`previews/${SAMPLE_SHA}.png`)
  })

  it('builds deterministic legacy export keys matching migration 0053', () => {
    expect(legacyPreviewKey('config', 'abc')).toBe('previews/legacy/config/abc.png')
    expect(legacyPreviewKey('mod', 'abc', 'card')).toBe('previews/legacy/mod/abc-card.png')
    expect(legacyPreviewKey('theme', 'abc')).toBe('previews/legacy/theme/abc.png')
  })

  it('resolves public URL from R2_PUBLIC_URL when set, and relative path otherwise', () => {
    vi.stubEnv('R2_PUBLIC_URL', 'https://previews.statuslin.es/')
    expect(previewImageUrl('previews/abc.png')).toBe(
      'https://previews.statuslin.es/previews/abc.png',
    )

    vi.stubEnv('R2_PUBLIC_URL', '')
    expect(previewImageUrl('previews/abc.png')).toBe('/previews/abc.png')
  })
})

describe('createMemoryPreviewStore', () => {
  it('stores and retrieves PNGs by content-addressed or explicit key', async () => {
    const store = createMemoryPreviewStore('https://cdn.example.test')

    const key = await store.putPng(SAMPLE_PNG)
    expect(key).toBe(`previews/${SAMPLE_SHA}.png`)
    expect(store.publicUrl(key)).toBe(`https://cdn.example.test/previews/${SAMPLE_SHA}.png`)
    expect(await store.getPng(key)).toEqual(SAMPLE_PNG)
    expect(await store.getPng('previews/missing.png')).toBeNull()

    const custom = await store.putPng(SAMPLE_PNG, 'previews/legacy/mod/id-1.png')
    expect(custom).toBe('previews/legacy/mod/id-1.png')
    expect(await store.getPng(custom)).toEqual(SAMPLE_PNG)
  })
})

describe('createR2PreviewStore', () => {
  it('signs a SigV4 PUT request to Cloudflare R2 with immutable cache headers', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = []
    const fetchMock = async (input: string | URL | Request, init: RequestInit = {}) => {
      requests.push({ url: String(input), init })
      return new Response(null, { status: 200 })
    }
    const store = createR2PreviewStore(
      {
        accountId: 'acct123',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        bucket: 'statuslines-previews',
        publicUrl: 'https://previews.statuslin.es',
      },
      { fetch: fetchMock, now: () => new Date('2026-10-15T12:00:00Z') },
    )

    const key = await store.putPng(SAMPLE_PNG)

    expect(key).toBe(`previews/${SAMPLE_SHA}.png`)
    expect(requests).toHaveLength(1)
    const [req] = requests
    expect(req?.url).toBe(
      `https://acct123.r2.cloudflarestorage.com/statuslines-previews/previews/${SAMPLE_SHA}.png`,
    )
    expect(req?.init.method).toBe('PUT')
    const headers = new Headers(req?.init.headers)
    expect(headers.get('content-type')).toBe('image/png')
    expect(headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(headers.get('x-amz-date')).toBe('20261015T120000Z')
    expect(headers.get('x-amz-content-sha256')).toBe(SAMPLE_SHA)
    expect(headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/20261015\/auto\/s3\/aws4_request, SignedHeaders=.*, Signature=[0-9a-f]{64}$/,
    )
  })

  it('throws on non-2xx R2 upload responses', async () => {
    const store = createR2PreviewStore(
      {
        accountId: 'acct123',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        bucket: 'statuslines-previews',
        publicUrl: 'https://previews.statuslin.es',
      },
      { fetch: async () => new Response('Forbidden', { status: 403 }) },
    )

    await expect(store.putPng(SAMPLE_PNG)).rejects.toThrow(/R2 PUT .* failed \(403\)/)
  })

  it('fetches PNG bytes from the public URL and returns null on 404', async () => {
    const store = createR2PreviewStore(
      {
        accountId: 'acct123',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        bucket: 'statuslines-previews',
        publicUrl: 'https://previews.statuslin.es',
      },
      {
        fetch: async (url) =>
          String(url).endsWith('/found.png')
            ? new Response(SAMPLE_PNG, { status: 200 })
            : new Response('Not found', { status: 404 }),
      },
    )

    expect(await store.getPng('found.png')).toEqual(SAMPLE_PNG)
    expect(await store.getPng('missing.png')).toBeNull()
  })
})
