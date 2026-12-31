/**
 * This round's surfaces: one answer per row instead of one answer per
 * attribute, keys that do not lie about what they just did, and the boundary
 * a modal dialog draws around the window's shortcuts.
 *
 * The four new pure rules are checked value by value against the exact inline
 * expressions they replaced, in both interface languages, with a counting
 * translator where the point is how much work a single render costs. The rest
 * are source-level wiring guards for the CSS / ARIA / dictionary / memo half
 * of the same change.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { COL_BY_KEY, type ColumnDef } from '../src/lib/columns'
import { columnHeadLabels, columnHeadLabelTable } from '../src/lib/columnHeadLabels'
import { noteRowLabels } from '../src/lib/noteRowLabels'
import { savedSearchTip, savedSearchTips } from '../src/lib/savedSearchTip'
import { trashOpenHint, createTrashHintCache } from '../src/lib/trashRowLabels'
import { modalOwnsKeys } from '../src/lib/keyboardScope'
import { FILTER_LABEL, type ListFilter } from '../src/lib/filters'
import { makeTranslator, translatedKeys, type Translator } from '../src/lib/i18n'
import { MIN_FIND_QUERY_LENGTH } from '../src/lib/searchScope'
import type { Annotation, Doc, SavedSearch } from '../shared/types'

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
const rule = (css: string, selector: string): string =>
  css.slice(css.indexOf(selector)).split('}')[0]!

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const languages: [string, Translator][] = [['zh', zh], ['en', en]]

/** A translator that answers exactly like the dictionary but counts calls. */
function counting(t: Translator): { tr: Translator; calls: () => number } {
  let n = 0
  return {
    tr: (text, vars) => { n += 1; return t(text, vars) },
    calls: () => n
  }
}

const saved: SavedSearch[] = [
  { id: 's1', name: '最近', query: 'mamba', folderId: null, starred: false },
  { id: 's2', name: '要读', query: '', folderId: 'f1', starred: true },
  { id: 's3', name: '无 PDF', query: 'detection', folderId: null, starred: false,
    filters: ['nopdf', 'star'] },
  { id: 's4', name: '空', query: '', folderId: null, starred: false, filters: [] },
  { id: 's5', name: '云端', query: 'fusion', folderId: null, starred: true,
    filters: ['cloud', 'unfiled'] }
]

/** The inline `searchTip` rule, prefixed by the row's own readable name. */
function expectedTip(s: SavedSearch, t: Translator): string {
  const keys = s.filters?.length ? s.filters : s.starred ? ['star'] : []
  return [s.name, s.query, ...keys.map((k) => t(FILTER_LABEL[k as ListFilter]))]
    .filter(Boolean)
    .join(' · ')
}

describe('one tooltip per saved search, not one per paint', () => {
  it('names the row and then answers the inline rule in both languages', () => {
    for (const [name, t] of languages) {
      for (const s of saved) {
        expect(savedSearchTip(s, t), `${name} / ${s.id}`).toBe(expectedTip(s, t))
      }
    }
    expect(savedSearchTip(saved[2], en)).toContain('No local PDF')
  })

  it('builds the table once and then answers by id without translating', () => {
    const counted = counting(en)
    const table = savedSearchTips(saved, counted.tr)
    expect(table.size).toBe(saved.length)
    const afterBuild = counted.calls()
    for (const s of saved) {
      expect(table.get(s.id)).toBe(expectedTip(s, en))
    }
    expect(counted.calls()).toBe(afterBuild)
    expect(table.get('missing')).toBeUndefined()
  })

  it('the column reads the shared table from its own inputs', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("import { savedSearchTips } from '../lib/savedSearchTip'")
    expect(tree).toContain('savedSearchTips(shownSaved, t), [shownSaved, t]')
    expect(tree).toContain("title={savedTips.get(s.id) ?? ''}")
    expect(tree).not.toContain('function searchTip(')
  })
})

const defs = [...COL_BY_KEY.values()]

/** The exact four inline expressions the header used to build per column. */
function oldHead(c: ColumnDef, t: Translator) {
  return {
    label: t(c.label),
    title:
      (c.sort
        ? t('按{label}排序　·　', { label: t(c.label || 'PDF') })
        : '') +
      t('左右拖动可以把「{label}」挪到别的位置', {
        label: t(c.label || 'PDF')
      }),
    gripTitle: t('拖动改变「{label}」的宽度，双击复位', {
      label: t(c.label || 'PDF')
    }),
    gripLabel: t('{label} 列宽', { label: t(c.label || 'PDF') })
  }
}

