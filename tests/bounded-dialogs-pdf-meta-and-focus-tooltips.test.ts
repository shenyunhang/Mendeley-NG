/**
 * Three boundaries the last pass left open, each with a pure rule underneath.
 *
 * - The last handful of `window.api.*` invokes had no ceiling. A native
 *   picker, the shared `config:set` door and four folder commands all hold
 *   the global action guard or a busy button; a lost channel used to lock
 *   them for the whole session with no failure line. `userDialogAnswer` and
 *   `writeConfig` make the two remaining deadlines named, injected rules.
 * - `pdfmeta.ts` dropped its pdf.js loading task, awaited two pages in
 *   series and had no deadline inside the three-lane import pool.
 *   `pdfMetaIds.ts` gives the scan one bounded, parallel, one-destroy life.
 * - Native `title` tooltips have a long-press answer for touch but none for
 *   the keyboard. `tooltipFocusTarget` anchors the same bubble on
 *   `:focus-visible`, and `tooltipBox` still clamps it to the window.
 *
 * Clocks, openers and geometry are injected so the event grids are checked
 * without a worker, a dialog or fifteen seconds of real time. The rest are
 * source-level guards for the wiring, the whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { userDialogAnswer } from '../src/lib/dialogAnswer'
import { realTimeoutClock, type TimeoutClock } from '../shared/clocks'
import { classifyActionFailure } from '../src/lib/actionFailure'
import {
  IPC_CLOUD_ACTION_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS,
  PDF_META_SCAN_TIMEOUT_MS,
  USER_DIALOG_TIMEOUT_MS
} from '../src/lib/timing'
import { configAnswer } from '../src/lib/configAnswer'
import {
  PDF_META_PAGE_LIMIT,
  pdfIdsFromText,
  pdfMetaPages,
  pdfTextLine,
  readPdfIds,
  type PdfMetaDocument,
  type PdfMetaTask
} from '../src/lib/pdfMetaIds'
import { tooltipBox, tooltipFocusTarget } from '../src/lib/tooltipPress'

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

/** A clock whose timers only fire when the test says so. */
const fakeClock = () => {
  type Job = { at: number; fn: () => void }
  let now = 0
  let id = 0
  let sets = 0
  const jobs = new Map<number, Job>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      sets++
      const key = ++id
      jobs.set(key, { at: now + ms, fn })
      return key
    },
    clear: (h) => jobs.delete(h as number),
    now: () => now
  }
  return {
    clock,
    advance: (ms: number) => {
      now += ms
      for (const [key, job] of [...jobs]) {
        if (job.at > now) continue
        jobs.delete(key)
        job.fn()
      }
    },
    sets: () => sets,
    pending: () => jobs.size
  }
}

/** A controllable promise, for invokes that answer late or never. */
const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('a native picker has a long, neutral ceiling', () => {
  it('is long enough for a human and not borrowed from a status read', () => {
    expect(USER_DIALOG_TIMEOUT_MS).toBe(600000)
    expect(USER_DIALOG_TIMEOUT_MS).toBeGreaterThan(IPC_STATUS_TIMEOUT_MS * 10)
    expect(USER_DIALOG_TIMEOUT_MS).toBeGreaterThan(IPC_CLOUD_ACTION_TIMEOUT_MS)
    expect(PDF_META_SCAN_TIMEOUT_MS).toBeGreaterThan(IPC_STATUS_TIMEOUT_MS)
    expect(PDF_META_SCAN_TIMEOUT_MS).toBeLessThan(USER_DIALOG_TIMEOUT_MS)
  })

  it('answers before the deadline, clears its timer and keeps the value', async () => {
    const c = fakeClock()
    const d = deferred<string>()
    const answer = userDialogAnswer(d.promise, c.clock)
    d.resolve('D:/papers')
    expect(await answer).toBe('D:/papers')
    expect(c.pending()).toBe(0)
    expect(c.sets()).toBe(1)
    c.advance(USER_DIALOG_TIMEOUT_MS)
    expect(await answer).toBe('D:/papers')
  })

  it('turns a channel that never answers into a neutral failure', async () => {
    const c = fakeClock()
    const d = deferred<string>()
    const answer = userDialogAnswer(d.promise, c.clock)
    c.advance(USER_DIALOG_TIMEOUT_MS - 1)
    expect(c.pending()).toBe(1)
    c.advance(1)
    await expect(answer).rejects.toThrow('IPC 未在 600000 ms 内答复')
    expect(c.pending()).toBe(0)
    // No ASCII timeout marker: there is no network call in a native picker,
    // so the action must not tell the reader to check the connection.
    const error = await answer.catch((e: unknown) => e)
    expect(classifyActionFailure(error)).toBe('other')
  })

  it('a late answer cannot override the deadline or become unhandled', async () => {
    const c = fakeClock()
    const d = deferred<string>()
    const answer = userDialogAnswer(d.promise, c.clock)
    c.advance(USER_DIALOG_TIMEOUT_MS)
    await expect(answer).rejects.toBeDefined()
    d.resolve('D:/late')
    await Promise.resolve()
    expect(await answer.catch(() => 'deadline')).toBe('deadline')
  })

  it('a real rejection passes through unchanged', async () => {
    const c = fakeClock()
    const d = deferred<string>()
    const answer = userDialogAnswer(d.promise, c.clock)
    d.reject(new Error('ENOENT'))
    await expect(answer).rejects.toThrow('ENOENT')
    expect(c.pending()).toBe(0)
  })
})

