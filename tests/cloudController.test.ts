import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudError } from '../src/sync/cloudApi'
import type { CloudSyncResult } from '../src/sync/cloud'
import { CloudController, disableCloudSync, getCloudController, setCloudController } from '../src/plugins/builtin/cloud/controller'
import { DEFAULTS, DEFAULT_SERVER, parseLinkToken, receiveLoginLink, rememberRequest, tokenKey, useCloud, wasRequestedHere } from '../src/plugins/builtin/cloud/state'
import { DEFAULTS as GIT_DEFAULTS, useSync } from '../src/plugins/builtin/sync/state'
import { getController as getGit, setController as setGit } from '../src/plugins/builtin/sync/controller'
import type { PluginContext } from '../src/plugins/types'

const TOKEN = 'A'.repeat(43)
const user = { id: 'u1', email: 'a@example.com', plan: 'free', usage: { bytes: 10, storageBytes: 100, maps: 1, maxMaps: 2 } }

const ok = (extra: Partial<CloudSyncResult> = {}): CloudSyncResult => ({ ok: true, committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [], ...extra })

function fakeCtx(saved: object = {}) {
  const confirm = vi.fn(async (_o: unknown) => true)
  const handlers: Record<string, ((p?: unknown) => unknown)[]> = {}
  const state = { settings: { ...saved } as Record<string, unknown>, secrets: new Map<string, string>() }
  const toasts: string[] = []
  const commands: string[] = []
  const ctx = {
    manifest: { id: 'mindroot.cloud' },
    isDesktop: false,
    settings: { get: async (d: object) => ({ ...d, ...state.settings }), set: async (v: object) => void (state.settings = { ...v }) },
    secrets: {
      get: async (k: string) => state.secrets.get(k) ?? null,
      set: async (k: string, v: string) => void state.secrets.set(k, v),
      remove: async (k: string) => void state.secrets.delete(k),
    },
    commands: { register: (c: { id: string }) => (commands.push(c.id), { dispose() {} }) },
    status: { register: () => ({ dispose() {} }) },
    settingsPanel: { register: () => ({ dispose() {} }) },
    events: { on: (e: string, h: (p?: unknown) => unknown) => ((handlers[e] ??= []).push(h), { dispose() {} }) },
    ui: { toast: (t: string) => void toasts.push(t), confirm, openSettings: vi.fn(), prompt: async () => null },
    library: { refresh: vi.fn(async () => {}) },
    docs: { openId: () => 'open1', flush: vi.fn(async () => {}), pauseSaves: () => () => {}, reloadOpen: vi.fn(async () => {}) },
  } as unknown as PluginContext
  const emit = async (e: string, p?: unknown) => { for (const h of handlers[e] ?? []) await h(p) }
  return { ctx, emit, state, toasts, commands, confirm }
}

const created: CloudController[] = []

function setup(saved: object = {}, runSync = vi.fn(async (): Promise<CloudSyncResult> => ok())) {
  const c = fakeCtx(saved)
  const api = {
    me: vi.fn(async () => user),
    requestLink: vi.fn(async () => {}),
    peekLink: vi.fn(async (_t: string) => ({ email: 'a@example.com' })),
    billingCheckout: vi.fn(async () => ({ url: 'https://checkout.stripe.test/c/pay_1' })),
    billingPortal: vi.fn(async () => ({ url: 'https://billing.stripe.test/p/1' })),
    passkeyLoginStart: vi.fn(async () => ({ challengeId: 'cid', options: { publicKey: { challenge: 'c' } } })),
    passkeyLoginFinish: vi.fn(async (_id: string, _cred: unknown, _device: string) => ({ token: 'passkey-session' as string | null, user: { id: 'u1', email: 'a@example.com', plan: 'free' } })),
    passkeyRegisterStart: vi.fn(async () => ({ publicKey: { challenge: 'c' } })),
    passkeyRegisterFinish: vi.fn(async (_cred: unknown, name: string) => ({ id: 'p1', name })),
    listPasskeys: vi.fn(async () => [{ id: '3f9c6f7e-1a2b-4c3d-8e9f-0123456789ab', name: 'My phone', createdAt: '2026-11-28T00:00:00Z' }]),
    removePasskey: vi.fn(async (_id: string) => {}),
    verifyLink: vi.fn(async () => ({ token: 'session-token' as string | null, user: { id: 'u1', email: 'a@example.com', plan: 'free' } })),
    logout: vi.fn(async () => {}),
  }
  const clearBase = vi.fn(async () => {})
  const openUrl = vi.fn(async (_u: string) => {})
  const browser = { create: vi.fn(async (_o: unknown) => ({ id: 'new-credential' })), get: vi.fn(async (_o: unknown) => ({ id: 'assertion' })), supported: true }
  const controller = new CloudController(c.ctx, { makeApi: async () => api as never, runSync, clearBase, passkeys: browser, openUrl })
  created.push(controller) // every controller listens to the one store: each test ends by switching its controller off
  return { ...c, api, runSync, clearBase, controller, browser, openUrl }
}

