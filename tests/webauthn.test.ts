import { describe, expect, it } from 'vitest'
import { assertionToJson, bytesToB64url, b64urlToBytes, registrationToJson, toCreationOptions, toRequestOptions } from '../src/io/webauthn'

const buf = (...n: number[]) => new Uint8Array(n).buffer

describe('base64url', () => {
  it('round trips every byte value and never writes padding, plus or slash', () => {
    const all = new Uint8Array(256).map((_, i) => i)
    const text = bytesToB64url(all)
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(Array.from(b64urlToBytes(text))).toEqual(Array.from(all))
    expect(bytesToB64url(new Uint8Array([251, 255]))).toBe('-_8')
    expect(Array.from(b64urlToBytes('-_8'))).toEqual([251, 255])
    expect(bytesToB64url(new Uint8Array())).toBe('')
  })
})

describe('creation options', () => {
  it('turns the ids and the challenge into bytes and keeps everything else', () => {
    const json = {
      publicKey: {
        rp: { name: 'Mindroot', id: 'mindroot.app' },
        user: { id: bytesToB64url(new Uint8Array([1, 2, 3])), name: 'a@b.c', displayName: 'a@b.c' },
        challenge: bytesToB64url(new Uint8Array([9, 8, 7])),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: 60000,
        excludeCredentials: [{ type: 'public-key', id: bytesToB64url(new Uint8Array([5, 5])) }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      },
    }
    const o = toCreationOptions(json)
    expect(Array.from(new Uint8Array(o.challenge as ArrayBuffer))).toEqual([9, 8, 7])
    expect(Array.from(new Uint8Array(o.user.id as ArrayBuffer))).toEqual([1, 2, 3])
    expect(Array.from(new Uint8Array(o.excludeCredentials![0].id as ArrayBuffer))).toEqual([5, 5])
    expect(o).toMatchObject({ rp: { id: 'mindroot.app' }, timeout: 60000, authenticatorSelection: { residentKey: 'preferred' } })
  })

  it('a creation answer is written the way the server reads it', () => {
    const cred = {
      id: 'abc', rawId: buf(1, 2), type: 'public-key',
      response: { attestationObject: buf(3, 4), clientDataJSON: buf(5), getTransports: () => ['internal', 'hybrid'] },
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
    } as unknown as PublicKeyCredential
    expect(registrationToJson(cred)).toEqual({
      id: 'abc', rawId: 'AQI', type: 'public-key',
      response: { attestationObject: 'AwQ', clientDataJSON: 'BQ', transports: ['internal', 'hybrid'] },
      extensions: { credProps: { rk: true } },
    })
  })

  it('an answer from a browser without getTransports is fine', () => {
    const cred = { id: 'a', rawId: buf(1), type: 'public-key', response: { attestationObject: buf(2), clientDataJSON: buf(3) }, getClientExtensionResults: () => ({}) } as unknown as PublicKeyCredential
    expect(registrationToJson(cred).response).toEqual({ attestationObject: 'Ag', clientDataJSON: 'Aw' })
  })
})

describe('request options and the answer', () => {
  it('a usernameless challenge has no allowed credentials, and the challenge is bytes', () => {
    const o = toRequestOptions({ publicKey: { challenge: bytesToB64url(new Uint8Array([1, 2])), timeout: 60000, rpId: 'mindroot.app', userVerification: 'required' } })
    expect(Array.from(new Uint8Array(o.challenge as ArrayBuffer))).toEqual([1, 2])
    expect(o.allowCredentials ?? []).toEqual([])
    expect(o).toMatchObject({ rpId: 'mindroot.app', userVerification: 'required' })
  })

  it('an answer carries the signature and the user handle, or null for a device that has none', () => {
    const base = { id: 'x', rawId: buf(1), type: 'public-key', getClientExtensionResults: () => ({}) }
    const withHandle = assertionToJson({ ...base, response: { authenticatorData: buf(1, 2), clientDataJSON: buf(3), signature: buf(4, 5), userHandle: buf(6) } } as unknown as PublicKeyCredential)
    expect(withHandle).toEqual({ id: 'x', rawId: 'AQ', type: 'public-key', response: { authenticatorData: 'AQI', clientDataJSON: 'Aw', signature: 'BAU', userHandle: 'Bg' }, extensions: {} })
    const without = assertionToJson({ ...base, response: { authenticatorData: buf(1), clientDataJSON: buf(2), signature: buf(3), userHandle: null } } as unknown as PublicKeyCredential)
    expect(without.response.userHandle).toBeNull()
  })
})
