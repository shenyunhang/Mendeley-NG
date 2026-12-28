/**
 * A thirty-fifth pass: the light-theme swatch edge was written as a (0,3,0)
 * base `box-shadow` after the (0,2,0)/(0,3,0) state rules, so it erased the
 * hover, press and focus rings on exactly the theme that needed an edge; the
 * full-text extract checked the stat size but not the bytes it actually read;
 * and four sibling doors still missed the ceiling their neighbours already
 * shared (legacy ref `hay`, the annotation write guard, the config trust
 * read, the identifier scan's character budget, and the annotation-walk
 * total). On the glass: forced colours had no shape for the chip's
 * aria-pressed selected state or the trash row's aria-current, the full-text
 * bar had no native progress numbers, and the theme effect left its global
 * writes behind on unmount.
 *
 * Pure rules, source-string guards and cascade arithmetic.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { pdfTextLine } from '../src/lib/pdfMetaIds'
import { FIND_TEXT_CACHE_CHARS } from '../src/lib/pageTextCache'
import { MAX_LINK_ANNOTATIONS, MAX_LINK_ANNOTATION_ENTRIES } from '../src/lib/linkDestLanes'
import {
  isImportPdfSizeAllowed,
  isWithinLength,
  MAX_IMPORT_PDF_BYTES
} from '../shared/ipcInputCaps'
import {
  MAX_CONFIG_BYTES,
  MAX_LOCAL_ANNOTATION_ROWS,
  MAX_LOCAL_TABLE_BYTES,
  MAX_REF_ENTRY_TEXT
} from '../shared/readBudget'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** The whole rule for a selector, starting at its LAST occurrence. */
const rule = (css: string, selector: string): string => {
  const at = css.lastIndexOf(selector)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at) + 1)
}

describe('the identifier scan has a character budget as well as a run budget', () => {
  it('keeps normal pages byte-for-byte', () => {
    expect(FIND_TEXT_CACHE_CHARS).toBe(2_000_000)
    expect(pdfTextLine([{ str: 'arXiv:' }, { str: '2412.00001' }])).toBe('arXiv: 2412.00001\n')
    expect(pdfTextLine([{}, null, 3, { str: 'ok' }])).toBe('   ok\n')
    expect(pdfTextLine([])).toBe('\n')
  })

  it('answers an empty line for an oversized run instead of joining it', () => {
    expect(pdfTextLine([{ str: 'x'.repeat(FIND_TEXT_CACHE_CHARS + 1) }])).toBe('')
    expect(pdfTextLine([{ str: 'a'.repeat(FIND_TEXT_CACHE_CHARS) }]).endsWith('a\n')).toBe(true)
    expect(pdfTextLine([
      { str: 'a'.repeat(FIND_TEXT_CACHE_CHARS) },
      { str: 'b' }
    ])).toBe('')
    expect(pdfTextLine([{ str: 7 }, null, { str: 'ok' }])).toBe('  ok\n')
  })

  it('imports the same budget the neighbouring find cache uses', () => {
    const meta = read('src/lib/pdfMetaIds.ts')
    expect(meta).toContain("import { FIND_TEXT_CACHE_CHARS } from './pageTextCache'")
    expect(meta).toContain('pdfTextRunsAllowed(c.items?.length) ? pdfTextLine(c.items) : ')
    expect(meta).toContain('if (chars > FIND_TEXT_CACHE_CHARS) return ')
  })
})

