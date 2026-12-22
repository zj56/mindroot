import { useEffect, useState } from 'react'
import { FileCode2, FileImage, FileJson, FileText, FileType2, Globe, List, Loader2, Shapes, X } from 'lucide-react'
import { useRegistry } from '../plugins/host'
import { buildSvg, exportMap, type ExportFormat } from '../io/exporters'
import { useDoc } from '../state/doc'
import { toast, ui, useUi } from '../state/ui'
import { Modal } from './Overlays'

const FORMATS: { id: ExportFormat; name: string; ext: string; blurb: string; icon: typeof FileImage; visual: boolean }[] = [
  { id: 'png', name: 'PNG 图片', ext: '.png', blurb: '清晰的位图，适合幻灯片和聊天分享。', icon: FileImage, visual: true },
  { id: 'svg', name: 'SVG 矢量图', ext: '.svg', blurb: '任意缩放不失真。可在 Figma、Illustrator 和浏览器中打开。', icon: Shapes, visual: true },
  { id: 'pdf', name: 'PDF（矢量）', ext: '.pdf', blurb: '任意缩放都清晰，文本可选中和搜索。', icon: FileType2, visual: true },
  { id: 'pdfimage', name: 'PDF（图片）', ext: '.pdf', blurb: '将导图作为一整张图片放在页面上。支持所有语言文字。', icon: FileType2, visual: true },
  { id: 'md', name: 'Markdown 大纲', ext: '.md', blurb: '包含笔记和清单的嵌套列表。', icon: FileText, visual: false },
  { id: 'opml', name: 'OPML 大纲', ext: '.opml', blurb: '适用于大纲工具和订阅阅读器的嵌套大纲。', icon: List, visual: false },
  { id: 'html', name: '网页', ext: '.html', blurb: '单个文件，随处可打开：可平移、缩放、折叠、查看笔记。', icon: Globe, visual: false },
  { id: 'json', name: 'Mindroot 文件', ext: '.json', blurb: '可重新导入的完整备份。', icon: FileJson, visual: false },
]

export function ExportDialog() {
  const open = useUi((s) => s.exportOpen)
  if (!open) return null
  return <Inner />
}

function Inner() {
  const doc = useDoc((s) => s.doc)!
  const appDark = useUi((s) => s.dark)
  const [format, setFormat] = useState<ExportFormat>('png')
  const [dark, setDark] = useState(appDark)
  const [transparent, setTransparent] = useState(false)
  const [scale, setScale] = useState<1 | 2 | 3>(2)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const pluginFormats = useRegistry((s) => s.exporters)
  const formats = [
    ...FORMATS,
    ...pluginFormats.map((p) => ({ id: `plugin:${p.id}` as ExportFormat, name: p.title, ext: p.extension, blurb: '由插件添加。', icon: FileCode2, visual: false })),
  ]
  const f = formats.find((x) => x.id === format) ?? formats[0]

  useEffect(() => {
    if (!f.visual) return setPreview(null)
    let url: string | null = null
    let alive = true
    const t = setTimeout(async () => {
      try {
        const { svg } = await buildSvg(doc, { dark, transparent, scale })
        if (!alive) return
        url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
        setPreview(url)
      } catch {
        setPreview(null)
      }
    }, 60)
    return () => {
      alive = false
      clearTimeout(t)
      if (url) URL.revokeObjectURL(url)
    }
  }, [doc, dark, transparent, scale, f.visual])

  const run = async () => {
    setBusy(true)
    try {
      const ok = await exportMap(doc, format, { dark, transparent, scale })
      if (ok) {
        toast(`已导出 ${f.name}`, 'success')
        ui.setExport(false)
      }
    } catch (e) {
      toast(`导出失败：${e instanceof Error ? e.message : e}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal onClose={() => ui.setExport(false)} label="导出" width={780} top="8vh">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-[15px] font-semibold">导出“{doc.meta.title}”</h2>
        <button className="btn icon" aria-label="关闭" onClick={() => ui.setExport(false)}><X size={16} /></button>
      </div>
      <div className="grid gap-0 sm:grid-cols-[250px_1fr]">
        <div className="space-y-1 border-line p-3 sm:border-r">
          {formats.map((x) => (
            <button key={x.id} onClick={() => setFormat(x.id)} aria-pressed={format === x.id}
              className={`flex w-full items-start gap-3 rounded-xl border p-2.5 text-left transition-colors ${format === x.id ? 'border-accent bg-active' : 'border-transparent hover:bg-hover'}`}>
              <x.icon size={18} className={format === x.id ? 'text-accent' : 'text-muted'} />
              <span>
                <span className="block text-[13.5px] font-medium">{x.name} <span className="text-muted">{x.ext}</span></span>
                <span className="block text-[11.5px] leading-snug text-muted">{x.blurb}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="flex min-h-[340px] flex-col p-4">
          {f.visual ? (
            <>
              <div className="relative flex min-h-[220px] flex-1 items-center justify-center overflow-hidden rounded-xl border border-line"
                style={{ background: transparent ? 'repeating-conic-gradient(var(--hover) 0% 25%, transparent 0% 50%) 50% / 16px 16px' : undefined }}>
                {preview ? <img src={preview} alt="导出预览" className="max-h-[300px] max-w-full object-contain" /> : <Loader2 className="animate-spin text-muted" />}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
                <label className="flex items-center gap-2 text-[13px]">
                  <span className="text-muted">外观</span>
                  <span className="seg">
                    <button className={!dark ? 'on' : ''} onClick={() => setDark(false)}>浅色</button>
                    <button className={dark ? 'on' : ''} onClick={() => setDark(true)}>深色</button>
                  </span>
                </label>
                {(format === 'png' || format === 'svg') && (
                  <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />
                    透明背景
                  </label>
                )}
                {format !== 'svg' && (
                  <label className="flex items-center gap-2 text-[13px]">
                    <span className="text-muted">质量</span>
                    <span className="seg">
                      {([1, 2, 3] as const).map((s) => (
                        <button key={s} className={scale === s ? 'on' : ''} onClick={() => setScale(s)}>{s}×</button>
                      ))}
                    </span>
                  </label>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--line-strong)] p-6 text-center">
              <f.icon size={32} className="text-muted" />
              <p className="max-w-xs text-[13px] text-muted">{f.blurb}</p>
            </div>
          )}
          <div className="mt-4 flex items-center justify-between">
            <span className="text-[12px] text-muted">{Object.keys(doc.nodes).length} 个节点</span>
            <button className="btn primary" style={{ height: 36, paddingInline: 18 }} onClick={run} disabled={busy}>
              {busy && <Loader2 size={15} className="animate-spin" />} 导出 {f.ext}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
