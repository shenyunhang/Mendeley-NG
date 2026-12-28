/**
 * The thirty-seventh pass: the third entrance of two answer rules that had
 * only been wired into their event arms (`checkForUpdates()` resolving with
 * the same manifest version, and its error answer); the sixth consumption of
 * a Crossref year; unbounded `<name>` matches inside a bounded Atom entry;
 * the character half of the pdf.js run budget that only the renderer paid;
 * a finite-but-absurd queue ceiling; one duplicated URL constant; and the
 * last hover / keyboard-focus wells that kept the resting dim ink.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring the smoke run and the existing behaviour suites already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { pageTextCharsAllowed, pageTextFromRuns } from '../src/lib/pdfTextRuns'
import { FIND_TEXT_CACHE_CHARS, textRunChars } from '../src/lib/pageTextCache'
import {
  DEFAULT_WORK_QUEUE_LIMIT,
  MAX_WORK_QUEUE_LIMIT,
  normalizedQueueLimit,
  queueAtCeiling
} from '../shared/workQueueCeiling'
import { isAllowedCloudRedirect } from '../shared/readBudget'
import { MAX_CLOUD_BODY_ARRAY, MAX_EXTERNAL_URL_LENGTH } from '../shared/ipcInputCaps'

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
const between = (src: string, start: string, end: string): string => {
  const at = src.indexOf(start)
  expect(at).toBeGreaterThan(-1)
  return src.slice(at, src.indexOf(end, at))
}
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(selector)
  expect(at).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('the third entrance of the updater answer rules', () => {
  it('runCheck applies the manifest version domain its events use', () => {
    const src = read('electron/main/updater.ts')
    const body = between(src, 'async function runCheck()', '/** `UpdateInfo')
    expect(body).toContain('const offered = r?.updateInfo?.version')
    expect(body).toContain('const version = isAllowedUpdateVersion(offered) ? offered : null')
    expect(body).toContain('return { version, available }')
    expect(body.indexOf('isAllowedUpdateVersion(offered)')).toBeLessThan(body.indexOf('return { version, available }'))
    expect((src.match(/isAllowedUpdateVersion\(/g) ?? [])).toHaveLength(4)
  })

  it('the check error keeps its prefix and gains the shared length cap', () => {
    const src = read('electron/main/updater.ts')
    const body = between(src, 'async function runCheck()', '/** `UpdateInfo')
    expect(body).toContain('return { error: ipcErrorText(e) }')
    expect(src).toContain("import { ipcErrorText } from '../../shared/errorAnswer'")
    expect(src).toContain('const MAX_UPDATE_ERROR_TEXT = 300')
    expect(src).toContain('return { ok: false, error: updateErrorText(e) }')
    expect(body).not.toContain('return { error: String(e) }')
  })
})

describe('the network answer uses one year domain and one author ceiling', () => {
  it('the candidate-year comparison uses answerYear rather than raw arithmetic', () => {
    const src = read('electron/main/lookup.ts')
    const walk = between(src, 'for (const it of (j?.message?.items', 'return out.sort')
    expect(walk).toContain("const y = answerYear(it.issued?.['date-parts']?.[0]?.[0])")
    expect(walk).toContain('if (year && y !== undefined && Math.abs(y - year) > 1) continue')
    expect(walk.indexOf('answerYear(')).toBeLessThan(walk.indexOf('Math.abs(y - year)'))
  })

  it('both Atom entries pull <name> matches through one bounded helper', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('function atomNames(entry: string): string[]')
    const helper = between(src, 'function atomNames(entry: string): string[]', 'function decodeXml(')
    expect(helper).toContain('if (out.length >= MAX_CLOUD_BODY_ARRAY) break')
    expect(helper).toContain('for (const m of entry.matchAll')
    expect((src.match(/personNames\(atomNames\(/g) ?? [])).toHaveLength(2)
    expect(src).not.toContain('[...e.matchAll(')
    expect(src).not.toContain('[...entry.matchAll(')
    expect(MAX_CLOUD_BODY_ARRAY).toBeGreaterThan(0)
  })
})

describe('the main process pays the same character cost as the renderer', () => {
  it('pageTextCharsAllowed refuses the run budget the find cache uses', () => {
    expect(pageTextCharsAllowed([{ str: 'a'.repeat(FIND_TEXT_CACHE_CHARS) }])).toBe(true)
    expect(pageTextCharsAllowed([{ str: 'a'.repeat(FIND_TEXT_CACHE_CHARS + 1) }])).toBe(false)
    expect(pageTextCharsAllowed([{}])).toBe(true)
    expect(pageTextCharsAllowed([{ str: undefined }, { str: 'abc' }])).toBe(true)
    expect(textRunChars([{ str: 'abc' }, {}, { str: 'de' }])).toBe(5)
    expect(pageTextFromRuns([{ str: 'genera-' }, { str: 'tive' }])).toBe('generative ')
  })

  it('both indexers ask the character rule before their synchronous join', () => {
    const ft = read('electron/main/fulltext.ts')
    expect(ft).toContain("import { pageTextCharsAllowed, pageTextFromRuns } from '../../src/lib/pdfTextRuns'")
    const ftBody = between(ft, 'const tc = await p.getTextContent()', 'return text')
    expect(ftBody).toContain('!pageTextCharsAllowed(tc.items as { str?: string }[])')
    expect(ftBody.indexOf('pageTextCharsAllowed(')).toBeLessThan(ftBody.indexOf('pageTextFromRuns('))
    const ri = read('electron/main/refsindex.ts')
    expect(ri).toContain("import { pageTextCharsAllowed } from '../../src/lib/pdfTextRuns'")
    const riBody = between(ri, 'const tc = await p.getTextContent()', 'const rows = linesOfPage')
    expect(riBody).toContain('!pageTextCharsAllowed(tc.items as TextItem[])')
    expect(ri.indexOf('!pageTextCharsAllowed(tc.items as TextItem[])'))
      .toBeLessThan(ri.indexOf('const rows = linesOfPage('))
  })
})

describe('one bounded queue ceiling and one shared URL ceiling', () => {
  it('a finite but absurd ceiling cannot turn the gate into a no-op', () => {
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBe(24)
    expect(MAX_WORK_QUEUE_LIMIT).toBe(DEFAULT_WORK_QUEUE_LIMIT * 4)
    expect(normalizedQueueLimit(undefined)).toBe(24)
    expect(normalizedQueueLimit(2.7)).toBe(2)
    expect(normalizedQueueLimit(-4)).toBe(1)
    expect(normalizedQueueLimit(Number.NaN)).toBe(24)
    expect(normalizedQueueLimit(1e9)).toBe(MAX_WORK_QUEUE_LIMIT)
    expect(normalizedQueueLimit(Number.POSITIVE_INFINITY)).toBe(24)
    expect(queueAtCeiling(MAX_WORK_QUEUE_LIMIT, MAX_WORK_QUEUE_LIMIT)).toBe(true)
    expect(queueAtCeiling(MAX_WORK_QUEUE_LIMIT - 1, MAX_WORK_QUEUE_LIMIT)).toBe(false)
    expect(read('shared/workQueueCeiling.ts')).toContain('Math.min(MAX_WORK_QUEUE_LIMIT, Math.max(1, Math.floor(raw as number)))')
  })

  it('the signed redirect uses the renderer URL ceiling instead of a literal', () => {
    expect(MAX_EXTERNAL_URL_LENGTH).toBe(4096)
    expect(isAllowedCloudRedirect('https://signed.example/file.pdf?x=1')).toBe(true)
    expect(isAllowedCloudRedirect('https://signed.example/' + 'x'.repeat(MAX_EXTERNAL_URL_LENGTH))).toBe(false)
    expect(isAllowedCloudRedirect('http://signed.example/file.pdf')).toBe(false)
    const src = read('shared/readBudget.ts')
    expect(src).toContain("import { MAX_EXTERNAL_URL_LENGTH } from './ipcInputCaps'")
    expect(src).toContain('if (location.length > MAX_EXTERNAL_URL_LENGTH) return false')
    expect(src).not.toContain('location.length > 4096')
  })
})

describe('the last wash states follow the pressed state ink', () => {
  it('folder hover and keyboard focus re-point the dim token', () => {
    const css = read('src/styles/tree.css')
    expect(rule(css, '.folder-row:hover {')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.folder-row:not(.sel):focus-visible {')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.folder-row:active {')).toContain('--fg-dim: var(--fg)')
  })

  it('outline hover and keyboard focus re-point the dim token', () => {
    const css = read('src/styles/pdf.css')
    expect(rule(css, '.ol-row:hover,')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.ol-row:focus-visible {')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.ol-row:active,')).toContain('--fg-dim: var(--fg)')
  })

  it('column head hover and keyboard focus re-point the dim token', () => {
    const css = read('src/styles/table.css')
    expect(rule(css, '.col-head > div:hover {')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.col-head > div:focus-visible {')).toContain('--fg-dim: var(--fg)')
    expect(rule(css, '.col-head > div:active {')).toContain('--fg-dim: var(--fg)')
  })
})
