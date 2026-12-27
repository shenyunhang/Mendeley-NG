/**
 * A sixth pass over the boundaries that outlive the press that created them:
 * a synchronous throw pinning the updater's download slot, cloud ids used as
 * raw REST path segments, an annotation table whose boxes were counted but
 * never inspected, and the last duplicate status announcements.
 *
 * Value-for-value answers first, then source-string guards at the wiring
 * points. No browser, no Electron window, no real library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  annotationBoxesAllowed,
  isAnnotationRowAllowed,
  isAnnotationTableAllowed,
  isCloudIdAllowed,
  MAX_ANNOTATION_ROW_BOXES,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXPORT_PATH_LENGTH
} from '../shared/ipcInputCaps'
import { annotationBoxesAllowed as editBoxesAllowed } from '../shared/annotationEdit'
import { safeConfigPatch } from '../shared/pathPolicy'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const row = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'a1',
  docId: 'd1',
  type: 'highlight',
  rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }],
  text: 'a sentence',
  created: '2026-12-14T00:00:00.000Z',
  ...extra
})

/* -------------------------------------------------------- cloud id shapes */

describe('one id shape for local maps and REST path segments', () => {
  it('ordinary cloud ids, including UUIDs, stay legal', () => {
    const ids = [
      'd1',
      'new-1',
      '8f14e45f-ea9b-4b1f-a0e2-000000000001',
      'A_9.d',
      'a'.repeat(MAX_CLOUD_ID_LENGTH)
    ]
    for (const id of ids) expect(isCloudIdAllowed(id), id).toBe(true)
  })

  it('a path segment never carries URL syntax or a leading dot', () => {
    const bad = [
      '../folders/f2',
      '..',
      '.',
      '.hidden',
      'd1/trash',
      'd1?limit=200',
      'd1#anchor',
      'd1&x=1',
      'd 1',
      'd1\nX',
      'd1%2Ftrash',
      'a'.repeat(MAX_CLOUD_ID_LENGTH + 1),
      '',
      '__proto__',
      'constructor',
      'prototype',
      42,
      null,
      undefined,
      {},
      ['d1']
    ]
    for (const id of bad) expect(isCloudIdAllowed(id), String(id)).toBe(false)
  })

  it('the guard names why the character bound exists', () => {
    const caps = read('shared/ipcInputCaps.ts')
    expect(caps).toContain('const CLOUD_ID_SHAPE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/')
    expect(caps).toContain('CLOUD_ID_SHAPE.test(value)')
  })
})

/* ------------------------------------------------- one rule for both doors */

describe('both annotation doors read the same box rule', () => {
  it('the edit door re-exports the caps-side rule rather than a second copy', () => {
    expect(editBoxesAllowed).toBe(annotationBoxesAllowed)
    expect(annotationBoxesAllowed(undefined)).toBe(false)
    expect(annotationBoxesAllowed([])).toBe(true)
    expect(annotationBoxesAllowed([{ x: 0, y: 0, w: 1, h: 1 }])).toBe(true)
    expect(annotationBoxesAllowed([{ page: 1, x: 0, y: 0 }])).toBe(true)
    expect(annotationBoxesAllowed(Array(MAX_ANNOTATION_ROW_BOXES).fill({ x: 0, y: 0, w: 1, h: 1 }))).toBe(true)
    expect(annotationBoxesAllowed([{}], 0)).toBe(false)
  })

  it('refuses box contents the box-count-only rule accepted', () => {
    const badBoxes: unknown[] = [
      [null],
      ['box'],
      [[]],
      [{ x: '0' }],
      [{ y: Number.NaN }],
      [{ w: Number.POSITIVE_INFINITY }],
      [{ page: '1' }],
      [{ page: Number.NaN }],
      [{ arbitrary: 'x'.repeat(10000) }],
      Array(MAX_ANNOTATION_ROW_BOXES + 1).fill({ x: 0, y: 0, w: 1, h: 1 })
    ]
    for (const boxes of badBoxes) {
      expect(annotationBoxesAllowed(boxes), JSON.stringify(boxes)?.slice(0, 40)).toBe(false)
    }
    // An arbitrary extra key is refused even when its value is small.
    expect(annotationBoxesAllowed([{ x: 0, label: 'ok' }])).toBe(false)
    expect(annotationBoxesAllowed([{ page: 1, x: 0, y: 0, w: 1, h: 1 }])).toBe(true)
  })

  it('the whole-table row door now reads the shape rule for rects and pos', () => {
    expect(isAnnotationRowAllowed(row())).toBe(true)
    expect(isAnnotationRowAllowed(row({ rects: [null] }))).toBe(false)
    expect(isAnnotationRowAllowed(row({ pos: [{ page: '1' }] }))).toBe(false)
    expect(isAnnotationRowAllowed(row({ rects: 'not an array' }))).toBe(false)
    expect(isAnnotationRowAllowed(row({ rects: Array(MAX_ANNOTATION_ROW_BOXES).fill({ x: 0, y: 0, w: 1, h: 1 }) }))).toBe(true)
    expect(isAnnotationTableAllowed([row(), row({ rects: ['x'] })])).toBe(false)
    expect(isAnnotationTableAllowed([row(), row({ pos: [{ page: 1, x: 0, y: 0 }] })])).toBe(true)
  })

  it('the source still points the table door at the shared rule', () => {
    const caps = read('shared/ipcInputCaps.ts')
    expect(caps).toContain('if (boxes !== undefined && !annotationBoxesAllowed(boxes)) return false')
    expect(caps).toContain('if (!isAnnotationRowAllowed(row)) return false')
    expect(read('shared/annotationEdit.ts')).toContain('export { annotationBoxesAllowed, annotationRowKeysAllowed }')
    expect(read('shared/annotationSyncIntent.ts')).toContain('annotationBoxesAllowed')
  })
})

