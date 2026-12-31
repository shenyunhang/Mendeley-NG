/**
 * This round's surfaces: the one-line room the DOM attribute producers share,
 * now wired to the five row-label rules that still interpolated a local
 * library field whole, and the two late-answer arms that had no surface or
 * view generation gate while their siblings did.
 *
 * Every ordinary input is compared value by value with the exact inline
 * expression the rule replaced, in both interface languages where words are
 * involved. The injected values are checked against MAX_DIALOG_TEXT and the
 * four-digit year domain, and the rest are source-level wiring guards.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../shared/skipSample'
import { createAnswerSurface } from '../src/lib/answerScope'
import { createViewGeneration } from '../src/lib/viewGeneration'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import {
  createDupeRowLabelCache,
  dupeRowMeta,
  dupeStaticLabels
} from '../src/lib/dupeRowLabels'
import { folderRowLabels } from '../src/lib/folderRowLabels'
import { noteRowLabels } from '../src/lib/noteRowLabels'
import { paperTitleLine } from '../src/lib/paperTitleLine'
import {
  trashOpenHint,
  trashRowMetaLine,
  trashRowStaticLabels
} from '../src/lib/trashRowLabels'
import type { Annotation, Doc, Folder } from '../shared/types'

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

const languages: readonly [string, Translator][] = [
  ['zh', makeTranslator('zh')],
  ['en', makeTranslator('en')]
]
const long = (tag: string): string => tag.repeat(MAX_DIALOG_TEXT + 200)
const doc = (patch: Partial<Doc> = {}): Doc => ({ id: 'd', ...patch } as Doc)
const folder = (name: unknown): Folder => ({ id: 'f', name } as unknown as Folder)
const annotation = (patch: Partial<Annotation> = {}): Annotation =>
  ({ id: 'a', ...patch } as Annotation)

/* ------------------------------------------------------- the shared room */

describe('the one-line room is the same ceiling the rename box writes at', () => {
  it('the sample name stops at MAX_DIALOG_TEXT and refuses a non-string', () => {
    expect(boundedSkipSampleName(long('x'))).toHaveLength(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(long('x')).endsWith('x')).toBe(true)
    expect(boundedSkipSampleName(undefined)).toBe('')
    expect(boundedSkipSampleName(12)).toBe('')
  })
})

/* ---------------------------------------------------------- the bin row */

describe('the recycle-bin row answers with bounded reader fields', () => {
  it('a short title is byte-for-byte the old inline expression', () => {
    for (const [name, t] of languages) {
      for (const d of [doc({ title: 'Fusion-Mamba', localPdf: '/p/a.pdf' }), doc()]) {
        expect(trashOpenHint(d, t), `${name}/${d.id}`).toBe(t(
          d.localPdf ? '{title}　点一下打开 PDF' : '{title}　没有本地文件，点一下看详情',
          { title: d.title ?? '' }
        ))
      }
    }
  })

  it('an injected title cannot make the hover sentence longer than the room', () => {
    const title = long('T')
    for (const [, t] of languages) {
      const hint = trashOpenHint(doc({ title, localPdf: '/p/a.pdf' }), t)
      expect(hint).toContain(boundedSkipSampleName(title))
      expect(hint).not.toContain(title)
      expect(hint.length).toBeLessThan(MAX_DIALOG_TEXT * 2)
      expect(hint.endsWith(t('{title}　点一下打开 PDF', { title: '' }).trim())).toBe(true)
    }
  })

  it('the meta line keeps the old three fragments on short shapes', () => {
    for (const [, t] of languages) {
      const labels = trashRowStaticLabels(t)
      const d = doc({ authors: [{ last_name: 'Shen' }], year: 2024, localPdf: '/p/a.pdf' })
      const old = (d.authors?.[0]?.last_name ?? '') + ` ${d.year}` + labels.pdfTag
      expect(trashRowMetaLine(d, labels)).toBe(old)
      expect(trashRowMetaLine(doc(), labels)).toBe(labels.noPdfTag)
    }
  })

  it('a long surname takes only its own prefix of the meta line', () => {
    const labels = trashRowStaticLabels(makeTranslator('zh'))
    const line = trashRowMetaLine(
      doc({ authors: [{ last_name: long('S') }], year: 2024 }), labels
    )
    expect(line.startsWith(long('S').slice(0, MAX_DIALOG_TEXT))).toBe(true)
    expect(line.endsWith(` 2024${labels.noPdfTag}`)).toBe(true)
    expect(line.length).toBeLessThan(MAX_DIALOG_TEXT + 40)
  })
})

/* ------------------------------------------------------- the dupes pane */

