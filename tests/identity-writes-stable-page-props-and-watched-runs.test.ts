import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { sameJsonValue } from '../shared/jsonValue'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import { patchedRow } from '../shared/patchedRow'
import { createRefRegistry } from '../src/lib/refRegistry'
import { filterNoteRows, sortedNoteRows, type NoteRow } from '../src/lib/notesRows'
import { createProgressWatch, REFS_BUILD_STALL_MS } from '../src/lib/progressWatch'
import { describeActionFailure } from '../src/lib/actionFailure'
import { makeTranslator } from '../src/lib/i18n'
import { normaliseQuery } from '../src/lib/searchScope'
import { queryMatches } from '../src/lib/searchMatch'
import type { Annotation, Doc } from '../shared/types'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** A fake clock whose timers can be advanced one at a time. */
const fakeClock = () => {
  type Job = { at: number; fn: () => void }
  let now = 0
  let id = 0
  const jobs = new Map<number, Job>()
  return {
    clock: {
      set: (fn: () => void, ms: number) => {
        const key = ++id
        jobs.set(key, { at: now + ms, fn })
        return key
      },
      clear: (h: unknown) => jobs.delete(h as number),
      now: () => now
    },
    advance: (ms: number) => {
      now += ms
      for (const [key, job] of [...jobs]) {
        if (job.at > now) continue
        jobs.delete(key)
        job.fn()
      }
    },
    pending: () => jobs.size,
    now: () => now
  }
}

const anno = (id: string, extra: Partial<Annotation> = {}): Annotation => ({
  id,
  docId: 'd1',
  page: 2,
  type: 'highlight',
  color: '#fff',
  rects: [],
  created: `2026-01-0${id}T00:00:00.000Z`,
  ...extra
})

const label = (a: Annotation): string => a.note || a.text || (a.type === 'note' ? '笔记' : '高亮')

describe('one JSON value rule answers three write gates', () => {
  it('agrees with JSON.stringify on the row shapes the stores hold', () => {
    const pairs: [unknown, unknown][] = [
      [1, 1], [null, null], ['a', 'a'], ['a', 'b'], [undefined, null],
      [{ a: 1 }, { a: 1 }], [{ a: 1 }, { a: 2 }],
      [{ a: 1, skip: undefined }, { a: 1 }],
      [{ a: 1 }, { a: 1, b: 2 }],
      [[1, 2], [1, 2]], [[1, 2], [1, 2, 3]], [[{ x: 1 }], [{ x: 1 }]],
      [{ identifiers: { doi: '10.1/x' }, authors: [{ last_name: 'Shen' }] },
       { identifiers: { doi: '10.1/x' }, authors: [{ last_name: 'Shen' }] }],
      [{ identifiers: { doi: '10.1/x' } }, { identifiers: { doi: '10.1/y' } }],
      [{ rects: [{ x: 0, y: 0 }] }, { rects: [{ x: 0, y: 0 }] }],
      [{ rects: [{ x: 0, y: 0 }] }, { rects: [{ x: 0.5, y: 0 }] }]
    ]
    for (const [a, b] of pairs) {
      expect(sameJsonValue(a, b, 8), JSON.stringify([a, b])).toBe(
        JSON.stringify(a) === JSON.stringify(b)
      )
    }
  })

  it('answers "changed" when the shape is deeper than the budget', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } }
    const same = { a: { b: { c: { d: { e: 1 } } } } }
    expect(sameJsonValue(deep, same, 8)).toBe(true)
    expect(sameJsonValue(deep, same, 2)).toBe(false)
    expect(sameJsonValue(deep, { a: { b: { c: { d: { e: 2 } } } } }, 8)).toBe(false)
  })

  it('keeps the annotation chain answer unchanged after sharing the rule', () => {
    const before = [{ id: 'a', rects: [{ x: 1 }] }, { id: 'b', pos: [{ page: 2 }] }]
    expect(annotationTableChanged(before, before)).toBe(false)
    expect(annotationTableChanged(before, [...before])).toBe(false)
    expect(annotationTableChanged(before, before.map((r) => ({ ...r })))).toBe(false)
    expect(annotationTableChanged(before, [...before].reverse())).toBe(true)
    expect(annotationTableChanged(before, [{ ...before[0]!, rects: [{ x: 2 }] }, before[1]!])).toBe(true)
    expect(annotationTableChanged(before, [...before, { id: 'c' }])).toBe(true)
  })

  it('hands back the existing row when the cloud echoes its values', () => {
    const existing: Doc = {
      id: 'd1', title: 'Same', year: 2024, localPdf: 'paper.pdf',
      identifiers: { doi: '10.1/x' }, authors: [{ last_name: 'Shen' }]
    }
    const echo = patchedRow(existing, {
      id: 'd1', title: 'Same', year: 2024,
      identifiers: { doi: '10.1/x' }, authors: [{ last_name: 'Shen' }]
    })
    expect(echo).toBe(existing)
    // the old rule made a fresh object on every PATCH, which the indexed draft
    // counted as a cell write and the queue turned into a whole-file rewrite
    const oldRule = { ...existing, ...echo }
    expect(oldRule).not.toBe(existing)
    expect(JSON.stringify(oldRule)).toBe(JSON.stringify(existing))
  })

  it('still merges a real cloud change and keeps local-only fields', () => {
    const existing: Doc = { id: 'd1', title: 'Old', localPdf: 'paper.pdf' }
    const next = patchedRow(existing, { id: 'd1', title: 'New', year: 2026 })
    expect(next).not.toBe(existing)
    expect(next).toEqual({ id: 'd1', title: 'New', year: 2026, localPdf: 'paper.pdf' })
    expect(existing.title).toBe('Old')
    const fresh = patchedRow(undefined, { id: 'new' })
    expect(fresh).toEqual({ id: 'new' })
  })

  it('is wired into the PATCH handler and the node typecheck whitelist', () => {
    expect(read('electron/main/ipc/docs.ts')).toContain('const row = patchedRow(found, updated)')
    expect(read('shared/patchedRow.ts')).toContain('sameJsonValue(existing, next, DOC_COMPARE_DEPTH)')
    expect(read('shared/annotationWriteDraft.ts')).toContain("import { sameJsonValue } from './jsonValue'")
    expect(read('tests/library-write-queue.test.ts'))
      .toContain('a cloud PATCH that echoes the row does not rewrite the file')
  })
})

