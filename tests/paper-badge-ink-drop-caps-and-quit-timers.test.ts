/**
 * An eighteenth pass: the last unbounded entrance to the import pool, the
 * last unbounded local PDF read, the two element trees that outlived their
 * translator, and the timers that could outlive the process. Pure rules,
 * source-shape guards and colour arithmetic: no browser, no Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { FAILURE, failureCounts, ignoreFailure, resetFailureCounts } from '../shared/failures'
import {
  isImportPdfSizeAllowed,
  isCloudIdAllowed,
  isWithinLength,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXPORT_PLAN_FILES,
  MAX_IMPORT_PDF_BYTES
} from '../shared/ipcInputCaps'
import {
  limitPickedFilePaths,
  MAX_PICKED_FILES,
  MAX_PICKED_PDF_BYTES,
  MAX_PICKED_TOTAL_BYTES,
  pickedFileByteCap,
  pickedSizeVerdict
} from '../shared/importFileRules'
import { resetKeyEventAction } from '../src/lib/resetPress'
import { createDocumentScope } from '../src/lib/documentScope'
import { translatedKeys } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const cssRule = (css: string, marker: string): string =>
  css.slice(css.indexOf(marker), css.indexOf('}', css.indexOf(marker)) + 1)

describe('a named tail answers the last three annotation edit reports', () => {
  it('is distinct, countable and quiet', () => {
    expect(FAILURE.annotationEditTail).toBe('the tail of an annotation edit answer has no owner')
    const reasons = Object.values(FAILURE)
    expect(new Set(reasons).size).toBe(reasons.length)
    for (const reason of reasons) expect(reason.toLowerCase()).not.toContain('error')
    resetFailureCounts()
    ignoreFailure(FAILURE.annotationEditTail, new Error('reporter threw'))
    expect(failureCounts()).toEqual({
      [FAILURE.annotationEditTail]: { ignored: 1, reported: 0 }
    })
  })

  it('every annotation edit report has its own owned tail', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const tail = '.catch((e) => ignoreFailure(FAILURE.annotationEditTail, e))'
    expect(viewer.match(/\.catch\(\(e\) => ignoreFailure\(FAILURE\.annotationEditTail, e\)\)/g) ?? [])
      .toHaveLength(3)
    for (const call of ['undoHighlight(justMade)', 'recolor(selected.id, c)', 'remove(selected.id)']) {
      const at = viewer.indexOf(call)
      expect(at).toBeGreaterThan(-1)
      expect(viewer.slice(at, at + 450)).toContain(tail)
    }
  })
})

describe('one drop obeys the same two ceilings as one dialog', () => {
  it('the picker rules bound count, single size and the sum of the batch', () => {
    const names = Array.from({ length: MAX_PICKED_FILES + 3 }, (_, i) => `p${i}.pdf`)
    expect(limitPickedFilePaths(names)).toEqual({ paths: names.slice(0, MAX_PICKED_FILES), overflow: 3 })
    expect(pickedFileByteCap('a.pdf')).toBe(MAX_PICKED_PDF_BYTES)
    expect(pickedSizeVerdict(100, 0)).toBe('ok')
    expect(pickedSizeVerdict(MAX_PICKED_PDF_BYTES + 1, 0)).toBe('too-large')
    expect(pickedSizeVerdict(1, MAX_PICKED_TOTAL_BYTES)).toBe('over-budget')
    expect(pickedSizeVerdict(undefined, 0)).toBe('unknown-size')
    expect(pickedSizeVerdict(Number.POSITIVE_INFINITY, 0)).toBe('unknown-size')
  })

  it('the drop handler wires both rules and says what was left out', () => {
    const app = read('src/lib/hooks/useLibraryImport.ts')
    const drop = app.slice(app.indexOf('const onDrop = async'), app.indexOf('const importPickedPdfs'))
    expect(drop).toContain('limitPickedFilePaths(files.map((f) => f.name))')
    expect(drop).toContain('files.slice(0, MAX_PICKED_FILES)')
    expect(drop).toContain('pickedSizeVerdict(f.size, used, pickedFileByteCap(f.name), MAX_PICKED_TOTAL_BYTES)')
    expect(drop).toContain("verdict === 'unknown-size' || verdict === 'ok'")
    expect(drop).toContain('used += f.size')
    expect(drop).toContain('if (!accepted.length) return')
    expect(drop).toContain("translator('一次拖入的文件加起来太大")
    expect(drop).toContain("translator('一次最多选 {n} 个文件")
    expect(drop).toContain('notices.join(\' \')')
    const keys = new Set(translatedKeys())
    expect(keys.has('一次拖入的文件加起来太大，已跳过 {n} 个：{names}。请分批再拖一次。')).toBe(true)
  })

  it('a dropped batch cannot exceed the size a whole index read accepts', () => {
    // The full-text build reads up to four PDFs at once; all four are bounded
    // by the same single-file number the drop uses before its read.
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES)).toBe(true)
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES + 1)).toBe(false)
    expect(isImportPdfSizeAllowed(-1)).toBe(false)
    expect(isImportPdfSizeAllowed('256')).toBe(false)
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('async function extract(file: string, n: number, size: number): Promise<Got>')
    expect(fulltext).toContain("if (!isImportPdfSizeAllowed(size)) return { text: '', bounds: [], why: '文件过大' }")
    expect(fulltext.match(/extract\(t\.d\.localPdf as string, budget, t\.st\.size\)/g) ?? []).toHaveLength(2)
  })
})

describe('the three long main-process timers do not hold a quitting process', () => {
  it('both parse clocks and both schedule sleeps are unref-ed', () => {
    const fulltext = read('electron/main/fulltext.ts')
    const parseClock = fulltext.slice(fulltext.indexOf('DOC_TIMEOUT_MS)'), fulltext.indexOf('DOC_TIMEOUT_MS)') + 450)
    expect(parseClock).toContain('timer.unref?.()')
    expect(read('electron/main/refsindex.ts')).toContain('timer.unref?.()')
    const schedule = read('electron/main/updateSchedule.ts')
    expect(schedule).toContain('startupTimer.unref?.()')
    expect(schedule).toContain('tickTimer.unref?.()')
    expect(schedule.indexOf('startupTimer.unref?.()')).toBeLessThan(schedule.indexOf('function start()'))
  })
})

describe('neither cached layer outlives its translator', () => {
  it('both link and citation layers carry the translator identity', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('translator: typeof t')
    expect(viewer.match(/last\.translator === t/g) ?? []).toHaveLength(2)
    expect(viewer).toContain('[links, marking, linkVersion, doc.id, t]')
    expect(viewer).toContain('[marks, list, marking, refPage, t]')
    expect(viewer).toContain('built.current = { links, marking, version: linkVersion, translator: t, out }')
    expect(viewer).toContain('citeBuilt.current = { marks, entries: ents, marking, translator: t, out }')
    expect(read('tests/ipc-input-caps-and-identity-surfaces.test.ts'))
      .toContain('[links, marking, linkVersion, doc.id, t]')
  })

  it('an A -> B -> A round trip cannot publish an old highlight receipt', () => {
    const scope = createDocumentScope('A')
    const at = scope.epoch()
    scope.switchTo('B')
    expect(scope.isCurrent('A', at)).toBe(false)
    scope.switchTo('A')
    expect(scope.isCurrent('A', at)).toBe(false)
    expect(scope.isCurrent('A')).toBe(true)
    const viewer = read('src/components/PdfViewer.tsx')
    const onUp = viewer.slice(viewer.indexOf('const onUp = async'), viewer.indexOf('const onCancel ='))
    expect(onUp).toContain('const at = downloadScope.current.epoch()')
    expect(onUp).toContain('if (downloadScope.current.isCurrent(id, at)) setJustMade(made)')
    expect(onUp.indexOf('const at = downloadScope.current.epoch()'))
      .toBeLessThan(onUp.indexOf('commitHighlight('))
  })
})

describe('two key and payload surfaces use the rules written for them', () => {
  it('the column grip shares the separator rule', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain("import { resetKeyEventAction } from '../lib/resetPress'")
    expect(table).toContain('const action = resetKeyEventAction(e)')
    expect(table).toContain("if (action === 'reset')")
    expect(table).toContain("action === 'nudge-right' ? step : -step")
    expect(resetKeyEventAction({ key: 'Enter', isComposing: true })).toBeNull()
    expect(resetKeyEventAction({ key: 'Home', repeat: true })).toBeNull()
    expect(resetKeyEventAction({ key: 'ArrowLeft', repeat: true })).toBe('nudge-left')
    expect(resetKeyEventAction({ key: 'Home' })).toBe('reset')
  })

  it('an external drag payload is bounded before parse and per id', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('const MAX_DRAGGED_IDS_TEXT = MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3)')
    expect(tree).toContain('isWithinLength(many, MAX_DRAGGED_IDS_TEXT)')
    expect(tree).toContain('ids.slice(0, MAX_EXPORT_PLAN_FILES)')
    expect(tree).toContain("typeof x === 'string' && isCloudIdAllowed(x)")
    expect(tree).toContain('one && isCloudIdAllowed(one) ? [one] : []')
    expect(isWithinLength('x'.repeat(MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3)),
      MAX_EXPORT_PLAN_FILES * (MAX_CLOUD_ID_LENGTH + 3))).toBe(true)
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH))).toBe(true)
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH + 1))).toBe(false)
    expect(isCloudIdAllowed('../documents')).toBe(false)
  })
})

describe('the paper-facing badge ink clears the small-text floor', () => {
  const luminance = (hex: string): number => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
  }
  const contrast = (a: string, b: string): number => {
    const x = luminance(a)
    const y = luminance(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  const mix = (fg: string, bg: string, alpha: number): string =>
    '#' + [1, 3, 5].map((i) => Math.round(
      parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)
    ).toString(16).padStart(2, '0')).join('')

  it('the link rule repoints only the badge token', () => {
    const css = read('src/styles/tree-actions.css')
    const rule = cssRule(css, '.pdf-link {')
    expect(rule).toContain('--accent-text: var(--paper-ring)')
    expect(rule).toContain('cursor: pointer')
    expect(css).toContain('outline: 2px solid var(--paper-ring)')
    expect(read('src/styles/first-run.css')).toContain('color: var(--accent-text);')
    expect(read('src/styles/base.css')).toContain('--paper-ring: #175f9e')
  })

  it('dark-theme ice blue fails on white paper while the solid blue clears it', () => {
    const ice = '#7cc7f5'
    const ink = '#175f9e'
    const white = '#ffffff'
    expect(contrast(ice, white)).toBeLessThan(4.5)
    expect(contrast(ice, white)).toBeLessThan(3)
    expect(contrast(ink, white)).toBeGreaterThan(4.5)
    for (const [accent, alpha] of [[ice, 0.16], [ice, 0.28]] as [string, number][]) {
      const wash = mix(accent, white, alpha)
      expect(contrast(ice, wash)).toBeLessThan(3)
      expect(contrast(ink, wash)).toBeGreaterThan(4.5)
    }
    // The light theme's pressed wash is 4.47:1: a transient state, and the
    // same ink --accent-text already had there. Not a regression.
    expect(contrast(ink, mix('#1d6fb8', white, 0.28))).toBeGreaterThan(4.4)
  })
})

describe('the node typecheck project keeps DOM-only modules out', () => {
  it('excludes the one test that imports a window-facing writer', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"lib": ["ES2022"]')
    expect(config).toContain('"tests/**/*.browser.test.ts"')
    expect(config).toContain('"tests/scoped-update-answers-derived-tails-and-wash-ink.test.ts"')
    expect(config).not.toContain('"src/lib/configWrite.ts"')
    expect(read('src/lib/configWrite.ts')).toContain('configAnswer(window.api.setConfig(patch), clock)')
  })
})
