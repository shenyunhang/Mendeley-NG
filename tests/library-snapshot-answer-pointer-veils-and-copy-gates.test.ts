/**
 * Four boundaries this pass closed, each with a rule that can be read on its
 * own.
 *
 * - Three full-library cache reads ended with `setLib(res)`, a whole-table
 *   replacement from a snapshot taken before any local edit made while the
 *   invoke was in flight. `librarySnapshot.ts` answers the same three-way
 *   question a pull answers, and only when a local write happened.
 * - Four modal veils were the last surfaces reading `onMouseDown` to dismiss.
 *   A finger has no `mousedown` until Chromium decides a tap completed.
 * - The citation card and the first-run guide had two clipboard channels
 *   without a claim: a second press during the first invoke could own the
 *   status line. `clipboardGate.ts` is the one answer for that window.
 * - The table header followed every scroll event by writing `scrollLeft`,
 *   even when the value had not changed, forcing layout on top of the
 *   virtualiser's own work.
 *
 * Pure rules are checked against the old behaviour and against event grids;
 * the rest are source-level guards for the wiring, the touch targets, the
 * node whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createLibrarySnapshotReads,
  shouldSyncHorizontalScroll,
  snapshotDocsAnswer,
  snapshotFoldersAnswer,
  snapshotLibraryAnswer
} from '../src/lib/librarySnapshot'
import type { Doc, Folder, Library } from '../shared/types'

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

type Row = { id: string; title?: string; starred?: boolean }
const doc = (id: string, extra: Partial<Row> = {}): Doc =>
  ({ id, ...extra } as Doc)
const folder = (id: string, name = id): Folder => ({ id, name } as Folder)
const docs = (...rows: Doc[]) => rows
const lib = (d: Doc[], f: Folder[] = [], syncedAt = 'after'): Library =>
  ({ docs: d, folders: f, syncedAt })

/** The old ending of the rename and both undo chains. */
const oldWholeTableAnswer = (proposed: readonly Doc[]): Doc[] => [...proposed]

describe('the reads controller', () => {
  it('an un contested read does not ask for a reconcile, a local write does', () => {
    const reads = createLibrarySnapshotReads()
    const claim = reads.claim()
    expect(reads.needsReconcile(claim)).toBe(false)
    expect(reads.mayApply(claim)).toBe(true)
    reads.localWrite()
    expect(reads.needsReconcile(claim)).toBe(true)
    expect(reads.mayApply(claim)).toBe(true)
  })

  it('a claim taken after the write is uncontested, and an older one is not', () => {
    const reads = createLibrarySnapshotReads()
    const first = reads.claim()
    reads.localWrite()
    const second = reads.claim()
    expect(reads.needsReconcile(first)).toBe(true)
    expect(reads.needsReconcile(second)).toBe(false)
    reads.localWrite()
    expect(reads.needsReconcile(second)).toBe(true)
  })

  it('overlapping reads each keep their own claim and both may apply', () => {
    const reads = createLibrarySnapshotReads()
    const a = reads.claim()
    const b = reads.claim()
    reads.localWrite()
    expect(reads.needsReconcile(a)).toBe(true)
    expect(reads.needsReconcile(b)).toBe(true)
    expect(reads.mayApply(a)).toBe(true)
    expect(reads.mayApply(b)).toBe(true)
  })

  it('dispose refuses every answer and revive lets a StrictMode mount read again', () => {
    const reads = createLibrarySnapshotReads()
    const claim = reads.claim()
    reads.dispose()
    expect(reads.mayApply(claim)).toBe(false)
    expect(reads.needsReconcile(claim)).toBe(false)
    reads.revive()
    expect(reads.mayApply(claim)).toBe(true)
    reads.dispose()
    reads.dispose()
    expect(reads.mayApply(claim)).toBe(false)
  })

  it('a thousand writes without a read only move the ordinal', () => {
    const reads = createLibrarySnapshotReads()
    for (let i = 0; i < 1000; i++) reads.localWrite()
    const claim = reads.claim()
    reads.localWrite()
    expect(reads.needsReconcile(claim)).toBe(true)
    expect(reads.claim().writes).toBe(1001)
  })
})

