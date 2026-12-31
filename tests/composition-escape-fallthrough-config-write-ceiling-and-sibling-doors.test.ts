/**
 * A twenty-ninth pass: the composition/repeat Escape rule had reached four
 * window listeners but not the two modal veils, the three toolbar cards or the
 * app branch that consumes `closeTopOnEscape`'s `false`; the config write side
 * had a 64x larger ceiling than the read side; one no-stream JSON fallback,
 * one identifier pair, one edit intent envelope and one sync id had weaker
 * shapes than their sibling doors; one ref build had no terminal beat on its
 * failure path; and three small renderer surfaces had a duplicated CTA, an
 * advice sentence pointing at a control that does not exist, and a ref
 * initialiser evaluated on every keystroke.
 *
 * Pure rules, behaviour with injected doubles, and source-string guards.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isCaptureEscapePress, isComposingKey } from '../src/lib/compositionKey'
import { safeConfigPatch } from '../shared/pathPolicy'
import { MAX_CONFIG_BYTES, readBoundedResponseJson } from '../shared/readBudget'
import { isIdentifierPairAllowed } from '../shared/ipcInputCaps'
import { isAnnotationEditAllowed } from '../shared/annotationEdit'
import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import { resultCapNeutralLine, resultCapLine } from '../src/lib/resultCap'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const app = readAppSource(read)
const ask = read('src/components/AskDialog.tsx')
const batch = read('src/components/BatchEdit.tsx')
const filterMenu = read('src/components/FilterMenu.tsx')
const sortMenu = read('src/components/SortMenu.tsx')
const columnPicker = read('src/components/ColumnPicker.tsx')
const pathPolicy = read('shared/pathPolicy.ts')
const store = read('electron/main/store.ts')
const readBudget = read('shared/readBudget.ts')
const caps = read('shared/ipcInputCaps.ts')
const annotationEdit = read('shared/annotationEdit.ts')
const syncIntent = read('shared/annotationSyncIntent.ts')
const refsindex = read('electron/main/refsindex.ts')
const system = read('electron/main/ipc/system.ts')
const citationCounts = read('electron/main/citationCounts.ts')
const addById = read('src/components/AddByIdView.tsx')
const trash = read('src/components/TrashedDocPanel.tsx')
const popoverDismiss = read('src/lib/hooks/usePopoverDismiss.ts')

/** A React-shaped press bubbling out of a control inside a card. */
const reactEscape = (extra: Record<string, unknown> = {}) => ({
  key: 'Escape',
  nativeEvent: { isComposing: false },
  ...extra
})

describe('one Escape answers one layer, including the last five surfaces', () => {
  it('the capture rule accepts a real press and declines repeats and IME', () => {
    expect(isCaptureEscapePress(reactEscape())).toBe(true)
    expect(isCaptureEscapePress(reactEscape({ repeat: true }))).toBe(false)
    expect(isCaptureEscapePress(reactEscape({ nativeEvent: { isComposing: true } }))).toBe(false)
    expect(isCaptureEscapePress(reactEscape({ nativeEvent: { keyCode: 229 } }))).toBe(false)
    expect(isCaptureEscapePress(reactEscape({ key: 'Enter' }))).toBe(false)
    expect(isComposingKey({ key: 'Escape', isComposing: true })).toBe(true)
  })

  it('the two veils and the three cards wire the same rule', () => {
    for (const [name, src] of [
      ['AskDialog.tsx', ask], ['BatchEdit.tsx', batch], ['FilterMenu.tsx', filterMenu],
      ['SortMenu.tsx', sortMenu], ['ColumnPicker.tsx', columnPicker]
    ] as const) {
      expect(src, name).toContain("import { isCaptureEscapePress } from '../lib/compositionKey'")
      expect(src, name).toContain('if (!isCaptureEscapePress(e)) return')
      expect(src, name).not.toContain("e.key !== 'Escape'")
    }
    // The Enter rule and the previous capture rule keep their pinned imports.
    expect(ask).toContain("import { shouldCommitOnEnter } from '../lib/compositionKey'")
    expect(batch).toContain("import { shouldCommitOnEnter } from '../lib/compositionKey'")
    expect(read('src/components/ConfirmDialog.tsx')).toContain('if (isCaptureEscapePress(e)) {')
  })

  it('the cards still own preventDefault, stopPropagation and focus return', () => {
    for (const [name, src] of [
      ['FilterMenu.tsx', filterMenu], ['SortMenu.tsx', sortMenu], ['ColumnPicker.tsx', columnPicker]
    ] as const) {
      const arm = src.slice(src.indexOf('if (!isCaptureEscapePress(e)) return'))
      expect(arm.slice(0, 260), name).toContain('e.preventDefault()')
      expect(arm.slice(0, 260), name).toContain('e.stopPropagation()')
      expect(arm.slice(0, 260), name).toContain('anchor.current?.focus()')
      expect(arm.slice(0, 260), name).toContain('onClose()')
    }
  })

  it('the app stops a composition Escape before closeTopOnEscape can fall through', () => {
    expect(app).toContain("import { isComposingKey } from '../compositionKey'")
    const esc = app.slice(app.indexOf("if (e.key === 'Escape') {"), app.indexOf('closeTopOnEscape(e)'))
    expect(esc).toContain('if (isComposingKey(e))')
    expect(esc).toContain('if (e.repeat)')
    expect(esc.indexOf('if (isComposingKey(e))')).toBeLessThan(esc.indexOf('if (e.repeat)'))
    expect(esc).toContain('e.preventDefault()')
  })
})

