import { AlertTriangle, Check, Loader2, LogIn } from 'lucide-react'
import { ui } from '../../../state/ui'
import { ago } from '../../../ui/time'
import { useCloud } from './state'

/** Small chip in the header. Click to open the cloud sync settings. */
export function CloudStatus() {
  const { phase, lastSyncAt, error } = useCloud()
  if (phase === 'off') return null
  const base = 'btn gap-1.5 text-[12px]'
  const open = () => ui.setSettings(true, 'mindroot.cloud')
  if (phase === 'syncing')
    return <button className={base} onClick={open} title="正在与云端同步"><Loader2 size={14} className="animate-spin" /> <span className="hidden md:inline">正在同步…</span></button>
  if (phase === 'signed-out')
    return <button className={`${base} text-danger`} onClick={open} title={error ?? '登录以继续同步'}><LogIn size={14} /> <span className="hidden md:inline">登录</span></button>
  if (phase === 'error')
    return <button className={`${base} text-danger`} onClick={open} title={error ?? '同步失败'}><AlertTriangle size={14} /> <span className="hidden md:inline">同步异常</span></button>
  return <button className={`${base} text-muted`} onClick={open} title="已与云端同步"><Check size={14} /> <span className="hidden md:inline">{lastSyncAt ? `${ago(lastSyncAt)}已同步` : '已连接'}</span></button>
}
