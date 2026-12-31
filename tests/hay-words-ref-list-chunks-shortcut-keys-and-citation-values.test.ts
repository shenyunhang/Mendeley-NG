/**
 * What this pass closed, value for value.
 *
 * - The corpus-wide word set was spread into an equally large array on every
 *   library rebuild just to ask whether a new word had arrived; the last
 *   one-row-at-a-time tail accumulation in the reference walk shifted every
 *   line already seen; and the folder subtree Set was rebuilt on every search
 *   keystroke even though neither the tree nor the selection had changed.
 * - The reference walk had a ceiling per page and per batch, but none for
 *   the chain; the notes-copy delegate was the one stable pane delegate
 *   whose clock lived in its caller.
 * - A citation card could copy its whole list but not one entry; the reader's
 *   find box forgot the word as soon as Escape closed it; four shortcuts were
 *   discoverable only in a settings sheet; and the citation picker's example
 *   lived on a native option no tooltip or screen reader can reach.
 *
 * The pure rules are checked against the old answer. The rest are
 * source-level guards for wiring, ARIA, the dictionary, the CSS, the Node
 * whitelist and the handoff, so a later pass cannot quietly unwire them.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { corpusWordsChanged, createHayCache } from '../src/lib/haystacks'
import { createRefListDecider } from '../src/lib/refListLanes'
import { citeStyleHint, CITE_STYLES, DEFAULT_CITE_STYLE } from '../src/lib/cite'
import { SHORTCUT_ACCESSIBLE_KEYS, SHORTCUTS } from '../src/lib/shortcutHelp'
import { MAX_RECENT_SEARCHES, rememberRecentSearch } from '../src/lib/recentSearches'
import { citeCardCopyText } from '../src/lib/citeCardText'
import { translate } from '../src/lib/i18n'
import { PDF_PAGE_READ_TIMEOUT_MS, REF_LIST_WALK_TIMEOUT_MS } from '../src/lib/timing'
import { isRefHead, parseRefEntries } from '../src/lib/refly'
import type { Doc } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** The version gate as it stood before this pass. */
function oldWordsChanged(next: ReadonlySet<string>, previous: ReadonlySet<string>): boolean {
  return next.size !== previous.size || [...next].some((w) => !previous.has(w))
}

/** The tail accumulation as it stood before this pass. */
function oldDecider() {
  const later: string[] = []
  return (page: number, rows: readonly string[]) => {
    const at = rows.findIndex(isRefHead)
    if (at >= 0) {
      const entries = parseRefEntries([...rows.slice(at + 1), ...later])
      if (entries.size >= 3) return { entries, page }
    }
    later.unshift(...rows)
    return null
  }
}

const entry = (n: number) => `[${n}] Author ${n} Some venue ${2000 + n}`
const doc = (id: string, title: string) => ({ id, title }) as unknown as Doc

describe('the corpus word version gate answers the old question', () => {
  const cases: [string[], string[]][] = [
    [[], []],
    [['alpha'], ['alpha']],
    [['alpha', 'beta'], ['beta', 'alpha']],
    [['alpha'], ['beta']],
    [['alpha', 'beta'], ['alpha']],
    [['alpha'], ['alpha', 'beta']],
    [['alpha', 'beta'], ['alpha', 'gamma']],
    [['alpha', 'beta', 'gamma'], ['gamma', 'beta', 'alpha']]
  ]
  it('matches the spread-and-some model on an eight-case grid', () => {
    for (const [a, b] of cases) {
      expect(corpusWordsChanged(new Set(a), new Set(b)))
        .toBe(oldWordsChanged(new Set(a), new Set(b)))
    }
  })

  it('stops at the first new word instead of walking the rest of the set', () => {
    const seen: string[] = []
    const next = new Set(['alpha', 'beta'])
    const spy = {
      size: next.size,
      [Symbol.iterator]: function* () {
        for (const word of next) {
          seen.push(word)
          yield word
        }
      },
      has: (w: string) => next.has(w)
    } as unknown as ReadonlySet<string>
    expect(corpusWordsChanged(spy, new Set(['gamma', 'delta']))).toBe(true)
    expect(seen).toEqual(['alpha'])
  })

  it('a star toggle keeps the same derived answer and the same version', () => {
    const cache = createHayCache()
    const rows = [doc('a', 'Alpha Beta'), doc('b', 'Gamma Delta')]
    const first = cache.build(rows, 'all', () => undefined)
    const again = cache.build([...rows], 'all', () => undefined)
    expect(again).toBe(first)
    const starred = cache.build([{ ...rows[0], starred: true } as Doc, rows[1]], 'all', () => undefined)
    expect(starred.corpusVersion).toBe(first.corpusVersion)
    expect(starred).toBe(first)
    const grown = cache.build([...rows, doc('c', 'Epsilon Zeta')], 'all', () => undefined)
    expect(grown.corpusVersion).toBe(first.corpusVersion + 1)
    expect(grown).not.toBe(first)
  })
})

