import { Sparkles } from 'lucide-react'
import { addChild, setText } from '../../../core/tree'
import { normalizeTag } from '../../../core/tags'
import type { Plugin, PluginContext } from '../../types'
import { beginActivity, shortModel } from './activity'
import { AiSettings } from './AiSettings'
import { AiStatus } from './AiStatus'
import { chat, MAP_MAX_TOKENS, parseAiJson, parseItems, parseText, parseTree, type AiConfig, type ChatMessage } from './client'
import { expandMessages, gapsMessages, generateMessages, MAX_SOURCE_CHARS, rewriteMessages, summarizeMessages } from './prompts'

export const AI_DEFAULTS: AiConfig = { kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', timeoutMs: 60_000 }

type Task = 'expand' | 'gaps' | 'summarize' | 'rewrite'

const WORKING = new Set<string>()

async function run(ctx: PluginContext, task: Task) {
  const cfg = await ctx.settings.get(AI_DEFAULTS)
  const key = (await ctx.secrets!.get('apikey')) ?? ''
  if (!key.trim()) {
    ctx.ui.toast('请先添加 API 密钥（设置 → AI 助手）', 'error')
    ctx.ui.openSettings()
    return
  }
  const doc = ctx.docs.current()
  const mapId = ctx.docs.openId()
  const sel = ctx.docs.selection()
  const id = sel[sel.length - 1]
  if (!doc || !mapId || !id || !doc.nodes[id]) {
    ctx.ui.toast('请先选择一个节点', 'info')
    return
  }
  if (WORKING.has(mapId)) return ctx.ui.toast('AI 仍在处理此导图', 'info')
  const messages: ChatMessage[] = { expand: expandMessages, gaps: gapsMessages, summarize: summarizeMessages, rewrite: rewriteMessages }[task](doc, id)

  const name = (doc.nodes[id].text.replace(/\s+/g, ' ').trim() || '此节点').slice(0, 40)
  const activity = beginActivity(`${{ expand: '正在扩展', gaps: '正在查漏补缺', summarize: '正在总结', rewrite: '正在改写' }[task]}“${name}”`, `正在询问 ${shortModel(cfg.model)}`)
  WORKING.add(mapId)
  try {
    const answer = await chat(cfg, key, messages, ctx.net!)
    // the map may have changed or closed while the model was thinking
    if (ctx.docs.openId() !== mapId || !ctx.docs.current()?.nodes[id]) {
      ctx.ui.toast('AI 处理期间导图发生了变更，因此未采用其回答', 'info')
      return
    }
    activity.step('正在读取回答')
    const json = parseAiJson(answer)
    if (task === 'expand' || task === 'gaps') {
      const items = parseItems(json)
      if (!items) return ctx.ui.toast('AI 未返回可用的列表，未做任何更改。', 'error')
      ctx.docs.edit(task === 'expand' ? 'AI：扩展' : 'AI：查漏补缺', (d) => {
        for (const text of items) {
          const nid = addChild(d, id, text)
          if (task === 'gaps') d.nodes[nid].tags = [normalizeTag('ai-gap')]
        }
      })
      ctx.ui.toast(`已添加 ${items.length} 个节点。撤销会将其全部移除。`, 'success')
    } else {
      const text = parseText(json)
      if (!text) return ctx.ui.toast('AI 未返回可用的回答，未做任何更改。', 'error')
      ctx.docs.edit(task === 'summarize' ? 'AI：总结' : 'AI：改写', (d) => {
        if (task === 'summarize') {
          d.nodes[id].notes = text
          d.nodes[id].notesFmt = 'md'
        } else setText(d, id, text)
      })
      ctx.ui.toast(task === 'summarize' ? '总结已写入笔记。' : '文本已改写。撤销可恢复原文。', 'success')
    }
  } catch (e) {
    ctx.ui.toast(e instanceof Error ? e.message : String(e), 'error')
  } finally {
    WORKING.delete(mapId)
    activity.end()
  }
}

/** Ask for a topic or a text, then make a new map from the model's answer and open it. */
async function generate(ctx: PluginContext) {
  const cfg = await ctx.settings.get(AI_DEFAULTS)
  const key = (await ctx.secrets!.get('apikey')) ?? ''
  if (!key.trim()) {
    ctx.ui.toast('请先添加 API 密钥（设置 → AI 助手）', 'error')
    ctx.ui.openSettings()
    return
  }
  await ctx.ui.prompt({
    title: '用 AI 新建导图',
    body: `输入一个主题，或粘贴笔记、文章。内容会发送到你设置的 AI 服务（${cfg.model}）。过长的文本会在 ${MAX_SOURCE_CHARS.toLocaleString('en')} 个字符处截断。`,
    placeholder: '例如：为一款移动应用策划产品发布',
    multiline: true,
    confirmLabel: '生成导图',
    submit: async (source, state) => {
      let answer: string
      state.status(`正在向 ${shortModel(cfg.model)} 询问导图…`)
      try {
        answer = await chat(cfg, key, generateMessages(source), ctx.net!, MAP_MAX_TOKENS)
      } catch (e) {
        return e instanceof Error ? e.message : String(e)
      }
      if (state.cancelled()) return
      state.status('正在读取回答…')
      const map = parseTree(parseAiJson(answer))
      if (!map) return 'AI 未返回可用的导图。请重试，或换用其他模型。'
      state.status(`正在构建导图（${map.count} 个节点）…`)
      await ctx.library.create(map.tree, { open: true })
      ctx.ui.toast(`AI 已生成包含 ${map.count} 个节点的导图`, 'success')
    },
  })
}

export const aiPlugin: Plugin = {
  manifest: {
    id: 'mindroot.ai',
    name: 'AI 助手',
    version: '1.1.0',
    description: '根据主题或粘贴的文本新建导图。扩展节点、总结分支、查漏补缺或改写文本。支持你自选的模型（OpenAI 兼容或 Anthropic 兼容）。只会发送你提供的内容或选中的分支。',
    permissions: ['net', 'secrets'],
  },
  activate(ctx) {
    const cmd = (id: Task, title: string) => ctx.commands.register({ id, title, group: 'AI', run: () => run(ctx, id) })
    cmd('expand', 'AI：扩展此节点')
    cmd('gaps', 'AI：为此节点查漏补缺')
    cmd('summarize', 'AI：将此分支总结到笔记')
    cmd('rewrite', 'AI：改写此节点的文本')
    ctx.commands.register({ id: 'generate', title: 'AI：从主题或文本新建导图', group: 'AI', run: () => generate(ctx) })
    ctx.newMap.register({ id: 'generate', title: '用 AI 生成', hint: '根据主题或粘贴的文本新建导图', icon: <Sparkles size={15} />, run: () => generate(ctx) })
    ctx.status.register({ id: 'working', order: 10, render: () => <AiStatus /> })
    ctx.settingsPanel.register({ title: 'AI 助手', render: () => <AiSettings ctx={ctx} /> })
  },
}
