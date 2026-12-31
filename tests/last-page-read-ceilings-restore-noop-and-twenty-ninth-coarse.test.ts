/**
 * The four surfaces this pass closed.
 *
 * - The find walk was the last pdf.js page walk with no ceiling: a page whose
 *   `getPage` / `getTextContent` never settles held a lane, the ordered batch
 *   consumer and therefore the busy find bar forever. The text layer's own
 *   `getTextContent` had the same hole behind a `still()` generation check
 *   that only runs *after* the await.
 * - `trash:restore` was the one whole-row cloud answer still spread over a
 *   fresh snapshot unconditionally, so an unchanged answer counted a write
 *   and rewrote the whole library.json.
 * - Two "正在…" lines, the identifier failure row, the selection count and
 *   the settings update line were the last dynamic lines with no live region;
 *   the filtered-empty bin had no way out where the reader's focus lands.
 * - The main search box was the last ~29px press surface on a touch screen.
 *
 * The ceilings and the row rule are pure; the rest are source-level guards
 * for wiring, the dictionary, the stylesheet and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { readFindBatch } from '../src/lib/findLanes'
import { PDF_PAGE_READ_TIMEOUT_MS } from '../src/lib/timing'
import { patchedRow } from '../shared/patchedRow'
import { translatedKeys, makeTranslator } from '../src/lib/i18n'
import type { TimeoutClock } from '../shared/clocks'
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

/** A manual clock whose pending ceilings can be fired without waiting. */
const fakeClock = () => {
  let seq = 0
  const timers = new Map<number, { fn: () => void; ms: number }>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = ++seq
      timers.set(handle, { fn, ms })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    fire: () => {
      for (const [handle, timer] of [...timers]) {
        timers.delete(handle)
        timer.fn()
      }
    },
    pending: () => [...timers.values()].map((t) => t.ms)
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const row = (id: string, extra: Record<string, unknown> = {}): Doc =>
  ({ id, title: `Paper ${id}`, ...extra } as unknown as Doc)

describe('the last two unbounded page reads answer inside a named ceiling', () => {
  it('the shared ceiling is fifteen seconds and every lane arms one', async () => {
    expect(PDF_PAGE_READ_TIMEOUT_MS).toBe(15000)
    const clock = fakeClock()
    const gates = [1, 2, 3].map(() => deferred<number[]>())
    const answer = readFindBatch([1, 2, 3], (n) => gates[n - 1]!.promise, 2, 60, clock.clock)
    expect(clock.pending().sort()).toEqual([60, 60])
    for (const gate of gates) gate.resolve([7])
    expect(await answer).toEqual([[7], [7], [7]])
    expect(clock.pending()).toEqual([])
  })

  it('a stalled page costs one hit, not the scan, and order survives', async () => {
    const clock = fakeClock()
    const stalled = deferred<number[]>()
    const reads: number[] = []
    const answer = readFindBatch([1, 2, 3, 4], (n) => {
      reads.push(n)
      return n === 2 ? stalled.promise : Promise.resolve([n])
    }, 2, 40, clock.clock)
    // Both lanes have started; fire the ceilings on the in-flight reads.
    clock.fire()
    expect(await answer).toEqual([[1], [], [3], [4]])
    expect(reads).toEqual([1, 2, 3, 4])
    expect(clock.pending()).toEqual([])
    // The late answer still has a handler attached, so resolving it is safe.
    stalled.resolve([99])
    await Promise.resolve()
  })

  it('a rejecting page and an empty batch keep their old answers', async () => {
    const clock = fakeClock()
    const rows = await readFindBatch([1, 2, 3], async (n) => {
      if (n === 2) throw new Error('no text layer')
      return [n]
    }, 3, 40, clock.clock)
    expect(rows).toEqual([[1], [], [3]])
    expect(await readFindBatch([], async () => [1], 3, 40, clock.clock)).toEqual([])
    expect(clock.pending()).toEqual([])
  })

  it('both callers go through the shared bounded read', () => {
    const find = read('src/lib/findLanes.ts')
    expect(find).toContain("import { boundedPdfPageRead } from './pdfPageCeiling'")
    expect(find).toContain('boundedPdfPageRead(() => read(n), ms, clock)')
    expect(find).toContain('ms: number = PDF_PAGE_READ_TIMEOUT_MS')
    expect(find).toContain('clock: TimeoutClock = realTimeoutClock')
    expect(find).not.toContain('return await read(n)')
    const text = read('src/lib/pdftext.ts')
    expect(text).toContain("import { boundedPdfPageRead } from './pdfPageCeiling'")
    expect(text).toContain('const tc = await boundedPdfPageRead(() => pg.getTextContent())')
    expect(text).toContain('if (still && !still()) return')
    expect(read('tests/render-generation-card-spots-and-selection-surfaces.test.ts'))
      .toContain('const tc = await boundedPdfPageRead(() => pg.getTextContent())')
  })
})

describe('a restore that changes nothing no longer counts as a write', () => {
  it('the pure rule hands back the identical row for an echo, merges a real change', () => {
    const existing = row('a', { starred: true, tags: ['x'] })
    expect(patchedRow(existing, row('a'))).toBe(existing)
    const changed = patchedRow(existing, row('a', { starred: false }) as Doc)
    expect(changed).not.toBe(existing)
    expect(changed.starred).toBe(false)
    expect((changed as unknown as { tags: string[] }).tags).toEqual(['x'])
    expect(patchedRow(undefined, row('b'))).toEqual(row('b'))
  })

  it('the restore handler uses the shared rule and keeps its pdf match', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("import { patchedRow } from '../../../shared/patchedRow'")
    expect(docs).toContain('doc = patchedRow(found, restored)')
    expect(docs).not.toContain('{ ...found, ...restored }')
    expect(docs).toContain('matchPdfFiles([row], pdfDir, names)')
    expect(docs).toContain('if (found) draft.replaceDoc(id, () => doc)')
  })
})