describe('the link annotation walk is bounded even when the prefix is not Link', () => {
  it('gives the whole answer eight times the Link room', () => {
    expect(MAX_LINK_ANNOTATIONS).toBe(1024)
    expect(MAX_LINK_ANNOTATION_ENTRIES).toBe(8192)
    expect(read('src/lib/linkDestLanes.ts'))
      .toContain('export const MAX_LINK_ANNOTATION_ENTRIES = MAX_LINK_ANNOTATIONS * 8')
  })

  it('counts raw entries separately from Link entries', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('if (seenLinks >= MAX_LINK_ANNOTATIONS) break')
    expect(links).toContain('let seenRaw = 0')
    expect(links).toContain('if (++seenRaw > MAX_LINK_ANNOTATION_ENTRIES) break')
    expect(links.indexOf('if (++seenRaw > MAX_LINK_ANNOTATION_ENTRIES) break'))
      .toBeLessThan(links.indexOf("if (a.subtype !== 'Link') continue"))
    expect(links.indexOf('seenLinks++'))
      .toBeGreaterThan(links.indexOf("if (a.subtype !== 'Link') continue"))
  })
})

describe('the light swatch edge no longer outranks its own state rings', () => {
  it('is inherited as a custom property, not a second box-shadow', () => {
    const css = read('src/styles/first-run.css')
    expect(rule(css, ":root[data-theme='light'] .swatch {"))
      .toContain('--swatch-edge: inset 0 0 0 1px var(--field-border)')
    expect(rule(css, ":root[data-theme='light'] .swatch {")).not.toContain('box-shadow:')
    const baseAt = css.indexOf('.swatch {')
    expect(css.slice(baseAt, css.indexOf('}', baseAt) + 1))
      .toContain('box-shadow: var(--swatch-edge, none)')
  })

  it('leaves the calibrated press and focus rings in the cascade', () => {
    const css = read('src/styles/first-run.css')
    expect(rule(css, '.swatch:active:not(:disabled) {'))
      .toContain('inset 0 0 0 2px var(--mark-fg)')
    expect(rule(css, '.swatch:hover {'))
      .toContain('box-shadow: inset 0 0 0 1px var(--fg-dim)')
    expect(rule(css, '.swatch:focus-visible {'))
      .toContain('box-shadow: 0 0 0 2px var(--focus-ring)')
    // (0,1,0) base < (0,2,0) hover/focus < (0,3,0) press.
    expect(css.indexOf('.swatch {'))
      .toBeLessThan(css.indexOf('.swatch:hover {'))
    expect(css.indexOf('.swatch:hover {'))
      .toBeLessThan(css.lastIndexOf('.swatch:active:not(:disabled) {'))
  })
})

describe('forced colours and the two index bars name their states', () => {
  it('gives the chip selected/press states and aria-current a system shape', () => {
    const css = read('src/styles/base.css')
    const block = css.slice(css.indexOf('@media (forced-colors: active)'))
    expect(block).toContain(".swatch[data-selected='true'] {")
    expect(block).toContain('outline: 2px dashed Highlight')
    expect(block).toContain('.swatch:active:not(:disabled) {')
    expect(block).toContain(".trash-row-open[aria-current='true'] {")
    expect(block.indexOf('.swatch:active:not(:disabled) {'))
      .toBeGreaterThan(block.indexOf("@media (forced-colors: active)") - 1)
  })

  it('the full-text bar now answers the numbers like the references bar', () => {
    const full = read('src/components/FullTextView.tsx')
    const refs = read('src/components/RefsView.tsx')
    for (const src of [full, refs]) {
      expect(src).toContain('className="refs-progress"')
      expect(src).toContain("aria-label={t('建索引进度')}")
      expect(src).toContain('max={')
    }
    expect(full).toContain('max={bar.max}')
    expect(refs).toContain('max={bar.max}')
    expect(full).toContain('const bar = hitProgressCounts(status?.done, status?.total)')
    expect(refs).toContain('const bar = hitProgressCounts(progress?.done, progress?.total)')
    expect(full).toContain('value={bar.value}')
    expect(refs).toContain('value={bar.value}')
    expect(full).toContain('aria-live="off"')
  })
})