describe('one duplicate row has four bounded fragments', () => {
  it('short fields still answer exactly as the old inline expressions', () => {
    for (const [, t] of languages) {
      const labels = dupeStaticLabels(t)
      const d = doc({
        title: 'Fusion-Mamba',
        authors: [{ last_name: 'Shen' }],
        year: 2024,
        source: 'Nature'
      })
      expect(dupeRowMeta(d, labels)).toBe('Shen 2024 · Nature' + labels.noPdfTag)
      expect(dupeRowMeta(doc(), labels)).toBe(labels.noPdfTag)
      const cache = createDupeRowLabelCache(labels, t)
      expect(cache.row(d).title).toBe('Fusion-Mamba')
      expect(cache.row(d).whole).toBe(`Fusion-Mamba · ${dupeRowMeta(d, labels)}`)
      expect(cache.row(doc()).title).toBe(t('(无标题)'))
    }
  })

  it('an injected author, source and title each stop at the same room', () => {
    const labels = dupeStaticLabels(makeTranslator('zh'))
    const t = makeTranslator('zh')
    const d = doc({
      title: long('T'),
      authors: [{ last_name: long('S') }],
      source: long('J'),
      year: 2024
    })
    const meta = dupeRowMeta(d, labels)
    expect(meta.startsWith(long('S').slice(0, MAX_DIALOG_TEXT))).toBe(true)
    expect(meta).toContain(` · ${long('J').slice(0, MAX_DIALOG_TEXT)}`)
    expect(meta.length).toBeLessThan(2 * MAX_DIALOG_TEXT + 40)
    const row = createDupeRowLabelCache(labels, t).row(d)
    expect(row.title).toHaveLength(MAX_DIALOG_TEXT)
    expect(row.whole.startsWith(row.title)).toBe(true)
    expect(row.hint).toBe(trashOpenHint(d, t))
    expect(row.hint).not.toContain(long('T'))
  })
})

/* ------------------------------------------------------- the notes pane */

describe('the notes row bounds its open hint, not the reader own words', () => {
  const labelFor = (a: Annotation, tr: (s: string) => string): string =>
    (a.note || a.text || '').replace(/\s+/g, ' ').trim() || tr('高亮')

  it('a short title answers exactly as the inline translation', () => {
    for (const [, tr] of languages) {
      const labels = noteRowLabels(doc({ title: '设置' }), 7, annotation(), tr, labelFor)
      expect(labels.openHint).toBe(tr('打开 {title} 第 {page} 页', { title: '设置', page: 7 }))
      expect(labels.copyHint).toBe(tr('复制这条标注的文本'))
    }
  })

  it('the title fragment is capped while the quoted highlight is untouched', () => {
    const tr = makeTranslator('zh')
    const quote = long('Q')
    const labels = noteRowLabels(doc({ title: long('T') }), 3, annotation({ text: quote }), tr, labelFor)
    expect(labels.openHint).toContain(long('T').slice(0, MAX_DIALOG_TEXT))
    expect(labels.openHint).not.toContain(long('T'))
    expect(labels.openHint.endsWith('页')).toBe(true)
    expect(labels.text).toBe(quote)
  })

  it('a missing document still answers with the dictionary fallback', () => {
    expect(noteRowLabels(undefined, 1, annotation(), makeTranslator('en'), labelFor).openHint)
      .toBe(makeTranslator('en')('这篇已不在库中'))
  })
})

/* ------------------------------------------------------ the folder tree */

describe('the folder row stops at the rename box ceiling', () => {
  it('short names are byte-for-byte the old inline expressions', () => {
    for (const [name, t] of languages) {
      const f = folder('要读')
      const labels = folderRowLabels(f, t)
      expect(labels, name).toEqual({
        dropHint: t('{name} · 可以把文献拖到这里', { name: '要读' }),
        renameLabel: t('给「{name}」改名', { name: '要读' }),
        renameTitle: t('重命名'),
        deleteTitle: t('删除文件夹（其中的文献不会被删）')
      })
    }
  })

  it('an injected name cannot outgrow the tooltip or the accessible name', () => {
    const t = makeTranslator('zh')
    const labels = folderRowLabels(folder(long('F')), t)
    const capped = long('F').slice(0, MAX_DIALOG_TEXT)
    expect(labels.dropHint).toContain(capped)
    expect(labels.dropHint).not.toContain(long('F'))
    expect(labels.renameLabel).toContain(capped)
    expect(labels.dropHint.length).toBeLessThan(MAX_DIALOG_TEXT + 60)
    expect(labels.renameTitle).toBe(t('重命名'))
  })

  it('a hand-edited non-string name becomes the empty fragment', () => {
    const t = makeTranslator('zh')
    const labels = folderRowLabels(folder(undefined), t)
    expect(labels.dropHint).toBe(t('{name} · 可以把文献拖到这里', { name: '' }))
    expect(labels.renameLabel).toBe(t('给「{name}」改名', { name: '' }))
  })
})

/* ------------------------------------------------------ the result head */

