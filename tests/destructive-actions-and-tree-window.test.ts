/**
 * A merge that stops halfway, a second press on a delete that rewrites a
 * whole table, and the last catalogue-sized tree without a window.
 *
 * These are source-level guards because the UI driving lives in the smoke
 * run; the window rule itself is checked in tests/result-paging.test.ts and
 * the failure wording in tests/i18n.test.ts.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { FOLDER_PAGE_SIZE, firstPage, nextPage, pagingKey, remainingCount, RESULT_PAGE_SIZE, shownLimit } from '../src/lib/resultPaging'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

const app = () => readAppSource(read)
/** The merge body is a live delegate now, so it ends where the pane-delegate
 *  block starts. A fixed character budget went stale every time the trash
 *  batch grew a line. */
const mergeBlock = (src: string): string => {
  const start = src.indexOf('mergeDupesLive.current = async (g, keeper) => {')
  const end = src.indexOf('  return { mergeDupesLive }', start)
  return end > start ? src.slice(start, end) : src.slice(start, start + 7000)
}
const tree = () => read('src/components/FolderTree.tsx')
const notes = () => read('src/components/NotesView.tsx')
const details = () => read('src/components/DetailsPanel.tsx')

describe('an unfinished merge has a way back', () => {
  it('only the steps that went through are undone', () => {
    const block = mergeBlock(app())
    expect(block.length).toBeGreaterThan(1000)
    expect(block).toContain('const trashed: Doc[] = []')
    expect(block).toContain('let patched = false')
    expect(block).toContain('if (patched) await revertFields(keeper.id, prev)')
    expect(block).toContain('await restoreDocs(trashed)')
    expect(block).toContain("translator('撤销未完成的合并')")
    expect(block).toContain("translator('合并 {n} 条', { n: others.length })")
    expect(block).toContain('trashed.length,')
    expect(block).toContain('patched ? Object.keys(prev).length : 0')
    expect(block).not.toContain('for (const o of others) await readmit(o)')
  })

  it('both a rejected call and a refused answer name the partial state', () => {
    const block = mergeBlock(app())
    expect(block).toContain('} catch (e) {')
    expect(block).toContain('failWithUndo(translator(\'合并没能完成：{reason}已改动的部分可以撤销。\'')
    expect(block).toContain('mergeTrashOutcome(others, verdicts)')
    expect(block).toContain('MERGE_TRASH_LANES')
    expect(block).toContain('已改动的部分可以撤销。\'')
    expect(block).toContain('friendlyError(e, translator(\'合并\'), translator)')
    expect(block).not.toContain('setErr(translator(\'合并没能完成：「{title}」没有被移入回收站。\'')
  })

  it('the two partial-state lines and the undo label are translated', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    for (const key of [
      '合并没能完成：「{title}」没有被移入回收站。已改动的部分可以撤销。',
      '合并没能完成：{reason}已改动的部分可以撤销。',
      '撤销未完成的合并'
    ]) expect(keys.has(key), key).toBe(true)
    expect(en('撤销未完成的合并')).toBe('Undo the unfinished merge')
    expect(en('合并没能完成：{reason}已改动的部分可以撤销。', { reason: 'Network: check the connection' }))
      .toContain('You can undo what changed.')
  })
})

describe('a destructive delete cannot overlap itself or fail silently', () => {
  it('the gate and the catch live in the action, the button shows it', () => {
    const src = app()
    const start = src.indexOf('const deleteAnnotation = async (mark: Annotation) => {')
    // The action grows as its failure handling grows; a fixed character
    // window used to cut the finally block off after any added line.
    const end = src.indexOf('\n\n  /**', start)
    const block = src.slice(start, end > start ? end : start + 2400)
    expect(start).toBeGreaterThan(0)
    expect(block).toContain('if (deletingAnnRef.current) return')
    expect(block).toContain('deletingAnnRef.current = true')
    expect(block).toContain('deletingAnnRef.current = false')
    expect(block).toContain("kind: 'remove', docId: mark.docId, id: mark.id")
    expect(block).toContain('const remoteId = answer.removed?.remoteId')
    expect(block).not.toContain('await writeAnnotationTable(')
    expect(block).not.toContain('await readAnnotationTable()')
    expect(block).toContain('refreshAnns()')
    expect(block).toContain('setDeletingAnn(true)')
    expect(block).toContain("friendlyError(e, translator('删除标注失败'), translator)")
    expect(block).toContain('} finally {')
    expect(block).toContain('setDeletingAnn(false)')
    expect(src).toContain('deleting={deletingAnn}')
    expect(notes()).toContain('disabled={deleting}')
    expect(notes()).toContain('aria-busy={deleting}')
  })

  it('the two new failure names are in the dictionary', () => {
    const en = makeTranslator('en')
    expect(en('读取标注失败')).toBe('Could not read the annotations')
    expect(en('删除标注失败')).toBe('Could not delete the highlight')
  })
})

describe('a candidate write and the main save share one gate', () => {
  it('a second row cannot patch the same document twice', () => {
    expect(details()).toContain('if (saving || !scope.current.isCurrent(ownerId, at)) return')
    expect(details()).toContain('candidateRowLabel(saving, t, c.title)')
    expect(details()).toContain('onApply={applyCandidateRow}')
    expect(read('src/styles/first-run.css')).toContain(".cand-row[aria-disabled='true']")
  })
})