describe('the reference tail is stored per page, not shifted as one array', () => {
  const fixtures: Map<number, string[]>[] = [
    new Map(),
    new Map([[12, ['appendix', entry(2), entry(3)]]]),
    new Map([[12, ['appendix', entry(2), entry(3)]], [11, ['References', entry(1)]]]),
    new Map([[12, ['References', entry(9)]], [11, ['plain line', entry(4)]]]),
    new Map([[12, ['References', entry(1), entry(2)]], [11, ['References', entry(3), entry(4), entry(5)]]]),
    new Map([[14, ['appendix']], [13, [entry(3), entry(4)]], [12, ['References', entry(1), entry(2)]]])
  ]
  it('gives the old page and the old entry list on six fixtures', () => {
    for (const rowsByPage of fixtures) {
      const next = createRefListDecider()
      const before = oldDecider()
      const pages = [...rowsByPage.keys()].sort((a, b) => b - a)
      let oldHit: ReturnType<typeof before> = null
      let newHit: ReturnType<typeof next.push> = null
      for (const page of pages) {
        const rows = rowsByPage.get(page) ?? []
        if (oldHit === null) oldHit = before(page, rows)
        if (newHit === null) newHit = next.push(page, rows)
      }
      expect(newHit?.page ?? null).toBe(oldHit?.page ?? null)
      expect(newHit ? [...newHit.entries] : []).toEqual(oldHit ? [...oldHit.entries] : [])
    }
  })

  it('does not mutate the page rows it was handed', () => {
    const rows = ['References', entry(1)]
    const copy = [...rows]
    const decider = createRefListDecider()
    expect(decider.push(12, rows)).toBeNull()
    expect(rows).toEqual(copy)
  })

  it('the flattened answer is only built when a heading is actually found', () => {
    const parse = (lines: string[]) => {
      calls.push(lines.length)
      return parseRefEntries(lines)
    }
    const calls: number[] = []
    const decider = createRefListDecider(parse, (line) => line === 'References')
    expect(decider.push(12, [entry(1), entry(2), entry(3)])).toBeNull()
    expect(decider.push(11, ['more appendix'])).toBeNull()
    expect(calls).toEqual([])
    decider.push(10, ['References'])
    expect(calls).toEqual([4])
  })
})

describe('one entry, one word of history and four reachable keys', () => {
  it('copies a single entry with the same numbered prefix as the whole card', () => {
    const item = { n: 39, text: 'Smith J,  Jones A.\n  Title. Nature, 2023.' }
    expect(citeCardCopyText([item])).toBe('[39] Smith J, Jones A. Title. Nature, 2023.')
    expect(citeCardCopyText([item])).toBe(citeCardCopyText([item, { n: 40, text: '' }]))
    expect(citeCardCopyText([{ n: 0, text: 'ignored' }])).toBe('')
  })

  it('remembers the word Escape threw away, without duplicates or a long paste', () => {
    const first = rememberRecentSearch([], 'fusion mamba')
    expect(first).toEqual(['fusion mamba'])
    expect(rememberRecentSearch(first, '  FUSION   MAMBA ')).toEqual(['FUSION MAMBA'])
    expect(rememberRecentSearch(first, 'x')).toEqual(first)
    expect(rememberRecentSearch(first, 'a'.repeat(121))).toEqual(first)
    const many = Array.from({ length: MAX_RECENT_SEARCHES + 4 }, (_, i) => `term ${i}`)
    const full = many.reduce<string[]>((all, term) => rememberRecentSearch(all, term), [])
    expect(full).toHaveLength(MAX_RECENT_SEARCHES)
    expect(full[0]).toBe(many[many.length - 1])
  })

  it('the accessible keys name rows the shortcut sheet really has', () => {
    const keys = SHORTCUTS.map(([key]) => key)
    expect(keys).toContain('Ctrl / ⌘ + F')
    expect(keys).toContain('Ctrl / ⌘ + Shift + C')
    expect(keys).toContain('Ctrl / ⌘ + = / -')
    expect(keys.join(' ')).not.toContain('−')
    expect(SHORTCUT_ACCESSIBLE_KEYS.find).toBe('Control+F')
    expect(SHORTCUT_ACCESSIBLE_KEYS.copyCitation).toBe('Control+Shift+C')
    expect(SHORTCUT_ACCESSIBLE_KEYS.smallerFont).toBe('Control+-')
    expect(SHORTCUT_ACCESSIBLE_KEYS.largerFont).toBe('Control+=')
  })

  it('the picker says the current style and the example in both languages', () => {
    for (const def of CITE_STYLES) {
      for (const language of ['zh', 'en'] as const) {
        const hint = citeStyleHint((text) => translate(language, text), def.key)
        expect(hint).toContain(translate(language, '引文样式'))
        expect(hint).toContain(translate(language, def.label))
        expect(hint).toContain(def.sample)
      }
    }
    expect(citeStyleHint((text) => translate('en', text), 'unknown' as typeof DEFAULT_CITE_STYLE))
      .toBe(translate('en', '引文样式'))
  })
})