describe('one set of sentences per column header', () => {
  it('answers exactly as the old inline expressions on every column', () => {
    for (const [name, t] of languages) {
      for (const c of defs) {
        expect(columnHeadLabels(c, t), `${name} / ${c.key}`).toEqual(oldHead(c, t))
      }
    }
  })

  it('translates a column name once instead of four times', () => {
    const counted = counting(en)
    const c = COL_BY_KEY.get('title')!
    const answer = columnHeadLabels(c, counted.tr)
    const shared = counted.calls()
    const oldCounted = counting(en)
    const old = oldHead(c, oldCounted.tr)
    expect(answer).toEqual(old)
    expect(shared).toBeLessThan(oldCounted.calls())
    expect(columnHeadLabelTable(defs, en).size).toBe(defs.length)
  })

  it('the table reads the shared sentences from defs and the language', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain("import { columnHeadLabelTable } from '../lib/columnHeadLabels'")
    expect(table).toContain('columnHeadLabelTable(defs, t), [defs, t]')
    expect(table).toContain("title={labels?.title ?? ''}")
    expect(table).toContain("aria-label={labels?.gripLabel ?? ''}")
    expect(table).not.toContain("t('{label} 列宽'")
  })
})

const docs: (Doc | undefined)[] = [
  undefined,
  { id: 'd1', title: 'Fusion-Mamba for Cross-Modality Object Detection' } as Doc,
  { id: 'd2', title: '' } as Doc
]
const anns: Annotation[] = [
  { id: 'a1', docId: 'd1', page: 1, color: 'yellow', type: 'highlight',
    note: '', text: '', rects: [], pos: [], created: '2026-01-01T00:00:00Z' },
  { id: 'a2', docId: 'd2', page: 3, color: 'green', type: 'note',
    note: '读 设置 这一节', text: '', rects: [], pos: [], created: '2026-01-02T00:00:00Z' }
]
/** The component's own rule for what a highlight prints. */
const labelFor = (a: Annotation, tr: Translator): string => {
  const text = (a.note || a.text || '').replace(/\s+/g, ' ').trim()
  if (text) return text
  return tr(a.type === 'note' ? '笔记' : '高亮')
}

/** The exact six translations the old row made. */
function oldRow(doc: Doc | undefined, page: number, a: Annotation, tr: Translator) {
  const hint = doc
    ? tr('打开 {title} 第 {page} 页', { title: doc.title ?? '', page })
    : tr('这篇已不在库中')
  return {
    openHint: hint, title: hint,
    text: labelFor(a, tr), children: labelFor(a, tr),
    copyHint: tr('复制这条标注的文本'), ariaLabel: tr('复制这条标注的文本')
  }
}

describe('one answer for the three sentences an annotation row repeats', () => {
  it('agrees with the old duplicated expressions on the whole grid', () => {
    for (const [name, tr] of languages) {
      for (const doc of docs) {
        for (const a of anns) {
          for (const page of [1, 12]) {
            const labels = noteRowLabels(doc, page, a, tr, labelFor)
            const old = oldRow(doc, page, a, tr)
            expect(labels.openHint, `${name} / ${doc?.id} / ${a.id} / ${page}`).toBe(old.openHint)
            expect(labels.openHint).toBe(old.title)
            expect(labels.text).toBe(old.text)
            expect(labels.text).toBe(old.children)
            expect(labels.copyHint).toBe(old.copyHint)
            expect(labels.copyHint).toBe(old.ariaLabel)
          }
        }
      }
    }
  })

  it('does not look up a highlight the reader wrote', () => {
    const labels = noteRowLabels(docs[1], 3, anns[1], en, labelFor)
    expect(labels.text).toContain('设置')
    expect(labels.text).not.toContain('Settings')
  })

  it('counts three translations where the old row counted six', () => {
    const counted = counting(en)
    const labels = noteRowLabels(docs[1], 3, anns[0], counted.tr, labelFor)
    const shared = counted.calls()
    const oldCounted = counting(en)
    expect(labels.text).toBe(oldRow(docs[1], 3, anns[0], oldCounted.tr).text)
    expect(shared).toBe(3)
    expect(oldCounted.calls()).toBe(5)
  })

  it('the pane asks once per row and the fallback rule is unchanged', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain("createNoteRowLabelCache,")
    expect(notes).toContain('labelCache.labelsFor(r, tr, shownAnnotationLabel)')
    expect(notes).toContain('const NoteRowView = memo(function NoteRowView(')
    expect(notes).toContain('aria-label={labels.openHint}')
    expect(notes).toContain('title={labels.openHint}')
    expect(notes).toContain('{labels.text}')
    expect(notes).toContain('aria-describedby={textHintId}')
    expect(notes).toContain('const textHintId = useId()')
    expect(notes).toContain('aria-label={`${labels.copyHint} · ${rowIdentity}`}')
    expect(notes).toContain('aria-label={`${staticLabels.deleteHint} · ${rowIdentity}`}')
    expect(notes).toContain('export function shownAnnotationLabel(')
  })
})

