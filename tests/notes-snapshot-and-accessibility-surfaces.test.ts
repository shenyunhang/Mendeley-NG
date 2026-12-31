/**
 * The forty-first pass closes a renderer-wide recompute triggered by a
 * no-op notes reload, puts a ceiling on the last unbounded stop button,
 * refuses confirmations on unmount, and gives the catalogue real table
 * semantics with a focus indicator that meets the non-text contrast floor.
 *
 * Behaviour is checked where the rule is pure: the notes snapshot,
 * the bounded annotation diagnostic summary and the focus colours.
 * React wiring is checked as source guards because the UI driving lives
 * in the smoke run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { DocumentNotes, sameNotes } from '../src/lib/documentNotes'
import { summarizeAnnotationSkips } from '../src/lib/annotationSyncSkips'
import { MAX_MARKS_SKIPPED } from '../electron/main/ipc/marks'
import { MAX_PX, MIN_PX } from '../src/lib/columns'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

// MAX_MARKS_SKIPPED is imported from the IPC module, whose import chain runs
// store.ts at module load. That chain asks Electron for a path before the app
// exists; in a pure-Node test process `app` is undefined on the Linux and
// macOS runners. The other IPC-surface tests stub electron the same way.
// The factory uses no outer bindings because vi.mock is hoisted.
vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
  app: {
    getPath: () => '/tmp/mendeley-ng-notes-surfaces-test',
    getAppPath: () => '',
    getVersion: () => '0.0.0'
  }
}))

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const luminance = (hex: string): number => {
  const h = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}
const composite = (ink: string, bg: string, alpha: number): string =>
  '#' + [1, 3, 5].map(i => {
    const channel = (hex: string) => parseInt(hex.slice(i, i + 2), 16)
    return Math.round(channel(ink) * alpha + channel(bg) * (1 - alpha)).toString(16).padStart(2, '0')
  }).join('')
const token = (css: string, name: string): string => {
  const m = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
  if (!m) throw new Error('missing ' + name)
  return m[1]!
}

describe('a notes reload that changes nothing keeps the search haystacks', () => {
  it('sameNotes compares keys and values, not identity', () => {
    expect(sameNotes({}, Object.create(null))).toBe(true)
    expect(sameNotes({ a: '甲', b: '乙' }, { b: '乙', a: '甲' })).toBe(true)
    expect(sameNotes({ a: '甲' }, { a: '乙' })).toBe(false)
    expect(sameNotes({ a: '甲' }, {})).toBe(false)
    expect(sameNotes({}, { b: '' })).toBe(false)
  })

  it('reload with unchanged disk keeps the snapshot identity and stays quiet', async () => {
    let disk: Record<string, string> = { a: '甲', b: '乙' }
    const notes = new DocumentNotes(
      { loadNotes: async () => disk, setNote: async () => ({ ok: true }) },
      vi.fn()
    )
    await notes.load()
    const snapshot = notes.savedNotes()
    const listener = vi.fn()
    notes.subscribe(listener)
    await notes.reload()
    expect(notes.savedNotes()).toBe(snapshot)
    expect(listener).not.toHaveBeenCalled()
    // A real external write still reaches the search haystack.
    disk = { a: '丙', b: '乙' }
    await notes.reload()
    expect(notes.savedNotes()).not.toBe(snapshot)
    expect(notes.savedNotes().a).toBe('丙')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('a failed reload is still announced so its error state is not missed', async () => {
    let fail = false
    const notes = new DocumentNotes({
      loadNotes: async () => {
        if (fail) throw Error('无法读取')
        return { a: '甲' }
      },
      setNote: async () => ({ ok: true })
    }, vi.fn())
    await notes.load()
    const listener = vi.fn()
    notes.subscribe(listener)
    fail = true
    await expect(notes.reload()).rejects.toThrow('无法读取')
    expect(notes.status).toBe('error')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('the bounded start-up annotation diagnostic reports the real count', () => {
  it('summarizeAnnotationSkips takes the total but only three subjects', () => {
    const skipped = Array.from({ length: 5 }, (_, i) => `d${i}: refused`)
    expect(summarizeAnnotationSkips(skipped, 500)).toEqual({
      count: 500,
      subjects: ['d0', 'd1', 'd2']
    })
    expect(summarizeAnnotationSkips(skipped)).toEqual({
      count: 5,
      subjects: ['d0', 'd1', 'd2']
    })
    expect(summarizeAnnotationSkips([], 0)).toEqual({ count: 0, subjects: [] })
  })

  it('the main process caps the shipped sample at 30 strings', () => {
    expect(MAX_MARKS_SKIPPED).toBe(30)
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('skippedTotal: 0')
    expect(marks).toContain(
      'if (out.skipped.length < MAX_MARKS_SKIPPED) out.skipped.push(boundedSkipSampleName(entry))'
    )
    expect(marks).toContain('recordSkip(docId + ')
    expect(read('src/lib/hooks/useLibrary.ts')).toContain('r?.skipped ?? [], r?.skippedTotal')
    expect(read('src/global.d.ts')).toContain('skippedTotal?: number')
    expect(read('electron/preload/index.ts')).toContain('skippedTotal?: number')
  })
})

describe('the last unbounded stop button and late answers', () => {
  it('the export cancel has a timeout and a finally', () => {
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('raceWithTimeout(')
    expect(hook).toContain('EXPORT_LEAVE_CANCEL_TIMEOUT_MS')
    expect(hook).toContain('setLeaveStopping(false)')
    expect(hook.slice(hook.indexOf('const cancelLeave = async () =>')))
      .toContain('finally {')
    expect(read('src/lib/timing.ts')).toContain('EXPORT_LEAVE_CANCEL_TIMEOUT_MS = 8000')
  })

  it('the system theme read and the outline jump both check their generation', () => {
    const config = read('src/lib/hooks/useConfig.ts')
    expect(config).toContain('const accepted = answer.read(s)')
    expect(config).toContain('if (accepted) setSystemTheme(accepted)')
    expect(config).toContain('answer.observe()')
    expect(config).toContain('answer.dispose()')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const docAtStart = currentDocId.current')
    expect(viewer).toContain('if (currentDocId.current !== docAtStart || pdfRef.current !== pdfAtStart) return')
    expect(viewer).toContain('const pdfRef = useRef(pdf)')
  })

  it('the row menu keeps its capture listeners across parent renders', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('const onCloseRef = useRef(onClose)')
    expect(menu).toContain('onCloseRef.current()')
    expect(menu).toContain('}, [close])')
    expect(menu).not.toContain('}, [onClose, close])')
  })

  it('unmount refuses outstanding confirmations', () => {
    const app = read('src/lib/hooks/useWindowSession.ts')
    expect(app).toContain('useEffect(() => () => confirmQueue.current.clear(), [])')
  })
})

describe('the catalogue is a table to a screen reader', () => {
  it('carries a grid, rowgroups, row indices, selection and cells', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toMatch(/<div\s+className="doc-grid"[^>]*role="grid"[^>]*aria-multiselectable="true"/)
    expect(table).toContain('aria-colcount={defs.length}')
    expect(table).toContain('aria-rowcount={docs.length + 1}')
    expect(table).toContain('aria-rowindex={1}')
    expect(table).toContain('aria-rowindex={index + 2}')
    expect(table).toContain('aria-selected={selected || picked}')
    expect(table).toContain('role="rowgroup"')
    expect(table).toContain("role: 'gridcell' as const")
    expect(table).toContain("'aria-colindex': ci + 1")
    expect(table).toContain('aria-label={shownText}')
    expect(table).toContain('const shownText = boundedSkipSampleName(text)')
    expect(read('src/styles/table.css')).toContain('.doc-grid {')
  })

  it('the width handle publishes the same bounds the drag uses', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('aria-valuemin={c.min ?? MIN_PX}')
    expect(table).toContain('aria-valuemax={MAX_PX}')
    expect(MIN_PX).toBe(48)
    expect(MAX_PX).toBe(1000)
    expect(table).toContain('Shift+ArrowLeft Shift+ArrowRight Home Enter')
  })

  it('the focus ring is a solid token with 3:1 on every surface', () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    for (const theme of [css.slice(0, split), css.slice(split)]) {
      const ring = token(theme, 'focus-ring')
      for (const surface of ['bg', 'bg-2', 'bg-3', 'surface', 'surface-2', 'panel', 'panel-head', 'hover', 'btn-hover', 'btn-active']) {
        expect(ratio(ring, token(theme, surface)), surface).toBeGreaterThanOrEqual(3)
      }
      for (const [wash, bg] of [['accent-soft', 'surface-2'], ['multi', 'surface']]) {
        const alpha = Number(theme.split(`--${wash}:`)[1].match(/(\d+)%/)![1]) / 100
        expect(ratio(ring, composite(token(theme, 'accent'), token(theme, bg), alpha)), wash).toBeGreaterThanOrEqual(3)
      }
    }
    expect(css).toContain('@media (forced-colors: active)')
    expect(css).toContain('outline: 2px solid Highlight !important')
  })

  it('普通和紧凑滚动条的常态、悬浮色与实际底色合成后均达到 3:1', () => {
    const css = read('src/styles/base.css')
    const bars = read('src/styles/first-run.css')
    expect(css).toMatch(/::-webkit-scrollbar-thumb \{\s*background: var\(--scroll-thumb\);/)
    expect(css).toMatch(/::-webkit-scrollbar-thumb:hover \{\s*background-color: var\(--scroll-thumb-hover\);/)
    expect(bars).toMatch(/\.toolbar::-webkit-scrollbar-thumb,\s*\.pdf-bar::-webkit-scrollbar-thumb,\s*\.ann-box::-webkit-scrollbar-thumb \{\s*background: var\(--scroll-thumb\);/)
    expect(bars).toMatch(/:is\(\.toolbar, \.pdf-bar, \.ann-box\)::-webkit-scrollbar-thumb:hover \{\s*background-color: var\(--scroll-thumb-hover\);/)
    const forced = css.slice(css.indexOf('@media (forced-colors: active)'))
    expect(forced).toContain('--scroll-thumb: CanvasText;')
    expect(forced).toContain('--scroll-thumb-hover: Highlight;')
    const surfaces = ['bg', 'bg-2', 'bg-3', 'surface', 'surface-2', 'panel', 'panel-head', 'pdf-bg', 'hover', 'btn-hover', 'btn-active']
    for (const state of ['scroll-thumb', 'scroll-thumb-hover']) {
      const mix = css.split(`--${state}:`)[1].match(/color-mix\(in srgb, var\(--([\w-]+)\) (\d+)%, transparent\)/)!
      for (const theme of css.split(":root[data-theme='light']")) {
        const ink = token(theme, mix[1])
        for (const surface of surfaces) {
          const bg = token(theme, surface)
          const pixel = composite(ink, bg, Number(mix[2]) / 100)
          expect(ratio(pixel, bg), `${state} / ${surface} ${bg}`).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it('labels, the copy receipt and the preview tab are announced', () => {
    const keys = translatedKeys()
    for (const key of ['文献列表', '搜索文献', '{name} 字段', '预览标签']) {
      expect(keys).toContain(key)
    }
    const en = makeTranslator('en')
    expect(en('文献列表')).toBe('Paper list')
    expect(en('{name} 字段', { name: 'citation_key' })).toBe('citation_key field')
    expect(en('预览标签')).toBe('Preview tab')
    expect(read('src/components/AddByIdView.tsx'))
      .toContain("aria-label={t('每行一个：DOI、doi.org 链接、arXiv id 或标题')}")
    expect(read('src/components/Toolbar.tsx')).toContain("aria-label={t('搜索文献')}")
    expect(read('src/components/DetailsPanel.tsx'))
      .toContain("aria-label={t('{name} 字段', { name: f.name })}")
    expect(read('src/components/SetupGuide.tsx'))
      .toContain('<span className="sr-only" role="status">')
    expect(read('src/components/ReadingPane.tsx')).toContain("aria-current={selId === p.id ? 'true' : undefined}")
    expect(read('src/components/MenuButton.tsx')).toContain('className="menu-sep" role="separator"')
  })
})
