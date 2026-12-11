import { createHash, createHmac } from 'node:crypto'
import { requireEnv } from './env'
import { legacyPreviewKey, previewImageUrl } from './site'

export { legacyPreviewKey, previewImageUrl }

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'
const R2_REGION = 'auto'
const R2_SERVICE = 's3'

export interface PreviewImageStore {
  /** Stores a PNG idempotently under `key` (defaults to `previews/<sha256>.png`) and returns the key. */
  putPng(png: Uint8Array, key?: string): Promise<string>
  /** Public URL for a stored preview key. */
  publicUrl(key: string): string
  /** Reads raw PNG bytes for a stored key (used when embedding a Desktop shot into an OG card). */
  getPng(key: string): Promise<Uint8Array | null>
}

export interface R2Config {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
  publicUrl: string
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmacSha256(key: Uint8Array | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

/** Content-addressed object key for a newly recorded Desktop preview PNG. */
export function contentAddressedPreviewKey(png: Uint8Array): string {
  return `previews/${sha256Hex(png)}.png`
}

function amzTimestamps(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

function signR2Put(
  config: R2Config,
  key: string,
  payloadHash: string,
  now: Date,
): { url: string; headers: Record<string, string> } {
  const host = `${config.accountId}.r2.cloudflarestorage.com`
  const canonicalUri = `/${config.bucket}/${key}`
  const { amzDate, dateStamp } = amzTimestamps(now)
  const headers: Record<string, string> = {
    'cache-control': IMMUTABLE_CACHE,
    'content-type': 'image/png',
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  const signedNames = Object.keys(headers).sort()
  const canonicalHeaders = signedNames.map((name) => `${name}:${headers[name]}\n`).join('')
  const signedHeaders = signedNames.join(';')
  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')
  const scope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp)
  const kRegion = hmacSha256(kDate, R2_REGION)
  const kService = hmacSha256(kRegion, R2_SERVICE)
  const kSigning = hmacSha256(kService, 'aws4_request')
  const signature = hmacSha256(kSigning, stringToSign).toString('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return {
    url: `https://${host}${canonicalUri}`,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': IMMUTABLE_CACHE,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization,
    },
  }
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export function createR2PreviewStore(
  config: R2Config,
  options: { fetch?: FetchLike; now?: () => Date } = {},
): PreviewImageStore {
  const fetchFn = options.fetch ?? fetch
  const now = options.now ?? (() => new Date())
  const baseUrl = config.publicUrl.replace(/\/+$/, '')

  return {
    async putPng(png, key = contentAddressedPreviewKey(png)) {
      const payloadHash = sha256Hex(png)
      const signed = signR2Put(config, key, payloadHash, now())
      const response = await fetchFn(signed.url, {
        method: 'PUT',
        headers: signed.headers,
        body: new Blob([png as BufferSource], { type: 'image/png' }),
      })
      if (!response.ok) {
        throw new Error(`R2 PUT ${key} failed (${response.status})`)
      }
      return key
    },
    publicUrl(key) {
      return `${baseUrl}/${key}`
    },
    async getPng(key) {
      const response = await fetchFn(`${baseUrl}/${key}`)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`R2 GET ${key} failed (${response.status})`)
      return new Uint8Array(await response.arrayBuffer())
    },
  }
}

/** In-memory preview store for tests and local runs without R2 credentials. */
export function createMemoryPreviewStore(baseUrl = ''): PreviewImageStore {
  const files = new Map<string, Uint8Array>()
  const prefix = baseUrl.replace(/\/+$/, '')
  return {
    async putPng(png, key = contentAddressedPreviewKey(png)) {
      files.set(key, new Uint8Array(png))
      return key
    },
    publicUrl(key) {
      return prefix ? `${prefix}/${key}` : `/${key}`
    },
    async getPng(key) {
      const found = files.get(key)
      return found ? new Uint8Array(found) : null
    },
  }
}

/** Reads R2 configuration from env. Throws a clear missing-env error when R2 vars are unset. */
export function r2PreviewStoreFromEnv(): PreviewImageStore {
  return createR2PreviewStore({
    accountId: requireEnv('R2_ACCOUNT_ID'),
    accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
    secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY'),
    bucket: requireEnv('R2_BUCKET'),
    publicUrl: requireEnv('R2_PUBLIC_URL'),
  })
}

/** Fetches a stored preview PNG from R2_PUBLIC_URL (used by OG cards when embedding Desktop shots). */
export async function fetchPreviewPng(
  key: string,
  fetchFn: FetchLike = fetch,
): Promise<Uint8Array | null> {
  const base = process.env.R2_PUBLIC_URL?.replace(/\/+$/, '')
  if (!base) return null
  const response = await fetchFn(`${base}/${key}`)
  if (!response.ok) return null
  return new Uint8Array(await response.arrayBuffer())
}
