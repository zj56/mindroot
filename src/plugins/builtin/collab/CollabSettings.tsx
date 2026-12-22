import { useEffect, useState } from 'react'
import type { PluginContext } from '../../types'
import { COLLAB_DEFAULTS, joinFromInvite, type CollabSettingsData } from './index'
import { validServerUrl } from './invite'

const randomSecret = () => {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b)
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

export function CollabSettings({ ctx }: { ctx: PluginContext }) {
  const [cfg, setCfg] = useState<CollabSettingsData>(COLLAB_DEFAULTS)
  const [hasSecret, setHasSecret] = useState(false)
  const [secretInput, setSecretInput] = useState('')
  const [invite, setInvite] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void ctx.settings.get(COLLAB_DEFAULTS).then(setCfg)
    void ctx.secrets!.get('secret').then((s) => setHasSecret(!!s))
  }, [ctx])

  const save = (next: CollabSettingsData) => {
    setCfg(next)
    void ctx.settings.set(next)
  }
  const saveSecret = async (value: string) => {
    const v = value.trim()
    if (v.length < 16) return setMsg({ ok: false, text: '密钥长度至少为 16 个字符。' })
    await ctx.secrets!.set('secret', v)
    setHasSecret(true)
    setSecretInput('')
    setMsg({ ok: true, text: '密钥已保存。' })
  }
  const urlBad = cfg.serverUrl !== '' && !validServerUrl(cfg.serverUrl)

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">
        多人同时协作编辑一张导图。你需要运行一个小型中继服务器（参见 <code>server/relay</code>），所有人使用相同的密钥。离线所做的修改会在重新连接时合并。撤销只会撤销你自己的更改。
      </p>
      <label className="block text-[12.5px]">
        <span className="mb-1 block text-muted">中继服务器地址</span>
        <input className="field" aria-label="中继服务器地址" placeholder="wss://relay.example.com" spellCheck={false} value={cfg.serverUrl} onChange={(e) => save({ ...cfg, serverUrl: e.target.value.trim() })} />
        {urlBad && <span className="mt-1 block text-[12px]" style={{ color: 'var(--danger)' }}>必须以 wss:// 开头（ws:// 仅允许用于 localhost）。</span>}
      </label>
      <label className="block text-[12.5px]">
        <span className="mb-1 block text-muted">你的名字（显示给其他人）</span>
        <input className="field" aria-label="你的名字" dir="auto" value={cfg.name} onChange={(e) => save({ ...cfg, name: e.target.value })} />
      </label>
      <div className="text-[12.5px]">
        <span className="mb-1 block text-muted">中继密钥（仅在分享自己的导图时需要） {hasSecret && <b className="text-ink">· 已保存</b>}</span>
        <div className="flex gap-2">
          <input className="field" type="password" aria-label="共享密钥" autoComplete="off" placeholder={hasSecret ? '••••••••（已保存，输入新的以替换）' : '至少 16 个字符'} value={secretInput} onChange={(e) => setSecretInput(e.target.value)} />
          <button className="btn bordered" disabled={!secretInput.trim()} onClick={() => void saveSecret(secretInput)}>保存</button>
          <button className="btn" title="生成一个长随机密钥" onClick={() => void saveSecret(randomSecret())}>生成</button>
        </div>
      </div>

      <div className="rounded-xl border border-line p-3.5">
        <div className="mb-1.5 text-[13px] font-semibold">加入共享导图</div>
        <p className="mb-2 text-[12.5px] text-muted">粘贴别人发给你的邀请。它会设置服务器和密钥并打开该导图。</p>
        <textarea className="field" rows={2} aria-label="邀请" placeholder="mindroot-invite:…" spellCheck={false} style={{ resize: 'vertical' }} value={invite} onChange={(e) => setInvite(e.target.value)} />
        <button className="btn primary mt-2" disabled={busy || !invite.trim()} onClick={async () => {
          setBusy(true)
          setMsg(null)
          try {
            const r = await joinFromInvite(ctx, invite)
            setMsg({ ok: r.ok, text: r.message })
            if (r.ok) setInvite('')
          } finally {
            setBusy(false)
          }
        }}>{busy ? '加入中…' : '加入'}</button>
      </div>
      {msg && <p className="text-[12.5px]" role="status" style={{ color: msg.ok ? undefined : 'var(--danger)' }}>{msg.text}</p>}
      <p className="text-[12px] text-muted">此计算机上已共享的导图：{Object.keys(cfg.connections).length}。邀请只能打开一张导图，且绝不包含你的密钥。可在命令面板（⌘K）中使用“停止分享此导图”来停止分享。</p>
    </div>
  )
}