/* --------------------------------------------------- config TEXT key caps */

describe('the two unbounded config text keys join the others', () => {
  it('a real citation style and sync marker survive, an oversized one does not', () => {
    expect(safeConfigPatch({ citeStyle: 'APA 7th', lastSync: '2026-12-26T01:00:00.000Z' }))
      .toEqual({ citeStyle: 'APA 7th', lastSync: '2026-12-26T01:00:00.000Z' })
    const atCap = 'x'.repeat(500)
    expect(safeConfigPatch({ citeStyle: atCap, lastSync: atCap }))
      .toEqual({ citeStyle: atCap, lastSync: atCap })
    expect(safeConfigPatch({ citeStyle: 'x'.repeat(501), lastSync: 'x'.repeat(501) })).toEqual({})
    expect(safeConfigPatch({ citeStyle: 42, lastSync: null })).toEqual({})
    // Neighbouring keys keep their own, larger or stricter rules.
    expect(safeConfigPatch({ theme: 'dark', language: 'en', exportDir: 'x'.repeat(MAX_EXPORT_PATH_LENGTH) }))
      .toEqual({ theme: 'dark', language: 'en', exportDir: 'x'.repeat(MAX_EXPORT_PATH_LENGTH) })
  })

  it('the same 500-character config cap is named at the boundary', () => {
    expect(read('shared/pathPolicy.ts'))
      .toContain("if ((key === 'citeStyle' || key === 'lastSync') && !isWithinLength(value, MAX_CONFIG_TEXT)) continue")
    expect(read('shared/pathPolicy.ts')).toContain('const MAX_CONFIG_TEXT = 500')
  })
})

/* ------------------------------------------- the updater's terminal arm */

describe('a synchronous updater throw cannot pin the download slot', () => {
  it('startDownload owns the throw and returns it through the existing channel', () => {
    const src = read('electron/main/updater.ts')
    const start = src.indexOf('function startDownload()')
    const block = src.slice(start, src.indexOf('/**', start))
    expect(block).toContain('const transfer = autoUpdater.downloadUpdate()')
    expect(block).toContain('settledWork(transfer)')
    expect(block).toContain('try {')
    expect(block).toContain('} catch (e) {')
    expect(block).toContain('return Promise.reject(e)')
    expect((block.match(/downloadInFlight = false/g) ?? [])).toHaveLength(2)
    expect(block.indexOf('void held.then(')).toBeLessThan(block.indexOf('raceWithTimeout('))
    expect(block.indexOf('return Promise.reject(e)')).toBeGreaterThan(block.indexOf('raceWithTimeout('))
    expect(block).not.toContain('.finally(')
    // The two callers and their error reporters are unchanged.
    expect(src).toContain('void startDownload()?.catch(')
    expect(src).toContain('const work = startDownload()')
    expect(src).toContain('reportUpdateError(e)')
    expect(src).toContain('function startDownload(): Promise<void> | null')
  })
})

/* ------------------------------ path caps, byte shapes and terminal catches */

