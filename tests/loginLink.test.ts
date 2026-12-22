import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installLoginLinkHandler } from '../src/io/loginLink'
import { useCloud } from '../src/plugins/builtin/cloud/state'

const TOKEN = 'k'.repeat(43)
let stop: (() => void) | null = null

beforeEach(() => {
  useCloud.setState({ ...useCloud.getInitialState() })
  history.replaceState(null, '', '/app/')
})
afterEach(() => {
  stop?.()
  stop = null
})

describe('installLoginLinkHandler', () => {
  it('takes the token from the address and removes it from the address bar', () => {
    history.replaceState(null, '', `/app/?x=1#/auth/${TOKEN}`)
    stop = installLoginLinkHandler()
    expect(useCloud.getState().pendingToken).toBe(TOKEN)
    expect(location.hash).toBe('#/')
    expect(location.pathname + location.search).toBe('/app/?x=1')
  })

  it('also works when the page is already open and the hash changes', () => {
    stop = installLoginLinkHandler()
    expect(useCloud.getState().pendingToken).toBeNull()
    location.hash = `#/auth/${TOKEN}`
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(useCloud.getState().pendingToken).toBe(TOKEN)
    expect(location.hash).toBe('#/')
  })

  it('ignores other addresses and tokens of the wrong shape', () => {
    history.replaceState(null, '', '/app/#/m/abc123')
    stop = installLoginLinkHandler()
    expect(useCloud.getState().pendingToken).toBeNull()
    expect(location.hash).toBe('#/m/abc123')
    history.replaceState(null, '', '/app/#/auth/short')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    expect(useCloud.getState().pendingToken).toBeNull()
  })
})
