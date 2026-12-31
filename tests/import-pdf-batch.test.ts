/**
 * Dropping a pile of PDFs used to be the last unbounded chain in the window:
 * one cloud upload at a time, one whole-window render per paper, and a
 * failure banner that said how many files failed without saying which ones.
 * The rules for the replacement are pure, so the batch shape, the progress
 * ceiling and the names in the banner can be checked without a window.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  IMPORT_NAMES_SHOWN,
  IMPORT_PDF_FLUSH_EVERY,
  IMPORT_PDF_LANES,
  formatFileNames,
  progressEvery,
  summarizeImportAnswers,
  type ImportPdfAnswer
} from '../src/lib/importPdfBatch'
import { runStoppableBatch } from '../src/lib/stoppableBatch'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { BATCH_PROGRESS_STEPS } from '../src/lib/budgets'
import type { Doc } from '../shared/types'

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

const doc = (id: string): Doc => ({ id, title: id } as Doc)
const answer = (name: string, id?: string, error?: unknown): ImportPdfAnswer =>
  id ? { name, doc: doc(id) } : { name, error }

describe('an in-order summary of a concurrent import', () => {
  it('keeps the created rows and the failed names in input order', () => {
    const out = summarizeImportAnswers([
      answer('a.pdf', 'a'),
      answer('b.pdf', undefined, new Error('read failed')),
      answer('c.pdf', 'c'),
      answer('d.pdf', undefined, 'network')
    ])
    expect(out.docs.map((d) => d.id)).toEqual(['a', 'c'])
    expect(out.failed).toEqual(['b.pdf', 'd.pdf'])
    expect(String(out.firstError)).toContain('read failed')
  })

  it('an empty answer list is a real answer, not a crash', () => {
    expect(summarizeImportAnswers([]))
      .toEqual({ docs: [], failed: [], tooLarge: [], firstError: null })
  })

  it('a failure with no error object still gets a generic sentence', () => {
    const out = summarizeImportAnswers([answer('x.pdf')])
    expect(out.failed).toEqual(['x.pdf'])
    expect(out.firstError).toBeNull()
  })

  it('answers from a bounded stoppable pool stay in the order asked for', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `p${i}.pdf`)
    let inFlight = 0
    let peak = 0
    let stop = false
    const { answers, attempted, stopped } = await runStoppableBatch(
      names,
      IMPORT_PDF_LANES,
      async (name, index) => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await Promise.resolve()
        if (index === 7) stop = true
        inFlight--
        return answer(name, index % 3 === 1 ? undefined : name)
      },
      () => stop
    )
    expect(peak).toBeLessThanOrEqual(IMPORT_PDF_LANES)
    expect(attempted).toBeGreaterThan(7)
    expect(stopped).toBe(true)
    expect(answers).toHaveLength(attempted)
    const out = summarizeImportAnswers(answers)
    expect(out.docs.map((d) => d.id)).toEqual(
      answers.filter((a) => a.doc).map((a) => a.doc!.id)
    )
    expect(out.failed).toEqual(answers.filter((a) => !a.doc).map((a) => a.name))
    expect(out.docs.length + out.failed.length).toBe(attempted)
  })
})

describe('a readable failure banner and a bounded progress bar', () => {
  it('names the first few files and counts the rest', () => {
    expect(formatFileNames([])).toBe('')
    expect(formatFileNames(['a.pdf'])).toBe('a.pdf')
    expect(formatFileNames(['a.pdf', 'b.pdf', 'c.pdf'])).toBe('a.pdf、b.pdf、c.pdf')
    expect(formatFileNames(['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf']))
      .toBe('a.pdf、b.pdf、c.pdf… +1')
    expect(formatFileNames(['a', 'b', 'c', 'd', 'e'], 2)).toBe('a、b… +3')
    expect(IMPORT_NAMES_SHOWN).toBe(3)
  })

  it('matches the old hand-written truncation exactly', () => {
    for (const names of [[], ['x'], ['x', 'y'], ['x', 'y', 'z'], ['x', 'y', 'z', 'w']]) {
      const legacy = names.slice(0, 3).join('、') +
        (names.length > 3 ? `… +${names.length - 3}` : '')
      expect(formatFileNames(names)).toBe(legacy)
    }
  })

  it('caps progress pings and never returns a zero step', () => {
    expect(progressEvery(100, BATCH_PROGRESS_STEPS)).toBe(5)
    expect(progressEvery(1, BATCH_PROGRESS_STEPS)).toBe(1)
    expect(progressEvery(0, BATCH_PROGRESS_STEPS)).toBe(1)
    for (const total of [0, 1, 7, 19, 20, 21, 100, 5000]) {
      expect(progressEvery(total, BATCH_PROGRESS_STEPS))
        .toBe(Math.max(1, Math.floor(total / BATCH_PROGRESS_STEPS)))
    }
  })

  it('keeps the pool bounded and the library flush coarse', () => {
    expect(IMPORT_PDF_LANES).toBe(3)
    expect(IMPORT_PDF_FLUSH_EVERY).toBeGreaterThan(IMPORT_PDF_LANES)
  })
})

describe('the failure sentence and its wiring', () => {
  const keys = new Set(translatedKeys())
  const ZH = makeTranslator('zh')
  const EN = makeTranslator('en')

  it('both result sentences are whole dictionary keys with a names slot', () => {
    const nothing = '导入没有成功：{names}。请检查文件是否可以读取，然后重新拖入重试'
    const partial = '{ok} 篇导入成功，{failed} 篇失败：{names}。可以重新拖入失败的文件再试'
    for (const key of [nothing, partial]) expect(keys.has(key), key).toBe(true)
    expect(EN(nothing, { names: 'a.pdf' })).toContain('a.pdf')
    expect(EN(partial, { ok: 3, failed: 2, names: 'b.pdf、c.pdf' }))
      .toContain('b.pdf、c.pdf')
    expect(ZH(partial, { ok: 3, failed: 2, names: 'b.pdf' })).toContain('3 篇导入成功')
  })

  it('the dropped-file path uses the pool, the flush and the shared name rule', () => {
    const app = readAppSource(read)
    const run = app.slice(
      app.indexOf('const importPdfFiles = async ('),
      app.indexOf('const onDrop = async')
    )
    expect(run).toContain('runStoppableBatch(')
    expect(run).toContain('IMPORT_PDF_LANES')
    expect(run).toContain('IMPORT_PDF_FLUSH_EVERY')
    expect(run).toContain('summarizeImportAnswers(answers)')
    expect(run).toContain('stopped && attempted < accepted.length')
    expect(run).toContain('formatFileNames(failed)')
    expect(run).toContain('progressEvery(accepted.length, BATCH_PROGRESS_STEPS)')
    expect(run).toContain('stopping: importStop.current')
    expect(run).toContain('flush()')
    expect(run).toContain('retryableImportPdfFiles(accepted, answers, attempted)')
    expect(run).toContain('isImportPdfSizeAllowed(buf.byteLength)')
    expect(run).not.toContain('for (let i = 0; i < files.length; i++)')
    // one setLib, inside the flush, instead of one per imported paper
    expect(run.match(/setLib\(/g)).toHaveLength(1)
    expect(app).toContain('const names = formatFileNames(skipped)')
    expect(app).toContain('disabled={importRun.stopping}')
    expect(app).toContain("translator(importRun.stopping ? '正在停止…' : '停止')")
    expect(keys.has('正在停止…')).toBe(true)
    expect(read('tsconfig.node.json')).toContain('src/lib/importPdfBatch.ts')
  })
})
