/**
 * The five surfaces this pass closed.
 *
 * - A saved search's own name was the one value its tooltip did not carry,
 *   even though the row label is ellipsised in a narrow sidebar.
 * - The candidate metadata row promised a `title` in the stylesheet but did
 *   not set one, so the cut-off journal name was unreachable.
 * - The no-PDF well told the reader twice to go to settings while offering
 *   no press surface at all on that branch.
 * - The font size readout and the reader fault reason changed on screen
 *   without a live region to say what had changed.
 * - The two printed-page answer areas were still ~30px tall under a coarse
 *   pointer, well below the 44px the rest of the app already guarantees.
 *
 * The tooltip rule is pure and checked value by value in both languages; the
 * rest are source-level guards for wiring, ARIA, the stylesheet, the
 * dictionary and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { savedSearchTip, savedSearchTips } from '../src/lib/savedSearchTip'
import { FILTER_LABEL, type ListFilter } from '../src/lib/filters'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import type { SavedSearch } from '../shared/types'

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

const zh = makeTranslator('zh')
const en = makeTranslator('en')

const saved: SavedSearch[] = [
  { id: 's1', name: '最近在看的跨模态检测', query: 'mamba', folderId: null, starred: false },
  { id: 's2', name: '要读', query: '', folderId: 'f1', starred: true },
  { id: 's3', name: '无 PDF', query: 'detection', folderId: null, starred: false,
    filters: ['nopdf', 'star'] },
  { id: 's4', name: '空', query: '', folderId: null, starred: false, filters: [] }
]

/** The conditions rule the tooltip used to answer, without the row's name. */
function conditionsOnly(s: SavedSearch, t: Translator): string {
  const keys = s.filters?.length ? s.filters : s.starred ? ['star'] : []
  return [s.query, ...keys.map((k) => t(FILTER_LABEL[k as ListFilter]))]
    .filter(Boolean)
    .join(' · ')
}

describe('the saved search tooltip starts with the name the reader chose', () => {
  it('keeps every old condition and puts the name in front of it', () => {
    for (const [label, t] of [['zh', zh], ['en', en]] as const) {
      for (const s of saved) {
        const answer = savedSearchTip(s, t)
        expect(answer, `${label} / ${s.id}`).toBe(
          [s.name, conditionsOnly(s, t)].filter(Boolean).join(' · ')
        )
        expect(answer.startsWith(s.name)).toBe(true)
        if (conditionsOnly(s, t)) expect(answer).toContain(conditionsOnly(s, t))
      }
    }
  })

  it('a search with no conditions still names its row', () => {
    expect(savedSearchTip(saved[3], zh)).toBe('空')
    expect(savedSearchTip(saved[3], en)).toBe('空')
    expect(conditionsOnly(saved[3], en)).toBe('')
  })

  it('the translated filter labels stay in the interface language', () => {
    expect(savedSearchTip(saved[2], en)).toContain('No local PDF')
    expect(savedSearchTip(saved[1], en)).toContain(en('星标'))
  })

  it('the row table is built once and then answers by id', () => {
    let calls = 0
    const counted: Translator = (key, ...rest) => {
      calls++
      return en(key, ...rest)
    }
    const table = savedSearchTips(saved, counted)
    const built = calls
    expect(table.size).toBe(saved.length)
    for (const s of saved) expect(table.get(s.id)).toBe(savedSearchTip(s, en))
    expect(calls).toBe(built)
    expect(table.get('missing')).toBeUndefined()
  })

  it('the sidebar still reads the shared table from its own inputs', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("title={savedTips.get(s.id) ?? ''}")
    expect(tree).toContain('savedSearchTips(shownSaved, t), [shownSaved, t]')
    expect(read('src/styles/tree.css')).toContain('text-overflow: ellipsis')
  })
})

