import { describe, expect, it } from 'vitest'
import { FOCUSABLE, nextFocusIndex } from '../src/lib/focusTrap'

describe('Tab inside a modal dialog', () => {
  it('wraps in both directions', () => {
    expect(nextFocusIndex(3, 0, false)).toBe(1)
    expect(nextFocusIndex(3, 2, false)).toBe(0)
    expect(nextFocusIndex(3, 0, true)).toBe(2)
    expect(nextFocusIndex(3, 2, true)).toBe(1)
  })

  it('brings an escaped focus back to the first or last stop', () => {
    expect(nextFocusIndex(3, -1, false)).toBe(0)
    expect(nextFocusIndex(3, -1, true)).toBe(2)
  })

  it('has no stop in an empty dialog', () => {
    expect(nextFocusIndex(0, -1, false)).toBe(-1)
  })

  it('excludes disabled controls and programmatic tab stops', () => {
    expect(FOCUSABLE).toContain('button:not([disabled])')
    expect(FOCUSABLE).toContain('input:not([disabled])')
    expect(FOCUSABLE).toContain('[tabindex]:not([tabindex="-1"])')
  })
})