describe('wiring, ceilings, dictionary and conventions', () => {
  it('the hot path uses the new gates and none of the old shapes', () => {
    const hay = read('src/lib/haystacks.ts')
    expect(hay).toContain('if (corpusWordsChanged(corpusWords, lastWords)) corpusVersion++')
    expect(hay).not.toContain('[...corpusWords].some(')
    const lanes = read('src/lib/refListLanes.ts')
    expect(lanes).toContain('const laterPages: string[][] = []')
    expect(lanes).toContain('laterPages.push(chunk)')
    expect(lanes).not.toContain('later.unshift(')
    const app = readAppSource(read)
    expect(app).toContain('const folderIds = useMemo(')
    expect(app).toContain('new Set(tree.subtree.get(folderId) ?? [folderId])')
    expect(app).toContain('localAckAnswer(window.api.copyText(')
    expect(app).not.toContain('folderIds: folderId')
  })

  it('the whole reference walk owns one named ceiling', () => {
    expect(REF_LIST_WALK_TIMEOUT_MS).toBe(PDF_PAGE_READ_TIMEOUT_MS * 4)
    const refs = read('src/lib/pdfrefs.ts')
    expect(refs).toContain('await raceWithTimeout(')
    expect(refs).toContain('() => unresponsiveIpcError(REF_LIST_WALK_TIMEOUT_MS)')
    expect(read('src/lib/hooks/usePdfRefs.ts')).toContain('ignoreFailure(FAILURE.refListOptional, e)')
  })

  it('the deleted whole-table filter stays deleted', () => {
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).not.toContain('const annsOn =')
    expect(read('src/components/PdfViewer.tsx')).not.toContain('    annsOn,')
  })

  it('the find box has its own bounded history and one answer for the count', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('rememberRecentSearch(prev, findTerm.current)')
    expect(hook).toContain('findRecent,')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('<datalist id="pdf-find-history">')
    expect(viewer).toContain('list="pdf-find-history"')
    expect(viewer).toContain('title={t(' + "'聚焦后按 ↓ 选最近用过的搜索词'" + ')}')
    expect(viewer).toContain('title={findCountLine}')
    expect(viewer).toContain('{findCountLine}')
  })

  it('the single citation value reuses the shared copy button', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('value={citeCardCopyText([it])}')
    expect(viewer).toContain('label="复制这条引文"')
    expect(viewer).toContain('failure="复制失败"')
    expect(viewer).toContain('<span className="cite-tx" title={boundedSkipSampleName(it.text)}>')
    expect(viewer).toContain('import CopyValueButton from')
    expect(read('src/styles/first-run.css')).toContain('.cite-row .copy-value {')
    expect(read('src/lib/i18n.ts')).toContain("'复制这条引文': 'Copy this citation'")
  })

  it('four controls announce their shortcut and the picker owns its example', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.searchBox}')
    expect(toolbar).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.copyCitation}')
    expect(toolbar).toContain('title={citeHint}')
    expect(toolbar).toContain('const citeHint = useMemo(() => citeStyleHint(t, p.citeStyle), [t, p.citeStyle])')
    expect(toolbar).toContain('aria-label={t(' + "'引文样式'" + ')}')
    expect(toolbar).toContain('aria-describedby="cite-style-hint"')
    expect(toolbar).toContain('<span id="cite-style-hint" className="sr-only">{citeHint}</span>')
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.smallerFont}')
    expect(settings).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.largerFont}')
    expect(read('src/components/DupesView.tsx')).toContain('title={rowStat}')
  })

  it('the pure modules, their whitelist entries and the handoff are present', () => {
    const tsconfig = read('tsconfig.node.json')
    expect(tsconfig).toContain('"src/lib/haystacks.ts"')
    expect(tsconfig).toContain('"src/lib/refListLanes.ts"')
    expect(tsconfig).toContain('"src/lib/cite.ts"')
    expect(tsconfig).toContain('"src/lib/shortcutHelp.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('全库词集判定不再先展开成大数组')
    expect(handoff).toContain('参考文献尾部的累积改按页分块')
    expect(handoff).toContain('整条参考文献页遍历有具名上限')
    expect(handoff).toContain('文件夹子树集合只跟着自己的输入走')
    expect(handoff).toContain('查找栏记住刚关掉的那个词')
    expect(handoff).toContain('单条引文与四处快捷键')
  })
})
