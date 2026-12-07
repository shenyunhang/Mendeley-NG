import { describe, expect, it } from 'vitest'
import { menuKeyAction, nextMenuIndex, selectableMenuIndices } from '../src/lib/menuNav'

const items = [
  { label: 'BibTeX' },
  { label: 'RIS', disabled: true },
  { sep: true },
  { label: 'Notes' },
  { label: '5 / 120', note: true },
  { label: 'Take the library…' }
]

describe('the keyboard meaning of a menu key', () => {
  it('claims only the keys a menu owns', () => {
    expect(menuKeyAction('ArrowDown')).toBe('next')
    expect(menuKeyAction('ArrowUp')).toBe('previous')
    expect(menuKeyAction('Home')).toBe('first')
    expect(menuKeyAction('End')).toBe('last')
    expect(menuKeyAction('Enter')).toBe('activate')
    expect(menuKeyAction(' ')).toBe('activate')
    expect(menuKeyAction('Escape')).toBe('close')
    expect(menuKeyAction('Tab')).toBeNull()
    expect(menuKeyAction('a')).toBeNull()
  })

  it('skips separators, disabled choices and the count note', () => {
    expect(selectableMenuIndices(items)).toEqual([0, 3, 5])
  })

  it('opens on the first choice, or the last one when going backwards', () => {
    expect(nextMenuIndex(items, -1, 'next')).toBe(0)
    expect(nextMenuIndex(items, -1, 'previous')).toBe(5)
    expect(nextMenuIndex(items, -1, 'first')).toBe(0)
    expect(nextMenuIndex(items, -1, 'last')).toBe(5)
  })

  it('wraps over the enabled choices only', () => {
    expect(nextMenuIndex(items, 0, 'next')).toBe(3)
    expect(nextMenuIndex(items, 3, 'next')).toBe(5)
    expect(nextMenuIndex(items, 5, 'next')).toBe(0)
    expect(nextMenuIndex(items, 0, 'previous')).toBe(5)
    expect(nextMenuIndex(items, 5, 'previous')).toBe(3)
  })

  it('has no stop when every item is a separator or disabled', () => {
    const dead = [{ sep: true }, { disabled: true }, { note: true }]
    expect(selectableMenuIndices(dead)).toEqual([])
    expect(nextMenuIndex(dead, -1, 'first')).toBe(-1)
    expect(nextMenuIndex(dead, -1, 'next')).toBe(-1)
  })
})