describe('the config write side cannot outgrow the config read side', () => {
  const bigGroups = () =>
    Array.from({ length: 40 }, () =>
      Array.from({ length: 64 }, () => 'p'.repeat(200)))

  it('the patch budget is derived from the read ceiling', () => {
    expect(MAX_CONFIG_BYTES).toBe(1024 * 1024)
    expect(pathPolicy).toContain('Math.min(256 * 1024, MAX_CONFIG_BYTES)')
    expect(pathPolicy).toContain('if (patchBytes + bytes > MAX_CONFIG_PATCH_BYTES) continue')
    expect(pathPolicy).toContain('for (const key of Object.keys(CONFIG_KEYS))')
  })

  it('a legal but enormous dupeIgnores no longer survives the patch', () => {
    const patch = safeConfigPatch({ language: 'en', dupeIgnores: bigGroups() })
    expect(patch.language).toBe('en')
    expect(patch.dupeIgnores).toBeUndefined()
  })

  it('ordinary patches and the whitelist shape keep their answers', () => {
    const patch = safeConfigPatch({ language: 'zh', theme: 'dark', pageSize: 999 })
    expect(patch).toEqual({ language: 'zh', theme: 'dark' })
    expect(safeConfigPatch({ cols: ['title', 'authors'] }).cols).toEqual(['title', 'authors'])
    expect(safeConfigPatch(null)).toEqual({})
    expect(safeConfigPatch({ dupeIgnores: [['a', 'b']] }).dupeIgnores).toEqual([['a', 'b']])
  })

  it('saveConfig measures the text it is about to rename', () => {
    expect(store).toContain("Buffer.byteLength(text, 'utf-8') > MAX_CONFIG_BYTES")
    const arm = store.slice(store.indexOf('const text = JSON.stringify(c, null, 2)'))
    expect(arm.slice(0, 400)).toContain("throw new Error('config.json is too large')")
    expect(arm.slice(0, 400)).toContain("fs.writeFileSync(tmp, text, 'utf-8')")
    expect(arm.indexOf("throw new Error('config.json is too large')"))
      .toBeLessThan(arm.indexOf("fs.writeFileSync(tmp, text, 'utf-8')"))
  })
})

