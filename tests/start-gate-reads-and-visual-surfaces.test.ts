/**
 * This round closes three kinds of gap: a one-shot start-up pull whose
 * StrictMode gate was never raised again, five unbounded reads of the same
 * local annotation table, and two places where a CSS opacity made the most
 * useful sentence (or an entire still-clickable row) fail AA. It also removes
 * the last per-keystroke linear scans behind selection and arrow navigation,
 * and shares one directory listing across concurrent callers in the main
 * process.
 *
 * Behaviour tests use the real pure modules with injected clocks/readers;
 * everything that needs a live window or Electron main process is a source
 * guard, in the style of the rest of the suite.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { readAnnotationTable } from '../src/lib/annotationRead'
import { resolveSelected, stepIndex } from '../src/lib/selectedDoc'
import { createPdfNameFlights } from '../electron/main/pdfindex'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import { clampToRange } from '../shared/clamp'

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

/** A clock whose timers only fire when a test says so. */
function fakeClock() {
  let current = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => {
      cleared++
      timers.delete(handle as number)
    }
  }
  return {
    clock,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size,
    cleared: () => cleared
  }
}

/** A controllable reader for the single-flight rule. */
function controlledReader() {
  const calls: string[] = []
  const pending = new Map<string, { resolve: (v: string[]) => void; reject: (e: Error) => void }>()
  const getter = (dir: string) => {
    calls.push(dir)
    return new Promise<string[]>((resolve, reject) => pending.set(dir, { resolve, reject }))
  }
  return {
    getter,
    calls,
    pending,
    settle(dir: string, names: string[]) { pending.get(dir)!.resolve(names) },
    fail(dir: string, error: Error) { pending.get(dir)!.reject(error) }
  }
}

describe('one bounded door for the annotation table', () => {
  it('a stalled local read rejects with advice that does not blame the network', async () => {
    const fake = fakeClock()
    const api = { loadAnnotations: () => new Promise<never>(() => {}) }
    const pending = readAnnotationTable(api, IPC_STATUS_TIMEOUT_MS, fake.clock)
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(IPC_STATUS_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('IPC 未在')
    expect(caught).toBeInstanceOf(Error)
    expect(classifyActionFailure(caught)).toBe('other')
    expect(friendlyError(caught, '删除标注失败')).toContain('稍后重试')
    expect(friendlyError(caught, '删除标注失败')).not.toContain('检查连接')
    expect(fake.pending()).toBe(0)
  })

  it('a fast answer is returned unchanged and the ceiling is released', async () => {
    const fake = fakeClock()
    const rows = [{ id: 'a' }, { id: 'b' }]
    const api = { loadAnnotations: async () => rows as never }
    const before = fake.cleared()
    expect(await readAnnotationTable(api, IPC_STATUS_TIMEOUT_MS, fake.clock)).toBe(rows)
    expect(fake.pending()).toBe(0)
    expect(fake.cleared()).toBe(before + 1)
  })

  it('every call site in App uses the door and the module uses the neutral ceiling', () => {
    const app = readAppSource(read)
    expect((app.match(/readAnnotationTable\(\)/g) ?? []).length).toBe(4)
    expect(app).not.toContain('window.api.loadAnnotations()')
    expect(app).toContain("import { readAnnotationTable } from '../annotationRead'")
    const mod = read('src/lib/annotationRead.ts')
    expect(mod).toContain('raceWithTimeout(')
    expect(mod).toContain('() => unresponsiveIpcError(ms)')
    expect(mod).toContain('ms: number = IPC_STATUS_TIMEOUT_MS')
    expect(read('tsconfig.node.json')).toContain('"src/lib/annotationRead.ts"')
    // The export hook keeps its own ceiling; this round did not remove it.
    expect(read('src/lib/hooks/useExport.ts'))
      .toContain('window.api.loadAnnotations(), IPC_STATUS_TIMEOUT_MS')
  })
})

describe('the start-up gate survives StrictMode', () => {
  it('the second setup raises the gate before the cleanup lowers it', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    const setup = hook.indexOf('startupAlive.current = true')
    const cleanup = hook.indexOf('startupAlive.current = false')
    const gate = hook.indexOf('if (!startupAlive.current) return')
    expect(setup).toBeGreaterThan(-1)
    expect(setup).toBeLessThan(cleanup)
    expect(cleanup).toBeLessThan(gate)
    expect(hook.indexOf('window.api.appVersion()')).toBeGreaterThan(setup)
    expect(hook.slice(setup, setup + 80)).toContain('let dead = false')
  })
})

