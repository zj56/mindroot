import { describe, expect, it } from 'vitest'
import { CloudApi, CloudError, type CloudHttp, type HttpReq, type HttpRes } from '../src/sync/cloudApi'
import { FakeCloudServer } from './helpers/fakeCloud'

const enc = (s: string) => new TextEncoder().encode(s)
const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpRes => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: enc(JSON.stringify(body)),
})

/** An http that records the request and answers with `reply`. */
function stub(reply: HttpRes | (() => HttpRes | Promise<HttpRes>)) {
  const calls: HttpReq[] = []
  const http: CloudHttp = {
    request: async (r) => {
      calls.push(r)
      return typeof reply === 'function' ? reply() : reply
    },
  }
  return { http, calls }
}

describe('CloudApi.putMap', () => {
  it('putMap_sends_if_match_and_returns_conflict_text_on_409', async () => {
    const { http, calls } = stub(json(409, { error: 'conflict', message: 'x', rev: 2, text: 'v2', deleted: false }))
    const r = await new CloudApi(http).putMap('m1', 'mine', 1)
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/v1/maps/m1', body: 'mine' })
    expect(calls[0].headers?.['If-Match']).toBe('1')
    expect(calls[0].headers?.['Content-Type']).toBe('text/plain; charset=utf-8')
    expect(r).toEqual({ conflict: { text: 'v2', rev: 2, deleted: false } })
  })

  it('returns the new revision on 200', async () => {
    const { http } = stub(json(200, { rev: 3, seq: 9 }))
    expect(await new CloudApi(http).putMap('m1', 't', 2)).toEqual({ rev: 3, seq: 9 })
  })

  it('refuses a bad map id before any request is sent', async () => {
    const { http, calls } = stub(json(200, {}))
    await expect(new CloudApi(http).putMap('../x', 't', 0)).rejects.toMatchObject({ code: 'bad_request' })
    expect(calls).toHaveLength(0)
  })
})

describe('CloudApi errors', () => {
  it('status_401_throws_unauthorized', async () => {
    const { http } = stub(json(401, { error: 'unauthorized', message: 'Sign in to continue.' }))
    const err = await new CloudApi(http).changes(0).catch((e) => e)
    expect(err).toBeInstanceOf(CloudError)
    expect(err).toMatchObject({ code: 'unauthorized', status: 401, message: 'Sign in to continue.' })
  })

  it('network_failure_throws_network_error', async () => {
    const http: CloudHttp = { request: async () => { throw new TypeError('fetch failed') } }
    const err = await new CloudApi(http).changes(0).catch((e) => e)
    expect(err).toBeInstanceOf(CloudError)
    expect(err.code).toBe('network')
  })

  it('error_codes_map_to_CloudError_codes', async () => {
    const table: [number, string][] = [[400, 'bad_request'], [401, 'unauthorized'], [402, 'quota_exceeded'], [404, 'not_found'], [409, 'conflict'], [413, 'too_large'], [429, 'rate_limited'], [500, 'server'], [502, 'server'], [503, 'server']]
    for (const [status, code] of table) {
      const { http } = stub(json(status, { error: 'x', message: 'm' }))
      const err = await new CloudApi(http).getAsset('a'.repeat(64) + '.png').catch((e) => e)
      expect(err.code, String(status)).toBe(code)
    }
  })

  it('a quota error carries what, used and limit', async () => {
    const { http } = stub(json(402, { error: 'quota_exceeded', message: 'full', what: 'storage', used: 90, limit: 100 }))
    const err = await new CloudApi(http).putMap('m1', 't', 0).catch((e) => e)
    expect(err).toMatchObject({ code: 'quota_exceeded', detail: { what: 'storage', used: 90, limit: 100 } })
  })

  it('a body that is not JSON still gives a plain message', async () => {
    const { http } = stub({ status: 502, headers: {}, body: enc('<html>Bad gateway</html>') })
    const err = await new CloudApi(http).changes(0).catch((e) => e)
    expect(err).toMatchObject({ code: 'server', status: 502 })
    expect(err.message).toMatch(/服务器/)
  })
})

