/**
 * How the cloud calls reach the server.
 *  - `webTransport`: `fetch`. In the browser the app and the API share an origin, so the session cookie goes
 *    along (with the header `X-Mindroot-Client: web` that the server asks for on every change). With a bearer
 *    token (a server on another address) no cookie is used.
 *  - `tauriTransport`: the desktop and mobile apps. Their webview may not open connections, so the request goes
 *    through the Rust command `cloud_request` (src-tauri/src/cloud.rs), which answers with one binary frame.
 */
import { CloudError, type CloudHttp, type HttpReq, type HttpRes } from './cloudApi'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface WebAuth {
  /**
   * Present = token mode (a server on another address): no cookie, no client header, the token in `Authorization`.
   * It may be an empty string: before sign-in there is no token yet, but the calls that sign in must still ask for one.
   * Absent = cookie mode (the app and the API share an origin).
   */
  bearer?: string
}

export function webTransport(baseUrl: string, auth: WebAuth = {}): CloudHttp {
  const base = baseUrl.replace(/\/+$/, '')
  return {
    request: async (r: HttpReq): Promise<HttpRes> => {
      const tokenMode = auth.bearer !== undefined
      const headers: Record<string, string> = { ...r.headers }
      if (tokenMode) {
        if (auth.bearer) headers.Authorization = `Bearer ${auth.bearer}`
      } else headers['X-Mindroot-Client'] = 'web'
      const res = await fetch(base + r.path, {
        method: r.method,
        headers,
        body: r.body as BodyInit | undefined,
        credentials: tokenMode ? 'omit' : 'include',
        redirect: 'error',
      })
      const out: Record<string, string> = {}
      res.headers.forEach((v, k) => (out[k.toLowerCase()] = v))
      return { status: res.status, headers: out, body: new Uint8Array(await res.arrayBuffer()) }
    },
  }
}

/** The answer of `cloud_request`: 4 bytes (big endian) = length N, N bytes of JSON `{status, headers}`, then the body. */
export function decodeFrame(raw: Uint8Array): HttpRes {
  if (raw.length < 4) throw new CloudError('server', '同步助手返回了损坏的消息。')
  const n = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0)
  if (4 + n > raw.length) throw new CloudError('server', '同步助手返回了损坏的消息。')
  let head: { status: number; headers: Record<string, string> }
  try {
    head = JSON.parse(decoder.decode(raw.subarray(4, 4 + n)))
  } catch {
    throw new CloudError('server', '同步助手返回了损坏的消息。')
  }
  return { status: head.status, headers: head.headers ?? {}, body: raw.slice(4 + n) }
}

/** JSON with every character above 126 written as `\uXXXX`, so it fits in an HTTP header. */
function asciiJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

export function tauriTransport(baseUrl: string, bearer: string): CloudHttp {
  const base = baseUrl.replace(/\/+$/, '')
  return {
    request: async (r: HttpReq): Promise<HttpRes> => {
      const { invoke } = await import('@tauri-apps/api/core')
      const meta = { method: r.method, url: base + r.path, headers: { ...r.headers, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } }
      const body = typeof r.body === 'string' ? encoder.encode(r.body) : (r.body ?? new Uint8Array())
      try {
        const answer = await invoke<ArrayBuffer>('cloud_request', body, { headers: { 'cloud-request': asciiJson(meta) } })
        return decodeFrame(new Uint8Array(answer))
      } catch (e) {
        if (e instanceof CloudError) throw e
        // Rust sends plain words ("Could not connect to the server", "Only https:// ...")
        throw new CloudError('network', typeof e === 'string' ? e : '无法连接同步服务器。')
      }
    },
  }
}
