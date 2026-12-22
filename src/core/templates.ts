import { uid } from './ids'
import { docFromOutline, parseOutline } from './outline'
import type { LayoutKind, MapDoc } from './types'

export interface Template {
  id: string
  name: string
  blurb: string
  layout: LayoutKind
  themeId: string
  outline: string
}

export const TEMPLATES: Template[] = [
  {
    id: 'blank',
    name: '空白导图',
    blurb: '只有一个中心主题，从任意处开始。',
    layout: 'mindmap',
    themeId: 'mint',
    outline: '# 中心主题',
  },
  {
    id: 'brainstorm',
    name: '头脑风暴',
    blurb: '先发散，再归类和挑选。',
    layout: 'mindmap',
    themeId: 'sunset',
    outline: `# 头脑风暴主题
- 问题
  - 这是给谁用的？
  - 成功是什么样子？
- 大胆的想法
  - 想法 1
  - 想法 2
- 限制条件
  - 时间
  - 预算
- 下一步
  - [ ] 选出前三名
  - [ ] 验证风险最高的想法`,
  },
  {
    id: 'project',
    name: '项目计划',
    blurb: '目标、里程碑、风险与负责人。',
    layout: 'right',
    themeId: 'ocean',
    outline: `# 项目名称
- 目标
  - 期望的成果
  - 如何衡量
- 里程碑
  - 启动
  - 原型
  - 发布
- 风险
  - 范围蔓延
  - 依赖项
- 团队
  - 负责人
  - 评审人`,
  },
  {
    id: 'weekly',
    name: '周计划',
    blurb: '一页看清你的一周。',
    layout: 'down',
    themeId: 'forest',
    outline: `# 本周
- 周一
  - 首要任务
- 周二
- 周三
- 周四
- 周五
  - 回顾本周
- 习惯
  - [ ] 运动
  - [ ] 阅读 20 分钟`,
  },
  {
    id: 'swot',
    name: 'SWOT 分析',
    blurb: '优势、劣势、机会、威胁。',
    layout: 'radial',
    themeId: 'grape',
    outline: `# SWOT
- 优势
  - 我们擅长的事
- 劣势
  - 我们欠缺的
- 机会
  - 可利用的趋势
- 威胁
  - 可能对我们造成伤害的因素`,
  },
  {
    id: 'study',
    name: '学习笔记',
    blurb: '概念、示例与待解问题。',
    layout: 'mindmap',
    themeId: 'mint',
    outline: `# 学科
- 核心概念
  - 概念 A
  - 概念 B
- 示例
- 待解问题
  - 还有哪些不清楚的地方？
- 总结`,
  },
]

export function docFromTemplate(t: Template): MapDoc {
  const doc = docFromOutline(parseOutline(t.outline))
  doc.layout = t.layout
  doc.themeId = t.themeId
  return doc
}

/** A copy of `doc` where every node, link, group and bracket has a new id. Links to other maps keep pointing where they did. */
export function cloneDocWithNewIds(doc: MapDoc): MapDoc {
  const map = new Map<string, string>()
  for (const id of Object.keys(doc.nodes)) map.set(id, uid())
  const m = (id: string) => map.get(id) ?? id
  const nodes: MapDoc['nodes'] = {}
  for (const n of Object.values(doc.nodes)) {
    const c = structuredClone(n)
    nodes[m(n.id)] = { ...c, id: m(n.id), parentId: n.parentId ? m(n.parentId) : null, children: n.children.map(m) }
  }
  const out: MapDoc = {
    ...structuredClone({ ...doc, nodes: {}, relations: [], groups: undefined, summaries: undefined }),
    root: m(doc.root),
    nodes,
    relations: doc.relations.map((r) => ({ ...r, id: uid(8), from: m(r.from), to: m(r.to) })),
  }
  if (doc.groups?.length) out.groups = doc.groups.map((g) => ({ ...g, id: uid(8), ids: g.ids.map(m) }))
  else delete out.groups
  if (doc.summaries?.length) out.summaries = doc.summaries.map((s) => ({ ...s, id: uid(8), parentId: m(s.parentId), from: m(s.from), to: m(s.to) }))
  else delete out.summaries
  return out
}

/** A map made from `doc` to be saved as a template: its own map id, the given name as title, and none of the library marks. */
export function templateDoc(doc: MapDoc, name: string): MapDoc {
  const c = cloneDocWithNewIds(doc)
  const now = Date.now()
  c.nodes[c.root].text = name.trim() || c.nodes[c.root].text
  c.meta = { id: uid(12), title: c.nodes[c.root].text, createdAt: now, updatedAt: now, nodeCount: Object.keys(c.nodes).length, tags: [], trashedAt: null }
  return c
}
