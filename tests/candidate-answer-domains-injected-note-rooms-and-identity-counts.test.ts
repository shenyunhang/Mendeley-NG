/**
 * The forty-fourth pass: the candidate answers that reached IPC before the
 * shared free-text ceiling, the redirect's last unbounded { error } exit, the
 * release-note join that bounded records instead of their text, one remaining
 * injected room, and the two whole-table counts that only needed an identity
 * or an own-key walk.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { ipcErrorText, MAX_IPC_ERROR_TEXT } from '../shared/errorAnswer'
import {
  isNoteInputAllowed,
  isWithinLength,
  MAX_CLOUD_BODY_STRING,
  MAX_NOTE_TEXT
} from '../shared/ipcInputCaps'
import { MAX_RELEASE_NOTES_TEXT } from '../shared/readBudget'
import { normalizedInjectedRoom } from '../shared/workQueueCeiling'
import { measuredSizeCount } from '../src/lib/continuousPageFacts'
import { createCitationCountValuesCache } from '../src/lib/citationCountValues'
import type { CitationCountsTable } from '../shared/types'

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

/** A short slice around a wiring point, so a rewrite of the same file cannot
 *  keep a guard alive by repeating the literal somewhere far away. */
function around(src: string, anchor: string, after = 900): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}

describe('the shared answer formatter owns the last unbounded exits', () => {
  it('keeps the Error: prefix and the 300-character ceiling', () => {
    expect(MAX_IPC_ERROR_TEXT).toBe(300)
    expect(ipcErrorText(new Error('boom'))).toBe('Error: boom')
    expect(ipcErrorText('x'.repeat(900))).toHaveLength(MAX_IPC_ERROR_TEXT)
  })

  it('the updater check answer reads the shared formatter', () => {
    const updater = read('electron/main/updater.ts')
    const body = around(updater, 'async function runCheck()', 1900)
    expect(body).toContain('return { error: ipcErrorText(e) }')
    expect(body).not.toContain('String(e).slice(')
    expect(updater).toContain("import { ipcErrorText } from '../../shared/errorAnswer'")
    expect(updater).toContain('const MAX_UPDATE_ERROR_TEXT = 300')
    expect(updater).toContain('return { ok: false, error: updateErrorText(e) }')
  })

  it('each release note is bounded before the join, not only after it', () => {
    const updater = read('electron/main/updater.ts')
    const notes = around(updater, 'function releaseNotesText(', 1100)
    expect(notes).toContain('.slice(0, MAX_RELEASE_NOTES_ENTRIES)')
    expect(notes).toContain("n.note.slice(0, MAX_RELEASE_NOTES_TEXT)")
    expect(notes).toMatch(/\.join\(/)
    expect(notes).toContain('.slice(0, MAX_RELEASE_NOTES_TEXT)')
    expect(notes.indexOf('n.note.slice(')).toBeLessThan(notes.indexOf('.join('))
    expect(MAX_RELEASE_NOTES_TEXT).toBeGreaterThan(1024)
  })

  it('the redirect error_description crosses the answer boundary capped', () => {
    const auth = read('electron/main/auth.ts')
    const nav = around(auth, 'const onNavigation = (', 800)
    expect(nav).toContain('error: ipcErrorText(')
    expect(nav).toContain("u.searchParams.get('error_description')")
    expect(nav).toContain("u.searchParams.get('error')")
    expect(nav.indexOf('ipcErrorText(')).toBeLessThan(nav.indexOf("u.searchParams.get('error_description')"))
    expect(ipcErrorText('Error: ' + 'x'.repeat(900))).toHaveLength(MAX_IPC_ERROR_TEXT)
  })
})

describe('candidate answers and their patches use one free-text ceiling', () => {
  it('one ceiling serves the write door and the lookup answers', () => {
    expect(MAX_CLOUD_BODY_STRING).toBe(256 * 1024)
    expect(isWithinLength('x'.repeat(MAX_CLOUD_BODY_STRING), MAX_CLOUD_BODY_STRING)).toBe(true)
    expect(isWithinLength('x'.repeat(MAX_CLOUD_BODY_STRING + 1), MAX_CLOUD_BODY_STRING)).toBe(false)
  })

  it('the Crossref candidate title is gated before the comparison and IPC', () => {
    const lookup = read('electron/main/lookup.ts')
    const walk = around(lookup, 'for (const it of (j?.message?.items', 1300)
    expect(walk).toContain("const t = cloudText(it.title?.[0]) ?? ''")
    expect(walk).toContain('if (!acceptable(title, t)) continue')
    expect(walk).toContain('score: ratio(title, t)')
    expect(walk.indexOf('cloudText(')).toBeLessThan(walk.indexOf('if (!acceptable'))
  })

  it('the multiple-record arXiv title is gated like the single-record one', () => {
    const lookup = read('electron/main/lookup.ts')
    const walk = around(lookup, 'async function arxivByTitle(', 2000)
    expect(walk).toContain('const t = cloudText(decodeXml(')
    expect(walk).toContain('if (!acceptable(title, t)) continue')
    expect(walk).toContain('patch: {')
    expect(walk).toContain('title: t,')
    expect(walk.indexOf('cloudText(decodeXml(')).toBeLessThan(walk.indexOf('if (!acceptable'))
  })

  it('Crossref author names keep both the array and the string door', () => {
    const lookup = read('electron/main/lookup.ts')
    const crossref = around(lookup, 'function fromCrossref(', 1900)
    expect(crossref).toContain('const given = cloudText(a.given)')
    expect(crossref).toContain('const family = cloudText(a.family)')
    expect(crossref).toContain('return splitPersonName(cloudText(a.name)')
    expect(crossref).toContain('.slice(0, MAX_CLOUD_BODY_ARRAY)')
    expect(crossref).toContain('.filter((a) => a.last_name)')
    expect((lookup.match(/\.slice\(0, MAX_CLOUD_BODY_ARRAY\)/g) ?? [])).toHaveLength(2)
  })

  it('the catalogue author names use the same door', () => {
    const lookup = read('electron/main/lookup.ts')
    const catalog = around(lookup, 'async function catalogByDoi(', 2200)
    expect(catalog).toContain('authors: it.authors.slice(0, MAX_CLOUD_BODY_ARRAY)')
    expect(catalog).toContain("first_name: cloudText(a.first_name) ?? ''")
    expect(catalog).toContain("last_name: cloudText(a.last_name) ?? ''")
    expect(catalog).toContain('...(url ? { url } : {})')
  })

  it('one oversize Atom <name> is skipped without losing the array door', () => {
    const lookup = read('electron/main/lookup.ts')
    const helper = around(lookup, 'function atomNames(entry: string): string[]', 700)
    expect(helper).toContain('if (out.length >= MAX_CLOUD_BODY_ARRAY) break')
    expect(helper).toContain('const name = cloudText(m[1])')
    expect(helper).toContain('if (name === undefined) continue')
    expect(helper).toContain('out.push(name)')
    expect(helper.indexOf('cloudText(')).toBeLessThan(helper.indexOf('out.push('))
  })
})

describe('an injected room cannot reopen a named ceiling', () => {
  it('the note text cap clamps to MAX_NOTE_TEXT but honours a small cap', () => {
    expect(isNoteInputAllowed('doc-1', 'ok', 2)).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'abc', 2)).toBe(false)
    expect(isNoteInputAllowed('doc-1', 'abcd', 4)).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT), 1e9)).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'x'.repeat(MAX_NOTE_TEXT + 1), 1e9)).toBe(false)
    expect(isNoteInputAllowed('doc-1', 'ok', Number.NaN)).toBe(true)
    expect(isNoteInputAllowed('doc-1', 'ok', 2.7)).toBe(isNoteInputAllowed('doc-1', 'ok', 2))
  })

  it('the clamp is the shared one and sits at the note door', () => {
    const caps = read('shared/ipcInputCaps.ts')
    const door = around(caps, 'export function isNoteInputAllowed(', 600)
    expect(door).toContain('normalizedInjectedRoom(textCap, MAX_NOTE_TEXT, MAX_NOTE_TEXT, 1)')
    expect(door).not.toContain('Number.isFinite(textCap)')
    expect(normalizedInjectedRoom(1e9, MAX_NOTE_TEXT, MAX_NOTE_TEXT, 1)).toBe(MAX_NOTE_TEXT)
  })
})