describe('the one config write door has the short local ceiling', () => {
  it('a write that answers before the deadline lands and clears its timer', async () => {
    const c = fakeClock()
    const d = deferred<{ fontSize: number }>()
    const answer = configAnswer(d.promise, c.clock)
    d.resolve({ fontSize: 16 })
    await expect(answer).resolves.toEqual({ fontSize: 16 })
    expect(c.pending()).toBe(0)
    expect(c.sets()).toBe(1)
  })

  it('a lost channel rejects with the neutral local error', async () => {
    const c = fakeClock()
    const d = deferred<{ fontSize: number }>()
    const answer = configAnswer(d.promise, c.clock)
    c.advance(IPC_STATUS_TIMEOUT_MS - 1)
    expect(c.pending()).toBe(1)
    c.advance(1)
    await expect(answer).rejects.toThrow('IPC 未在 8000 ms 内答复')
    const error = await answer.catch((e: unknown) => e)
    expect(classifyActionFailure(error)).toBe('other')
    expect(c.pending()).toBe(0)
  })

  it('a real rejection passes through to the reporter unchanged', async () => {
    const c = fakeClock()
    const d = deferred<{ fontSize: number }>()
    const answer = configAnswer(d.promise, c.clock)
    d.reject(new Error('EACCES'))
    const error = await answer.catch((e: unknown) => e)
    expect(classifyActionFailure(error)).toBe('file')
    expect(c.pending()).toBe(0)
  })

  it('the real clock is used where no clock is injected', () => {
    expect(realTimeoutClock.set(() => undefined, 0)).toBeDefined()
  })
})

