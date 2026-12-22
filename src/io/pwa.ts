import { useEffect, useState } from 'react'
import { installMode, type InstallMode } from '../core/pwa'
import { isTauri } from './env'

/** The event Chrome, Edge and Samsung Internet send when the app can be installed. It is not in the DOM types. */
interface InstallEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let saved: InstallEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

const standalone = () =>
  typeof matchMedia !== 'undefined' && (matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)

/**
 * Web version only, on a release build: keeps the app for offline start (public/sw.js) and saves the install event.
 * Call one time at start. The desktop app and `pnpm dev` do nothing.
 */
export function startPwa(): void {
  if (isTauri || typeof window === 'undefined') return
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // we show our own button, in the notice on the dashboard
    saved = e as InstallEvent
    notify()
  })
  window.addEventListener('appinstalled', () => { saved = null; notify() })
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    // After load, so the worker's first download does not slow the first screen.
    window.addEventListener('load', () => {
      const base = import.meta.env.BASE_URL
      navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch((err) => console.warn('service worker:', err))
    }, { once: true })
  }
}

/** Ask the browser to show its install dialog. False if there is no saved install event. */
export async function promptInstall(): Promise<boolean> {
  const ev = saved
  if (!ev) return false
  saved = null // the event works one time only
  notify()
  await ev.prompt()
  return (await ev.userChoice).outcome === 'accepted'
}

/** What the dashboard can offer for installing now. It updates when the browser sends the install event. */
export function useInstallMode(): InstallMode {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = () => bump((n) => n + 1)
    listeners.add(l)
    return () => { listeners.delete(l) }
  }, [])
  if (isTauri || typeof navigator === 'undefined') return 'none'
  return installMode({
    userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints,
    standalone: standalone(), canPrompt: saved !== null,
  })
}