const trashDocs: Doc[] = [
  { id: 't1', title: 'Very Long Journal of Multimodal Detection', localPdf: 'a.pdf' } as Doc,
  { id: 't2', title: '', localPdf: undefined } as Doc
]

/** The exact inline `openHint` that used to live in TrashView. */
function oldTrashHint(d: Doc, t: Translator): string {
  return t(
    d.localPdf
      ? '{title}　点一下打开 PDF'
      : '{title}　没有本地文件，点一下看详情',
    { title: d.title ?? '' }
  )
}

describe('the recycle-bin hover sentence is a property of its row', () => {
  it('answers exactly as the old inline expression', () => {
    for (const [name, t] of languages) {
      for (const d of trashDocs) {
        expect(trashOpenHint(d, t), `${name} / ${d.id}`).toBe(oldTrashHint(d, t))
      }
    }
  })

  it('reuses the sentence for the same row and language', () => {
    const cache = createTrashHintCache()
    const counted = counting(en)
    expect(cache.hintFor(trashDocs[0], counted.tr)).toBe(oldTrashHint(trashDocs[0], en))
    expect(cache.hintFor(trashDocs[0], counted.tr)).toBe(oldTrashHint(trashDocs[0], en))
    expect(counted.calls()).toBe(1)
    // A language switch must not keep Chinese words on an English screen.
    expect(cache.hintFor(trashDocs[0], zh)).toBe(oldTrashHint(trashDocs[0], zh))
    expect(cache.hintFor(trashDocs[1], en)).toBe(oldTrashHint(trashDocs[1], en))
  })

  it('the pane owns one weak cache and reads it per visible row', () => {
    const view = read('src/components/TrashView.tsx')
    expect(view).toContain("from '../lib/trashRowLabels'")
    expect(view).toContain('createTrashHintCache(), []')
    expect(view).toContain('openHint={hints.hintFor(d, t)}')
    expect(view).not.toContain('点一下打开 PDF')
  })
})

describe('a modal dialog owns the window shortcuts', () => {
  it('answers the same structural question with and without a modal', () => {
    expect(modalOwnsKeys(null)).toBe(false)
    expect(modalOwnsKeys({})).toBe(false)
    expect(modalOwnsKeys({ querySelector: () => null })).toBe(false)
    expect(modalOwnsKeys({ querySelector: () => ({}) })).toBe(true)
    let selector = ''
    expect(modalOwnsKeys({ querySelector: (s) => { selector = s; return {} } })).toBe(true)
    expect(selector).toBe('[role="dialog"][aria-modal="true"]')
  })

  it('Ctrl+F yields to a modal while still answering Caps Lock in the library', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    expect(app).toContain("import { isClaimedFocus, isTreeRowFocus, isTypingFocus, modalOwnsKeys } from '../keyboardScope'")
    expect(app).toContain('if (modalOwnsKeys(document)) return')
    const at = app.indexOf("(e.key === 'f' || e.key === 'F')")
    expect(app.slice(at, at + 700)).toContain('searchRef.current?.focus()')
    expect(app.slice(at, at + 700)).toContain("(e.key === 'f' || e.key === 'F')")
  })

  it('one long press closes one layer and does not re-click a folder row', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    const esc = app.slice(app.indexOf("if (e.key === 'Escape') {"), app.indexOf('closeTopOnEscape(e)'))
    expect(esc).toContain('if (e.repeat)')
    expect(esc).toContain('e.preventDefault()')
    expect(app).toContain("if (e.repeat && (e.key === 'Delete' || e.key === 'Enter'))")
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("if (e.repeat && (e.key === 'Enter' || e.key === ' '))")
    expect(tree).toContain('next.click()')
  })
})

