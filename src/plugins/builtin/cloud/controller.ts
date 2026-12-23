import { isTauri } from '../../../io/env'
import { cloudSyncOnce, type CloudDeps, type CloudSyncResult } from '../../../sync/cloud'
import { CloudApi, CloudError } from '../../../sync/cloudApi'
import { clearSyncBase, idbBaseStore } from '../../../sync/baseStore'
import { storeLocal } from '../../../sync/cloudLocal'
import { tauriTransport, webTransport } from '../../../sync/transport'
import { openExternal } from '../../../io/files'
import { browserPasskeys, wasCancelled, type PasskeyBrowser } from '../../../io/webauthn'
import type { PluginContext } from '../../types'
import { DEFAULTS, forgetRequest, rememberRequest, tokenKey, useCloud, wasRequestedHere, type CloudSettings } from './state'

const DEBOUNCE_MS = 30_000
const STARTUP_DELAY_MS = 3_000
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const DEVICE = isTauri ? 'Mindroot desktop' : 'Mindroot web'

export interface CloudControllerOptions {
  /** For tests: the API to use. By default it is made from the settings (the right transport for this platform). */
  makeApi?: () => Promise<CloudApi>
  /** For tests: the sync run. */
  runSync?: (deps: CloudDeps) => Promise<CloudSyncResult>
  /** For tests: forget the merge bases. */
  clearBase?: () => Promise<void>
  /** For tests: the browser's passkey calls. */
  passkeys?: PasskeyBrowser
  /** For tests: open an address in the browser of the system. */
  openUrl?: (url: string) => Promise<void>
}

export class CloudController {
  private running: Promise<CloudSyncResult | null> | null = null
  private again = false
  private timer: ReturnType<typeof setInterval> | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private startup: ReturnType<typeof setTimeout> | null = null
  private unsubscribe: (() => void) | null = null
  private planWatch: ReturnType<typeof setInterval> | null = null

  constructor(private ctx: PluginContext, private opts: CloudControllerOptions = {}) {}

  private get browser(): PasskeyBrowser {
    return this.opts.passkeys ?? browserPasskeys
  }

  /** Can this window make and use passkeys? (Not the desktop app.) */
  get passkeysAvailable(): boolean {
    return this.browser.supported
  }

  // ---- start and stop ----

  async init() {
    const settings = await this.ctx.settings.get(DEFAULTS)
    useCloud.setState({ settings, loaded: true, phase: 'off', error: null })
    this.ctx.events.on('doc:saved', () => this.onSaved())
    this.ctx.events.on('app:before-quit', () => this.onQuit())
    this.ctx.commands.register({ id: 'sync-now', title: '立即同步（云端）', run: () => void this.sync('manual') })
    this.ctx.commands.register({ id: 'settings', title: '云同步设置…', run: () => this.ctx.ui.openSettings('mindroot.cloud') })
    this.unsubscribe = useCloud.subscribe((s, prev) => {
      if (s.pendingToken && !prev.pendingToken) void this.usePending()
    })
    if (useCloud.getState().pendingToken) return this.usePending()
    if (settings.enabled) await this.resume()
  }

  dispose() {
    this.clearTimers()
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  private clearTimers() {
    if (this.timer) clearInterval(this.timer)
    if (this.debounce) clearTimeout(this.debounce)
    if (this.startup) clearTimeout(this.startup)
    if (this.planWatch) clearInterval(this.planWatch)
    this.timer = this.debounce = this.startup = this.planWatch = null
  }

  /** Cloud sync was on at the last start: see whether the session still works, then go on. */
  private async resume() {
    try {
      useCloud.setState({ user: await (await this.api()).me() })
    } catch (e) {
      if (e instanceof CloudError && e.code === 'unauthorized') return this.signedOut()
      // no network or a server problem: the app works as it is, and the first sync reports what is wrong
    }
    useCloud.setState({ phase: 'idle' })
    this.reschedule()
    this.startup = setTimeout(() => void this.sync('startup'), STARTUP_DELAY_MS)
  }

  private signedOut(error: string | null = null) {
    this.clearTimers()
    useCloud.setState({ phase: 'signed-out', user: null, error, errorCode: error ? 'unauthorized' : null })
  }

  private active() {
    const { settings, phase } = useCloud.getState()
    return settings.enabled && phase !== 'signed-out'
  }

  // ---- settings ----

  async saveSettings(patch: Partial<CloudSettings>) {
    const current = useCloud.getState().settings
    let next = { ...current, ...patch }
    if (patch.serverUrl !== undefined && tokenKey(patch.serverUrl) !== tokenKey(current.serverUrl)) {
      // Another server: the account, the session and everything agreed with the old one mean nothing here.
      // The token must never be sent to the new address, and the revisions and cursor would make every save wrong.
      // End the session on the old server if there is one. Not awaited: that server may be slow or gone, and
      // the new address must apply at once. (Not signed in there = nothing to end = no call at all.)
      if (await this.ctx.secrets?.get(tokenKey(current.serverUrl))) void (await this.api()).logout().catch(() => {})
      await this.ctx.secrets?.remove(tokenKey(current.serverUrl))
      await (this.opts.clearBase ?? clearSyncBase)()
      this.clearTimers()
      next = { ...next, enabled: false, accountId: '' }
      useCloud.setState({ phase: 'off', user: null, linkSentTo: null, authError: null, error: null, errorCode: null, lastResult: null })
    }
    await this.ctx.settings.set(next)
    useCloud.setState({ settings: next })
    this.reschedule()
  }

  private reschedule() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const { settings } = useCloud.getState()
    if (this.active() && settings.intervalMin > 0) this.timer = setInterval(() => void this.sync('timer'), settings.intervalMin * 60_000)
  }

