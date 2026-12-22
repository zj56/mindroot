import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { modKey } from '../io/env'
import { useDoc } from '../state/doc'
import { endTour, startTour, tourEvent, tourSteps, useTour, type TourStep } from '../state/tour'
import { ui, useUi } from '../state/ui'

/** A touch screen or a narrow window has the Child and Sibling buttons, but no key for the command palette. */
const isTouch = () => typeof matchMedia !== 'undefined' && (matchMedia('(pointer: coarse)').matches || innerWidth < 640)

/** The first-use tour. It shows one short step at a time and moves on when the user does the step. */
export function Tour() {
  const active = useTour((s) => s.active)
  const step = useTour((s) => s.step)
  const touch = useRef(isTouch()).current

  useEffect(() => startTour(), [])

  // Watch what the user does: a new idea, or the command palette.
  useEffect(() => {
    if (!active) return
    const count = () => Object.keys(useDoc.getState().doc?.nodes ?? {}).length
    let before = count()
    const offDoc = useDoc.subscribe((s, prev) => {
      if (s.doc === prev.doc) return
      const now = count()
      if (now > before) tourEvent({ added: now - before, palette: false }, touch)
      before = now
    })
    const offUi = useUi.subscribe((s, prev) => {
      if (s.paletteOpen && !prev.paletteOpen) tourEvent({ added: 0, palette: true }, touch)
    })
    return () => { offDoc(); offUi() }
  }, [active, touch])

  if (!active) return null
  const steps = tourSteps(touch)
  const at = steps.indexOf(step)
  const text: Record<TourStep, ReactNode> = {
    child: touch
      ? <>点击下方的<b>子节点</b>添加你的第一个节点。</>
      : <>按 <kbd>Tab</kbd> 添加你的第一个节点。</>,
    sibling: touch
      ? <>输入名称，然后点击<b>同级节点</b>添加下一个节点。</>
      : <>输入名称，然后按 <kbd>Enter</kbd> 添加下一个节点。</>,
    palette: <>按 <kbd>{modKey} K</kbd> 查看所有命令。</>,
    done: touch
      ? <>就这些了。选中一个节点即可修改它的颜色、笔记等。</>
      : <>就这些了。要查看快捷键列表，按 <kbd>?</kbd>，或按 <kbd>{modKey} K</kbd> 并输入 <b>帮助</b>。</>,
  }
  return (
    <div
      data-tour={step}
      role="status"
      aria-live="polite"
      aria-label="快速导览"
      className="glass rise absolute left-1/2 top-[68px] z-20 flex w-max max-w-[min(540px,calc(100vw-24px))] -translate-x-1/2 items-center gap-3 rounded-2xl py-2.5 pl-4 pr-2.5 text-[13.5px]"
      style={{ background: 'var(--panel-solid)', boxShadow: 'var(--shadow-lg)' }}
    >
      <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
        {steps.map((s, i) => (
          <span key={s} className="h-1.5 rounded-full transition-all" style={{ width: i === at ? 14 : 6, background: i <= at ? 'var(--accent)' : 'var(--line)' }} />
        ))}
      </span>
      <span className="sr-only">第 {at + 1} 步，共 {steps.length} 步。</span>
      <span className="min-w-0 leading-relaxed" style={{ textWrap: 'balance' }}>{text[step]}</span>
      {step === 'done' ? (
        <span className="flex shrink-0 items-center gap-1.5">
          {!touch && <button className="btn bordered" style={{ height: 28 }} onClick={() => { endTour(); ui.setHelp(true) }}>快捷键</button>}
          <button className="btn primary" style={{ height: 28 }} onClick={endTour}>知道了</button>
        </span>
      ) : (
        <button className="btn icon shrink-0" style={{ width: 28, height: 28 }} aria-label="跳过导览" title="跳过导览" onClick={endTour}><X size={14} /></button>
      )}
    </div>
  )
}
