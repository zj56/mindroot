import { describe, expect, it, vi } from 'vitest'

// the Git work itself is not under test: only what `connect` does around it
vi.mock('../src/sync/engine', async (orig) => ({
  ...(await orig<typeof import('../src/sync/engine')>()),
  connectRemote: vi.fn(async () => {}),
  syncOnce: vi.fn(async () => ({ ok: true, committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [] })),
}))

import { setCloudController } from '../src/plugins/builtin/cloud/controller'
import { useCloud } from '../src/plugins/builtin/cloud/state'
import { SyncController } from '../src/plugins/builtin/sync/controller'
import type { PluginContext } from '../src/plugins/types'

function gitCtx() {
  return {
    settings: { get: async (d: object) => d, set: async () => {} },
    native: { invoke: async () => 'ok' },
    events: { on: () => ({ dispose() {} }) },
    commands: { register: () => ({ dispose() {} }) },
    ui: { toast: () => {}, openSettings: () => {} },
    library: { refresh: async () => {} },
    docs: { openId: () => null, flush: async () => {}, pauseSaves: () => () => {}, reloadOpen: async () => {} },
  } as unknown as PluginContext
}

describe('connecting Git sync', () => {
  it('git_connect_turns_cloud_sync_off', async () => {
    const disable = vi.fn(async () => {})
    setCloudController({ disable } as never)
    useCloud.setState({ settings: { ...useCloud.getState().settings, enabled: true } })
    await new SyncController(gitCtx()).connect('git@github.com:you/vault.git', 'main')
    expect(disable).toHaveBeenCalledTimes(1)
  })

  it('leaves cloud sync alone when it is off', async () => {
    const disable = vi.fn(async () => {})
    setCloudController({ disable } as never)
    useCloud.setState({ settings: { ...useCloud.getState().settings, enabled: false } })
    await new SyncController(gitCtx()).connect('git@github.com:you/vault.git', 'main')
    expect(disable).not.toHaveBeenCalled()
  })

  it('does not turn cloud sync off when the Git address is refused', async () => {
    const disable = vi.fn(async () => {})
    setCloudController({ disable } as never)
    useCloud.setState({ settings: { ...useCloud.getState().settings, enabled: true } })
    await expect(new SyncController(gitCtx()).connect('not an address', 'main')).rejects.toThrow()
    expect(disable).not.toHaveBeenCalled()
  })
})