describe('the three-way cache answer', () => {
  it('the old replacement really loses a star made while the read was in flight', () => {
    const started = docs(doc('a'))
    const proposed = docs(doc('a', { title: 'from disk' }))
    const current = docs(doc('a', { starred: true }))
    expect(oldWholeTableAnswer(proposed)).toEqual(proposed)
    expect(snapshotDocsAnswer(started, proposed, current))
      .toEqual([doc('a', { title: 'from disk', starred: true })])
  })

  it('a field changed on both sides belongs to the answered file', () => {
    const started = docs(doc('a', { title: 'old' }))
    const proposed = docs(doc('a', { title: 'disk' }))
    const current = docs(doc('a', { title: 'local' }))
    expect(snapshotDocsAnswer(started, proposed, current)).toEqual(proposed)
  })

  it('a row added locally during the read survives', () => {
    const started = docs(doc('a'))
    const proposed = docs(doc('a'), doc('b'))
    const current = docs(doc('a'), doc('restored'))
    const answer = snapshotDocsAnswer(started, proposed, current)
    expect(answer.map((d) => d.id)).toEqual(['a', 'b', 'restored'])
    // A starting row no longer on the current table is a local deletion, not
    // a row to resurrect from the answered file.
    const gone = snapshotDocsAnswer(started, proposed, [])
    expect(gone.map((d) => d.id)).toEqual(['b'])
  })

  it('a row removed on disk is not resurrected by the starting table', () => {
    const started = docs(doc('a'), doc('b'))
    const proposed = docs(doc('a'))
    expect(snapshotDocsAnswer(started, proposed, started).map((d) => d.id)).toEqual(['a'])
  })

  it('no current table means no local edit to protect', () => {
    const started = docs(doc('a'))
    const proposed = docs(doc('a', { starred: true }))
    expect(snapshotDocsAnswer(started, proposed, null)).toEqual(proposed)
  })

  it('folders answer the same question with their own trash rule', () => {
    const started = [folder('f', 'Old')]
    const proposed = [folder('f', 'Old')]
    const current = [folder('f', 'Renamed')]
    expect(snapshotFoldersAnswer(started, proposed, current)).toEqual(current)
    expect(snapshotFoldersAnswer(started, [...proposed, folder('g')], current).map((f) => f.id))
      .toEqual(['f', 'g'])
    expect(snapshotFoldersAnswer(started, [], started)).toEqual([])
  })

  it('the table answer keeps both reconciled sides and the file timestamp', () => {
    const started = lib([doc('a')], [folder('f', 'Old')], 'before')
    const proposed = lib([doc('a'), doc('b')], [folder('f', 'Old'), folder('g')], 'after')
    const current = lib([doc('a', { starred: true }), doc('restored')], [folder('f', 'Renamed')])
    const answer = snapshotLibraryAnswer(started, proposed, current)
    expect(answer.syncedAt).toBe('after')
    expect(answer.docs.map((d) => d.id)).toEqual(['a', 'b', 'restored'])
    expect(answer.docs[0]).toEqual(doc('a', { starred: true }))
    expect(answer.folders).toEqual([folder('f', 'Renamed'), folder('g')])
  })

  it('a null starting table is the cold-read shape', () => {
    const proposed = lib([doc('a')], [folder('f')])
    expect(snapshotLibraryAnswer(null, proposed, null)).toEqual(proposed)
  })
})

