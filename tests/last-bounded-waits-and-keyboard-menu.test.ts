/**
 * The startup gate, the notes textarea, one download and the fourth patch
 * call all used to be able to wait forever. The row menu's ARIA promise had
 * no keyboard key behind it, and the error banner's dismiss control was the
 * last indicator discounted below the project's own contrast floor.
 *
 * Behaviour tests use the real pure modules with injected clocks or a fake
 * API. Everything that needs a live window is a source guard; the real
 * window is driven by the smoke run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { isContextMenuKey, rowMenuAnchorFor } from '../src/lib/contextMenuKey'
import { DocumentNotes } from '../src/lib/documentNotes'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import {
  CLOUD_DOWNLOAD_TIMEOUT_MS,
  IPC_PDF_DOWNLOAD_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS
} from '../src/lib/timing'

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
const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('the keyboard can open the menu the rows advertise', () => {
  it('recognises exactly the two platform context-menu combinations', () => {
    expect(isContextMenuKey({ key: 'ContextMenu' })).toBe(true)
    expect(isContextMenuKey({ key: 'F10', shiftKey: true })).toBe(true)
    expect(isContextMenuKey({ key: 'F10', shiftKey: false })).toBe(false)
    expect(isContextMenuKey({ key: 'F10' })).toBe(false)
    expect(isContextMenuKey({ key: 'Enter', shiftKey: true })).toBe(false)
    expect(isContextMenuKey({ key: 'ContextMenu', shiftKey: true })).toBe(true)
  })

  it('anchors the card inside the focused row and tolerates no row', () => {
    const rect = { left: 320, top: 480, width: 900, height: 32 }
    const anchor = rowMenuAnchorFor({ getBoundingClientRect: () => rect })
    expect(anchor.clientX).toBe(344)
    expect(anchor.clientY).toBe(496)
    expect(() => anchor.preventDefault()).not.toThrow()
    expect(rowMenuAnchorFor(null)).toEqual({
      clientX: 0, clientY: 0, preventDefault: expect.any(Function)
    })
  })

  it('both row components wire the key, announce the shortcut and use the anchor', () => {
    const table = read('src/components/DocTable.tsx')
    const results = read('src/components/SearchResults.tsx')
    for (const source of [table, results]) {
      expect(source).toContain('isContextMenuKey(e)')
      expect(source).toContain('rowMenuAnchorFor(e.currentTarget)')
      expect(source).toContain('aria-keyshortcuts="Shift+F10 ContextMenu"')
      expect(source).toContain('aria-haspopup="menu"')
      expect(source).toContain('(d: Doc, e: RowMenuAnchor) => void')
    }
    expect(table).toContain('e.stopPropagation()')
    expect(results).toContain('e.stopPropagation()')
    const app = read('src/lib/hooks/useDocumentMenu.ts')
    expect(app).toContain('(d: Doc, e: RowMenuAnchor)')
    expect(app).toContain("import type { RowMenuAnchor } from '../contextMenuKey'")
  })
})

describe('the four last unbounded waits have a named ceiling', () => {
  it('a lost config read still opens the persistence gate', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain('raceWithTimeout(')
    expect(hook).toContain('window.api.getConfig(), IPC_STATUS_TIMEOUT_MS')
    expect(hook).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(hook.indexOf('raceWithTimeout('))
      .toBeLessThan(hook.indexOf('.finally(() => { if (!dead) setConfigHydrated(true) })'))
    expect(hook).toContain("console.warn('[mendeley-ng] getConfig:'")
  })

  it('a lost local notes read reaches the retry button instead of a dead textarea', async () => {
    vi.useFakeTimers()
    try {
      const api = {
        loadNotes: () => new Promise<Record<string, string>>(() => {}),
        setNote: async () => ({ ok: true })
      }
      const notes = new DocumentNotes(api, () => {})
      let notified = 0
      notes.subscribe(() => { notified++ })
      const loading = notes.load().catch(() => undefined)
      expect(notes.status).toBe('loading')
      await vi.advanceTimersByTimeAsync(IPC_STATUS_TIMEOUT_MS)
      await loading
      expect(notes.status).toBe('error')
      expect(notified).toBeGreaterThanOrEqual(2)
      // The retry path is the same store with the same snapshot identity rule.
      api.loadNotes = () => Promise.resolve({ d1: 'a note' })
      await notes.load()
      expect(notes.status).toBe('ready')
      expect(notes.text('d1')).toBe('a note')
    } finally {
      vi.useRealTimers()
    }
    expect(read('src/lib/documentNotes.ts'))
      .toContain('this.api.loadNotes(), IPC_STATUS_TIMEOUT_MS')
  })

  it('the download ceiling leaves room for the main process byte stream', () => {
    expect(IPC_PDF_DOWNLOAD_TIMEOUT_MS).toBeGreaterThan(CLOUD_DOWNLOAD_TIMEOUT_MS)
    expect(IPC_PDF_DOWNLOAD_TIMEOUT_MS).toBeLessThanOrEqual(CLOUD_DOWNLOAD_TIMEOUT_MS * 2)
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('window.api.downloadPdf(id), IPC_PDF_DOWNLOAD_TIMEOUT_MS')
    expect(viewer.indexOf('window.api.downloadPdf(id), IPC_PDF_DOWNLOAD_TIMEOUT_MS'))
      .toBeLessThan(viewer.indexOf('setBusy(false)', viewer.indexOf('const download = async')))
    expect(viewer).toContain('if (current()) setBusy(false)')
  })

  it('the fourth patchDoc and the BibTeX createDoc answer like their siblings', () => {
    const app = read('src/lib/hooks/useDocumentActions.ts')
    expect(app).toContain('patch as Record<string, unknown>),')
    expect(app).toContain('IPC_CLOUD_ACTION_TIMEOUT_MS')
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('window.api.createDoc(entryToBody(entries[i]!)),')
    expect(view).toContain('IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(view).toContain('aliveRef.current = false; stopRef.current = true')
    expect(view.indexOf('aliveRef.current = false; stopRef.current = true'))
      .toBeLessThan(view.indexOf('const run = async ()'))
  })

  it('StrictMode cannot leave the full-text commands permanently deaf', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    const block = hook.slice(hook.indexOf('const alive = useRef(true)'), hook.indexOf('const wasBuilding'))
    expect(block).toContain('alive.current = true')
    expect(block).toContain('alive.current = false')
    expect(block.indexOf('alive.current = true')).toBeLessThan(block.indexOf('alive.current = false'))
    expect(read('src/main.tsx')).toContain('<React.StrictMode>')
  })
})

describe('a fault no longer reads as a loading state, and the dismiss mark stays legible', () => {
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
    return [css.slice(0, split), css.slice(split)]
  }

  it('the references head stops saying it is still reading after a fault', () => {
    const view = read('src/components/RefsView.tsx')
    expect(view).toContain(": error")
    expect(view).toMatch(/: error\s+\? t\('参考文献索引状态暂时读不到'\)/)
    expect(view).toContain("t('正在读取索引状态…')")
    expect(keys.has('参考文献索引状态暂时读不到')).toBe(true)
    expect(en('参考文献索引状态暂时读不到')).toContain('unavailable')
  })

  it('the error dismiss control clears AA text contrast on every surface', () => {
    const css = read('src/styles/results.css')
    const from = css.indexOf('.err-close {')
    const block = css.slice(from, css.indexOf('}', from) + 1)
    const opacity = Number(block.match(/opacity:\s*([\d.]+)/)?.[1] ?? Number.NaN)
    expect(opacity).toBe(1)
    for (const theme of themes()) {
      const err = token(theme, 'err')
      for (const surface of ['surface', 'panel']) {
        const bg = token(theme, surface)
        const wash = blend(err, bg, 0.08)
        expect(ratio(blend(err, wash, opacity), wash)).toBeGreaterThanOrEqual(4.5)
        // The old 0.65 discount really did fail that floor in the light theme.
        if (surface === 'panel' && err.toLowerCase() === '#6f42a0') {
          expect(ratio(blend(err, wash, 0.65), wash)).toBeLessThan(4.5)
        }
      }
    }
    expect(css).toMatch(/\.err-close:focus-visible \{\s+opacity: 1;\s+\}/)
    expect(css).toMatch(/\.err-close:disabled \{\s+color: var\(--fg-disabled\);/)
    expect(css).not.toMatch(/\.err-close:disabled \{[^}]*opacity/)
  })
})