describe('the last unbounded or unshaped sibling doors', () => {
  it('the no-stream JSON double is byte checked like its text sibling', async () => {
    expect(await readBoundedResponseJson({ json: async () => ({ count: 7 }) })).toEqual({ count: 7 })
    expect(await readBoundedResponseJson({ json: async () => ({ s: 'x'.repeat(200) }) }, 64))
      .toBeNull()
    expect(await readBoundedResponseJson({})).toBeNull()
    expect(readBudget).toContain('JSON.stringify(value)).byteLength, limit)')
  })

  it('an identifier pair is exactly the two named keys', () => {
    expect(isIdentifierPairAllowed({ doi: '10.1000/xyz', arxiv: '2401.00001' })).toBe(true)
    expect(isIdentifierPairAllowed({})).toBe(true)
    expect(isIdentifierPairAllowed(null)).toBe(true)
    expect(isIdentifierPairAllowed({ doi: '10.1000/xyz', debug: 'x'.repeat(500) })).toBe(false)
    expect(isIdentifierPairAllowed(Object.fromEntries(
      Array.from({ length: 300 }, (_, i) => ['k' + i, 'v'])))).toBe(false)
    expect(caps).toContain("k === 'doi' || k === 'arxiv'")
  })

  it('the edit envelope has its own key rule and the shared id shape', () => {
    const base = { docId: 'paper-1' }
    expect(isAnnotationEditAllowed({ ...base, kind: 'remove', id: 'a1' })).toBe(true)
    expect(isAnnotationEditAllowed({ ...base, kind: 'remove', id: 'a1', debug: 'x'.repeat(9000) }))
      .toBe(false)
    expect(isAnnotationEditAllowed({ ...base, kind: 'remove', id: '__proto__' })).toBe(false)
    expect(isAnnotationEditAllowed({ ...base, kind: 'remove', id: 'a1', debug: 1 })).toBe(false)
    expect(annotationEdit).toContain("const EDIT_KEYS: readonly string[]")
    expect(annotationEdit).toContain('isDocIdAllowed(edit.docId, MAX_ANNOTATION_EDIT_ID_LENGTH)')
    expect(annotationEdit).toContain('isDocIdAllowed(edit.id, MAX_ANNOTATION_EDIT_ID_LENGTH)')
  })

  it('the sync intent docId uses the same local id shape', () => {
    expect(isAnnotationSyncIntentAllowed({ docId: 'd1', cloud: [], uploaded: [] })).toBe(true)
    expect(isAnnotationSyncIntentAllowed({ docId: '__proto__', cloud: [], uploaded: [] }))
      .toBe(false)
    expect(syncIntent).toContain('isDocIdAllowed(intent.docId, MAX_ANNOTATION_EDIT_ID_LENGTH)')
  })
})

describe('every exit of a run says it is done; every plan number is finite', () => {
  it('the ref build sends its terminal beat from the finally arm too', () => {
    expect(refsindex).toContain('let terminalSent = false')
    expect(refsindex).toContain('if (!terminalSent) step(true)')
    const tail = refsindex.slice(refsindex.indexOf('let terminalSent = false'))
    expect(tail.slice(0, 9000)).toContain('terminalSent = true')
    expect(tail.slice(0, 9000)).toContain('if (!terminalSent) step(true)')
    expect(tail.indexOf('terminalSent = true'))
      .toBeLessThan(tail.indexOf('if (!terminalSent) step(true)'))
    expect(tail.indexOf('if (!terminalSent) step(true)'))
      .toBeLessThan(tail.indexOf('await save()', tail.indexOf('if (!terminalSent) step(true)')))
  })

  it('an export plan drops stat answers that cannot be added exactly', () => {
    expect(system).toContain('function exportStatSizeAllowed(size: unknown): size is number')
    expect(system).toContain('Number.isSafeInteger(size) && size >= 0')
    const arm = system.slice(system.indexOf('if (!exportStatSizeAllowed(size)'))
    expect(arm.slice(0, 1500)).toContain('bytes += size')
    expect(arm.slice(0, 1500)).toContain('bytes > Number.MAX_SAFE_INTEGER - size')
  })

  it('the citation-count cache walks keys with a counter', () => {
    expect(citationCounts).toContain('if (++seen > MAX_CITATION_COUNTS_DOCS) break')
    expect(citationCounts).not.toContain('Object.entries(c.entries).slice(')
  })
})

describe('three small renderer surfaces', () => {
  it('the one-shot result pane does not promise a filter it has no control for', () => {
    expect(addById).toContain('advice="none"')
    expect(read('src/components/ImportView.tsx')).toContain('advice="none"')
    const t = makeTranslator('zh')
    expect(resultCapNeutralLine(t)).toBe('一次最多显示 512 条')
    expect(resultCapLine(t)).not.toBe(resultCapNeutralLine(t))
  })

  it('the trash panel has exactly one primary action and puts restoring first', () => {
    expect((trash.match(/className="primary"/g) ?? [])).toHaveLength(1)
    const actions = trash.slice(trash.indexOf('<div className="meta-actions">'))
    expect(actions.indexOf('onClick={onRestore}')).toBeLessThan(actions.indexOf('onClick={onOpenPdf}'))
    expect(actions.indexOf('className="primary"'))
      .toBeLessThan(actions.indexOf('onClick={onOpenPdf}'))
    expect(trash).toContain('aria-busy={restoring || undefined}')
    expect(trash).toContain('aria-describedby="trash-purge-detail"')
  })

  it('the dismissal rules are built once, not once per toolbar render', () => {
    expect(popoverDismiss).toContain('useRef<PopoverDismissRules>(null!)')
    expect(popoverDismiss).toContain('if (!rules.current) rules.current = createPopoverDismiss()')
    expect(popoverDismiss).toContain('rules.current.press(e.pointerType, insideCard, insideAnchor)')
    expect(popoverDismiss).toContain('closeLive.current = onClose')
  })
})
