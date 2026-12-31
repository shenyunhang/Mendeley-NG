/**
 * The forty-third pass: the last three unbounded `{ error }` / reader answer
 * exits, the external answer fields that become patches and local ids, every
 * injected row/byte/text room that only checked finiteness, and the two
 * Ctrl+F focus stealers that ignored an active IME composition.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_IPC_ERROR_TEXT, ipcErrorText } from '../shared/errorAnswer'
import {
  MAX_ANNOTATION_ROWS,
  MAX_EXPORT_PLAN_FILES,
  MAX_EXPORT_TOTAL_TEXT,
  MAX_CLOUD_ID_LENGTH,
  isWithinLength,
  limitExportPlanFiles,
  isAnnotationTableAllowed,
  isWithinExportPayloadCaps
} from '../shared/ipcInputCaps'
import {
  MAX_CORPUS_BYTES,
  MAX_LOCAL_TABLE_BYTES,
  isWithinByteCap
} from '../shared/readBudget'
import {
  MAX_ANSWER_CACHE_LIMIT,
  normalizedAnswerCacheLimit,
  normalizedInjectedRoom
} from '../shared/workQueueCeiling'
import {
  MAX_PICKED_FILES,
  MAX_PICKED_PDF_BYTES,
  MAX_PICKED_TOTAL_BYTES,
  limitPickedFilePaths,
  pickedSizeVerdict
} from '../shared/importFileRules'
import { isComposingKey, COMPOSITION_KEY_CODE } from '../src/lib/compositionKey'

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

/** A short slice around a wiring point, so a rewrite of the same file cannot
 *  keep a guard alive by repeating the literal somewhere far away. */
function around(src: string, anchor: string, after = 900): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}

describe('the last unbounded error answers use the shared formatter', () => {
  it('keeps the Error: prefix and the 300-character ceiling', () => {
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
    expect(ipcErrorText(new Error('boom'))).toBe('Error: boom')
    expect(ipcErrorText('x'.repeat(900))).toHaveLength(MAX_IPC_ERROR_TEXT)
  })

  it('the shell error string is capped before it becomes { error }', () => {
    const system = read('electron/main/ipc/system.ts')
    const handler = around(system, "ipcMain.handle('pdf:openExternal'", 1100)
    expect(handler).toContain('const err = await shell.openPath(p)')
    expect(handler).toContain('{ ok: false, error: ipcErrorText(err) }')
    expect(handler).not.toContain('error: err }')
    expect((system.match(/ipcErrorText\(e\)/g) ?? [])).toHaveLength(8)
  })

  it('the reader failure line keeps its shape but gets the same cap', () => {
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain("import { ipcErrorText } from '../../shared/errorAnswer'")
    const block = around(fulltext, '} catch (e) {\n    // `err` travels', 1400)
    expect(block).toContain('const err = ipcErrorText(')
    expect(block).toContain('isReaderFailure(err)')
    expect(block).toContain("return { text: '', bounds: [], why: 'PDF 打不开', err }")
  })

  it('the manual sync timeout answer is formatted on the renderer side too', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain("import { ipcErrorText } from '../../../shared/errorAnswer'")
    expect(hook).toContain('.catch((e: unknown) => ({ error: ipcErrorText(e) }))')
    expect(hook).not.toContain('.catch((e: unknown) => ({ error: String(e) }))')
  })
})

