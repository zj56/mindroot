/**
 * The sign-in email holds a link like `https://mindroot.app/app/#/auth/<token>`. When the page opens from it,
 * this takes the token out of the address (so it is not left in the address bar, the history or a screenshot)
 * and gives it to Cloud sync, which uses it as soon as it is ready.
 */
import { receiveLoginLink } from '../plugins/builtin/cloud/state'

const LINK = /^#\/auth\/([A-Za-z0-9_-]{43})$/

function take() {
  const m = LINK.exec(location.hash)
  if (!m) return
  history.replaceState(null, '', location.pathname + location.search + '#/')
  receiveLoginLink(m[1])
}

/** Call once at start. Returns a function that stops listening. */
export function installLoginLinkHandler(): () => void {
  take()
  window.addEventListener('hashchange', take)
  return () => window.removeEventListener('hashchange', take)
}
