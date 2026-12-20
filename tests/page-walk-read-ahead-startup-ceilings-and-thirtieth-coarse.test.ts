/**
 * The five surfaces this pass closed.
 *
 * - The continuous-page link and citation walk was the third page walk of the
 *   same shape, and the last one that still awaited one batch before starting
 *   the next. `consumeOrderedBatches` gives it two batches of read-ahead
 *   without giving up publish order or the claim/release rules.
 * - The window's maximize glyph had only `dead` between a one-shot IPC read
 *   and a newer live push, so an older answer could undo a press.
 * - The quiet start-up annotation pass had a deadline in the main process but
 *   no clock on the renderer's invoke: a lost channel was neither done nor
 *   failed, and its named diagnostic never arrived.
 * - Three local filter boxes had a DOM cap and `paneFilterAtCap` with zero
 *   callers; a long paste silently lost its tail. Three `.pane-head-stat`
 *   lines had no way to read the sentence their ellipsis had cut.
 * - A printed PDF link and the four small commands under the paper ID were
 *   the last press surfaces below the touch answer area; the ID and the local
 *   path also gained one-click copy.
 *
 * The ceilings and the walk are pure; the rest are source-level guards for
 * wiring, the dictionary, the stylesheet and the handoff.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPageWalk, PAGE_BATCH_SIZE } from '../src/lib/pageWalk'
import { ORDERED_BATCH_LANES } from '../src/lib/orderedBatchLanes'
import { startupMarksAnswer, type StartupMarksAnswer } from '../src/lib/startupMarksAnswer'
import { createThemeAnswer } from '../src/lib/themeAnswer'
import { MANUAL_SYNC_TIMEOUT_MS, STARTUP_MARKS_ANSWER_MS } from '../src/lib/timing'
import { STARTUP_MARKS_DEADLINE_MS } from '../shared/startupMarksBudget'
import { translatedKeys, makeTranslator } from '../src/lib/i18n'
import { paneFilterAtCap, PANE_FILTER_CAP } from '../src/lib/paneFilterInput'
import type { TimeoutClock } from '../shared/clocks'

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
const codeOnly = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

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

const answer = (over: Partial<StartupMarksAnswer> = {}): StartupMarksAnswer => ({
  docs: 3, pulled: 2, pushed: 1, skipped: ['client: offline'], skippedTotal: 4, ...over
})

describe('startupMarksAnswer: one clock on the quiet start-up marks pass', () => {
  it('leaves named margin above the main process deadline', () => {
    expect(MANUAL_SYNC_TIMEOUT_MS).toBe(180000)
    expect(STARTUP_MARKS_DEADLINE_MS).toBe(MANUAL_SYNC_TIMEOUT_MS)
    expect(STARTUP_MARKS_ANSWER_MS).toBe(STARTUP_MARKS_DEADLINE_MS + 30000)
  })

  it('passes a real answer through unchanged and clears the timer', async () => {
    const c = fakeClock()
    const d = deferred<StartupMarksAnswer>()
    const p = startupMarksAnswer(() => d.promise, 500, c.clock)
    expect(c.pending()).toEqual([500])
    const value = answer()
    d.resolve(value)
    await expect(p).resolves.toBe(value)
    expect(c.pending()).toEqual([])
  })

  it('a lost channel rejects with a neutral local error, not a network one', async () => {
    const c = fakeClock()
    const p = startupMarksAnswer(() => new Promise<StartupMarksAnswer>(() => {}), 500, c.clock)
    c.fire()
    await expect(p).rejects.toThrow('IPC 未在 500 ms 内答复')
    await expect(p).rejects.not.toThrow('timeout')
  })

  it('a late answer still has a handler attached', async () => {
    const c = fakeClock()
    const d = deferred<StartupMarksAnswer>()
    const p = startupMarksAnswer(() => d.promise, 500, c.clock)
    c.fire()
    await expect(p).rejects.toThrow('IPC 未在 500 ms 内答复')
    d.resolve(answer())
    await expect(d.promise).resolves.toEqual(answer())
  })

  it('the ceiling is an argument so a shorter pass can be tested', async () => {
    const c = fakeClock()
    const p = startupMarksAnswer(() => Promise.resolve(answer({ docs: 0 })), 10, c.clock)
    await expect(p).resolves.toEqual(answer({ docs: 0 }))
    expect(c.pending()).toEqual([])
  })
})

describe('the maximize glyph distinguishes a live answer from a one-shot read', () => {
  it('false is a real answer before a push arrives', () => {
    const a = createThemeAnswer<boolean>()
    expect(a.observed()).toBe(false)
    expect(a.read(false)).toBe(false)
  })

  it('a live push retires the read, and so does unmount', () => {
    const a = createThemeAnswer<boolean>()
    a.observe()
    expect(a.read(false)).toBe(null)
    expect(a.read(true)).toBe(null)
    expect(a.observed()).toBe(true)
    const b = createThemeAnswer<boolean>()
    b.dispose()
    expect(b.read(true)).toBe(null)
  })

  it('the title bar uses the same rule as the OS appearance read', () => {
    const bar = read('src/components/TitleBar.tsx')
    expect(bar).toContain("import { createThemeAnswer } from '../lib/themeAnswer'")
    expect(bar).toContain('const answer = createThemeAnswer<boolean>()')
    expect(bar).toContain('window.api.windowMaximized(), false,')
    expect(bar).toContain('if (accepted !== null) setMaximized(accepted)')
    expect(bar).toContain('answer.observe()')
    expect(bar).toContain('answer.dispose()')
  })
})

describe('the third page walk reads two batches ahead', () => {
  const host = () => {
    const claimed = new Set<number>()
    const published: Record<number, number[]>[] = []
    let dead = false
    return {
      claimed,
      published,
      api: {
        isDead: () => dead,
        isClaimed: (n: number) => claimed.has(n),
        claim: (n: number) => claimed.add(n),
        release: (n: number) => claimed.delete(n),
        publish: (b: Record<number, number[]>) => published.push(b)
      }
    }
  }

  it('reuses the ordered-lane bound of the other two walks', () => {
    expect(ORDERED_BATCH_LANES).toBe(2)
    const walk = read('src/lib/pageWalk.ts')
    expect(walk).toContain("import { consumeOrderedBatches } from './orderedBatchLanes'")
    expect(walk).toContain('await consumeOrderedBatches<number[], ClaimedPage<T>>(')
    expect(walk).toContain('() => !host.isDead(),')
  })

  it('a third batch waits for a free lane while the first two are in flight', async () => {
    const h = host()
    const starts: number[] = []
    const d = deferred<number[]>()
    const p = createPageWalk<number>(h.api).walk(PAGE_BATCH_SIZE * 3, (n) => {
      starts.push(n)
      return n === 1 ? d.promise : Promise.resolve([n])
    })
    // Two lanes of read-ahead: the third batch has not claimed a page yet.
    expect(starts.length).toBeLessThanOrEqual(PAGE_BATCH_SIZE * 2)
    expect(starts).not.toContain(PAGE_BATCH_SIZE * 2 + 1)
    expect(h.published).toHaveLength(0)
    d.resolve([1])
    await p
    expect(h.published).toHaveLength(3)
    expect(Object.keys(h.published[0])[0]).toBe('1')
    expect(Object.keys(h.published[2])[0]).toBe(String(PAGE_BATCH_SIZE * 2 + 1))
    expect(h.claimed.size).toBe(0)
  })

  it('an early batch does not publish before its turn', async () => {
    const h = host()
    const d = deferred<number[]>()
    const p = createPageWalk<number>(h.api).walk(PAGE_BATCH_SIZE * 2, (n) => {
      if (n === PAGE_BATCH_SIZE + 1) return Promise.resolve([n])
      return n === 1 ? d.promise : Promise.resolve([n])
    })
    await Promise.resolve()
    expect(h.published).toHaveLength(0)
    d.resolve([1])
    await p
    expect(h.published).toHaveLength(2)
    expect(Object.keys(h.published[0])).toHaveLength(PAGE_BATCH_SIZE)
    expect(Object.keys(h.published[1])).toHaveLength(PAGE_BATCH_SIZE)
  })
})

describe('the wiring, the dictionary, the stylesheet and the handoff', () => {
  it('the start-up marks invoke has one clock and one call site', () => {
    expect(STARTUP_MARKS_ANSWER_MS).toBe(210000)
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain("import { startupMarksAnswer } from '../startupMarksAnswer'")
    expect(hook).toContain('startupMarksAnswer(() => window.api.syncAnnotationsAtStart())')
    expect(hook).toContain('ignoreFailure(FAILURE.startupAnnotationSync')
    expect((hook.match(/syncAnnotationsAtStart\(/g) ?? []).length).toBe(1)
    expect(read('src/lib/startupMarksAnswer.ts')).toContain('() => unresponsiveIpcError(ms)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/startupMarksAnswer.ts"')
    expect(read('src/lib/timing.ts')).toContain('export const STARTUP_MARKS_ANSWER_MS')
  })

  it('the three local filter boxes now call paneFilterAtCap', () => {
    expect(paneFilterAtCap('x'.repeat(PANE_FILTER_CAP))).toBe(true)
    expect(paneFilterAtCap('x'.repeat(PANE_FILTER_CAP - 1))).toBe(false)
    const sites: [string, string, string][] = [
      ['src/components/FolderTree.tsx', 'folder-filter-cap-hint', 't'],
      ['src/components/NotesView.tsx', 'notes-filter-cap-hint', 'tr'],
      ['src/components/TrashView.tsx', 'trash-filter-cap-hint', 't']
    ]
    for (const [file, id, tr] of sites) {
      const src = read(file)
      expect(src).toContain('paneFilterAtCap')
      expect(src).toContain('inputCapMessage')
      expect(src).toContain(`const capMessage =`)
      expect(src).toContain(`aria-describedby={atCap ? '${id}' : undefined}`)
      expect(src).toContain(`id="${id}"`)
      expect(src).toContain('className="cap-hint search-cap-hint"')
      expect(src).toContain('role="status"')
      expect(src).toContain(`{${tr}('已达上限')}`)
      expect(src).toContain(`<span className="sr-only">{capMessage}</span>`)
    }
  })

  it('the dictionary names the new words in both languages', () => {
    const en = makeTranslator('en')
    const keys = new Set(translatedKeys())
    for (const key of [
      '筛选词', '复制文献编号', '复制文献编号失败',
      '把这篇文献的编号复制到剪贴板', '把这个 PDF 的完整路径复制到剪贴板'
    ]) {
      expect(keys.has(key)).toBe(true)
      expect(en(key)).not.toBe(key)
    }
    expect(en('筛选词')).toBe('Filter term')
    expect(en('复制文献编号')).toBe('Copy paper ID')
    expect(en('复制文献编号失败')).toBe('Copy paper ID failed')
  })

  it('the last three clipped status lines keep the whole sentence', () => {
    expect(read('src/components/NotesView.tsx')).toContain('className="pane-head-stat" title={headStat} role="status"')
    const added = read('src/components/AddByIdView.tsx')
    expect(added).toContain("title={t('已选 {n} 条', { n: picked.length })}")
    expect(added).toContain("title={t('还剩 {n} 条没查', { n: remaining })}")
  })

  it('the ID and path have bounded one-click copy', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('() => window.api.copyText(doc.id)')
    expect(panel).toContain('() => window.api.copyText(doc.localPdf!)')
    expect(panel).toContain("'复制文献编号失败'")
    expect(panel).toContain("'复制文件路径失败'")
    expect(panel).toContain("title={t('把这篇文献的编号复制到剪贴板')}")
    expect(panel).toContain("title={t('把这个 PDF 的完整路径复制到剪贴板')}")
    expect((panel.match(/runBoundAcknowledgedAction\(/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })

  it('the thirtieth coarse pass grows only answer areas and small commands', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'), css.indexOf('@media (max-width: 620px)'))
    expect(coarse).toContain('Thirtieth pass')
    expect(coarse.indexOf('Thirtieth pass')).toBeGreaterThan(coarse.indexOf('Twenty-ninth pass'))
    const code = codeOnly(coarse).slice(codeOnly(coarse).indexOf('.search-wrap > .search {'))
    expect(code).toContain('.pdf-link::before {')
    expect(code).toContain('inset: -16px -8px;')
    expect(code).toContain('.technical-details .mini-btn {')
    expect(code).toContain('min-height: 44px;')
    expect(code).not.toContain('min-width')
  })

  it('the handoff names the new rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('第三条页遍历的批间等待也走小泳道')
    expect(handoff).toContain('窗口最大化的一次性读不再盖掉更新的推送')
    expect(handoff).toContain('启动标注同步的最后一条无上限通道')
    expect(handoff).toContain('三个本地筛选框也有上限说明')
    expect(handoff).toContain('文献编号与本地路径各有一键复制')
    expect(handoff).toContain('第三十批 coarse 触控')
  })
})
