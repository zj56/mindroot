/**
 * An in-memory sync server for the client tests. It follows the rules of the real one (docs/sync-protocol.md):
 * revisions with If-Match, 409 with the current text, tombstones, one `seq` for every change, size
 * limits, pages of changes. It is also a `CloudHttp`, so `new CloudApi(server)` talks to it.
 */
import type { CloudHttp, HttpReq, HttpRes } from '../../src/sync/cloudApi'

interface Row {
  rev: number
  text: string
  deleted: boolean
  seq: number
  updatedAt: string
}

export interface FakeOptions {
  pageSize?: number
  maxMapBytes?: number
  maxAssetBytes?: number
}

const enc = new TextEncoder()
const dec = new TextDecoder()

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): HttpRes => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: enc.encode(JSON.stringify(body)),
})
const error = (status: number, error: string, message = error, extra: object = {}) => reply(status, { error, message, ...extra })

export class FakeCloudServer implements CloudHttp {
  private maps = new Map<string, Row>()
  private assets = new Map<string, Uint8Array>()
  private seq = 0
  private expired = false
  private failures: ('network' | number)[] = []
  private failAtCall = new Map<number, 'network' | number>()
  private hooks: { prefix: string; fn: () => void | Promise<void> }[] = []
  /** Every request, as `METHOD /path` without `/api/v1`, in order. */
  calls: string[] = []

  constructor(private opts: FakeOptions = {}) {}

  /** From now on every request answers 401 (the session ended). */
  expireSession() { this.expired = true }
  renewSession() { this.expired = false }
  /** The next request fails: `'network'` throws, a number answers with that status. */
  failNext(what: 'network' | number) { this.failures.push(what) }
  /** The `n`th request from now on (1 = the next one) fails like `failNext`. */
  failAt(n: number, what: 'network' | number) { this.failAtCall.set(this.calls.length + n, what) }
  /** Run `fn` one time, just before the first request whose `METHOD /path` starts with `prefix`. It can change the server (another device saving). */
  before(prefix: string, fn: () => void | Promise<void>) { this.hooks.push({ prefix, fn }) }
  /** For a test that sets the state of the server directly. */
  mapText(id: string) { return this.maps.get(id)?.text }
  mapRev(id: string) { return this.maps.get(id)?.rev }
  isDeleted(id: string) { return this.maps.get(id)?.deleted === true }
  assetNames() { return [...this.assets.keys()] }

  private put(id: string, row: Omit<Row, 'seq' | 'updatedAt'>): Row {
    const r = { ...row, seq: ++this.seq, updatedAt: new Date().toISOString() }
    this.maps.set(id, r)
    return r
  }

  async request(r: HttpReq): Promise<HttpRes> {
    const [path, query = ''] = r.path.replace(/^\/api\/v1/, '').split('?')
    const label = `${r.method} ${path}`
    const hook = this.hooks.findIndex((h) => label.startsWith(h.prefix))
    if (hook >= 0) await this.hooks.splice(hook, 1)[0].fn()
    this.calls.push(label)
    const failure = this.failAtCall.get(this.calls.length) ?? this.failures.shift()
    if (failure === 'network') throw new TypeError('fetch failed')
    if (typeof failure === 'number') return error(failure, 'server')
    if (this.expired) return error(401, 'unauthorized', 'Sign in to continue.')

    if (path === '/me' && r.method === 'GET') {
      return reply(200, { id: 'u1', email: 'test@example.com', plan: 'free', usage: { bytes: 0, storageBytes: 100 * 1024 * 1024, maps: this.maps.size, maxMaps: 200 } })
    }
    if (path === '/changes' && r.method === 'GET') return this.changes(Number(new URLSearchParams(query).get('since') ?? 0))
    const map = /^\/maps\/([^/]+)$/.exec(path)
    if (map) return this.mapCall(r, decodeURIComponent(map[1]))
    const asset = /^\/assets\/([^/]+)$/.exec(path)
    if (asset) return this.assetCall(r, decodeURIComponent(asset[1]))
    return error(404, 'not_found')
  }

  private changes(since: number): HttpRes {
    const limit = this.opts.pageSize ?? 200
    const rows = [...this.maps.entries()].filter(([, v]) => v.seq > since).sort((a, b) => a[1].seq - b[1].seq)
    const page = rows.slice(0, limit)
    const changes = page.map(([id, v]) => ({ id, rev: v.rev, deleted: v.deleted, size: enc.encode(v.text).length, updatedAt: v.updatedAt, seq: v.seq }))
    return reply(200, { changes, cursor: page.length ? page[page.length - 1][1].seq : since, more: rows.length > limit })
  }

  private mapCall(r: HttpReq, id: string): HttpRes {
    const cur = this.maps.get(id)
    if (r.method === 'GET') {
      if (!cur || cur.deleted) return error(404, 'not_found')
      return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', etag: `"${cur.rev}"` }, body: enc.encode(cur.text) }
    }
    if (r.method === 'DELETE') {
      if (!cur) return error(404, 'not_found')
      if (cur.deleted) return reply(200, { rev: cur.rev, seq: cur.seq })
      const base = r.headers?.['If-Match']
      // a delete that started from an older revision would throw away a newer edit: refused, like the real server
      if (base !== undefined && Number(base) !== cur.rev) return error(409, 'conflict', 'This item changed on the server.', { rev: cur.rev, text: cur.text, deleted: cur.deleted })
      const row = this.put(id, { rev: cur.rev + 1, text: '', deleted: true })
      return reply(200, { rev: row.rev, seq: row.seq })
    }
    if (r.method === 'PUT') {
      const text = typeof r.body === 'string' ? r.body : dec.decode(r.body)
      const base = Number(r.headers?.['If-Match'])
      if (!Number.isInteger(base) || base < 0) return error(400, 'bad_request', 'If-Match is required.')
      if (enc.encode(text).length > (this.opts.maxMapBytes ?? 5 * 1024 * 1024)) return error(413, 'too_large', 'This map is larger than 5 MB.')
      if (cur && cur.rev !== base) return error(409, 'conflict', 'This item changed on the server.', { rev: cur.rev, text: cur.text, deleted: cur.deleted })
      const row = this.put(id, { rev: (cur?.rev ?? 0) + 1, text, deleted: false })
      return reply(200, { rev: row.rev, seq: row.seq })
    }
    return error(404, 'not_found')
  }

  private assetCall(r: HttpReq, name: string): HttpRes {
    if (r.method === 'HEAD') return this.assets.has(name) ? { status: 200, headers: {}, body: new Uint8Array() } : error(404, 'not_found')
    if (r.method === 'GET') {
      const bytes = this.assets.get(name)
      return bytes ? { status: 200, headers: { 'content-type': 'image/png' }, body: bytes } : error(404, 'not_found')
    }
    if (r.method === 'PUT') {
      const bytes = typeof r.body === 'string' ? enc.encode(r.body) : (r.body ?? new Uint8Array())
      if (bytes.length > (this.opts.maxAssetBytes ?? 10 * 1024 * 1024)) return error(413, 'too_large', 'This image is larger than 10 MB.')
      this.assets.set(name, bytes)
      return { status: 200, headers: {}, body: new Uint8Array() }
    }
    return error(404, 'not_found')
  }
}
