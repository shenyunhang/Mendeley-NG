/**
 * This round's surfaces: three catalogue/trash panes that finally hold a
 * memo boundary on App-level progress ticks, row boundaries inside two of
 * them, one answer for the fixed words on each row, and an empty result
 * pane that says what to do next. Every pure rule is compared value by
 * value against the exact inline expression it replaced; the rest are
 * source-level wiring guards, a dictionary check and one CSS measurement.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import type { Doc } from '../shared/types'
import type { Entry } from '../src/lib/importText'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import {
  createImportEntryLabelCache,
  importEntryLabel,
  importEntryMetaLine,
  importRowLabels
} from '../src/lib/importRowLabels'
import { trashRowMetaLine, trashRowStaticLabels } from '../src/lib/trashRowLabels'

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

const app = () => readAppSource(read)
const byId = () => read('src/components/AddByIdView.tsx')
const imp = () => read('src/components/ImportView.tsx')
const trash = () => read('src/components/TrashView.tsx')
const coarse = () => {
  const css = read('src/styles/first-run.css')
  return css.slice(css.indexOf('@media (pointer: coarse)'))
}

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const LANGS: Translator[] = [zh, en]

const entry = (over: Partial<Entry> = {}): Entry => ({
  type: 'journal',
  authors: [],
  ...over
})
const ENTRY_GRID: Entry[] = [
  entry(),
  entry({ title: 'Fusion-Mamba' }),
  entry({ title: 'Fusion-Mamba', authors: [{ last_name: 'Shen' }] }),
  entry({ authors: [{ last_name: 'Shen' }], year: 2024 }),
  entry({ authors: [{ first_name: 'Yunhang' }], source: 'CVPR' }),
  entry({ title: '', authors: [{ last_name: 'Doe' }], year: 1999, source: 'Nature' })
]

const doc = (over: Partial<Doc> = {}): Doc => ({ id: 'd', title: 'A paper', ...over } as Doc)
const DOC_GRID: Doc[] = [
  doc(),
  doc({ title: undefined }),
  doc({ authors: [{ last_name: 'Shen' }] }),
  doc({ authors: [{ last_name: 'Doe' }], year: 2019, localPdf: '/tmp/a.pdf' }),
  doc({ authors: [{ last_name: 'Doe' }], year: 2019, localPdf: undefined })
]

/* --------------------------------- the fixed words on an import-preview row */

describe('the import row answers its own words once', () => {
  it('the three badges match the old inline translations in both languages', () => {
    for (const t of LANGS) {
      const labels = importRowLabels(t)
      expect(labels.untitled).toBe(t('(无标题)'))
      expect(labels.duplicate).toBe(t('重复'))
      expect(labels.imported).toBe(t('已导入'))
    }
  })

  it('the checkbox name matches the old interpolation on every entry shape', () => {
    for (const t of LANGS) {
      const untitled = t('(无标题)')
      for (const e of ENTRY_GRID) {
        const old = t('导入「{title}」', { title: e.title || t('(无标题)') })
        expect(importEntryLabel(e, t, untitled), JSON.stringify(e)).toBe(old)
      }
    }
    expect(en('导入「{title}」', { title: 'Fusion-Mamba' })).toContain('Fusion-Mamba')
  })

  it('the weak cache answers once per entry and invalidates on a language switch', () => {
    let calls = 0
    const counted: Translator = (text, vars) => {
      calls += 1
      return en(text, vars)
    }
    const cache = createImportEntryLabelCache()
    const labels = importRowLabels(counted)
    // three fixed words, then one interpolated sentence for the first row
    expect(calls).toBe(3)
    const a = cache.labelFor(ENTRY_GRID[1]!, counted, labels.untitled)
    expect(calls).toBe(4)
    expect(cache.labelFor(ENTRY_GRID[1]!, counted, labels.untitled)).toBe(a)
    expect(calls).toBe(4)
    expect(cache.labelFor(ENTRY_GRID[2]!, counted, labels.untitled)).toBe(a)
    expect(calls).toBe(5)
    const chinese = cache.labelFor(ENTRY_GRID[1]!, zh, zh('(无标题)'))
    expect(chinese).toBe(zh('导入「{title}」', { title: 'Fusion-Mamba' }))
    expect(cache.labelFor(ENTRY_GRID[1]!, counted, labels.untitled)).toBe(a)
    expect(calls).toBe(6)
  })

  it('the meta line matches the old three fragments in one string', () => {
    for (const e of ENTRY_GRID) {
      const old = (e.authors[0]?.last_name ?? '')
        + (e.year ? ` ${e.year}` : '')
        + (e.source ? ` · ${e.source}` : '')
      expect(importEntryMetaLine(e), JSON.stringify(e)).toBe(old)
    }
  })
})

/* ------------------------------------ the fixed words on a recycle-bin row */

describe('the trash row answers its own words once', () => {
  it('static words match the old inline translations in both languages', () => {
    for (const t of LANGS) {
      const labels = trashRowStaticLabels(t)
      expect(labels.untitled).toBe(t('(无标题)'))
      expect(labels.pdfTag).toBe(t(' · 有PDF'))
      expect(labels.noPdfTag).toBe(t(' · 无PDF'))
      expect(labels.restoring).toBe(t('恢复中…'))
      expect(labels.restore).toBe(t('恢复'))
      expect(labels.purgeHint).toBe(t('不可恢复，云端记录也会一并删除'))
      expect(labels.purge).toBe(t('彻底删除'))
    }
  })

  it('the meta line matches the old three fragments on every shape', () => {
    for (const t of LANGS) {
      const labels = trashRowStaticLabels(t)
      for (const d of DOC_GRID) {
        const old = (d.authors?.[0]?.last_name ?? '')
          + (d.year ? ` ${d.year}` : '')
          + t(d.localPdf ? ' · 有PDF' : ' · 无PDF')
        expect(trashRowMetaLine(d, labels), JSON.stringify(d)).toBe(old)
      }
    }
  })
})

