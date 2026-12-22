/**
 * The calls of the sync server (see docs/sync-protocol.md), one method each. It knows the paths, the headers and the
 * error codes, and nothing about maps or merging: `src/sync/cloud.ts` does the sync with these calls.
 * The transport (`CloudHttp`) is separate, so the web version (fetch) and the desktop app (a Rust
 * command, because its webview may not open network connections) share all of it.
 */

export interface HttpReq {
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD'
  /** Path and query, starting with `/api/v1/`. The transport adds the server address. */
  path: string
  headers?: Record<string, string>
  body?: string | Uint8Array
}

export interface HttpRes {
  status: number
  /** Header names in lower case. */
  headers: Record<string, string>
  body: Uint8Array
}

export interface CloudHttp {
  request(r: HttpReq): Promise<HttpRes>
}

export type CloudErrorCode = 'unauthorized' | 'conflict' | 'too_large' | 'quota_exceeded' | 'rate_limited' | 'network' | 'server' | 'not_found' | 'bad_request'

export interface QuotaDetail {
  what: 'storage' | 'maps' | 'assets'
  used: number
  limit: number
}

export class CloudError extends Error {
  constructor(public code: CloudErrorCode, message: string, public status?: number, public detail?: QuotaDetail) {
    super(message)
    this.name = 'CloudError'
  }
}

export interface Change {
  id: string
  rev: number
  deleted: boolean
  size: number
  updatedAt: string
  seq: number
}

export interface ChangesPage {
  changes: Change[]
  cursor: number
  more: boolean
}

export interface Usage {
  bytes: number
  storageBytes: number
  maps: number
  maxMaps: number
  /** A server without limits (a private deployment): the numbers above are not real limits. */
  unlimited?: boolean
}

export interface CloudUser {
  id: string
  email: string
  plan: string
  usage: Usage
  /** `enabled`: the server sells a paid plan. `customer`: this account has paid before (Manage plan has something to show). */
  billing?: { enabled: boolean; customer: boolean }
}

/** Who the server says signed in (no usage: `me()` has that). */
export interface SessionUser {
  id: string
  email: string
  plan: string
}

export interface PasskeyInfo {
  id: string
  name: string
  createdAt: string
}

export type PutResult = { rev: number; seq: number } | { conflict: { text: string; rev: number; deleted: boolean } }

