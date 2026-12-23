import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubSyncResult } from '../src/sync/github'
import { GitHubController, disableGitHubSync, getGitHubController, setGitHubController } from '../src/plugins/builtin/github/controller'
import { DEFAULTS, TOKEN_STORAGE_KEY, useGitHub } from '../src/plugins/builtin/github/state'
import { useCloud } from '../src/plugins/builtin/cloud/state'
import { DEFAULTS as GIT_DEFAULTS, useSync } from '../src/plugins/builtin/sync/state'
import { setCloudController } from '../src/plugins/builtin/cloud/controller'
import { setController as setGit } from '../src/plugins/builtin/sync/controller'
import type { PluginContext } from '../src/plugins/types'

const ok = (extra: Partial<GitHubSyncResult> = {}): GitHubSyncResult => ({
  ok: true,
  committed: false,
  pulled: false,
  pushed: false,
  merged: 0,
  conflicts: 0,
  rescued: 0,
  copies: 0,
  changedMapIds: [],
  ...extra,
})

function fakeCtx(saved: object = {}, initialSecrets: Record<string, string> = {}) {
  const handlers: Record<string, ((p?: unknown) => unknown)[]> = {}
  const state = { settings: { ...saved } as Record<string, unknown>, secrets: new Map<string, string>(Object.entries(initialSecrets)) }
  const toasts: string[] = []
  const ctx = {
    manifest: { id: 'mindroot.github' },
    isDesktop: false,
    settings: { get: async (d: object) => ({ ...d, ...state.settings }), set: async (v: object) => void (state.settings = { ...v }) },
    secrets: {
      get: async (k: string) => state.secrets.get(k) ?? null,
      set: async (k: string, v: string) => void state.secrets.set(k, v),
      remove: async (k: string) => void state.secrets.delete(k),
    },
    commands: { register: () => ({ dispose() {} }) },
    status: { register: () => ({ dispose() {} }) },
    settingsPanel: { register: () => ({ dispose() {} }) },
    events: { on: (e: string, h: (p?: unknown) => unknown) => ((handlers[e] ??= []).push(h), { dispose() {} }) },
    ui: { toast: (t: string) => void toasts.push(t), confirm: async () => true, openSettings: vi.fn(), prompt: async () => null },
    library: { refresh: vi.fn(async () => {}) },
    docs: { openId: () => null, flush: vi.fn(async () => {}), pauseSaves: () => () => {}, reloadOpen: vi.fn(async () => {}) },
  } as unknown as PluginContext
  const emit = async (e: string, p?: unknown) => {
    for (const h of handlers[e] ?? []) await h(p)
  }
  return { ctx, emit, state, toasts }
}

const created: GitHubController[] = []

function setup(
  saved: object = {},
  initialSecrets: Record<string, string> = {},
  runSync = vi.fn(async (_deps: unknown): Promise<GitHubSyncResult> => ok({ pushedMaps: 1, pushed: true })),
) {
  const c = fakeCtx(saved, initialSecrets)
  const clearBase = vi.fn(async () => {})
  const controller = new GitHubController(c.ctx, { runSync, clearBase, makeRemote: () => ({}) as never })
  created.push(controller)
  setGitHubController(controller)
  return { ...c, runSync, clearBase, controller }
}

const input = { owner: 'zj56', repo: 'mindroot', branch: 'main', dir: 'maps', token: 'ghp_secret', rememberToken: true }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useGitHub.setState({ ...useGitHub.getInitialState() })
  useCloud.setState({ ...useCloud.getInitialState() })
  useSync.setState({ settings: GIT_DEFAULTS })
  setCloudController(null)
  setGit(null)
  setGitHubController(null)
})

afterEach(() => {
  for (const c of created.splice(0)) c.dispose()
  vi.useRealTimers()
})

