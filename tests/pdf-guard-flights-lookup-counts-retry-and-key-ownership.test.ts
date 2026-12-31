/**
 * This round's surfaces: one rebuild of the PDF guard's normalised path set
 * per snapshot, a count answer that stays retryable when the candidate list
 * is cached, the narrow text-field guard that lets a button answer the key it
 * advertises, the modal boundary repeated on the capture-phase find handler,
 * and the last few machine-readable names, notations and pressed-state
 * contrasts.
 *
 * The pure rules are driven with deferred promises and fake focus targets so
 * the asserts are about work starts, answers and key ownership rather than a
 * line existing in a file. The rest are source-level wiring guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createIdentityAnswerFlights } from '../shared/pdfGuardFlights'
import {
  createLookupCountsAnswers,
  LOOKUP_COUNTS_ANSWER_LIMIT
} from '../shared/lookupCountsAnswer'
import { LOOKUP_ANSWER_CACHE_LIMIT } from '../shared/lookupFlights'
import { isTypingFocus, modalOwnsKeys } from '../src/lib/keyboardScope'
import { paneAccessibleKeys } from '../src/lib/readerKeyNavigation'
import { SHORTCUTS } from '../src/lib/shortcutHelp'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('one normalised path set per library snapshot', () => {
  it('a burst of range requests shares exactly one build', async () => {
    const flights = createIdentityAnswerFlights<ReadonlySet<string>>()
    const lib = { docs: [] }
    const gate = deferred<ReadonlySet<string>>()
    let builds = 0
    const build = () => {
      builds++
      return gate.promise
    }
    const first = flights.answer(lib, build)
    const second = flights.answer(lib, build)
    const third = flights.answer(lib, build)
    expect(first).toBe(second)
    expect(second).toBe(third)
    expect(builds).toBe(1)
    expect(flights.pending()).toBe(1)
    gate.resolve(new Set(['a.pdf']))
    await expect(first).resolves.toEqual(new Set(['a.pdf']))
    // No answer cache: the identity cache owns the quiet case. A fourth
    // request after the flight has retired builds from the same snapshot if
    // the caller still missed, but must never serve a stale promise.
    expect(flights.pending()).toBe(0)
    expect(await flights.answer(lib, () => new Set(['b.pdf']))).toEqual(new Set(['b.pdf']))
  })

  it('a newer snapshot never receives the older snapshot answer', () => {
    const flights = createIdentityAnswerFlights<string>()
    const older = { docs: [] }
    const newer = { docs: [{ id: 1 }] }
    const first = flights.answer(older, () => 'old')
    const second = flights.answer(newer, () => 'new')
    expect(first).not.toBe(second)
    expect(flights.pending()).toBe(1)
    return Promise.all([first, second]).then(([a, b]) => {
      expect(a).toBe('old')
      expect(b).toBe('new')
    })
  })

  it('a refused build releases the flight so the next request can retry', async () => {
    const flights = createIdentityAnswerFlights<string>()
    const lib = {}
    const failed = flights.answer(lib, () => { throw new Error('unreadable') })
    await expect(failed).rejects.toThrow('unreadable')
    expect(flights.pending()).toBe(0)
    await expect(flights.answer(lib, () => 'ok')).resolves.toBe('ok')
  })
})

describe('the count answer stays reachable on a cached candidate list', () => {
  it('touch and eviction follow the same delete-and-reinsert rule', () => {
    const answers = createLookupCountsAnswers<{ docId: string }>(3)
    for (const docId of ['a', 'b', 'c']) answers.remember(docId, { docId })
    expect(answers.for('a')).toEqual({ docId: 'a' })
    answers.remember('d', { docId: 'd' })
    expect(answers.for('b')).toBeNull()
    expect(answers.for('a')).toEqual({ docId: 'a' })
    expect(answers.size()).toBe(3)
    answers.remember('a', { docId: 'a2' })
    expect(answers.for('a')).toEqual({ docId: 'a2' })
    expect(answers.size()).toBe(3)
  })

  it('a zero cap keeps nothing and the default outlives the candidate LRU', () => {
    const none = createLookupCountsAnswers<string>(0)
    none.remember('a', 'x')
    expect(none.for('a')).toBeNull()
    expect(none.size()).toBe(0)
    expect(LOOKUP_COUNTS_ANSWER_LIMIT).toBeGreaterThan(LOOKUP_ANSWER_CACHE_LIMIT)
  })

  it('the same rows are offered again with their original timestamp', () => {
    const answers = createLookupCountsAnswers<{ entries: Array<{ fetchedAt: string }> }>()
    const rows = [{ fetchedAt: '2026-12-23T00:00:00.000Z' }]
    answers.remember('key', { entries: rows })
    expect(answers.for('key')?.entries).toBe(rows)
    expect(answers.for('key')?.entries[0]?.fetchedAt).toBe(rows[0]!.fetchedAt)
  })
})

describe('a control answers only the keys it really owns', () => {
  it('a text field keeps its own undo, a button or menu item does not', () => {
    expect(isTypingFocus({ tagName: 'INPUT' })).toBe(true)
    expect(isTypingFocus({ tagName: 'textarea' })).toBe(true)
    expect(isTypingFocus({ tagName: 'SELECT' })).toBe(true)
    expect(isTypingFocus({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    for (const tag of ['BUTTON', 'A', 'DIV', 'SPAN']) {
      expect(isTypingFocus({ tagName: tag })).toBe(false)
    }
    expect(isTypingFocus(null)).toBe(false)
    expect(isTypingFocus({ tagName: 'DIV', closest: () => ({}) })).toBe(false)
  })

  it('the modal boundary is structural and covers the capture phase', () => {
    expect(modalOwnsKeys({ querySelector: () => ({}) })).toBe(true)
    expect(modalOwnsKeys({ querySelector: () => null })).toBe(false)
    expect(modalOwnsKeys(null)).toBe(false)
    expect(read('src/lib/hooks/usePdfFind.ts')).toContain('if (modalOwnsKeys(document)) return')
    expect(read('src/lib/hooks/useWindowShortcuts.ts')).toContain('if (isTypingFocus(e.target)) return')
  })

  it('the continuous column stops announcing arrows it lets the browser scroll', () => {
    expect(paneAccessibleKeys(false))
      .toBe('PageUp PageDown Space Shift+Space ArrowLeft ArrowRight ArrowUp ArrowDown Home End')
    expect(paneAccessibleKeys(true)).toBe('PageUp PageDown Space Shift+Space Home End')
    expect(read('src/components/PdfViewer.tsx'))
      .toContain('aria-keyshortcuts={paneAccessibleKeys(continuous)}')
  })

  it('the sheet names the ASCII key and the control Escape activates names it', () => {
    expect(SHORTCUTS.map(([key]) => key)).toContain('Ctrl / ⌘ + = / -')
    expect(SHORTCUTS.map(([key]) => key).join(' ')).not.toContain('−')
    expect(read('src/components/Toolbar.tsx')).not.toContain('aria-keyshortcuts="Escape"')
    expect(readAppSource(read))
      .toContain('className="pane-head-btn" aria-keyshortcuts="Escape"')
  })
})

describe('the wiring lands where the cost or the promise is paid', () => {
  it('the PDF guard rebuild and the count retry are both connected', () => {
    const index = read('electron/main/index.ts')
    expect(index).toContain("import { createIdentityAnswerFlights } from '../../shared/pdfGuardFlights'")
    expect(index).toContain('return knownPdfFlights.answer(lib, () => {')
    expect(index).toContain('knownPdfs = { lib, allowed: keys }')
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("import { createLookupCountsAnswers } from '../../../shared/lookupCountsAnswer'")
    expect(docs).toContain('const lookupCounts = createLookupCountsAnswers<CountsAnswer>()')
    expect(docs).toContain('await publishLookupCounts(lookupCounts.for(key))')
    expect(docs).toContain('lookupCounts.remember(key, { docId, entries: answers })')
    expect(docs).not.toContain('if (cached) return cached')
    expect((docs.match(/safeSend\(/g) ?? [])).toHaveLength(1)
    expect(read('electron/main/smoke.ts'))
      .toContain('await publishLookupCounts(lookupCounts.for(key))')
  })

  it('one vocabulary for the authorization file and one notation for its keys', () => {
    expect(makeTranslator('en')('导入授权文件后再下载'))
      .toBe('Import the authorization file, then download')
    expect(read('electron/main/ipc/system.ts'))
      .toContain("filters: [{ name: 'Authorization file (JSON)', extensions: ['json'] }]")
    expect(read('src/lib/i18n.ts')).toContain("'当前 {size}px；与 Ctrl+- 相同': 'Current {size}px; same as Ctrl+-'")
  })

  it('the pressed source link clears the text contrast floor in both themes', () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    const themes = [css.slice(0, split), css.slice(split)]
    const token = (part: string, name: string): string => {
      const m = part.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
      if (!m) throw new Error('missing ' + name)
      return m[1]!
    }
    const luminance = (hex: string): number => {
      const h = hex.replace('#', '')
      const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      const [r, g, b] = rgb.map((v) =>
        v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      )
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const ratio = (a: string, b: string): number => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (hi! + 0.05) / (lo! + 0.05)
    }
    const details = read('src/styles/details.css')
    expect(details).toContain('.source-link:active .source-link-kind,')
    for (const theme of themes) {
      expect(ratio(token(theme, 'fg'), token(theme, 'btn-active'))).toBeGreaterThanOrEqual(4.5)
      expect(ratio(token(theme, 'fg-dim'), token(theme, 'btn-active'))).toBeLessThan(4.5)
    }
  })
})
