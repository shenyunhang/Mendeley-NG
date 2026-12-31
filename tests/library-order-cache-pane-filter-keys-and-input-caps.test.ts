/**
 * The surfaces this pass closed.
 *
 * - `sortedAll` and `filtered` were the last two large derived arrays that
 *   handed every memoised pane a new identity when a star toggle or an
 *   unchanged search push replaced `docs`. The id Maps already held still.
 * - Three local filter boxes had no ceiling on their needle and no keyboard
 *   path to clear; the reader's only way out was Backspace or the `×`.
 * - The PDF find box and the annotation note box fed a whole-document scan
 *   and a local write door without knowing either door's cap.
 * - Two optional failures were swallowed with an empty catch, so a timed-out
 *   read was indistinguishable from a legitimate empty answer.
 * - The first-run submit button was still the smallest press surface on the
 *   one screen a touch user cannot fall back to a mouse on; three cap hints
 *   were announced once but never when focus returned to their input.
 *
 * The order cache, the filter-key shape and the failure reasons are pure.
 * The rest are source-level guards for wiring, CSS, the tsconfig whitelist
 * and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createLibraryOrderCache,
  filterSortedLibrary,
  sortedLibrary
} from '../src/lib/libraryOrder'
import {
  PANE_FILTER_CAP,
  clipPaneFilterText,
  paneFilterAtCap,
  shouldClearPaneFilter
} from '../src/lib/paneFilterInput'
import { SORT_KEYS, type SortKey } from '../src/lib/columns'
import { atInputCap, clipInputText } from '../src/lib/inputCeiling'
import { MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import { FAILURE, failureCounts, ignoreFailure, resetFailureCounts } from '../shared/failures'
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
/** Comments explain why a rule is absent; they must not satisfy a guard that
 *  is looking for the rule itself. */
const codeOnly = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

function makeDocs(n: number): Doc[] {
  let seed = 20261219
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed
  }
  const out: Doc[] = []
  for (let i = 0; i < n; i++) {
    const r = next()
    out.push({
      id: `doc-${i}`,
      title: ['Alpha', 'alpha', 'Beta', 'Qwen-CUA', '网络'][r % 5] + ` ${r % 17}`,
      year: r % 9 === 0 ? undefined : 1990 + (r % 35),
      source: ['CVPR', 'NeurIPS', 'arXiv', 'cvpr'][r % 4],
      citation_key: `key${r % 23}`,
      starred: r % 3 === 0,
      created: r % 11 === 0 ? undefined : `2026-0${1 + (r % 9)}-1${r % 9}`,
      authors: [{ last_name: ['Zhang', 'zhang', 'Hou'][r % 3], first_name: 'A' }]
    } as Doc)
  }
  return out
}

const docs = makeDocs(300)
const subset = (n: number): Doc[] => {
  const out: Doc[] = []
  for (let i = 0; i < docs.length; i++) if ((i * 7 + n * 13) % 11 < 3 + (n % 3)) out.push(docs[i]!)
  return out
}
const ids = (rows: readonly Doc[]): string[] => rows.map((d) => d.id)