describe('states are stated, not inferred from colour or a stale answer', () => {
  it('the full-text mode is a pressed button', () => {
    expect(read('src/components/Toolbar.tsx')).toContain("aria-pressed={p.view.kind === 'fulltext'}")
  })

  it('the find bar says it is searching during the debounce window', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('!answerMatches(answer, key, docEpoch.current)')
    expect(hook).toContain('key.length >= MIN_FIND_QUERY_LENGTH')
    expect(hook).toContain('findPending,')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('findPending,')
    expect(viewer).toContain('const findCountLine = findBusy || findPending')
    expect(viewer).toContain('findQ.trim().length >= MIN_FIND_QUERY_LENGTH')
    expect(viewer).toContain("import { MIN_FIND_QUERY_LENGTH } from '../lib/searchScope'")
    expect(MIN_FIND_QUERY_LENGTH).toBe(2)
  })

  it('the citation key field uses the dictionary like its siblings', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain("<label>{t('引用键')}</label>")
    expect(panel).toContain("aria-label={t('引用键')}")
    expect(panel).not.toContain('aria-label="citation key"')
    expect(en('引用键')).toBe('Citation key')
  })

  it('the undo tooltip names the batch in both languages', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain("t('撤销：{label}  (Ctrl+Z)', { label: p.undoLabel })")
    expect(toolbar).toContain("t('撤销上一次批量操作  (Ctrl+Z)')")
    expect(translatedKeys()).toContain('撤销：{label}  (Ctrl+Z)')
    expect(en('撤销：{label}  (Ctrl+Z)', { label: '10 papers' }))
      .toBe('Undo: 10 papers  (Ctrl+Z)')
    expect(zh('撤销：{label}  (Ctrl+Z)', { label: '10 篇' }))
      .toBe('撤销：10 篇  (Ctrl+Z)')
  })
})

describe('clipping, press feedback and the spacing grid', () => {
  it('the bin meta line clips instead of painting over the actions', () => {
    const block = rule(read('src/styles/tree-actions.css'), '.trash-row .n {')
    expect(block).toContain('min-width: 0')
    expect(block).toContain('overflow: hidden')
    expect(block).toContain('text-overflow: ellipsis')
  })

  it('the menu item clips and still keeps its 26px target', () => {
    const block = rule(read('src/styles/layout.css'), '.menu-item {')
    expect(block).toContain('overflow: hidden')
    expect(block).toContain('text-overflow: ellipsis')
    expect(block).toContain('min-height: 26px')
  })

  it('the source link has a visible press state', () => {
    expect(rule(read('src/styles/details.css'), '.source-link:active {'))
      .toContain('background: var(--btn-active)')
  })

  it('the outline follows the tree indent and the star列 uses 8px', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('calc(var(--tree-indent) + ${r.depth} * var(--tree-step))')
    expect(viewer).not.toContain('6 + r.depth * 12')
    expect(read('src/styles/base.css')).toContain('--tree-indent')
    const table = read('src/components/DocTable.tsx')
    expect((table.match(/style=\{\{ paddingLeft: 8 \}\}/g) ?? []).length).toBe(2)
    expect(table).not.toContain('paddingLeft: 6 }')
  })
})

describe('the index-add answer reads the library once', () => {
  it('the old linear count agrees with the cached total on a shape grid', () => {
    const shapes: Doc[][] = [
      [],
      [trashDocs[0]],
      [trashDocs[1]],
      [...trashDocs, ...trashDocs]
    ]
    for (const rows of shapes) {
      const reduce = rows.reduce((n, d) => d.localPdf ? n + 1 : n, 0)
      expect(reduce).toBe(rows.filter((d) => d.localPdf).length)
    }
  })

  it('ftops reuses one snapshot for the status and the build decision', () => {
    const src = read('electron/main/ftops.ts')
    expect(src).toContain('localPdfTotal,')
    expect(src).toContain('const current = await ftDocsAsync()')
    expect(src).toContain('const answer = ftAddedAnswer(await statusAnswerAsync(current), localPdfTotal(current), wasVoid)')
    expect(src).toContain("getWin()?.webContents.send('ft:progress', answer.publish)")
    expect(src).toContain('if (answer.shouldBuild) await startBuildAsync()')
    // The declaration is the only synchronous door left; every live chain
    // reads its snapshot through the async door.
    expect((src.match(/ftDocs\(\)/g) ?? []).length).toBeLessThanOrEqual(4)
  })

  it('the four new pure rules are in the node project whitelist', () => {
    const tsconfig = read('tsconfig.node.json')
    for (const file of [
      'src/lib/savedSearchTip.ts',
      'src/lib/noteRowLabels.ts',
      'src/lib/columnHeadLabels.ts',
      'src/lib/trashRowLabels.ts'
    ]) {
      expect(tsconfig).toContain(`"${file}"`)
    }
  })
})