describe('GitHubController', () => {
  it('connect_saves_the_repo_stores_the_token_and_syncs', async () => {
    const t = setup()
    await t.controller.init()
    const res = await t.controller.connect(input)
    expect(res).toMatchObject({ ok: true, pushedMaps: 1 })
    const s = useGitHub.getState()
    expect(s.settings).toMatchObject({ owner: 'zj56', repo: 'mindroot', branch: 'main', dir: 'maps', enabled: true })
    expect(s.hasToken).toBe(true)
    expect(s.phase).toBe('idle')
    expect(s.lastResult?.pushedMaps).toBe(1)
    expect(t.state.secrets.get('token')).toBe('ghp_secret')
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe('ghp_secret')
    expect(JSON.stringify(t.state.settings)).not.toContain('ghp_secret')
    expect(t.runSync).toHaveBeenCalledTimes(1)
    expect(t.runSync.mock.calls[0][0]).toMatchObject({ dir: 'maps' })
    t.controller.dispose()
  })

  it('remember_false_keeps_the_token_only_for_this_tab', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.connect({ ...input, rememberToken: false })
    expect(t.state.secrets.get('token')).toBe('ghp_secret')
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    t.controller.dispose()
  })

  it('bad_repository_names_are_rejected_before_saving_anything', async () => {
    const t = setup()
    await t.controller.init()
    await expect(t.controller.connect({ ...input, owner: 'bad owner' })).rejects.toThrow('仓库所有者')
    await expect(t.controller.connect({ ...input, dir: '../x' })).rejects.toThrow('目录名')
    expect(useGitHub.getState().settings.enabled).toBe(false)
    expect(t.state.secrets.has('token')).toBe(false)
    expect(t.runSync).not.toHaveBeenCalled()
    t.controller.dispose()
  })

  it('changing_the_repository_forgets_the_old_merge_bases', async () => {
    const t = setup({ ...DEFAULTS, enabled: true, owner: 'a', repo: 'r', branch: 'main', dir: 'maps' }, { token: 'ghp_secret' })
    await t.controller.init()
    await t.controller.connect(input)
    expect(t.clearBase).toHaveBeenCalledWith('a/r@main:maps')
    t.controller.dispose()
  })

  it('edits_sync_after_a_minute_and_the_timer_keeps_running', async () => {
    const t = setup({ ...DEFAULTS, enabled: true, intervalMin: 5, onChange: true }, { token: 'ghp_secret' })
    await t.controller.init()
    await vi.advanceTimersByTimeAsync(4000) // startup sync
    expect(t.runSync).toHaveBeenCalledTimes(1)
    t.runSync.mockClear()
    await t.emit('doc:saved')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(t.runSync).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(t.runSync).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(t.runSync).toHaveBeenCalledTimes(2)
    t.controller.dispose()
  })

  it('disconnect_removes_the_token_and_turns_sync_off', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.connect(input)
    await t.controller.disconnect()
    expect(t.state.secrets.has('token')).toBe(false)
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull()
    expect(useGitHub.getState().settings.enabled).toBe(false)
    expect(useGitHub.getState().hasToken).toBe(false)
    expect(useGitHub.getState().phase).toBe('off')
    t.controller.dispose()
  })

  it('another_sync_provider_turns_github_sync_off_but_keeps_the_token', async () => {
    const t = setup()
    await t.controller.init()
    await t.controller.connect(input)
    await disableGitHubSync()
    expect(useGitHub.getState().settings.enabled).toBe(false)
    expect(useGitHub.getState().phase).toBe('off')
    expect(t.state.secrets.get('token')).toBe('ghp_secret')
    expect(getGitHubController()).toBe(t.controller)
    t.controller.dispose()
  })

  it('a_manual_sync_without_a_token_fails_in_plain_words', async () => {
    const t = setup()
    await t.controller.init()
    await expect(t.controller.sync('manual')).rejects.toThrow('请先在设置中填写 GitHub Token')
    t.controller.dispose()
  })
})
