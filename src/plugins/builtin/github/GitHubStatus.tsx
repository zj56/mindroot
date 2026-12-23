import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import { ui } from '../../../state/ui'
import { ago } from '../../../ui/time'
import { useGitHub } from './state'

/** Small chip in the header. Click to open the GitHub sync settings. */
export function GitHubStatus() {
  const { phase, lastSyncAt, error, settings, hasToken } = useGitHub()
  if (phase === 'off' && !settings.enabled && !hasToken) return null
  const base = 'btn gap-1.5 text-[12px]'
  const open = () => ui.setSettings(true, 'mindroot.github')
  if (phase === 'syncing')
    return <button className={base} onClick={open} title="正在与 GitHub 同步"><Loader2 size={14} className="animate-spin" /> <span className="hidden md:inline">正在同步…</span></button>
  if (phase === 'error')
    return <button className={`${base} text-danger`} onClick={open} title={error ?? '同步失败'}><AlertTriangle size={14} /> <span className="hidden md:inline">GitHub 同步异常</span></button>
  if (phase === 'idle')
    return <button className={`${base} text-muted`} onClick={open} title="已与 GitHub 仓库同步"><Check size={14} /> <span className="hidden md:inline">{lastSyncAt ? `${ago(lastSyncAt)}已同步` : 'GitHub 已连接'}</span></button>
  return null
}