const BASE = '/api/v1'
const MAP_ID = /^[A-Za-z0-9_-]{1,64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ASSET_NAME = /^[0-9a-f]{64}\.(png|jpg|webp|gif)$/

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8')

const CODES: Record<number, CloudErrorCode> = { 400: 'bad_request', 401: 'unauthorized', 402: 'quota_exceeded', 404: 'not_found', 409: 'conflict', 413: 'too_large', 429: 'rate_limited' }

function parseJson(body: Uint8Array): any {
  try {
    return JSON.parse(decoder.decode(body))
  } catch {
    return null
  }
}

function failure(res: HttpRes): CloudError {
  const code = CODES[res.status] ?? 'server'
  const j = parseJson(res.body)
  const message = typeof j?.message === 'string' ? j.message : code === 'server' ? '同步服务器出现问题，请稍后重试。' : `同步服务器拒绝了请求（${res.status}）。`
  const detail = code === 'quota_exceeded' && j && typeof j.what === 'string' ? { what: j.what, used: Number(j.used), limit: Number(j.limit) } : undefined
  return new CloudError(code, message, res.status, detail)
}

export class CloudApi {
  constructor(private http: CloudHttp) {}

  private async send(r: HttpReq): Promise<HttpRes> {
    try {
      return await this.http.request(r)
    } catch (e) {
      if (e instanceof CloudError) throw e
      throw new CloudError('network', '无法连接同步服务器，请检查网络连接。')
    }
  }

  private async ok(r: HttpReq): Promise<HttpRes> {
    const res = await this.send(r)
    if (res.status < 200 || res.status > 299) throw failure(res)
    return res
  }

  private id(id: string) {
    if (!MAP_ID.test(id)) throw new CloudError('bad_request', '导图 id 由 1 到 64 个字母、数字、- 或 _ 组成。')
    return id
  }

  private asset(name: string) {
    if (!ASSET_NAME.test(name)) throw new CloudError('bad_request', '不是有效的图片名称。')
    return name
  }

  /** Ask the server to email a sign-in link. The answer is the same whether the account exists or not. */
  async requestLink(email: string): Promise<void> {
    await this.ok({ method: 'POST', path: `${BASE}/auth/link`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })
  }

  /** Whose link is this? Does not use it up (the app asks the person before it signs in from a link it was handed). */
  async peekLink(token: string): Promise<{ email: string }> {
    const j = parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/link/peek`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })).body)
    return { email: String(j?.email ?? '') }
  }

  /**
   * Use the token of a sign-in link. `token` is the session token for apps that send it as `Authorization: Bearer`;
   * it is `null` for the web app, whose session lives in an HttpOnly cookie that the server just set.
   */
  async verifyLink(token: string, device: string): Promise<{ token: string | null; user: SessionUser }> {
    const j = parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/link/verify`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, device }) })).body)
    return { token: typeof j?.token === 'string' ? j.token : null, user: j.user }
  }

  /** The address of the page where the person subscribes (the payment service's page, not ours). */
  async billingCheckout(): Promise<{ url: string }> {
    return this.paymentPage('/billing/checkout')
  }

  /** The address of the page where the person changes or cancels the subscription. */
  async billingPortal(): Promise<{ url: string }> {
    return this.paymentPage('/billing/portal')
  }

  private async paymentPage(path: string): Promise<{ url: string }> {
    const url = parseJson((await this.ok({ method: 'POST', path: `${BASE}${path}` })).body)?.url
    // only a web address is handed on: the app opens it in the browser of the system
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url)) throw new CloudError('server', '支付服务返回了意外的结果，请稍后重试。')
    return { url }
  }

  /** The options for `navigator.credentials.create`, as JSON. */
  async passkeyRegisterStart(): Promise<unknown> {
    return parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/passkey/register/start` })).body).options
  }

  async passkeyRegisterFinish(credential: unknown, name: string): Promise<{ id: string; name: string }> {
    return parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/passkey/register/finish`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential, name }) })).body)
  }

  /** A challenge for a usernameless sign-in: no email is given, the device finds its own passkey. */
  async passkeyLoginStart(): Promise<{ challengeId: string; options: unknown }> {
    return parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/passkey/login/start` })).body)
  }

  async passkeyLoginFinish(challengeId: string, credential: unknown, device: string): Promise<{ token: string | null; user: SessionUser }> {
    const j = parseJson((await this.ok({ method: 'POST', path: `${BASE}/auth/passkey/login/finish`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeId, credential, device }) })).body)
    return { token: typeof j?.token === 'string' ? j.token : null, user: j.user }
  }

  async listPasskeys(): Promise<PasskeyInfo[]> {
    return parseJson((await this.ok({ method: 'GET', path: `${BASE}/me/passkeys` })).body) ?? []
  }

  async removePasskey(id: string): Promise<void> {
    if (!UUID.test(id)) throw new CloudError('bad_request', '不是有效的通行密钥（Passkey）。')
    await this.ok({ method: 'DELETE', path: `${BASE}/me/passkeys/${id}` })
  }

  async logout(): Promise<void> {
    await this.ok({ method: 'POST', path: `${BASE}/auth/logout` })
  }

  async me(): Promise<CloudUser> {
    return parseJson((await this.ok({ method: 'GET', path: `${BASE}/me` })).body)
  }

  async changes(since: number): Promise<ChangesPage> {
    return parseJson((await this.ok({ method: 'GET', path: `${BASE}/changes?since=${Math.trunc(since)}` })).body)
  }

  async getMap(id: string): Promise<{ text: string; rev: number }> {
    const res = await this.ok({ method: 'GET', path: `${BASE}/maps/${this.id(id)}` })
    const rev = Number((res.headers['etag'] ?? '').replace(/"/g, ''))
    if (!Number.isInteger(rev)) throw new CloudError('server', '同步服务器返回的导图缺少修订版本。')
    return { text: decoder.decode(res.body), rev }
  }

  /** Save a map that was last seen at revision `baseRev` (0 = a new map). A conflict is a result, not an error. */
  async putMap(id: string, text: string, baseRev: number): Promise<PutResult> {
    const res = await this.send({
      method: 'PUT',
      path: `${BASE}/maps/${this.id(id)}`,
      headers: { 'If-Match': String(baseRev), 'Content-Type': 'text/plain; charset=utf-8' },
      body: text,
    })
    if (res.status === 200) {
      const j = parseJson(res.body)
      return { rev: j.rev, seq: j.seq }
    }
    if (res.status === 409) {
      const j = parseJson(res.body)
      return { conflict: { text: String(j?.text ?? ''), rev: Number(j?.rev), deleted: j?.deleted === true } }
    }
    throw failure(res)
  }

  /**
   * Delete a map that was last seen at revision `baseRev`. If the map changed since, nothing is deleted and the current
   * text comes back as a conflict: an edit beats a delete. Without `baseRev` the delete is unconditional.
   */
  async deleteMap(id: string, baseRev?: number): Promise<{ rev: number } | { conflict: { text: string; rev: number; deleted: boolean } }> {
    const res = await this.send({ method: 'DELETE', path: `${BASE}/maps/${this.id(id)}`, headers: baseRev === undefined ? undefined : { 'If-Match': String(baseRev) } })
    if (res.status === 409) {
      const j = parseJson(res.body)
      return { conflict: { text: String(j?.text ?? ''), rev: Number(j?.rev), deleted: j?.deleted === true } }
    }
    if (res.status < 200 || res.status > 299) throw failure(res)
    return { rev: Number(parseJson(res.body)?.rev) }
  }

  async hasAsset(name: string): Promise<boolean> {
    const res = await this.send({ method: 'HEAD', path: `${BASE}/assets/${this.asset(name)}` })
    if (res.status === 200) return true
    if (res.status === 404) return false
    throw failure(res)
  }

  async putAsset(name: string, bytes: Uint8Array): Promise<void> {
    await this.ok({ method: 'PUT', path: `${BASE}/assets/${this.asset(name)}`, headers: { 'Content-Type': 'application/octet-stream' }, body: bytes })
  }

  async getAsset(name: string): Promise<Uint8Array> {
    return (await this.ok({ method: 'GET', path: `${BASE}/assets/${this.asset(name)}` })).body
  }
}

/** The size of a text on the server: its UTF-8 bytes. */
export function byteLength(text: string): number {
  return encoder.encode(text).length
}