describe('CloudApi calls', () => {
  it('getMap reads the text and the revision from the ETag', async () => {
    const { http } = stub({ status: 200, headers: { etag: '"7"' }, body: enc('سلام') })
    expect(await new CloudApi(http).getMap('m1')).toEqual({ text: 'سلام', rev: 7 })
  })

  it('changes passes the cursor and reads the page', async () => {
    const { http, calls } = stub(json(200, { changes: [{ id: 'a', rev: 1, deleted: false, size: 1, updatedAt: 't', seq: 4 }], cursor: 4, more: false }))
    const page = await new CloudApi(http).changes(3)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/v1/changes?since=3' })
    expect(page.cursor).toBe(4)
    expect(page.changes[0].id).toBe('a')
  })

  it('hasAsset is true for 200 and false for 404', async () => {
    const name = 'a'.repeat(64) + '.png'
    expect(await new CloudApi(stub({ status: 200, headers: {}, body: new Uint8Array() }).http).hasAsset(name)).toBe(true)
    expect(await new CloudApi(stub(json(404, { error: 'not_found', message: 'n' })).http).hasAsset(name)).toBe(false)
  })

  it('putAsset sends the bytes unchanged', async () => {
    const { http, calls } = stub({ status: 200, headers: {}, body: new Uint8Array() })
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255])
    await new CloudApi(http).putAsset('b'.repeat(64) + '.png', bytes)
    expect(calls[0]).toMatchObject({ method: 'PUT', path: `/api/v1/assets/${'b'.repeat(64)}.png` })
    expect(calls[0].body).toBe(bytes)
  })

  it('me reads the account and its usage', async () => {
    const me = { id: 'u', email: 'a@b.c', plan: 'free', usage: { bytes: 1, storageBytes: 2, maps: 3, maxMaps: 4 } }
    expect(await new CloudApi(stub(json(200, me)).http).me()).toEqual(me)
  })
})

