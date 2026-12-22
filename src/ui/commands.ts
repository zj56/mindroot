import { THEMES } from '../core/themes'
import type { BgKind, EdgeKind, FontId, LayoutKind } from '../core/types'
import { isTauri, modKey } from '../io/env'
import {
  addChild, addFloatAt, addSibling, commit, deleteSelection, duplicateSelection, expandToLevel, floatSelection, groupSelection, indent, outdent, redo, reorder, select,
  selectAll, setConnectFrom, toggleFocus, startEdit, summarizeSelection, toggleCollapse, undo, ungroupSelection, useDoc, primary,
} from '../state/doc'
import { flushSave } from '../state/persist'
import { startPresentation } from '../state/present'
import { createMap, refreshLibrary, useLibrary } from '../state/library'
import { saveAsTemplate } from '../state/templates'
import { useRegistry } from '../plugins/host'
import { startTour } from '../state/tour'
import { cycleTheme, goTo, toast, ui } from '../state/ui'
import { fitView, screenToWorld, setView, useView, zoomBy } from '../state/view'

export interface Command {
  id: string
  title: string
  group: string
  hint?: string
  /** More words that find this command in the palette. */
  keywords?: string
  run: () => void
}

export const LAYOUTS: { id: LayoutKind; name: string }[] = [
  { id: 'mindmap', name: '思维导图（两侧）' },
  { id: 'right', name: '向右树状图' },
  { id: 'left', name: '向左树状图' },
  { id: 'down', name: '组织架构图（向下）' },
  { id: 'up', name: '组织架构图（向上）' },
  { id: 'radial', name: '放射状' },
]
export const EDGES: { id: EdgeKind; name: string }[] = [
  { id: 'curve', name: '曲线' },
  { id: 'elbow', name: '折线' },
  { id: 'straight', name: '直线' },
]
export const BGS: { id: BgKind; name: string }[] = [
  { id: 'dots', name: '圆点' },
  { id: 'grid', name: '网格' },
  { id: 'none', name: '无' },
]

export const setLayout = (layout: LayoutKind) => {
  commit((d) => void (d.layout = layout))
  setTimeout(fitCurrent, 30)
}
export const setEdge = (edge: EdgeKind) => commit((d) => void (d.edge = edge))
export const setMapTheme = (id: string) => commit((d) => { d.themeId = id; delete d.customTheme })
export const setFont = (font: FontId | undefined) => commit((d) => { if (font && font !== 'inter') d.font = font; else delete d.font })
export const setDirection = (dir: 'ltr' | 'rtl') => {
  commit((d) => { if (dir === 'rtl') d.dir = 'rtl'; else delete d.dir })
  setTimeout(fitCurrent, 30)
}
export const setBg = (bg: BgKind) => commit((d) => void (d.bg = bg))

export function fitCurrent(animate = true) {
  const l = useDoc.getState().layout
  if (l) fitView(l.bounds, animate)
}

