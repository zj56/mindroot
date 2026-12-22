import { afterEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

import { CloudApi } from '../src/sync/cloudApi'
import { decodeFrame, tauriTransport, webTransport } from '../src/sync/transport'

afterEach(() => vi.unstubAllGlobals())

function stubFetch(status = 200, headers: Record<string, string> = {}, body: BodyInit = 'ok') {
  const fn = vi.fn(async (_url: string, _init: RequestInit) => new Response(body, { status, headers }))
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('webTransport', () => {
  it('cookie mode: same origin, the cookie goes along, and the client header is set', async () => {
    const f = stubFetch(200, { ETag: '"3"', 'Content-Type': 'text/plain' }, 'hello')
    const res = await webTransport('').request({ method: 'GET', path: '/api/v1/maps/m1' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/maps/m1')
    expect(init.credentials).toBe('include')
    expect((init.headers as Record<string, string>)['X-Mindroot-Client']).toBe('web')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
    expect(res.status).toBe(200)
    expect(res.headers.etag).toBe('"3"') // names in lower case
    expect(new TextDecoder().decode(res.body)).toBe('hello')
  })

  it('bearer mode: another server, no cookie, the token in Authorization', async () => {
    const f = stubFetch()
    await webTransport('https://sync.example.org/', { bearer: 'tok' }).request({ method: 'PUT', path: '/api/v1/maps/m1', headers: { 'If-Match': '2' }, body: 'text' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('https://sync.example.org/api/v1/maps/m1') // no double slash
    expect(init.credentials).toBe('omit')
    const h = init.headers as Record<string, string>
    expect(h.Authorization).toBe('Bearer tok')
    expect(h['If-Match']).toBe('2')
    expect(h['X-Mindroot-Client']).toBeUndefined()
    expect(init.body).toBe('text')
  })

  it('bearer mode before sign-in (no token yet) still asks for a token, not for a cookie', async () => {
    // The first calls (ask for a link, use the link) have no token. If they said "web" the server would answer with a
    // cookie that another origin cannot use, and no token: the sign-in would look like it worked and then fail.
    const f = stubFetch()
    await webTransport('https://sync.example.org', { bearer: '' }).request({ method: 'POST', path: '/api/v1/auth/link/verify', body: '{}' })
    const [, init] = f.mock.calls[0]
    const h = init.headers as Record<string, string>
    expect(h['X-Mindroot-Client']).toBeUndefined()
    expect(h.Authorization).toBeUndefined() // an empty token is not sent as "Bearer "
    expect(init.credentials).toBe('omit')
  })

  it('binary bodies and responses pass through unchanged', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0, 255, 128])
    const f = stubFetch(200, {}, bytes)
    const res = await webTransport('').request({ method: 'PUT', path: '/api/v1/assets/x', body: bytes })
    expect(f.mock.calls[0][1].body).toBe(bytes)
    expect(Array.from(res.body)).toEqual(Array.from(bytes))
  })

  it('a refused connection becomes a network error in CloudApi', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const err = await new CloudApi(webTransport('')).changes(0).catch((e) => e)
    expect(err).toMatchObject({ code: 'network' })
  })
})

describe('decodeFrame (the answer of the desktop command)', () => {
  const frame = (head: object, body: number[]) => {
    const h = new TextEncoder().encode(JSON.stringify(head))
    const out = new Uint8Array(4 + h.length + body.length)
    new DataView(out.buffer).setUint32(0, h.length) // big endian
    out.set(h, 4)
    out.set(body, 4 + h.length)
    return out
  }

  it('reads status, headers and the body bytes', () => {
    const res = decodeFrame(frame({ status: 409, headers: { 'content-type': 'application/json' } }, [123, 125, 0, 255]))
    expect(res.status).toBe(409)
    expect(res.headers).toEqual({ 'content-type': 'application/json' })
    expect(Array.from(res.body)).toEqual([123, 125, 0, 255])
  })

  it('an empty body is fine', () => {
    expect(decodeFrame(frame({ status: 200, headers: {} }, [])).body).toHaveLength(0)
  })

  it('a damaged frame is an error, not a wrong answer', () => {
    expect(() => decodeFrame(new Uint8Array([0, 0, 1]))).toThrow()
    expect(() => decodeFrame(new Uint8Array([0, 0, 0, 200, 1, 2]))).toThrow()
  })
})

describe('tauriTransport', () => {
  const frame = () => {
    const h = new TextEncoder().encode(JSON.stringify({ status: 200, headers: {} }))
    const out = new Uint8Array(4 + h.length)
    new DataView(out.buffer).setUint32(0, h.length)
    out.set(h, 4)
    return out.buffer
  }
  const sentMeta = () => JSON.parse(decodeURIComponent(escape(invokeMock.mock.calls.at(-1)![2].headers['cloud-request'])))

  it('sends the token in Authorization, and nothing before there is a token', async () => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(frame())
    await tauriTransport('https://sync.example.org/', 'tok').request({ method: 'GET', path: '/api/v1/me' })
    expect(sentMeta()).toMatchObject({ method: 'GET', url: 'https://sync.example.org/api/v1/me', headers: { Authorization: 'Bearer tok' } })
    await tauriTransport('https://sync.example.org', '').request({ method: 'POST', path: '/api/v1/auth/link', body: '{}' })
    expect(sentMeta().headers.Authorization).toBeUndefined()
  })

  it('writes non-ASCII as escapes, so the request fits in a header, and gives binary bodies as bytes', async () => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue(frame())
    const bytes = new Uint8Array([1, 2, 255])
    await tauriTransport('https://sync.example.org', 't').request({ method: 'PUT', path: '/api/v1/maps/m1', headers: { 'If-Match': '1' }, body: bytes })
    const [cmd, body, opts] = invokeMock.mock.calls[0]
    expect(cmd).toBe('cloud_request')
    expect(body).toBe(bytes)
    expect(/^[\x20-\x7e]*$/.test(opts.headers['cloud-request'])).toBe(true)
  })

  it('a Rust error becomes a network error with the words of Rust', async () => {
    invokeMock.mockReset()
    invokeMock.mockRejectedValue('Could not connect to the server')
    const err = await new CloudApi(tauriTransport('https://x.example', 't')).changes(0).catch((e) => e)
    expect(err).toMatchObject({ code: 'network', message: 'Could not connect to the server' })
  })
})
