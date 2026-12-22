import { useEffect, useState } from 'react'
import type { PluginContext } from '../../types'
import { chat, parseAiJson, parseText, type AiConfig, type AiKind } from './client'

const DEFAULTS: AiConfig = { kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', timeoutMs: 60_000 }

const PRESETS: { id: string; name: string; kind: AiKind; baseUrl: string; model: string }[] = [
  { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'anthropic', name: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5' },
]

export function AiSettings({ ctx }: { ctx: PluginContext }) {
  const [cfg, setCfg] = useState<AiConfig>(DEFAULTS)
  const [hasKey, setHasKey] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void ctx.settings.get(DEFAULTS).then(setCfg)
    void ctx.secrets!.get('apikey').then((k) => setHasKey(!!k))
  }, [ctx])

  const save = (next: AiConfig) => {
    setCfg(next)
    void ctx.settings.set(next)
  }
  const preset = PRESETS.find((p) => p.kind === cfg.kind && p.baseUrl === cfg.baseUrl)?.id ?? 'custom'

  const saveKey = async () => {
    const k = keyInput.trim()
    if (!k) return
    await ctx.secrets!.set('apikey', k)
    setKeyInput('')
    setHasKey(true)
    setStatus({ ok: true, text: ctx.isDesktop ? '密钥已保存在这台电脑上，不存放在你的导图中。' : '密钥仅保留在当前标签页（网页版不存储密钥）。' })
  }
  const removeKey = async () => {
    await ctx.secrets!.remove('apikey')
    setHasKey(false)
    setStatus({ ok: true, text: '密钥已移除。' })
  }
  const test = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const key = (await ctx.secrets!.get('apikey')) ?? ''
      const answer = await chat(cfg, key, [{ role: 'user', content: 'Reply with exactly this JSON and nothing else: {"text":"ok"}' }], ctx.net!)
      setStatus(parseText(parseAiJson(answer)) ? { ok: true, text: '连接成功，模型已响应。' } : { ok: true, text: '连接成功，但模型未遵循 JSON 格式。请尝试更强的模型。' })
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">
        可选择任何支持 OpenAI 或 Anthropic 格式的服务。运行 AI 命令时，只会发送选中的节点、其下的内容（最多 200 个节点）以及它上方的标题。你的密钥始终保存在这台电脑上。
      </p>
      <label className="block text-[12.5px]">
        <span className="mb-1 block text-muted">服务</span>
        <select className="field" aria-label="AI 服务" value={preset} onChange={(e) => {
          const p = PRESETS.find((x) => x.id === e.target.value)
          if (p) save({ ...cfg, kind: p.kind, baseUrl: p.baseUrl, model: p.model })
        }}>
          {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="custom">自定义地址（例如 9router 或本地服务器）</option>
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[12.5px]">
          <span className="mb-1 block text-muted">格式</span>
          <select className="field" aria-label="API 格式" value={cfg.kind} onChange={(e) => save({ ...cfg, kind: e.target.value as AiKind })}>
            <option value="openai">OpenAI 兼容</option>
            <option value="anthropic">Anthropic 兼容</option>
          </select>
        </label>
        <label className="block text-[12.5px]">
          <span className="mb-1 block text-muted">模型</span>
          <input className="field" aria-label="模型" value={cfg.model} spellCheck={false} onChange={(e) => save({ ...cfg, model: e.target.value })} />
        </label>
      </div>
      <label className="block text-[12.5px]">
        <span className="mb-1 block text-muted">API 地址</span>
        <input className="field" aria-label="API 地址" value={cfg.baseUrl} spellCheck={false} onChange={(e) => save({ ...cfg, baseUrl: e.target.value })} />
      </label>
      <div className="text-[12.5px]">
        <span className="mb-1 block text-muted">API 密钥 {hasKey && <b className="text-ink">· 已保存</b>}</span>
        <div className="flex gap-2">
          <input className="field" type="password" aria-label="API 密钥" autoComplete="off" placeholder={hasKey ? '••••••••（已保存，输入新的密钥以替换）' : '粘贴你的密钥'} value={keyInput} onChange={(e) => setKeyInput(e.target.value)} />
          <button className="btn bordered" onClick={() => void saveKey()} disabled={!keyInput.trim()}>保存密钥</button>
          {hasKey && <button className="btn" onClick={() => void removeKey()}>移除</button>}
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button className="btn bordered" onClick={() => void test()} disabled={busy || !hasKey}>{busy ? '测试中…' : '测试连接'}</button>
        {status && <span role="status" className="text-[12.5px]" style={{ color: status.ok ? undefined : 'var(--danger)' }}>{status.text}</span>}
      </div>
    </div>
  )
}
