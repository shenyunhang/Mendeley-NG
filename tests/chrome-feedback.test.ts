/**
 * The fifteenth polish pass: a search that says it is still looking, status
 * regions that get announced, pointer-only controls that answer the keyboard,
 * and a star that passes the non-text contrast floor. Source guards because
 * the DOM is driven by the smoke run; the contrast numbers are computed here.
 */
import { readAppSource } from './appSource'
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
    const app = readAppSource(read)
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
    expect(read('src/components/ImportView.tsx'))
      .toContain('<div className="pdf-msg" role="status" title={doneLine}>')
    expect(read('src/components/AddByIdView.tsx'))
      .toContain('<div className="pdf-msg" role="status" title={msg}>{msg}</div>')
    const failure = (read('src/components/PdfViewer.tsx')
      .split('The download and credential-import failures')[1] ?? '').slice(0, 900)
    expect(failure).toContain('role="alert"')
    expect(failure).toContain('tabIndex={0}')
    expect(failure).toContain('aria-label={msg}')
    expect(failure).toContain('onClick={(e) => dismissMsg(e.currentTarget)}')
    expect(failure).toContain('isActivationKey(e)')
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
    const block = src.slice(
      src.indexOf('const OverlayHit = memo('),
      src.indexOf('/** The reader owns a pdf.js document')
    )
    expect(block).toContain('className="ann-hit"')
    expect(block).toContain('role="button"')
    expect(block).toContain('tabIndex={0}')
    expect(block).toContain('aria-pressed={selected}')
    expect(block).toContain('isActivationKey(e)')
    expect(block).toContain('onSelect(id)')
    expect(block).toContain('}, sameOverlayHit)')
    expect(read('src/styles/pdf.css')).toContain('.ann-hit:focus-visible {')
  })

  it('a column width handle is a separator with arrow-key nudging and Home to reset', () => {
    const src = read('src/components/DocTable.tsx')
    expect(src).toContain('aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home Enter"')
    expect(src).toContain('aria-valuemin={c.min ?? MIN_PX}')
    expect(src).toContain('aria-valuemax={MAX_PX}')
    expect(src).toContain('aria-label={labels?.gripLabel ?? \'\'}')
    expect(src).toContain('columnHeadLabelTable(defs, t)')
    expect(src).toContain('const action = resetKeyEventAction(e)')
    expect(src).toContain("action === 'nudge-right'")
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

  it('the focus ring clears 3:1 on every surface it can land on', () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    for (const theme of [css.slice(0, split), css.slice(split)]) {
      const ring = token(theme, 'focus-ring')
      for (const surface of ['bg', 'bg-2', 'bg-3', 'surface', 'surface-2', 'panel', 'panel-head']) {
        expect(ratio(ring, token(theme, surface))).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('a put-aside duplicate group keeps its small text above the AA floor', () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    // Removing whole-group opacity leaves the head on --panel-head and the
    // rows on --panel; both have to carry --fg-dim at small sizes.
    for (const theme of [css.slice(0, split), css.slice(split)]) {
      for (const surface of ['panel-head', 'panel']) {
        expect(ratio(token(theme, 'fg-dim'), token(theme, surface))).toBeGreaterThanOrEqual(4.5)
      }
    }
    const overlays = read('src/styles/overlays.css')
    expect(overlays.slice(overlays.indexOf('.dupe-gone '), overlays.indexOf('/* the sort card')))
      .not.toContain('opacity')
  })

  it('the dim text token also clears AA on the raised input surface', () => {
    const css = read('src/styles/base.css')
    const light = css.slice(css.indexOf(":root[data-theme='light']"))
    // "正在筛选…" and the search-box × sit on --bg-3, which is darker than
    // the panel surfaces the earlier check measured.
    expect(ratio(token(light, 'fg-dim'), token(light, 'bg-3'))).toBeGreaterThanOrEqual(4.5)
  })

  it('the success colour carries text and the hollow PDF dot in the light theme', () => {
    const css = read('src/styles/base.css')
    const split = css.indexOf(":root[data-theme='light']")
    const light = css.slice(split)
    const ok = token(light, 'ok')
    // 1.4.3: the success sentence in the details pane is small text on a
    // panel, and every surface it can sit on has to clear 4.5:1.
    for (const surface of ['panel', 'surface', 'surface-2', 'panel-head']) {
      expect(ratio(ok, token(light, surface))).toBeGreaterThanOrEqual(4.5)
    }
    // 1.4.11: the same colour is the hollow dot's 1.5px border at 0.8
    // opacity, so the blended colour needs the 3:1 non-text floor.
    const channels = (hex: string) =>
      [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16))
    const blend = (fg: string, bg: string, alpha: number) => {
      const f = channels(fg)
      const b = channels(bg)
      return '#' + f.map((v, i) => Math.round(v * alpha + b[i]! * (1 - alpha))
        .toString(16).padStart(2, '0')).join('')
    }
    expect(read('src/styles/table.css')).toContain('border: 1.5px solid var(--ok)')
    expect(read('src/styles/table.css')).toContain('opacity: 0.8')
    for (const surface of ['panel', 'surface', 'surface-2']) {
      const bg = token(light, surface)
      expect(ratio(blend(ok, bg, 0.8), bg)).toBeGreaterThanOrEqual(3)
    }
  })
})