  /** Turn cloud sync off and leave the account signed in (Git sync was turned on, or the user chose so). */
  async disable() {
    await this.saveSettings({ enabled: false })
    this.clearTimers()
    useCloud.setState({ phase: 'off', error: null })
  }

  // ---- the server ----

  /** The API for this platform: the Rust command in the desktop app, `fetch` in a browser (a cookie on the app's own server, a token on another). */
  private async api(): Promise<CloudApi> {
    if (this.opts.makeApi) return this.opts.makeApi()
    const { serverUrl } = useCloud.getState().settings
    const token = (await this.ctx.secrets?.get(tokenKey(serverUrl))) ?? '' // this server's own token, never another's
    if (isTauri) return new CloudApi(tauriTransport(serverUrl, token))
    const own = serverUrl === '' || new URL(serverUrl).origin === location.origin
    return new CloudApi(own ? webTransport('') : webTransport(serverUrl, { bearer: token }))
  }

  // ---- plans ----

  /** Open the page where the person subscribes. Payment happens on the payment service's page, never in this app. */
  async upgrade() {
    await this.openPaymentPage((api) => api.billingCheckout())
  }

  async managePlan() {
    await this.openPaymentPage((api) => api.billingPortal())
  }

  private async openPaymentPage(get: (api: CloudApi) => Promise<{ url: string }>) {
    useCloud.setState({ busy: true })
    try {
      const { url } = await get(await this.api())
      await (this.opts.openUrl ?? openExternal)(url)
      this.watchPlan()
    } catch (e) {
      this.ctx.ui.toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  /** The payment service tells our server a moment after the person pays. Look every 5 seconds for 2 minutes, so the app notices without a restart. */
  private watchPlan() {
    if (this.planWatch) clearInterval(this.planWatch)
    const before = useCloud.getState().user?.plan
    let looks = 0
    this.planWatch = setInterval(async () => {
      if (++looks > 24) return this.stopWatchingPlan()
      try {
        const user = await (await this.api()).me()
        if (user.plan === before) return
        useCloud.setState({ user })
        this.ctx.ui.toast(`你的套餐已更新为${user.plan === 'free' ? '免费套餐' : user.plan === 'paid' ? '付费套餐' : user.plan}。感谢支持！`, 'success')
        this.stopWatchingPlan()
      } catch {
        /* try again at the next look */
      }
    }, 5000)
  }

  private stopWatchingPlan() {
    if (this.planWatch) clearInterval(this.planWatch)
    this.planWatch = null
  }

  // ---- sign in and out ----

  async requestLink(email: string) {
    const clean = email.trim().toLowerCase()
    if (!EMAIL.test(clean)) return void useCloud.setState({ authError: '请输入有效的邮箱地址。' })
    useCloud.setState({ busy: true, authError: null })
    try {
      await (await this.api()).requestLink(clean)
      rememberRequest(clean)
      useCloud.setState({ linkSentTo: clean })
    } catch (e) {
      useCloud.setState({ authError: e instanceof Error ? e.message : String(e) })
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  private async usePending() {
    const token = useCloud.getState().pendingToken
    if (!token) return
    useCloud.setState({ pendingToken: null })
    await this.signInWithLink(token)
  }

  /**
   * A link was pasted, or arrived in the address of the page. Whoever made it, it signs this device in to *their*
   * account, copying the maps on this device there. So the person is asked first, unless they asked for this very
   * link on this device. A device that is signed in is never switched to another account without asking.
   */
  async signInWithLink(token: string) {
    useCloud.setState({ busy: true, authError: null })
    let email: string
    try {
      email = (await (await this.api()).peekLink(token)).email
    } catch (e) {
      const expired = e instanceof CloudError && e.code === 'unauthorized'
      useCloud.setState({ busy: false, authError: expired ? '此链接已过期或已被使用。请重新获取一个新的链接。' : e instanceof Error ? e.message : String(e) })
      return
    }
    const { settings, phase, user } = useCloud.getState()
    const signedInAs = settings.enabled && phase !== 'signed-out' ? user?.email : undefined
    const switching = !!signedInAs && signedInAs !== email
    useCloud.setState({ busy: false })
    if (!wasRequestedHere(email) || switching) {
      const warning = '本设备上的导图将被复制到该账户，该账户的导图也会被复制到本设备。仅当这是你的账户且你已申请此链接时才继续。'
      const ok = await this.ctx.ui.confirm(
        switching
          ? { title: `切换到 ${email}？`, body: `你当前登录为 ${signedInAs}。此链接会将本设备改为登录 ${email}。${warning}`, confirmLabel: '切换账户', danger: true }
          : { title: `以 ${email} 登录？`, body: `此链接会将本设备登录到 Mindroot 账户 ${email}。${warning}`, confirmLabel: '登录', danger: true },
      )
      if (!ok) return
    }
    await this.verifyLink(token)
  }

  async verifyLink(token: string) {
    useCloud.setState({ busy: true, authError: null })
    try {
      const res = await (await this.api()).verifyLink(token, DEVICE)
      await this.completeSignIn(res)
    } catch (e) {
      const expired = e instanceof CloudError && e.code === 'unauthorized'
      useCloud.setState({ authError: expired ? '此链接已过期或已被使用。请重新获取一个新的链接。' : e instanceof Error ? e.message : String(e) })
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  /** The server accepted who this is (a link, a passkey): keep the session, turn sync on, and run the first sync. */
  private async completeSignIn(res: { token: string | null; user: { id: string; email: string } }) {
    if (res.token) await this.ctx.secrets?.set(tokenKey(useCloud.getState().settings.serverUrl), res.token)
    await disableGitSync() // a vault uses one sync provider
    await (await import('../github/controller')).disableGitHubSync()
    // The merge bases and the cursor belong to one account. Another account would find the wrong revisions, and the cursor
    // of the old one would skip changes of the new one (maps that never download). The same account again keeps them.
    if (useCloud.getState().settings.accountId !== res.user.id) await (this.opts.clearBase ?? clearSyncBase)()
    await this.saveSettings({ enabled: true, accountId: res.user.id })
    const user = await (await this.api()).me().catch(() => null)
    forgetRequest()
    useCloud.setState({ user, phase: 'idle', linkSentTo: null, error: null, errorCode: null })
    this.reschedule()
    void this.refreshPasskeys()
    void this.sync('manual')
  }

  // ---- passkeys ----

  /** Sign in with the fingerprint, face or screen lock of this device. The person proves it is their own account, so there is nothing to confirm. */
  async signInWithPasskey() {
    if (!this.browser.supported) return void useCloud.setState({ authError: '此应用不支持通行密钥（Passkey）。请使用邮件链接登录。' })
    useCloud.setState({ busy: true, authError: null })
    try {
      const api = await this.api()
      const { challengeId, options } = await api.passkeyLoginStart()
      const credential = await this.browser.get(options)
      await this.completeSignIn(await api.passkeyLoginFinish(challengeId, credential, DEVICE))
    } catch (e) {
      if (wasCancelled(e)) return
      const refused = e instanceof CloudError && e.code === 'unauthorized'
      useCloud.setState({ authError: refused ? '此通行密钥（Passkey）未被接受。请改用邮件链接登录。' : e instanceof Error ? e.message : String(e) })
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  async refreshPasskeys() {
    try {
      useCloud.setState({ passkeys: await (await this.api()).listPasskeys() })
    } catch {
      /* the list stays as it was */
    }
  }

  async addPasskey(name: string) {
    if (!this.browser.supported) return
    useCloud.setState({ busy: true })
    try {
      const api = await this.api()
      const credential = await this.browser.create(await api.passkeyRegisterStart())
      await api.passkeyRegisterFinish(credential, name.trim() || '通行密钥')
      await this.refreshPasskeys()
      this.ctx.ui.toast('已添加通行密钥（Passkey）。下次即可用它登录。', 'success')
    } catch (e) {
      if (!wasCancelled(e)) this.ctx.ui.toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  async removePasskey(id: string, name: string) {
    const ok = await this.ctx.ui.confirm({ title: '移除此通行密钥？', body: `“${name}”将不能再用于登录你的账户。之后你可以重新添加。`, confirmLabel: '移除', danger: true })
    if (!ok) return
    try {
      await (await this.api()).removePasskey(id)
      await this.refreshPasskeys()
    } catch (e) {
      this.ctx.ui.toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  async signOut() {
    useCloud.setState({ busy: true })
    try {
      await (await this.api()).logout().catch(() => {}) // the server cannot be reached: this device signs out all the same
      await this.ctx.secrets?.remove(tokenKey(useCloud.getState().settings.serverUrl))
      await (this.opts.clearBase ?? clearSyncBase)()
      await this.saveSettings({ enabled: false, accountId: '' })
      this.clearTimers()
      useCloud.setState({ phase: 'off', user: null, linkSentTo: null, authError: null, error: null, errorCode: null, lastResult: null, passkeys: [] })
    } finally {
      useCloud.setState({ busy: false })
    }
  }

  // ---- triggers ----

  private onSaved() {
    const { settings } = useCloud.getState()
    if (!this.active() || !settings.onChange) return
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => void this.sync('change'), DEBOUNCE_MS)
  }

  private async onQuit() {
    if (!this.active() || !useCloud.getState().settings.onQuit) return
    await this.sync('quit')
  }

  sync(reason: 'manual' | 'startup' | 'timer' | 'change' | 'quit'): Promise<CloudSyncResult | null> {
    if (!this.active()) return Promise.resolve(null)
    if (this.running) {
      this.again = reason !== 'quit' // a change made during a run gets its own run
      return this.running
    }
    this.running = this.run(reason).finally(() => {
      this.running = null
      if (this.again && this.active()) {
        this.again = false
        void this.sync('change')
      }
    })
    return this.running
  }

  private async run(reason: string): Promise<CloudSyncResult | null> {
    useCloud.setState({ phase: 'syncing', error: null, errorCode: null })
    let res: CloudSyncResult
    try {
      await this.ctx.docs.flush() // what you see is what is sent
      const deps: CloudDeps = { api: await this.api(), local: storeLocal(), base: idbBaseStore(), pauseSaves: () => this.ctx.docs.pauseSaves() }
      res = await (this.opts.runSync ?? cloudSyncOnce)(deps)
    } catch (e) {
      res = { ok: false, error: e instanceof Error ? e.message : String(e), committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [] }
    }
    if (res.errorCode === 'unauthorized') {
      this.signedOut(res.error ?? '请重新登录以继续同步。')
    } else {
      useCloud.setState((s) => ({ phase: res.ok ? 'idle' : 'error', error: res.ok ? null : (res.error ?? '同步失败'), errorCode: res.errorCode ?? null, lastSyncAt: res.ok ? Date.now() : s.lastSyncAt }))
    }
    useCloud.setState({ lastResult: res })
    await this.afterSync(res, reason)
    if (res.ok) void this.refreshUsage()
    return res
  }

  private async refreshUsage() {
    try {
      useCloud.setState({ user: await (await this.api()).me() })
    } catch {
      /* the numbers are shown as they were */
    }
  }

  private async afterSync(res: CloudSyncResult, reason: string) {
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
    if (failed.length) {
      const plan = failed.some((f) => f.code === 'quota_exceeded') ? ' 你的套餐已满：请删除不再需要的导图，或选择更大的套餐。' : ''
      this.ctx.ui.toast(`${failed.length} 个导图无法同步。${failed[0].error}${plan}`, 'error')
    }
    const n = res.changedMapIds.length
    if (res.conflicts > 0) this.ctx.ui.toast(`已合并来自另一台设备的更改。有 ${res.conflicts} 处编辑重叠，已保留较新的修改。`, 'info')
    if (res.rescued > 0) this.ctx.ui.toast(`由于移动操作冲突，${res.rescued} 个节点已移至中心主题。`, 'info')
    if (manual) this.ctx.ui.toast(n ? `已同步。已从云端更新 ${n} 个导图。` : res.pushed ? '已同步。你的更改已保存到云端。' : failed.length ? '其余内容已同步。' : '已是最新状态。', failed.length ? 'info' : 'success')
    else if (n) this.ctx.ui.toast(`已同步。已从另一台设备更新 ${n} 个导图。`, 'success')
  }
}

let current: CloudController | null = null
export const getCloudController = () => current
export const setCloudController = (c: CloudController | null) => (current = c)

/** Git sync was turned on: a vault uses one provider, so cloud sync goes off (the account stays signed in). */
export async function disableCloudSync() {
  if (useCloud.getState().settings.enabled) await current?.disable()
}

/** Cloud sync is being turned on: Git sync goes off. */
async function disableGitSync() {
  const { useSync } = await import('../sync/state')
  if (!useSync.getState().settings.enabled) return
  const { getController } = await import('../sync/controller')
  await getController()?.disconnect()
}
