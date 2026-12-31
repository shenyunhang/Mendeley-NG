/**
 * Four surfaces that still had no named rule after the resident-memory pass.
 *
 * The neighbour-bitmap cache counted canvases but not pixels, the saved-search
 * badges rescanned the whole haystack on every count, five clipboard presses
 * had a failure line but no success receipt, and the local-notes failure state
 * changed only a placeholder and a button. Each now has one pure rule and one
 * wiring point; these cases hold the rules value for value and keep the wiring
 * from drifting back.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  BITMAP_BYTES_PER_PIXEL,
  BITMAP_CACHE_MAX_BYTES,
  bitmapBudgetDropCount,
  bitmapBytes,
  bitmapCacheDecision
} from '../src/lib/bitmapBudget'
import { PrefetchCache } from '../src/lib/pdfcache'
import {
  allowNearShape,
  createAllowNearCache,
  distinctQueries,
  scanPendingQueries
} from '../src/lib/allowNearCache'
import { copyReceiptAfter, copyReceiptLine, type CopyReceiptKind } from '../src/lib/copyReceipt'
import { notesStatusAnnouncement, type NotesStatus } from '../src/lib/notesStatusLine'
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

const zh = makeTranslator('zh')
const en = makeTranslator('en')

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('the bitmap budget is a byte rule, not a canvas count', () => {
  it('costs four bytes per device pixel and refuses unmeasurable sizes', () => {
    expect(BITMAP_BYTES_PER_PIXEL).toBe(4)
    expect(BITMAP_CACHE_MAX_BYTES).toBe(256 * 1024 * 1024)
    expect(bitmapBytes({ width: 100.9, height: 50.5 })).toBe(100 * 50 * 4)
    expect(bitmapBytes({ width: 7344, height: 9504 })).toBeGreaterThan(BITMAP_CACHE_MAX_BYTES)
    expect(bitmapBytes({ width: 0, height: 100 })).toBe(0)
    expect(bitmapBytes({ width: NaN, height: 100 })).toBe(0)
    expect(bitmapBytes({ width: -5, height: 100 })).toBe(0)
    expect(bitmapBytes({ width: Infinity, height: 100 })).toBe(0)
  })

  it('skips only a canvas bigger than the whole budget', () => {
    const max = 1024
    expect(bitmapCacheDecision(0, 0)).toBe('cache')
    expect(bitmapCacheDecision(0, max)).toBe('cache')
    expect(bitmapCacheDecision(NaN, max)).toBe('cache')
    expect(bitmapCacheDecision(-1, max)).toBe('cache')
    expect(bitmapCacheDecision(10, 0)).toBe('cache')
    expect(bitmapCacheDecision(10, max)).toBe('cache')
    expect(bitmapCacheDecision(max, max)).toBe('cache')
    expect(bitmapCacheDecision(max + 1, max)).toBe('skip')
    expect(bitmapCacheDecision(Infinity, max)).toBe('cache')
  })

  it('drops exactly the oldest prefix that makes the total fit', () => {
    expect(bitmapBudgetDropCount([], 0, 100)).toBe(0)
    expect(bitmapBudgetDropCount([40, 40, 40], 120, 100)).toBe(1)
    expect(bitmapBudgetDropCount([40, 40, 40], 120, 40)).toBe(2)
    expect(bitmapBudgetDropCount([40, 40, 40], 120, 39)).toBe(3)
    expect(bitmapBudgetDropCount([100, 1, 1], 102, 100)).toBe(1)
    expect(bitmapBudgetDropCount([1, 1, 100], 102, 100)).toBe(2)
    expect(bitmapBudgetDropCount([40, 40, 40], 120, 0)).toBe(0)
  })

  it('a generic cache without a cost rule keeps the old entry-count LRU', async () => {
    const c = new PrefetchCache<number>(2)
    for (const k of ['a', 'b', 'c']) {
      const d = deferred<number>()
      const w = c.warm(k, () => d.promise)
      d.resolve(1)
      await w
    }
    expect(c.peek('a')).toBeUndefined()
    expect(c.peek('b')).toBe(1)
    expect(c.peek('c')).toBe(1)
  })

  it('a byte budget evicts the oldest entries and never stores an oversized one', async () => {
    const stamps: string[] = []
    const costOf = (n: number) => n * 100
    const c = new PrefetchCache<number>(6, (s) => stamps.push(s.keys.join(',')), {
      maxBytes: 250,
      costOf
    })
    for (const [k, n] of [['a', 1], ['b', 1], ['c', 1]] as const) {
      const d = deferred<number>()
      const w = c.warm(k, () => d.promise)
      d.resolve(n)
      await w
    }
    expect(c.peek('a')).toBeUndefined()
    expect(c.peek('b')).toBe(1)
    expect(c.peek('c')).toBe(1)
    expect(stamps.at(-1)).toBe('b,c')

    // Three times the budget: the flight still resolves its canvas, so a
    // page turn that joined it can paint, but no slot is taken from the pair.
    const oversized = deferred<number>()
    const warm = c.warm('big', () => oversized.promise)
    const flight = c.flight('big')
    oversized.resolve(30)
    expect(await warm).toBeUndefined()
    expect(await flight).toBe(30)
    expect(c.peek('big')).toBeUndefined()
    expect(c.peek('b')).toBe(1)
    expect(c.peek('c')).toBe(1)
    expect(stamps.at(-1)).toBe('b,c')
  })

  it('the viewer hands the cache one budget without changing keys or diagnostics', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { BITMAP_CACHE_MAX_BYTES, bitmapBytes } from '../lib/bitmapBudget'")
    expect(viewer).toContain('maxBytes: BITMAP_CACHE_MAX_BYTES')
    expect(viewer).toContain('costOf: (c) => bitmapBytes(c)')
    expect((viewer.match(/new PrefetchCache<HTMLCanvasElement>\(/g) ?? [])).toHaveLength(1)
    expect(viewer).toContain('d.pfKeys = s.keys.join')
    expect((viewer.match(/\.stamp\(\)/g) ?? [])).toHaveLength(2)
    const cache = read('src/lib/pdfcache.ts')
    expect(cache).toContain('bitmapCacheDecision(this.cost(c), this.budget?.maxBytes ?? 0)')
    expect(cache).toContain('bitmapBudgetDropCount(costs, used, this.budget?.maxBytes ?? 0)')
    expect(cache).toContain('private readonly budget?: PrefetchBudget<T>')
  })
})

describe('the near-match gate is one walk per haystack identity', () => {
  it('distinct queries keep their first-seen order', () => {
    expect(distinctQueries(['a', '', 'b', 'a', 'c'])).toEqual(['a', 'b', 'c'])
    expect(distinctQueries([])).toEqual([])
    expect(allowNearShape(['a', '', 'b', 'a'])).toBe('a\u0001b')
    expect(allowNearShape(['b', 'a'])).not.toBe(allowNearShape(['a', 'b']))
  })

  it('the reference walk agrees with the old pending-set model', () => {
    const cases: [Map<string, string>, string[]][] = [
      [new Map(), ['a', 'b']],
      [new Map([['1', 'alpha beta']]), ['alpha', 'zz', 'beta']],
      [new Map([['1', 'alpha'], ['2', 'beta'], ['3', '']]), ['alpha', 'beta', 'gamma', '']],
      [new Map([['1', 'x'], ['2', 'x']]), ['x', 'x']]
    ]
    for (const [haystack, queries] of cases) {
      const pending = new Set(distinctQueries(queries))
      for (const hay of haystack.values()) {
        if (!pending.size) break
        for (const q of pending) if (hay.includes(q)) pending.delete(q)
      }
      expect([...scanPendingQueries(haystack, queries)].sort())
        .toEqual([...pending].sort())
    }
  })

  it('a changed query set or haystack is a miss; a repeat is free', () => {
    const gate = createAllowNearCache()
    const haystack = new Map([['1', 'alpha'], ['2', 'beta']])
    expect([...gate.pendingFor(haystack, ['alpha', 'zz'])].sort()).toEqual(['zz'])
    expect(gate.scans()).toBe(1)
    expect([...gate.pendingFor(haystack, ['alpha', 'zz'])].sort()).toEqual(['zz'])
    expect(gate.scans()).toBe(1)
    expect([...gate.pendingFor(haystack, ['alpha'])].sort()).toEqual([])
    expect(gate.scans()).toBe(2)
    // A new Map with the same rows is a genuinely new derivation.
    expect([...gate.pendingFor(new Map(haystack), ['alpha', 'zz'])].sort()).toEqual(['zz'])
    expect(gate.scans()).toBe(3)
    expect(gate.pendingFor(haystack, ['alpha', 'zz']).has('zz')).toBe(true)
    expect(gate.scans()).toBe(4)
  })

  it('the counter uses the gate and the reference still uses the walk', () => {
    const counts = read('src/lib/savedCounts.ts')
    expect(counts).toContain("import { createAllowNearCache, scanPendingQueries } from './allowNearCache'")
    expect(counts).toContain('const nearGate = createAllowNearCache()')
    expect(counts).toContain('prepareRules(input, nearGate.pendingFor)')
    expect(counts).toContain('= scanPendingQueries')
    expect(counts).toContain('const rules = prepareRules(input)')
    expect(counts).toContain('const pending = pendingFor(input.haystack, rules.map((r) => r.q))')
    expect(read('tsconfig.node.json')).toContain('"src/lib/allowNearCache.ts"')
  })
})

describe('the short clipboard presses answer with one sentence', () => {
  it('the whole sentence is a dictionary key in both languages', () => {
    const keys = new Set(translatedKeys())
    const kinds: CopyReceiptKind[] = ['titles', 'dois', 'paths', 'documentId']
    for (const kind of kinds) {
      expect(keys.has(copyReceiptLine(kind, 1, zh))).toBe(true)
      expect(copyReceiptLine(kind, 3, en)).toContain('3')
      expect(copyReceiptLine(kind, 3, en)).not.toContain('{n}')
    }
    expect(copyReceiptLine('documentId', 1, en)).toBe('Copied')
    expect(en('已复制 {n} 个 DOI')).toBe('{n} DOIs copied')
    expect(en('已复制 {n} 条路径')).toBe('{n} paths copied')
    expect(zh('已复制 {n} 个标题', { n: 4 })).toBe('已复制 4 个标题')
  })

  it('nothing to write, nothing announced', () => {
    expect(copyReceiptLine('paths', 0, zh)).toBe('')
    expect(copyReceiptLine('paths', -1, zh)).toBe('')
    expect(copyReceiptLine('paths', NaN, zh)).toBe('')
  })

  it('a receipt follows only the successful answer', async () => {
    const shown: string[] = []
    const show = (s: string) => shown.push(s)
    expect(await copyReceiptAfter(Promise.resolve(true), 'dois', 2, en, show))
      .toBe(true)
    expect(shown).toEqual(['2 DOIs copied'])
    expect(await copyReceiptAfter(Promise.resolve(false), 'paths', 2, en, show))
      .toBe(false)
    expect(await copyReceiptAfter(Promise.resolve(true), 'paths', 0, en, show))
      .toBe(true)
    expect(shown).toEqual(['2 DOIs copied'])
  })

  it('all five presses are wired and the receipt lands on a live line', () => {
    const app = readAppSource(read)
    const panel = read('src/components/DetailsPanel.tsx')
    expect(app).toContain("import { copyReceiptAfter } from '../copyReceipt'")
    expect((app.match(/copyReceiptAfter\(/g) ?? [])).toHaveLength(3)
    expect(app).toContain("'titles', list.length, translator")
    expect(app).toContain("'dois', dois.length, translator")
    expect(app).toContain("'paths', localPdfs.length, translator")
    expect(app).toContain('flashBatch(line, CITATION_COPIED_MESSAGE_VISIBLE_MS)')
    expect(app).toContain('<div className="pdf-msg" role="status" title={batchMsg}>{batchMsg}</div>')
    expect(panel).toContain("import { copyReceiptAfter } from '../lib/copyReceipt'")
    expect((panel.match(/copyReceiptAfter\(/g) ?? [])).toHaveLength(2)
    expect(panel).toContain("'documentId', 1, t")
    expect(panel).toContain("(line) => setMsg({ text: line, kind: 'ok' })")
    expect(panel).toContain("role={msg.kind === 'err' ? 'alert' : 'status'}")
    expect(panel).toContain('<span className="sr-only" id={noteId}>')
    // The bounded door is still the same nine and five presses.
    expect((app.match(/runBoundAcknowledgedAction\(/g) ?? [])).toHaveLength(9)
    expect((panel.match(/runBoundAcknowledgedAction\(/g) ?? [])).toHaveLength(5)
  })
})

describe('the notes failure state has a live sentence and an actionable empty state', () => {
  it('priority puts a read error ahead of a pending save and a load', () => {
    const statuses: NotesStatus[] = ['idle', 'loading', 'ready', 'error']
    for (const status of statuses) {
      for (const failed of [false, true]) {
        const line = notesStatusAnnouncement(status, failed, zh)
        if (status === 'error') expect(line).toBe('笔记读取失败，未改动原文件')
        else if (failed) expect(line).toBe('笔记未保存，重试')
        else if (status === 'loading') expect(line).toBe('正在读取本地笔记…')
        else expect(line).toBe('')
        if (line) expect(new Set(translatedKeys()).has(line)).toBe(true)
      }
    }
    expect(notesStatusAnnouncement('error', false, en))
      .toBe('Notes could not be read; the file was left unchanged')
  })

  it('the live region is the sentence only, buttons stay outside it', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("import { notesStatusAnnouncement } from '../lib/notesStatusLine'")
    expect(panel).toContain('notesStatusAnnouncement(notes.status, notes.failed(doc.id), t)')
    expect(panel).toContain('<span className="sr-only" role="status">')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("{t('这篇还没有标注')}")
    expect(viewer).toContain("{t('回到页面，拖选文字即可高亮')}")
    expect(viewer).toContain("setSide('none'); paneRef.current?.focus()")
    expect(read('src/lib/i18n.ts')).toContain("'回到页面，拖选文字即可高亮'")
  })

  it('the pure modules are whitelisted and the conventions are recorded', () => {
    const whitelist = read('tsconfig.node.json')
    for (const file of [
      'src/lib/bitmapBudget.ts',
      'src/lib/allowNearCache.ts',
      'src/lib/copyReceipt.ts',
      'src/lib/notesStatusLine.ts'
    ]) expect(whitelist).toContain('"' + file + '"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('BITMAP_CACHE_MAX_BYTES')
    expect(handoff).toContain('createAllowNearCache')
    expect(handoff).toContain('copyReceiptAfter')
    expect(handoff).toContain('notesStatusAnnouncement')
  })
})