describe('the continuous column no longer churns its ref callbacks', () => {
  it('answers the same closure for the same page over and over', () => {
    const store = new Map<number, object>()
    const reg = createRefRegistry(store)
    const first = reg.callbackFor(7)
    for (let i = 0; i < 20; i++) expect(reg.callbackFor(7)).toBe(first)
    expect(reg.callbackFor(8)).not.toBe(first)
    expect(reg.size()).toBe(2)
    reg.forget()
    expect(reg.size()).toBe(0)
    expect(reg.callbackFor(7)).not.toBe(first)
  })

  it('touches the store only when an element mounts or unmounts', () => {
    const store = new Map<number, object>()
    const reg = createRefRegistry(store)
    const el = {} as object
    reg.callbackFor(3)(el)
    expect(store.get(3)).toBe(el)
    const other = {} as object
    reg.callbackFor(3)(other)
    expect(store.get(3)).toBe(other)
    reg.callbackFor(3)(null)
    expect(store.has(3)).toBe(false)
    expect(store.size).toBe(0)
    // the closure leaves with its element: a long paper does not accumulate
    // one callback per page ever visited
    expect(reg.size()).toBe(0)
    reg.callbackFor(4)(el)
    expect(store.get(4)).toBe(el)
  })

  it('an inline ref callback per render would have deleted and re-added every page', () => {
    class CountingMap<K, V> extends Map<K, V> {
      ops = 0
      set(k: K, v: V): this { this.ops++; return super.set(k, v) }
      delete(k: K): boolean { this.ops++; return super.delete(k) }
    }
    const pages = [1, 2, 3, 4, 5]
    const els = new Map(pages.map((n) => [n, {} as object]))
    /** React calls a ref callback again only when its identity changed. */
    const commit = (store: Map<number, object>, cbFor: (n: number) => (el: object | null) => void,
                    installed: Map<number, (el: object | null) => void>) => {
      for (const n of pages) {
        const cb = cbFor(n)
        const previous = installed.get(n)
        if (cb === previous) continue
        if (previous) previous(null)
        cb(els.get(n)!)
        installed.set(n, cb)
      }
    }

    const inlineStore = new CountingMap<number, object>()
    const inlineInstalled = new Map<number, (el: object | null) => void>()
    for (let render = 0; render < 6; render++) {
      commit(inlineStore, (n) => (el) => {
        if (el) inlineStore.set(n, el)
        else inlineStore.delete(n)
      }, inlineInstalled)
    }

    const stableStore = new CountingMap<number, object>()
    const stable = createRefRegistry<number, object>(stableStore)
    const stableInstalled = new Map<number, (el: object | null) => void>()
    for (let render = 0; render < 6; render++) {
      commit(stableStore, (n) => stable.callbackFor(n), stableInstalled)
    }
    // one mount per page, then five whole-column renders that touch nothing
    expect(inlineStore.ops).toBe(pages.length * (1 + 5 * 2))
    expect(stableStore.ops).toBe(pages.length)
    expect(stableStore.size).toBe(pages.length)
  })

  it('the viewer delegates the three gestures through a live ref', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { createRefRegistry, type RefRegistry } from '../lib/refRegistry'")
    expect(viewer).toContain('createRefRegistry<number, HTMLCanvasElement>(contCanvas.current)')
    expect(viewer).toContain('createRefRegistry<number, HTMLDivElement>(contLayer.current)')
    expect(viewer).toContain('ref={content.canvas.callbackFor(n)}')
    expect(viewer).toContain('ref={content.layer.callbackFor(n)}')
    expect(viewer).not.toContain('contCanvas.current.set(n, el)')
    expect(viewer).toContain('gestureLive.current.onDown(e)')
    expect(viewer).toContain('onPointerUp={onPageUp}')
    // the wrappers themselves stay: they are the scroll geometry
    expect(viewer).toContain('useMemo(() => pageNumbers(numPages), [numPages])')
    expect(read('tsconfig.node.json')).toContain('"src/lib/refRegistry.ts"')
  })
})