describe('the identifier scan has one bounded, parallel, one-destroy life', () => {
  const fixture = () => {
    const doc = deferred<PdfMetaDocument>()
    const destroys: string[] = []
    const pageCalls: number[] = []
    const pageAnswers = new Map<number, ReturnType<typeof deferred<{ getTextContent: () => Promise<{ items: unknown[] }> }>>>()
    const pdf: PdfMetaDocument = {
      numPages: 2,
      getPage: (n) => {
        pageCalls.push(n)
        const d = deferred<{ getTextContent: () => Promise<{ items: unknown[] }> }>()
        pageAnswers.set(n, d)
        return d.promise
      },
      destroy: async () => { destroys.push('doc') }
    }
    const task: PdfMetaTask = {
      promise: doc.promise,
      destroy: async () => { destroys.push('task') }
    }
    return { doc, destroys, pageCalls, pageAnswers, pdf, task }
  }

  const page = (items: unknown[]) => ({ getTextContent: async () => ({ items }) })

  it('only the first two pages are asked for, including malformed counts', () => {
    expect(PDF_META_PAGE_LIMIT).toBe(2)
    const old = (n: number) => Array.from({ length: Math.max(0, Math.min(2, n)) }, (_, i) => i + 1)
    for (const n of [0, 1, 2, 3, 17]) expect(pdfMetaPages(n)).toEqual(old(n))
    expect(pdfMetaPages(2.9)).toEqual([1, 2])
    expect(pdfMetaPages(-1)).toEqual([])
    expect(pdfMetaPages(Number.NaN)).toEqual([])
    expect(pdfMetaPages(Number.POSITIVE_INFINITY)).toEqual([])
  })

  it('a text line keeps the order and tolerates non-text items', () => {
    expect(pdfTextLine([{ str: 'arXiv:' }, { str: '2412.00001' }])).toBe('arXiv: 2412.00001\n')
    expect(pdfTextLine([{}, null, 3, { str: 'ok' }])).toBe('   ok\n')
    expect(pdfTextLine([])).toBe('\n')
  })

  it('the regexes answer the same ids as the old inline block', () => {
    expect(pdfIdsFromText('see 10.1234/abc.def. and arXiv:2412.00001v2 today'))
      .toEqual({ doi: '10.1234/abc.def', arxiv: '2412.00001' })
    expect(pdfIdsFromText('no identifiers here')).toEqual({})
    expect(pdfIdsFromText('10.12345/xyz)')).toEqual({ doi: '10.12345/xyz', arxiv: undefined })
  })

  it('both pages are requested before either answer arrives', async () => {
    const f = fixture()
    const c = fakeClock()
    const reading = readPdfIds(new ArrayBuffer(4), () => f.task, c.clock)
    f.doc.resolve(f.pdf)
    await Promise.resolve()
    await Promise.resolve()
    expect(f.pageCalls).toEqual([1, 2])
    for (const n of [2, 1]) f.pageAnswers.get(n)?.resolve(page([{ str: n === 1 ? 'DOI 10.1234/a.b' : 'arXiv:2501.01234' }]))
    await expect(reading).resolves.toEqual({ doi: '10.1234/a.b', arxiv: '2501.01234' })
    expect(f.destroys).toEqual(['task'])
    expect(c.pending()).toBe(0)
  })

  for (const [name, fail] of [
    ['the loading task rejects', (f: ReturnType<typeof fixture>) => f.doc.reject(new Error('InvalidPasswordException'))],
    ['getPage rejects', (f: ReturnType<typeof fixture>) => { f.doc.resolve(f.pdf); queueMicrotask(() => f.pageAnswers.get(1)?.reject(new Error('bad page'))) }],
    ['getTextContent rejects', (f: ReturnType<typeof fixture>) => {
      f.doc.resolve(f.pdf)
      queueMicrotask(() => {
        f.pageAnswers.get(1)?.resolve({ getTextContent: async () => { throw new Error('bad text') } })
        f.pageAnswers.get(2)?.resolve(page([{ str: 'fine' }]))
      })
    }]
  ] as const) {
    it(`a failure in ${name} still destroys the task once`, async () => {
      const f = fixture()
      const c = fakeClock()
      const reading = readPdfIds(new ArrayBuffer(4), () => f.task, c.clock)
      fail(f)
      await expect(reading).resolves.toEqual({})
      expect(f.destroys).toEqual(['task'])
      expect(c.pending()).toBe(0)
    })
  }

  it('a worker that never comes up releases the import lane', async () => {
    const f = fixture()
    const c = fakeClock()
    const reading = readPdfIds(new ArrayBuffer(4), () => f.task, c.clock)
    c.advance(PDF_META_SCAN_TIMEOUT_MS - 1)
    expect(f.destroys).toEqual([])
    c.advance(1)
    await expect(reading).resolves.toEqual({})
    expect(f.destroys).toEqual(['task'])
    expect(f.pageCalls).toEqual([])
    expect(c.pending()).toBe(0)
  })

  it('a rejecting destroy is a named, swallowed cleanup failure', async () => {
    const c = fakeClock()
    const task: PdfMetaTask = {
      promise: Promise.reject(new Error('broken PDF')),
      destroy: async () => { throw new Error('worker already gone') }
    }
    await expect(readPdfIds(new ArrayBuffer(4), () => task, c.clock)).resolves.toEqual({})
    expect(c.pending()).toBe(0)
  })

  it('a one-page PDF reads one page and keeps a single destroy', async () => {
    const f = fixture()
    f.pdf.numPages = 1
    const reading = readPdfIds(new ArrayBuffer(4), () => f.task, fakeClock().clock)
    f.doc.resolve(f.pdf)
    await Promise.resolve()
    await Promise.resolve()
    f.pageAnswers.get(1)?.resolve(page([{ str: '10.1000/one' }]))
    await expect(reading).resolves.toEqual({ doi: '10.1000/one', arxiv: undefined })
    expect(f.pageCalls).toEqual([1])
    expect(f.destroys).toEqual(['task'])
  })
})

