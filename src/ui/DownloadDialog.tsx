import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, Download, ExternalLink, X } from 'lucide-react'
import { downloads, installSteps, OS_NAMES, primaryDownload, RELEASES_URL, type Arch, type DesktopOs } from '../core/download'
import { APP_VERSION, latestReleaseVersion, visitorArch, visitorOs } from '../io/release'
import { ui, useUi } from '../state/ui'
import { Modal } from './Overlays'

const TABS: DesktopOs[] = ['mac', 'windows', 'linux']

/** Web version only: the installer for this computer, the other installers, and how to install an unsigned app. */
export function DownloadDialog() {
  const open = useUi((s) => s.downloadOpen)
  if (!open) return null
  return <DownloadBody />
}

function DownloadBody() {
  const close = () => ui.setDownload(false)
  const known = visitorOs === 'mac' || visitorOs === 'windows' || visitorOs === 'linux'
  const [tab, setTab] = useState<DesktopOs>(known ? (visitorOs as DesktopOs) : 'mac')
  const [arch, setArch] = useState<Arch>('unknown')
  const [version, setVersion] = useState(APP_VERSION)
  useEffect(() => {
    let live = true
    void visitorArch().then((a) => live && setArch(a))
    void latestReleaseVersion().then((v) => live && setVersion(v))
    return () => { live = false }
  }, [])

  const list = useMemo(() => downloads(version), [version])
  // The large button is for this computer. On the tab of another system, the first file of that system leads.
  const main = tab === visitorOs ? primaryDownload(list, visitorOs, arch) : null
  const files = list.filter((d) => d.os === tab)
  const others = main ? files.filter((d) => d.id !== main.id) : files
  const noBuild = tab === visitorOs && !main // Linux on ARM

  return (
    <Modal onClose={close} label="下载桌面端" width={600} top="7vh">
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <div>
          <h2 className="text-[15px] font-semibold">获取 Mindroot 桌面端</h2>
          <p className="text-[12.5px] text-muted">版本 {version} · 免费开源</p>
        </div>
        <button className="btn icon" aria-label="关闭" onClick={close}><X size={16} /></button>
      </div>

      <div className="max-h-[74vh] overflow-y-auto p-5">
        <p className="mb-4 text-[13px] text-muted" style={{ textWrap: 'pretty' }}>
          桌面端将导图以普通文件的形式保存在你的磁盘上，并提供 Git 同步、任意应用中的快速记录，以及可配合所有服务使用的 AI 助手。
        </p>

        <div className="seg mb-4" role="tablist" aria-label="操作系统">
          {TABS.map((os) => (
            <button key={os} role="tab" aria-selected={tab === os} className={tab === os ? 'on' : ''} onClick={() => setTab(os)}>
              {OS_NAMES[os]}{os === visitorOs ? ' · 本机' : ''}
            </button>
          ))}
        </div>

        {!known && tab === 'mac' && (
          <p className="mb-3 text-[12.5px] text-muted" data-testid="download-unknown">
            {visitorOs === 'mobile'
              ? 'Mindroot 目前还没有手机或平板应用。请在电脑上打开此页面进行安装，或在此下载文件以备后用。'
              : '此系统没有可用的安装程序。如果你想为其他电脑获取文件，请在上方选择对应的系统。'}
          </p>
        )}

        {main && (
          <a className="btn primary mb-2 w-full justify-center" style={{ height: 46, fontSize: 14 }} href={main.url} download data-testid="download-main">
            <Download size={17} /> 下载 {OS_NAMES[main.os]} 版 <span className="opacity-80">· {main.label}</span>
          </a>
        )}
        {main && <p className="mb-3 text-center text-[12px] text-muted">{main.file}</p>}
        {noBuild && (
          <p className="mb-3 text-[12.5px] text-muted" data-testid="download-nobuild">
            目前还没有适用于 ARM 版 Linux 的安装包。以下文件适用于 x86-64 电脑。你也可以从源码构建应用。
          </p>
        )}

        <div className="mb-5 space-y-1.5" aria-label={`${main ? '其他文件' : '文件'}（${OS_NAMES[tab]}）`} role="group">
          {main && others.length > 0 && <div className="label mb-1.5">{OS_NAMES[tab]} 的其他文件</div>}
          {others.map((d) => (
            <a key={d.id} href={d.url} download data-testid={`download-${d.id}`}
              className="flex items-center gap-3 rounded-xl border border-line px-3 py-2 text-[13px] transition-colors hover:bg-hover">
              <Download size={15} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{d.label}</span>
                <span className="block truncate text-[12px] text-muted">{d.detail}</span>
              </span>
            </a>
          ))}
        </div>

        <div className="label mb-2">如何在 {OS_NAMES[tab]} 上安装</div>
        <ol className="space-y-2.5 text-[13px]" data-testid="install-steps">
          {installSteps(tab).map((s, i) => (
            <li key={i} className="flex gap-3">
              <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-hover text-[11px] font-semibold text-muted">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <span style={{ textWrap: 'pretty' }}>{s.text}</span>
                {s.code && <CodeLine code={s.code} />}
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[12.5px] text-muted" style={{ textWrap: 'pretty' }}>
          为什么会有警告？签名证书每年都需要付费，而本项目目前还没有。代码是开放的，每个安装包都由 GitHub 根据代码构建。
        </p>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-2.5 text-[12.5px] text-muted">
        <span>此浏览器中的导图会保留在这里。导出后即可迁移到桌面端。</span>
        <a className="inline-flex shrink-0 items-center gap-1 font-medium text-accent hover:underline" href={RELEASES_URL} target="_blank" rel="noreferrer">
          所有文件与说明 <ExternalLink size={12} />
        </a>
      </div>
    </Modal>
  )
}

function CodeLine({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch { /* no clipboard access: the user selects the text */ }
  }
  return (
    <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-line bg-hover py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12px]" dir="ltr">{code}</code>
      <button className="btn icon shrink-0" style={{ width: 26, height: 26 }} aria-label={copied ? '已复制' : '复制命令'} onClick={() => void copy()}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  )
}