describe('whole-table counts keep their identity and skip inherited keys', () => {
  it('the measured-page count is one number per size-table identity', () => {
    const sizes = { 1: { h: 100 }, 2: { h: 200 } }
    expect(measuredSizeCount(sizes)).toBe(2)
    expect(measuredSizeCount(sizes)).toBe(2)
    expect(measuredSizeCount({ ...sizes, 3: { h: 300 } })).toBe(3)
    const facts = read('src/lib/continuousPageFacts.ts')
    expect(facts).toContain('const measuredCounts = new WeakMap<object, number>()')
    expect(facts).toContain('export function measuredSizeCount(sizes: object): number')
  })

  it('both reader consumers read the counted rule', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('measured: measuredSizeCount(sizes),')
    expect(viewer).toContain('if (measuredSizeCount(sizes) >= numPages) return')
    expect(viewer).not.toContain('Object.keys(sizes).length')
    expect(viewer).toContain('return () => clearTimeout(timer)')
  })

  it('the derived count Map walks own keys and stays still for equal values', () => {
    const cache = createCitationCountValuesCache()
    const entry = { count: 7, source: 'crossref', doi: '10.1/x', fetchedAt: '2026-01-01' } as const
    const proto = { ghost: { crossref: { ...entry, count: 99 } } }
    const table = Object.create(proto) as CitationCountsTable
    table.a = { crossref: { ...entry } }
    const first = cache.values(table)
    expect([...first.keys()]).toEqual(['a'])
    expect(first.get('a')).toBe(7)
    expect(cache.values(table)).toBe(first)
    const same = { a: { crossref: { ...entry } } } as CitationCountsTable
    expect(cache.values(same)).toBe(first)
    expect(cache.values({ b: { crossref: { ...entry } } } as CitationCountsTable).get('b')).toBe(7)
    const src = read('src/lib/citationCountValues.ts')
    expect(src).toContain('for (const id in next)')
    expect(src).toContain('if (!Object.hasOwn(next, id)) continue')
    expect(src).not.toContain('Object.entries(next)')
  })
})

describe('the counted line stops speaking on every checkbox press', () => {
  it('the selected-count stat is off while the stable phase stays polite', () => {
    const view = read('src/components/AddByIdView.tsx')
    const stat = around(view, "title={t('已选 {n} 条'", 200)
    expect(stat).toContain('role="status"')
    expect(stat).toContain('aria-live="off"')
    expect(view).toMatch(/role="status"\s+aria-live="off"/)
    expect(view).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect((view.match(/className="pane-head-stat"/g) ?? [])).toHaveLength(3)
  })
})
