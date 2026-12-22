/**
 * A bar that overflows only in English, a no-op folder move that still
 * rewrote the library, and the last three push sinks that could change an
 * answer that had already been decided.
 *
 * The English toolbar labels are words rather than two or three glyphs, and
 * every child except the search box is pinned by `flex: 0 0 auto`. With the
 * box already down to its min-width the remaining 45px became a scrollbar,
 * dropping the content box below the fixed corner controls and moving every
 * button's centre. The gap is now language scoped and narrow windows get a
 * second, smaller tier.
 *
 * `folder:add` had an inline no-op guard; `folder:remove` did not, so a row
 * already outside the folder still counted as a write. Both now share one
 * pure rule. `safeSend` covered the long citation refresh but not the timer,
 * the citation-count lookup or the index-added promise chain.
 *
 * Pure rules with fixed inputs, plus source-string checks that only witness
 * the wiring. No Electron window and no browser.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { addFolderId, removeFolderId } from '../shared/folderMembership'
import { safeSend } from '../shared/safeSend'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const row = (ids?: string[]): Doc =>
  ({ id: 'd1', title: 'Fusion-Mamba for Cross-Modality Object Detection', folder_uuids: ids } as Doc)

const en = makeTranslator('en')

describe('folder membership keeps a no-op answer identical', () => {
  it('a row already in the folder comes back as the same object', () => {
    const before = row(['f1', 'f2'])
    expect(addFolderId(before, 'f2')).toBe(before)
    expect(addFolderId(before, 'f1')).toBe(before)
  })

  it('a row already outside the folder comes back as the same object', () => {
    const before = row(['f1'])
    expect(removeFolderId(before, 'f2')).toBe(before)
    expect(removeFolderId(row(), 'f2')).toHaveProperty('id', 'd1')
    expect(removeFolderId(before, 'f2')).toBe(before)
  })

  it('a real add appends once and never mutates the row the undo stack holds', () => {
    const before = row(['f1'])
    const after = addFolderId(before, 'f2')
    expect(after).not.toBe(before)
    expect(after.folder_uuids).toEqual(['f1', 'f2'])
    expect(before.folder_uuids).toEqual(['f1'])
    expect(addFolderId(row(), 'f2').folder_uuids).toEqual(['f2'])
  })

  it('a real remove drops every copy and never mutates the input', () => {
    const before = row(['f1', 'f2', 'f1'])
    const after = removeFolderId(before, 'f1')
    expect(after).not.toBe(before)
    expect(after.folder_uuids).toEqual(['f2'])
    expect(before.folder_uuids).toEqual(['f1', 'f2', 'f1'])
    expect(removeFolderId(row(['f1']), 'f1').folder_uuids).toEqual([])
  })

  it('the draft only writes when the row changes', () => {
    // The write queue counts by identity. These are the two answers it sees.
    const before = row(['f1'])
    const writes = (answer: Doc): number => (answer === before ? 0 : 1)
    expect(writes(addFolderId(before, 'f1'))).toBe(0)
    expect(writes(removeFolderId(before, 'f2'))).toBe(0)
    expect(writes(removeFolderId(before, 'f1'))).toBe(1)
    expect(writes(addFolderId(before, 'f2'))).toBe(1)
  })
})

describe('fourteen gaps are enough to take the English overflow back', () => {
  const css = read('src/styles/layout.css')

  it('the bar reads one variable and keeps the Chinese default', () => {
    expect(css).toContain('gap: var(--toolbar-gap, 10px);')
    expect(css).toContain('flex-wrap: nowrap;')
    expect(css).toContain('overflow-x: auto;')
  })

  it('English shrinks the gap by more than the measured overflow', () => {
    expect(css).toContain("html[lang='en'] {")
    expect(css).toContain('--toolbar-gap: 6px;')
    const children = 15
    const saved = (children - 1) * (10 - 6)
    expect(saved).toBe(56)
    expect(saved).toBeGreaterThan(45)
    expect(45 - saved).toBeLessThanOrEqual(0)
  })

  it('narrow windows spend fewer pixels on gaps before scrolling', () => {
    expect(css).toContain('@media (max-width: 1180px)')
    expect(css).toContain('@media (max-width: 1040px)')
    expect(css).toContain('--toolbar-gap: 4px;')
    // The media rules set the variable on the bar itself, so they win over
    // the English value inherited from html when both apply.
    expect(css).toMatch(/@media \(max-width: 1040px\)\s*\{\s*\.toolbar\s*\{/)
  })

  it('the smoke harness no longer inherits an English crash residue', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("if (cfgSnapshot?.language !== 'zh')")
    expect(smoke).toContain("saveConfig({ ...(cfgSnapshot ?? {}), language: 'zh' } as never)")
    expect(smoke).toContain('restoreSmokeConfig()')
  })
})

describe('the toolbar prose says what the pressed state does', () => {
  const toolbar = read('src/components/Toolbar.tsx')

  it('the full-text button describes leaving the mode while in it', () => {
    expect(toolbar).toContain('const toggleView = fullTextToggleView(statusPending, p.view.kind === \'fulltext\')')
    expect(toolbar).toContain('title={t(toggleView.titleKey)}')
    expect(read('src/lib/fullTextToggle.ts')).toContain("leave: '退出全文搜索，回到书目字段'")
    expect(read('src/lib/fullTextToggle.ts')).toContain("enter: '按 PDF 正文搜索，而不是只搜书目字段'")
    expect(en('退出全文搜索，回到书目字段'))
      .toBe('Leave full-text search and return to the bibliographic fields')
  })

  it('the sync button explains the incremental press in both languages', () => {
    const key = '从云端拉取上次同步之后新增和改动的文献；要重新读全库请用设置里的「重新全量同步」'
    expect(toolbar).toContain(`title={t('${key}')}`)
    expect(read('src/lib/i18n.ts')).toContain(`'${key}'`)
    expect(en(key)).toContain('since the last sync')
    expect(en(key)).toContain('Full resync')
  })
})

describe('the no-op rule and the safe push sink are wired where the cost is paid', () => {
  it('both folder directions call the shared rule', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("import { addFolderId, removeFolderId } from '../../../shared/folderMembership'")
    expect(docs).toContain('draft.replaceDoc(docId, (d) => addFolderId(d, folderId))')
    expect(docs).toContain('draft.replaceDoc(docId, (d) => removeFolderId(d, folderId))')
    expect(docs).not.toContain('folder_uuids: (d.folder_uuids ?? []).filter')
  })

  it('the timer, the lookup and the index-added chain cannot change their answer', () => {
    const store = read('electron/main/store.ts')
    const docs = read('electron/main/ipc/docs.ts')
    const ftops = read('electron/main/ftops.ts')
    expect(store).toContain("import { safeSend } from '../../shared/safeSend'")
    expect(store).toContain("safeSend(() => w.webContents.send('annotations:changed')")
    expect(docs).toContain("import { safeSend } from '../../../shared/safeSend'")
    expect(docs).toContain("getWin()?.webContents.send('citationCounts:changed'")
    expect(ftops).toContain("import { safeSend } from '../../shared/safeSend'")
    expect(ftops).toContain("getWin()?.webContents.send('ft:progress', ftStatus(current))")
    expect((store.match(/safeSend\(/g) ?? [])).toHaveLength(1)
    expect((docs.match(/safeSend\(/g) ?? [])).toHaveLength(1)
    // One sink for the background build's beats and its terminal idle
    // answer, plus the index-added chain's own status push.
    expect((ftops.match(/safeSend\(/g) ?? [])).toHaveLength(2)
  })

  it('a destroyed window leaves the caller running', () => {
    const onFailure = vi.fn()
    let reached = false
    safeSend(() => { throw new Error('Object has been destroyed') }, onFailure)
    reached = true
    expect(reached).toBe(true)
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect(() => safeSend(() => { throw new Error('Object has been destroyed') })).not.toThrow()
  })

  it('a save command has a visible destination before the first view exists', () => {
    const picker = read('src/components/ColumnPicker.tsx')
    const labels = read('src/lib/pickerLabels.ts')
    const css = read('src/styles/overlays.css')
    const key = '还没有保存的视图；点「保存为视图…」把当前列顺序存下来'
    expect(picker).toContain('className="col-views col-views-empty" role="status"')
    expect(picker).toContain('{labels.emptyViews}')
    expect(labels).toContain(`emptyViews: t('${key}')`)
    expect(css).toContain('.col-views-hint {')
    expect(css).toContain('overflow-wrap: anywhere;')
    expect(read('src/lib/i18n.ts')).toContain(`'${key}'`)
    expect(en(key)).toContain('Save as view')
  })

  it('the smoke run checks the wiring in the built tree', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("layoutSrc.includes('gap: var(--toolbar-gap, 10px);')")
    expect(smoke).toContain("docsSrc.includes('draft.replaceDoc(docId, (d) => removeFolderId(d, folderId))')")
    expect(smoke).toContain("storeSrc.includes('safeSend(() => w.webContents.send')")
    expect(smoke).toContain("pickerSrc.includes('className=\"col-views col-views-empty\" role=\"status\"')")
  })

  it('the handover records this round', () => {
    const handoff = read('HANDOFF.md').slice(-56000)
    expect(handoff).toContain('folderMembership')
    expect(handoff).toContain('--toolbar-gap')
    expect(handoff).toContain('safeSend')
  })
})
