/**
 * A thirty-second pass: an inline OS accent recoloured every accent-derived
 * wash while the calibrated --accent-text ink stayed fixed, so badges and
 * primary buttons fell below 4.5:1 on the machines that opted into the system
 * theme; the only "in progress" graphic pulsed between 1.19:1 and 2.99:1;
 * forced-colors had a fallback for one selected state but not for multi-select
 * or the four inset state marks the accessibility tree names; a drop line and
 * a keyboard-focused splitter had been repainted with the decorative brand
 * gradient; the three toolbar cards lost both their outline and their floating
 * shadow to a (0,4,0) reset; and the light theme's colour chips had no edge.
 * Off the glass, colWidths was the only nested config object that accepted
 * prototype keys, one download answer's cleanup arm had no named owner, and
 * the service User-Agent was written twice.
 *
 * Pure rules, WCAG arithmetic, source-string guards and shape assertions.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ACCENT_TEXT_MIN_CONTRAST,
  LIGHT_ACCENT_TEXT_BASE,
  accentContrast,
  accentTextFor,
  accentWash
} from '../shared/accentText'
import { safeConfigPatch } from '../shared/pathPolicy'
import { SERVICE_UA, UA } from '../shared/userAgent'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** The whole rule for a selector, starting at its LAST occurrence. */
const rule = (css: string, selector: string): string => {
  const at = css.lastIndexOf(selector)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at) + 1)
}