describe('the theme effect cleans up the three global writes it owns', () => {
  it('removes the dataset and both accent properties on unmount', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    const at = hook.indexOf('const accent = theme ===')
    const arm = hook.slice(at, at + 1400)
    expect(arm).toContain("root.style.setProperty('--accent-text', ink)")
    expect(arm).toContain('return () => {')
    expect(arm).toContain('delete root.dataset.theme')
    expect(arm).toContain("root.style.removeProperty('--accent')")
    expect(arm).toContain("root.style.removeProperty('--accent-text')")
    expect(arm.indexOf('return () => {'))
      .toBeGreaterThan(arm.indexOf("root.style.setProperty('--accent', accent)"))
    expect(arm.indexOf('}, [theme, systemTheme])'))
      .toBeGreaterThan(arm.indexOf('delete root.dataset.theme'))
  })
})

describe('the stat is not the last word on the bytes that were read', () => {
  it('checks the read buffer before pdf.js sees it', () => {
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('isImportPdfSizeAllowed(raw.byteLength)')
    const parseAt = fulltext.indexOf('const raw = await fsp.readFile(file)')
    const arm = fulltext.slice(parseAt, parseAt + 900)
    expect(arm).toContain("if (!isImportPdfSizeAllowed(raw.byteLength)) throw new Error('文件过大')")
    expect(arm.indexOf('isImportPdfSizeAllowed(raw.byteLength)'))
      .toBeLessThan(arm.indexOf('new Uint8Array(raw)'))
    expect(fulltext).toContain("if (!isImportPdfSizeAllowed(size)) return { text: '', bounds: [], why: '文件过大' }")
  })

  it('the shared size rule still answers the same for both doors', () => {
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES)).toBe(true)
    expect(isImportPdfSizeAllowed(MAX_IMPORT_PDF_BYTES + 1)).toBe(false)
    expect(isImportPdfSizeAllowed(Infinity)).toBe(false)
  })
})

describe('the four sibling read and write doors share their ceilings', () => {
  it('legacy reference hay gets the same per-entry length cap as text', () => {
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain('isWithinLength(e.hay, MAX_REF_ENTRY_TEXT)')
    const at = refs.indexOf('function isEntry(')
    expect(refs.slice(at, at + 700)).toContain('isWithinLength(e.text, MAX_REF_ENTRY_TEXT)')
    expect(isWithinLength('x'.repeat(MAX_REF_ENTRY_TEXT), MAX_REF_ENTRY_TEXT)).toBe(true)
    expect(isWithinLength('x'.repeat(MAX_REF_ENTRY_TEXT + 1), MAX_REF_ENTRY_TEXT)).toBe(false)
  })

  it('the annotation write guard counts rows instead of walking them all', () => {
    const store = read('electron/main/store.ts')
    const at = store.indexOf('function assertAnnotationRaw(')
    const guard = store.slice(at, at + 900)
    expect(guard).not.toContain('raw.some(')
    expect(guard).toContain('let seen = 0')
    expect(guard).toContain('if (++seen > MAX_LOCAL_ANNOTATION_ROWS)')
    expect(guard).toContain("throw new Error('annotations.json 含无效标注行，原标注未被替换。')")
    expect(MAX_LOCAL_ANNOTATION_ROWS).toBe(20_000)
  })

  it('the config trust read uses the config ceiling, not the generic table one', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('function readTableJson(file: string, cap = MAX_LOCAL_TABLE_BYTES): unknown {')
    expect(store).toContain('const text = boundedUtf8(bytes, cap, true)')
    expect(store).toContain('readTableJson(cfgFile(), MAX_CONFIG_BYTES)')
    expect(store).toContain('readTableJson(libFile())')
    expect(MAX_CONFIG_BYTES).toBeLessThan(MAX_LOCAL_TABLE_BYTES)
    const at = store.indexOf('export function saveConfig(')
    expect(store.slice(at, at + 1800)).toContain('readTableJson(cfgFile(), MAX_CONFIG_BYTES)')
    expect(store.slice(at, at + 1800)).toContain("Buffer.byteLength(text, 'utf-8') > MAX_CONFIG_BYTES")
  })
})
