import { useEffect, useState } from 'react'
import { AlertTriangle, Check, CloudOff, KeyRound, Loader2, RefreshCw, Save, Unplug } from 'lucide-react'
import { askConfirm } from '../../../state/ui'
import { useLibrary } from '../../../state/library'
import { ago } from '../../../ui/time'
import { getGitHubController } from './controller'
import { useGitHub } from './state'

const field = 'flex flex-col gap-1.5'
const hint = 'text-[12px] leading-snug text-muted'

export function GitHubPanel() {
  const s = useGitHub()
  const c = getGitHubController()
  if (!s.loaded || !c) return <Loader2 className="animate-spin text-muted" aria-label="加载中" />
  return (
    <div className="space-y-6">
      <StatusCard />
      <ConfigForm />
      {s.settings.enabled && <AutoSync />}
      <p className={hint}>
        网页版只能访问浏览器里的导图：把本地 JSON 导入网页后，第一次同步会把它们提交到仓库。之后在网页里的修改会提交回仓库，也能拉取仓库里的最新版本并逐个节点合并。仓库中的导图位于{' '}
        <code>{s.settings.dir}/</code>，图片位于 <code>{s.settings.dir}/assets/</code>。导图和图片较大时，上传需要较长时间。
      </p>
    </div>
  )
}

function StatusCard() {
  const s = useGitHub()
  const r = s.lastResult
  let icon = <CloudOff size={18} className="text-muted" />
  let title = '未连接'
  let body = '填写仓库信息和 GitHub Token 后，即可在网页与仓库之间同步导图。'
  let danger = false
  if (s.phase === 'syncing') {
    icon = <Loader2 size={18} className="animate-spin text-accent" />
    title = '正在同步…'
    body = s.progress ?? '正在与 GitHub 通信。'
  } else if (s.phase === 'error') {
    icon = <AlertTriangle size={18} className="text-danger" />
    title = '上次同步失败'
    body = s.error ?? '未知错误'
    danger = true
  } else if (s.phase === 'idle') {
    icon = <Check size={18} className="text-accent" />
    title = s.lastSyncAt ? `${ago(s.lastSyncAt)}已同步` : '已连接'
    const parts = r
      ? [
          r.pulled ? '已接收仓库更改' : null,
          r.pushed ? '已发送本地更改' : null,
          r.merged ? `已合并 ${r.merged} 个导图` : null,
          r.uploadedAssets ? `已上传 ${r.uploadedAssets} 张图片` : null,
        ].filter(Boolean)
      : []
    body = parts.length ? `${parts.join('，')}。` : '所有内容均为最新。'
  } else if (s.settings.enabled && !s.hasToken) {
    title = '需要填写 Token'
    body = '此标签页没有保存 GitHub Token。请重新填写 Token 后继续同步。'
  } else if (s.hasToken) {
    title = '同步已关闭'
    body = 'GitHub Token 已保存，但自动同步已关闭。点击“保存并同步”即可重新开启。'
  }
  return (
    <div className="flex gap-3 rounded-xl border border-line bg-hover p-3.5" style={danger ? { borderColor: 'var(--danger)' } : undefined} aria-live="polite">
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div className="min-w-0">
        <div className="text-[13.5px] font-semibold">{title}</div>
        <p className="text-[12.5px] leading-snug text-muted">{body}</p>
      </div>
    </div>
  )
}