describe('horizontal scroll follow', () => {
  const scrolls = (follower: number, sources: number[]) => {
    let writes = 0
    let value = follower
    for (const source of sources) {
      if (shouldSyncHorizontalScroll(value, source)) {
        value = source
        writes++
      }
    }
    return { value, writes }
  }

  it('the old handler writes on every event, the new one only on a change', () => {
    expect(shouldSyncHorizontalScroll(0, 60)).toBe(true)
    expect(shouldSyncHorizontalScroll(60, 60)).toBe(false)
    expect(shouldSyncHorizontalScroll(60, 0)).toBe(true)
    expect(scrolls(0, [60, 60, 60, 61, 61, 0])).toEqual({ value: 0, writes: 3 })
  })

  it('a hundred inertial events for one frame produce one write', () => {
    const inertial = Array.from({ length: 100 }, (_, i) => 40 + Math.floor(i / 10))
    expect(scrolls(0, inertial).writes).toBe(10)
    expect(scrolls(0, Array.from({ length: 100 }, () => 60)).writes).toBe(1)
  })

  it('a non-finite source is never assigned to the follower', () => {
    expect(shouldSyncHorizontalScroll(0, Number.NaN)).toBe(false)
    expect(shouldSyncHorizontalScroll(0, Number.POSITIVE_INFINITY)).toBe(false)
    expect(scrolls(12, [Number.NaN])).toEqual({ value: 12, writes: 0 })
  })
})

describe('wiring: one read path, one clipboard gate, one scroll rule', () => {
  it('useLibrary owns the controller and the single refresh callback', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain("from '../librarySnapshot'")
    expect(hook).toContain('createLibrarySnapshotReads()')
    expect(hook).toContain('const refreshLibraryFromCache = useCallback')
    expect(hook).toContain('snapshotLibraryAnswer(started, proposed, current)')
    expect(hook).toContain('setLib: commitLib')
    expect(hook).toContain('refreshLibraryFromCache')
    expect(hook).toContain('snapshotReads.current.revive()')
    expect(hook).toContain('snapshotReads.current.dispose()')
    expect(hook).toContain('snapshotReads.current.localWrite()')
    expect(hook).toContain('raceWithTimeout(window.api.loadLibrary(), IPC_STATUS_TIMEOUT_MS)')
  })

  it('the three whole-table endings in App now call the one refresh', () => {
    const app = readAppSource(read)
    expect(app).toContain('refreshLibraryFromCache')
    expect(app.match(/await refreshLibraryFromCache\(\)/g)).toHaveLength(3)
    expect(app).not.toContain('setLib(r)')
    expect(app).not.toContain('setLib(res)')
    expect(app).toContain('window.api.loadLibrary()')
  })

  it('the citation card claims the clipboard before its invoke', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(
      viewer.indexOf('const copyCiteItems'), viewer.indexOf('const citeLive')
    )
    expect(block).toContain('citeCardCopyText(items)')
    expect(block).toContain('citeCopyGate.current.claim()')
    expect(block).toContain('citeCopyGate.current.release()')
    expect(block).toContain('window.api.copyText(text)')
    expect(block).toContain('setMsg(t(')
    expect(block).toContain('复制失败')
    expect(viewer).toContain('void copyCiteItems(cite.items)')
    expect(viewer).toContain('disabled={citeCopying}')
    expect(viewer).toContain('aria-busy={citeCopying || undefined}')
    expect(viewer).toContain("from '../lib/clipboardGate'")
  })

  it('the first-run guide claims the clipboard and has one lifetime exit', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain('copyingRef.current')
    expect(guide).toContain('aliveRef.current')
    expect(guide).toContain('window.api.copyText(OAUTH_REDIRECT)')
    expect(guide).toContain('setCopied(true)')
    expect(guide).toContain('runBoundAcknowledgedAction(')
    expect(guide).toContain('(message) => { if (aliveRef.current) setErr(message) }')
    expect(guide).toContain('.finally(() => { copyingRef.current = false })')
    expect(guide).toContain('COPIED_FEEDBACK_VISIBLE_MS')
  })

  it('the table header only writes a changed scroll value', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('shouldSyncHorizontalScroll(h.scrollLeft, left)')
    expect(table).toContain('h.scrollLeft = left')
    expect(table).toContain('const left = e.currentTarget.scrollLeft')
    expect(table).not.toContain('h.scrollLeft = e.currentTarget.scrollLeft')
  })

  it('the smoke driver still reads the header in the same frame', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('headSync.set === 60 && headSync.head === 60')
    expect(smoke).toContain('wrap.dispatchEvent(new Event("scroll",{bubbles:true}))')
  })

  it('the smoke run drives a touch press on a real veil and puts the sheet back', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('a touch press on the veil dismisses the settings sheet')
    expect(smoke).toContain('the settings sheet reopens for the Esc check')
    expect(smoke).toContain('veil.dispatchEvent(new PointerEvent("pointerdown"')
    expect(smoke).toContain('esc closes the settings sheet')
  })
})