describe('the remaining input doors and the ends of two async chains', () => {
  it('paths are bounded before the guard resolves them', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('MAX_EXPORT_PATH_LENGTH,')
    expect(system).toContain('if (!isWithinLength(f, MAX_EXPORT_PATH_LENGTH)) return null')
    expect((system.match(/!isWithinLength\(p, MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
    expect(system).toContain('limitExportPlanFiles(Array.isArray(files) ? files : [])')
    expect(system).toContain('if (!allowed(f)) return null')
  })

  it('the import bytes are narrowed before Buffer.from', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('if (!isImportPdfSizeAllowed(bytes?.byteLength)) throw new Error(IMPORT_PDF_TOO_LARGE)')
    expect(docs).toContain('if (!(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes))) throw new Error(IMPORT_PDF_TOO_LARGE)')
    expect(docs.indexOf('ArrayBuffer.isView(bytes)')).toBeGreaterThan(docs.indexOf('isImportPdfSizeAllowed(bytes?.byteLength)'))
    expect(docs.indexOf('ArrayBuffer.isView(bytes)')).toBeLessThan(docs.indexOf('const buf = Buffer.from(bytes)'))
  })

  it('both fire-and-forget chains name a terminal status failure', () => {
    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain("console.error('[ft] build-terminal status failed', String(e))")
    expect(ftops).toContain("console.error('[ft] index-added terminal status failed', String(e))")
    expect(ftops).toContain('sendFtProgress(await ftStatusAnswerAsync())')
    expect(ftops).toContain('.catch(async (e) => {')
    expect(ftops).toContain("console.error('[ft] build failed', String(e))")
    expect(ftops).toContain("console.error('[ft] index-added failed', String(e))")
    expect((ftops.match(/safeSend\(/g) ?? [])).toHaveLength(2)
  })

  it('both index scans recheck the generation after yielding a turn', () => {
    for (const file of ['electron/main/fulltext.ts', 'electron/main/refsindex.ts']) {
      const src = read(file)
      const start = src.indexOf('await nextTurn()')
      const block = src.slice(src.lastIndexOf('while (!r.done)', start), src.indexOf('return r.done ? r.value : []', start))
      expect(block, file).toContain('await nextTurn()')
      expect((block.match(/if \(mine !== searchGeneration\) return \[\]/g) ?? []), file).toHaveLength(2)
      expect(block.indexOf('await nextTurn()'), file)
        .toBeLessThan(block.lastIndexOf('if (mine !== searchGeneration) return []'))
    }
  })
})

/* -------------------------------------------- the last duplicate announcements */

describe('a described sentence is not a live region', () => {
  it('the settings update row leaves the announcement to the status bar', () => {
    const settings = read('src/components/Settings.tsx')
    const line = settings.slice(settings.indexOf('className={upd?.phase'), settings.indexOf('{t(update.key, update.vars)}'))
    expect(line).toContain('aria-live="off"')
    expect(line).not.toContain('role="status"')
    expect(settings).toContain('role="status"')
    expect(settings).toContain('{t(update.key, update.vars)}')
    // StatusBar still speaks exactly one sentence per phase.
    expect(read('src/components/StatusBar.tsx')).toContain('updateSpokenLine(upd, upd?.current')
    expect(read('tests/last-page-read-ceilings-restore-noop-and-twenty-ninth-coarse.test.ts'))
      .toContain('aria-live="off"')
  })

  it('the four input-cap chips stay descriptive without being polite regions', () => {
    const sites: [string, string][] = [
      ['src/components/Toolbar.tsx', 'search-cap-hint'],
      ['src/components/FolderTree.tsx', 'folder-filter-cap-hint'],
      ['src/components/NotesView.tsx', 'notes-filter-cap-hint'],
      ['src/components/TrashView.tsx', 'trash-filter-cap-hint']
    ]
    for (const [file, id] of sites) {
      const src = read(file)
      const start = src.indexOf(`id="${id}"`)
      const innerClose = src.indexOf('</span>', start)
      const chip = src.slice(start, src.indexOf('</span>', innerClose + 1))
      expect(chip, file).toContain('aria-live="off"')
      expect(chip, file).not.toContain('role="status"')
      expect(chip, file).toContain('title={capMessage}')
      expect(chip, file).toContain('<span className="sr-only">{capMessage}</span>')
      expect(src, file).toContain('role="status"')
    }
  })

  it('the touch tooltip keeps its role but not a second announcement', () => {
    const tooltip = read('src/components/TouchTooltip.tsx')
    expect(tooltip).toContain('role="tooltip"')
    expect(tooltip).not.toContain('aria-live=')
    expect(tooltip).toContain('{tip.title}')
  })
})

/* --------------------------------------------- the last uncalibrated wash */

describe('the pressed recycle-bin row keeps its small text readable', () => {
  const luminance = (hex: string): number => {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const contrast = (a: string, b: string): number => {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
    return (x! + 0.05) / (y! + 0.05)
  }
  const token = (css: string, name: string, from: number): string => {
    const match = css.slice(from).match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`))
    return match?.[1] ?? ''
  }

  it('the light pressed wash needs the --fg-dim re-point', () => {
    const base = read('src/styles/base.css')
    const lightFrom = base.indexOf('--fg: #1c1e21;')
    const fg = token(base, '--fg', lightFrom)
    const fgDim = token(base, '--fg-dim', lightFrom)
    const hover = token(base, '--btn-hover', lightFrom)
    expect([fg, fgDim, hover]).toEqual(['#1c1e21', '#586c83', '#d5e6f8'])
    expect(contrast(fgDim, hover)).toBeLessThan(4.5)
    expect(contrast(fg, hover)).toBeGreaterThanOrEqual(4.5)
  })

  it('the active rule re-points it and the small text still uses the token', () => {
    const css = read('src/styles/tree-actions.css')
    const active = css.slice(css.indexOf('.dupe-group .trash-row:active,'))
    const rule = active.slice(0, active.indexOf('}'))
    expect(rule).toContain('background: var(--btn-hover)')
    expect(rule).toContain('--fg-dim: var(--fg);')
    const small = css.slice(css.indexOf('.trash-row .n {')).split('}')[0]!
    expect(small).toContain('color: var(--fg-dim)')
    expect(read('tests/pane-boundaries-row-labels-and-empty-result.test.ts'))
      .toContain("'.dupe-group .trash-row:active,'")
  })
})