describe('a system accent carries its own readable ink', () => {
  it('uses the same contrast floor the static tokens were calibrated for', () => {
    expect(ACCENT_TEXT_MIN_CONTRAST).toBe(4.5)
    expect(accentContrast('#000000', '#ffffff')).toBeCloseTo(21, 2)
    expect(accentContrast('#ffffff', '#ffffff')).toBeCloseTo(1, 4)
  })

  it('a cool OS accent is not readable as its own ink on the dark wash', () => {
    for (const accent of ['#0078d4', '#69797e', '#881798']) {
      const wash = accentWash(accent, true)
      expect(accentContrast(accent, wash)).toBeLessThan(4.5)
      const ink = accentTextFor(accent, true)
      expect(ink, accent).not.toBeNull()
      expect(accentContrast(ink!, wash)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('a saturated OS accent pushes the fixed light ink below the pressed floor', () => {
    let failed = 0
    for (const accent of ['#e81123', '#881798', '#c30052']) {
      const wash = accentWash(accent, false)
      if (accentContrast(LIGHT_ACCENT_TEXT_BASE, wash) < 4.5) failed += 1
      const ink = accentTextFor(accent, false)
      expect(ink, accent).not.toBeNull()
      expect(accentContrast(ink!, wash)).toBeGreaterThanOrEqual(4.5)
    }
    expect(failed).toBeGreaterThan(0)
  })

  it('the wash is the exact compositing the CSS color-mix performs', () => {
    // 16% black over #182430 and 26% black over #ffffff.
    expect(accentWash('#000000', true)).toBe('#141e28')
    expect(accentWash('#000000', false)).toBe('#bdbdbd')
    expect(accentWash('not a colour', true)).toBe('#182430')
  })

  it('an unparseable accent cannot install an inline override', () => {
    expect(accentTextFor('', true)).toBeNull()
    expect(accentTextFor('#abcd', true)).toBeNull()
    expect(accentTextFor('rgb(1,2,3)', false)).toBeNull()
    expect(accentTextFor('#0078d4', true)).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('the hook writes and removes --accent and --accent-text as one pair', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    const block = hook.slice(hook.indexOf('// The OS accent recolours'))
    expect(block.slice(0, 900)).toContain('accentTextFor(accent, resolved ===')
    expect(block.slice(0, 900)).toContain("root.style.setProperty('--accent-text', ink)")
    expect(block.slice(0, 900)).toContain("root.style.removeProperty('--accent-text')")
    expect(block.indexOf('setProperty')).toBeLessThan(block.indexOf('removeProperty'))
    expect(hook).toContain("import { accentTextFor } from '../../../shared/accentText'")
  })
})

describe('the busy affordance and the state graphics clear 3:1', () => {
  it('the dot uses the calibrated focus ink and never animates opacity', () => {
    const css = read('src/styles/base.css')
    const dot = css.slice(css.indexOf('.busy-dot {'), css.indexOf('}', css.indexOf('.busy-dot {')) + 1)
    expect(dot).toContain('background: var(--focus-ring)')
    expect(dot).not.toContain('linear-gradient')
    const pulse = css.slice(css.indexOf('@keyframes busy-pulse'))
    expect(pulse.slice(0, 220)).not.toContain('opacity')
    expect(pulse.slice(0, 220)).toContain('transform: scale(0.8)')
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced.slice(reduced.lastIndexOf('.busy-dot'), reduced.lastIndexOf('.busy-dot') + 100))
      .not.toContain('opacity')
  })

  it('the focus ink itself clears 3:1 on both themes darkest wells', () => {
    for (const [ink, wells] of [
      ['#5aa8d8', ['#182430', '#111a25', '#172b3d', '#21364a', '#2a3d51']],
      ['#175f9e', ['#f8fcff', '#f1f8ff', '#e1edfa', '#d5e6f8', '#d9eafb']]
    ] as const) {
      for (const well of wells) expect(accentContrast(ink, well), well).toBeGreaterThanOrEqual(3)
    }
  })

  it('the drop line keeps the accent and the keyboard splitter the focus ring', () => {
    const css = read('src/styles/panes.css')
    expect(rule(css, '.col-drop {')).toContain('background: var(--accent)')
    expect(rule(css, '.col-drop {')).not.toContain('linear-gradient')
    const gradient = css.slice(css.lastIndexOf('/* A live splitter'))
    expect(gradient.slice(0, 700)).toContain('linear-gradient(180deg, var(--brand-from), var(--brand-to))')
    expect(rule(css, '.splitter:focus-visible::before {')).toContain('background: var(--focus-ring)')
  })

  it('the three toolbar cards keep their outline and floating shadow at (0,5,0)', () => {
    const css = read('src/styles/overlays.css')
    expect(css).toContain('.col-picker:focus-visible {')
    const restated = rule(css, '.col-picker[tabindex]:focus-visible')
    expect(restated).toContain('outline: 2px solid var(--accent)')
    expect(restated).toContain('box-shadow: 0 0 0 2px var(--focus-ring), var(--shadow-pop)')
  })

  it('the light theme gives colour-only chips and dots a calibrated edge', () => {
    const chips = read('src/styles/first-run.css')
    expect(rule(chips, ":root[data-theme='light'] .swatch {"))
      .toContain('--swatch-edge: inset 0 0 0 1px var(--field-border)')
    // A base-state box-shadow of equal specificity would erase the hover,
    // press and focus rings again; the edge is inherited as a property.
    expect(rule(chips, ':root[data-theme=\'light\'] .swatch {'))
      .not.toContain('box-shadow:')
    const baseAt = chips.indexOf('.swatch {')
    expect(chips.slice(baseAt, chips.indexOf('}', baseAt) + 1))
      .toContain('box-shadow: var(--swatch-edge, none)')
    expect(rule(read('src/styles/overlays.css'), ":root[data-theme='light'] .ann-dot {"))
      .toContain('outline: 1px solid var(--field-border)')
  })

  it('forced colours answer every state the accessibility tree names', () => {
    const css = read('src/styles/base.css')
    const block = css.slice(css.indexOf('@media (forced-colors: active)'))
    expect(block).toBeTruthy()
    for (const selector of ['.res-row.multi,', '.row.multi {', '.paper-tab.active {',
      '.pane-head button.primary,', '.col-head > div.col-sorted {', '.status-line.update,',
      '.status-line.offline {']) expect(block, selector).toContain(selector)
    expect(block).toContain('outline: 1px dashed Highlight')
    expect(block).toContain('border-bottom: 2px solid Highlight')
    expect(block).toContain('border-left: 3px solid Highlight')
  })
})

describe('the last shape and ownership edges', () => {
  it('colWidths refuses prototype keys like its four sibling object rules', () => {
    const proto = (key: string): unknown => JSON.parse(`{"title": 300, "${key}": 5}`)
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect((proto(key) as Record<string, unknown>)['title']).toBe(300)
      expect(safeConfigPatch({ colWidths: proto(key) }).colWidths).toBeUndefined()
    }
    expect(safeConfigPatch({ colWidths: { title: 300 } }).colWidths).toEqual({ title: 300 })
    const src = read('shared/pathPolicy.ts')
    const fn = src.slice(src.indexOf('function validColWidths'))
    expect(fn.slice(0, 320)).toContain('!FORBIDDEN.has(k)')
  })

  it('the download answer owns the tail of its cleanup arm', () => {
    const files = read('electron/main/ipc/files.ts')
    const block = files.slice(files.indexOf("ipcMain.handle('pdf:download'"))
    expect(block.slice(0, 2200)).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(block.indexOf('.finally(')).toBeLessThan(block.indexOf('ignoreFailure(FAILURE.settledAnswerTail'))
    expect(block.slice(0, 2200)).toContain("return { ok: false as const, error: ipcErrorText(e) }")
    expect(files).toContain("import { ignoreFailure, FAILURE } from '../../../shared/failures'")
  })

  it('one service identity is shared by Crossref and the citation-count sources', () => {
    expect(SERVICE_UA).toContain('Mendeley-NG')
    expect(SERVICE_UA).toContain('https://github.com/shenyunhang/Mendeley-NG')
    expect(UA).toContain('Chrome/124.0.0.0')
    const lookup = read('electron/main/lookup.ts')
    const sources = read('electron/main/citationCountSources.ts')
    expect(lookup).toContain("import { UA, SERVICE_UA } from '../../shared/userAgent'")
    expect(lookup).toContain("'User-Agent': SERVICE_UA")
    expect(sources).toContain("import { SERVICE_UA } from '../../shared/userAgent'")
    expect(sources).toContain("'User-Agent': SERVICE_UA")
    for (const src of [lookup, sources]) {
      expect(src).not.toContain("const CR_UA")
      expect(src).not.toContain("const SOURCE_UA")
    }
  })

  it('the quiet startup pull counts its swallowed failure', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    const block = hook.slice(hook.indexOf('quiet start-up pull did not finish') - 400)
    expect(block.slice(0, 700)).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(block.slice(0, 700)).toContain('console.warn(')
  })
})
