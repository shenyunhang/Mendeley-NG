/**
 * Three surfaces from the same review pass: the two hit panes can now bail
 * out of unrelated renders, the chrome strips no longer take the whole tree
 * down when one of them throws, and an undo of many papers goes through the
 * bounded pool with an honest answer instead of a silent serial loop.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator } from '../src/lib/i18n'
import { CHROME_BOUNDARY_SCOPES, paneScope, shouldRetryPane } from '../src/lib/paneRecovery'
import {
  RESTORE_PROGRESS,
  ROLLBACK_CLEAN,
  ROLLBACK_FAILED_LINE,
  ROLLBACK_PARTIAL,
  ROLLBACK_REASON_LINE,
  rollbackFailedVars,
  rollbackSummary
} from '../src/lib/rollbackBatch'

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

const PANE_DELEGATES = [
  'onFtRetry', 'onFtRetryStatus', 'onFtClose', 'onFtBuild', 'onFtClear',
  'onFtCancel', 'onFtOpenSettings', 'onRefsRetry', 'onRefsCancel',
  'onRefsBuild', 'onRefsClose', 'onOpen'
]

describe('the two hit panes only render when their own answer changes', () => {
  it('both panes and their shared snippet are memoised', () => {
    expect(read('src/components/FullTextView.tsx'))
      .toContain('export default memo(function FullTextView(')
    expect(read('src/components/RefsView.tsx'))
      .toContain('export default memo(function RefsView(')
    expect(read('src/components/HitSnippet.tsx'))
      .toContain('export default memo(function HitSnippet(')
  })

  it('one live object and one fixed delegate set back both panes', () => {
    const app = read('src/lib/hooks/usePaneActions.ts')
    expect(app).toContain('const paneLive = useRef({')
    expect(app).toContain('paneLive.current = {')
    expect(app).toContain('const paneDelegates = useRef<')
    expect(app).toContain('const panes = paneDelegates.current ??= {')
    for (const name of PANE_DELEGATES) {
      expect(app, name).toContain(`${name}: (`)
    }
    for (const name of ['retrySearch', 'readFtStatus', 'cancelIndex', 'leaveView', 'openPaper', 'retryRefs', 'buildRefs']) {
      expect(app, name).toContain(`paneLive.current.${name}`)
    }
    expect(app).toContain('live.buildIndex(rebuild)')
    expect(app).toContain('live.clearIndex()')
  })

  it('neither pane receives an inline arrow any more', () => {
    const app = readAppSource(read)
    const full = app.slice(app.indexOf('        <FullTextView\n'), app.indexOf('        />\n', app.indexOf('        <FullTextView\n')))
    const refs = app.slice(app.indexOf('        <RefsView\n'), app.indexOf('        />\n', app.indexOf('        <RefsView\n')))
    expect(full).toContain('onBuild={panes.onFtBuild}')
    expect(full).toContain('onOpen={panes.onOpen}')
    expect(refs).toContain('onClose={panes.onRefsClose}')
    expect(refs).toContain('onOpen={panes.onOpen}')
    for (const [label, block] of [['fulltext', full], ['references', refs]] as const) {
      expect(block, label).not.toContain('={() =>')
      expect(block, label).not.toContain('={(d, p) =>')
      expect(block, label).not.toContain('async (')
    }
  })

  it('the two destructive confirmations keep their exact wording', () => {
    const app = readAppSource(read)
    expect(app).toContain("title: '清空全文索引并从头重建？'")
    expect(app).toContain("title: '删除全文索引？'")
    expect(app).toContain("ok: '重建'")
    expect(app).toContain("ok: '删除索引'")
    expect(app).toContain("live.buildIndex(rebuild)")
    expect(app).toContain("live.clearIndex()")
    expect(app).not.toContain("setSetSec('全文检索')\n              setSettings(true)")
  })
})

describe('a broken chrome strip stays a strip', () => {
  it('scope keys are namespaced and an empty key stays a bare kind', () => {
    expect(CHROME_BOUNDARY_SCOPES).toEqual(['toolbar', 'status', 'dialogs'])
    expect(paneScope('toolbar')).toBe('toolbar')
    expect(paneScope('status', null)).toBe('status')
    expect(paneScope('dialogs', '')).toBe('dialogs')
    expect(paneScope('folders', 0)).toBe('folders:0')
    expect(paneScope('folders', 12)).toBe('folders:12')
    expect(paneScope('dialogs', '删除全文索引？')).toBe('dialogs:删除全文索引？')
    expect(shouldRetryPane('folders:12', 'folders:13', true)).toBe(true)
    expect(shouldRetryPane('toolbar', 'toolbar', true)).toBe(false)
  })

  it('the class boundary kept its rules and gained a compact card', () => {
    const src = read('src/components/PaneBoundary.tsx')
    expect(src).toContain('return paneFailed()')
    expect(src).toContain('shouldRetryPane(previous.scope, this.props.scope, this.state.failed)')
    expect(src).toContain('return this.props.children')
    expect(src).toContain('if (this.props.compact) return this.compactCard(t)')
    expect(src).toContain('<div className="pane-error compact" role="alert">')
    expect(src).toContain('this.props.onRetry?.()')
    expect(src).not.toContain('String(error)')
  })

  it('App names every boundary and clears pending dialogs on retry', () => {
    const app = readAppSource(read)
    expect(app).toContain('const [TOOLBAR_SCOPE, STATUS_SCOPE, DIALOG_SCOPE] = CHROME_BOUNDARY_SCOPES')
    expect(app).toContain('<PaneBoundary scope={TOOLBAR_SCOPE} compact>')
    expect(app).toContain('<PaneBoundary scope={STATUS_SCOPE} compact>')
    expect(app).toContain("scope={paneScope(DIALOG_SCOPE, ask?.title ?? confirm?.req.title ?? null)}")
    expect(app).toContain("scope={paneScope('folders', folders.length)}")
    expect(app).toContain('setAsk(null)')
    expect(app).toContain('if (confirm) confirmQueue.current.settle(false)')
    // A failed dialog still owns an await; the retry must settle it.
    const retry = app.slice(app.indexOf('        onRetry={() => {'), app.indexOf('      >', app.indexOf('        onRetry={() => {')))
    expect(retry).toContain('confirmQueue.current.settle(false)')
  })

  it('the compact card is one 8px row, not a full-height pane', () => {
    const css = read('src/styles/panes.css')
    const block = css.slice(css.indexOf('.pane-error.compact {'))
    expect(block).toContain('flex: 0 0 auto')
    expect(block).toContain('flex-direction: row')
    expect(block).toContain('flex-wrap: wrap')
    expect(block).toContain('gap: 8px 12px')
    expect(block).toContain('padding: 8px 12px')
    expect(block).toContain('text-align: left')
    expect(block).toContain('.pane-error.compact .pane-error-actions')
  })

  it('both languages have the compact wording, Chinese stays byte-for-byte', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(en('这一行没能显示。')).toBe('This strip could not be shown.')
    expect(en('文献库本身没有改动。可以重试这一行；如果反复出现，重新载入窗口即可。'))
      .toContain('Retry this strip')
    expect(en('重试')).toBe('Retry')
    for (const key of [
      '这一行没能显示。',
      '文献库本身没有改动。可以重试这一行；如果反复出现，重新载入窗口即可。'
    ]) {
      expect(zh(key)).toBe(key)
    }
  })
})

describe('an undo of many papers is a bounded batch with an answer', () => {
  it('the summary distinguishes a clean run from a partial one', () => {
    expect(rollbackSummary(0, 0)).toEqual({ clean: true, key: ROLLBACK_CLEAN, vars: { n: 0 } })
    expect(rollbackSummary(12, 0)).toEqual({ clean: true, key: ROLLBACK_CLEAN, vars: { n: 12 } })
    expect(rollbackSummary(9, 3)).toEqual({
      clean: false, key: ROLLBACK_PARTIAL, vars: { n: 9, m: 3 }
    })
    expect(rollbackSummary(0, 4)).toEqual({
      clean: false, key: ROLLBACK_PARTIAL, vars: { n: 0, m: 4 }
    })
    expect(rollbackFailedVars(9, 3)).toEqual({ n: 9, m: 3 })
    expect(RESTORE_PROGRESS).toBe('正在恢复文献')
    expect(ROLLBACK_REASON_LINE).toBe('{reason}，可到回收站里手动恢复。')
  })

  it('every new sentence is a dictionary key that interpolates', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(en(RESTORE_PROGRESS)).toBe('Restoring papers')
    expect(en(ROLLBACK_CLEAN, { n: 5 })).toBe('Restored 5 papers')
    expect(en(ROLLBACK_PARTIAL, { n: 5, m: 2 })).toBe('Restored 5 papers, 2 failed')
    expect(en(ROLLBACK_FAILED_LINE, { n: 5, m: 2 }))
      .toBe('Restoring did not work for 2 papers (the other 5 were restored):')
    expect(en(ROLLBACK_REASON_LINE, { reason: 'Network error' }))
      .toBe('Network error; you can restore it by hand from the trash.')
    for (const key of [RESTORE_PROGRESS, ROLLBACK_CLEAN, ROLLBACK_PARTIAL, ROLLBACK_FAILED_LINE]) {
      expect(zh(key)).toBe(key)
    }
  })

  it('both undo paths use the pool and its progress line', () => {
    const app = readAppSource(read)
    expect(app).toContain('const restoreDocs = async (list: Doc[]) =>')
    expect(app).toContain('const returning = list.filter((x) => goneIds.has(x.id))')
    expect(app).toContain('await restoreDocs(returning)')
    expect(app).toContain('}, returning.length)')
    expect(app).toContain('await restoreDocs(trashed)')
    expect(app).toContain('batchProgress(RESTORE_PROGRESS, done, total)')
    expect(app).toContain('reason ??= e')
    expect(app).toContain('rollbackSummary(ok, failed.length)')
    expect(app).toContain('rollbackFailedVars(ok, failed.length)')
    expect(app).not.toContain('await readmit(d)')
    expect(app).not.toContain('await readmit(o)')
  })

  it('the throwing half and the friendly single-paper half stay separate', () => {
    const app = read('src/lib/hooks/useRestoreActions.ts')
    expect(app).toContain('const readmitDoc = async (d: Doc, collect?: (id: string, back: Doc) => void): Promise<void> =>')
    expect(app).toContain('const back = await cloudActionAnswer(window.api.restoreDoc(d.id), IPC_CLOUD_ACTION_TIMEOUT_MS)')
    expect(app).toContain('const readmit = async (d: Doc) =>')
    expect(app).toContain('await readmitDoc(d)')
    // The batch path collects answers instead of committing the whole
    // library once per cloud round trip.
    expect(app).toContain('const pendingRestores = new Map<string, Doc>()')
    expect(app).toContain('if (shouldFlushRestores(pendingRestores.size, RESTORE_FLUSH_EVERY)) flushRestores()')
    expect(app).toContain('} finally {')
    expect(app).toContain('flushRestores()')
    expect(app).toContain('applyRestoredDocs(l.docs, batch)')
    expect(app).toContain('translator(ROLLBACK_REASON_LINE, {')
    expect(app).toContain('friendlyError(e, translator(\'撤销删除失败\'), translator)')
  })

  it('the pure module is in the Node typecheck whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/rollbackBatch.ts"')
  })

  it('the smoke duration census knows about the new call sites', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('BATCH_CLEAN_MESSAGE_VISIBLE_MS: 5')
    expect(smoke).toContain('BATCH_FAILED_MESSAGE_VISIBLE_MS: 6')
    // 原先每个常量仅导入一次；分域后分开核对导入数与实际使用数。
    const app = readAppSource(read)
    const bodies = app.replace(/import [^']+ from '[^']+'/g, '')
    expect(app.match(/BATCH_CLEAN_MESSAGE_VISIBLE_MS/g)).toHaveLength(8)
    expect(bodies.match(/BATCH_CLEAN_MESSAGE_VISIBLE_MS/g)).toHaveLength(4)
    expect(app.match(/BATCH_FAILED_MESSAGE_VISIBLE_MS/g)).toHaveLength(10)
    expect(bodies.match(/BATCH_FAILED_MESSAGE_VISIBLE_MS/g)).toHaveLength(5)
  })
})