describe('the last silent dynamic lines and one dead-end empty state', () => {
  it('both waiting lines speak, and the settings update row leaves that to the status bar', () => {
    expect(read('src/components/FullTextView.tsx'))
      .toContain('正在查找「{query}」…')
    expect(read('src/components/FullTextView.tsx'))
      .toContain('<div className="empty" role="status">')
    expect(read('src/components/RefsView.tsx'))
      .toContain('<div className="empty" role="status" aria-live="off">{t(\'正在建立索引，稍后就能搜「{query}」…\', { query })}</div>')
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('role="status"')
    expect(settings).toContain('aria-live="off"')
    expect(settings).not.toContain("aria-live={upd?.phase === 'error' ? 'assertive' : undefined}")
    expect(settings).toContain('{t(update.key, update.vars)}')
  })

  it('identifier failures, the selection count and the bin empty state speak up', () => {
    expect(read('src/components/AddByIdView.tsx')).toContain('className="err-text" role="alert"')
    expect(readAppSource(read)).toContain('<span role="status">{translator(\'已选 {n} 条\'')
    const trash = read('src/components/TrashView.tsx')
    expect(trash).toContain('{deferredQuery && (')
    expect(trash).toContain('<button className="ft-empty-action" onClick={() => setQ(\'\')}>')
    expect(trash).toContain("{t('清空搜索')}")
    expect(trash.indexOf('{deferredQuery ? t(')).toBeLessThan(trash.indexOf('{deferredQuery && ('))
    expect(new Set(translatedKeys()).has('清空搜索')).toBe(true)
    expect(makeTranslator('en')('清空搜索')).toBe('Clear search')
  })

  it('the twenty-ninth coarse pass grows only the main search field', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'), css.indexOf('@media (max-width: 620px)'))
    expect(coarse).toContain('Twenty-ninth pass')
    expect(coarse.indexOf('Twenty-ninth pass')).toBeGreaterThan(coarse.indexOf('Twenty-eighth pass'))
    const pass = coarse.slice(coarse.indexOf('.search-wrap > .search {'))
    const rule = pass.slice(0, pass.indexOf('}'))
    expect(rule).toContain('min-height: 44px;')
    expect(rule).not.toContain('min-width')
    expect(read('src/styles/layout.css')).toContain('flex: 1 1 auto;')
  })

  it('the handoff names the new rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('最后两处无上限的 pdf.js 页读取')
    expect(handoff).toContain('恢复文献的空答复不再整写库')
    expect(handoff).toContain('第二十九批 coarse 触控')
  })
})
