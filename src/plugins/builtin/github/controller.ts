import { githubSyncOnce, type GitHubRemote, type GitHubSyncResult } from '../../../sync/github'
import { GitHubApi } from '../../../sync/githubApi'
import { clearGitHubBase, idbGitHubBaseStore } from '../../../sync/githubBaseStore'
import { storeLocal } from '../../../sync/cloudLocal'
import type { PluginContext } from '../../types'
import { DEFAULTS, namespaceOf, TOKEN_KEY, TOKEN_STORAGE_KEY, useGitHub, type GitHubSettings } from './state'

const DEBOUNCE_MS = 60_000
const STARTUP_DELAY_MS = 4_000
const NAME_RE = /^[A-Za-z0-9_.-]+$/

export interface GitHubControllerOptions {
  /** For tests: the remote to use instead of the real GitHub API. */
  makeRemote?: (settings: GitHubSettings, token: string) => GitHubRemote
  /** For tests: the sync run. */
  runSync?: typeof githubSyncOnce
  /** For tests: forget the merge bases. */
  clearBase?: typeof clearGitHubBase
}

export interface GitHubConnectInput {
  owner: string
  repo: string
  branch: string
  dir: string
  token: string
  rememberToken: boolean
}

function cleanDir(raw: string): string {
  return (raw ?? '').trim().replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/')
}

function normalize(s: GitHubSettings): GitHubSettings {
  return {
    ...s,
    owner: s.owner?.trim() || DEFAULTS.owner,
    repo: s.repo?.trim() || DEFAULTS.repo,
    branch: s.branch?.trim() || DEFAULTS.branch,
    dir: cleanDir(s.dir) || DEFAULTS.dir,
    intervalMin: [0, 5, 15, 30, 60].includes(s.intervalMin) ? s.intervalMin : 0,
  }
}

export class GitHubController {
  private running: Promise<GitHubSyncResult | null> | null = null
  private again = false
  private timer: ReturnType<typeof setInterval> | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private startup: ReturnType<typeof setTimeout> | null = null

  constructor(private ctx: PluginContext, private opts: GitHubControllerOptions = {}) {}

  async init() {
    const settings = normalize(await this.ctx.settings.get(DEFAULTS))
    const token = await this.readStoredToken(settings)
    if (token) await this.ctx.secrets?.set(TOKEN_KEY, token)
    useGitHub.setState({
      settings,
      loaded: true,
      hasToken: !!token,
      phase: settings.enabled && token ? 'idle' : 'off',
      error: null,
    })
    this.ctx.events.on('doc:saved', () => this.onSaved())
    this.ctx.commands.register({ id: 'sync-now', title: '立即同步（GitHub）', run: () => void this.sync('manual') })
    this.ctx.commands.register({ id: 'settings', title: 'GitHub 同步设置…', run: () => this.ctx.ui.openSettings('mindroot.github') })
    if (settings.enabled && token) {
      this.reschedule()
      this.startup = setTimeout(() => void this.sync('startup'), STARTUP_DELAY_MS)
    }
  }

  dispose() {
    this.clearTimers()
  }

  private clearTimers() {
    if (this.timer) clearInterval(this.timer)
    if (this.debounce) clearTimeout(this.debounce)
    if (this.startup) clearTimeout(this.startup)
    this.timer = this.debounce = this.startup = null
  }

  // ---- token ----

  /** The tab's copy first; a remembered token (localStorage) only when the user chose to keep one. */
  private async readStoredToken(settings: GitHubSettings): Promise<string> {
    const fromTab = (await this.ctx.secrets?.get(TOKEN_KEY)) ?? ''
    if (fromTab) return fromTab
    if (!settings.rememberToken) return ''
    try {
      return localStorage.getItem(TOKEN_STORAGE_KEY) ?? ''
    } catch {
      return ''
    }
  }

