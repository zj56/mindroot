import { describe, expect, it } from 'vitest'
import { installMode, isIos } from '../src/core/pwa'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

describe('installMode', () => {
  it('uses the saved install event when the browser gave one', () => {
    expect(installMode({ userAgent: ANDROID, canPrompt: true })).toBe('prompt')
    expect(installMode({ userAgent: MAC, platform: 'MacIntel', canPrompt: true })).toBe('prompt')
  })

  it('shows the written steps on an iPhone or an iPad, which have no install event', () => {
    expect(installMode({ userAgent: IPHONE, platform: 'iPhone', maxTouchPoints: 5 })).toBe('ios')
    // An iPad asks for the desktop site: it says it is a Mac, but it has a touch screen.
    expect(installMode({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios')
  })

  it('shows nothing when the app is installed already', () => {
    expect(installMode({ userAgent: IPHONE, platform: 'iPhone', standalone: true })).toBe('none')
    expect(installMode({ userAgent: ANDROID, canPrompt: true, standalone: true })).toBe('none')
  })

  it('shows nothing where the browser cannot install (Firefox on a computer, Safari on a Mac)', () => {
    expect(installMode({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe('none')
    expect(installMode({})).toBe('none')
  })

  it('does not take a Mac for an iPad', () => {
    expect(isIos({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false)
    expect(isIos({ userAgent: MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true)
  })
})
