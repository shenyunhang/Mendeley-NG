import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  MAX_RESULT_CARD_CSS_PX,
  dragIdsForRow,
  resultCardStyle
} from '../src/lib/listRowFacts'
import {
  budgetWords,
  fullTextIndexStat,
  fullTextStatusLines
} from '../src/lib/fullTextStatusLines'
import { FULL_TEXT_MAX_PAGES, clampFullTextPages } from '../shared/fullTextPages'
import { createDocumentScope } from '../src/lib/documentScope'
import { makeTranslator } from '../src/lib/i18n'
import type { FtStatus } from '../shared/types'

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
/** Source-string guards must survive a CRLF checkout on windows-latest. */
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const status = (over: Partial<FtStatus> = {}): FtStatus => ({
  indexed: 12, total: 30, building: false, done: 30, pages: 0,
  bytes: 4096, skipped: [], ...over
})

describe('a lock belongs to the tree, an answer belongs to the identity', () => {
  it('a view change releases the status read busy state without opening a newer generation', () => {
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain('import { memo, useEffect, useMemo, useRef, useState, type RefObject }')
    expect(bar).toContain('if (p.view.kind !== \'fulltext\') setStatusPending(false)')
    expect(bar).toContain('}, [p.view.kind])')
    // The answer arms keep the generation + view identity gate, so the new
    // effect cannot let an old read unlock the second press's pending flag.
    expect(bar).toContain('const belongsHere = () => viewKind.current === \'fulltext\' && toggleGeneration.current === mine')
    expect(bar).toContain('if (belongsHere()) setStatusPending(false)')
    expect(bar.indexOf('const mine = ++toggleGeneration.current'))
      .toBeLessThan(bar.indexOf('const belongsHere ='))
  })

  it('a paper switch releases the citation copy busy state alongside its brothers', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const reset = viewer.slice(viewer.indexOf('useEffect(() => {\n    setPage(1)'), viewer.indexOf('if (!doc.localPdf) return'))
    expect(reset).toContain('setBusy(false)')
    expect(reset).toContain('setDownloadNeedsToken(false)')
    expect(reset).toContain('setImportingToken(false)')
    expect(reset).toContain('setCiteCopying(false)')
    const copy = viewer.slice(viewer.indexOf('const copyCiteItems'), viewer.indexOf('const citeLive'))
    expect(copy).toContain('citeCopyGate.current.release()')
    expect(copy).toContain('if (current()) setCiteCopying(false)')
  })

  it('the longest toolbar invoke releases its bar and its stop flag in every finally', () => {
    const app = readAppSource(read)
    const refresh = app.slice(app.indexOf('const refreshCitationCounts ='), app.indexOf('const stopCitationRefresh ='))
    const end = refresh.slice(refresh.indexOf('} finally {'))
    expect(end).toContain('citationRefreshActive.current = false')
    expect(end).toContain('setCitationRefreshRun(null)')
    expect(end).toContain('setCitationRefreshStopping(false)')
    expect(end).not.toContain('viewRef.current.still(from)')
    // Only the two visible answers above remain scoped to the view.
    expect(refresh.match(/!viewRef\.current\.still\(from\)/g) ?? []).toHaveLength(2)
  })

  it('one epoch covers both arms of the highlight gesture', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const onUp = viewer.slice(viewer.indexOf('const onUp = async'), viewer.indexOf('const onCancel ='))
    expect(onUp).toContain('const at = downloadScope.current.epoch()')
    expect(onUp).toContain('const id = doc.id')
    expect(onUp.indexOf('const at = downloadScope.current.epoch()'))
      .toBeLessThan(onUp.indexOf('commitHighlight('))
    expect(onUp).toContain('if (downloadScope.current.isCurrent(id, at)) setJustMade(made)')
    const failure = onUp.slice(onUp.indexOf('} catch (e) {'))
    expect(failure).toContain('if (downloadScope.current.isCurrent(id, at)) setMsg(friendlyError(e, t(\'高亮保存失败\'), t))')
    expect(failure).toContain('failureDetail(e)')

    const scope = createDocumentScope('A')
    const at = scope.epoch()
    scope.switchTo('B')
    expect(scope.isCurrent('A', at)).toBe(false)
    scope.switchTo('A')
    expect(scope.isCurrent('A', at)).toBe(false)
  })

  it('the write queue reports its rejection to the paper that queued it', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('    docId: string,')
    expect(hook).toContain('    report = true,')
    expect(hook).toContain('if (report && alive.current && docIdRef.current === docId) {')
    expect(hook).toContain('reportWriteFailure(e, docId, report, onError)')
    expect(hook).toContain('reportWriteFailure(e, docId)')
    expect(hook).toContain('if (alive.current && docIdRef.current === docId && !settled) o.onMsg(line)')
    expect(hook).toContain('if (alive.current && docIdRef.current === docId) o.onBusy(false)')
  })
})

