// Installing the web version as an app on a phone, a tablet or a computer.
// Pure: the browser facts come in as arguments, so a test can give any browser.

export type InstallMode =
  /** Already running as an installed app, or not the web version: show nothing. */
  | 'none'
  /** The browser can install the app with one tap (Chrome, Edge, Samsung Internet): use the saved install event. */
  | 'prompt'
  /** iPhone or iPad: the browser has no install button. The user must use Share, then Add to Home Screen. */
  | 'ios'

export interface InstallFacts {
  userAgent?: string
  /** `navigator.platform`. */
  platform?: string
  /** `navigator.maxTouchPoints`. An iPad says it is a Mac; a Mac has no touch screen. */
  maxTouchPoints?: number
  /** The app runs in its own window (installed). */
  standalone?: boolean
  /** The browser gave a `beforeinstallprompt` event that was not used yet. */
  canPrompt?: boolean
}

export function isIos(f: Pick<InstallFacts, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
  if (/iPhone|iPad|iPod/i.test(f.userAgent ?? '')) return true
  return /Mac/i.test(f.platform ?? '') && (f.maxTouchPoints ?? 0) > 1
}

export function installMode(f: InstallFacts): InstallMode {
  if (f.standalone) return 'none'
  if (f.canPrompt) return 'prompt'
  if (isIos(f)) return 'ios'
  return 'none'
}