describe('the result title hover line has two bounded string halves', () => {
  it('short values keep the old two halves and separators', () => {
    expect(paperTitleLine({ title: 'A Title', year: 2021, source: 'Nature' }))
      .toBe('A Title 2021 · Nature')
    expect(paperTitleLine({ title: 'A Title', source: 'Nature' })).toBe('A Title Nature')
    expect(paperTitleLine({ title: '  Padded  ', source: '  Journal  ' })).toBe('Padded Journal')
    expect(paperTitleLine(undefined)).toBe('')
    expect(paperTitleLine({})).toBe('')
    expect(paperTitleLine({ title: '', year: null, source: '  ' })).toBe('')
    expect(paperTitleLine({ title: '设置', source: '笔记' })).toBe('设置 笔记')
  })

  it('the year uses the four-digit integer domain, not Number.isFinite', () => {
    expect(paperTitleLine({ year: 2021 })).toBe('2021')
    expect(paperTitleLine({ year: -44 })).toBe('-44')
    expect(paperTitleLine({ year: 9999 })).toBe('9999')
    expect(paperTitleLine({ year: 2.7 })).toBe('')
    expect(paperTitleLine({ year: 1e308 })).toBe('')
    expect(paperTitleLine({ year: 10000 })).toBe('')
    expect(paperTitleLine({ year: Number.NaN })).toBe('')
  })

  it('injected title and source take only their own prefixes', () => {
    const line = paperTitleLine({ title: long('T'), source: long('S') })
    expect(line.startsWith(long('T').slice(0, MAX_DIALOG_TEXT))).toBe(true)
    expect(line.endsWith(long('S').slice(0, MAX_DIALOG_TEXT))).toBe(true)
    expect(line.length).toBe(2 * MAX_DIALOG_TEXT + 1)
    expect(line).not.toContain(long('T'))
  })

  it('non-string halves fall back rather than calling trim on them', () => {
    expect(paperTitleLine({ title: 12 } as never)).toBe('')
    expect(paperTitleLine({ source: {} } as never)).toBe('')
  })
})

/* --------------------------------------------------------- the wiring */

describe('all five rules read the shared room and the tree draws the prefix', () => {
  it('each pure rule imports boundedSkipSampleName', () => {
    for (const file of [
      'src/lib/trashRowLabels.ts',
      'src/lib/dupeRowLabels.ts',
      'src/lib/noteRowLabels.ts',
      'src/lib/folderRowLabels.ts',
      'src/lib/paperTitleLine.ts'
    ]) {
      expect(read(file), file).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    }
  })

  it('the tree uses one shownName for the drawn name and both aria labels', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('const shownName = boundedSkipSampleName(f.name)')
    expect(tree).toContain('<span className="name">{shownName}</span>')
    expect((tree.match(/\$\{shownName\}/g) ?? [])).toHaveLength(2)
    expect(tree.indexOf('const rowLabels = labels.labelsFor(f, t)'))
      .toBeLessThan(tree.indexOf('const shownName = boundedSkipSampleName(f.name)'))
    // The rename box still starts from the whole saved name; its own
    // maxLength and clipFolderName are the write-side doors.
    expect(tree).toContain('setDraft(f.name)')
    expect(tree).toContain('maxLength={FOLDER_NAME_CAP}')
  })
})

describe('the two late answers stay on the surface that asked', () => {
  it('the project-homepage failure line reads the setup scope before the invoke', () => {
    const bar = read('src/components/Toolbar.tsx')
    const at = bar.indexOf("label: t('项目主页 ↗')")
    const block = bar.slice(at, at + 900)
    expect(block).toContain('const from = tokenScope.current.read()')
    expect(block).toContain('if (!tokenScope.current.mayReport(from)) return')
    expect(block).toContain('p.onErr(message)')
    expect(block.indexOf('const from = tokenScope.current.read()'))
      .toBeLessThan(block.indexOf('window.api.openExternal(PROJECT_URL)'))
    expect(block.indexOf('if (!tokenScope.current.mayReport(from)) return'))
      .toBeLessThan(block.indexOf('p.onErr(message)'))
  })

  it('a scope refuses an answer from before a leave-and-return', () => {
    const scope = createAnswerSurface('library')
    scope.observe('library', true)
    const from = scope.read()
    scope.observe('reader', true)
    scope.observe('library', true)
    expect(scope.mayReport(from)).toBe(false)
    expect(scope.mayReport(scope.read())).toBe(true)
  })

  it('the delete success arm gates only the view write, not the refresh signal', () => {
    const app = read('src/lib/hooks/useLibraryNotes.ts')
    const at = app.indexOf('const deleteAnnotation = async (mark: Annotation) => {')
    const block = app.slice(at, at + 3600)
    expect(block).toContain('const from = viewRef.current.read()')
    expect(block).toContain('if (viewRef.current.still(from)) {')
    expect(block).toContain('replaceScopedRows(v.anns, mark.docId, rows)')
    expect(block).toContain('refreshAnns()')
    expect(block).toContain('boundedCloudFollowUp(')
    expect(block.indexOf('if (viewRef.current.still(from)) {'))
      .toBeLessThan(block.indexOf('replaceScopedRows(v.anns, mark.docId, rows)'))
    expect(block.indexOf('refreshAnns()'))
      .toBeLessThan(block.indexOf('const remoteId = answer.removed?.remoteId'))
    // The failure arm keeps the early return it already had.
    expect(block).toContain('if (!viewRef.current.still(from)) return')
  })

  it('a view generation refuses an answer from before a leave-and-return', () => {
    const views = createViewGeneration<string>('library')
    const from = views.read()
    views.set('annotations')
    views.set('library')
    expect(views.still(from)).toBe(false)
    expect(views.still(views.read())).toBe(true)
  })
})