describe('the two order answers are a cache, not a fresh derivation', () => {
  it('a detector that cannot fail proves nothing', () => {
    const cache = createLibraryOrderCache()
    const key: SortKey = 'title'
    const first = cache.sorted(docs, { key, dir: 1 })
    expect(ids(first)).toEqual(ids(sortedLibrary(docs, { key, dir: 1 })))
    expect(ids(first)).not.toEqual(ids(docs))
    expect(ids(cache.sorted(docs, { key, dir: -1 }))).not.toEqual(ids(first))
  })

  it('matches both reference walks for every key, direction and subset', () => {
    // A separate cache per key/direction is the shape App uses: one cache,
    // so calling with an interleaved sort also has to agree.
    const cache = createLibraryOrderCache()
    for (const key of SORT_KEYS) {
      for (const dir of [1, -1] as const) {
        const sorted = cache.sorted(docs, { key, dir })
        expect(ids(sorted), `${key} dir=${dir}`).toEqual(
          ids(sortedLibrary(docs, { key, dir }))
        )
        for (let n = 0; n < 18; n++) {
          const picked = subset(n)
          expect(
            ids(cache.filtered(sorted, picked)),
            `${key} dir=${dir} subset=${n}`
          ).toEqual(ids(filterSortedLibrary(sorted, picked)))
        }
        expect(cache.filtered(sorted, [])).toEqual([])
      }
    }
    // Revisit an earlier sort: the single order slot must not answer with
    // the most recent direction's rows.
    expect(ids(cache.sorted(docs, { key: 'title', dir: 1 }))).toEqual(
      ids(sortedLibrary(docs, { key: 'title', dir: 1 }))
    )
  })

  it('a new array with the same rows hands back the same array object', () => {
    const cache = createLibraryOrderCache()
    const sort = { key: 'year' as SortKey, dir: 1 as const }
    const first = cache.sorted(docs, sort)
    const copied = [...docs]
    expect(copied).not.toBe(docs)
    expect(cache.sorted(copied, sort)).toBe(first)
    // A new sort object with the same key and direction is the same answer.
    expect(cache.sorted(copied, { key: 'year', dir: 1 })).toBe(first)
    const picked = subset(4)
    const matched = cache.filtered(first, picked)
    expect(cache.filtered([...first], [...picked])).toBe(matched)
    expect(cache.filtered(first, picked)).toBe(matched)
  })

  it('a replaced row produces a new answer holding the new object', () => {
    const cache = createLibraryOrderCache()
    const sort = { key: 'title' as SortKey, dir: 1 as const }
    const first = cache.sorted(docs, sort)
    const changed = { ...docs[3]!, title: 'Zeta 1' } as Doc
    const rows = docs.map((d, i) => (i === 3 ? changed : d))
    const second = cache.sorted(rows, sort)
    expect(second).not.toBe(first)
    expect(second.filter((d) => d.id === changed.id)[0]).toBe(changed)
    expect(ids(second)).toEqual(ids(sortedLibrary(rows, sort)))
    // A row replaced but landing in the same position is still a different
    // answer: handing a pane the old Doc would show a stale star or title.
    const restarred = { ...docs[3]!, starred: !docs[3]!.starred } as Doc
    const sameOrderRows = docs.map((d, i) => (i === 3 ? restarred : d))
    const sameOrder = cache.sorted(sameOrderRows, sort)
    expect(ids(sameOrder)).toEqual(ids(sortedLibrary(sameOrderRows, sort)))
    expect(ids(sameOrder)).not.toEqual(ids(second))
    expect(sameOrder).not.toBe(second)
    expect(sameOrder.filter((d) => d.id === restarred.id)[0]).toBe(restarred)
  })

  it('a changed direction or a genuinely different order is a new answer', () => {
    const cache = createLibraryOrderCache()
    const asc = cache.sorted(docs, { key: 'year', dir: 1 })
    const desc = cache.sorted(docs, { key: 'year', dir: -1 })
    expect(desc).not.toBe(asc)
    expect(ids(desc)).toEqual(ids(sortedLibrary(docs, { key: 'year', dir: -1 })))
    expect(ids(cache.filtered(desc, subset(2)))).toEqual(
      ids(filterSortedLibrary(desc, subset(2)))
    )
    expect(cache.sorted([], { key: 'year', dir: -1 })).toEqual([])
  })
})