beforeEach(() => {
  vi.useFakeTimers()
  useCloud.setState({ ...useCloud.getInitialState() })
  useSync.setState({ settings: GIT_DEFAULTS })
  setGit(null)
  setCloudController(null)
})
afterEach(() => {
  for (const c of created.splice(0)) c.dispose()
  vi.useRealTimers()
})

describe('CloudController triggers', () => {
  it('startup_sync_runs_3s_after_init_when_signed_in', async () => {
    const t = setup({ enabled: true })
    await t.controller.init()
    expect(useCloud.getState().phase).toBe('idle')
    expect(useCloud.getState().user?.email).toBe('a@example.com')
    await vi.advanceTimersByTimeAsync(2999)
    expect(t.runSync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.ctx.docs.flush).toHaveBeenCalled() // what you see is what is sent
    t.controller.dispose()
  })

  it('does nothing when cloud sync was never turned on', async () => {
    const t = setup({})
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.runSync).not.toHaveBeenCalled()
    expect(useCloud.getState().phase).toBe('off')
    t.controller.dispose()
  })

  it('edit_triggers_sync_after_30s_and_resets_on_next_edit', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    t.runSync.mockClear()
    await t.emit('doc:saved')
    await vi.advanceTimersByTimeAsync(20_000)
    await t.emit('doc:saved') // typing goes on: the wait starts again
    await vi.advanceTimersByTimeAsync(29_999)
    expect(t.runSync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('syncs on the timer and when the app closes', async () => {
    const t = setup({ enabled: true, intervalMin: 5, onQuit: true, onChange: false })
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    t.runSync.mockClear()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    await t.emit('app:before-quit')
    expect(t.runSync).toHaveBeenCalledTimes(2)
    t.controller.dispose()
  })

  it('401_sets_signed_out_phase_and_does_not_retry', async () => {
    const t = setup({ enabled: true, intervalMin: 5 }, vi.fn(async () => ok({ ok: false, error: 'Sign in again to keep syncing.', errorCode: 'unauthorized' })))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(useCloud.getState().phase).toBe('signed-out')
    expect(useCloud.getState().error).toMatch(/sign in/i)
    await t.emit('doc:saved')
    await vi.advanceTimersByTimeAsync(30 * 60_000) // the timer and the edit trigger must both stay quiet
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.state.settings.enabled).toBe(true) // still on: the user only has to sign in again
    t.controller.dispose()
  })

  it('a session that already ended at start shows signed-out and starts no sync', async () => {
    const t = setup({ enabled: true })
    t.api.me.mockRejectedValueOnce(new CloudError('unauthorized', 'Sign in to continue.', 401))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(useCloud.getState().phase).toBe('signed-out')
    expect(t.runSync).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('no network at start does not block the app: it stays on and tries again later', async () => {
    const t = setup({ enabled: true })
    t.api.me.mockRejectedValueOnce(new CloudError('network', 'Cannot reach the sync server.'))
    await t.controller.init()
    expect(useCloud.getState().phase).toBe('idle')
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('a second request while syncing waits for the run, and a change during the run gets its own run', async () => {
    let release!: () => void
    const runSync = vi.fn(() => new Promise<CloudSyncResult>((r) => (release = () => r(ok()))))
    const t = setup({ enabled: true, intervalMin: 0 }, runSync)
    await t.controller.init()
    const first = t.controller.sync('manual')
    void t.controller.sync('manual')
    await vi.advanceTimersByTimeAsync(0) // the run saves the open map first, then starts
    expect(runSync).toHaveBeenCalledTimes(1)
    await t.emit('doc:saved')
    await vi.advanceTimersByTimeAsync(30_000) // the edit trigger fires while the run is open
    release()
    await first
    await vi.advanceTimersByTimeAsync(0)
    expect(runSync.mock.calls.length).toBeGreaterThanOrEqual(2)
    t.controller.dispose()
  })
})

describe('CloudController sign-in', () => {
  it('requestLink asks the server and remembers where the link went', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.requestLink('  A@Example.com ')
    expect(t.api.requestLink).toHaveBeenCalledWith('a@example.com')
    expect(useCloud.getState().linkSentTo).toBe('a@example.com')
    expect(useCloud.getState().authError).toBeNull()
  })

  it('requestLink shows the server words when it is refused, and sends nothing for a bad address', async () => {
    const t = setup()
    await t.controller.init()
    t.api.requestLink.mockRejectedValueOnce(new CloudError('rate_limited', 'Too many requests. Wait a minute and try again.', 429))
    await t.controller.requestLink('a@example.com')
    expect(useCloud.getState().authError).toBe('Too many requests. Wait a minute and try again.')
    expect(useCloud.getState().linkSentTo).toBeNull()
    t.api.requestLink.mockClear()
    await t.controller.requestLink('not-an-address')
    expect(t.api.requestLink).not.toHaveBeenCalled()
    expect(useCloud.getState().authError).toMatch(/有效的邮箱/)
  })

  it('verifyLink keeps the bearer token, turns sync on, and runs the first sync', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.verifyLink(TOKEN)
    expect(t.api.verifyLink).toHaveBeenCalledWith(TOKEN, expect.any(String))
    expect(t.state.secrets.get(tokenKey(DEFAULT_SERVER))).toBe('session-token')
    expect(t.state.settings.enabled).toBe(true)
    await vi.advanceTimersByTimeAsync(0) // the first run was started: let it finish
    expect(useCloud.getState()).toMatchObject({ phase: 'idle', linkSentTo: null, authError: null })
    expect(useCloud.getState().user?.email).toBe('a@example.com')
    expect(t.runSync).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('verifyLink keeps no token when the session is a cookie (the web app on its own server)', async () => {
    const t = setup()
    t.api.verifyLink.mockResolvedValueOnce({ token: null, user: { id: 'u1', email: 'a@example.com', plan: 'free' } })
    await t.controller.init()
    await t.controller.verifyLink(TOKEN)
    expect(t.state.secrets.size).toBe(0)
    expect(t.state.settings.enabled).toBe(true)
    t.controller.dispose()
  })

  it('an expired or used link says so in plain words and changes nothing', async () => {
    const t = setup()
    t.api.verifyLink.mockRejectedValueOnce(new CloudError('unauthorized', 'Sign in to continue.', 401))
    await t.controller.init()
    await t.controller.verifyLink(TOKEN)
    expect(useCloud.getState().authError).toMatch(/已过期|已被使用/)
    expect(t.state.settings.enabled).toBeUndefined()
    expect(t.state.secrets.size).toBe(0)
    expect(t.runSync).not.toHaveBeenCalled()
  })

  it('a link that arrives before the plugin is ready is handled as soon as it is', async () => {
    receiveLoginLink(TOKEN) // the page was opened from the email
    const t = setup()
    await t.controller.init()
    expect(t.api.peekLink).toHaveBeenCalledWith(TOKEN)
    expect(t.api.verifyLink).toHaveBeenCalledWith(TOKEN, expect.any(String))
    expect(useCloud.getState().pendingToken).toBeNull()
    t.controller.dispose()
  })

  it('sign_out_clears_token_and_base_cursor', async () => {
    const t = setup({ enabled: true })
    t.state.secrets.set(tokenKey(DEFAULT_SERVER), 'session-token')
    await t.controller.init()
    await t.controller.signOut()
    expect(t.api.logout).toHaveBeenCalled()
    expect(t.state.secrets.has(tokenKey(DEFAULT_SERVER))).toBe(false)
    expect(t.clearBase).toHaveBeenCalledTimes(1)
    expect(t.state.settings.enabled).toBe(false)
    expect(useCloud.getState()).toMatchObject({ phase: 'off', user: null, linkSentTo: null })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(t.runSync).not.toHaveBeenCalled()
  })

  it('sign out works without a network: the local sign-out is not blocked by the server', async () => {
    const t = setup({ enabled: true })
    t.state.secrets.set(tokenKey(DEFAULT_SERVER), 'session-token')
    t.api.logout.mockRejectedValueOnce(new CloudError('network', 'Cannot reach the sync server.'))
    await t.controller.init()
    await t.controller.signOut()
    expect(t.state.secrets.has(tokenKey(DEFAULT_SERVER))).toBe(false)
    expect(t.clearBase).toHaveBeenCalled()
  })
})

describe('a sign-in link is never used without consent', () => {
  beforeEach(() => localStorage.clear())

  it('a_link_for_an_account_you_did_not_ask_for_needs_your_consent', async () => {
    // Someone made a link for THEIR account and got you to open it: using it would copy your maps to their account.
    const t = setup()
    t.api.peekLink.mockResolvedValue({ email: 'attacker@evil.example' })
    t.confirm.mockResolvedValueOnce(false)
    await t.controller.init()
    await t.controller.signInWithLink(TOKEN)
    expect(t.confirm).toHaveBeenCalledTimes(1)
    const asked = t.confirm.mock.calls[0][0] as { title: string; body: string }
    expect(asked.title + asked.body).toContain('attacker@evil.example')
    expect(asked.body).toMatch(/本设备上的导图/)
    expect(t.api.verifyLink).not.toHaveBeenCalled()
    expect(t.state.settings.enabled).toBeUndefined()
    expect(t.state.secrets.size).toBe(0)
    expect(t.runSync).not.toHaveBeenCalled()
    expect(useCloud.getState().user).toBeNull()
  })

  it('goes on when the person agrees', async () => {
    const t = setup()
    t.api.peekLink.mockResolvedValue({ email: 'other@example.com' })
    await t.controller.init()
    await t.controller.signInWithLink(TOKEN)
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(t.api.verifyLink).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('a_link_you_asked_for_in_this_browser_signs_in_without_asking', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.requestLink('a@example.com') // the same address the link is for
    await t.controller.signInWithLink(TOKEN)
    expect(t.confirm).not.toHaveBeenCalled()
    expect(t.api.verifyLink).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('a link for another address than the one you asked for needs consent too', async () => {
    const t = setup()
    t.api.peekLink.mockResolvedValue({ email: 'someone-else@example.com' })
    t.confirm.mockResolvedValueOnce(false)
    await t.controller.init()
    await t.controller.requestLink('a@example.com')
    await t.controller.signInWithLink(TOKEN)
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(t.api.verifyLink).not.toHaveBeenCalled()
  })

  it('an_existing_session_is_never_replaced_silently', async () => {
    const t = setup({ enabled: true })
    await t.controller.init() // signed in as a@example.com
    await t.controller.requestLink('b@example.com') // even a link the person asked for
    t.api.peekLink.mockResolvedValue({ email: 'b@example.com' })
    t.confirm.mockResolvedValueOnce(false)
    await t.controller.signInWithLink(TOKEN)
    const asked = t.confirm.mock.calls[0][0] as { title: string; body: string }
    expect(asked.title + asked.body).toMatch(/b@example\.com/)
    expect(asked.body).toMatch(/a@example\.com/) // names the account that would be left
    expect(t.api.verifyLink).not.toHaveBeenCalled()
    expect(useCloud.getState().user?.email).toBe('a@example.com') // still signed in as before
    t.controller.dispose()
  })

  it('an expired or used link is reported before anyone is asked anything', async () => {
    const t = setup()
    t.api.peekLink.mockRejectedValue(new CloudError('unauthorized', 'Sign in to continue.', 401))
    await t.controller.init()
    await t.controller.signInWithLink(TOKEN)
    expect(useCloud.getState().authError).toMatch(/已过期|已被使用/)
    expect(t.confirm).not.toHaveBeenCalled()
    expect(t.api.verifyLink).not.toHaveBeenCalled()
  })

  it('a link that arrives from the address goes through the same check', async () => {
    receiveLoginLink(TOKEN)
    const t = setup()
    t.api.peekLink.mockResolvedValue({ email: 'attacker@evil.example' })
    t.confirm.mockResolvedValueOnce(false)
    await t.controller.init()
    expect(t.confirm).toHaveBeenCalledTimes(1)
    expect(t.api.verifyLink).not.toHaveBeenCalled()
    expect(useCloud.getState().pendingToken).toBeNull() // used up either way: the token is not kept around
  })

  it('the memory of which address you asked for lasts 30 minutes and is per address', () => {
    const now = 1_000_000
    rememberRequest('A@Example.com ', now)
    expect(wasRequestedHere('a@example.com', now + 29 * 60_000)).toBe(true)
    expect(wasRequestedHere('a@example.com', now + 31 * 60_000)).toBe(false)
    expect(wasRequestedHere('b@example.com', now)).toBe(false)
  })
})

describe('the token belongs to the server that issued it', () => {
  it('tokenKey is per server address, whatever the writing of it', () => {
    expect(tokenKey('https://sync.example.org')).toBe(tokenKey('https://sync.example.org/'))
    expect(tokenKey('https://sync.example.org')).not.toBe(tokenKey('https://evil.example'))
    expect(tokenKey('https://sync.example.org')).not.toBe(tokenKey('https://sync.example.org:8443'))
  })

  it('changing_the_server_forgets_the_account_the_token_and_the_merge_bases', async () => {
    const t = setup({ enabled: true, serverUrl: 'https://one.example' })
    t.state.secrets.set(tokenKey('https://one.example'), 'token-of-one')
    await t.controller.init()
    await t.controller.saveSettings({ serverUrl: 'https://two.example' })
    expect(t.state.secrets.has(tokenKey('https://one.example'))).toBe(false)
    expect(t.state.secrets.size).toBe(0) // nothing that could be sent to the new server
    expect(t.clearBase).toHaveBeenCalledTimes(1) // revisions and the cursor of one server mean nothing to another
    expect(t.state.settings).toMatchObject({ enabled: false, serverUrl: 'https://two.example' })
    expect(useCloud.getState()).toMatchObject({ phase: 'off', user: null })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(t.runSync).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('changing the server when not signed in makes no call to the old server', async () => {
    // there is no session to end, and the old server may be slow or gone: the new address must apply at once
    const t = setup({ serverUrl: 'https://one.example' })
    await t.controller.init()
    await t.controller.saveSettings({ serverUrl: 'https://two.example' })
    expect(t.api.logout).not.toHaveBeenCalled()
    expect(t.state.settings.serverUrl).toBe('https://two.example')
  })

  it('ending the session on the old server never holds up the change', async () => {
    const t = setup({ enabled: true, serverUrl: 'https://one.example' })
    t.state.secrets.set(tokenKey('https://one.example'), 'token-of-one')
    t.api.logout.mockReturnValue(new Promise(() => {})) // the old server never answers
    await t.controller.init()
    await t.controller.saveSettings({ serverUrl: 'https://two.example' }) // must finish anyway
    expect(t.api.logout).toHaveBeenCalledTimes(1)
    expect(t.state.settings.serverUrl).toBe('https://two.example')
    t.controller.dispose()
  })

  it('saving the same address again (or other settings) keeps the account', async () => {
    const t = setup({ enabled: true, serverUrl: 'https://one.example' })
    t.state.secrets.set(tokenKey('https://one.example'), 'token-of-one')
    await t.controller.init()
    await t.controller.saveSettings({ serverUrl: 'https://one.example/' })
    await t.controller.saveSettings({ intervalMin: 15 })
    expect(t.state.secrets.get(tokenKey('https://one.example'))).toBe('token-of-one')
    expect(t.clearBase).not.toHaveBeenCalled()
    expect(t.state.settings.enabled).toBe(true)
    t.controller.dispose()
  })
})

const paidUser = { ...user, plan: 'paid', billing: { enabled: true, customer: true } }
const freeUser = { ...user, plan: 'free', billing: { enabled: true, customer: false } }

describe('plans and billing', () => {
  it('upgrade opens the payment page it was given', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    await t.controller.init()
    await t.controller.upgrade()
    expect(t.api.billingCheckout).toHaveBeenCalledTimes(1)
    expect(t.openUrl).toHaveBeenCalledWith('https://checkout.stripe.test/c/pay_1')
    t.controller.dispose()
  })

  it('manage plan opens the billing page', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    await t.controller.init()
    await t.controller.managePlan()
    expect(t.openUrl).toHaveBeenCalledWith('https://billing.stripe.test/p/1')
    t.controller.dispose()
  })

  it('a payment service that is down says so in plain words and opens nothing', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    t.api.billingCheckout.mockRejectedValueOnce(new CloudError('server', 'The payment service did not answer. Try again in a moment.', 502))
    await t.controller.init()
    await t.controller.upgrade()
    expect(t.toasts.join('\n')).toContain('The payment service did not answer')
    expect(t.openUrl).not.toHaveBeenCalled()
    expect(useCloud.getState().busy).toBe(false)
    t.controller.dispose()
  })

  it('after the payment page was opened, the plan is watched, and a message says when it changed', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    t.api.me.mockResolvedValue(freeUser as never)
    await t.controller.init()
    await t.controller.upgrade()
    t.api.me.mockClear()
    t.api.me.mockResolvedValueOnce(freeUser as never).mockResolvedValueOnce(freeUser as never).mockResolvedValue(paidUser as never)
    await vi.advanceTimersByTimeAsync(5000 * 3)
    expect(useCloud.getState().user?.plan).toBe('paid')
    expect(t.toasts.join('\n')).toMatch(/付费套餐|感谢/)
    t.api.me.mockClear()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(t.api.me).not.toHaveBeenCalled() // it stopped looking once it saw the change
    t.controller.dispose()
  })

  it('it gives up after two minutes if nothing changed (the person may not have paid)', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    t.api.me.mockResolvedValue(freeUser as never)
    await t.controller.init()
    await t.controller.upgrade()
    t.api.me.mockClear()
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 6000)
    const calls = t.api.me.mock.calls.length
    expect(calls).toBeGreaterThan(10)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(t.api.me.mock.calls.length).toBe(calls)
    expect(t.toasts.join('\n')).not.toMatch(/付费套餐/)
    t.controller.dispose()
  })

  it('signing out stops the watching', async () => {
    const t = setup({ enabled: true, intervalMin: 0 })
    t.api.me.mockResolvedValue(freeUser as never)
    await t.controller.init()
    await t.controller.upgrade()
    await t.controller.signOut()
    t.api.me.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.api.me).not.toHaveBeenCalled()
  })
})

describe('passkeys', () => {
  it('signing in with a passkey asks the server for a challenge, lets the device answer, and signs in', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.signInWithPasskey()
    expect(t.browser.get).toHaveBeenCalledWith({ publicKey: { challenge: 'c' } })
    expect(t.api.passkeyLoginFinish).toHaveBeenCalledWith('cid', { id: 'assertion' }, expect.any(String))
    expect(t.state.secrets.get(tokenKey(DEFAULT_SERVER))).toBe('passkey-session')
    expect(t.state.settings.enabled).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(useCloud.getState()).toMatchObject({ phase: 'idle', authError: null })
    expect(t.runSync).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('a cancelled prompt is not an error message', async () => {
    const t = setup()
    t.browser.get.mockRejectedValueOnce(Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' }))
    await t.controller.init()
    await t.controller.signInWithPasskey()
    expect(useCloud.getState().authError).toBeNull()
    expect(t.api.passkeyLoginFinish).not.toHaveBeenCalled()
    expect(useCloud.getState().busy).toBe(false)
  })

  it('a passkey the server does not accept says so and points to the email link', async () => {
    const t = setup()
    t.api.passkeyLoginFinish.mockRejectedValueOnce(new CloudError('unauthorized', 'Sign in to continue.', 401))
    await t.controller.init()
    await t.controller.signInWithPasskey()
    expect(useCloud.getState().authError).toMatch(/未被接受|邮件链接/)
    expect(t.state.settings.enabled).toBeUndefined()
    expect(t.state.secrets.size).toBe(0)
  })

  it('does nothing where passkeys are not supported (the desktop app)', async () => {
    const t = setup()
    t.browser.supported = false
    await t.controller.init()
    await t.controller.signInWithPasskey()
    expect(t.api.passkeyLoginStart).not.toHaveBeenCalled()
    expect(useCloud.getState().authError).toMatch(/不支持|邮件链接/)
  })

  it('adding a passkey registers it with the name given and refreshes the list', async () => {
    const t = setup({ enabled: true })
    await t.controller.init()
    await t.controller.addPasskey('  My phone ')
    expect(t.browser.create).toHaveBeenCalledWith({ publicKey: { challenge: 'c' } })
    expect(t.api.passkeyRegisterFinish).toHaveBeenCalledWith({ id: 'new-credential' }, 'My phone')
    expect(useCloud.getState().passkeys.map((p) => p.name)).toEqual(['My phone'])
    t.controller.dispose()
  })

  it('removing a passkey asks first, then removes it and refreshes the list', async () => {
    const t = setup({ enabled: true })
    await t.controller.init()
    await t.controller.refreshPasskeys()
    t.confirm.mockResolvedValueOnce(false)
    await t.controller.removePasskey('3f9c6f7e-1a2b-4c3d-8e9f-0123456789ab', 'My phone')
    expect(t.api.removePasskey).not.toHaveBeenCalled()
    await t.controller.removePasskey('3f9c6f7e-1a2b-4c3d-8e9f-0123456789ab', 'My phone')
    expect(t.api.removePasskey).toHaveBeenCalledWith('3f9c6f7e-1a2b-4c3d-8e9f-0123456789ab')
    t.controller.dispose()
  })

  it('a passkey that was cancelled while adding leaves no error and no entry', async () => {
    const t = setup({ enabled: true })
    t.browser.create.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }))
    await t.controller.init()
    await t.controller.addPasskey('Phone')
    expect(useCloud.getState().authError).toBeNull()
    expect(t.api.passkeyRegisterFinish).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('signing out forgets the passkey list', async () => {
    const t = setup({ enabled: true })
    await t.controller.init()
    await t.controller.refreshPasskeys()
    expect(useCloud.getState().passkeys).toHaveLength(1)
    await t.controller.signOut()
    expect(useCloud.getState().passkeys).toEqual([])
  })
})

describe('the merge bases belong to one account', () => {
  const as = (id: string, email: string) => ({ token: 'tok' as string | null, user: { id, email, plan: 'free' } })

  it('signing in as a different account clears the bases and the cursor of the old one', async () => {
    // The cursor of account A would skip changes of account B, and the revisions of A mean nothing to B.
    const t = setup({ enabled: true, accountId: 'user-a' })
    t.api.verifyLink.mockResolvedValueOnce(as('user-b', 'b@example.com'))
    await t.controller.init()
    t.clearBase.mockClear()
    await t.controller.verifyLink(TOKEN)
    expect(t.clearBase).toHaveBeenCalledTimes(1)
    expect(t.state.settings.accountId).toBe('user-b')
    t.controller.dispose()
  })

  it('signing in again as the same account keeps the bases (the session only expired)', async () => {
    const t = setup({ enabled: true, accountId: 'user-a' })
    t.api.verifyLink.mockResolvedValueOnce(as('user-a', 'a@example.com'))
    await t.controller.init()
    t.clearBase.mockClear()
    await t.controller.verifyLink(TOKEN)
    expect(t.clearBase).not.toHaveBeenCalled()
    expect(t.state.settings.accountId).toBe('user-a')
    t.controller.dispose()
  })

  it('the first sign-in on a device starts from empty bases', async () => {
    const t = setup()
    await t.controller.init()
    t.clearBase.mockClear()
    await t.controller.verifyLink(TOKEN)
    expect(t.clearBase).toHaveBeenCalledTimes(1)
    expect(t.state.settings.accountId).toBe('u1')
    t.controller.dispose()
  })

  it('a passkey sign-in as another account clears them too', async () => {
    const t = setup({ enabled: true, accountId: 'user-a' })
    t.api.passkeyLoginFinish.mockResolvedValueOnce(as('user-b', 'b@example.com'))
    await t.controller.init()
    t.clearBase.mockClear()
    await t.controller.signInWithPasskey()
    expect(t.clearBase).toHaveBeenCalledTimes(1)
    t.controller.dispose()
  })

  it('signing out forgets the account, so the next sign-in starts clean', async () => {
    const t = setup({ enabled: true, accountId: 'user-a' })
    await t.controller.init()
    await t.controller.signOut()
    expect(t.state.settings.accountId).toBe('')
  })

  it('changing the server forgets the account', async () => {
    const t = setup({ enabled: true, serverUrl: 'https://one.example', accountId: 'user-a' })
    await t.controller.init()
    await t.controller.saveSettings({ serverUrl: 'https://two.example' })
    expect(t.state.settings.accountId).toBe('')
  })
})

describe('one sync provider at a time', () => {
  it('enabling_cloud_disables_git_sync', async () => {
    const disconnect = vi.fn(async () => {})
    setGit({ disconnect } as never)
    useSync.setState({ settings: { ...GIT_DEFAULTS, enabled: true, remoteUrl: 'git@example.com:v.git' } })
    const t = setup()
    await t.controller.init()
    await t.controller.verifyLink(TOKEN)
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(getGit()).not.toBeNull()
    t.controller.dispose()
  })

  it('does not touch Git sync when it is off', async () => {
    const disconnect = vi.fn(async () => {})
    setGit({ disconnect } as never)
    const t = setup()
    await t.controller.init()
    await t.controller.verifyLink(TOKEN)
    expect(disconnect).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('disableCloudSync turns the running controller off and leaves the account signed in', async () => {
    const t = setup({ enabled: true })
    setCloudController(t.controller)
    await t.controller.init()
    await disableCloudSync()
    expect(t.state.settings.enabled).toBe(false)
    expect(useCloud.getState().phase).toBe('off')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.runSync).not.toHaveBeenCalled()
    expect(getCloudController()).toBe(t.controller)
  })
})

describe('what the user is told after a run', () => {
  it('refreshes the library and reloads the open map when it changed', async () => {
    const t = setup({ enabled: true }, vi.fn(async () => ok({ pulled: true, changedMapIds: ['open1', 'other'] })))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.ctx.library.refresh).toHaveBeenCalled()
    expect(t.ctx.docs.reloadOpen).toHaveBeenCalled()
    expect(t.toasts.some((x) => /更新 2 个导图/.test(x))).toBe(true)
    t.controller.dispose()
  })

  it('names the maps that could not sync, in plain words, and says when the plan is full', async () => {
    const failed = [{ id: 'm1', code: 'too_large' as const, error: 'This map is larger than 5 MB.' }, { id: 'm2', code: 'quota_exceeded' as const, error: 'You have used all the storage of your plan.' }]
    const t = setup({ enabled: true }, vi.fn(async () => ok({ failed })))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    expect(useCloud.getState().lastResult?.failed).toHaveLength(2)
    expect(t.toasts.join('\n')).toMatch(/2 个导图无法同步/)
    expect(t.toasts.join('\n')).toMatch(/套餐/)
    t.controller.dispose()
  })

  it('tells about merged conflicts like Git sync does', async () => {
    const t = setup({ enabled: true }, vi.fn(async () => ok({ merged: 1, conflicts: 2, changedMapIds: ['x'] })))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.toasts.join('\n')).toMatch(/2 处编辑重叠/)
    t.controller.dispose()
  })

  it('a manual run says what it did, a quiet one says nothing', async () => {
    const t = setup({ enabled: true, intervalMin: 0 }, vi.fn(async () => ok()))
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(3000)
    expect(t.toasts).toEqual([])
    await t.controller.sync('manual')
    expect(t.toasts.join('\n')).toMatch(/已是最新状态/)
    t.controller.dispose()
  })
})

describe('parseLinkToken', () => {
  it('takes the token from the whole link, from a link without the address, or from the bare token', () => {
    expect(parseLinkToken(`https://mindroot.app/app/#/auth/${TOKEN}`)).toBe(TOKEN)
    expect(parseLinkToken(`  #/auth/${TOKEN}\n`)).toBe(TOKEN)
    expect(parseLinkToken(TOKEN)).toBe(TOKEN)
    expect(parseLinkToken(`https://sync.example.org/app/#/auth/${TOKEN}?x=1`)).toBe(TOKEN)
  })

  it('refuses anything else', () => {
    for (const bad of ['', 'hello', 'https://mindroot.app/app/', 'A'.repeat(42), 'A'.repeat(44), `#/auth/${'A'.repeat(10)}`, 'A'.repeat(42) + '!']) {
      expect(parseLinkToken(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('defaults', () => {
  it('start off, with the public server and the same timing as Git sync', () => {
    expect(DEFAULTS).toEqual({ enabled: false, serverUrl: 'https://mindroot.app', intervalMin: 5, onChange: true, onQuit: true, accountId: '' })
  })
})
