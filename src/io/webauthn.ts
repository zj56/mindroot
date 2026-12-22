/**
 * Passkeys in a browser (the WebAuthn API). The server speaks JSON with binary values written as base64url; the browser
 * API wants `ArrayBuffer`s. These functions convert, and `browserPasskeys` makes the two calls.
 *
 * `PublicKeyCredential.toJSON()` would do the writing, but older browsers do not have it, so it is done by hand.
 */
import { isTauri } from './env'

export function bytesToB64url(b: ArrayBuffer | Uint8Array): string {
  const bytes = b instanceof Uint8Array ? b : new Uint8Array(b)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlToBytes(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(pad + '='.repeat((4 - (pad.length % 4)) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

const buf = (s: string): ArrayBuffer => b64urlToBytes(s).buffer as ArrayBuffer

interface Descriptor {
  type: string
  id: string
  transports?: string[]
}

const descriptor = (d: Descriptor): PublicKeyCredentialDescriptor => ({ ...d, id: buf(d.id) }) as PublicKeyCredentialDescriptor

/** The answer of `register/start` -> what `navigator.credentials.create` takes. */
export function toCreationOptions(json: any): PublicKeyCredentialCreationOptions {
  const k = json.publicKey
  return {
    ...k,
    challenge: buf(k.challenge),
    user: { ...k.user, id: buf(k.user.id) },
    excludeCredentials: (k.excludeCredentials ?? []).map(descriptor),
  }
}

/** The answer of `login/start` -> what `navigator.credentials.get` takes. A usernameless challenge allows no credential in particular. */
export function toRequestOptions(json: any): PublicKeyCredentialRequestOptions {
  const k = json.publicKey
  return { ...k, challenge: buf(k.challenge), allowCredentials: (k.allowCredentials ?? []).map(descriptor) }
}

/** What `register/finish` reads. */
export function registrationToJson(cred: PublicKeyCredential) {
  const r = cred.response as AuthenticatorAttestationResponse
  const transports = typeof r.getTransports === 'function' ? r.getTransports() : undefined
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      attestationObject: bytesToB64url(r.attestationObject),
      clientDataJSON: bytesToB64url(r.clientDataJSON),
      ...(transports?.length ? { transports } : {}),
    },
    extensions: cred.getClientExtensionResults(),
  }
}

/** What `login/finish` reads. */
export function assertionToJson(cred: PublicKeyCredential) {
  const r = cred.response as AuthenticatorAssertionResponse
  return {
    id: cred.id,
    rawId: bytesToB64url(cred.rawId),
    type: cred.type,
    response: {
      authenticatorData: bytesToB64url(r.authenticatorData),
      clientDataJSON: bytesToB64url(r.clientDataJSON),
      signature: bytesToB64url(r.signature),
      userHandle: r.userHandle ? bytesToB64url(r.userHandle) : null,
    },
    extensions: cred.getClientExtensionResults(),
  }
}

/** The two browser calls, behind an interface so a test can stand in for the browser. */
export interface PasskeyBrowser {
  readonly supported: boolean
  create(optionsJson: unknown): Promise<unknown>
  get(optionsJson: unknown): Promise<unknown>
}

/** Passkeys need the browser API, and a page the browser trusts (https, or localhost). The desktop app's window has neither. */
export const passkeysSupported = () =>
  !isTauri && typeof PublicKeyCredential !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.credentials && (typeof isSecureContext === 'undefined' || isSecureContext)

export const browserPasskeys: PasskeyBrowser = {
  get supported() {
    return passkeysSupported()
  },
  create: async (optionsJson) => {
    const cred = await navigator.credentials.create({ publicKey: toCreationOptions(optionsJson) })
    if (!cred) throw new DOMException('未创建通行密钥（Passkey）。', 'NotAllowedError')
    return registrationToJson(cred as PublicKeyCredential)
  },
  get: async (optionsJson) => {
    const cred = await navigator.credentials.get({ publicKey: toRequestOptions(optionsJson) })
    if (!cred) throw new DOMException('未选择通行密钥（Passkey）。', 'NotAllowedError')
    return assertionToJson(cred as PublicKeyCredential)
  },
}

/** The person closed the prompt, or it timed out: not a problem to report. */
export const wasCancelled = (e: unknown) => e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'AbortError')
