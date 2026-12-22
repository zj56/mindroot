import { create } from 'zustand'
import type { CloudSyncResult } from '../../../sync/cloud'
import type { CloudErrorCode, CloudUser, PasskeyInfo } from '../../../sync/cloudApi'

export interface CloudSettings {
  /** Master switch for automatic sync. */
  enabled: boolean
  /** The sync server. The public one by default; a private deployment has its own address. */
  serverUrl: string
  /** Minutes between automatic syncs. 0 = never on a timer. */
  intervalMin: number
  /** Sync shortly after you stop editing. */
  onChange: boolean
  /** Sync when the app closes. */
  onQuit: boolean
  /** The account the merge bases and the cursor on this device belong to. '' = none yet. */
  accountId: string
}

export const DEFAULT_SERVER = 'https://mindroot.app'
export const DEFAULTS: CloudSettings = { enabled: false, serverUrl: DEFAULT_SERVER, intervalMin: 5, onChange: true, onQuit: true, accountId: '' }

/** `off`: not turned on. `signed-out`: on, but the session ended (or never started): sign in again. */
export type Phase = 'off' | 'signed-out' | 'idle' | 'syncing' | 'error'

interface CloudState {
  settings: CloudSettings
  phase: Phase
  lastSyncAt: number | null
  lastResult: CloudSyncResult | null
  error: string | null
  errorCode: CloudErrorCode | null
  user: CloudUser | null
  /** The address a sign-in link was sent to; the panel then asks for the link. */
  linkSentTo: string | null
  /** A problem with asking for or using a sign-in link, in plain words. */
  authError: string | null
  /** A sign-in work is going on (asking for a link, using it, signing out). */
  busy: boolean
  /** The passkeys of the signed-in account. */
  passkeys: PasskeyInfo[]
  /** A token from a sign-in link that arrived before the plugin was ready. */
  pendingToken: string | null
  loaded: boolean
}

export const useCloud = create<CloudState>(() => ({
  settings: DEFAULTS,
  phase: 'off',
  lastSyncAt: null,
  lastResult: null,
  error: null,
  errorCode: null,
  user: null,
  linkSentTo: null,
  authError: null,
  busy: false,
  passkeys: [],
  pendingToken: null,
  loaded: false,
}))

/** A page opened from a sign-in email calls this. The controller uses the token as soon as it is ready. */
export function receiveLoginLink(token: string) {
  useCloud.setState({ pendingToken: token })
}

/** A sign-in token is 32 random bytes written in base64url: 43 characters. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/
const IN_LINK = /#\/auth\/([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/

/** The token from what the user pasted: the whole link, the end of it, or the token alone. */
export function parseLinkToken(input: string): string | null {
  const s = input.trim()
  return IN_LINK.exec(s)?.[1] ?? (TOKEN.test(s) ? s : null)
}

/** The secret under which the session token of one server is kept: a token is never sent to another server. */
export function tokenKey(serverUrl: string): string {
  let origin = serverUrl.trim()
  try {
    origin = new URL(serverUrl.trim() || location.origin).origin
  } catch {
    /* not an address: the text itself is the key */
  }
  return `token:${origin}`
}

const REQUESTED = 'mr.cloud.requested'
const REQUESTED_MS = 30 * 60_000

/** This device asked for a sign-in link for `email`. Kept on the device (not in memory): the link opens in a new tab. */
export function rememberRequest(email: string, now = Date.now()) {
  try {
    localStorage.setItem(REQUESTED, JSON.stringify({ email: email.trim().toLowerCase(), at: now }))
  } catch {
    /* private window: the person is asked to confirm instead */
  }
}

/** Did this device ask for a link for `email` in the last 30 minutes? A link nobody here asked for needs consent. */
export function wasRequestedHere(email: string, now = Date.now()): boolean {
  try {
    const r = JSON.parse(localStorage.getItem(REQUESTED) ?? 'null')
    return !!r && r.email === email.trim().toLowerCase() && now - r.at <= REQUESTED_MS && now >= r.at
  } catch {
    return false
  }
}

export function forgetRequest() {
  try {
    localStorage.removeItem(REQUESTED)
  } catch {
    /* nothing to forget */
  }
}
