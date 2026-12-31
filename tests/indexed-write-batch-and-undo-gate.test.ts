/**
 * This round's surfaces: one indexed draft per queued write batch, one undo
 * step at a time, and a save state that stays readable instead of dimming a
 * whole candidate row.
 *
 * The draft and the gate are pure modules with injectable answers, so the
 * index-reuse counts, the O(1) rollback and the double-press case are real
 * behaviour checks. The contrast numbers come from the actual theme tokens
 * and the actual CSS block, not from a hardcoded palette.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createLibraryWriteDraft,
  libraryWriteChanged,
  WRITE_BATCH_YIELD_EVERY,
  WRITE_PHASE_YIELDS,
  writeYieldPoints,
  yieldsForBatch
} from '../shared/libraryWriteDraft'
import { createUndoGate } from '../src/lib/undoStep'
import { makeTranslator } from '../src/lib/i18n'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = rootUp()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

type Row = { id: string; title: string; starred?: boolean }
const lib = (n: number) => ({
  docs: Array.from({ length: n }, (_, i) => ({ id: `d${i}`, title: `Paper ${i}` })) as Row[]
})

describe('one indexed draft replaces a full-table scan per queued edit', () => {
  it('answers every lookup exactly like findIndex, including duplicates', () => {
    const store = lib(40)
    store.docs[7] = { id: 'd3', title: 'duplicate id' }
    const draft = createLibraryWriteDraft(store)
    const byFind = (id: string) => store.docs.findIndex((d) => d.id === id)
    for (const id of ['d0', 'd3', 'd39', 'missing', '']) {
      expect(draft.indexOfDoc(id)).toBe(byFind(id))
      expect(draft.hasDoc(id)).toBe(byFind(id) >= 0)
      expect(draft.docById(id)).toBe(store.docs[byFind(id)])
    }
    expect(draft.indexOfDoc('d3')).toBe(3)
  })

  it('builds the index once for a hundred cell writes, then keeps it valid', () => {
    const store = lib(5700)
    const draft = createLibraryWriteDraft(store)
    for (let i = 0; i < 100; i++) {
      const id = `d${i * 37}`
      const next = draft.replaceDoc(id, (d) => ({ ...d, starred: true }))
      expect(next?.starred).toBe(true)
    }
    expect(draft.rebuilds()).toBe(1)
    expect(store.docs[37]?.starred).toBe(true)
    expect(store.docs[36]?.starred).toBeUndefined()
    expect(store.docs).toHaveLength(5700)
    expect(draft.indexOfDoc('d5699')).toBe(5699)
  })

  it('批量追加复用队列私有数组，不扫描已有行，也不修改读快照', () => {
    const snapshot = Object.freeze(lib(5700).docs.map((row) => Object.freeze(row)))
    let reads = 0
    const docs = new Proxy<Row[]>([...snapshot], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++
        return Reflect.get(target, key, receiver)
      }
    })
    const store = { docs, folders: [] }
    const draft = createLibraryWriteDraft(store)
    expect(draft.indexOfDoc('d0')).toBe(0)
    reads = 0
    for (let i = 0; i < 100; i++) {
      const before = { ...store }
      const writes = draft.writes()
      draft.begin()
      draft.addDoc({ id: `new${i}`, title: 'Added' })
      draft.commit()
      expect(store.docs === docs).toBe(true)
      expect(draft.indexOfDoc(`new${i}`)).toBe(snapshot.length + i)
      expect(libraryWriteChanged(before, store, writes, draft.writes())).toBe(true)
    }
    expect(reads).toBe(0)
    expect(draft.rebuilds()).toBe(1)
    expect(draft.writes()).toBe(100)
    expect(docs).toHaveLength(5800)
    draft.begin()
    draft.replaceDoc('d0', (d) => ({ ...d, starred: true }))
    draft.commit()
    expect(docs[0]?.starred).toBe(true)
    expect(snapshot[0]?.starred).toBeUndefined()
    expect(snapshot).toHaveLength(5700)
  })

  it('失败时逆序撤销追加和连续替换，保留已提交行并允许重试', () => {
    const store = { ...lib(1), folders: [] }
    const draft = createLibraryWriteDraft(store)
    const kept = { id: 'kept', title: 'Committed' }
    draft.begin()
    draft.addDoc(kept)
    draft.commit()
    expect(draft.rebuilds()).toBe(0)
    const before = { ...store }
    const writes = draft.writes()
    draft.begin()
    draft.replaceDoc('kept', (d) => ({ ...d, title: 'First' }))
    draft.replaceDoc('kept', (d) => ({ ...d, title: 'Second' }))
    draft.addDoc({ id: 'temp', title: 'Temporary' })
    draft.replaceDoc('temp', (d) => ({ ...d, id: 'renamed' }))
    draft.addDoc({ id: 'kept', title: 'Duplicate' })
    expect(draft.indexOfDoc('kept')).toBe(1)
    expect(draft.indexOfDoc('renamed')).toBe(2)
    expect(draft.writes()).toBe(6)
    draft.rollback()
    expect(store.docs).toBe(before.docs)
    expect(store.docs).toHaveLength(2)
    expect(draft.docById('kept')).toBe(kept)
    expect(draft.hasDoc('temp')).toBe(false)
    expect(draft.hasDoc('renamed')).toBe(false)
    expect(draft.writes()).toBe(1)
    expect(libraryWriteChanged(before, store, writes, draft.writes())).toBe(false)
    draft.begin()
    draft.addDoc({ id: 'temp', title: 'Retry' })
    draft.commit()
    expect(draft.indexOfDoc('temp')).toBe(2)
    expect(draft.writes()).toBe(2)
  })

  it('removeDoc 换数组前后的追加与替换分别撤销，不污染下一次提交', () => {
    const store = lib(2)
    const original = store.docs
    const first = original[0]!
    const draft = createLibraryWriteDraft(store)
    draft.begin()
    draft.addDoc({ id: 'd0', title: 'Duplicate' })
    draft.addDoc({ id: 'left', title: 'Before removal' })
    expect(draft.removeDoc('d0')).toBe(true)
    const next = store.docs
    expect(next).not.toBe(original)
    expect(draft.indexOfDoc('d0')).toBe(1)
    draft.replaceDoc('d0', (d) => ({ ...d, title: 'Changed' }))
    draft.addDoc({ id: 'right', title: 'After removal' })
    expect(draft.indexOfDoc('right')).toBe(3)
    draft.rollback()
    expect(original).toHaveLength(2)
    expect(next.map((d) => d.title)).toEqual(['Paper 1', 'Duplicate', 'Before removal'])
    expect(store.docs).toBe(original)
    expect(draft.docById('d0')).toBe(first)
    expect(draft.indexOfDoc('d1')).toBe(1)
    expect(draft.hasDoc('left')).toBe(false)
    expect(draft.hasDoc('right')).toBe(false)
    expect(draft.writes()).toBe(0)
    draft.begin()
    draft.removeDoc('d0')
    const remaining = store.docs
    draft.addDoc(first)
    draft.commit()
    expect(store.docs).toBe(remaining)
    expect(draft.indexOfDoc('d0')).toBe(1)
    expect(draft.writes()).toBe(2)
  })

  it('重复 id 改名后，旧 id 和目标 id 都命中第一行', () => {
    const store = lib(2)
    const draft = createLibraryWriteDraft(store)
    draft.begin()
    draft.addDoc({ id: 'd0', title: 'Duplicate' })
    expect(draft.indexOfDoc('d0')).toBe(0)
    draft.replaceDoc('d0', (d) => ({ ...d, id: 'd1' }))
    expect(draft.indexOfDoc('d0')).toBe(2)
    expect(draft.indexOfDoc('d1')).toBe(0)
    draft.commit()
  })

  it('keeps the index honest across shape edits and direct array replacements', () => {
    const store = lib(6)
    const draft = createLibraryWriteDraft(store)
    expect(draft.indexOfDoc('d5')).toBe(5)
    draft.addDoc({ id: 'new', title: 'Added' })
    expect(draft.indexOfDoc('new')).toBe(6)
    expect(draft.rebuilds()).toBe(1)
    expect(draft.removeDoc('d0')).toBe(true)
    expect(draft.removeDoc('d0')).toBe(false)
    expect(draft.indexOfDoc('d1')).toBe(0)
    expect(draft.indexOfDoc('new')).toBe(5)
    // A mutator that assigns the array directly is noticed at the next ask.
    store.docs = store.docs.filter((d) => d.id !== 'd3')
    expect(draft.indexOfDoc('d4')).toBe(2)
    expect(draft.rebuilds()).toBeGreaterThan(1)
  })

  it('updates the index when a replacement changes the row id', () => {
    const store = lib(3)
    const draft = createLibraryWriteDraft(store)
    draft.replaceDoc('d1', (d) => ({ ...d, id: 'renamed' }))
    expect(draft.indexOfDoc('d1')).toBe(-1)
    expect(draft.indexOfDoc('renamed')).toBe(1)
    expect(draft.rebuilds()).toBe(1)
  })

  it('rolls back cell writes in reverse without discarding earlier edits', () => {
    const store = lib(4)
    const draft = createLibraryWriteDraft(store)
    draft.begin()
    draft.replaceDoc('d0', (d) => ({ ...d, starred: true }))
    draft.commit()
    draft.begin()
    draft.replaceDoc('d1', (d) => ({ ...d, starred: true }))
    draft.replaceDoc('d2', (d) => ({ ...d, starred: true }))
    draft.rollback()
    expect(store.docs.map((d) => d.starred ?? false)).toEqual([true, false, false, false])
    expect(draft.indexOfDoc('d2')).toBe(2)
  })

  it('counts the event-loop turns a long batch needs', () => {
    expect(WRITE_BATCH_YIELD_EVERY).toBe(8)
    expect([0, 1, 7, 8, 9, 16, 17, 100].map((n) => yieldsForBatch(n)))
      .toEqual([0, 0, 0, 0, 1, 1, 2, 12])
    expect(yieldsForBatch(100, Infinity)).toBe(0)
    expect(yieldsForBatch(-1)).toBe(0)
  })

  it('describes the two write-phase turns as well as the mutator gaps', () => {
    expect(WRITE_PHASE_YIELDS).toBe(2)
    expect(writeYieldPoints(1)).toEqual([
      { at: 'before-write', index: 1 },
      { at: 'after-write', index: 1 }
    ])
    expect(writeYieldPoints(17)).toEqual([
      { at: 'mutator', index: 8 },
      { at: 'mutator', index: 16 },
      { at: 'before-write', index: 17 },
      { at: 'after-write', index: 17 }
    ])
    expect(writeYieldPoints(0)).toEqual([])
    for (const n of [1, 7, 8, 9, 16, 17, 100]) {
      const points = writeYieldPoints(n)
      expect(points.filter((p) => p.at === 'mutator')).toHaveLength(yieldsForBatch(n))
      expect(points).toHaveLength(yieldsForBatch(n) + WRITE_PHASE_YIELDS)
    }
    expect(writeYieldPoints(-1)).toEqual([])
    expect(writeYieldPoints(9, Infinity)).toEqual([])
  })
})

describe('a queued batch shares the draft and yields between groups', () => {
  it('the queue passes the draft to every mutator and keeps one atomic write', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('createLibraryWriteDraft(lib)')
    // 批内直接存变换函数，各调用方从共享的提交结果取回自己的错误。
    expect(src).toContain('async function flushLibraryEdits(batch: LibraryEdit[])')
    expect(src).toContain('const index = edits.push(mutate) - 1')
    expect(src).toContain('batch[i]!(lib, draft)')
    expect(src).toContain('if (failed.has(index)) throw failed.get(index)')
    expect(src).toContain('writeYieldPoints(batch.length)')
    expect(src).toContain('mutatorYields.has(i)')
    expect(src).toContain('await new Promise<void>((r) => setImmediate(r))')
    expect(src).toContain('draft.rollback()')
    expect(src).toContain('if (changed) await atomicWriteLibraryAsync(lib)')
    expect(src).not.toContain('let lib = libraryForWrite()')
  })

  it('the four IPC write channels no longer walk the whole table for one row', () => {
    const docs = read('electron/main/ipc/docs.ts')
    const files = read('electron/main/ipc/files.ts')
    expect(docs).not.toContain('lib.docs.findIndex')
    expect(files).not.toContain('lib.docs.findIndex')
    expect(docs).toContain('const row = patchedRow(found, updated)')
    expect(docs).toContain('if (found) draft.replaceDoc(id, () => row)')
    expect(docs).toContain('else draft.addDoc(row)')
    expect(docs).toContain('if (!draft.hasDoc(doc.id)) draft.addDoc(doc)')
    expect(docs).toContain('const found = draft.docById(id)')
    expect(files).toContain('indexed = draft.replaceDoc(docId')
    expect(files).toContain('draft.replaceDoc(id, (d) => ({ ...d, localPdf: to }))')
    expect(read('tests/main-ipc-files.test.ts')).toContain('createLibraryWriteDraft(lib)')
    expect(read('tests/trash-restore.test.ts')).toContain('createLibraryWriteDraft(lib)')
  })

  it('the write phase is bracketed by turns and leaves a stamp-checked cache', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('function rememberLibraryWrite(lib: Library): void')
    expect(src).toContain('const stamp = fileStamp(libFile())')
    expect(src).toContain('{ stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }')
    expect(src).toContain('rememberLibraryWrite(lib)\n  await new Promise<void>((r) => setImmediate(r))')
    // one before the stringify, one after the rename, plus the mutator gap
    expect(src.match(/await new Promise<void>\(\(r\) => setImmediate\(r\)\)/g)).toHaveLength(3)
    expect(src).not.toContain('a coarse filesystem clock must never be able to make a write invisible')
  })
})

describe('one undo step at a time, with a name for the in-flight state', () => {
  it('a second claim in the same tick is refused and finally releases the gate', () => {
    const gate = createUndoGate()
    expect(gate.busy()).toBe(false)
    expect(gate.claim()).toBe(true)
    expect(gate.claim()).toBe(false)
    expect(gate.busy()).toBe(true)
    gate.release()
    expect(gate.busy()).toBe(false)
    expect(gate.claim()).toBe(true)
  })

  it('the hook claims before the first await and always releases in finally', () => {
    const hook = read('src/lib/hooks/useUndo.ts')
    expect(hook).toContain('createUndoGate()')
    expect(hook).toContain('if (!top || !gate.current.claim()) return')
    expect(hook.indexOf('gate.current.claim()')).toBeLessThan(hook.indexOf('await raceUndoStep(top.run, top.budgetMs)'))
    expect(hook).toContain('gate.current.release()')
    expect(hook).toContain('setUndoing(false)')
    expect(hook).toContain('raceUndoStep(top.run, top.budgetMs)')
    expect(hook).toContain('onError(e)')
    expect(hook).toContain('return { undo, undoing, pushUndo, doUndo, undoRef }')
  })

  it('the menu says what is happening and the label is translated', () => {
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain('undoing: boolean')
    expect(bar).toContain("? t('撤销中…')")
    expect(bar).toContain('disabled: !p.undoLabel || p.undoing')
    expect(read('src/components/AppHeader.tsx')).toContain('undoing={undoing}')
    expect(makeTranslator('en')('撤销中…')).toBe('Undoing…')
    expect(makeTranslator('zh')('撤销中…')).toBe('撤销中…')
  })
})

describe('the saving candidate row stays at AA contrast', () => {
  const luminance = (hex: string): number => {
    const ch = (i: number) => {
      const v = parseInt(hex.replace('#', '').slice(i, i + 2), 16) / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4)
  }
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi! + 0.05) / (lo! + 0.05)
  }
  const token = (css: string, name: string): string => {
    const m = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
    if (!m) throw new Error('missing ' + name)
    return m[1]!
  }
  const blend = (fg: string, bg: string, alpha: number): string => {
    const ch = (s: string, i: number) => parseInt(s.replace('#', '').slice(i, i + 2), 16)
    return '#' + [0, 2, 4].map((i) =>
      Math.round(alpha * ch(fg, i) + (1 - alpha) * ch(bg, i)).toString(16).padStart(2, '0')
    ).join('')
  }
  const themes = () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    return [css.slice(0, split), css.slice(split)]
  }

  it('title, year and the inset rule clear 4.5:1 / 3:1 on every surface', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(
      css.indexOf(".cand-row[aria-disabled='true'] {"),
      css.indexOf('}', css.indexOf(".cand-row[aria-disabled='true'] {")) + 1
    )
    expect(block).toContain('box-shadow: inset 3px 0 0 var(--fg-dim)')
    expect(block).toContain('cursor: progress')
    expect(block).not.toContain('opacity')
    const start = css.indexOf('.cand-row:hover .n,')
    const hover = css.slice(start, css.indexOf('}', start) + 1)
    expect(hover).toContain('color: var(--fg);')
    expect(hover).toContain('.cand-row:focus-visible .n')
    expect(hover).toContain(".cand-row:active:not([aria-disabled='true']) .n")
    for (const theme of themes()) {
      for (const surface of ['panel', 'cand-hover']) {
        const bg = token(theme, surface)
        // The hover row takes --fg for its secondary line, so both surfaces
        // clear AA for every piece of text on them.
        expect(ratio(token(theme, 'fg'), bg)).toBeGreaterThanOrEqual(4.5)
        expect(ratio(token(theme, 'fg-dim'), bg)).toBeGreaterThanOrEqual(3)
        // The old 0.45 opacity really did fail AA on the same surfaces.
        expect(ratio(blend(token(theme, 'fg'), bg, 0.45), bg)).toBeLessThan(4.5)
        expect(ratio(blend(token(theme, 'fg-dim'), bg, 0.45), bg)).toBeLessThan(4.5)
      }
      expect(ratio(token(theme, 'fg-dim'), token(theme, 'panel')))
        .toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the row still announces its state and its action in the accessibility tree', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    const row = panel.slice(panel.indexOf('className="cand-row"')).slice(0, 800)
    expect(row).toContain('aria-disabled={saving}')
    expect(panel).toContain('<div className="cand-box" aria-busy={saving}>')
    expect(row).toContain('aria-label={label}')
    expect(panel).toContain('candidateRowLabel(saving, t, c.title)')
    expect(row).toContain('role="button"')
    expect(row).toContain('tabIndex={0}')
  })
})