describe('the three local filter boxes share one key shape and one cap', () => {
  it('Escape clears once, and modifiers, repeats and IME keep their key', () => {
    expect(shouldClearPaneFilter({ key: 'Escape' })).toBe(true)
    expect(shouldClearPaneFilter({ key: 'Escape', repeat: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', altKey: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', ctrlKey: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', metaKey: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', shiftKey: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Escape', isComposing: true })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'Enter' })).toBe(false)
    expect(shouldClearPaneFilter({ key: 'a' })).toBe(false)
  })

  it('the cap is the corpus search cap and clips without drifting', () => {
    expect(PANE_FILTER_CAP).toBe(MAX_SEARCH_QUERY)
    const text = 'x'.repeat(PANE_FILTER_CAP + 40)
    expect(clipPaneFilterText(text)).toBe(text.slice(0, PANE_FILTER_CAP))
    expect(clipPaneFilterText(text)).toBe(clipInputText(text, MAX_SEARCH_QUERY).text)
    expect(clipPaneFilterText(42)).toBe('')
    expect(clipPaneFilterText('short')).toBe('short')
    expect(paneFilterAtCap('x'.repeat(PANE_FILTER_CAP))).toBe(true)
    expect(paneFilterAtCap('x'.repeat(PANE_FILTER_CAP - 1))).toBe(false)
    expect(paneFilterAtCap(clipPaneFilterText(text))).toBe(
      atInputCap(text, MAX_SEARCH_QUERY)
    )
  })
})

describe('two optional failures are named but not reported', () => {
  it('both reasons are counted as ignored, never as a visible failure', () => {
    resetFailureCounts()
    const sinkCalls: string[] = []
    ignoreFailure(FAILURE.readingPositionReadOptional, new Error('read timed out'))
    ignoreFailure(FAILURE.refListOptional)
    expect(failureCounts()[FAILURE.readingPositionReadOptional]).toEqual({ ignored: 1, reported: 0 })
    expect(failureCounts()[FAILURE.refListOptional]).toEqual({ ignored: 1, reported: 0 })
    expect(failureCounts()[FAILURE.readingPosition]).toBeUndefined()
    expect(sinkCalls).toEqual([])
    resetFailureCounts()
  })
})

describe('the wiring keeps every surface together', () => {
  it('App asks the order cache for both derived arrays', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createLibraryOrderCache } from '../libraryOrder'")
    expect(app).toContain('useMemo(() => createLibraryOrderCache(), [])')
    expect(app).toContain('libraryOrder.sorted(docs, sort, citationCountValues)')
    expect(app).toContain('libraryOrder.filtered(sortedAll, search.matched)')
    expect(app).not.toContain('const sortedAll = useMemo(() => sortedLibrary(docs, sort)')
    const order = read('src/lib/libraryOrder.ts')
    expect(order).toContain('export function createLibraryOrderCache(): LibraryOrderCache')
    expect(order).toContain('const next = sortedLibrary(docs, sort, citationCounts)')
    expect(order).toContain('const next = filterSortedLibrary(sorted, matched)')
  })

  it('the three pane filters use the same cap and the same Escape rule', () => {
    const files = [
      'src/components/FolderTree.tsx',
      'src/components/TrashView.tsx',
      'src/components/NotesView.tsx'
    ]
    for (const file of files) {
      const src = read(file)
      expect(src, file).toContain("from '../lib/paneFilterInput'")
      expect(src, file).toContain('maxLength={PANE_FILTER_CAP}')
      expect(src, file).toContain('clipPaneFilterText(e.target.value)')
      expect(src, file).toContain('shouldClearPaneFilter(e)')
      expect(src, file).toContain('e.stopPropagation()')
    }
    expect(read('tsconfig.node.json')).toContain('"src/lib/paneFilterInput.ts"')
  })

  it('the find box and the note box know the caps of the doors they feed', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { MAX_NOTE_TEXT, MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'")
    expect(viewer).toContain('maxLength={MAX_SEARCH_QUERY}')
    expect(viewer).toContain('setFindQ(clipInputText(e.target.value, MAX_SEARCH_QUERY).text)')
    expect(viewer).toContain("atInputCap(findQ, MAX_SEARCH_QUERY) ? 'pdf-find-cap-hint' : undefined")
    expect(viewer).toContain('id="pdf-find-cap-hint" className="cap-hint sr-only" aria-live="off"')
    expect(viewer).toContain('maxLength={MAX_NOTE_TEXT}')
    expect(viewer).toContain('clipInputText(e.target.value, MAX_NOTE_TEXT).text')
    expect(viewer).toContain("atInputCap(note, MAX_NOTE_TEXT) ? 'pdf-note-cap-hint' : undefined")
    expect(viewer).toContain('id="pdf-note-cap-hint" className="cap-hint sr-only" aria-live="off"')
    expect(viewer).toContain('ignoreFailure(FAILURE.readingPositionReadOptional, e)')
    expect(viewer).not.toContain('onChange={(e) => setFindQ(e.target.value)}')
    const refs = read('src/lib/hooks/usePdfRefs.ts')
    expect(refs).toContain('ignoreFailure(FAILURE.refListOptional, e)')
    expect(refs).not.toContain('.catch(() => null)')
    const failures = read('shared/failures.ts')
    expect(failures).toContain("readingPositionReadOptional: 'remembered reading positions could not be read'")
    expect(failures).toContain("refListOptional: 'the reference list walk is optional'")
  })

  it('the twenty-eighth coarse pass grows only the guide submit button', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'), css.indexOf('@media (max-width: 620px)'))
    expect(coarse).toContain('Twenty-eighth pass')
    expect(codeOnly(coarse)).toContain('.setup-auth button[type="submit"] {')
    expect(codeOnly(coarse)).toContain('min-height: 44px;')
    // Height alone: a width floor would change the guide's wrapping rhythm.
    const pass = codeOnly(coarse).slice(codeOnly(coarse).indexOf('.setup-auth button[type="submit"] {'))
    expect(pass.slice(0, pass.indexOf('}'))).not.toContain('min-width')
  })

  it('dynamic counts are announced and clipped head stats keep the whole sentence', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('className="pane-head-stat" title={headStat} role="status"')
    expect(notes).toContain('{headStat}')
    const added = read('src/components/AddByIdView.tsx')
    expect(added).toContain("title={t('已选 {n} 条', { n: picked.length })}")
    expect(added).toContain("title={t('还剩 {n} 条没查', { n: remaining })}")
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('const headStat = status')
    expect(refs).toContain('className="pane-head-stat" title={headStat} role="status"')
    expect(refs).toContain('{headStat}')
  })

  it('cap hints are described by their input, not announced only once', () => {
    const batch = read('src/components/BatchEdit.tsx')
    expect(batch).toContain("aria-describedby={atCap ? 'be-cap-hint' : undefined}")
    expect(batch).toContain('id="be-cap-hint" className="cap-hint be-cap-hint" aria-live="off"')
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("? 'abstract-cap-hint' : undefined")
    expect(panel).toContain('id="abstract-cap-hint" className="cap-hint" aria-live="off"')
    expect(panel).toContain("? 'notes-cap-hint' : undefined")
    expect(panel).toContain('id="notes-cap-hint" className="cap-hint" aria-live="off"')
  })

  it('the handoff records the four conventions', () => {
    // The convention window grows with the section; another round added four
    // more conventions and pushed the oldest one past 32,000 chars.
    const tail = read('HANDOFF.md').slice(-64000)
    expect(tail).toContain('两份大数组答案也按行级身份交回同一个数组')
    expect(tail).toContain('三个局部筛选框与两条阅读器输入共用同一套上限与清空键')
    expect(tail).toContain('两条可选失败各有具名理由')
    expect(tail).toContain('第二十八批 coarse 触控与几处无障碍收尾')
  })
})
