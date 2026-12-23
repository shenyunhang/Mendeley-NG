import { describe, expect, it } from 'vitest'

import {
  DEFAULT_SAVED_SEARCH_SCOPE,
  SAVED_SEARCH_SCOPES,
  isSavedSearchScope,
  savedSearchScopeOr,
  savedSearchScopeOwnsFullText
} from '../shared/savedSearchScope'
import { SEARCH_SCOPES, isSearchScope } from '../src/lib/searchScope'
import { safeConfigPatch } from '../shared/pathPolicy'

/**
 * A saved search used to remember the term, folder, star and every list
 * filter, but not the scope it was asked in. The selector is one of the five
 * values here, so config validation and restoration must agree with it
 * exactly -- and a config written before the field existed must still load.
 */
describe('a saved search keeps the scope it was asked in', () => {
  it('the config whitelist is the selector whitelist', () => {
    expect([...SAVED_SEARCH_SCOPES]).toEqual([...SEARCH_SCOPES])
    for (const s of SEARCH_SCOPES) expect(isSavedSearchScope(s)).toBe(true)
    for (const s of SAVED_SEARCH_SCOPES) expect(isSearchScope(s)).toBe(true)
  })

  it('an absent or hand-edited scope restores to all', () => {
    expect(DEFAULT_SAVED_SEARCH_SCOPE).toBe('all')
    expect(savedSearchScopeOr(undefined)).toBe('all')
    expect(savedSearchScopeOr(null)).toBe('all')
    expect(savedSearchScopeOr('anything')).toBe('all')
    expect(savedSearchScopeOr(7)).toBe('all')
    expect(savedSearchScopeOr({ value: 'body' })).toBe('all')
  })

  it('a legal scope is kept, and only body owns the full-text pane', () => {
    for (const s of SAVED_SEARCH_SCOPES) {
      expect(savedSearchScopeOr(s)).toBe(s)
      expect(savedSearchScopeOwnsFullText(s)).toBe(s === 'body')
    }
  })

  it('an illegal scope drops the whole config row, not just the field', () => {
    const row = (scope: unknown) => ({
      savedSearches: [{
        id: 's1', name: 'a question', query: 'alpha',
        folderId: null, starred: false, filters: [], scope
      }]
    })
    expect(safeConfigPatch(row('abstract')).savedSearches?.[0]?.scope).toBe('abstract')
    expect(safeConfigPatch(row('body')).savedSearches?.[0]?.scope).toBe('body')
    expect(safeConfigPatch(row('nonsense')).savedSearches).toBeUndefined()
    expect(safeConfigPatch(row(42)).savedSearches).toBeUndefined()
  })

  it('an old row with no scope still passes the config boundary', () => {
    const old = {
      savedSearches: [{
        id: 's1', name: 'a question', query: 'alpha',
        folderId: null, starred: true, filters: ['star']
      }]
    }
    const patched = safeConfigPatch(old)
    expect(patched.savedSearches).toHaveLength(1)
    expect(patched.savedSearches?.[0]?.scope).toBeUndefined()
    expect(savedSearchScopeOr(patched.savedSearches?.[0]?.scope)).toBe('all')
  })
})