  private async writeToken(token: string, remember: boolean) {
    if (token) await this.ctx.secrets?.set(TOKEN_KEY, token)
    else await this.ctx.secrets?.remove(TOKEN_KEY)
    try {
      if (token && remember) localStorage.setItem(TOKEN_STORAGE_KEY, token)
      else localStorage.removeItem(TOKEN_STORAGE_KEY)
    } catch {
      /* private window: the tab copy still works */
    }
  }

  // ---- settings ----

  async saveSettings(patch: Partial<GitHubSettings>) {
    const current = useGitHub.getState().settings
    const next = normalize({ ...current, ...patch })
    if (namespaceOf(next) !== namespaceOf(current)) {
      // Another repository/branch/folder: what was agreed with the old one would make every save wrong.
      await (this.opts.clearBase ?? clearGitHubBase)(namespaceOf(current))
    }
    if (current.rememberToken && !next.rememberToken) {
      // Stop keeping the token in this browser: keep it for this tab only.
      const token = await this.readStoredToken(current)
      if (token) await this.writeToken(token, false)
    }
    await this.ctx.settings.set(next)
    useGitHub.setState({ settings: next })
    this.reschedule()
    return next
  }

  private reschedule() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const { settings, hasToken } = useGitHub.getState()
    if (settings.enabled && hasToken && settings.intervalMin > 0) {
      this.timer = setInterval(() => void this.sync('timer'), settings.intervalMin * 60_000)
    }
  }

  /** Save the form, keep the token, turn sync on and run it now. Throws with a readable message on bad input. */
  async connect(input: GitHubConnectInput): Promise<GitHubSyncResult | null> {
    const owner = input.owner.trim()
    const repo = input.repo.trim()
    const branch = input.branch.trim()
    const dir = cleanDir(input.dir)
    if (!NAME_RE.test(owner)) throw new Error('仓库所有者（owner）只能包含字母、数字、-、_ 和 .。')
    if (!NAME_RE.test(repo)) throw new Error('仓库名只能包含字母、数字、-、_ 和 .。')
    if (!branch || /\s/.test(branch) || branch.startsWith('-')) throw new Error('请输入有效的分支名称，例如 main。')
    if (!dir) throw new Error('请输入仓库中的目录名，例如 maps。')
    if (dir.split('/').some((seg) => !seg || seg === '.' || seg === '..')) throw new Error('目录名格式不正确，不能包含 . 或 ..。')

    const current = useGitHub.getState().settings
    const typed = input.token.trim()
    const token = typed || (await this.readStoredToken(current))
    if (!token) throw new Error('请输入 GitHub Token。')

    // A vault uses one sync provider: cloud sync and desktop Git sync go off.
    await (await import('../cloud/controller')).disableCloudSync()
    const syncState = await import('../sync/state')
    if (syncState.useSync.getState().settings.enabled) {
      const syncController = await import('../sync/controller')
      await syncController.getController()?.disconnect()
    }

    const next = await this.saveSettings({ owner, repo, branch, dir, enabled: true, rememberToken: input.rememberToken })
    await this.writeToken(token, next.rememberToken)
    useGitHub.setState({ hasToken: true, phase: 'idle', error: null, progress: null })
    this.reschedule()
    return this.sync('manual')
  }

  /** Stop automatic sync but keep the settings and the token (another sync provider was turned on). */
  async disable() {
    const next = await this.saveSettings({ enabled: false })
    this.clearTimers()
    useGitHub.setState({ settings: next, phase: 'off', error: null, progress: null })
  }

  /** Forget the token on this device. The maps and the repository stay as they are. */
  async disconnect() {
    this.clearTimers()
    await this.writeToken('', false)
    const next = await this.saveSettings({ enabled: false })
    useGitHub.setState({ settings: next, hasToken: false, phase: 'off', error: null, progress: null, lastResult: null, lastSyncAt: null })
  }

  // ---- sync ----

  private onSaved() {
    const { settings, hasToken } = useGitHub.getState()
    if (!settings.enabled || !settings.onChange || !hasToken) return
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => void this.sync('change'), DEBOUNCE_MS)
  }

  sync(reason: 'manual' | 'startup' | 'timer' | 'change'): Promise<GitHubSyncResult | null> {
    if (!useGitHub.getState().hasToken) {
      if (reason === 'manual') return Promise.reject(new Error('请先在设置中填写 GitHub Token。'))
      return Promise.resolve(null)
    }
    if (this.running) {
      this.again = true // a change made during a run gets its own run
      return this.running
    }
    this.running = this.run(reason).finally(() => {
      this.running = null
      if (this.again) {
        this.again = false
        void this.sync('change')
      }
    })
    return this.running
  }

  private async run(reason: string): Promise<GitHubSyncResult> {
    useGitHub.setState({ phase: 'syncing', error: null, progress: '正在准备同步…' })
    let res: GitHubSyncResult
    try {
      await this.ctx.docs.flush() // what you see is what is sent
      const { settings } = useGitHub.getState()
      const token = await this.readStoredToken(settings)
      if (!token) {
        useGitHub.setState({ hasToken: false })
        throw new Error('GitHub Token 已失效，请重新填写。')
      }
      const remote = this.opts.makeRemote
        ? this.opts.makeRemote(settings, token)
        : new GitHubApi({ token, owner: settings.owner, repo: settings.repo, branch: settings.branch })
      res = await (this.opts.runSync ?? githubSyncOnce)({
        remote,
        local: storeLocal(),
        base: idbGitHubBaseStore(namespaceOf(settings)),
        dir: settings.dir,
        pauseSaves: () => this.ctx.docs.pauseSaves(),
        onProgress: (text) => useGitHub.setState({ progress: text }),
      })
    } catch (e) {
      res = {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [],
      }
    }
    useGitHub.setState((s) => ({
      phase: res.ok ? 'idle' : 'error',
      error: res.ok ? null : (res.error ?? '同步失败'),
      progress: null,
      lastSyncAt: res.ok ? Date.now() : s.lastSyncAt,
      lastResult: res,
    }))
    await this.afterSync(res, reason)
    return res
  }

  private async afterSync(res: GitHubSyncResult, reason: string) {
    const manual = reason === 'manual'
    if (!res.ok) {
      if (manual) this.ctx.ui.toast(res.error ?? '同步失败', 'error')
      return
    }
    if (res.changedMapIds.length) {
      await this.ctx.library.refresh()
      const open = this.ctx.docs.openId()
      if (open && res.changedMapIds.includes(open)) await this.ctx.docs.reloadOpen()
    }
    const failed = res.failed ?? []
    if (failed.length) this.ctx.ui.toast(`${failed.length} 个导图无法同步：${failed[0].error}`, 'error')
    if (res.conflicts > 0) this.ctx.ui.toast(`已合并仓库中的更改。有 ${res.conflicts} 处编辑重叠，已保留较新的修改。`, 'info')
    if (res.rescued > 0) this.ctx.ui.toast(`由于移动操作冲突，${res.rescued} 个节点已移至中心主题。`, 'info')
    if (manual) {
      const parts: string[] = []
      if (res.pulledMaps) parts.push(`从仓库更新 ${res.pulledMaps} 个导图`)
      if (res.pushedMaps) parts.push(`向仓库上传 ${res.pushedMaps} 个导图`)
      if (res.merged) parts.push(`合并 ${res.merged} 个`)
      this.ctx.ui.toast(parts.length ? `已同步：${parts.join('，')}。` : failed.length ? '其余内容已是最新状态。' : '已是最新状态。', failed.length ? 'info' : 'success')
    }
  }
}

let current: GitHubController | null = null
export const getGitHubController = () => current
export const setGitHubController = (c: GitHubController | null) => (current = c)

/** Cloud sync or desktop Git sync was turned on: GitHub sync goes off (settings and token stay). */
export async function disableGitHubSync() {
  if (useGitHub.getState().settings.enabled) await current?.disable()
}