/* ------------------------------------------- the pure rules are typechecked */

describe('the new pure rule is in the node typecheck whitelist', () => {
  it('tsconfig.node.json lists the rule a test imports', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/importRowLabels.ts"')
    expect(read('tsconfig.node.json')).toContain('"src/lib/trashRowLabels.ts"')
  })
})

/* ------------------------------------- three panes hold a real memo boundary */

describe('the three catalogue panes only render when their own answer changes', () => {
  it('all three are memoised', () => {
    expect(byId()).toContain('export default memo(function AddByIdView(')
    expect(imp()).toContain('export default memo(function ImportView(')
    expect(trash()).toContain('export default memo(function TrashView(')
  })

  it('App hands them fixed delegates instead of inline arrows', () => {
    const source = app()
    for (const name of [
      'onAddClose', 'onAddAdded', 'onImportClose', 'onImportImported',
      'onTrashOpen', 'onTrashRestore', 'onTrashPurge', 'onTrashPurgeAll'
    ]) {
      expect(source, name).toContain(`${name}: (`)
      expect(source, name).toContain(`panes.${name}`)
    }
    expect(source).toContain('appendCreated(created, paneLive.current.setLib)')
    for (const name of ['setLib', 'restoreTrashed', 'purgeTrashed', 'purgeAllTrashed']) {
      expect(source, name).toContain(`paneLive.current.${name}`)
    }
    const addBlock = source.slice(source.indexOf('        <AddByIdView\n'), source.indexOf('        />\n', source.indexOf('        <AddByIdView\n')))
    const importBlock = source.slice(source.indexOf('        <ImportView\n'), source.indexOf('        />\n', source.indexOf('        <ImportView\n')))
    const trashBlock = source.slice(source.indexOf('        <TrashView\n'), source.indexOf('        />\n', source.indexOf('        <TrashView\n')))
    for (const [label, block] of [['add', addBlock], ['import', importBlock], ['trash', trashBlock]] as const) {
      expect(block, label).not.toContain('={() =>')
      expect(block, label).not.toContain('={(created) =>')
      expect(block, label).not.toContain('async (')
    }
  })

  it('the two windowed lists have their own row boundary', () => {
    expect(imp()).toContain('const ImportRow = memo(function ImportRow(')
    expect(imp()).toContain('<ImportRow')
    expect(imp()).toContain('entries.slice(0, limit).map(')
    expect(imp()).toContain('const toggle = useCallback(')
    expect(imp()).toContain('useMemo(() => createImportEntryLabelCache(), [])')
    expect(trash()).toContain('const TrashRow = memo(function TrashRow(')
    expect(trash()).toContain('<TrashRow')
    expect(trash()).toContain('rows.slice(0, limit).map(')
    expect(trash()).toContain('useMemo(() => trashRowStaticLabels(t), [t])')
    // The longest head sentence is the tooltip and the visible line: it used
    // to be interpolated twice on every keystroke of the pane's filter.
    expect(trash()).toContain('const headStat = useMemo(')
    expect(trash()).toContain('[rows.length, docs.length, t]')
  })
})

/* ---------------------------------------- the blank pane says what to do next */

describe('an identifier pane with no answers is not empty space', () => {
  it('shows an instruction and one press back to the paste box', () => {
    const view = byId()
    expect(view).toContain('{!found.length && (')
    expect(view).toContain("t('还没有查询结果。把 DOI、arXiv id 或标题粘贴到上面，再点「查询」。')")
    expect(view).toContain('className="ft-empty-action" onClick={onBackToInput}')
    expect(view).toContain('const onBackToInput = useCallback(() => pasteRef.current?.focus(), [])')
    expect(view).toContain('onBackToInput={onBackToInput}')
    expect(view).toContain("t('回到输入框')")
    expect(view).toContain('ref={pasteRef}')
    const keys = new Set(translatedKeys())
    for (const name of [
      '还没有查询结果。把 DOI、arXiv id 或标题粘贴到上面，再点「查询」。',
      '回到输入框'
    ]) expect(keys.has(name), name).toBe(true)
  })
})

/* --------------------------------------------- the touch row is tall enough */

describe('the duplicate group opens a paper with a fingertip', () => {
  it('its open button joins the height-only coarse group', () => {
    const group = coarse().slice(
      coarse().indexOf('.paper-tab-label,'),
      coarse().indexOf('.pdf-bar,\n  .ann-box {')
    )
    expect(group).toContain('.dupe-group .trash-row-open {')
    expect(group).toContain('min-height: 44px')
    expect(group).not.toContain('min-width: 44px')
    expect(read('src/styles/tree-actions.css')).toContain('.dupe-group .trash-row:active,')
  })
})

/* ------------------------------------------- the conventions are written down */

describe('the new boundaries are recorded in HANDOFF', () => {
  it('section 8.9 names the delegates, row boundaries and empty pane', () => {
    const handoff = read('HANDOFF.md')
    const section = handoff.slice(handoff.indexOf('### 8.9'), handoff.indexOf('### 8.10'))
    expect(section).toContain('最后三个窗口')
    expect(section).toContain('importRowLabels')
    expect(section).toContain('trashRowStaticLabels')
    expect(section).toContain('回到输入框')
  })
})