describe('one clamp for every injected room', () => {
  it('normalizes junk, small and absurd injections without moving the fallback', () => {
    expect(normalizedInjectedRoom(NaN, 64, 320)).toBe(64)
    expect(normalizedInjectedRoom(0, 64, 320)).toBe(64)
    expect(normalizedInjectedRoom(Infinity, 64, 320)).toBe(64)
    expect(normalizedInjectedRoom(2.9, 64, 320)).toBe(2)
    expect(normalizedInjectedRoom(1e9, 64, 320)).toBe(320)
    expect(normalizedInjectedRoom(7, 64, 320, 10)).toBe(10)
    // The queue and cache rules keep their own, already-guarded answers.
    expect(normalizedAnswerCacheLimit(1e9, 24)).toBe(MAX_ANSWER_CACHE_LIMIT)
    expect(normalizedAnswerCacheLimit(NaN, 24)).toBe(24)
  })

  it('the byte cap clamps to the largest read ceiling this module declares', () => {
    const budget = read('shared/readBudget.ts')
    expect(budget).toContain("import { normalizedInjectedRoom } from './workQueueCeiling'")
    expect(budget).toContain('normalizedInjectedRoom(cap, MAX_LOCAL_TABLE_BYTES, MAX_CORPUS_BYTES)')
    expect(MAX_CORPUS_BYTES).toBeGreaterThan(MAX_LOCAL_TABLE_BYTES)
    expect(isWithinByteCap(10, 10)).toBe(true)
    expect(isWithinByteCap(11, 10)).toBe(false)
    expect(isWithinByteCap(10, 0)).toBe(true)
  })

  it('every IPC payload room goes through the same clamp', () => {
    const caps = read('shared/ipcInputCaps.ts')
    expect(caps).toContain("import { normalizedInjectedRoom } from './workQueueCeiling'")
    expect((caps.match(/normalizedInjectedRoom\(/g) ?? [])).toHaveLength(7)
    expect(caps).toContain('normalizedInjectedRoom(textCap, MAX_NOTE_TEXT, MAX_NOTE_TEXT, 1)')
    expect(caps).toContain('normalizedInjectedRoom(cap, MAX_ANNOTATION_ROWS, MAX_ANNOTATION_ROWS)')
    expect(caps).toContain('normalizedInjectedRoom(cap, MAX_EXPORT_PLAN_FILES, MAX_EXPORT_PLAN_FILES)')
    expect(caps).toContain('totalTextCap, MAX_CLOUD_BODY_TOTAL_TEXT, MAX_CLOUD_BODY_TOTAL_TEXT')
  })

  it('a finite-but-absurd cap cannot reopen a named row or text ceiling', () => {
    const files = Array.from({ length: MAX_EXPORT_PLAN_FILES + 3 }, (_, i) => `p${i}`)
    expect(limitExportPlanFiles(files, 1e9).files).toHaveLength(MAX_EXPORT_PLAN_FILES)
    expect(limitExportPlanFiles(files, 3).files).toHaveLength(3)
    const rows = new Array(MAX_ANNOTATION_ROWS + 1).fill({})
    expect(isAnnotationTableAllowed(rows, 1e9)).toBe(false)
    expect(isAnnotationTableAllowed([{}], NaN)).toBe(true)
    expect(isWithinExportPayloadCaps('C:\\exports', [], [], 10)).toBe(true)
    expect(MAX_EXPORT_TOTAL_TEXT).toBeGreaterThan(MAX_CLOUD_ID_LENGTH)
  })

  it('the picker rooms clamp to the declared file count and byte budgets', () => {
    const rules = read('shared/importFileRules.ts')
    expect(rules).toContain("import { normalizedInjectedRoom } from './workQueueCeiling'")
    expect((rules.match(/normalizedInjectedRoom\(/g) ?? [])).toHaveLength(3)
    const paths = Array.from({ length: MAX_PICKED_FILES + 3 }, (_, i) => `p${i}`)
    expect(limitPickedFilePaths(paths, 1e9).paths).toHaveLength(MAX_PICKED_FILES)
    expect(limitPickedFilePaths(paths, 2.9).paths).toHaveLength(2)
    expect(pickedSizeVerdict(MAX_PICKED_PDF_BYTES + 1, 0, 1e9, 1e9)).toBe('too-large')
    expect(pickedSizeVerdict(10, MAX_PICKED_TOTAL_BYTES, 1e9, 1e9)).toBe('over-budget')
    expect(pickedSizeVerdict(10, 0, 100, 1000)).toBe('ok')
  })
})

describe('external answer fields keep the same shape as the write doors', () => {
  it('the single-record arXiv title and both id paths use the named caps', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain("import { MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'")
    expect(lookup).toContain("import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'")
    expect(lookup).toContain("import { isWithinLength, MAX_CLOUD_BODY_STRING } from '../../shared/ipcInputCaps'")
    const single = around(lookup, 'async function arxivById(', 1900)
    expect(single).toContain('if (!isWithinLength(clean, MAX_CLOUD_ID_LENGTH)) return []')
    expect(single).toContain('const title = cloudText(decodeXml(')
    expect(single).toContain('if (!title || /Error/i.test(title)) return []')
    expect(single).toContain('if (body === null) return []')
    expect(single.indexOf('readBoundedResponseText(r)')).toBeLessThan(single.indexOf("split('<entry>'"))
    expect(lookup).toContain('isWithinLength(id, MAX_CLOUD_ID_LENGTH)')
    expect(lookup).toContain('isWithinLength(raw[k], MAX_CLOUD_ID_LENGTH)')
    expect(isWithinLength('a'.repeat(MAX_CLOUD_ID_LENGTH + 1), MAX_CLOUD_ID_LENGTH)).toBe(false)
  })

  it('a cloud POST answer is checked before it becomes a local remoteId', () => {
    const marks = read('electron/main/ipc/marks.ts')
    const block = around(marks, 'const created = await c.createAnnotation(', 1100)
    expect(block).toContain('isCloudIdAllowed(created.id)')
    expect(block.indexOf('isCloudIdAllowed(created.id)')).toBeLessThan(block.indexOf('remoteId: created.id'))
  })
})

describe('Ctrl+F belongs to the IME while a composition is open', () => {
  it('the composition rule answers both Chromium shapes', () => {
    expect(isComposingKey({ key: 'f', isComposing: true })).toBe(true)
    expect(isComposingKey({ key: 'f', keyCode: COMPOSITION_KEY_CODE })).toBe(true)
    expect(isComposingKey({ key: 'f' })).toBe(false)
  })

  it('the library shortcut checks composition before repeat and focus', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    const ctrlF = around(app, "(e.key === 'f' || e.key === 'F')", 700)
    expect(ctrlF).toContain('if (isComposingKey(e)) return')
    expect(ctrlF.indexOf('if (isComposingKey(e)) return')).toBeLessThan(ctrlF.indexOf('if (e.repeat) {'))
    expect(ctrlF).toContain('searchRef.current?.focus()')
    expect(ctrlF).toContain('searchRef.current?.select()')
    expect(ctrlF).toContain('modalOwnsKeys(document)')
  })

  it('the reader find shortcut checks composition before the focus frame', () => {
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain("import { isComposingKey } from '../compositionKey'")
    expect(find).toContain("import { findWalkDelta } from '../compositionKey'")
    const ctrlF = around(find, "(e.key === 'f' || e.key === 'F')", 1000)
    expect(ctrlF).toContain('if (isComposingKey(e)) return')
    expect(ctrlF.indexOf('if (isComposingKey(e)) return')).toBeLessThan(ctrlF.indexOf('if (e.repeat) {'))
    expect(ctrlF).toContain('requestAnimationFrame')
    expect(ctrlF).toContain('e.stopPropagation()')
  })
})
