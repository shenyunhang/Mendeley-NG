/**
 * The IME composition guard on every Enter commit, the last unbounded keys
 * of the three annotation write doors, and the exit-sequence tails.
 *
 * Each rule is checked as a pure function first and then pinned at its
 * wiring point, so a future component cannot answer the key itself again
 * without a test noticing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  COMPOSITION_KEY_CODE,
  findWalkDelta,
  isComposingKey,
  shouldCommitOnEnter,
  type FindWalkKeyEvent
} from '../src/lib/compositionKey'
import {
  ANNOTATION_ROW_KEYS,
  annotationRowKeysAllowed,
  isAnnotationRowAllowed,
  isAnnotationTableAllowed,
  MAX_ANNOTATION_ROWS,
  MAX_ANNOTATION_ROW_TEXT,
  MAX_CLOUD_BODY_KEYS
} from '../shared/ipcInputCaps'
import { annotationRowKeysAllowed as editRowKeysAllowed, isAnnotationEditAllowed } from '../shared/annotationEdit'
import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import { FAILURE } from '../shared/failures'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const enter = { key: 'Enter' }
const reactEnter = (composing: boolean) => ({
  key: 'Enter',
  nativeEvent: { isComposing: composing, keyCode: composing ? COMPOSITION_KEY_CODE : 13 }
})

/* -------------------------------------------------------- composition keys */

describe('a composing Enter belongs to the input method, not to the submit', () => {
  it('answers plain Enter and refuses both composition signals', () => {
    expect(shouldCommitOnEnter(enter)).toBe(true)
    expect(isComposingKey({ key: 'Enter', isComposing: true })).toBe(true)
    expect(isComposingKey({ key: 'Enter', keyCode: COMPOSITION_KEY_CODE })).toBe(true)
    expect(isComposingKey({ key: 'Enter', nativeEvent: { isComposing: true } })).toBe(true)
    expect(isComposingKey({ key: 'Enter', nativeEvent: { keyCode: COMPOSITION_KEY_CODE } })).toBe(true)
    expect(shouldCommitOnEnter(reactEnter(true))).toBe(false)
    expect(shouldCommitOnEnter(reactEnter(false))).toBe(true)
  })

  it('does not claim other keys, including Escape and Space', () => {
    for (const key of ['Escape', ' ', 'F3', 'Tab', 'ArrowDown']) {
      expect(shouldCommitOnEnter({ key })).toBe(false)
      expect(shouldCommitOnEnter({ key, isComposing: true })).toBe(false)
    }
  })
})

describe('the capture-phase find walk owns only its own keys', () => {
  const event = (extra: Partial<FindWalkKeyEvent> = {}): FindWalkKeyEvent => ({
    key: 'F3',
    targetIsFindInput: false,
    targetIsMine: true,
    ...extra
  })

  it('F3 and Shift+F3 walk in the right direction inside the reader pane', () => {
    expect(findWalkDelta(event())).toBe(1)
    expect(findWalkDelta(event({ shiftKey: true }))).toBe(-1)
    expect(findWalkDelta(event({ key: 'Enter', targetIsFindInput: true }))).toBe(1)
    expect(findWalkDelta(event({ key: 'Enter', targetIsFindInput: true, shiftKey: true }))).toBe(-1)
  })

  it('F3 outside the pane and Enter outside the find box belong elsewhere', () => {
    expect(findWalkDelta(event({ targetIsMine: false }))).toBeNull()
    expect(findWalkDelta(event({ key: 'Enter' }))).toBeNull()
    expect(findWalkDelta(event({ key: 'Escape' }))).toBeNull()
  })

  it('a composing press never preventDefaults or moves the caret', () => {
    expect(findWalkDelta(event({ isComposing: true }))).toBeNull()
    expect(findWalkDelta(event({ keyCode: COMPOSITION_KEY_CODE }))).toBeNull()
    expect(findWalkDelta(event({ key: 'Enter', targetIsFindInput: true, isComposing: true }))).toBeNull()
  })
})