export function fitSelection() {
  const { layout, selection } = useDoc.getState()
  if (!layout) return
  const boxes = selection.map((id) => layout.boxes[id]).filter(Boolean)
  if (!boxes.length) return fitCurrent()
  const x0 = Math.min(...boxes.map((b) => b.x))
  const y0 = Math.min(...boxes.map((b) => b.y))
  const x1 = Math.max(...boxes.map((b) => b.x + b.w))
  const y1 = Math.max(...boxes.map((b) => b.y + b.h))
  fitView({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
}

export function resetZoom() {
  const { w, h, k, x, y } = useView.getState()
  const cx = (w / 2 - x) / k
  const cy = (h / 2 - y) / k
  setView({ k: 1, x: w / 2 - cx, y: h / 2 - cy })
}

export async function goHome() {
  await flushSave()
  goTo({ name: 'dashboard' })
}

export async function newMapAndOpen() {
  await flushSave()
  const id = await createMap('blank')
  goTo({ name: 'editor', id })
}

/** World position of the middle of the visible canvas. */
function centre(): [number, number] {
  const { w, h } = useView.getState()
  const p = screenToWorld(w / 2, h / 2)
  return [p.x, p.y]
}

export function buildCommands(): Command[] {
  const c = (group: string, id: string, title: string, run: () => void, hint?: string): Command => ({ group, id, title, run, hint })
  const list: Command[] = [
    c('编辑', 'child', '添加子节点', () => addChild(), 'Tab'),
    c('编辑', 'sibling', '添加同级节点', () => addSibling(), 'Enter'),
    c('编辑', 'sibling-before', '在上方添加同级节点', () => addSibling(true), 'Shift Enter'),
    c('编辑', 'edit', '编辑文本', () => startEdit(), 'F2'),
    c('编辑', 'dup', '创建副本', duplicateSelection, `${modKey} D`),
    c('编辑', 'del', '删除', deleteSelection, 'Del'),
    c('编辑', 'undo', '撤销', undo, `${modKey} Z`),
    c('编辑', 'redo', '重做', redo, `${modKey} ⇧ Z`),
    c('编辑', 'selall', '全选', selectAll, `${modKey} A`),
    c('编辑', 'indent', '缩进（成为上一个节点的子节点）', indent, '⌥ →'),
    c('编辑', 'outdent', '减少缩进（上移一级）', outdent, '⌥ ←'),
    c('编辑', 'up', '在同级节点中上移', () => reorder(-1), '⌥ ↑'),
    c('编辑', 'down', '在同级节点中下移', () => reorder(1), '⌥ ↓'),
    c('编辑', 'connect', '链接到其他节点…', () => {
      const p = primary()
      if (p) {
        setConnectFrom(p)
        toast('点击要链接的节点 · 按 Esc 取消')
      }
    }),
    c('排列', 'group', '将选中的同级节点分组（边界）', () => {
      if (!groupSelection()) toast('请选择具有同一父节点的节点进行分组')
    }),
    c('排列', 'ungroup', '移除选中节点所在的分组', () => {
      if (!ungroupSelection()) toast('所选节点不在分组中')
    }),
    c('排列', 'summary', '为选中的同级节点添加概要', () => {
      if (!summarizeSelection()) toast('请选择两个或更多相邻的同级节点以添加概要')
    }),
    c('排列', 'float', '将所选内容设为自由分支', () => {
      if (!floatSelection()) toast('请选择不是中心主题的节点')
    }),
    c('排列', 'new-float', '添加自由节点', () => addFloatAt(...centre())),
    c('排列', 'new-sticky', '添加便签', () => addFloatAt(...centre(), true)),
    c('视图', 'present', '演示：一次显示一个节点', () => { if (!startPresentation('node')) toast('请先添加一些节点再演示') }, 'F5'),
    c('视图', 'present-branch', '演示：一次显示一个分支', () => { if (!startPresentation('branch')) toast('请先添加一些节点再演示') }),
    c('视图', 'focus', '聚焦所选分支 / 退出专注', () => { toggleFocus(); setTimeout(fitCurrent, 30) }, `${modKey} .`),
    c('视图', 'collapse', '折叠 / 展开', () => toggleCollapse(), 'Space'),
    c('视图', 'expand-all', '全部展开', () => expandToLevel(null)),
    c('视图', 'collapse-1', '折叠到第 1 级', () => expandToLevel(1)),
    c('视图', 'collapse-2', '折叠到第 2 级', () => expandToLevel(2)),
    c('视图', 'fit', '使导图适应屏幕', () => fitCurrent(), `${modKey} 0`),
    c('视图', 'fit-sel', '缩放到所选节点', fitSelection),
    c('视图', 'zoom100', '实际大小', resetZoom, `${modKey} 1`),
    c('视图', 'zin', '放大', () => zoomBy(1.25), `${modKey} =`),
    c('视图', 'zout', '缩小', () => zoomBy(0.8), `${modKey} -`),
    c('视图', 'outline', '切换大纲面板', ui.toggleOutline, `${modKey} ⇧ O`),
    c('视图', 'inspector', '切换侧边栏', ui.toggleInspector, `${modKey} I`),
    c('视图', 'theme-mode', '切换浅色 / 深色 / 跟随系统', cycleTheme),
    c('视图', 'clear-tags', '清除标签筛选', () => ui.setTagFilter([])),
    c('导图', 'dir-rtl', '方向：从右到左（镜像导图）', () => setDirection('rtl')),
    c('导图', 'dir-ltr', '方向：从左到右', () => setDirection('ltr')),
    c('导图', 'search', '在导图中查找', () => ui.setSearch(true), `${modKey} F`),
    c('导图', 'export', '导出…', () => ui.setExport(true), `${modKey} E`),
    c('导图', 'history', '此导图的历史…', () => ui.setHistory(true)),
    c('导图', 'compare', '与其他导图比较…', () => { if (!useLibrary.getState().loaded) void refreshLibrary(); ui.setComparePicker(true) }),
    c('导图', 'save-template', '将此导图保存为模板', () => {
      void saveAsTemplate().then(() => toast('已保存为模板。可在全部导图页面找到。', 'success')).catch((e) => toast(String(e instanceof Error ? e.message : e), 'error'))
    }),
    c('导图', 'new', '新建导图', () => void newMapAndOpen()),
    c('导图', 'home', '全部导图', () => void goHome()),
    { ...c('帮助', 'help', '键盘快捷键', () => ui.setHelp(true), '?'), keywords: '? 快捷键 热键 速查 帮助' },
    { ...c('帮助', 'tour', '显示快速导览', () => startTour(true)), keywords: '教程 指南 入门 开始 导览' },
    c('帮助', 'settings', '设置与插件…', () => ui.setSettings(true, 'general'), `${modKey} ,`),
  ]
  if (!isTauri) list.push({ ...c('帮助', 'download', '下载桌面端', () => ui.setDownload(true)), keywords: '安装 安装包 mac windows linux dmg exe 应用' })
  for (const l of LAYOUTS) list.push(c('布局', `layout-${l.id}`, `布局：${l.name}`, () => setLayout(l.id)))
  for (const e of EDGES) list.push(c('连线', `edge-${e.id}`, `连线：${e.name}`, () => setEdge(e.id)))
  for (const t of THEMES) list.push(c('主题', `theme-${t.id}`, `颜色主题：${t.name}`, () => setMapTheme(t.id)))
  for (const b of BGS) list.push(c('主题', `bg-${b.id}`, `背景：${b.name}`, () => setBg(b.id)))
  for (const p of useRegistry.getState().commands) list.push({ id: p.id, title: p.title, group: p.group, hint: p.hint, run: p.run })
  return list
}

export { select }
