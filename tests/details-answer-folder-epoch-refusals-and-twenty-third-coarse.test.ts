/**
 * The four surfaces this pass closed.
 *
 * - `doc:patch` answers with the whole cloud record. The details pane merged
 *   it into the row captured at press time and App replaced the current row
 *   with that snapshot, rolling back anything written during the cloud's
 *   minute-long answer. `applyDetailsAnswer` folds the answer into the row
 *   that is current in the state updater, the same rule the main process uses
 *   on disk.
 * - The pane bounds its own folder wait, but App's invoke cannot be cancelled.
 *   `createFolderPressEpoch` makes only the latest press on one
 *   paper-and-folder pair own the row edit.
 * - Two local busy gates swallowed a tag commit and a dropdown press in
 *   silence. `pressRefusal` gives that press one deduplicated error line.
 * - The twenty-third coarse pass raises the last generic ~29px buttons to
 *   44px on touch screens.
 *
 * The answer rule, the epoch model and the refusal rule are pure. The rest
 * are source-level guards for the wiring, the dictionary, CSS, the tsconfig
 * whitelist and the handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyDetailsAnswer } from '../shared/detailsAnswer'
import { createFolderPressEpoch } from '../src/lib/folderAnswer'
import { pressRefusal } from '../src/lib/busyRefusal'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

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
const app = () => readAppSource(read)
const panel = () => read('src/components/DetailsPanel.tsx')
const css = () => read('src/styles/first-run.css')
const dictionary = () => read('src/lib/i18n.ts')
const handoff = () => read('HANDOFF.md')

const row = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, title: id, ...extra })

describe('a details answer merges into the row that is current now', () => {
  it('an answer that changes nothing hands back the very same array', () => {
    const current = [
      row('a', { starred: true, tags: ['kept'] }),
      row('b', { localPdf: 'b.pdf' })
    ]
    expect(applyDetailsAnswer(current, row('a', { starred: true, tags: ['kept'] }))).toBe(current)
  })

  it('an unknown id neither appends a row nor reorders the table', () => {
    const current = [row('a'), row('b')]
    expect(applyDetailsAnswer(current, row('missing', { starred: true }))).toBe(current)
  })

  it('fields written during the cloud answer survive when the answer omits them', () => {
    const started = row('a', { starred: false, tags: ['old'] })
    const current = [row('a', { starred: true, tags: ['new'], folder_uuids: ['f'] }), row('b')]
    const answer = row('a', { starred: false, tags: ['old'], title: 'cloud title' })
    const next = applyDetailsAnswer(current, answer)
    expect(next.map((d) => d.id)).toEqual(['a', 'b'])
    expect(next[0]).toEqual({
      ...current[0],
      starred: false,
      tags: ['old'],
      title: 'cloud title'
    })
    expect(next[0]!.folder_uuids).toEqual(['f'])
    expect(next[1]).toBe(current[1])
    expect(next).not.toBe(current)
    // The old shape would have replaced the row with the captured snapshot.
    const old = current.map((x) => (x.id === started.id ? { ...started, ...answer } : x))
    expect(old[0]!.folder_uuids).toBeUndefined()
  })

  it('the cloud reply still wins for the fields it does carry', () => {
    const current = [row('a', { title: 'local', year: 2024, abstract: 'kept' })]
    const next = applyDetailsAnswer(current, row('a', { title: 'cloud', year: 2025 }))
    expect(next[0]!.title).toBe('cloud')
    expect(next[0]!.year).toBe(2025)
    expect(next[0]!.abstract).toBe('kept')
  })

  it('a row the answer does not name keeps its object identity', () => {
    const b = row('b', { tags: ['b'] })
    const c = row('c', { tags: ['c'] })
    const next = applyDetailsAnswer([row('a'), b, c], row('a', { starred: true }))
    expect(next[1]).toBe(b)
    expect(next[2]).toBe(c)
  })

  it('an empty table stays empty', () => {
    const empty: Doc[] = []
    expect(applyDetailsAnswer(empty, row('a'))).toBe(empty)
  })
})

describe('only the latest press on one folder owns its answer', () => {
  it('one claim is current until another claim takes its place', () => {
    const epoch = createFolderPressEpoch()
    const at = epoch.claim('paper', 'folder')
    expect(epoch.isCurrent('paper', 'folder', at)).toBe(true)
    const next = epoch.claim('paper', 'folder')
    expect(next).toBeGreaterThan(at)
    expect(epoch.isCurrent('paper', 'folder', at)).toBe(false)
    expect(epoch.isCurrent('paper', 'folder', next)).toBe(true)
  })

  it('a different folder or a different paper leaves the claim alone', () => {
    const epoch = createFolderPressEpoch()
    const at = epoch.claim('paper', 'folder-a')
    const otherFolder = epoch.claim('paper', 'folder-b')
    const otherPaper = epoch.claim('other-paper', 'folder-a')
    expect(epoch.isCurrent('paper', 'folder-a', at)).toBe(true)
    expect(epoch.isCurrent('paper', 'folder-b', otherFolder)).toBe(true)
    expect(epoch.isCurrent('other-paper', 'folder-a', otherPaper)).toBe(true)
    expect(new Set([at, otherFolder, otherPaper]).size).toBe(3)
  })

  it('switching away and back does not revoke an in-flight answer', () => {
    const epoch = createFolderPressEpoch()
    const at = epoch.claim('paper', 'folder')
    epoch.claim('other-paper', 'folder')
    epoch.claim('paper', 'folder-b')
    expect(epoch.isCurrent('paper', 'folder', at)).toBe(true)
  })

  it('an answer without a claim never writes the row', () => {
    const epoch = createFolderPressEpoch()
    expect(epoch.isCurrent('paper', 'folder', 0)).toBe(false)
    expect(epoch.isCurrent('paper', 'folder', 1)).toBe(false)
    expect(epoch.isCurrent('paper', 'folder', Number.NaN)).toBe(false)
  })

  it('ids that would collide under string concatenation stay separate', () => {
    const epoch = createFolderPressEpoch()
    const at = epoch.claim('a:b', 'c')
    const other = epoch.claim('a', 'b:c')
    expect(at).not.toBe(other)
    expect(epoch.isCurrent('a:b', 'c', at)).toBe(true)
    expect(epoch.isCurrent('a', 'b:c', other)).toBe(true)
  })

  it('a late answer is superseded exactly when a second press happened', () => {
    const epoch = createFolderPressEpoch()
    const first = epoch.claim('paper', 'folder')
    const applyFirst = () => epoch.isCurrent('paper', 'folder', first)
    expect(applyFirst()).toBe(true)
    epoch.claim('paper', 'folder')
    expect(applyFirst()).toBe(false)
  })
})

describe('a refused press gets one line, not silence', () => {
  it('only a busy gate with a different line owes an answer', () => {
    const text = '上一次改动还在保存，稍后再试'
    expect(pressRefusal(false, null, text)).toBeNull()
    expect(pressRefusal(true, null, text)).toEqual({ text, kind: 'err' })
    expect(pressRefusal(true, '保存失败', text)).toEqual({ text, kind: 'err' })
    expect(pressRefusal(true, text, text)).toBeNull()
    expect(pressRefusal(false, text, text)).toBeNull()
  })

  it('a repeated press does not rebuild the pane for the same line', () => {
    const text = '上一次文件夹修改还在进行，稍后再试'
    const first = pressRefusal(true, null, text)
    expect(first).not.toBeNull()
    expect(pressRefusal(true, first!.text, text)).toBeNull()
  })

  it('both refusal sentences are whole dictionary keys in both languages', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    for (const text of [
      '上一次改动还在保存，稍后再试',
      '上一次文件夹修改还在进行，稍后再试'
    ]) {
      expect(keys.has(text), text).toBe(true)
      expect(zh(text)).toBe(text)
      expect(en(text)).not.toBe(text)
      expect(en(text)).toMatch(/moment/)
    }
  })
})

describe('wiring, dictionary, touch geometry and conventions', () => {
  it('App folds the answer in the updater and keeps the four stable callbacks', () => {
    const src = app()
    expect(src).toContain('import { applyDetailsAnswer } from \'../../../shared/detailsAnswer\'')
    expect(src).toContain('const detailsSaved = useCallback(')
    expect(src).toContain('const docs = applyDetailsAnswer(l.docs, d)')
    expect(src).toContain('return docs === l.docs ? l : { ...l, docs }')
    expect(src).toContain('onSaved={detailsSaved}')
    expect(src).not.toContain('x.id === d.id ? d : x')
  })

  it('the three pane writers hand the cloud reply itself to onSaved', () => {
    const src = panel()
    expect((src.match(/onSaved\(updated\)/g) ?? []).length).toBe(3)
    expect(src).not.toContain('onSaved({ ...doc, ...updated })')
  })

  it('the folder delegate claims a press and gates only the row edit', () => {
    const src = app()
    expect(src).toContain('import { createFolderPressEpoch } from \'../folderAnswer\'')
    expect(src).toContain('useRef(createFolderPressEpoch())')
    expect(src).toContain('const press = folderPressEpoch.current.claim(id, fid)')
    expect(src).toContain('if (!folderPressEpoch.current.isCurrent(id, fid, press)) return')
    const body = src.slice(src.indexOf('const detailsToggleFolder = useCallback('))
    expect(body.indexOf('const press = folderPressEpoch.current.claim(id, fid)')).toBeLessThan(
      body.indexOf('if (has) await window.api.removeFromFolder(fid, id)')
    )
    expect(body.indexOf('if (!folderPressEpoch.current.isCurrent(id, fid, press)) return')).toBeGreaterThan(
      body.indexOf('if (has) await window.api.removeFromFolder(fid, id)')
    )
    // The failure line still belongs to the selection that started the press.
    expect(body).toContain('selectionAnswer(id, at, selScope.current.current(), selScope.current.epoch()).mentionThis')
    // A second ceiling would swallow a real late library edit.
    expect(body.slice(0, body.indexOf('setLib((l)'))).not.toContain('raceWithTimeout')
  })

  it('the two busy gates keep their existing shape and gain a refusal line', () => {
    const src = panel()
    expect(src).toContain('import { pressRefusal } from \'../lib/busyRefusal\'')
    expect(src).toContain('if (flagsBusy) return')
    expect(src.match(/disabled=\{flagsBusy\}/g)).toHaveLength(2)
    expect(src).toContain('aria-busy={flagsBusy}')
    expect(src).toContain('const refusal = pressRefusal(flagsBusy')
    expect(src).toContain('const refusal = pressRefusal(folderBusy')
    expect(src).toContain('if (refusal) setMsg(refusal)')
    // smoke counts the panel's document-scope guards; no new ones here.
    expect((src.match(/scope\.current\.isCurrent\(/g) ?? []).length).toBe(15)
    expect((src.match(/const id = doc\.id/g) ?? []).length).toBe(4)
  })

  it('the dictionary holds the two whole sentences', () => {
    const src = dictionary()
    expect(src).toContain("'上一次改动还在保存，稍后再试': 'Still saving the previous change, try again in a moment'")
    expect(src).toContain("'上一次文件夹修改还在进行，稍后再试': 'Still changing folders, try again in a moment'")
  })

  it('the twenty-third coarse pass grows only the last generic buttons', () => {
    const src = css()
    const coarse = src.slice(src.indexOf('@media (pointer: coarse)'))
    const added = coarse.slice(coarse.indexOf('/* Twenty-third pass'))
    const rule = added.slice(added.indexOf('.toolbar button,'), added.indexOf('}') + 1)
    expect(added).toContain('/* Twenty-third pass')
    expect(rule).toContain('.toolbar button,')
    expect(rule).toContain('.col-picker-foot button {')
    expect(rule).toContain('min-height: 44px;')
    expect(rule).not.toContain('min-width')
    const mouse = src.slice(0, src.indexOf('@media (pointer: coarse)'))
    expect(mouse).not.toContain('/* Twenty-third pass')
    expect(mouse).not.toContain('.col-picker-foot button')
  })

  it('the pure modules are whitelisted and the handoff records all four surfaces', () => {
    const whitelist = read('tsconfig.node.json')
    expect(whitelist).toContain('"src/lib/folderAnswer.ts"')
    expect(whitelist).toContain('"src/lib/busyRefusal.ts"')
    // The tail of §8.11 grows with every pass; keep the same headroom as the
    // other convention-window guard instead of a tight character budget.
    const notes = handoff().slice(handoff().lastIndexOf('## 9. 当前的取舍与边界') - 64000)
    expect(notes).toContain('applyDetailsAnswer')
    expect(notes).toContain('createFolderPressEpoch')
    expect(notes).toContain('pressRefusal')
    expect(notes).toContain('第二十三批 coarse 触控')
  })
})