describe('external numbers reach inline styles and sentences through one domain', () => {
  it('the card style keeps the exact old object for measured rows', () => {
    for (const [size, start] of [[76, 0], [76, 228], [102.4, 3072], [30, -8]] as const) {
      expect(resultCardStyle(size, start)).toEqual({
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: size,
        transform: `translateY(${start}px)`
      })
    }
    expect(MAX_RESULT_CARD_CSS_PX).toBe(1_000_000)
  })

  it('never writes NaNpx, Infinitypx or an astronomical row into inline style', () => {
    for (const bad of [NaN, Infinity, -Infinity, 1e308, MAX_RESULT_CARD_CSS_PX + 1]) {
      const style = resultCardStyle(bad, bad)
      expect(String(style.height)).not.toContain('NaN')
      expect(String(style.height)).not.toContain('Infinity')
      expect(String(style.transform)).not.toContain('NaN')
      expect(String(style.transform)).not.toContain('Infinity')
      expect(style.height).toBe(0)
      expect(style.transform).toBe('translateY(0px)')
    }
    expect(resultCardStyle(-10, 12).height).toBe(0)
    expect(resultCardStyle(MAX_RESULT_CARD_CSS_PX, -MAX_RESULT_CARD_CSS_PX))
      .toMatchObject({ height: MAX_RESULT_CARD_CSS_PX })
  })

  it('the same module keeps the drag payload identity rule', () => {
    const multi = ['a', 'b']
    expect(dragIdsForRow('a', true, multi)).toBe(multi)
    expect(read('src/components/SearchResults.tsx')).toContain('style={resultCardStyle(size, start)}')
  })

  it('the budget phrase describes the number the builder actually used', () => {
    expect(budgetWords(3, zh)).toContain('前 3 页')
    expect(budgetWords(0, zh)).toBe(budgetWords(clampFullTextPages(0), zh))
    for (const bad of [NaN, Infinity, -Infinity, 1e308, 0, 60.9]) {
      const phrase = budgetWords(bad, zh)
      expect(phrase).toBe(budgetWords(clampFullTextPages(bad), zh))
      expect(phrase).not.toContain('NaN')
      expect(phrase).not.toContain('Infinity')
    }
    expect(budgetWords(NaN, zh)).toBe('全文')
    expect(budgetWords(-Infinity, zh)).toContain('前 1 页')
    expect(budgetWords(60, zh)).toContain(`前 ${FULL_TEXT_MAX_PAGES} 页`)
  })

  it('the clipped head stat never prints a broken counter', () => {
    const broken = status({ indexed: NaN, total: Infinity, pages: 1e308 })
    const line = fullTextIndexStat(broken, zh)
    expect(line).not.toContain('NaN')
    expect(line).not.toContain('Infinity')
    expect(line).not.toContain('undefined')
    expect(line).toContain('0 / 0')
    expect(fullTextIndexStat(status({ indexed: 7, total: 30, pages: 3 }), en))
      .toBe('Indexed 7 / 30 papers · first 3 pages per paper')
  })

  it('ordinary statuses keep the same three sentences and the shared memo', () => {
    const lines = fullTextStatusLines(status({ indexed: 7, total: 30, pages: 3 }), zh)
    expect(lines.everyPage).toBe(false)
    expect(lines.indexStat).toContain('7 / 30')
    expect(lines.budgetReason).toContain('前 3 页')
    expect(lines.indexReason).toContain('建索引会读一遍本地 PDF 的正文')
    expect(read('src/components/FullTextView.tsx'))
      .toContain('const statusLines = useMemo(() => fullTextStatusLines(status, t), [status, t])')
  })
})

describe('the release gate is bounded', () => {
  it('the signature gate gives every OS call a ceiling', () => {
    const script = read('scripts/signcheck.mjs')
    expect(script).toContain('const OS_CALL_TIMEOUT_MS = 120_000')
    expect(script.match(/timeout: OS_CALL_TIMEOUT_MS/g) ?? []).toHaveLength(3)
    expect(read('scripts/verify-release-tag.mjs')).toContain('timeout: 30000')
    expect(script).toContain("import { execFileSync, spawnSync } from 'node:child_process'")
  })
})