interface Row { id: string; title?: string }

describe('selection and arrow keys answer from one id lookup', () => {
  const rows: Row[] = [
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
    { id: 'c', title: 'C' }
  ]
  const docsById = new Map(rows.map((d) => [d.id, d]))
  const pinned: Row = { id: 'p', title: 'Pinned only' }

  it('matches the old two-scan expression for every shape of selection', () => {
    const reference = (id: string | null, inDocs: Row[], inPinned: Row | null) => {
      // The visible list is a reordering of the library, never an extra set
      // of rows, so an empty library cannot have a visible row.
      const visible = inDocs.length ? [inDocs[2]!, inDocs[0]!] : []
      return visible.find((d) => d.id === id) ??
        inDocs.find((d) => d.id === id) ??
        (inPinned?.id === id ? inPinned : null) ?? null
    }
    for (const id of ['a', 'b', 'c', 'p', 'missing', null]) {
      expect(resolveSelected(id, docsById, pinned)).toBe(reference(id, rows, pinned))
      expect(resolveSelected(id, docsById, null)).toBe(reference(id, rows, null))
      expect(resolveSelected(id, new Map(), pinned)).toBe(reference(id, [], pinned))
    }
  })

  it('matches the old clamp expression for every direction and boundary', () => {
    for (const length of [0, 1, 3]) {
      for (const cur of [-1, 0, 1, 2, 3]) {
        for (const delta of [-3, -1, 1, 3]) {
          const oldCur = cur < length && cur >= 0 && length > 0 ? cur : -1
          const from = oldCur < 0 ? (delta > 0 ? -1 : 0) : oldCur
          const next = clampToRange(from + delta, 0, length - 1)
          const expected = length === 0 || next === oldCur ? -2 : next
          expect(stepIndex(oldCur, delta, length) ?? -2).toBe(expected)
        }
      }
    }
  })

  it('the app hands the pure rules a memoised index and the existing id map', () => {
    const app = readAppSource(read)
    expect(app).toContain('resolveSelected(selId, docsById, pinned)')
    expect(app).toContain('[selId, docsById, pinned]')
    expect(app).toContain('() => documentIndexes.rowNumbers(filtered)')
    expect(app).toContain('filteredIndex.get(selId)')
    expect(app).toContain('stepIndex(cur, delta, filtered.length)')
    expect(app).not.toContain('filtered.find((d) => d.id === selId)')
    expect(app).not.toContain('filtered.findIndex((d) => d.id === selId)')
    expect(read('src/lib/selectedDoc.ts')).toContain('clampToRange(from + delta, 0, length - 1)')
    // The smoke run counts clamp call sites over a fixed file list; the
    // navigation one moved out of App but is still the same shared rule.
    expect(read('electron/main/smoke.ts')).toContain("'src/lib/selectedDoc.ts'")
    expect(read('tsconfig.node.json')).toContain('"src/lib/selectedDoc.ts"')
  })
})

