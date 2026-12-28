/**
 * The forty-fifth pass: the last external answers that reached a page setter,
 * an OS shell or a DOM button without the ceiling or scheme rule their sibling
 * doors already read.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring that the existing behaviour suites and the smoke run already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  destinationPageOf,
  isDestinationPageAllowed,
  MAX_READING_PAGE,
  walkPageCount
} from '../shared/readingPage'
import { isSafeExternalUrl } from '../shared/externalUrl'
import { MAX_CLOUD_CREDENTIAL_LENGTH, MAX_EXTERNAL_URL_LENGTH } from '../shared/ipcInputCaps'
import { MAX_REF_ENTRY_TEXT } from '../shared/readBudget'
import { foldLinkPages } from '../src/lib/linkDestLanes'
import {
  boundedOutlineNode,
  flattenOutline,
  MAX_OUTLINE_ROWS,
  MAX_OUTLINE_TITLE
} from '../src/lib/pdfgeom'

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
function between(src: string, from: string, to: string): string {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a)
  expect(a).toBeGreaterThanOrEqual(0)
  expect(b).toBeGreaterThan(a)
  return src.slice(a, b)
}

describe('a pdf.js destination has one page domain', () => {
  it('turns a zero-based index into a one-based page', () => {
    expect(destinationPageOf(0)).toBe(1)
    expect(destinationPageOf(41)).toBe(42)
    expect(destinationPageOf(2.7)).toBe(3)
    expect(destinationPageOf(MAX_READING_PAGE - 1)).toBe(MAX_READING_PAGE)
    expect(destinationPageOf('7')).toBe(8)
  })

  it('refuses the answers the saved-position door refuses', () => {
    expect(destinationPageOf(MAX_READING_PAGE)).toBeNull()
    expect(destinationPageOf(1e9)).toBeNull()
    expect(destinationPageOf(-1)).toBeNull()
    expect(destinationPageOf(Number.NaN)).toBeNull()
    expect(destinationPageOf(Infinity)).toBeNull()
    expect(destinationPageOf(null)).toBe(1)
    expect(destinationPageOf(undefined)).toBeNull()
  })

  it('the fold reads the same ceiling as the answer rule', () => {
    expect(isDestinationPageAllowed(1)).toBe(true)
    expect(isDestinationPageAllowed(MAX_READING_PAGE)).toBe(true)
    expect(isDestinationPageAllowed(0)).toBe(false)
    expect(isDestinationPageAllowed(MAX_READING_PAGE + 1)).toBe(false)
    expect(isDestinationPageAllowed(Number.NaN)).toBe(false)
    expect(isDestinationPageAllowed(Infinity)).toBe(false)
    expect(isDestinationPageAllowed(null)).toBe(false)
    expect(isDestinationPageAllowed('3')).toBe(false)
    expect(walkPageCount(MAX_READING_PAGE + 1)).toBe(MAX_READING_PAGE)
  })

  it('drops an astronomical destination instead of drawing a link to it', () => {
    const boxes = [{ x: 0 }, { x: 1 }, { x: 2 }, { x: 3 }]
    expect(foldLinkPages(boxes, [3, 1e9, null, MAX_READING_PAGE]).map((p) => [p.index, p.page]))
      .toEqual([[0, 3], [3, MAX_READING_PAGE]])
  })

  it('both consumers read the shared rule', () => {
    const page = read('shared/readingPage.ts')
    expect(page).toContain('export function destinationPageOf(index: unknown): number | null')
    expect(page).toContain('export function isDestinationPageAllowed(page: unknown): page is number')
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain("import { destinationPageOf } from '../../shared/readingPage'")
    expect(links).toContain('return destinationPageOf(idx)')
    expect(links).not.toContain('Number.isFinite(idx) ? idx + 1 : null')
    expect(read('src/lib/linkDestLanes.ts')).toContain('if (!isDestinationPageAllowed(page)) continue')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { walkPageCount } from '../../shared/readingPage'")
    expect(viewer).toContain("import { destinationPageOf } from '../../shared/readingPage'")
    const jump = around(viewer, 'if (idx !== null && Number.isFinite(idx)) {', 700)
    expect(jump).toContain('const at = destinationPageOf(idx)')
    expect(jump).toContain('const want = clampToRange(at, 1, numPages || 1)')
    expect(jump).toContain('scrollToPage(want)')
    expect(around(viewer, 'const reveal = (n: number) => {', 400))
      .toContain('const want = clampToRange(n, 1, numPages || 1)')
  })
})

describe('a PDF link is drawable only when the shell can open it', () => {
  it('the shared scheme door refuses the dead mailto answer', () => {
    expect(isSafeExternalUrl('mailto:a@b.com')).toBe(false)
    expect(isSafeExternalUrl('https://example.com/paper')).toBe(true)
    expect(isSafeExternalUrl('http://localhost:8080/?code=abc')).toBe(true)
    expect(isSafeExternalUrl('file:///C:/Windows/win.ini')).toBe(false)
    expect(isSafeExternalUrl('https://example.com/' + 'x'.repeat(MAX_EXTERNAL_URL_LENGTH))).toBe(false)
  })

  it('the renderer gate shares the rule and bounds the normalised href', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain("import { isSafeExternalUrl } from '../../shared/externalUrl'")
    expect(links).toContain("import { isWithinLength, MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'")
    const gate = between(links, 'function safeUrl(', 'function linkBox(')
    expect(gate).toContain('if (!isSafeExternalUrl(raw)) return undefined')
    expect(gate).toContain('isWithinLength(u.href, MAX_EXTERNAL_URL_LENGTH)')
    expect(gate).not.toContain("'mailto:'")
    expect(gate.indexOf('isSafeExternalUrl(raw)')).toBeLessThan(gate.indexOf('new URL('))
  })

  it('the redirect navigation answers to the same URL and credential ceilings', () => {
    const auth = read('electron/main/auth.ts')
    expect(auth).toContain("import { isSafeExternalUrl } from '../../shared/externalUrl'")
    expect(auth).toContain("import { isWithinLength, MAX_CLOUD_CREDENTIAL_LENGTH } from '../../shared/ipcInputCaps'")
    const nav = around(auth, 'const onNavigation = (', 900)
    expect(nav).toContain('if (!isSafeExternalUrl(url)) return')
    expect(nav).toContain('error: ipcErrorText(')
    expect(nav).toContain("u.searchParams.get('error_description')")
    expect(nav).toContain("u.searchParams.get('error')")
    expect(nav.indexOf('ipcErrorText(')).toBeLessThan(nav.indexOf("u.searchParams.get('error_description')"))
    const swap = around(auth, 'void swap(code).then(finish)', 120)
    expect(swap).toContain('void swap(code).then(finish).catch(')
    const terminal = auth.slice(auth.lastIndexOf('if (!isWithinLength(code,', auth.indexOf('void swap(code).then(finish)')))
    expect(terminal).toContain('MAX_CLOUD_CREDENTIAL_LENGTH')
    expect(terminal).toContain("ipcErrorText('authorization code too long')")
    expect(MAX_CLOUD_CREDENTIAL_LENGTH).toBe(500)
  })
})

describe('the reference tail spends its cache budget while accumulating', () => {
  it('the named ceiling is the one the read door uses', () => {
    expect(MAX_REF_ENTRY_TEXT).toBe(256 * 1024)
  })

  it('the join is bounded and no spread hands a page of lines to push', () => {
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain('function appendRefLines(')
    expect(refs).toContain('const room = { left: MAX_REF_ENTRY_TEXT }')
    expect(refs).toContain('appendRefLines(lines, rows.slice(k + 1), room)')
    expect(refs).toContain('appendRefLines(lines, rows, room)')
    expect(refs).not.toContain('lines.push(...rows')
    const helper = between(refs, 'function appendRefLines(', 'interface Extracted')
    expect(helper).toContain('const cost = row.length + (lines.length ? 1 : 0)')
    expect(helper).toContain('if (cost > room.left) return')
    expect(helper).toContain('room.left -= cost')
  })

  it('the indexed count is an own-key walk, not two whole-table arrays', () => {
    const refs = read('electron/main/refsindex.ts')
    const counter = between(refs, 'function countIndexed(', 'export function cancelRefsBuild')
    expect(counter).toContain('cachedCount(countFor, entriesVersion')
    expect(counter).toContain('Object.hasOwn(c.entries, id)')
    expect(counter).not.toContain('Object.values(c.entries).filter')
  })
})

describe('one bookmark title is bounded like the outline tree', () => {
  it('an ordinary node keeps its identity and its children', () => {
    expect(MAX_OUTLINE_TITLE).toBe(500)
    expect(MAX_OUTLINE_ROWS).toBe(4000)
    const node = { title: 'Methods', dest: ['ref'], items: [] } as never
    expect(boundedOutlineNode(node)).toBe(node)
    const rows = flattenOutline([
      { title: 'A', items: [{ title: 'A1', items: [] }] } as never,
      { title: 'B', items: [] } as never
    ])
    expect(rows.map((r) => r.node.title)).toEqual(['A', 'A1', 'B'])
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 0])
  })

  it('a damaged title is cut while the destination and children survive', () => {
    const long = 'x'.repeat(MAX_OUTLINE_TITLE + 200)
    const child = { title: 'child', items: [] }
    const node = { title: long, dest: ['ref'], items: [child] } as never
    const bounded = boundedOutlineNode(node)
    expect(bounded.title).toHaveLength(MAX_OUTLINE_TITLE)
    expect(bounded.dest).toEqual(['ref'])
    expect(bounded.items).toEqual([child])
    const rows = flattenOutline([node])
    expect(rows).toHaveLength(2)
    expect(rows[0]!.node.title).toHaveLength(MAX_OUTLINE_TITLE)
    expect(rows[1]!.node.title).toBe('child')
  })

  it('the flatten pushes the bounded node into the frame stack', () => {
    const src = read('src/lib/pdfgeom.ts')
    expect(src).toContain('export const MAX_OUTLINE_TITLE = 500')
    expect(src).toContain('export function boundedOutlineNode(node: OutlineNode): OutlineNode')
    expect(between(src, 'export function flattenOutline', '/** Room for the scroll container'))
      .toContain('const node = boundedOutlineNode(frame.items[frame.at++]!)')
  })
})
