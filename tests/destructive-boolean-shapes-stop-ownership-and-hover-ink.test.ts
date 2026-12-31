/**
 * A twenty-seventh pass: IPC booleans that reached destructive branches on a
 * truthy non-boolean, answer shapes that a queue overflow could bypass, stop
 * targets held in one slot while two runs were in flight, a start-up annotation
 * pass with no in-flight join, a prototype-chain placeholder table, an
 * Infinity deadline that still installed a timer, and the hover/focus washes
 * whose small ink was never re-pointed.
 *
 * Pure rules and source-string guards. No module is stubbed on the output side.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { pdfNameFor } from '../electron/main/pdfname'
import { createActionDeadline } from '../src/lib/actionDeadline'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const files = read('electron/main/ipc/files.ts')
const system = read('electron/main/ipc/system.ts')
const marks = read('electron/main/ipc/marks.ts')
const app = readAppSource(read)
const base = read('src/styles/base.css')

function cssRule(css: string, selector: string): string {
  const from = css.indexOf(selector)
  expect(from, selector).toBeGreaterThanOrEqual(0)
  return css.slice(from, css.indexOf('}', from))
}

function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const f = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.7152 * f(c[2]!)
}
function contrast(a: string, b: string): number {
  const x = lum(a)
  const y = lum(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function token(name: string): [string, string] {
  const found = [...base.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`, 'g'))].map(
    (m) => m[1]!
  )
  expect(found.length, name).toBe(2)
  return [found[0]!, found[1]!]
}

describe('the destructive IPC booleans take a real boolean', () => {
  it('pdf:rename derives its phase and its apply gate from === true', () => {
    expect(files).toContain('const shouldApply = apply === true')
    expect(files).toContain("phase: shouldApply ? 'rename' : 'check'")
    expect(files).toContain('if (!shouldApply) return { total: plan.length, renamed: 0, skipped: 0, sample }')
    expect(files).not.toContain('phase: apply ?')
  })

  it('ft:build does not coerce a truthy non-boolean into a whole-index rebuild', () => {
    const arm = files.slice(files.indexOf("ipcMain.handle('ft:build'"))
    expect(arm.slice(0, 400)).toContain('startBuildAsync(rebuild === true)')
    expect(files).not.toContain('startBuildAsync(!!rebuild)')
  })

  it('the download lane overflow is folded back into PdfDownloadResult', () => {
    const from = files.indexOf("ipcMain.handle('pdf:download'")
    const block = files.slice(from, files.indexOf('// There is deliberately no channel', from))
    expect(block).toContain('downloadLimiter.run(() => runPdfDownload(docId))')
    expect(block).toContain('.catch((e) => ({ ok: false as const, error: ipcErrorText(e) }))')
    expect(block).toContain('if (downloadsInFlight.get(docId) === answer) downloadsInFlight.delete(docId)')
    expect(block).toContain('downloadsInFlight.set(docId, answer)')
  })
})

describe('every in-flight run keeps a stop target', () => {
  it('rename owns a set of runs and the cancel press reaches all of them', () => {
    const from = files.indexOf("ipcMain.handle('pdf:renameCancel'")
    const cancel = files.slice(from, from + 600)
    expect(files).toContain('const activeRenameRuns = new Set<RenameRun>()')
    expect(files).toContain('activeRenameRuns.add(run)')
    expect(files).toContain('activeRenameRuns.delete(run)')
    expect(cancel).toContain('if (!activeRenameRuns.size) return { ok: false }')
    expect(cancel).toContain('for (const run of activeRenameRuns)')
    expect(cancel).toContain('run.stopped = true')
    expect(cancel).toContain('return { ok: true, phase }')
  })

  it('export:leave owns a set and only answers ok when a run was stopped', () => {
    const from = system.indexOf("ipcMain.handle('export:leaveCancel'")
    const cancel = system.slice(from, from + 300)
    expect(system).toContain('const activeLeaveRuns = new Set<{ stopped: boolean }>()')
    expect(system).toContain('activeLeaveRuns.add(run)')
    expect(system).toContain('activeLeaveRuns.delete(run)')
    expect(cancel).toContain('for (const run of activeLeaveRuns) run.stopped = true')
    expect(cancel).toContain('return { ok: activeLeaveRuns.size > 0 }')
    expect(system).not.toContain('let activeLeaveRun:')
  })

  it('the quiet annotation pass joins one in-flight answer', () => {
    const from = marks.indexOf('let activeStartupMarks')
    const gate = marks.slice(from, marks.indexOf("ipcMain.handle('annotations:syncAtStart'", from))
    expect(gate).toContain('if (joined) return joined as Promise<T>')
    expect(gate).toContain('activeStartupMarks = pass')
    expect(gate).toContain('if (activeStartupMarks === pass) activeStartupMarks = null')
    expect(gate).toContain('void pass.then(')
    expect(marks).toContain("ipcMain.handle('annotations:syncAtStart', () => oneStartupMarksPass(async () => {")
  })
})

describe('a template cannot reach the prototype chain', () => {
  it('inherited keys are dropped like any unknown placeholder', () => {
    const doc = { title: 'A real title' } as Parameters<typeof pdfNameFor>[0]
    expect(pdfNameFor(doc, undefined, '{__proto__}')).toBe('download.pdf')
    expect(pdfNameFor(doc, undefined, '{constructor}')).toBe('download.pdf')
    expect(pdfNameFor(doc, undefined, '{toString}')).toBe('download.pdf')
    expect(pdfNameFor(doc, undefined, '{notAField} - {title}')).toBe('A real title.pdf')
    expect(read('electron/main/pdfname.ts')).toContain('Object.hasOwn(vals, k)')
  })

  it('known placeholders still expand to the same filename', () => {
    const doc = { title: 'State-of-the-art survey', year: 2024 } as Parameters<typeof pdfNameFor>[0]
    expect(pdfNameFor(doc, undefined, '{authors} - {year} - {title}')).toBe(
      '2024 - State-of-the-art survey.pdf'
    )
  })
})

describe('the Infinity deadline opt-out does not install a timer', () => {
  it('a real-clock-shaped injected clock sees no timer for an opt-out race', async () => {
    let pending = 0
    const clock = {
      set: <T,>(_fn: () => void, _ms: number): T => {
        pending++
        return 1 as T
      },
      clear: () => {
        pending--
      }
    }
    const deadline = createActionDeadline(Infinity, { now: () => 0, clock })
    expect(await deadline.race(Promise.resolve(7))).toBe(7)
    expect(pending).toBe(0)
    expect(() => deadline.check()).not.toThrow()
    expect(deadline.expired()).toBe(false)
  })

  it('a finite budget still bounds one await', async () => {
    const deadline = createActionDeadline(50, { now: () => 0 })
    expect(deadline.remaining()).toBe(50)
    expect(await deadline.race(Promise.resolve('bounded'))).toBe('bounded')
  })

  it('the opt-out gate sits before the remaining-budget check', () => {
    const src = read('src/lib/actionDeadline.ts')
    const race = src.slice(src.indexOf('race<T>(work: Promise<T>)'))
    expect(race.slice(0, 600)).toContain('if (budget === Infinity) return work')
    expect(race.slice(0, 600)).toContain('raceWithTimeout(work, left, fail, options.clock)')
    expect(race.indexOf('if (budget === Infinity) return work')).toBeLessThan(
      race.indexOf('raceWithTimeout(work, left, fail, options.clock)')
    )
  })
})

describe('the window answers a held key once', () => {
  it('font-size shortcuts keep repeat, composition and text-field gates', () => {
    const from = app.indexOf("(e.key === '=' || e.key === '+')")
    const block = app.slice(from, app.indexOf('Undo and citation-copy', from))
    expect(block.match(/if \(e\.repeat \|\| e\.isComposing\)/g)).toHaveLength(2)
    expect(block.match(/if \(isTypingFocus\(e\.target\)\) return/g)).toHaveLength(2)
    expect(block).toContain('bumpFont(1)')
    expect(block).toContain('bumpFont(-1)')
  })

  it('undo and citation-copy refuse autorepeat without breaking the later gate', () => {
    expect(app).toMatch(
      /if \(isTypingFocus\(e\.target\)\) return\s+if \(\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'z'/
    )
    const from = app.indexOf("e.key === 'z' && !e.shiftKey")
    const block = app.slice(from, app.indexOf("window.addEventListener('keydown', h)", from))
    expect(block.match(/if \(e\.repeat\) \{/g)).toHaveLength(2)
    expect(block).toContain('undoRef.current()')
    expect(block).toContain('copyRef.current()')
  })

  it('the once-built sync delegate reads the live translator', () => {
    const from = app.indexOf('  const chrome = chromeDelegates.current ??= {')
    const block = app.slice(from, from + 2200)
    expect(block).toContain("translatorRef.current('同步失败')")
    expect(block).not.toContain("translator('同步失败')")
  })
})

describe('hover and keyboard focus are wash surfaces too', () => {
  const [fgDark, fgLight] = token('fg')
  const [dimDark, dimLight] = token('fg-dim')
  const [hoverDark, hoverLight] = token('hover')

  it('the old small ink really is under the floor on the light hover well', () => {
    expect(contrast(dimLight, hoverLight)).toBeLessThan(4.5)
    expect(contrast(dimDark, hoverDark)).toBeGreaterThan(4.5)
  })

  it('the new re-point clears AA in both themes', () => {
    expect(contrast(fgLight, hoverLight)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(fgDark, hoverDark)).toBeGreaterThanOrEqual(4.5)
    for (const p of ['src/styles/results.css', 'src/styles/overlays.css']) {
      expect(read(p)).toContain('--fg-dim: var(--fg);')
      expect(read(p)).toContain('--star-off: var(--fg-dim);')
    }
  })

  it('result cards, rows, sort picks and note rows each name their wash states', () => {
    expect(read('src/styles/results.css')).toContain('.res-row:hover,')
    expect(read('src/styles/results.css')).toContain('.res-row:focus-visible {')
    const overlays = read('src/styles/overlays.css')
    expect(overlays).toContain('.row:hover,')
    expect(overlays).toContain('.sort-pick:focus-visible,')
    expect(overlays).toContain('.notes-row:hover,')
    expect(overlays).toContain('.notes-row:focus-within {')
  })

  it('the candidate card and the recycle-bin row lift their own ink', () => {
    expect(cssRule(read('src/styles/first-run.css'), '.cand-row:hover,')).toContain(
      '--accent-text: var(--fg);'
    )
    const tree = read('src/styles/tree-actions.css')
    expect(tree).toContain('--fg-dim: var(--fg);')
    expect(tree).toContain('--accent-text: var(--fg);')
  })

  it('three nowrap flex titles can actually shrink to their ellipsis', () => {
    expect(cssRule(read('src/styles/first-run.css'), '.cand-row .t {')).toContain('min-width: 0;')
    expect(cssRule(read('src/styles/overlays.css'), '.col-views .ol-row .name {')).toContain('min-width: 0;')
    expect(cssRule(read('src/styles/tree-actions.css'), '.trash-row .t {')).toContain('min-width: 0;')
  })
})
