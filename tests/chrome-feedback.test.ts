/**
 * The fifteenth polish pass: a search that says it is still looking, status
 * regions that get announced, pointer-only controls that answer the keyboard,
 * and a star that passes the non-text contrast floor. Source guards because
 * the DOM is driven by the smoke run; the contrast numbers are computed here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('a debounced reference lookup does not answer "not found" early', () => {
  it('the debounce owns a searching flag that the panel renders', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('const [refsSearching, setRefsSearching] = useState(false)')
    expect(app).toContain('setRefsSearching(true)')
    expect(app).toContain('setRefsSearching(false)')
    expect(app).toContain('searching={refsSearching}')
    expect(app.indexOf('setRefsSearching(false)')).toBeLessThan(app.indexOf('setRefsSearching(true)'))
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('searching: boolean')
    expect(refs).toContain(') : searching ? (')
    expect(refs).toContain('<div className="empty" role="status">{t(\'正在查找…\')}</div>')
    expect(refs.indexOf(') : searching ? (')).toBeLessThan(refs.indexOf(') : !groups.length ? ('))
  })

  it('the new key has an English answer', () => {
    expect(keys.has('正在查找…')).toBe(true)
    expect(en('正在查找…')).toBe('Searching…')
  })
})

describe('status lines are announced and do not pretend to be buttons', () => {
  it('three result banners are live regions', () => {
    expect(read('src/components/ImportView.tsx')).toContain('<div className="pdf-msg" role="status">')
    expect(read('src/components/AddByIdView.tsx'))
      .toContain('<div className="pdf-msg" role="status">{msg}</div>')
    expect(read('src/components/PdfViewer.tsx'))
      .toContain('<div className="pdf-msg" role="alert">{msg}</div>')
  })

  it('only the dismissible banner gets the pointer and the hover ring', () => {
    const css = read('src/styles/first-run.css')
    expect(css).toContain('.pdf-msg[tabindex] {')
    expect(css).toContain('.pdf-msg[tabindex]:focus-visible {')
    expect(css.slice(css.indexOf('.pdf-msg {'), css.indexOf('.pdf-msg[tabindex] {')))
      .not.toContain('cursor: pointer')
  })
})

describe('the last pointer-only controls answer the keyboard', () => {
  it('a highlight on the page is a named, focusable button', () => {
    const src = read('src/components/PdfViewer.tsx')
    const block = src.slice(src.indexOf('const overlay = ('), src.indexOf('const rubberBand = ('))
    expect(block).toContain('className="ann-hit"')
    expect(block).toContain('role="button"')
    expect(block).toContain('tabIndex={0}')
    expect(block).toContain('aria-pressed={sel === a.id}')
    expect(block).toContain("e.key === 'Enter' || e.key === ' '")
    expect(block).toContain('setSel(a.id)')
    expect(read('src/styles/pdf.css')).toContain('.ann-hit:focus-visible {')
  })

  it('a column width handle is a separator with arrow-key nudging and Home to reset', () => {
    const src = read('src/components/DocTable.tsx')
    expect(src).toContain('aria-keyshortcuts="ArrowLeft ArrowRight Home"')
    expect(src).toContain('aria-label={t(\'{label} 列宽\'')
    expect(src).toContain("if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')")
    expect(src).toContain('const step = e.shiftKey ? 48 : 16')
    expect(src).toContain("onColWidth?.(c.key, null)")
    expect(read('src/styles/panes.css')).toContain('.col-grip:focus-visible {')
    expect(keys.has('{label} 列宽')).toBe(true)
    expect(en('{label} 列宽', { label: 'Title' })).toBe('"Title" column width')
  })
})

describe('the unstarred glyph meets the non-text contrast floor', () => {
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

  it('reaches 3:1 against its own surface in both themes', () => {
    const css = read('src/styles/base.css')
    // The dark rules live in :root; the light ones override it later.
    const split = css.indexOf(":root[data-theme='light']")
    const dark = css.slice(0, split)
    const light = css.slice(split)
    expect(css).toContain('--star-off: #6a8299')
    expect(css).toContain('--star-off: #6b8199')
    expect(ratio(token(dark, 'star-off'), token(dark, 'surface-2')))
      .toBeGreaterThanOrEqual(3)
    expect(ratio(token(light, 'star-off'), token(light, 'surface-2')))
      .toBeGreaterThanOrEqual(3)
  })
})