describe('a keyboard focus can read the same tooltip', () => {
  it('anchors the bubble at the bottom centre of the focused control', () => {
    expect(tooltipFocusTarget('  Ctrl+K 搜索  ', { left: 100, top: 20, width: 40, height: 26 }))
      .toEqual({ title: 'Ctrl+K 搜索', x: 120, y: 46 })
    expect(tooltipFocusTarget('   ', { left: 0, top: 0, width: 0, height: 0 })).toBeNull()
  })

  it('tooltipBox clamps a bottom-edge and a right-edge control', () => {
    const nearBottom = tooltipFocusTarget('hint', { left: 20, top: 770, width: 20, height: 26 })
    const nearRight = tooltipFocusTarget('hint', { left: 980, top: 100, width: 20, height: 26 })
    expect(nearBottom && tooltipBox(nearBottom.x, nearBottom.y, 1000, 800))
      .toEqual({ left: 8, top: 728 })
    expect(nearRight && tooltipBox(nearRight.x, nearRight.y, 1000, 800))
      .toEqual({ left: 712, top: 150 })
  })

  it('the keyboard surface is delegated, gated and cleaned up', () => {
    const src = read('src/components/TouchTooltip.tsx')
    expect(src).toContain("el.matches(':focus-visible')")
    expect(src).toContain('tooltipFocusTarget(title, el.getBoundingClientRect())')
    expect(src).toContain("document.addEventListener('focusin', onFocusIn, true)")
    expect(src).toContain("document.addEventListener('focusout', clearTip, true)")
    expect(src).toContain("document.removeEventListener('focusin', onFocusIn, true)")
    expect(src).toContain("document.removeEventListener('focusout', clearTip, true)")
    expect(src).toContain('press.invalidate()')
    expect(src).toContain('clearTip()')
    expect(read('src/lib/tooltipPress.ts')).toContain('export function tooltipFocusTarget(')
  })
})

describe('the ceilings and the scan are wired at the doors that own them', () => {
  it('every native picker uses the long ceiling', () => {
    const app = readAppSource(read)
    const viewer = read('src/components/PdfViewer.tsx')
    expect(app).toContain("import { userDialogAnswer } from '../dialogAnswer'")
    expect(app).toContain('await userDialogAnswer(window.api.pickPdfDir())')
    expect(app).not.toContain('await window.api.pickPdfDir()')
    expect(app).toContain('await userDialogAnswer(window.api.openRefFiles({')
    expect(viewer).toContain('await userDialogAnswer(window.api.importToken())')
    expect(viewer).not.toContain('await window.api.importToken()')
    expect(read('src/lib/hooks/useExport.ts'))
      .toContain('return await userDialogAnswer(window.api.saveText(name, text, kind, ext, title))')
    expect(read('src/components/Toolbar.tsx'))
      .toContain('void userDialogAnswer(window.api.importToken())')
  })

  it('the four folder commands use the cloud ceiling', () => {
    const app = readAppSource(read)
    expect(app.match(/cloudActionAnswer\(window\.api\.(?:patchFolder|deleteFolder|createFolder)/g))
      .toHaveLength(4)
    expect(app).toContain("cloudActionAnswer(window.api.patchFolder(fid, { name }), IPC_CLOUD_ACTION_TIMEOUT_MS)")
    expect(app).toContain("cloudActionAnswer(window.api.deleteFolder(fid), IPC_CLOUD_ACTION_TIMEOUT_MS)")
  })

  it('the two startup gates keep their catch and finally shapes', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('.loadReading()')
    expect(viewer).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(viewer).toContain('if (!dead) setResumeReady(true)')
    const lib = read('src/lib/hooks/useLibrary.ts')
    expect(lib).toContain('window.api.hasToken(), IPC_STATUS_TIMEOUT_MS')
    expect(lib).toContain('.catch(() => false).then((found) =>')
  })

  it('the config door owns the ceiling rather than its callers', () => {
    const src = read('src/lib/configWrite.ts')
    expect(src).toContain('configAnswer(window.api.setConfig(patch), clock)')
    expect(src).toContain('clock?: TimeoutClock')
    expect(src).toContain('reporter?.(e)')
    expect(src).toContain('return null')
    expect(read('src/lib/configAnswer.ts')).toContain('IPC_STATUS_TIMEOUT_MS,')
  })

  it('pdfmeta keeps the font options string and hands the scan to the rule', () => {
    expect(read('src/lib/pdfmeta.ts')).toContain('pdfFontOptionsFromUrl(document.baseURI)')
    expect(read('src/lib/pdfmeta.ts')).toContain('return readPdfIds(data, openPdf)')
    expect(read('src/lib/hooks/useLibraryImport.ts')).toContain('const ids = await extractIds(buf)')
  })

  it('the three new pure rules are in the node whitelist', () => {
    const cfg = read('tsconfig.node.json')
    expect(cfg).toContain('"src/lib/configAnswer.ts"')
    expect(cfg).toContain('"src/lib/dialogAnswer.ts"')
    expect(cfg).toContain('"src/lib/pdfMetaIds.ts"')
    expect(cfg).toContain('"shared/**/*.ts"')
  })

  it('the handoff records the three boundaries', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('userDialogAnswer')
    expect(handoff).toContain('readPdfIds')
    expect(handoff).toContain('tooltipFocusTarget')
  })
})
