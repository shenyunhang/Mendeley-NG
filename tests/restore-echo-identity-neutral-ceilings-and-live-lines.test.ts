/**
 * This pass closed four gaps of kinds the earlier passes had already named.
 *
 * - `applyRestoredDocs` was the last whole-row answer still spreading the
 *   cloud echo over every row unconditionally. A flush of eight echo answers
 *   rebuilt the row array and re-ran the id index, haystack, sort and every
 *   memo pane over the whole library.
 * - Four ceilings used the network-shaped `IpcTimeoutError` for channels
 *   that only touch a local stop flag or the local index file, so a lost
 *   channel told the reader to check the connection.
 * - Three dynamic lines had no live region: the PDF directory in the main
 *   pane header, the flags save state, and the highlight undo receipt.
 *
 * The identity rule and the failure classification are pure; the rest are
 * source-level guards for wiring and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyRestoredDocs } from '../src/lib/restoreBatch'
import { applyRestoreAnswer } from '../src/lib/restoreAnswer'
import { classifyActionFailure, describeActionFailure } from '../src/lib/actionFailure'
import { IpcTimeoutError, unresponsiveIpcError } from '../src/lib/ipcTimeout'
import { patchedRow } from '../shared/patchedRow'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const row = (id: string, extra: Record<string, unknown> = {}): Doc =>
  ({ id, title: `Paper ${id}`, ...extra } as unknown as Doc)

describe('a batch of echo answers hands back the very same array', () => {
  it('an empty batch and a batch of pure echoes commit nothing', () => {
    const docs = [row('a', { starred: true }), row('b'), row('c')]
    expect(applyRestoredDocs(docs, new Map())).toBe(docs)
    const echoes = new Map([
      ['a', row('a', { starred: true })],
      ['c', row('c')]
    ])
    expect(applyRestoredDocs(docs, echoes)).toBe(docs)
    expect(docs).toEqual([row('a', { starred: true }), row('b'), row('c')])
  })

  it('a real change keeps untouched rows by identity and appends in answer order', () => {
    const docs = [row('a', { year: 2001 }), row('b'), row('c')]
    const restored = new Map<string, Doc>([
      ['d', row('d')],
      ['a', row('a', { title: 'new a' })],
      ['e', row('e')]
    ])
    const out = applyRestoredDocs(docs, restored)
    expect(out).not.toBe(docs)
    expect(out[1]).toBe(docs[1])
    expect(out[2]).toBe(docs[2])
    expect(out[0]).toEqual(patchedRow(docs[0]!, restored.get('a')!))
    expect(out.slice(3)).toEqual([row('d'), row('e')])
    // The input is never mutated: `setLib` may still be holding it.
    expect(docs[0]).toEqual(row('a', { year: 2001 }))
    expect(docs).toHaveLength(3)
  })

  it('the single-restore rule agrees with the batch rule on one entry', () => {
    const docs = [row('a', { year: 2001 }), row('b')]
    const echo = row('a', { year: 2001 })
    expect(applyRestoreAnswer(docs, echo)).toBe(docs)
    expect(applyRestoredDocs(docs, new Map([['a', echo]]))).toBe(docs)
    const changed = row('a', { year: 2026 })
    expect(applyRestoreAnswer(docs, changed)).toEqual(
      applyRestoredDocs(docs, new Map([['a', changed]]))
    )
    const fresh = row('z')
    expect(applyRestoreAnswer(docs, fresh)).toEqual(
      applyRestoredDocs(docs, new Map([['z', fresh]]))
    )
  })

  it('the old one-at-a-time answer still matches across mixed streams', () => {
    const oldOneAtATime = (docs: Doc[], answers: Array<[string, Doc]>): Doc[] => {
      let out = docs
      for (const [, back] of answers) {
        out = out.some((x) => x.id === back.id)
          ? out.map((x) => (x.id === back.id ? { ...x, ...back } : x))
          : [...out, back]
      }
      return out
    }
    let seed = 20261219
    const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    for (let round = 0; round < 40; round++) {
      const docs = Array.from({ length: 6 }, (_, i) =>
        row(`p${i}`, { title: `old ${i}`, year: 1900 + i })
      )
      const answers: Array<[string, Doc]> = []
      const restored = new Map<string, Doc>()
      for (let k = 0; k < 10; k++) {
        const id = next() < 0.6 ? `p${Math.floor(next() * 6)}` : `n${Math.floor(next() * 4)}`
        const back = row(id, { title: `new ${round}-${k}`, localPdf: next() < 0.5 ? `${id}.pdf` : undefined })
        answers.push([id, back])
        restored.set(id, back)
      }
      expect(applyRestoredDocs(docs, restored)).toEqual(oldOneAtATime(docs, answers))
    }
  })

  it('both App commits skip the whole-window render for an unchanged array', () => {
    const app = readAppSource(read)
    expect(app).toContain('const rows = applyRestoredDocs(l.docs, new Map([[d.id, back]]))')
    expect(app).toContain('applyRestoredDocs(l.docs, batch)')
    expect((app.match(/return rows === l\.docs \? l : \{ \.\.\.l, docs: rows \}/g) ?? []))
      .toHaveLength(2)
    expect(read('src/lib/restoreBatch.ts')).toContain("import { patchedRow } from '../../shared/patchedRow'")
    expect(read('src/lib/restoreBatch.ts')).toContain('return out ?? docs')
  })
})

describe('a lost local channel no longer says "check the connection"', () => {
  it('the neutral ceiling answers with the generic line, the network one does not', () => {
    expect(classifyActionFailure(unresponsiveIpcError(8000))).toBe('other')
    expect(classifyActionFailure(new IpcTimeoutError(8000))).toBe('network')
    expect(describeActionFailure(unresponsiveIpcError(8000))).toBe(makeTranslator('zh')('操作没能完成，请稍后重试。'))
    expect(describeActionFailure(new IpcTimeoutError(8000), makeTranslator('en')))
      .toBe('Could not reach the network. Check your connection and retry.')
  })

  it('the two cancel channels and the two status reads name the neutral ceiling', () => {
    const app = readAppSource(read)
    expect(app).toContain('window.api.cancelRenamePdfs(), IPC_STATUS_TIMEOUT_MS,')
    expect(app).toContain('window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,')
    // The citation refresh's stop channel is the fourth neutral ceiling.
    // Two original ones, the pre-existing cancelRefsIndex ceiling, and that stop.
    expect((app.match(/\(\) => unresponsiveIpcError\(IPC_STATUS_TIMEOUT_MS\)/g) ?? [])).toHaveLength(4)
    const hook = read('src/lib/hooks/useExport.ts')
    expect(hook).toContain('EXPORT_LEAVE_CANCEL_TIMEOUT_MS,')
    expect(hook).toContain('() => unresponsiveIpcError(EXPORT_LEAVE_CANCEL_TIMEOUT_MS)')
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain('window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,')
    expect(bar).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(bar).toContain("import { raceWithTimeout, unresponsiveIpcError } from '../lib/ipcTimeout'")
  })
})

describe('the last three dynamic lines can be announced', () => {
  it('the main pane header, the flags save state and the highlight receipt', () => {
    expect(read('src/components/LibraryList.tsx'))
      .toContain('className="pane-head-stat" role="status" title={pdfDir || undefined}')
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('className="dim-text small" role="status"')
    expect(panel).toContain("{flagsBusy ? t('保存中…')")
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('<span className="sr-only" role="status">{t(\'已高亮\')}</span>')
    expect(viewer.indexOf("{justMade && (")).toBeGreaterThan(viewer.indexOf('className="pdf-hint dim-text"'))
  })

  it('the handoff names the new rules', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('批量恢复的空答复也交回同一份行数组')
    expect(handoff).toContain('四个本地天花板不再说「连不上网络」')
    expect(handoff).toContain('最后三条动态状态行')
  })
})