describe('typing in the annotation filter no longer sorts the table', () => {
  const anns: Annotation[] = [
    anno('3', { text: 'fusion mamba', docId: 'd2' }),
    anno('1', { note: 'cross modality' }),
    anno('4', { docId: 'd3', pos: [{ page: 9, x: 0, y: 0, w: 1, h: 1 }] }),
    anno('2', { text: 'object detection' })
  ]
  const docs = new Map<string, Doc>([
    ['d1', { id: 'd1', title: 'Fusion Mamba', source: 'arXiv' }],
    ['d2', { id: 'd2', title: 'Multimodal Detection' }],
    ['d3', { id: 'd3', title: 'A Survey' }]
  ])

  /** The old one-pass rule, copied literally so the split can be checked
   *  value by value rather than only by reading the wiring. */
  const oldRows = (query: string, onlyNotes: boolean): NoteRow[] => {
    const s = normaliseQuery(query)
    const out: NoteRow[] = []
    for (const a of anns) {
      const doc = docs.get(a.docId)
      const page = a.pos?.[0]?.page ?? a.page ?? 1
      if (onlyNotes && !(a.note || a.text)) continue
      if (s) {
        const hay = normaliseQuery(
          [label(a), a.note ?? '', a.text ?? '', doc?.title ?? '', doc?.source ?? ''].join(' ')
        )
        if (!queryMatches(hay, s, true)) continue
      }
      out.push({ a, doc, page })
    }
    return out.sort((x, y) => {
      const a = String(y.a.created ?? '')
      const b = String(x.a.created ?? '')
      return a < b ? -1 : a > b ? 1 : 0
    })
  }

  it('answers the same order and rows as the old rule over a grid of filters', () => {
    for (const query of ['', 'fusion', 'MAMBA', 'cross', 'survey', 'arXiv', 'nonexistent word']) {
      for (const onlyNotes of [false, true]) {
        const sorted = sortedNoteRows(anns, docs, onlyNotes)
        const got = [...filterNoteRows(sorted, query, label)]
        expect(got, `${query}/${onlyNotes}`).toEqual(oldRows(query, onlyNotes))
      }
    }
  })

  it('keeps the ordered array itself when the query is empty', () => {
    const sorted = sortedNoteRows(anns, docs, false)
    expect(filterNoteRows(sorted, '   ', label)).toBe(sorted)
    expect(sorted.map((r) => r.a.created)).toEqual([
      '2026-01-04T00:00:00.000Z', '2026-01-03T00:00:00.000Z',
      '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    ])
  })

  it('every filtered answer is a suffix-stable slice of the sorted order', () => {
    const sorted = sortedNoteRows(anns, docs, false)
    const keys = sorted.map((r) => r.a.id)
    for (const query of ['', 'fusion', 'detection', 'survey', 'mamba']) {
      const got = filterNoteRows(sorted, query, label).map((r) => r.a.id)
      expect(got).toEqual(keys.filter((k) => got.includes(k)))
    }
  })

  it('the translated fallback and the pos page still reach the row', () => {
    const sorted = sortedNoteRows(anns, docs, false)
    expect(filterNoteRows(sorted, '高亮', label).map((r) => r.a.id)).toContain('4')
    expect(sorted.find((r) => r.a.id === '4')?.page).toBe(9)
    expect(sorted.find((r) => r.a.id === '1')?.doc?.title).toBe('Fusion Mamba')
  })

  it('the two memos have their own dependency lists', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('sortedNoteRows(anns, docById, onlyNotes)')
    expect(notes).toContain('[anns, docById, onlyNotes]')
    expect(notes).toContain('filterNoteRows(sorted, deferredQuery, (a) => shownAnnotationLabel(a, tr))')
    expect(notes).toContain('[sorted, deferredQuery, tr]')
    expect(read('tsconfig.node.json')).toContain('"src/lib/notesRows.ts"')
  })
})

describe('a quiet references build gets a visible failure, not a frozen bar', () => {
  it('a healthy long run never stalls as long as progress keeps arriving', async () => {
    const c = fakeClock()
    const watch = createProgressWatch(100, c.clock)
    let rejected = false
    void watch.expired.catch(() => { rejected = true })
    for (let i = 0; i < 60; i++) {
      watch.beat()
      c.advance(90)
    }
    await Promise.resolve()
    expect(rejected).toBe(false)
    expect(watch.beats()).toBe(60)
    expect(watch.stalled()).toBe(false)
    watch.stop()
    expect(c.pending()).toBe(0)
  })

  it('one long silence rejects and the timer does not survive the run', async () => {
    const c = fakeClock()
    const watch = createProgressWatch(100, c.clock)
    watch.beat()
    c.advance(90)
    watch.beat()
    c.advance(100)
    await expect(watch.expired).rejects.toThrow('IPC')
    expect(watch.stalled()).toBe(true)
    expect(c.pending()).toBe(0)
    // a late beat must not restart a finished watch
    watch.beat()
    expect(watch.beats()).toBe(2)
    expect(c.pending()).toBe(0)
  })

  it('a stopped run never fires its heartbeat', async () => {
    const c = fakeClock()
    const watch = createProgressWatch(100, c.clock)
    let rejected = false
    void watch.expired.catch(() => { rejected = true })
    watch.stop()
    c.advance(1000)
    await Promise.resolve()
    expect(rejected).toBe(false)
    expect(c.pending()).toBe(0)
  })

  it('a bad budget falls back to the named constant', () => {
    const c = fakeClock()
    const watch = createProgressWatch(Number.NaN, c.clock)
    c.advance(REFS_BUILD_STALL_MS)
    return expect(watch.expired).rejects.toThrow('90')
  })

  it('the stall error is neutral, so the reader is not sent to the network', async () => {
    const c = fakeClock()
    const watch = createProgressWatch(100, c.clock)
    const answer = Promise.race([
      new Promise<{ cancelled: boolean }>(() => {}),
      watch.expired
    ])
    c.advance(100)
    await expect(answer).rejects.toThrow('IPC')
    const t = makeTranslator('en')
    // `describeActionFailure` reads the detail: no ASCII "timeout" marker.
    expect(describeActionFailure(new Error('IPC 未在 100 ms 内答复'), t))
      .toBe('The action could not be completed. Please retry in a moment.')
    expect(describeActionFailure(new Error('timeout'), t))
      .toBe('Could not reach the network. Check your connection and retry.')
  })

  it('the run wires the heartbeat, the retry and a determinate progress bar', () => {
    const app = readAppSource(read)
    expect(app).toContain('createProgressWatch(REFS_BUILD_STALL_MS)')
    expect(app).toContain('refsBeatRef.current = watch.beat')
    expect(app).toContain('Promise.race([window.api.buildRefsIndex(), watch.expired])')
    expect(app).toContain('refsBeatRef.current?.()')
    expect(app).toContain("reportRefsFailure(e, watch.stalled() ? '建索引停住了' : '建索引失败')")
    expect(app).toContain('watch.stop()')
    const view = read('src/components/RefsView.tsx')
    expect(view).toContain('className="refs-progress"')
    expect(view).toContain("aria-label={t('建索引进度')}")
    expect(view).toContain('<div className="batch-bar" aria-live="off">')
    expect(view).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(view).toContain("t('正在建立参考文献索引…')")
    expect(view).not.toContain('<div className="batch-bar" role="status">')
    const css = read('src/styles/results.css')
    expect(css).toContain('.refs-progress::-webkit-progress-value')
    expect(css).toContain('background: var(--accent);')
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain("'建索引进度': 'Indexing progress'")
    expect(dict).toContain("'建索引停住了': 'Indexing stopped making progress'")
    expect(read('tsconfig.node.json')).toContain('"src/lib/progressWatch.ts"')
  })
})
