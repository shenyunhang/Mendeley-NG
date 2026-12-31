import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MAX_RECENT_SEARCHES,
  RECENT_SEARCH_SETTLE_MS,
  rememberRecentSearch,
  restoreRecentSearches
} from '../src/lib/recentSearches'
import { safeConfigPatch } from '../shared/pathPolicy'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('the search box remembers settled terms only', () => {
  it('moves a repeated term to the front without duplicating it', () => {
    const first = rememberRecentSearch([], '  Attention  is   all  ')
    expect(first).toEqual(['Attention is all'])
    const second = rememberRecentSearch(first, 'graph neural networks')
    expect(second).toEqual(['graph neural networks', 'Attention is all'])
    const third = rememberRecentSearch(second, 'ATTENTION IS ALL')
    expect(third).toEqual(['ATTENTION IS ALL', 'graph neural networks'])
    expect(third).toHaveLength(2)
  })

  it('ignores empty, one-character, padded and overlong terms', () => {
    const base = ['a real phrase']
    expect(rememberRecentSearch(base, '')).toEqual(base)
    expect(rememberRecentSearch(base, '   ')).toEqual(base)
    expect(rememberRecentSearch(base, 'a')).toEqual(base)
    expect(rememberRecentSearch(base, 'x'.repeat(121))).toEqual(base)
  })

  it('caps the list so a config and a dropdown cannot grow without bound', () => {
    let list: string[] = []
    for (let i = 0; i < MAX_RECENT_SEARCHES + 7; i++) {
      list = rememberRecentSearch(list, `term number ${i}`)
    }
    expect(list).toHaveLength(MAX_RECENT_SEARCHES)
    expect(list[0]).toBe(`term number ${MAX_RECENT_SEARCHES + 6}`)
    expect(list.at(-1)).toBe('term number 7')
  })

  it('sanitises a hand-edited config: types, spacing, duplicates and caps', () => {
    expect(restoreRecentSearches(null)).toEqual([])
    expect(restoreRecentSearches({ 0: 'term' })).toEqual([])
    expect(
      restoreRecentSearches([
        42,
        ' x ',
        'Attention  is all',
        'attention IS ALL',
        '',
        'graph   neural  networks',
        'x'.repeat(121)
      ])
    ).toEqual(['Attention is all', 'graph neural networks'])
    expect(restoreRecentSearches(Array.from({ length: 30 }, (_, i) => `term ${i}`))).toHaveLength(
      MAX_RECENT_SEARCHES
    )
  })

  it('a term that is already on top changes nothing at all', () => {
    const list = ['attention is all', 'graph neural networks']
    const next = rememberRecentSearch(list, 'attention is all')
    expect(next.length === list.length && next.every((s, i) => s === list[i])).toBe(true)
  })

  it('a settled write does not fire on every keystroke', () => {
    expect(RECENT_SEARCH_SETTLE_MS).toBeGreaterThanOrEqual(500)
  })
})

describe('recent terms cross the config boundary safely', () => {
  it('is a declared key that only accepts short bounded strings', () => {
    expect(safeConfigPatch({ recentSearches: ['deep learning', 'cnn'] })).toEqual({
      recentSearches: ['deep learning', 'cnn']
    })
    expect(safeConfigPatch({ recentSearches: [1, 'ok'] })).toEqual({})
    expect(safeConfigPatch({ recentSearches: ['x'] })).toEqual({})
    expect(safeConfigPatch({ recentSearches: ['x'.repeat(121)] })).toEqual({})
    expect(safeConfigPatch({ recentSearches: Array(13).fill('ok') })).toEqual({})
    expect(safeConfigPatch({ recentSearches: 'deep learning' })).toEqual({})
  })

  it('is declared on AppConfig and hydrated from disk', () => {
    expect(read('shared/types.ts')).toContain('recentSearches?: string[]')
    expect(read('shared/pathPolicy.ts')).toContain('recentSearches: true')
    const config = read('src/lib/hooks/useConfig.ts')
    expect(config).toContain('setRecentSearches(restoreRecentSearches(c.recentSearches))')
    expect(config).toContain('recentSearches,')
  })
})

describe('the suggestion list is wired to the input and its clear command', () => {
  const toolbar = () => read('src/components/Toolbar.tsx')
  const app = () => readAppSource(read)

  it('offers a native list, not another floating layer', () => {
    expect(toolbar()).toContain('<datalist id="recent-searches">')
    expect(toolbar()).toContain('list="recent-searches"')
    expect(toolbar()).toContain('p.recentSearches.map((term) =>')
    expect(toolbar()).not.toContain('<div className="recent-popup"')
  })

  it('writes one config key after quiet time and clears pending timers', () => {
    const source = app()
    expect(source).toContain('RECENT_SEARCH_SETTLE_MS')
    expect(source).toContain('void writeConfig({ recentSearches: next })')
    expect(source).toContain('void writeConfig({ recentSearches: [] })')
    expect(source).toContain('clearTimeout(recentTimerRef.current)')
    expect(source).toContain('if (!configHydrated) return')
    expect(source).toContain('onClearRecentSearches={clearRecentSearches}')
    expect(source).toContain('recentSearches={recentSearches}')
  })

  it('every new label has an English answer', () => {
    for (const label of [
      '聚焦后按 ↓ 选最近用过的搜索词',
      '清空最近的搜索',
      '不再把用过的搜索词显示成建议'
    ]) {
      expect(keys.has(label), label).toBe(true)
      expect(en(label)).not.toBe(label)
    }
    expect(toolbar()).toContain("label: t('清空最近的搜索')")
  })
})
