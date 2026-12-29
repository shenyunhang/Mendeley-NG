/**
 * A sixty-eighth pass: the last four busy declarations, and the three
 * render-side producers that build an identity / clipboard string before
 * any consumer-side ceiling sees it. Pure rules and source guards: no
 * browser, no Electron window, no real library file, no real network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_CLOUD_BODY_ARRAY, MAX_DIALOG_TEXT, MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import type { SavedView } from '../shared/types'
import { citeCardCopyText } from '../src/lib/citeCardText'
import { savedViewColumnLabel, savedViewTitle } from '../src/lib/columnPickerFacts'
import { makeTranslator } from '../src/lib/i18n'
import { pagingKey } from '../src/lib/resultPaging'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const guide = () => read('src/components/SetupGuide.tsx')
const fullText = () => read('src/components/FullTextView.tsx')
const cardText = () => read('src/lib/citeCardText.ts')
const pickerFacts = () => read('src/lib/columnPickerFacts.ts')
const paging = () => read('src/lib/resultPaging.ts')

const SEP = String.fromCharCode(10)

describe('the citation card bounds its own clipboard answer', () => {
  it('an empty, missing or whitespace-only card still copies nothing', () => {
    expect(citeCardCopyText([])).toBe('')
    expect(citeCardCopyText(null)).toBe('')
    expect(citeCardCopyText(undefined)).toBe('')
    expect(citeCardCopyText([{ n: 3, text: '   ' }])).toBe('')
  })

  it('ordinary markers keep the number, order and whitespace collapse', () => {
    expect(citeCardCopyText([{ n: 3, text: '  Sohn  et al.' + SEP + ' 2020  ' }]))
      .toBe('[3] Sohn et al. 2020')
    expect(citeCardCopyText([
      { n: 27, text: 'First entry' },
      { n: 39, text: 'Second' + SEP + 'entry' },
      { n: 25, text: 'Third entry' }
    ])).toBe('[27] First entry' + SEP + '[39] Second entry' + SEP + '[25] Third entry')
  })

  it('broken PDF data is still dropped rather than pasted as undefined', () => {
    const broken = [
      { n: 0, text: 'zero' },
      { n: Number.NaN, text: 'not a number' },
      { n: 2, text: '' },
      { n: 3, text: 'kept' },
      { n: -1, text: 'negative' },
      { n: 4.7, text: 'rounded' }
    ]
    expect(citeCardCopyText(broken)).toBe('[3] kept' + SEP + '[4] rounded')
    expect(citeCardCopyText([null as never, { n: 8, text: 'eight' }])).toBe('[8] eight')
  })

  it('a marker naming a whole page takes a prefix of the entries', () => {
    const items = Array.from({ length: 120 }, (_, i) => ({ n: i + 1, text: `entry ${i + 1}` }))
    const out = citeCardCopyText(items)
    expect(out.split(SEP)).toHaveLength(64)
    expect(out.startsWith('[1] entry 1')).toBe(true)
    expect(out.endsWith('[64] entry 64')).toBe(true)
  })

  it('one entry cannot carry a whole text layer', () => {
    const out = citeCardCopyText([{ n: 1, text: 'x'.repeat(3000) }])
    expect(out).toBe('[1] ' + 'x'.repeat(2000))
    expect(out.length).toBeLessThanOrEqual(2004)
  })

  it('the joined answer never exceeds the producer ceiling', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, text: 'x'.repeat(1900) }))
    const out = citeCardCopyText(items)
    expect(out.length).toBeLessThanOrEqual(64 * 1024)
    expect(out.split(SEP).length).toBeGreaterThan(0)
    expect(out.split(SEP).length).toBeLessThan(40)
  })

  it('a finite-but-absurd citation number is not a citation number', () => {
    expect(citeCardCopyText([
      { n: 1e308, text: 'absurd' },
      { n: Number.POSITIVE_INFINITY, text: 'infinite' },
      { n: 1_000_001, text: 'past the domain' },
      { n: 5, text: 'kept' }
    ])).toBe('[5] kept')
  })

  it('the three axes are named constants in the pure rule', () => {
    const src = cardText()
    expect(src).toContain('const MAX_CITE_CARD_ITEMS = 64')
    expect(src).toContain('const MAX_CITE_CARD_ITEM_TEXT = 2_000')
    expect(src).toContain('const MAX_CITE_CARD_TEXT = 64 * 1024')
    expect(src).toContain('if (next > MAX_CITE_CARD_TEXT) break')
    expect(src).toContain('items.slice(0, MAX_CITE_CARD_ITEMS)')
  })
})

describe('pagingKey keeps the answer identity bounded', () => {
  it('ordinary parts read exactly like the old join', () => {
    expect(pagingKey('a', true, 3)).toBe('a' + String.fromCharCode(0) + 'true' + String.fromCharCode(0) + '3')
    expect(pagingKey('', false)).toBe(String.fromCharCode(0) + 'false')
    expect(pagingKey('word', 'title', 1, 3, 40)).toBe(
      ['word', 'title', '1', '3', '40'].join(String.fromCharCode(0))
    )
  })

  it('the untypable separator still keeps two composed filters apart', () => {
    expect(pagingKey('a', true, 3)).not.toBe(pagingKey('a' + String.fromCharCode(0) + 'true', false, 3))
  })

  it('an injected spread of parts cannot grow the identity without limit', () => {
    const parts = Array.from({ length: 40 }, (_, i) => i)
    expect(pagingKey(...parts).split(String.fromCharCode(0))).toHaveLength(16)
  })

  it('a string part stays inside the shared query domain', () => {
    expect(pagingKey('y'.repeat(700), 1)).toBe('y'.repeat(MAX_SEARCH_QUERY) + String.fromCharCode(0) + '1')
  })

  it('non-finite numbers get one stable name, not NaN or Infinity', () => {
    expect(pagingKey(Number.NaN, 2)).toBe('?' + String.fromCharCode(0) + '2')
    expect(pagingKey(Number.POSITIVE_INFINITY, 2)).toBe('?' + String.fromCharCode(0) + '2')
  })

  it('the rule keeps its cap import and its existing ceiling answers', () => {
    const src = paging()
    expect(src).toContain("import { RESULT_MAX_SHOWN, capShownLimit } from './resultCap'")
    expect(src).toContain("import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'")
    expect(src).toContain('const MAX_PAGING_KEY_PARTS = 16')
    expect(src).toContain('return capShownLimit(limit, total)')
    expect(src).toContain('if (shown >= total || shown >= RESULT_MAX_SHOWN) return null')
  })
})

describe('a saved view tooltip is bounded without changing real views', () => {
  const zh = makeTranslator('zh')
  const en = makeTranslator('en')
  const view = (name: string, cols: string[]): SavedView =>
    ({ id: 'v', name, cols } as unknown as SavedView)

  it('normal views still read like the old joined template in both languages', () => {
    for (const t of [zh, en]) {
      for (const v of [
        view('阅读视图', []),
        view('Review', ['title', 'authors', 'year']),
        view('旧配置', ['title', 'not-a-column'])
      ]) {
        expect(savedViewTitle(v, t)).toBe(
          `${v.name} · ${v.cols.map((k) => savedViewColumnLabel(k, t)).join(' · ')}`
        )
      }
    }
    expect(savedViewTitle(view('Review', ['title', 'authors', 'year']), zh))
      .toBe('Review · 标题 · 作者 · 年份')
  })

  it('a hand-edited config cannot put a megabyte of name into a title attribute', () => {
    const name = 'n'.repeat(2000)
    expect(savedViewTitle(view(name, ['title']), zh)).toBe(
      'n'.repeat(MAX_DIALOG_TEXT) + ' · 标题'
    )
  })

  it('a hand-edited column list takes a bounded prefix', () => {
    const cols = Array.from({ length: MAX_CLOUD_BODY_ARRAY + 100 }, () => 'not-a-column')
    const out = savedViewTitle(view('wide', cols), zh)
    expect(out.split(' · ')).toHaveLength(MAX_CLOUD_BODY_ARRAY + 1)
    expect(out.endsWith('PDF')).toBe(true)
  })

  it('a missing columns array is an empty prefix, not a throw', () => {
    expect(savedViewTitle({ id: 'v', name: 'x' } as unknown as SavedView, zh)).toBe('x · ')
  })

  it('the rule keeps its signature and shares the existing caps', () => {
    const src = pickerFacts()
    expect(src).toContain('export function savedViewTitle(v: SavedView, t: Translator): string')
    expect(src).toContain("import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'")
    expect(src).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    expect(src).toContain('v.cols.slice(0, MAX_CLOUD_BODY_ARRAY)')
  })
})

describe('the last four busy buttons announce what their siblings announce', () => {
  it('the setup guide declares the same busy pair on both token-step buttons', () => {
    const src = guide()
    expect((src.match(/aria-busy=\{running \|\| busy \|\| undefined\}/g) ?? [])).toHaveLength(2)
    expect(src).toContain('onClick={onImportToken}')
    expect(src).toContain('onClick={onSync}')
  })

  it('the sync button carries the same busy state its label already shows', () => {
    const src = guide()
    const line = src.split(/\r?\n/).find((l) => l.includes('onClick={onSync}')) ?? ''
    expect(line).toContain('disabled={busy}')
    expect(line).toContain('aria-busy={busy || undefined}')
  })

  it('the import-file button stays disabled for the same pair it announces', () => {
    const src = guide()
    const lines = src.split(/\r?\n/)
    const at = lines.findIndex((l) => l.includes('onClick={onImportToken}'))
    expect(lines[at - 1]).toContain('aria-busy={running || busy || undefined}')
    expect(lines[at - 2]).toContain('disabled={busy || running}')
  })

  it('all three full-text head buttons share one busy declaration', () => {
    const src = fullText()
    expect((src.match(/aria-busy=\{building \|\| undefined\}/g) ?? [])).toHaveLength(3)
    expect((src.match(/className="danger pane-head-btn"/g) ?? [])).toHaveLength(3)
  })

  it('each disabled danger button announces on the same press state', () => {
    const lines = fullText().split(/\r?\n/)
    for (const at of lines
      .map((l, i) => (l.includes('className="danger pane-head-btn"') && lines[i + 1]?.includes('disabled={building || !status}') ? i : -1))
      .filter((i) => i >= 0)) {
      expect(lines[at + 1]).toContain('disabled={building || !status}')
      expect(lines[at + 2]).toContain('aria-busy={building || undefined}')
    }
  })
})