describe('FakeCloudServer behaves like the real server', () => {
  const api = () => {
    const server = new FakeCloudServer()
    return { server, api: new CloudApi(server) }
  }

  it('create, update with the right revision, refuse a stale one with the current text', async () => {
    const { api: a } = api()
    expect(await a.putMap('m1', 'v1', 0)).toEqual({ rev: 1, seq: 1 })
    expect(await a.putMap('m1', 'v2', 1)).toEqual({ rev: 2, seq: 2 })
    expect(await a.putMap('m1', 'mine', 1)).toEqual({ conflict: { text: 'v2', rev: 2, deleted: false } })
    expect(await a.putMap('m1', 'again', 0)).toMatchObject({ conflict: { rev: 2 } })
    expect(await a.getMap('m1')).toEqual({ text: 'v2', rev: 2 })
  })

  it('delete leaves a tombstone, and a save against the tombstone revision revives the map', async () => {
    const { api: a } = api()
    await a.putMap('m1', 'v1', 0)
    await a.deleteMap('m1')
    await expect(a.getMap('m1')).rejects.toMatchObject({ code: 'not_found' })
    const page = await a.changes(0)
    expect(page.changes[0]).toMatchObject({ id: 'm1', rev: 2, deleted: true })
    expect(await a.putMap('m1', 'back', 2)).toEqual({ rev: 3, seq: 3 })
  })

  it('changes comes in pages and a stale session gives 401', async () => {
    const server = new FakeCloudServer({ pageSize: 2 })
    const a = new CloudApi(server)
    for (const id of ['a', 'b', 'c']) await a.putMap(id, id, 0)
    const p1 = await a.changes(0)
    expect([p1.changes.length, p1.more, p1.cursor]).toEqual([2, true, 2])
    const p2 = await a.changes(p1.cursor)
    expect([p2.changes.length, p2.more, p2.cursor]).toEqual([1, false, 3])
    server.expireSession()
    await expect(a.changes(0)).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('enforces the size limits and stores assets by name', async () => {
    const server = new FakeCloudServer({ maxMapBytes: 10, maxAssetBytes: 4 })
    const a = new CloudApi(server)
    await expect(a.putMap('m1', 'x'.repeat(11), 0)).rejects.toMatchObject({ code: 'too_large' })
    const name = 'c'.repeat(64) + '.png'
    expect(await a.hasAsset(name)).toBe(false)
    await expect(a.putAsset(name, new Uint8Array(5))).rejects.toMatchObject({ code: 'too_large' })
    await a.putAsset(name, new Uint8Array([1, 2, 3]))
    expect(await a.hasAsset(name)).toBe(true)
    expect(Array.from(await a.getAsset(name))).toEqual([1, 2, 3])
  })
})

describe('CloudApi sign-in calls', () => {
  it('requestLink posts the email as JSON and accepts 202', async () => {
    const { http, calls } = stub({ status: 202, headers: {}, body: new Uint8Array() })
    await new CloudApi(http).requestLink('a@example.com')
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/link', body: JSON.stringify({ email: 'a@example.com' }) })
    expect(calls[0].headers?.['Content-Type']).toBe('application/json')
  })

  it('requestLink passes the words of a refusal on', async () => {
    const { http } = stub(json(429, { error: 'rate_limited', message: 'Too many requests. Wait a minute and try again.' }))
    const err = await new CloudApi(http).requestLink('a@example.com').catch((e) => e)
    expect(err).toMatchObject({ code: 'rate_limited', message: 'Too many requests. Wait a minute and try again.' })
  })

  it('verifyLink returns the session token (native) or null (web cookie) and the user', async () => {
    const user = { id: 'u', email: 'a@b.c', plan: 'free' }
    const native = stub(json(200, { token: 'tok', user }))
    expect(await new CloudApi(native.http).verifyLink('T'.repeat(43), 'Mindroot desktop')).toEqual({ token: 'tok', user })
    expect(native.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/link/verify', body: JSON.stringify({ token: 'T'.repeat(43), device: 'Mindroot desktop' }) })
    const web = stub(json(200, { token: null, user }))
    expect((await new CloudApi(web.http).verifyLink('x', 'web')).token).toBeNull()
  })

  it('a used or expired link is unauthorized', async () => {
    const { http } = stub(json(401, { error: 'unauthorized', message: 'Sign in to continue.' }))
    await expect(new CloudApi(http).verifyLink('x', 'd')).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('logout posts to the logout address', async () => {
    const { http, calls } = stub(json(200, { ok: true }))
    await new CloudApi(http).logout()
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/logout' })
  })
})

describe('CloudApi.peekLink', () => {
  it('asks whose link it is without using it, and passes a refusal on', async () => {
    const ok = stub(json(200, { email: 'someone@example.com' }))
    expect(await new CloudApi(ok.http).peekLink('T'.repeat(43))).toEqual({ email: 'someone@example.com' })
    expect(ok.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/link/peek', body: JSON.stringify({ token: 'T'.repeat(43) }) })
    const used = stub(json(401, { error: 'unauthorized', message: 'Sign in to continue.' }))
    await expect(new CloudApi(used.http).peekLink('x')).rejects.toMatchObject({ code: 'unauthorized' })
  })
})

describe('CloudApi passkey calls', () => {
  it('registration: start gives the options, finish sends the credential and the name', async () => {
    const start = stub(json(200, { options: { publicKey: { challenge: 'abc' } } }))
    expect(await new CloudApi(start.http).passkeyRegisterStart()).toEqual({ publicKey: { challenge: 'abc' } })
    expect(start.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/passkey/register/start' })
    const finish = stub(json(200, { id: 'p1', name: 'My phone' }))
    expect(await new CloudApi(finish.http).passkeyRegisterFinish({ id: 'c' }, 'My phone')).toEqual({ id: 'p1', name: 'My phone' })
    expect(finish.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/auth/passkey/register/finish', body: JSON.stringify({ credential: { id: 'c' }, name: 'My phone' }) })
  })

  it('login: start gives a challenge id and options, finish gives the session like a sign-in link', async () => {
    const start = stub(json(200, { challengeId: 'cid', options: { publicKey: {} } }))
    expect(await new CloudApi(start.http).passkeyLoginStart()).toEqual({ challengeId: 'cid', options: { publicKey: {} } })
    const user = { id: 'u', email: 'a@b.c', plan: 'free' }
    const finish = stub(json(200, { token: 'tok', user }))
    expect(await new CloudApi(finish.http).passkeyLoginFinish('cid', { id: 'c' }, 'Mindroot web')).toEqual({ token: 'tok', user })
    expect(finish.calls[0]).toMatchObject({ path: '/api/v1/auth/passkey/login/finish', body: JSON.stringify({ challengeId: 'cid', credential: { id: 'c' }, device: 'Mindroot web' }) })
  })

  it('a refused login is unauthorized, and the list and remove calls use the account address', async () => {
    await expect(new CloudApi(stub(json(401, { error: 'unauthorized', message: 'Sign in to continue.' })).http).passkeyLoginFinish('c', {}, 'd')).rejects.toMatchObject({ code: 'unauthorized' })
    const list = stub(json(200, [{ id: 'p1', name: 'Phone', createdAt: 't' }]))
    expect(await new CloudApi(list.http).listPasskeys()).toEqual([{ id: 'p1', name: 'Phone', createdAt: 't' }])
    expect(list.calls[0]).toMatchObject({ method: 'GET', path: '/api/v1/me/passkeys' })
    const del = stub(json(200, { ok: true }))
    const id = '3f9c6f7e-1a2b-4c3d-8e9f-0123456789ab'
    await new CloudApi(del.http).removePasskey(id)
    expect(del.calls[0]).toMatchObject({ method: 'DELETE', path: `/api/v1/me/passkeys/${id}` })
  })

  it('a passkey id that is not a uuid never reaches the network', async () => {
    const s = stub(json(200, {}))
    await expect(new CloudApi(s.http).removePasskey('../x')).rejects.toMatchObject({ code: 'bad_request' })
    expect(s.calls).toHaveLength(0)
  })
})

describe('CloudApi billing calls', () => {
  it('checkout and portal give the address of the payment page', async () => {
    const c = stub(json(200, { url: 'https://checkout.stripe.test/c/pay_1' }))
    expect(await new CloudApi(c.http).billingCheckout()).toEqual({ url: 'https://checkout.stripe.test/c/pay_1' })
    expect(c.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/billing/checkout' })
    const p = stub(json(200, { url: 'https://billing.stripe.test/p/1' }))
    expect(await new CloudApi(p.http).billingPortal()).toEqual({ url: 'https://billing.stripe.test/p/1' })
    expect(p.calls[0]).toMatchObject({ method: 'POST', path: '/api/v1/billing/portal' })
  })

  it('a payment service that is down is a server problem with the words of the server', async () => {
    const down = stub(json(502, { error: 'upstream', message: 'The payment service did not answer. Try again in a moment.' }))
    await expect(new CloudApi(down.http).billingCheckout()).rejects.toMatchObject({ code: 'server', message: 'The payment service did not answer. Try again in a moment.' })
  })

  it('an address that is not http(s) is never handed back', async () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', '', 'checkout.stripe.test']) {
      await expect(new CloudApi(stub(json(200, { url })).http).billingCheckout(), url).rejects.toMatchObject({ code: 'server' })
    }
  })
})

describe('CloudApi.deleteMap with a revision', () => {
  it('sends If-Match, and a 409 is a result with the current text, not an error', async () => {
    const ok = stub(json(200, { rev: 4, seq: 9 }))
    expect(await new CloudApi(ok.http).deleteMap('m1', 3)).toEqual({ rev: 4 })
    expect(ok.calls[0]).toMatchObject({ method: 'DELETE', path: '/api/v1/maps/m1' })
    expect(ok.calls[0].headers?.['If-Match']).toBe('3')
    const stale = stub(json(409, { error: 'conflict', message: 'x', rev: 5, text: 'newer', deleted: false }))
    expect(await new CloudApi(stale.http).deleteMap('m1', 3)).toEqual({ conflict: { text: 'newer', rev: 5, deleted: false } })
  })

  it('without a revision no If-Match is sent', async () => {
    const s = stub(json(200, { rev: 2, seq: 2 }))
    await new CloudApi(s.http).deleteMap('m1')
    expect(s.calls[0].headers?.['If-Match']).toBeUndefined()
  })
})