describe('one directory listing per concurrent burst', () => {
  it('shares an in-flight answer and starts a fresh read after it settles', async () => {
    const reader = controlledReader()
    const flights = createPdfNameFlights(reader.getter)
    const first = flights.read('/pdfs')
    const second = flights.read('/pdfs')
    expect(first).toBe(second)
    expect(reader.calls).toEqual(['/pdfs'])
    expect(flights.pending()).toBe(1)
    reader.settle('/pdfs', ['a.pdf'])
    expect(await first).toEqual(['a.pdf'])
    expect(await second).toEqual(['a.pdf'])
    expect(flights.pending()).toBe(0)
    const third = flights.read('/pdfs')
    expect(reader.calls).toEqual(['/pdfs', '/pdfs'])
    reader.settle('/pdfs', ['a.pdf', 'b.pdf'])
    expect(await third).toEqual(['a.pdf', 'b.pdf'])
  })

  it('different directories do not share a flight, and an empty one does no IO', async () => {
    const reader = controlledReader()
    const flights = createPdfNameFlights(reader.getter)
    const a = flights.read('/one')
    const b = flights.read('/two')
    expect(a).not.toBe(b)
    expect(reader.calls).toEqual(['/one', '/two'])
    expect(flights.pending()).toBe(2)
    expect(await flights.read('')).toEqual([])
    expect(reader.calls).toHaveLength(2)
    reader.settle('/one', [])
    reader.settle('/two', ['x.pdf'])
    expect(await a).toEqual([])
    expect(await b).toEqual(['x.pdf'])
    expect(flights.pending()).toBe(0)
  })

  it('a failed reader is released so the next caller can retry', async () => {
    const reader = controlledReader()
    const flights = createPdfNameFlights(reader.getter)
    const failed = flights.read('/pdfs')
    reader.fail('/pdfs', new Error('EACCES'))
    await expect(failed).rejects.toThrow('EACCES')
    expect(flights.pending()).toBe(0)
    const retry = flights.read('/pdfs')
    expect(reader.calls).toEqual(['/pdfs', '/pdfs'])
    reader.settle('/pdfs', ['ok.pdf'])
    expect(await retry).toEqual(['ok.pdf'])
  })

  it('the real reader keeps its Dirent filter and shares only the in-flight promise', () => {
    const pdfindex = read('electron/main/pdfindex.ts')
    expect(pdfindex).toContain('await fsp.readdir(pdfDir, { withFileTypes: true })')
    expect(pdfindex).toContain('const pdfNameFlights = createPdfNameFlights(listPdfNames)')
    expect(pdfindex).toContain('return pdfNameFlights.read(pdfDir)')
    expect(pdfindex).toContain('void answer.then(release, release)')
    // No TTL cache: a PDF written after a burst must be visible to the next one.
    expect(pdfindex).not.toContain('TTL')
    expect(pdfindex).not.toContain('Date.now()')
  })
})

describe('text that has to be read is not dimmed below AA', () => {
  const luminance = (hex: string): number => {
    const h = hex.replace('#', '')
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    const [r, g, b] = rgb.map((v) =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    )
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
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
    return [
      { name: 'dark', css: css.slice(0, split) },
      { name: 'light', css: css.slice(split) }
    ]
  }

  it('a still-clickable duplicate candidate row keeps a non-colour cue', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('.cand-dup {')).split('}')[0]!
    expect(block).toContain('box-shadow: inset 3px 0 0 var(--accent)')
    expect(block).not.toContain('opacity')
    expect(read('src/components/AddByIdView.tsx'))
      .toContain("className={dup ? 'cand-row cand-dup' : 'cand-row'}")
    for (const theme of themes()) {
      const bg = token(theme.css, 'surface')
      for (const name of ['fg', 'fg-dim']) {
        const fg = token(theme.css, name)
        expect(ratio(fg, bg), theme.name).toBeGreaterThanOrEqual(4.5)
        expect(ratio(blend(fg, bg, 0.45), bg), theme.name).toBeLessThan(4.5)
      }
    }
  })

  it('the empty-state sub-line clears AA on every surface it can sit on', () => {
    const css = read('src/styles/results.css')
    const block = css.slice(css.indexOf('.empty .sub {')).split('}')[0]!
    expect(block).not.toContain('opacity')
    expect(css).toContain('.empty:not([style])')
    for (const theme of themes()) {
      const fg = token(theme.css, 'fg-dim')
      for (const surface of ['surface', 'panel', 'bg', 'bg-3']) {
        const value = token(theme.css, surface)
        expect(ratio(fg, value), surface).toBeGreaterThanOrEqual(4.5)
        // The old 0.85 was a real light-theme regression, not a rounding
        // worry: dark surfaces still cleared AA at 5.50–6.33:1.
        if (theme.name === 'light') {
          expect(ratio(blend(fg, value, 0.85), value), surface).toBeLessThan(4.5)
        }
      }
    }
  })
})
