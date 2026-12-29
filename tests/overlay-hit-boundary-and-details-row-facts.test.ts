/**
 * Why one highlight rectangle and one details row each have a boundary, and
 * why the answers behind them have single owners.
 *
 * `rectsFor` converts cloud positions into fresh Rect objects on every
 * render, so a plain `memo` around a highlight would only protect locally
 * made marks: a scroll, a zoom, a note draft keystroke or a selection change
 * still rebuilt every rectangle on the page, its four percentage strings,
 * its wash, its tooltip and its accessible name. The details pane had the
 * same shape with `memo` already on the pane: nine keystroke-driven states
 * meant one character in any form field rebuilt every candidate and every
 * 全部字段 row. Two of those answers also had two owners each, so the save
 * button and the value on screen could disagree about what an edit started
 * from.
 *
 * The pure answers are checked value by value against the exact inline
 * expressions they replaced, in both interface languages and with a counting
 * translator. The rest are source-level guards for the memo comparators, the
 * stable delegates, the unsaved marker, the dictionary and the whitelist.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  overlayHitBounds,
  overlayHitKey,
  overlayHitLabel,
  overlayHitStyle,
  sameOverlayHit,
  type OverlayHitFacts
} from '../src/lib/annotationOverlay'
import {
  candidateRowLabel,
  candidateRowMeta,
  fieldInitialValue,
  fieldRowTitle,
  fieldRowValue,
  type FieldRowSource
} from '../src/lib/detailsRowFacts'
import { highlightWash, DEFAULT_HIGHLIGHT_COLOR, type Rect } from '../src/lib/pdfgeom'
import { isActivationKey } from '../src/lib/keyboardScope'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

const rects: Rect[] = [
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0.1, y: 0.2, w: 0.3, h: 0.02 },
  { x: 1, y: 0.875, w: 0.125, h: 0.005 },
  { x: -0.1, y: 1.2, w: 0.5, h: 0.1 }
]

const notes = [undefined, '', '一段批注', 'a note']

const facts = (
  id: string,
  rect: Rect,
  selected: boolean,
  onSelect: (id: string) => void,
  note = notes[0],
  color = '#8ed6f5',
  highlightLabel = '高亮'
): OverlayHitFacts => ({ id, rect, note, color, selected, highlightLabel, onSelect })

const stable = (_id: string): void => {}
const otherStable = (_id: string): void => {}

describe('one highlight rectangle answers by value, not by object identity', () => {
  /** The exact two expressions the inline overlay used for each rectangle. */
  const oldLabel = (note: string | undefined, tr: Translator) => note || tr('高亮')
  const oldBounds = (r: Rect) => ({
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.w * 100}%`,
    height: `${r.h * 100}%`
  })

  it('answers the label the tooltip and the accessible name used to repeat', () => {
    for (const [, tr] of languages) {
      for (const note of notes) expect(overlayHitLabel(note, tr('高亮'))).toBe(oldLabel(note, tr))
    }
  })

  it('answers the four percentages on the whole rect grid', () => {
    for (const r of rects) expect(overlayHitBounds(r)).toEqual(oldBounds(r))
  })

  it('keeps the wash, the pointer, the blend mode and the selected ring', () => {
    for (const r of rects) {
      for (const selected of [false, true]) {
        const got = overlayHitStyle(r, '#8ed6f5', selected)
        expect(got).toMatchObject({
          ...oldBounds(r),
          position: 'absolute',
          background: highlightWash('#8ed6f5'),
          cursor: 'pointer',
          mixBlendMode: 'multiply',
          boxShadow: selected ? '0 0 0 1px var(--paper-ring)' : undefined
        })
      }
    }
    expect(overlayHitStyle(rects[0], 'url(x)', false).background).toContain(DEFAULT_HIGHLIGHT_COLOR)
  })

  it('names the key both page renderers used to build by hand', () => {
    expect(overlayHitKey('a1', 0)).toBe('a1-0')
    expect(overlayHitKey('a1', 7)).toBe('a1-7')
  })

  it('a fresh rect object with the same numbers is the same hit', () => {
    const a = facts('a1', rects[1], false, stable)
    const b = facts('a1', { ...rects[1] }, false, stable)
    expect(a.rect).not.toBe(b.rect)
    expect(sameOverlayHit(a, b)).toBe(true)
    expect(sameOverlayHit(a, a)).toBe(true)
  })

  it('every primitive that changes what is drawn breaks the boundary', () => {
    const base = facts('a1', rects[1], false, stable, '一段批注')
    const changed: [string, OverlayHitFacts][] = [
      ['id', facts('a2', rects[1], false, stable, '一段批注')],
      ['x', facts('a1', { ...rects[1], x: 0.11 }, false, stable, '一段批注')],
      ['y', facts('a1', { ...rects[1], y: 0.21 }, false, stable, '一段批注')],
      ['w', facts('a1', { ...rects[1], w: 0.31 }, false, stable, '一段批注')],
      ['h', facts('a1', { ...rects[1], h: 0.03 }, false, stable, '一段批注')],
      ['note', facts('a1', rects[1], false, stable, '另一段')],
      ['color', facts('a1', rects[1], false, stable, '一段批注', '#A99BF5')],
      ['selected', facts('a1', rects[1], true, stable, '一段批注')],
      ['language', { ...base, highlightLabel: 'Highlight' }],
      ['delegate', facts('a1', rects[1], false, otherStable, '一段批注')]
    ]
    for (const [what, next] of changed) expect(sameOverlayHit(base, next), what).toBe(false)
  })

  it('a selection change redraws two rows, not the whole page', () => {
    const before = Array.from({ length: 40 }, (_, i) =>
      facts(`a${i}`, rects[1], i === 3, stable))
    const after = before.map((f, i) => ({ ...f, selected: i === 17, rect: { ...f.rect } }))
    const redrawn = before.filter((f, i) => !sameOverlayHit(f, after[i]))
    expect(redrawn.map((f) => f.id)).toEqual(['a3', 'a17'])
  })

  it('the shared activation rule still keeps a held key from re-answering', () => {
    expect(isActivationKey({ key: 'Enter', repeat: false, target: 1, currentTarget: 1 })).toBe(true)
    expect(isActivationKey({ key: ' ', repeat: true, target: 1, currentTarget: 1 })).toBe(false)
    expect(isActivationKey({ key: 'Enter', repeat: false, target: 1, currentTarget: 2 })).toBe(false)
  })
})

const fields: FieldRowSource[] = [
  { raw: null, value: '—' },
  { raw: undefined, value: '—' },
  { raw: '', value: '—' },
  { raw: 0, value: '0' },
  { raw: false, value: 'false' },
  { raw: 2024, value: '2024' },
  { raw: 'Nature', value: 'Nature' },
  { raw: ['a'], value: '["a"]' }
]

describe('one details row has one starting value and one displayed value', () => {
  /** The exact expression written in the dirty check and in the input. */
  const oldInitial = (f: FieldRowSource) => f.raw == null || f.raw === '' ? '' : f.value
  const oldDisplay = (f: FieldRowSource, edits: Record<string, string>, name: string) =>
    edits[name] ?? oldInitial(f)

  it('agrees with the old expression on every raw shape', () => {
    for (const f of fields) expect(fieldInitialValue(f)).toBe(oldInitial(f))
  })

  it('an edit in flight wins and an absent edit falls back to the same value', () => {
    for (const f of fields) {
      const editShapes: Record<string, string>[] = [{}, { month: '' }, { month: 'June' }]
      for (const edits of editShapes) {
        for (const name of ['month', 'year']) {
          expect(fieldRowValue(f, edits, name)).toBe(oldDisplay(f, edits, name))
        }
      }
    }
  })

  it('the unsaved marker and the tooltip agree about one field', () => {
    const label = en('此字段有未保存的改动')
    expect(label).toBe('This field has unsaved changes')
    expect(fieldRowTitle(true, 'month', label)).toBe(label)
    expect(fieldRowTitle(false, 'month', label)).toBe('month')
  })
})

const patches: Partial<Doc>[] = [
  {},
  { year: 2024 },
  { source: 'Nature' },
  { year: 2024, source: 'Nature' },
  { year: null as unknown as number, source: '' },
  { year: 0, source: 'arXiv' }
]

describe('one candidate row has one meta line and one accessible name', () => {
  /** The two JSX expressions that built the year / source span. */
  const oldMeta = (c: Partial<Doc>) =>
    `${c.year ?? '—'}${c.source ? ` · ${c.source}` : ''}`
  const oldLabel = (saving: boolean, tr: Translator, title: string) =>
    saving ? tr('保存中…') : tr('用候选元数据补全：{title}', { title })

  it('answers the same line on the patch grid', () => {
    for (const patch of patches) expect(candidateRowMeta(patch)).toBe(oldMeta(patch))
  })

  it('answers the same name in both languages, including the busy state', () => {
    for (const [, tr] of languages) {
      for (const saving of [false, true]) {
        for (const title of ['', 'Fusion-Mamba', '一篇中文标题']) {
          expect(candidateRowLabel(saving, tr, title)).toBe(oldLabel(saving, tr, title))
        }
      }
    }
  })

  it('a busy press does not pay for the title translation', () => {
    const c = counting(en)
    expect(candidateRowLabel(true, c.tr, 'A Paper')).toBe('Saving…')
    expect(c.calls()).toBe(1)
    expect(candidateRowLabel(false, c.tr, 'A Paper')).toBe('Fill in metadata from: A Paper')
    expect(c.calls()).toBe(2)
  })
})

describe('the boundaries, delegates and surfaces are wired in the source', () => {
  it('the reader uses one memoised hit with the value comparator at both sites', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const OverlayHit = memo(function OverlayHit(')
    expect(viewer).toContain('}, sameOverlayHit)')
    expect(viewer).toContain('style={overlayHitStyle(rect, color, selected)}')
    expect(viewer).toContain('const label = overlayHitLabel(note, highlightLabel)')
    expect(viewer).toContain('if (isActivationKey(e))')
    expect(viewer).toContain('const selectAnnotation = useCallback((id: string) => setSelLive.current(id), [])')
    expect(viewer).toContain('setSelLive.current = setSel')
    expect((viewer.match(/overlayHit\(a, r, i\)/g) ?? [])).toHaveLength(2)
    expect(viewer).toContain('key={overlayHitKey(a.id, index)}')
    expect(viewer).not.toContain('const overlay = (')
  })

  it('the pane hands both rows primitives and stable delegates', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const CandidateRow = memo(function CandidateRow(')
    expect(panel).toContain('const AllFieldsRow = memo(function AllFieldsRow(')
    expect(panel).toContain('onApply={applyCandidateRow}')
    expect(panel).toContain('const applyCandidateRow = useCallback(')
    expect(panel).toContain('applyLive.current = applyCandidate')
    // The clip above the updater is the cloud PATCH ceiling; the row still
    // receives a primitive and the same stable delegate.
    expect(panel).toContain('const text = clipInputText(value, MAX_CLOUD_BODY_STRING).text')
    expect(panel).toContain('setFieldEdits((prev) => ({ ...prev, [name]: text }))')
    expect(panel).toContain('if (next !== fieldInitialValue(f)) dirtyFieldEdits[name] = next')
    expect(panel).toContain('value={fieldRowValue(f, fieldEdits, f.name)}')
    expect(panel).toContain('edited={dirtyFieldEdits[f.name] !== undefined}')
    expect(panel).toContain('onEdit={setFieldEdit}')
    expect(panel).toContain('if (isActivationKey(e))')
    expect(panel).toContain('aria-label={t(\'{name} 字段\', { name: f.name })}')
  })

  it('the unsaved marker is visible, translated and does not change the grid', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('data-edited={edited || undefined}')
    expect(panel).toContain("title={fieldRowTitle(edited, f.name, t('此字段有未保存的改动'))}")
    const css = read('src/styles/details.css')
    expect(css).toContain(".all-fields-row[data-edited='true'] {")
    expect(css.slice(css.indexOf(".all-fields-row[data-edited='true'] {")).split('}')[0])
      .toContain('box-shadow: inset 2px 0 0 var(--accent)')
    expect(css.slice(css.indexOf('.all-fields-row {')).split('}')[0])
      .toContain('grid-template-columns: minmax(0, 9rem) minmax(4rem, 1fr)')
    expect(translatedKeys()).toContain('此字段有未保存的改动')
    expect(en('此字段有未保存的改动')).toBe('This field has unsaved changes')
  })

  it('both pure modules are in the node project whitelist once', () => {
    const tsconfig = read('tsconfig.node.json')
    for (const file of ['src/lib/annotationOverlay.ts', 'src/lib/detailsRowFacts.ts']) {
      expect((tsconfig.match(new RegExp(file.replace(/\./g, '\\.'), 'g')) ?? [])).toHaveLength(1)
    }
  })
})