function ConfigForm() {
  const s = useGitHub()
  const c = getGitHubController()!
  const [owner, setOwner] = useState(s.settings.owner)
  const [repo, setRepo] = useState(s.settings.repo)
  const [branch, setBranch] = useState(s.settings.branch)
  const [dir, setDir] = useState(s.settings.dir)
  const [token, setToken] = useState('')
  const [remember, setRemember] = useState(s.settings.rememberToken)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setOwner(s.settings.owner)
    setRepo(s.settings.repo)
    setBranch(s.settings.branch)
    setDir(s.settings.dir)
  }, [s.settings.owner, s.settings.repo, s.settings.branch, s.settings.dir])

  const syncing = s.phase === 'syncing'
  const connect = async () => {
    setError(null)
    setBusy(true)
    try {
      await c.connect({ owner, repo, branch, dir, token, rememberToken: remember })
      setToken('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const disconnect = async () => {
    const ok = await askConfirm({
      title: '断开 GitHub 同步？',
      body: '将删除保存在此设备上的 GitHub Token。导图仍会保留在本浏览器和仓库中，之后可以重新连接。',
      confirmLabel: '断开并清除 Token',
      danger: true,
    })
    if (ok) await c.disconnect()
  }

  return (
    <section className="space-y-3" aria-labelledby="github-config-title">
      <div className="label" id="github-config-title">GitHub 仓库</div>
      <form
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void connect()
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className={field}>
            <span className="text-[13px] font-medium">所有者（owner）</span>
            <input className="field" value={owner} spellCheck={false} autoComplete="off" placeholder="zj56" onChange={(e) => setOwner(e.target.value)} />
          </label>
          <label className={field}>
            <span className="text-[13px] font-medium">仓库名（repo）</span>
            <input className="field" value={repo} spellCheck={false} autoComplete="off" placeholder="mindroot" onChange={(e) => setRepo(e.target.value)} />
          </label>
          <label className={field}>
            <span className="text-[13px] font-medium">分支</span>
            <input className="field" value={branch} spellCheck={false} autoComplete="off" placeholder="main" onChange={(e) => setBranch(e.target.value)} />
          </label>
          <label className={field}>
            <span className="text-[13px] font-medium">目录</span>
            <input className="field" value={dir} spellCheck={false} autoComplete="off" placeholder="maps" onChange={(e) => setDir(e.target.value)} />
            <span className={hint}>导图保存为 <code>{dir.trim().replace(/^\/+|\/+$/g, '') || 'maps'}/&lt;导图 ID&gt;.json</code>。</span>
          </label>
        </div>

        <label className={field}>
          <span className="text-[13px] font-medium">GitHub Token</span>
          <input
            className="field"
            type="password"
            value={token}
            spellCheck={false}
            autoComplete="off"
            placeholder={s.hasToken ? '已保存 Token（留空则继续使用）' : 'github_pat_… 或 ghp_…'}
            onChange={(e) => setToken(e.target.value)}
          />
          <span className={hint}>
            建议在 GitHub 创建 <a className="text-accent hover:underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">Fine-grained personal access token</a>，仅选择此仓库，权限只需 <b>Contents: Read and write</b>。Token 只会发送给 api.github.com，不会写入仓库或导图。
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent)]" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>
            在此浏览器记住 Token
            <span className="block text-[12px] leading-snug text-muted">关闭后 Token 只在当前标签页有效，关闭标签页即失效。在共用电脑上建议关闭。</span>
          </span>
        </label>

        {error && <p className="text-[12.5px] text-danger" role="alert">{error}</p>}

        <div className="flex flex-wrap gap-2">
          <button className="btn primary" type="submit" disabled={busy || syncing}>
            {busy || syncing ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} {s.hasToken && s.settings.enabled ? '保存并立即同步' : '保存并同步'}
          </button>
          {s.hasToken && s.settings.enabled && (
            <button className="btn bordered" type="button" disabled={busy || syncing} onClick={() => void c.sync('manual').catch((e) => setError(e instanceof Error ? e.message : String(e)))}>
              <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} /> 立即同步
            </button>
          )}
          {s.hasToken && (
            <button className="btn" type="button" disabled={busy || syncing} onClick={() => void disconnect()}>
              <Unplug size={15} /> 断开并清除 Token
            </button>
          )}
        </div>
      </form>
      <p className={hint}>
        <KeyRound size={12} className="mr-1 inline" /> 仓库需已存在；Token 需要对该仓库有 Contents 读写权限。若仓库是公开的，导图和图片也会公开，请不要在公开仓库中存放隐私内容。
      </p>
    </section>
  )
}

function AutoSync() {
  const s = useGitHub()
  const c = getGitHubController()!
  const failed = s.lastResult?.failed ?? []
  const items = useLibrary((l) => l.items)
  const titleOf = (id: string) => items.find((m) => m.id === id)?.title || id
  return (
    <div className="space-y-6">
      {failed.length > 0 && (
        <section className="space-y-2" aria-labelledby="github-failed-title">
          <div className="label" id="github-failed-title">无法同步</div>
          <ul className="space-y-1.5">
            {failed.map((f) => (
              <li key={f.id} className="rounded-lg border border-[var(--danger)] px-3 py-2 text-[12.5px]">
                <span className="font-medium">{titleOf(f.id)}</span>
                <span className="text-muted"> — {f.error}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="space-y-3">
        <div className="label">自动同步</div>
        <label className="flex items-center justify-between gap-4 text-[13px]">
          <span>定时同步</span>
          <select className="field" style={{ width: 'auto', padding: '4px 8px' }} value={s.settings.intervalMin} onChange={(e) => void c.saveSettings({ intervalMin: Number(e.target.value) })}>
            <option value={0}>从不</option>
            <option value={5}>每 5 分钟</option>
            <option value={15}>每 15 分钟</option>
            <option value={30}>每 30 分钟</option>
            <option value={60}>每 60 分钟</option>
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
          <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={s.settings.onChange} onChange={(e) => void c.saveSettings({ onChange: e.target.checked })} />
          停止编辑约 1 分钟后自动同步
        </label>
        <p className={hint}>在两台设备上同时编辑同一个导图时，Mindroot 会逐个节点合并双方的更改；如果修改了同一段文字，较新的修改会生效。如果一台设备删除了某个导图而另一台编辑过它，该导图会保留。</p>
      </section>
    </div>
  )
}
