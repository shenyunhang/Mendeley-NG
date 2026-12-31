/**
 * This round's three surfaces:
 *
 * - the last export invoke without a ceiling gets a budget that follows the
 *   number of copies, and the three plain file exports get a busy gate with
 *   a visible, announced state instead of a second native save dialog;
 * - the last few structures rebuilt on every App render (the row menu, the
 *   paper activation chain, three copies of the library's id index) give way
 *   to one memo and one shared index;
 * - the remaining element-level opacities stop discounting interactive text
 *   and focus rings, and the one result row without a 26px target gets one.
 *
 * Budget values, contrast numbers and the highlight wash are computed here
 * against the real tokens; DOM behaviour belongs to the smoke run, so the
 * wiring is checked with source guards in the project's usual style.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  exportLeaveBudgetMs,
  LEAVE_COPY_LANES
} from '../src/lib/exportBudget'
import {
  EXPORT_LEAVE_MAX_TIMEOUT_MS,
  EXPORT_LEAVE_MIN_TIMEOUT_MS,
  EXPORT_LEAVE_WAVE_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS,
  MANUAL_SYNC_TIMEOUT_MS
} from '../src/lib/timing'
import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from '../src/lib/ipcTimeout'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import { highlightWash, DEFAULT_HIGHLIGHT_COLOR } from '../src/lib/pdfgeom'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => { timers.delete(handle as number) }
  }
  return {
    clock,
    pending: () => timers.size,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    }
  }
}

describe('the long export has a budget that follows its work', () => {
  it('keeps a manual sync as the floor and an absolute cap as the ceiling', () => {
    expect(EXPORT_LEAVE_MIN_TIMEOUT_MS).toBe(MANUAL_SYNC_TIMEOUT_MS)
    expect(EXPORT_LEAVE_WAVE_TIMEOUT_MS).toBe(IPC_STATUS_TIMEOUT_MS)
    expect(LEAVE_COPY_LANES).toBe(4)
    expect(exportLeaveBudgetMs(0)).toBe(EXPORT_LEAVE_MIN_TIMEOUT_MS)
    expect(exportLeaveBudgetMs(1)).toBe(EXPORT_LEAVE_MIN_TIMEOUT_MS)
    expect(exportLeaveBudgetMs(1000)).toBe(EXPORT_LEAVE_MAX_TIMEOUT_MS)
    expect(exportLeaveBudgetMs(20000)).toBe(EXPORT_LEAVE_MAX_TIMEOUT_MS)
  })

  it('matches the wave-by-wave reference for every shape', () => {
    const reference = (copies: number) =>
      Math.min(
        EXPORT_LEAVE_MAX_TIMEOUT_MS,
        Math.max(
          EXPORT_LEAVE_MIN_TIMEOUT_MS,
          Math.ceil(copies / LEAVE_COPY_LANES) * EXPORT_LEAVE_WAVE_TIMEOUT_MS
        )
      )
    for (const n of [0, 1, 3, 4, 5, 23, 24, 25, 91, 92, 100, 500, 2400]) {
      expect(exportLeaveBudgetMs(n), `copies ${n}`).toBe(reference(n))
    }
    expect(exportLeaveBudgetMs(92)).toBeGreaterThan(exportLeaveBudgetMs(0))
    expect(exportLeaveBudgetMs(92)).toBe(92 / LEAVE_COPY_LANES * EXPORT_LEAVE_WAVE_TIMEOUT_MS)
  })

  it('a malformed count cannot turn the ceiling into Infinity or NaN', () => {
    for (const bad of [NaN, Infinity, -Infinity, -3, 2.9, 'x' as unknown as number]) {
      const ms = exportLeaveBudgetMs(bad)
      expect(Number.isFinite(ms)).toBe(true)
      expect(ms).toBeGreaterThanOrEqual(EXPORT_LEAVE_MIN_TIMEOUT_MS)
      expect(ms).toBeLessThanOrEqual(EXPORT_LEAVE_MAX_TIMEOUT_MS)
    }
    expect(exportLeaveBudgetMs(7.9)).toBe(exportLeaveBudgetMs(7))
  })

  it('a lost local channel rejects with the neutral sentence, not "check the network"', async () => {
    const fake = fakeClock()
    const budget = exportLeaveBudgetMs(40)
    let resolve!: (v: { copied: number }) => void
    const work = new Promise<{ copied: number }>((res) => { resolve = res })
    const run = raceWithTimeout(work, budget, () => unresponsiveIpcError(budget), fake.clock)
    const settled = run.then((v) => ({ ok: v }), (e) => ({ err: e }))
    fake.advance(budget - 1)
    expect(fake.pending()).toBe(1)
    fake.advance(1)
    const answer = await settled
    const caught = 'err' in answer ? answer.err : null
    expect(String(caught)).toContain(`IPC 未在 ${budget} ms 内答复`)
    expect(classifyActionFailure(caught)).toBe('other')
    const en = makeTranslator('en')
    expect(friendlyError(caught, 'Export failed', en)).toContain('retry in a moment')
    expect(friendlyError(caught, 'Export failed', en)).not.toContain('Check your connection')
    // The late answer still has a handler through the race; no unhandled tail.
    resolve({ copied: 40 })
    await Promise.resolve()
    expect(fake.pending()).toBe(0)
  })

  it('the budget, the gate and the batch size are wired at their call sites', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('import { exportLeaveBudgetMs }')
    expect(hook).toContain('const budgetMs = exportLeaveBudgetMs(copies.length)')
    expect(hook).toContain('() => unresponsiveIpcError(budgetMs)')
    expect(hook.indexOf('const budgetMs')).toBeLessThan(hook.indexOf('window.api.leaveLibrary(dir, files, copies)'))
    expect(hook).toContain('const askSaveText = async (')
    expect((hook.match(/await askSaveText\(/g) ?? []).length).toBe(3)
    expect((hook.match(/setErr\(saveTextFailure\(r\.error, t\)\)/g) ?? []).length).toBe(3)
    expect(hook).toContain('savingRef.current = true')
    expect(hook).toContain('setSaving(true)')
    expect(hook).toMatch(/return \{\s+exportBib,/)
    expect(hook).toContain('    saving,')
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain("import { LEAVE_COPY_LANES as EXPORT_LEAVE_COPY_LANES } from '../../../src/lib/exportBudget'")
    expect(system).toContain('const LEAVE_COPY_LANES = EXPORT_LEAVE_COPY_LANES')
    expect(read('tsconfig.node.json')).toContain('src/lib/exportBudget.ts')
    const app = readAppSource(read)
    expect(app).toContain('exportBusy={saving}')
    expect(app).toContain('window.api.reattachPdfs(), IPC_LOCAL_WRITE_TIMEOUT_MS')
  })

  it('the busy state reaches the menu, the items and the dictionary', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('exportBusy: boolean')
    expect(toolbar).toContain("label={p.exportBusy ? t('导出中…') : t('导出')}")
    expect(toolbar).toContain('busy={p.exportBusy}')
    expect((toolbar.match(/disabled: p\.exportBusy/g) ?? []).length).toBeGreaterThanOrEqual(5)
    expect(read('src/components/MenuButton.tsx')).toContain('aria-busy={busy || undefined}')
    const keys = new Set(translatedKeys())
    expect(keys.has('导出中…')).toBe(true)
    expect(keys.has('上一次导出还在选择保存位置，选好或取消后可以再导出。')).toBe(true)
    expect(makeTranslator('en')('导出中…')).toBe('Exporting…')
    expect(makeTranslator('en')('上一次导出还在选择保存位置，选好或取消后可以再导出。'))
      .toContain('choose or cancel')
  })
})

describe('the last render-wide rebuilds give way to one index', () => {
  it('the row menu is memoised and its actions read a live handle', () => {
    const app = readAppSource(read)
    expect(app).toContain('const rowMenuItems = useMemo<RowMenuItem[]>(() =>')
    expect(app).toContain('}, [menuList, menuFacts, currentFolder, translator])')
    expect(app).toContain('const rowMenuLive = useRef({')
    expect(app).toContain('rowMenuLive.current = {')
    expect(app).toContain('items={rowMenuItems}')
    expect(app).not.toContain('items={rowMenuItems()}')
    expect((app.match(/rowMenuLive\.current\./g) ?? []).length).toBeGreaterThanOrEqual(6)
  })

  it('paper activation reads the shared index instead of walking the library', () => {
    const app = readAppSource(read)
    expect(app).toContain('const docsByIdRef = useRef(docsById)')
    expect(app).toContain('docsByIdRef.current = docsById')
    expect(app).toContain('if (!docsByIdRef.current.has(p.id)) setPinned(p.doc)')
    expect(app).toContain('}, [])')
    expect(app).not.toContain('if (!docs.some((x) => x.id === p.id))')
    expect(app).toContain('const currentFolder = useMemo(')
    expect(app).toContain('[folders, folderId]')
  })

  it('three result panes take the App index instead of building their own', () => {
    const app = readAppSource(read)
    for (const p of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx', 'src/components/NotesView.tsx']) {
      const src = read(p)
      expect(src, p).toContain('docById: Map<string, Doc>')
      expect(src, p).not.toContain('const byId = useMemo(')
      expect(src, p).not.toContain('docs={docs}')
      // NotesView hands the shared index to the pure row rule instead of
      // walking it in the component's own memo.
      if (p.endsWith('NotesView.tsx')) expect(src, p).toContain('sortedNoteRows(anns, docById, onlyNotes)')
      // Both hit panes now take that index to the one shared grouping rule.
      else expect(src, p).toContain('groupHitsByDocId(hits, docById)')
    }
    expect((app.match(/docById=\{docsById\}/g) ?? []).length).toBe(3)
    expect(read('src/components/NotesView.tsx')).toContain('[sorted, deferredQuery, tr]')
  })
})

describe('the remaining fades do not discount interactive state', () => {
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
  const rule = (css: string, selector: string): string =>
    css.slice(css.indexOf(selector)).split('}')[0]!

  it('the dragged column head and the focus ring both clear their bar', () => {
    for (const { name, css } of themes()) {
      const head = token(css, 'panel-head')
      const oldLabel = blend(token(css, 'fg-dim'), head, 0.55)
      expect(ratio(oldLabel, head), `${name} old faded head`).toBeLessThan(4.5)
      expect(ratio(token(css, 'fg-dim'), head), `${name} unfaded head`).toBeGreaterThanOrEqual(4.5)
      const oldRing = blend(token(css, 'focus-ring'), head, 0.32)
      expect(ratio(oldRing, head), `${name} old faded ring`).toBeLessThan(3)
      expect(ratio(token(css, 'focus-ring'), head), `${name} solid ring`).toBeGreaterThanOrEqual(3)
    }
  })

  it('the current find hit ring is drawn at full strength', () => {
    const css = read('src/styles/pdf.css')
    expect(rule(css, '.find-hit {')).not.toContain('opacity')
    expect(rule(css, '.find-hit {')).toContain('color-mix(in srgb, var(--find-hit) 40%, transparent)')
    expect(rule(css, '.find-hit.cur {')).not.toContain('opacity')
    expect(rule(css, '.find-hit.cur {')).toContain('box-shadow: 0 0 0 1.5px var(--paper-ring)')
    expect(rule(css, '.find-hit.cur {')).not.toContain('1.5px var(--accent)')
    expect(rule(css, '.ann-hit:focus-visible {')).not.toContain('opacity')
    expect(rule(css, '.ann-hit:focus-visible {')).toContain('outline: 2px solid var(--paper-ring)')
    const light = themes()[1]!.css
    const faded = blend(token(light, 'accent'), token(light, 'panel-head'), 0.6)
    expect(ratio(faded, token(light, 'panel-head'))).toBeLessThan(3)
    expect(ratio(token(light, 'accent'), token(light, 'panel-head'))).toBeGreaterThanOrEqual(3)
    expect(rule(read('src/styles/panes.css'), '.col-moving {')).not.toContain('opacity')
    expect(rule(read('src/styles/panes.css'), '.col-moving {')).toContain('var(--accent-soft)')
  })

  it('a cloud colour cannot escape the wash, and the element keeps its ring', () => {
    expect(highlightWash('#8ed6f5')).toBe('color-mix(in srgb, #8ed6f5 32%, transparent)')
    expect(highlightWash('#A99BF5')).toBe('color-mix(in srgb, #A99BF5 32%, transparent)')
    expect(highlightWash('#8ed6f5', 60)).toBe('color-mix(in srgb, #8ed6f5 60%, transparent)')
    for (const bad of [undefined, '', 'red', 'url(x)', '#fff); background: red', '#12345']) {
      expect(highlightWash(bad)).toContain(DEFAULT_HIGHLIGHT_COLOR)
      if (bad) expect(highlightWash(bad)).not.toContain(bad)
    }
    const overlay = read('src/lib/annotationOverlay.ts')
    expect(overlay).toContain('background: highlightWash(color)')
    expect(read('src/components/PdfViewer.tsx')).toContain('overlayHitStyle(rect, color, selected)')
    expect(read('src/components/PdfViewer.tsx')).not.toContain('opacity: 0.32')
  })

  it('the one narrow result row and the import button carry their state', () => {
    const overlays = read('src/styles/overlays.css')
    expect(rule(overlays, '.ft-hit {')).toContain('min-height: 26px')
    expect(rule(overlays, '.ft-hit {')).toContain('box-sizing: border-box')
    expect(read('src/components/ImportView.tsx')).toContain('aria-busy={busy || undefined}')
  })
})