describe('every Enter commit in the renderer goes through the composition rule', () => {
  const sites: readonly [string, string][] = [
    ['src/components/AskDialog.tsx', 'if (shouldCommitOnEnter(e)) ok()'],
    ['src/components/BatchEdit.tsx', 'if (shouldCommitOnEnter(e)) void run()'],
    ['src/components/DetailsPanel.tsx', 'if (shouldCommitOnEnter(e)) {'],
    ['src/components/FolderTree.tsx', 'if (shouldCommitOnEnter(e)) {'],
    ['src/components/Settings.tsx', 'if (shouldCommitOnEnter(e)) commit()'],
    ['src/components/PdfViewer.tsx', 'if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft();'],
    ['src/components/PdfViewer.tsx', 'if (shouldCommitOnEnter(e)) commitNote()']
  ]

  it('all eight commit points and their imports are pinned', () => {
    for (const [file, snippet] of sites) {
      const src = read(file)
      expect(src).toContain(snippet)
      expect(src).toContain("import { shouldCommitOnEnter } from '../lib/compositionKey'")
    }
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer.match(/shouldCommitOnEnter\(e\)/g) ?? []).toHaveLength(2)
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain("import { findWalkDelta } from '../compositionKey'")
    expect(find).toContain('const delta = findWalkDelta({')
    expect(find).toContain('if (delta !== null) {')
    expect(find).toContain('window.addEventListener(\'keydown\', h, true)')
  })

  it('the pure rule is typechecked by the node project too', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/compositionKey.ts"')
    const rule = read('src/lib/compositionKey.ts')
    expect(rule).toContain('export function shouldCommitOnEnter')
    expect(rule).toContain('export function findWalkDelta')
  })

  it('a folder rename Enter also stops at its own layer', () => {
    const arm = read('src/components/FolderTree.tsx').slice(
      read('src/components/FolderTree.tsx').indexOf('if (shouldCommitOnEnter(e)) {')
    )
    expect(arm.slice(0, 450)).toContain('e.stopPropagation()')
    expect(arm.slice(0, 450)).toContain('commitRename(f.id)')
    expect(arm.slice(0, 450)).toContain("if (isSingleEscapePress(e)) {")
  })
})

/* ------------------------------------------------- annotation key shapes */

const row = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a',
  docId: 'paper-1',
  type: 'highlight',
  page: 1,
  rects: [],
  ...extra
})

describe('the three annotation write doors read one row key rule', () => {
  it('the shared rule names exactly the fields of Annotation', () => {
    expect([...ANNOTATION_ROW_KEYS].sort()).toEqual([
      'color', 'created', 'docId', 'id', 'note', 'page', 'pos', 'rects',
      'remoteId', 'text', 'type'
    ].sort())
    expect(annotationRowKeysAllowed(row({ note: 'a note', pos: [{ page: 1 }] }))).toBe(true)
    expect(annotationRowKeysAllowed(row({ junk: 'a' }))).toBe(false)
    expect(editRowKeysAllowed).toBe(annotationRowKeysAllowed)
  })

  it('an extra key cannot carry an unbounded string into the whole-table stringify', () => {
    const payload = 'x'.repeat(MAX_ANNOTATION_ROW_TEXT)
    expect(isAnnotationRowAllowed(row({ junk: payload }))).toBe(false)
    expect(isAnnotationTableAllowed([row(), row({ junk: payload })])).toBe(false)
    expect(isAnnotationTableAllowed([row({ junk: payload })], MAX_ANNOTATION_ROWS, 20)).toBe(false)
    // The budget arithmetic itself still answers the old verdicts.
    expect(isAnnotationTableAllowed([{ text: 'x'.repeat(40) }, { text: 'y'.repeat(40) }], MAX_ANNOTATION_ROWS, 80)).toBe(true)
    expect(isAnnotationTableAllowed([{ text: 'x'.repeat(40) }, { text: 'y'.repeat(40) }], MAX_ANNOTATION_ROWS, 79)).toBe(false)
  })

  it('the scoped add door refuses the same extra key before appending it', () => {
    const edit = (extra: Record<string, unknown>) => ({
      kind: 'add', docId: 'paper-1', annotation: row(extra)
    })
    expect(isAnnotationEditAllowed(edit({}))).toBe(true)
    expect(isAnnotationEditAllowed(edit({ created: '2026-01-01', remoteId: 'cloud-1' }))).toBe(true)
    expect(isAnnotationEditAllowed(edit({ junk: 'x'.repeat(MAX_ANNOTATION_ROW_TEXT) }))).toBe(false)
    expect(isAnnotationEditAllowed(edit({ junk: 7 }))).toBe(false)
    expect(read('shared/annotationEdit.ts')).toContain('if (!annotationRowKeysAllowed(a)) return false')
  })

  it('ordinary sparse rows and every legal field keep the old verdict', () => {
    for (const items of [[], [{}], [row()], [row({ note: 'a note', pos: [{ page: 1, x: 0, y: 0 }] })],
      new Array(MAX_ANNOTATION_ROWS).fill({})]) {
      expect(isAnnotationTableAllowed(items)).toBe(true)
    }
    expect(isAnnotationTableAllowed(null)).toBe(false)
  })
})

