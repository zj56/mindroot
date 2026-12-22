import { describe, expect, it } from 'vitest'
import { formatBytes, formatLimit, percent } from '../src/plugins/builtin/cloud/format'

describe('formatBytes', () => {
  it('uses the unit a person reads', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(100 * 1024 * 1024)).toBe('100 MB')
    expect(formatBytes(5 * 1024 ** 3)).toBe('5 GB')
    expect(formatBytes(12.34 * 1024 * 1024)).toBe('12.3 MB')
  })
})

describe('formatLimit', () => {
  it('says "no limit" for a server without limits, whatever number it sends', () => {
    expect(formatLimit(9_223_372_036_854_775_807, formatBytes, true)).toBe('无限制')
    expect(formatLimit(2_147_483_647, (n) => String(n), true)).toBe('无限制') // the number a server without limits sends for maps
    expect(formatLimit(100 * 1024 * 1024, formatBytes, false)).toBe('100 MB')
    expect(formatLimit(200, (n) => String(n), undefined)).toBe('200')
  })
})

describe('percent', () => {
  it('is 0 to 100, and 0 for an empty limit or a server without limits', () => {
    expect(percent(50, 200)).toBe(25)
    expect(percent(300, 200)).toBe(100)
    expect(percent(0, 200)).toBe(0)
    expect(percent(5, 0)).toBe(0)
    expect(percent(5, 2_147_483_647, true)).toBe(0)
  })
})
