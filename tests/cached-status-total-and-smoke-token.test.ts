/**
 * Two small engineering-efficiency fixes with their own guards.
 *
 * A status poll no longer walks the whole library just to count local PDFs,
 * and a smoke run in an isolated profile no longer dies on a forgotten
 * MENDELEY_TOKEN_PATH halfway through the suite.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Doc } from '../shared/types'
import { localPdfTotal } from '../electron/main/fulltext'

// fulltext.ts resolves its pdf.js worker at import time; these are the same
// input-side stubs the status-progress suite uses, so this file can import
// the real counter without booting Electron or pdf.js.
vi.mock('electron', () => ({ app: { getAppPath: () => '' } }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({ numPages: 1 }) })
}))

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

const docs = (n: number, withPdf: number): Doc[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `d${i}`,
    localPdf: i < withPdf ? `/pdfs/${i}.pdf` : undefined
  }))

describe('the full-text status total is cached by array identity', () => {
  it('agrees with the plain reduce on every shape', () => {
    for (const [n, withPdf] of [[0, 0], [1, 0], [1, 1], [9, 4], [5700, 3000]]) {
      const rows = docs(n, withPdf)
      expect(localPdfTotal(rows), `${n}/${withPdf}`).toBe(
        rows.reduce((acc, d) => (d.localPdf ? acc + 1 : acc), 0)
      )
    }
  })

  it('a second status read on the same snapshot does not touch a row', () => {
    const rows = docs(200, 40)
    let visits = 0
    const watched: Doc[] = rows.map((d) => ({
      ...d,
      get localPdf() {
        visits++
        return d.localPdf
      }
    }))
    expect(localPdfTotal(watched)).toBe(40)
    const first = visits
    expect(localPdfTotal(watched)).toBe(40)
    expect(visits).toBe(first)
  })

  it('a replaced snapshot is a new key, so a write cannot serve a stale count', () => {
    const before = docs(10, 3)
    expect(localPdfTotal(before)).toBe(3)
    const after = docs(10, 7)
    expect(localPdfTotal(after)).toBe(7)
    expect(localPdfTotal(before)).toBe(3)
  })

  it('ftStatus asks the cache instead of reducing inline', () => {
    const fulltext = read('electron/main/fulltext.ts')
    expect(fulltext).toContain('const localPdfTotals = new WeakMap<Doc[], number>()')
    expect(fulltext).toContain('return statusWithTotal(localPdfTotal(docs))')
    expect(fulltext).not.toContain('statusWithTotal(docs.reduce(')
  })
})

describe('the isolated smoke profile gets a token without a manual override', () => {
  it('only derives it for an isolated smoke run and lets the caller win', () => {
    const start = read('scripts/start.mjs')
    expect(start).toContain("const isolated = process.argv.some((arg) => arg.startsWith('--user-data-dir'))")
    expect(start).toContain('if (isolated && !env.MENDELEY_TOKEN_PATH)')
    expect(start).toContain('if (fs.existsSync(token)) env.MENDELEY_TOKEN_PATH = token')
    expect(start).toContain("path.join(appData, pkg.name, 'token.json')")
    for (const cue of [
      "process.platform === 'win32'",
      "process.platform === 'darwin'",
      'process.env.APPDATA',
      "'Library', 'Application Support'",
      'process.env.XDG_CONFIG_HOME'
    ]) {
      expect(start, cue).toContain(cue)
    }
  })

  it('the convention is written down where the isolation recipe lives', () => {
    expect(read('HANDOFF.md')).toContain('按平台默认的')
    expect(read('HANDOFF.md')).toContain('显式设置的值优先')
  })
})