describe('pointer-owned veils and the thirteenth coarse pass', () => {
  const files = [
    'src/components/AskDialog.tsx',
    'src/components/ConfirmDialog.tsx',
    'src/components/BatchEdit.tsx',
    'src/components/Settings.tsx'
  ]

  it('every veil and every inner stop read pointerdown', () => {
    for (const file of files) {
      const src = read(file)
      expect(src, file).toContain('className="modal-veil"')
      expect(src.match(/onPointerDown=/g), file).toHaveLength(2)
      expect(src, file).not.toContain('onMouseDown=')
    }
  })

  it('the arm delay and dismiss conditions are unchanged', () => {
    expect(read('src/components/AskDialog.tsx')).toContain('if (canDismiss() && e.target === e.currentTarget) onCancel()')
    expect(read('src/components/ConfirmDialog.tsx')).toContain('if (canDismiss() && e.target === e.currentTarget) onCancel()')
    expect(read('src/components/BatchEdit.tsx')).toContain('if (canDismiss() && !busyRef.current && e.target === e.currentTarget) onClose()')
    expect(read('src/components/Settings.tsx')).toContain('if (canDismiss() && e.target === e.currentTarget) close()')
    expect(read('src/lib/hooks/useVeilArm.ts')).toContain('export const VEIL_ARM_MS = 300')
    expect(read('src/lib/hooks/useVeilArm.ts')).toContain('the next `pointerdown` lands')
    expect(read('src/lib/hooks/useVeilArm.ts')).toContain('A pointer press is what the four veils read')
  })

  it('the coarse block gives the last two checkboxes the same scale', () => {
    const coarse = read('src/styles/first-run.css').slice(
      read('src/styles/first-run.css').indexOf('@media (pointer: coarse)')
    )
    expect(coarse).toContain('Thirteenth pass: the two remaining native checkboxes')
    const rule = coarse.slice(coarse.indexOf('.notes-only,'))
    expect(rule).toContain('.folders:not(.trash-list) > .trash-row')
    expect(rule).toContain('min-height: 44px')
    expect(rule).toContain('width: 24px')
    expect(rule).toContain('height: 24px')
    expect(coarse).toContain('Twelfth pass: the two switches')
  })

  it('the mouse window keeps the notes filter and the import row shapes', () => {
    expect(read('src/styles/overlays.css')).toContain('.notes-only {')
    expect(read('src/styles/overlays.css')).toContain('white-space: nowrap')
    expect(read('src/styles/tree-actions.css')).toContain('.trash-row {')
    expect(read('src/components/ImportView.tsx')).toContain("className={'trash-row' + (duplicate ? ' dup-row' : '')}")
  })
})

describe('whitelist and handoff', () => {
  it('the new pure module is in the node whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/librarySnapshot.ts"')
  })

  it('the handoff records the four rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('迟到的全量快照不再抹掉本机改动')
    expect(handoff).toContain('四个模态的遮罩认指针按下')
    expect(handoff).toContain('两处复制共用一个门')
    expect(handoff).toContain('第十三批 coarse 触控')
  })
})
