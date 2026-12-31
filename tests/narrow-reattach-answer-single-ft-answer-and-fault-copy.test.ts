/**
 * This round's surfaces: the reattach answer stops carrying a whole library,
 * the background index-add chain stops answering twice, and four pane fault
 * banners finally let the reader take the diagnostic away with one press.
 *
 * The two new pure rules are checked value by value against the expressions
 * they replaced. The rest are source-level wiring guards for the narrow IPC
 * contract, the accessible keys, the destructive-button language and the
 * live-region half of the same change.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { reattachAnswerRows, reattachAnswerRowsFor } from '../shared/reattachAnswerPlan'
import { FT_ADDED_BUILD_MIN_TOTAL, ftAddedAnswer } from '../shared/ftAddedAnswer'
import { reattachChanges, reattachProjection } from '../shared/reattachPlan'
import { applyReattachAnswer } from '../src/lib/reattachAnswer'
import { ftProgressShouldPublish } from '../src/lib/ftProgressPush'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import type { Doc, FtStatus } from '../shared/types'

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
const rule = (css: string, selector: string): string =>
  css.slice(css.indexOf(selector)).split('}')[0]!

const doc = (id: string, localPdf?: string, extra: Partial<Doc> = {}): Doc =>
  ({ id, title: `Paper ${id}`, localPdf, ...extra }) as Doc

const status = (done: number): FtStatus => ({
  indexed: 3,
  total: 8,
  building: false,
  done,
  pages: 3,
  bytes: 2048,
  skipped: []
})

describe('the reattach answer is the change, not the library', () => {
  it('is empty for an unchanged re-match', () => {
    expect(reattachAnswerRows(new Map())).toEqual([])
    expect(reattachAnswerRowsFor([doc('a', 'a.pdf'), doc('b')], [
      { id: 'a', localPdf: 'a.pdf' },
      { id: 'b', localPdf: undefined }
    ])).toEqual([])
  })

  it('keeps a cleared attachment as a real undefined value in row order', () => {
    const changes = new Map<string, string | undefined>([
      ['b', undefined],
      ['a', 'new-a.pdf']
    ])
    expect(reattachAnswerRows(changes)).toEqual([
      { id: 'b', localPdf: undefined },
      { id: 'a', localPdf: 'new-a.pdf' }
    ])
    expect('localPdf' in reattachAnswerRows(changes)[0]!).toBe(true)
  })

  it('answers with exactly the cells the queue wrote', () => {
    const docs = [doc('a', 'old-a.pdf'), doc('b'), doc('c', 'c.pdf')]
    const matched = reattachProjection(docs)
    matched[0]!.localPdf = undefined
    matched[1]!.localPdf = 'b.pdf'
    matched[2]!.localPdf = 'c.pdf'
    expect(reattachAnswerRowsFor(docs, matched)).toEqual([
      { id: 'a', localPdf: undefined },
      { id: 'b', localPdf: 'b.pdf' }
    ])
    expect(reattachAnswerRowsFor(docs, matched)).toEqual(
      reattachAnswerRows(reattachChanges(docs, matched))
    )
  })

  it('skips a mismatched id rather than writing onto an unrelated row', () => {
    const docs = [doc('a'), doc('b')]
    const matched = reattachProjection(docs)
    matched[1]!.id = 'other'
    matched[1]!.localPdf = 'b.pdf'
    expect(reattachAnswerRowsFor(docs, matched)).toEqual([])
  })

  it('merges exactly like the old whole-table answer', () => {
    const docs = [doc('a', 'old-a.pdf'), doc('b'), doc('c', 'c.pdf')]
    const current = [doc('a', 'old-a.pdf'), doc('b'), doc('c', 'c.pdf')]
    const matched = reattachProjection(docs)
    matched[0]!.localPdf = undefined
    matched[1]!.localPdf = 'b.pdf'
    matched[2]!.localPdf = 'c.pdf'
    const narrow = reattachAnswerRowsFor(docs, matched)
    const whole = docs.map((d, i) => doc(d.id, matched[i]!.localPdf))
    expect(applyReattachAnswer(current, narrow)).toEqual(applyReattachAnswer(current, whole))
    expect(applyReattachAnswer(current, narrow).map((d) => d.localPdf)).toEqual([
      undefined, 'b.pdf', 'c.pdf'
    ])
  })

  it('keeps a download that landed while the narrow answer was in flight', () => {
    const docs = [doc('a', 'a.pdf'), doc('b')]
    const current = [doc('a', 'a.pdf'), doc('b', 'just-downloaded.pdf')]
    const matched = reattachProjection(docs)
    matched[0]!.localPdf = 'a.pdf'
    const narrow = reattachAnswerRowsFor(docs, matched)
    expect(narrow).toEqual([])
    expect(applyReattachAnswer(current, narrow)).toBe(current)
    // The old whole-table answer would have clobbered the new attachment.
    expect(applyReattachAnswer(current, docs)[1]!.localPdf).toBeUndefined()
  })

  it('hands back the same array when no answered cell differs', () => {
    const current = [doc('a', 'a.pdf'), doc('b')]
    expect(applyReattachAnswer(current, [{ id: 'a', localPdf: 'a.pdf' }])).toBe(current)
    expect(applyReattachAnswer(current, [])).toBe(current)
  })

  it('is wired at the only door and declares the narrow contract', () => {
    const files = read('electron/main/ipc/files.ts')
    const reattach = files.slice(files.indexOf("ipcMain.handle('pdf:reattach'"))
    expect(reattach).toContain('let rows: ReattachAnswerRow[] = []')
    expect(reattach).toContain('const changes = reattachChanges(lib.docs, projection)')
    expect(reattach).toContain('rows = reattachAnswerRows(changes)')
    expect(reattach).not.toContain('rows = lib.docs')
    expect(read('src/global.d.ts')).toContain('reattachPdfs: () => Promise<ReattachAnswerRow[] | { error: string }>')
    expect(read('electron/preload/index.ts')).toContain('as Promise<ReattachAnswerRow[] | { error: string }>')
    expect(read('src/lib/reattachAnswer.ts')).toContain('proposed: readonly ReattachAnswerRow[]')
    expect(read('src/lib/hooks/useLibraryPreferences.ts')).toContain('const docs = applyReattachAnswer(l.docs, reattached)')
  })
})

describe('one status answer for the background index-add chain', () => {
  it('publishes the very object the sender accepts', () => {
    const s = status(4)
    const answer = ftAddedAnswer(s, 2, true)
    expect(answer.publish).toBe(s)
    expect(answer.shouldBuild).toBe(true)
  })

  it('uses the same threshold as the old inline expression', () => {
    expect(FT_ADDED_BUILD_MIN_TOTAL).toBe(2)
    for (const total of [0, 1, 2, 3, 40]) {
      for (const wasVoid of [true, false]) {
        expect(ftAddedAnswer(status(0), total, wasVoid).shouldBuild)
          .toBe(wasVoid && total > 1)
      }
    }
  })

  it('does not change what the receiving publisher would allow', () => {
    const first = status(0)
    const second = status(1)
    const single = ftAddedAnswer(second, 8, true).publish
    expect(ftProgressShouldPublish(first, single)).toBe(
      ftProgressShouldPublish(first, status(1))
    )
    // An idle status retires the bar; accepting the same object rather than
    // an equal copy does not change that terminal decision.
    expect(ftProgressShouldPublish(single, single)).toBe(
      ftProgressShouldPublish(second, status(1))
    )
  })

  it('computes the status once at the door', () => {
    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain("import { ftAddedAnswer } from '../../shared/ftAddedAnswer'")
    expect(ftops).toContain('const answer = ftAddedAnswer(await statusAnswerAsync(current), localPdfTotal(current), wasVoid)')
    expect((ftops.match(/statusAnswerAsync\(current\)/g) ?? [])).toHaveLength(1)
    expect(ftops).toContain('ftProgressSender.accept(answer.publish)')
    expect(ftops).toContain("getWin()?.webContents.send('ft:progress', answer.publish)")
    expect(ftops).toContain('if (answer.shouldBuild) await startBuildAsync()')
    expect(read('electron/main/smoke.ts')).toContain("safeSend(() => getWin()?.webContents.send('ft:progress'")
  })
})

describe('four fault banners let the reader carry the diagnostic', () => {
  const banners: [string, string][] = [
    ['src/components/FullTextView.tsx', 'value={failureDetailText || failureText}'],
    ['src/components/RefsView.tsx', 'value={errorDetail || error}'],
    ['src/components/DupesView.tsx', 'value={mergeError.detail || mergeError.text}'],
    ['src/components/AddByIdView.tsx', 'value={f.error}']
  ]

  it('each banner shares the same copy press, label and failure line', () => {
    for (const [file, value] of banners) {
      const src = read(file)
      expect(src).toContain(value)
      expect(src).toContain('failure="复制失败"')
      expect(src).toContain('label="复制这条提示"')
      expect(src).toContain('onErr={onErr}')
    }
  })

  it('the three panes get their failure surface from App', () => {
    const app = readAppSource(read)
    for (const pane of ['<FullTextView', '<DupesView', '<RefsView']) {
      const block = app.slice(app.indexOf(pane))
      expect(block.slice(0, block.indexOf('/>'))).toContain('onErr={setErr}')
    }
    expect(read('src/components/AddByIdView.tsx')).toContain('onErr={setMsg}')
    expect(read('src/lib/i18n.ts')).toContain("'复制这条提示': 'Copy this message'")
  })

  it('the copy press keeps its width in a references fault row', () => {
    expect(rule(read('src/styles/results.css'), '.refs-error .copy-value'))
      .toContain('flex: 0 0 auto;')
  })

  it('the destructive index actions use the shared danger language', () => {
    const ft = read('src/components/FullTextView.tsx')
    // Two destructive head buttons and the existing 停止 action.
    expect((ft.match(/className="danger pane-head-btn"/g) ?? [])).toHaveLength(3)
    expect(read('src/styles/tree-actions.css')).toContain('button.danger {')
  })
})

describe('the last machine-readable keys and announced result states', () => {
  it('names the activation keys the hit rows really answer', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.activation).toBe('Enter Space')
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const src = read(file)
      expect((src.match(/aria-keyshortcuts=\{d \? SHORTCUT_ACCESSIBLE_KEYS\.activation : undefined\}/g) ?? []))
        .toHaveLength(2)
      expect(src).toContain('isActivationKey(e)')
    }
  })

  it('the single-line dialog submit declares its key', () => {
    expect(read('src/components/AskDialog.tsx'))
      .toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}')
    expect(SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit).toBe('Enter')
  })

  it('a zero-hit result is an announced terminal state', () => {
    const announced = (file: string, sentence: string) => {
      const src = read(file)
      const at = src.indexOf(sentence)
      expect(at).toBeGreaterThan(-1)
      expect(src.slice(src.lastIndexOf('<div', at), at)).toContain('role="status"')
    }
    announced('src/components/FullTextView.tsx', "t('正文里没找到")
    announced('src/components/RefsView.tsx', "t('参考文献里没找到")
    // The searching state's exact live-region guard is left untouched.
    expect(read('tests/chrome-feedback.test.ts')).toContain('正在查找…')
  })
})
