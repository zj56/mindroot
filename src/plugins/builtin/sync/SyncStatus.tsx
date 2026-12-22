import { AlertTriangle, Check, CloudOff, Loader2 } from 'lucide-react'
import { ui } from '../../../state/ui'
import { ago } from '../../../ui/time'
import { useSync } from './state'

/** Small chip in the header. Click to open the sync settings. */
export function SyncStatus() {
  const { phase, lastSyncAt, error, settings } = useSync()
  if (phase === 'off' && !settings.remoteUrl) return null
  const base = 'btn gap-1.5 text-[12px]'
  const open = () => ui.setSettings(true, 'mindroot.sync')
  if (phase === 'syncing')
    return <button className={base} onClick={open} title="正在与 Git 同步"><Loader2 size={14} className="animate-spin" /> <span className="hidden md:inline">同步中…</span></button>
  if (phase === 'error')
    return <button className={`${base} text-danger`} onClick={open} title={error ?? '同步失败'}><AlertTriangle size={14} /> <span className="hidden md:inline">同步出现问题</span></button>
  if (phase === 'off')
    return <button className={`${base} text-muted`} onClick={open} title="Git 同步已关闭"><CloudOff size={14} /> <span className="hidden md:inline">同步已关闭</span></button>
  return <button className={`${base} text-muted`} onClick={open} title="已与 Git 同步"><Check size={14} /> <span className="hidden md:inline">{lastSyncAt ? `已同步 ${ago(lastSyncAt)}` : '已连接'}</span></button>
}
