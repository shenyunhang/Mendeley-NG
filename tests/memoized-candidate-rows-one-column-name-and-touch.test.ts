/**
 * This round's surfaces: the identifier result window gets real memo row
 * boundaries, an unlabelled column gets one name across the header and both
 * picker cards, and the catalogue checkbox row gets a touch-sized hit area.
 * Every pure answer is checked value by value against the exact inline
 * expression it replaced, in both interface languages; the rest are
 * source-level wiring guards for the render boundary and the CSS group.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  COLUMN_FALLBACK_NAME,
  columnFallbackName
} from '../src/lib/columnFallbackName'
import { columnHeadLabels, columnHeadLabelTable } from '../src/lib/columnHeadLabels'
import { savedViewColumnLabel, savedViewTitle } from '../src/lib/columnPickerFacts'
import { columnPickerLabels } from '../src/lib/pickerLabels'
import { COLUMNS, COL_BY_KEY, type ColumnDef } from '../src/lib/columns'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import type { SavedView } from '../shared/types'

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
const byId = () => read('src/components/AddByIdView.tsx')
const css = () => read('src/styles/first-run.css')

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]
const defs = [...COL_BY_KEY.values()]

function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

/* ------------------------------------------------ one name for one column */

describe('the unlabelled column has one name everywhere', () => {
  it('the fallback is the icon column name and needs no dictionary entry', () => {
    expect(COLUMN_FALLBACK_NAME).toBe('PDF')
    for (const [name, t] of languages) {
      expect(columnFallbackName(undefined, t), name).toBe('PDF')
      expect(columnFallbackName('', t), name).toBe('PDF')
      expect(columnFallbackName('作者', t), name).toBe(t('作者'))
    }
    expect(new Set(translatedKeys()).has('此列')).toBe(false)
  })

  it('answers exactly as the three old inline expressions in both languages', () => {
    for (const [name, t] of languages) {
      for (const c of COLUMNS) {
        expect(columnFallbackName(c.label, t), `${name}/${c.key}`).toBe(t(c.label || 'PDF'))
        expect(columnPickerLabels(t).columns.get(c.key), `${name}/${c.key}`)
          .toBe(t(c.label || 'PDF'))
      }
      for (const k of ['title', 'pdf', 'not-a-column']) {
        expect(savedViewColumnLabel(k, t), `${name}/${k}`)
          .toBe(t(COL_BY_KEY.get(k as never)?.label || 'PDF'))
      }
    }
    expect(COL_BY_KEY.get('pdf')!.label).toBe('')
  })

  /** The exact four inline expressions the header used to build per column,
   *  with the old vague pronoun replaced by the shared column name. */
  function oldHead(c: ColumnDef, t: Translator) {
    const name = t(c.label || 'PDF')
    return {
      label: t(c.label),
      title: (c.sort ? t('按{label}排序　·　', { label: name }) : '')
        + t('左右拖动可以把「{label}」挪到别的位置', { label: name }),
      gripTitle: t('拖动改变「{label}」的宽度，双击复位', { label: name }),
      gripLabel: t('{label} 列宽', { label: name })
    }
  }

  it('the header sentences still agree with the old shape on every column', () => {
    for (const [name, t] of languages) {
      for (const c of defs) {
        expect(columnHeadLabels(c, t), `${name}/${c.key}`).toEqual(oldHead(c, t))
      }
    }
    const pdf = columnHeadLabels(COL_BY_KEY.get('pdf')!, en)
    expect(pdf.gripTitle).toContain('PDF')
    expect(pdf.gripLabel).toBe('"PDF" column width')
    expect(columnHeadLabelTable(defs, en).size).toBe(defs.length)
  })

  it('saved view titles still read like the old joined template', () => {
    const views: SavedView[] = [
      { id: 'a', name: '阅读视图', cols: [] },
      { id: 'b', name: 'Review', cols: ['title', 'pdf', 'authors'] },
      { id: 'c', name: '旧配置', cols: ['title', 'not-a-column'] }
    ]
    for (const [name, t] of languages) {
      for (const v of views) {
        const old = `${v.name} · ${v.cols
          .map((k) => t(COL_BY_KEY.get(k as never)?.label || 'PDF'))
          .join(' · ')}`
        expect(savedViewTitle(v, t), `${name}/${v.id}`).toBe(old)
      }
    }
  })

  it('one fallback name costs one dictionary lookup', () => {
    for (const [name, t] of languages) {
      const counted = counting(t)
      expect(columnFallbackName('', counted.tr), name).toBe(t('PDF'))
      expect(counted.calls(), name).toBe(1)
    }
  })

  it('the three consumers ask the shared rule instead of spelling their own', () => {
    for (const file of [
      'src/lib/columnHeadLabels.ts',
      'src/lib/columnPickerFacts.ts',
      'src/lib/pickerLabels.ts'
    ]) {
      const src = read(file)
      expect(src, file).toContain("from './columnFallbackName'")
      expect(src, file).toContain('columnFallbackName(')
      expect(src, file).not.toContain("|| 'PDF'")
      expect(src, file).not.toContain("|| '此列'")
    }
    expect(read('tsconfig.node.json')).toContain('"src/lib/columnFallbackName.ts"')
    expect(read('src/lib/i18n.ts')).not.toContain("'此列':")
  })
})