describe('a cloud answer bounds its own extra fields without refusing them', () => {
  const intent = (cloud: unknown[], uploaded: unknown[] = []) => ({ docId: 'paper-1', cloud, uploaded })
  const normal = { id: 'c1', type: 'highlight', text: 'a highlight', created: '2026-01-01' }

  it('a small unknown endpoint field is still accepted', () => {
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, last_modified: '2026-02-01' }]))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(intent([normal]))).toBe(true)
  })

  it('an unbounded number of extra keys is refused', () => {
    const extra: Record<string, string> = {}
    for (let i = 0; i < MAX_CLOUD_BODY_KEYS; i++) extra['k' + i] = 'v'
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, ...extra }]))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent([normal], [
      { id: 'l', remoteId: 'r', pos: [], ...extra }
    ]))).toBe(false)
    const position: Record<string, unknown> = {
      top_left: { x: 0, y: 0 }, bottom_right: { x: 1, y: 1 }, page: 1
    }
    for (let i = 0; i < MAX_CLOUD_BODY_KEYS; i++) position['k' + i] = 'v'
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, positions: [position] }]))).toBe(false)
  })

  it('the budget sums the extra strings it does not model', () => {
    const src = read('shared/annotationSyncIntent.ts')
    expect(src).toContain('if (keys.length > MAX_CLOUD_BODY_KEYS) return false')
    expect(src).toContain('if (typeof value === \'string\') totalText += value.length')
    expect(src).toContain('totalText += 2 * row.text.length')
    expect(src.indexOf('if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false'))
      .toBeGreaterThan(src.indexOf('if (typeof value === \'string\') totalText += value.length'))
  })
})

/* --------------------------------------------------------- quit tails */

describe('the exit sequence has an owned tail at each unguarded listener', () => {
  it('a failing config write cannot escape the close listener', () => {
    const win = read('electron/main/window.ts')
    const arm = win.slice(win.indexOf("w.on('close', () => {")).slice(0, 350)
    expect(arm).toContain('try {')
    expect(arm).toContain('rememberBounds(w)')
    expect(arm).toContain('} catch (e) {')
    expect(arm).toContain('console.warn(')
  })

  it('the annotation notify debounce is unref-ed and has an outer try', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('annNotifyTimer?.unref?.()')
    expect(store).toContain("console.warn('[mendeley-ng] could not list windows for an annotation change:'")
    expect(store.indexOf('annNotifyTimer?.unref?.()'))
      .toBeGreaterThan(store.indexOf('annNotifyTimer = setTimeout'))
  })

  it('a rejected citation refresh has a named owned arm, not a swallowed answer', () => {
    expect(FAILURE.citationRefreshTail).toContain('citation refresh answer')
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('void active.promise.catch((e) => ignoreFailure(FAILURE.citationRefreshTail, e))')
    // Attaching an arm must not turn the joiners' rejection into a result.
    expect(src).toContain('active.promise = runRefresh(active, active.sinks).finally(')
    expect(src).toContain('return activeRefresh.promise')
  })

  it('the narrow left pane shows an ellipsis instead of a clipped second line', () => {
    const css = read('src/styles/tree.css')
    const arm = css.slice(css.indexOf('.folders .ft-more-pager .ft-empty-action'), css.indexOf('.folder-row:not(.sel):focus-visible'))
    expect(arm).toContain('max-width: 100%')
    expect(arm).toContain('overflow: hidden')
    expect(arm).toContain('white-space: nowrap')
    expect(arm).toContain('text-overflow: ellipsis')
  })
})
