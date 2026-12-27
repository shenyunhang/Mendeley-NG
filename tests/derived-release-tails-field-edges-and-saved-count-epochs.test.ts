/**
 * A tenth pass over answers that outlive their press: derived release arms,
 * the last four two-arm chains with no owner, three input edges that fell
 * below the field token, the fifth coarse clear button's missing reservation,
 * the star tokens on washed rows, and the per-row string key behind the
 * saved-search counter. Value-for-value answers first, then source-string
 * guards at the wiring points. No browser, no Electron window, no real
 * library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  FAILURE,
  failureCounts,
  ignoreFailure,
  resetFailureCounts
} from '../shared/failures'
import { isActivationKey } from '../src/lib/keyboardScope'
import {
  countSavedSearches,
  createSavedCountCounter,
  type CountsInput
} from '../src/lib/savedCounts'
import { createHayCache } from '../src/lib/haystacks'
import type { Doc, SavedSearch } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** WCAG 2.x relative luminance and contrast from two hex colours. */
const luminance = (hex: string): number => {
  const channel = (at: number): number => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('the four new named tails are distinct, countable and quiet', () => {
  it('names each release and derived answer without the collected word', () => {
    expect(FAILURE.copyReceiptTail).toBe('the tail of a copy receipt has no owner')
    expect(FAILURE.redirectCopyTail).toBe('the tail of the redirect URL copy has no owner')
    expect(FAILURE.annotationSyncTail)
      .toBe('the tail of an annotation sync flag release has no owner')
    expect(FAILURE.settledAnswerTail).toBe('the tail of a two-arm derived answer has no owner')
    const reasons = Object.values(FAILURE)
    expect(new Set(reasons).size).toBe(reasons.length)
    for (const reason of reasons) expect(reason.toLowerCase()).not.toContain('error')
  })

  it('counts an ignored tail separately and starts from an empty snapshot', () => {
    resetFailureCounts()
    ignoreFailure(FAILURE.copyReceiptTail, new Error('reporter threw'))
    ignoreFailure(FAILURE.settledAnswerTail, new Error('render threw'))
    expect(failureCounts()).toEqual({
      [FAILURE.copyReceiptTail]: { ignored: 1, reported: 0 },
      [FAILURE.settledAnswerTail]: { ignored: 1, reported: 0 }
    })
    resetFailureCounts()
    expect(failureCounts()).toEqual({})
  })
})

describe('release arms own their derived answers', () => {
  it('the copy button releases busy in finally, then names the tail', () => {
    const src = read('src/components/CopyValueButton.tsx')
    const arm = src.slice(src.indexOf('void runBoundAcknowledgedAction('), src.indexOf('const title ='))
    expect(src.indexOf('import { ignoreFailure, FAILURE }'))
      .toBeLessThan(src.indexOf('void runBoundAcknowledgedAction('))
    expect(arm).toContain('}).finally(() => {')
    expect(arm).toContain('if (alive.current) setBusy(false)')
    expect(arm).toContain('ignoreFailure(FAILURE.copyReceiptTail, e)')
    expect(arm.indexOf('setBusy(false)')).toBeGreaterThan(arm.indexOf('}).finally(() => {'))
    expect(arm.indexOf('ignoreFailure(FAILURE.copyReceiptTail, e)'))
      .toBeGreaterThan(arm.indexOf('setBusy(false)'))
    // The only reset used to live in the success arm; a throwing reporter
    // skipped it entirely.
    expect(arm.indexOf('setBusy(false)')).toBeGreaterThan(arm.indexOf('.then((ok) => {'))
    expect(arm).toContain('.then((ok) => {')
    expect(arm).toContain('RECEIPT_MS')
    expect(src).toContain('aria-busy={busy || undefined}')
  })

  it('the redirect copy keeps its finally guard and gains a tail', () => {
    const src = read('src/components/SetupGuide.tsx')
    const arm = src.slice(src.indexOf('void runBoundAcknowledgedAction('), src.indexOf('{OAUTH_REDIRECT}'))
    expect(arm).toContain('.finally(() => { copyingRef.current = false })')
    expect(arm).toContain('ignoreFailure(FAILURE.redirectCopyTail, e)')
    expect(arm.indexOf('.finally(() => { copyingRef.current = false })'))
      .toBeLessThan(arm.indexOf('ignoreFailure(FAILURE.redirectCopyTail, e)'))
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../shared/failures'")
  })

  it('the annotation sync flag release has a second, owned chain', () => {
    const src = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(src).toContain('void run.finally(() => { syncHeld.current = false })')
    expect(src).toContain('ignoreFailure(FAILURE.annotationSyncTail, e)')
    expect(src.indexOf('void run.finally('))
      .toBeLessThan(src.indexOf('ignoreFailure(FAILURE.annotationSyncTail, e)'))
    expect(src.indexOf('ignoreFailure(FAILURE.annotationSyncTail, e)'))
      .toBeLessThan(src.indexOf('const saved = await deadline.race(run)'))
    expect(src).toContain('import { ignoreFailure, reportFailure, FAILURE }')
  })

  it('the reading-position hydrate owns the finally it returns', () => {
    const src = read('src/components/PdfViewer.tsx')
    const block = src.slice(src.indexOf('void raceWithTimeout('), src.indexOf('const currentDocId'))
    const arm = block.slice(block.indexOf('.finally(() => {'))
    expect(arm).toContain('if (!dead) setResumeReady(true)')
    expect(arm).toContain('ignoreFailure(FAILURE.readingPositionReadOptional, e)')
    expect(arm.indexOf('if (!dead) setResumeReady(true)'))
      .toBeLessThan(arm.indexOf('ignoreFailure(FAILURE.readingPositionReadOptional, e)'))
    expect((block.match(/ignoreFailure\(FAILURE\.readingPositionReadOptional, e\)/g) ?? []))
      .toHaveLength(2)
  })

  it('the last four two-arm chains each end at one named tail', () => {
    const sites: [string, string][] = [
      ['src/lib/documentScope.ts', 'void load(docId).then('],
      ['src/lib/latestSearch.ts', 'void run(question).then('],
      ['src/lib/lazyPages.ts', 'void load(page).then('],
      ['src/lib/hooks/useContinuousPages.ts', 'paintPage(n, s, g).then(']
    ]
    for (const [file, marker] of sites) {
      const src = read(file)
      expect(src, file).toContain(marker)
      expect(src, file).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
      expect(src.indexOf(marker), file)
        .toBeLessThan(src.indexOf('ignoreFailure(FAILURE.settledAnswerTail, e)'))
      expect(src, file).toContain("shared/failures'")
    }
  })
})

interface Row { id: string; title: string; starred: boolean; folder_uuids?: string[] | null }

const rows: Row[] = [
  { id: 'a', title: 'fusion mamba', starred: true },
  { id: 'b', title: 'state space models', starred: false },
  { id: 'c', title: 'quokka habitats', starred: false, folder_uuids: ['f1'] }
]
const searchesA = [
  { id: 's1', name: 'star', query: '', starred: true, filters: ['star'] },
  { id: 's2', name: 'fusion', query: 'fusion mamba', starred: false, filters: [] }
] as unknown as SavedSearch[]
const searchesB = searchesA.map((s) => s.id === 's2'
  ? { ...s, query: 'state space' } : s) as unknown as SavedSearch[]

const fixture = (cache: ReturnType<typeof createHayCache>, docs: Row[], saved: SavedSearch[]) => {
  const subtree = new Map([['f1', ['f1', 'f1a']]])
  const testFor = (key: string) => key === 'star' ? (d: Row) => !!d.starred : undefined
  const derived = cache.build(docs as unknown as Doc[], 'all', () => undefined)
  const input: CountsInput<Row> = {
    docs, saved, subtree, testFor,
    haystack: derived.haystack,
    foldedHay: derived.foldedHay,
    corpusWords: derived.corpusWords,
    compactFoldedHay: derived.compactFoldedHay
  }
  return {
    input,
    cached: {
      ...input,
      corpusVersion: derived.corpusVersion,
      versionFor: (d: Row) => cache.formsFor(d as unknown as Doc, 'all').version
    }
  }
}

describe('the numeric shape epoch keeps every saved-search answer', () => {
  it('matches the reference walk across A -> B -> A and a row edit', () => {
    const counter = createSavedCountCounter()
    const cache = createHayCache()
    let docs = rows
    const check = (saved: SavedSearch[]) => {
      const { input, cached } = fixture(cache, docs, saved)
      expect([...counter.counts(cached)].sort())
        .toEqual([...countSavedSearches(input)].sort())
    }
    check(searchesA)
    check(searchesB)
    check(searchesA) // the shape text returns to A but the epoch must not
    docs = docs.map((d) => d.id === 'b' ? { ...d, starred: true } : d)
    check(searchesA)
    docs = [...docs, { id: 'd', title: 'fusion mamba revisited', starred: true }]
    check(searchesB)
  })

  it('hands back the same Map when no badge moved', () => {
    const counter = createSavedCountCounter()
    const cache = createHayCache()
    const first = fixture(cache, rows, searchesA)
    const answer = counter.counts(first.cached)
    const warm = fixture(cache, rows, searchesA)
    expect(counter.counts(warm.cached)).toBe(answer)
  })

  it('stores numbers, not one corpus-wide string per row', () => {
    const src = read('src/lib/savedCounts.ts')
    expect(src).toContain('shapeVersion: number')
    expect(src).toContain('rowVersion: number')
    expect(src).toContain('let shapeVersion = 0')
    expect(src).toContain('shapeVersion++')
    expect(src).toContain('const rowVersion = input.versionFor(d)')
    expect(src).toContain('hit.shapeVersion !== shapeVersion || hit.rowVersion !== rowVersion')
    expect(src).toContain('hit = { shapeVersion, rowVersion, answers }')
    expect(src).not.toContain('docKey')
  })
})

describe('the four field edges and the washed row keep their tokens', () => {
  it('the field token clears 3:1 where --border does not', () => {
    const dark = { border: '#33455a', field: '#547295', fill: '#1a2531', hover: '#2a3d51', fg: '#e8e8e8', accentText: '#7cc7f5' }
    const light = { border: '#c3d4e8', field: '#5c8ac0', fill: '#e4edf8', hover: '#d5e6f8', fg: '#222222', accentText: '#175f9e' }
    for (const theme of [dark, light]) {
      expect(contrast(theme.border, theme.fill)).toBeLessThan(3)
      expect(contrast(theme.field, theme.fill)).toBeGreaterThanOrEqual(3)
      // The row's re-pointed --fg-dim and --accent-text clear 3:1 on the
      // pressed surface, so both the hollow and the filled star keep their
      // status image while the existing dot rule already uses --fg-dim.
      expect(contrast(theme.fg, theme.hover)).toBeGreaterThanOrEqual(3)
      expect(contrast(theme.accentText, theme.hover)).toBeGreaterThanOrEqual(3)
    }
    // Dark pressed row: the resting hollow-star token falls below 3:1.
    expect(contrast('#6a8299', dark.hover)).toBeLessThan(3)
    // Light pressed row: the filled star was near the edge and moves up.
    expect(contrast('#1683bf', light.hover)).toBeLessThan(contrast(light.accentText, light.hover))
    const base = read('src/styles/base.css')
    expect(base).toContain('--field-border: #547295')
    expect(base).toContain('--field-border: #5c8ac0')
    expect(base).toContain('--fg: #e8e8e8')
    expect(base).toContain('--star-off: #6a8299')
    expect(base).toContain('border: 1px solid var(--field-border)')
  })

  it('the scope select, credential fields and progress track use that token', () => {
    const layout = read('src/styles/layout.css')
    const scope = layout.slice(layout.indexOf('.search-wrap > .scope-select {'), layout.indexOf('.search-wrap > .scope-select:focus'))
    expect(scope).toContain('border: 1px solid var(--field-border)')
    expect(scope).not.toContain('var(--border);')
    expect(layout).toContain('.search-wrap > .scope-select:focus {')
    const first = read('src/styles/first-run.css')
    const setup = first.slice(first.indexOf('.setup-id {'), first.indexOf('.setup-id:focus'))
    expect(setup).toContain('border: 1px solid var(--field-border)')
    const results = read('src/styles/results.css')
    const progress = results.slice(results.indexOf('.refs-progress {'), results.indexOf('.refs-progress::-webkit-progress-bar'))
    expect(progress).toContain('border: 1px solid var(--field-border)')
  })

  it('the washed row re-points both star tokens, like the dot rule', () => {
    const overlays = read('src/styles/overlays.css')
    const rowRule = overlays.slice(overlays.indexOf('.row.sel,')).split('}')[0]
    expect(rowRule).toContain('.row.multi,')
    expect(rowRule).toContain('.row:active {')
    expect(rowRule).toContain('--fg-dim: var(--fg)')
    expect(rowRule).toContain('--star-off: var(--fg-dim)')
    expect(rowRule).toContain('--star-on: var(--accent-text)')
    const table = read('src/styles/table.css')
    expect(table).toContain('.row.sel .pdf-dot.no-pdf,')
    expect(table).toContain('background: var(--fg-dim)')
  })

  it('the fifth coarse clear button reserves its 47px on the filter', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const reserve = coarse.slice(coarse.indexOf('/* The × becomes a 44px square'), coarse.indexOf('/* Eight controls'))
    expect(reserve).toMatch(/\.search-wrap > \.search\.has-clear \{\s*padding-right: 48px;/)
    expect(reserve).toMatch(/\.pane-search input \{\s*padding-right: 48px;/)
    expect(reserve).toMatch(/\.notes-filter input \{\s*padding-right: 48px;/)
    expect(reserve).toMatch(/\.notes-filter \.search-cap-hint \{\s*margin-right: 48px;/)
    expect(coarse).toContain('min-height: 44px')
    const overlays = read('src/styles/overlays.css')
    const filter = overlays.slice(overlays.indexOf('.notes-filter input {'), overlays.indexOf('.notes-list {'))
    expect(filter).toContain('padding-right: 30px')
    const layout = read('src/styles/layout.css')
    expect(layout).toContain('margin-right: 26px')
  })
})

describe('one activation rule for the sortable header', () => {
  it('rejects a held key on the columnheader itself', () => {
    const header = { key: 'Enter', repeat: true, target: 1, currentTarget: 1 }
    expect(isActivationKey(header)).toBe(false)
    expect(isActivationKey({ ...header, repeat: false })).toBe(true)
    expect(isActivationKey({ ...header, repeat: false, currentTarget: 2 })).toBe(false)
    expect(isActivationKey({ ...header, repeat: false, key: 'a' })).toBe(false)
  })

  it('the header delegates both checks to the shared rule', () => {
    const src = read('src/components/DocTable.tsx')
    const head = src.slice(src.indexOf('aria-keyshortcuts={c.sort ?'), src.indexOf('onPointerDown={(e) => startColMove'))
    expect(head).toContain('if (!c.sort || !isActivationKey(e)) return')
    expect(head).toContain('e.preventDefault()')
    expect(head).toContain('onSort(c.sort)')
    expect(head).not.toContain("e.key === 'Enter'")
    expect(src).toContain("import { isActivationKey } from '../lib/keyboardScope'")
  })
})
