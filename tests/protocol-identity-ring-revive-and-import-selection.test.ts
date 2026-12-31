/**
 * The four surfaces this pass closed.
 *
 * - `mendeley://pdf` rebuilt the normalised set of every local PDF path once
 *   a second on the main process, and `--perf` copied 4,000 timing records
 *   inside the callback whose duration it was measuring.
 * - Three cleanup-only `alive` refs never revived on React 18 StrictMode's
 *   second mount, so real writes still happened while their answers, progress
 *   and busy resets were silently discarded.
 * - The import preview preselected a whole reference file but offered no bulk
 *   way to narrow it, and two search panes opened on a sentence naming a box
 *   in another part of the window with no press to get there.
 * - The toolbar dropdown had no accessible name, and an inline `boxShadow`
 *   overrode the shared focus ring on every sortable column header.
 *
 * The ring, the identity cache and the selection rules are pure; the rest are
 * source-level guards for wiring, the dictionary, the stylesheet, the tsconfig
 * whitelist and the handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createTimingRing } from '../shared/timingRing'
import { identityCacheHit, pdfGuardCacheHit } from '../shared/pdfGuardCache'
import { allImportable, sameImportSelection } from '../src/lib/importSelection'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

describe('the fixed timing ring keeps the newest records in call order', () => {
  it('starts empty and grows up to its capacity', () => {
    const ring = createTimingRing<number>(3)
    expect(ring.capacity).toBe(3)
    expect(ring.size).toBe(0)
    expect(ring.toArray()).toEqual([])
    ring.push(1)
    ring.push(2)
    expect(ring.size).toBe(2)
    expect(ring.toArray()).toEqual([1, 2])
  })

  it('overwrites the oldest slot once full, without growing', () => {
    const ring = createTimingRing<number>(3)
    for (const n of [1, 2, 3, 4, 5]) ring.push(n)
    expect(ring.size).toBe(3)
    expect(ring.toArray()).toEqual([3, 4, 5])
  })

  it('keeps insertion order across many wraps', () => {
    const ring = createTimingRing<number>(4)
    for (let n = 0; n < 19; n++) ring.push(n)
    expect(ring.toArray()).toEqual([15, 16, 17, 18])
  })

  it('answers a fresh array without sharing the slots', () => {
    const ring = createTimingRing<number>(2)
    ring.push(1)
    ring.push(2)
    const first = ring.toArray()
    ring.push(3)
    expect(first).toEqual([1, 2])
    expect(ring.toArray()).toEqual([2, 3])
  })

  it('clears every slot and the head', () => {
    const ring = createTimingRing<number>(3)
    for (const n of [1, 2, 3, 4, 5]) ring.push(n)
    ring.clear()
    expect(ring.size).toBe(0)
    expect(ring.toArray()).toEqual([])
    ring.push(7)
    expect(ring.toArray()).toEqual([7])
  })

  it('a capacity of one still replaces its only slot', () => {
    const ring = createTimingRing<string>(1)
    ring.push('a')
    ring.push('b')
    expect(ring.size).toBe(1)
    expect(ring.toArray()).toEqual(['b'])
  })

  it('a nonsense capacity becomes one usable slot', () => {
    for (const cap of [0, -4, Number.NaN, Number.POSITIVE_INFINITY, 1.8]) {
      const ring = createTimingRing<number>(cap)
      ring.push(1)
      ring.push(2)
      expect(ring.capacity).toBeGreaterThanOrEqual(1)
      expect(ring.size).toBe(ring.capacity)
      expect(ring.toArray()[ring.toArray().length - 1]).toBe(2)
    }
  })
})

describe('a snapshot-identity cache is fresher than a one-second TTL', () => {
  it('misses on nothing, on a new identity and on an old one', () => {
    const lib = { docs: [] }
    expect(identityCacheHit(null, lib)).toBeNull()
    expect(identityCacheHit(undefined, lib)).toBeNull()
    expect(identityCacheHit({ lib, allowed: new Set(['a']) }, { docs: [] })).toBeNull()
  })

  it('returns the very same answer for the very same snapshot', () => {
    const lib = { docs: [{ localPdf: 'a.pdf' }] }
    const allowed = new Set(['a.pdf'])
    expect(identityCacheHit({ lib, allowed }, lib)).toBe(allowed)
  })

  it('a null snapshot can still own an empty answer', () => {
    const empty = new Set<string>()
    expect(identityCacheHit({ lib: null, allowed: empty }, null)).toBe(empty)
  })

  it('the pdfDir guard still asks for both inputs', () => {
    const lib = { docs: [] }
    const allowed = () => true
    expect(pdfGuardCacheHit({ lib, pdfDir: 'one', allowed }, lib, 'one')).toBe(allowed)
    expect(pdfGuardCacheHit({ lib, pdfDir: 'one', allowed }, lib, 'two')).toBeNull()
  })
})

describe('the import preview has two bulk selection answers', () => {
  it('selects every index in order when nothing is excluded', () => {
    expect(allImportable(5, new Set(), new Set())).toEqual([0, 1, 2, 3, 4])
    expect(allImportable(0, new Set(), new Set())).toEqual([])
  })

  it('keeps duplicates and landed entries out, like the initial pick', () => {
    expect(allImportable(6, new Set([1, 3]), new Set([4]))).toEqual([0, 2, 5])
    expect(allImportable(3, new Set([0, 1, 2]), new Set())).toEqual([])
  })

  it('ignores indexes outside the preview', () => {
    expect(allImportable(3, new Set([9, -1]), new Set([42]))).toEqual([0, 1, 2])
  })

  it('a no-op answer keeps the same object identity', () => {
    const p = [0, 2, 3]
    expect(sameImportSelection(p, p)).toBe(true)
    expect(sameImportSelection(p, [0, 2, 3])).toBe(true)
    expect(sameImportSelection([], [])).toBe(true)
  })

  it('order, length and membership all matter', () => {
    expect(sameImportSelection([0, 2], [2, 0])).toBe(false)
    expect(sameImportSelection([0, 2], [0])).toBe(false)
    expect(sameImportSelection([0, 2], [0, 3])).toBe(false)
  })
})

describe('main-process wiring keeps the trust boundary unchanged', () => {
  it('the protocol handler reads identity, not a clock', () => {
    const src = read('electron/main/index.ts')
    expect(src).toContain("import { identityCacheHit, type IdentityCache } from '../../shared/pdfGuardCache'")
    expect(src).toContain('let knownPdfs: IdentityCache<ReadonlySet<string>> | null = null')
    expect(src).toContain('const hit = identityCacheHit(knownPdfs, lib)')
    expect(src).toContain('knownPdfs = { lib, allowed: keys }')
    expect(src).toContain('const dir = loadConfig().pdfDir')
    expect(src).toContain('roots: [knownPdfRoot()]')
    expect(src).toContain('knownSet: await knownLocalPdfsAsync()')
    expect(src).toContain('const hit = identityCacheHit(knownPdfs, lib)')
  })

  it('the timing wrapper records into one ring', () => {
    const src = read('electron/main/ipc/timing.ts')
    expect(src).toContain("import { createTimingRing } from '../../../shared/timingRing'")
    expect(src).toContain('const records = createTimingRing<IpcTimingRecord>(MAX_RECORDS)')
    expect(src).toContain('records.push({ channel, syncMs: round(syncMs), totalMs: round(totalMs), settled })')
    expect(src).toContain('return records.toArray()')
    expect(src).toContain('records.clear()')
    expect(src).toContain('injected: readonly IpcTimingRecord[] = getIpcTimings()')
    expect(src).toContain('const list = injected.length > MAX_RECORDS ? injected.slice(0, MAX_RECORDS) : injected')
    expect(src).toContain('export function slowestIpc(')
  })

  it('three cleanup-only effects now revive on the second mount', () => {
    const anns = read('src/lib/hooks/usePdfAnnotations.ts')
    const add = read('src/components/AddByIdView.tsx')
    const imp = read('src/components/ImportView.tsx')
    expect(anns.indexOf('alive.current = true')).toBeLessThan(anns.indexOf('alive.current = false'))
    expect(add).toContain('aliveRef.current = true')
    expect(add).toContain('stopRef.current = false')
    expect(add).toContain('stopRef.current = true')
    expect(imp).toContain('aliveRef.current = true')
    expect(imp).toContain('aliveRef.current = false; stopRef.current = true')
    expect(read('src/main.tsx')).toContain('<React.StrictMode>')
  })
})

describe('product flow, accessible names, focus and conventions', () => {
  it('both bulk presses are wired to the pure answers', () => {
    const src = read('src/components/ImportView.tsx')
    expect(src).toContain("import { allImportable, sameImportSelection } from '../lib/importSelection'")
    expect(src).toContain('allImportable(entries.length, skip, importedSet)')
    expect(src).toContain('sameImportSelection(p, next) ? p : next')
    expect(src).toContain('const selectAll = useCallback(')
    expect(src).toContain('const selectNone = useCallback(')
    expect(src).toContain('onClick={selectAll}')
    expect(src).toContain('onClick={selectNone}')
    expect(src).toContain("{t('全选')}")
    expect(src).toContain("{t('取消选择')}")
    expect(src).toContain("title={busy ? t('导入中…') : t('全选不会勾选已判为重复的条目')}")
    expect(src).toContain('className="mini-btn"')
  })

  it('the tooltip sentence is in both languages', () => {
    expect(new Set(translatedKeys()).has('全选不会勾选已判为重复的条目')).toBe(true)
    expect(makeTranslator('en')('全选不会勾选已判为重复的条目'))
      .toBe('Select All does not tick entries already judged duplicates')
    expect(makeTranslator('en')('聚焦搜索框')).toBe('Focus the search box')
  })

  it('both first screens offer the caret, not just a sentence', () => {
    const ft = read('src/components/FullTextView.tsx')
    const refs = read('src/components/RefsView.tsx')
    for (const src of [ft, refs]) {
      expect(src).toContain('onFocusSearch: () => void')
      expect(src).toContain('onFocusSearch,')
      expect(src).toContain('className="ft-empty-action" onClick={onFocusSearch}')
      expect(src).toContain("{t('聚焦搜索框')}")
    }
    const app = readAppSource(read)
    expect(app).toContain('onFocusSearch: () => void')
    expect(app).toContain('searchRef.current?.focus()')
    expect((app.match(/onFocusSearch=\{panes\.onFocusSearch\}/g) ?? [])).toHaveLength(2)
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'), css.indexOf('@media (max-width: 620px)'))
    expect(coarse).toContain('.ft-empty-action,')
    expect(coarse).toContain('button.mini-btn,')
  })

  it('the dropdown owns a name and the sorted header keeps its focus ring', () => {
    expect(read('src/components/MenuButton.tsx')).toContain('aria-label={label}')
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain("' col-sorted'")
    const css = read('src/styles/table.css')
    expect(css).toContain('.col-head > div.col-sorted {')
    expect(css).toContain('.col-head > div.col-sorted[tabindex]:focus-visible {')
    expect(css).toContain('0 0 0 2px var(--focus-ring), inset 0 -2px 0 var(--accent)')
  })

  it('the new pure module is in the node whitelist and the handoff names the rules', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/importSelection.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('PDF 协议守卫与 perf 计时环不再按秒整库重建')
    expect(handoff).toContain('三处 StrictMode 清理后复用的存活标志会复活')
    expect(handoff).toContain('导入预览的两个批量选择答案')
    expect(handoff).toContain('两个检索面板首屏各有一次可点的出路')
    expect(handoff).toContain('下拉菜单有名字，排序列头留得住焦点环')
  })
})