describe('the cut-off candidate metadata has a whole sentence to read', () => {
  it('the panel gives .n its own title and derives the meta once', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const meta = candidateRowMeta(c.patch)')
    expect(panel).toContain('<span className="n" title={meta}>{meta}</span>')
    expect((panel.match(/candidateRowMeta\(c\.patch\)/g) ?? []).length).toBe(1)
    expect(panel).toContain('<span className="t" title={candidateTitleText(c)}>')
  })

  it('the stylesheet truncates exactly that span', () => {
    expect(read('src/styles/first-run.css')).toContain('text-overflow: ellipsis')
    expect(read('src/components/AddByIdView.tsx')).toContain('title={meta}')
  })
})

describe('the no-PDF well has a press that matches its own sentence', () => {
  it('the reader takes the app settings toggle and shows it on the right branch', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const props = viewer.slice(0, viewer.indexOf('const t = useI18n()'))
    expect(props).toContain('onOpenSettings,')
    expect(props).toContain('onOpenSettings: () => void')
    const well = viewer.slice(viewer.indexOf('if (!doc.localPdf) {'), viewer.indexOf('if (err) {'))
    expect(well).toContain('!doc.file_attached && (')
    expect(well).toContain('onClick={onOpenSettings}')
    expect(well).toContain("t('打开设置')")
    expect(well.indexOf('onClick={onOpenSettings}')).toBeLessThan(well.indexOf('onClick={download}'))
    expect((well.match(/className="ft-empty-action"/g) ?? []).length).toBe(3)
  })

  it('the app declares one stable toggle before the memoised reader', () => {
    const app = readAppSource(read)
    expect(app).toContain('onOpenSettings={toggleSettings}')
    expect((app.match(/const toggleSettings = useCallback/g) ?? []).length).toBe(1)
    expect(app.indexOf('const toggleSettings = useCallback')).toBeLessThan(app.indexOf('const reader = selected ? ('))
    expect(app).toContain('onSettings={toggleSettings}')
  })

  it('the dictionary already has the label in both languages', () => {
    expect(read('src/lib/i18n.ts')).toContain("'打开设置': 'Open settings'")
  })
})

describe('two readouts announce what just changed', () => {
  it('the font size readout is a polite live region', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('<span className="set-val" role="status" aria-live="polite">{fontSize}px</span>')
    expect(settings).toContain("aria-label={t('缩小界面字号')}")
    expect(settings).toContain("aria-label={t('放大界面字号')}")
  })

  it('the reader fault reason is a live region but stays in the interface language', () => {
    const view = read('src/components/FullTextView.tsx')
    const fault = view.slice(view.indexOf('!building && status?.reader'), view.indexOf('!building && status && !status.indexed'))
    expect(fault).toContain('<div className="empty" role="status">')
    expect(fault).toContain('{t(readerLine.key)}')
    expect(fault).toContain("t('重试建索引')")
  })
})

describe('the thirty-first coarse pass reaches 44px on the printed page', () => {
  it('both invisible answer areas use the annotation reach', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'), css.indexOf('@media (max-width: 620px)'))
    const code = codeOnly(coarse)
    expect(coarse).toContain('Thirty-first pass')
    expect(codeOnly(coarse.slice(coarse.indexOf('/* Sixteenth pass')))).toContain('inset: -16px -8px;')
    const link = code.slice(code.indexOf('.pdf-link::before {'), code.indexOf('.technical-details .mini-btn'))
    expect(link).toContain('inset: -16px -8px;')
    expect(link).not.toContain('min-width')
    expect(code).toContain('.ann-hit::after')
    expect(code).not.toContain('inset: -10px -8px;')
  })

  it('the handoff names all four new rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('保存的搜索名称进了提示，候选元数据也补上了整句')
    expect(handoff).toContain('没有本地 PDF 的那一屏终于有设置入口')
    expect(handoff).toContain('两处动态读数现在会被读屏说出来')
    expect(handoff).toContain('第三十一批 coarse 触控')
  })
})