/* ------------------------------------------- the identifier result window */

describe('a progress tick no longer redraws the whole result window', () => {
  it('both row boundaries are memoised inside the pane', () => {
    const view = byId()
    expect(view).toContain('const CandidateRow = memo(function CandidateRow(')
    expect(view).toContain('const FoundGroup = memo(function FoundGroup(')
    expect(view).toContain('<FoundGroup')
    expect(view).toContain('<CandidateRow')
    expect(view).toContain('const key = (qi: number, ci: number) => `${qi}:${ci}`')
    expect(view).toContain('const picked = pickedSet.has(k)')
    expect(view).toContain('checked={picked}')
    expect(view).toContain('const dup = alreadyHave(c, index)')
    expect(view).toContain('candidateMetaLine(c)')
    expect(view).not.toContain('onChange={() => toggle(k)}')
  })

  it('the two row-facing delegates keep one identity', () => {
    const view = byId()
    expect(view).toContain('const toggle = useCallback(')
    expect(view).toContain('const retryLive = useRef<(qi: number) => void>')
    expect(view).toContain('void retryOne(qi).catch((e) => ignoreFailure(FAILURE.identifierAnswerTail, e))')
    expect(view).toContain('const onRetry = useCallback((qi: number) => retryLive.current(qi), [])')
    expect(view).toContain('onToggle={toggle}')
    expect(view).toContain('retryOne={onRetry}')
    expect(view).toContain('pickedSet={pickedSet}')
    // The retry body itself still reads the live answer and unlocks once.
    expect(view).toContain('const retryOne = async (qi: number) =>')
    expect(view).toContain('onClick={() => void retryOne(qi)}')
    expect((view.match(/finally \{/g) ?? []).length).toBe(3)
  })

  it('the row markup and the four compact buttons did not change', () => {
    const view = byId()
    expect(view).toContain("className={dup ? 'cand-row cand-dup' : 'cand-row'}")
    expect(view).toContain('className="t" title={candidateTitleText(c)}')
    expect(view).toContain('className="t" title={f.query}')
    expect(view).toContain('className="err-text"')
    expect(view).toContain("className=\"empty\" style={{ padding: '0.4rem 0.6rem' }}")
    expect((view.match(/className="(?:primary )?mini-btn"/g) ?? []).length).toBe(4)
    expect((view.match(/className="pane-head-stat"/g) ?? []).length).toBe(3)
    expect(view).toContain('found.slice(0, limit).map(')
  })

  it('the catalogue checkbox row gets height only in the coarse-pointer group', () => {
    const group = css().slice(
      css().indexOf('.paper-tab-label,'),
      css().indexOf('.pdf-bar,\n  .ann-box {')
    )
    expect(group).toContain('.cand-row')
    expect(group).toContain('min-height: 44px')
    expect(group).not.toContain('min-width: 44px')
    const rowRule = css().slice(css().indexOf('.cand-row {')).split('}')[0]!
    expect(rowRule).toContain('display: flex;')
    expect(rowRule).toContain('align-items: center;')
  })
})