describe('the folder column draws a window too', () => {
  it('two independent windows end in real presses', () => {
    const src = tree()
    expect(src).toContain("from '../lib/resultPaging'")
    // The window answers the deferred tree, not the key still landing in
    // the input box, so the key and the rows cannot disagree for a frame.
    expect(src).toContain('const folderKey = pagingKey(deferredFilter, rows.length, collapsed.size)')
    expect(src).toContain('const savedKey = pagingKey(deferredFilter, visibleSaved.length)')
    expect(src).toContain('const limit = shownLimit(page, folderKey, rows.length, FOLDER_PAGE_SIZE)')
    expect(src).toContain('nextPage(page, folderKey, rows.length, FOLDER_PAGE_SIZE)')
    expect(src).toContain('firstPage(\'\', FOLDER_PAGE_SIZE)')
    expect(src).toContain('const shownRows = rows.slice(0, limit)')
    expect(src).toContain('const shownSaved = useMemo(() => visibleSaved.slice(0, savedLimit), [visibleSaved, savedLimit])')
    expect(src).toContain('{shownRows.map(({ folder: f, depth }, i) => {')
    expect(src).toContain('{shownSaved.length ? (')
    expect((src.match(/className="ft-more-pager"/g) ?? [])).toHaveLength(2)
    expect(src).toContain('onClick={() => setPage(more)}')
    expect(src).toContain('onClick={() => setSavedPage(savedMore)}')
    expect(src).toContain('remainingCount(savedPage, savedKey, visibleSaved.length)')
  })

  it('the roving tab stop and the rename request only see drawn rows', () => {
    const src = tree()
    expect(src).toContain('shownRows.some((r) => r.folder.id === f.id)')
    // The tab stop now asks a pure rule with the drawn rows' id set, built
    // from the same `rows.slice(0, limit)` the rename box checks.
    expect(src).toContain('new Set(rows.slice(0, limit).map((r) => r.folder.id))')
    expect(src).toContain('rovingTreeId(activeSearch, selected, savedIds, shownFolderIds)')
    expect(src).not.toContain('rows.some((r) => r.folder.id === f.id)')
  })

  it('the folder tree has its own 256-row window and the hit panes keep 40', () => {
    expect(FOLDER_PAGE_SIZE).toBe(256)
    expect(RESULT_PAGE_SIZE).toBe(40)
    const key = pagingKey('', 300, 0)
    const first = firstPage(key, FOLDER_PAGE_SIZE)
    expect(shownLimit(first, key, 300, FOLDER_PAGE_SIZE)).toBe(256)
    expect(remainingCount(first, key, 300, FOLDER_PAGE_SIZE)).toBe(44)
    expect(nextPage(first, key, 300, FOLDER_PAGE_SIZE)).toEqual({ key, limit: 300 })
    // An answer change falls back to the caller's size, not the shared 40.
    expect(shownLimit({ key, limit: 300 }, pagingKey('', 9, 0), 300, FOLDER_PAGE_SIZE))
      .toBe(256)
    expect(shownLimit(firstPage(key), key, 300)).toBe(40)
  })

  it('a changed answer resets at the shared page size', () => {
    const key = pagingKey('', 300, 0)
    expect(shownLimit(firstPage(key), key, 300)).toBe(RESULT_PAGE_SIZE)
    expect(remainingCount(firstPage(key), key, 300)).toBe(260)
    expect(nextPage(firstPage(key), key, 300)?.limit).toBe(80)
    expect(shownLimit({ key, limit: 200 }, pagingKey('data', 7, 0), 300)).toBe(RESULT_PAGE_SIZE)
  })

  it('the pager wording and the narrow-pane rhythm are shared', () => {
    const en = makeTranslator('en')
    expect(en('再显示 {n} 个文件夹…', { n: 42 })).toBe('Show 42 more folders…')
    expect(en('再显示 {n} 个保存的搜索…', { n: 3 })).toBe('Show 3 more saved searches…')
    const css = read('src/styles/tree.css')
    expect(css).toContain('.folders .ft-more-pager')
    expect(css).toContain('min-height: 26px')
  })
})

describe('the four nameless controls now have names', () => {
  it('each input and select is named in the interface language', () => {
    // The import row's name comes from the weak label cache instead of an
    // interpolation on every progress ping; the sentence is unchanged.
    expect(read('src/components/ImportView.tsx')).toContain('aria-label={entryLabel}')
    expect(read('src/lib/importRowLabels.ts')).toContain("t('导入「{title}」'")
    expect(tree()).toContain('aria-label={rowLabels.renameLabel}')
    const batch = read('src/components/BatchEdit.tsx')
    expect((batch.match(/aria-label=\{t\('字段'\)\}/g) ?? [])).toHaveLength(1)
    expect((batch.match(/aria-label=\{t\('值'\)\}/g) ?? [])).toHaveLength(2)
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain("aria-label={t('应用编号')}")
    expect(guide).toContain("aria-label={t('应用密钥')}")
    const en = makeTranslator('en')
    expect(en('给「{name}」改名', { name: 'Reading' })).toBe('Rename "Reading"')
    expect(en('导入「{title}」', { title: 'A Paper' })).toBe('Import "A Paper"')
  })
})
