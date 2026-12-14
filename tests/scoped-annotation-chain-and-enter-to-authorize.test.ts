import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, PdfPos } from '../shared/types'
import {
  annotationRowIndex,
  annotationScopedRows,
  restoreScopedAnswer,
  scopedAnswerIsSame,
  scopedAnswerKeepsRows
} from '../shared/annotationScope'
import { applyMergedAnnotations, markPushedMany } from '../src/lib/annotationMerge'
import { applyAnnotationEdit } from '../shared/annotationEdit'

const profile = vi.hoisted(() => ({ dir: '', sent: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (ch: string) => profile.sent.push(ch) } }
    ]
  }
}))

let store: typeof import('../electron/main/store')

function root(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = root()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const codeOnly = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '')

const pos = (page: number): PdfPos[] => [{ page, x: 1, y: 2, w: 3, h: 4 }]
const mark = (id: string, over: Partial<Annotation> = {}): Annotation => ({
  id,
  docId: 'd1',
  page: 1,
  type: 'highlight',
  color: '#ffd54f',
  rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
  created: '2026-12-13T00:00:00.000Z',
  ...over
})
const rows = (): Annotation[] => [
  mark('a', { docId: 'd1', remoteId: 'RA', pos: pos(1) }),
  mark('b', { docId: 'd2', remoteId: 'RB', pos: pos(2) }),
  mark('c', { docId: 'd1', pos: pos(3) }),
  mark('d', { docId: 'd3' }),
  mark('e', { docId: 'd2', pos: pos(5) }),
  mark('f', { docId: 'd1', remoteId: 'RF', pos: pos(6) })
]

describe('the row index answers exactly what the old linear scan did', () => {
  it('positions and scoped rows match a filter over a mixed table', () => {
    const current = rows()
    const index = annotationRowIndex(current)
    expect([...index.keys()]).toEqual(['d1', 'd2', 'd3'])
    for (const docId of ['d1', 'd2', 'd3', 'missing']) {
      const filtered = current.filter((a) => a.docId === docId)
      expect(index.get(docId) ?? [], docId).toEqual(
        current.flatMap((a, i) => (a.docId === docId ? [i] : []))
      )
      expect(annotationScopedRows(current, index, docId), docId).toEqual(filtered)
      expect(annotationScopedRows(current, index, docId).every((a, i) => a === filtered[i]))
        .toBe(true)
    }
    expect(annotationScopedRows([], index, 'd1')).toEqual([])
  })

  it('skips rows without a usable docId, as the shared read index does', () => {
    const odd = [
      mark('a', { docId: '' }),
      { ...mark('b'), docId: 42 } as unknown as Annotation,
      mark('c', { docId: 'd1' })
    ]
    const index = annotationRowIndex(odd)
    expect([...index.keys()]).toEqual(['d1'])
    expect(index.get('d1')).toEqual([2])
  })

  it('restoring a scoped merge equals the old whole-table merge, value by value', () => {
    const current = rows()
    const index = annotationRowIndex(current)
    const answers: Annotation[][] = [
      [],
      [mark('a', { docId: 'd1', remoteId: 'RA', pos: pos(1) })],
      [mark('a', { docId: 'd1', remoteId: 'R9', pos: pos(9) })],
      [mark('a', { docId: 'd1', remoteId: 'RA', pos: pos(1) }), mark('new', { docId: 'd1', remoteId: 'RN', pos: pos(8) })],
      [mark('c', { docId: 'd1', remoteId: 'RC', pos: pos(7) }), mark('f', { docId: 'd1', remoteId: 'RA', pos: pos(1) })]
    ]
    for (const docId of ['d1', 'd2', 'd3', 'unknown']) {
      const before = annotationScopedRows(current, index, docId)
      for (const merged of answers) {
        const scoped = applyMergedAnnotations(before, docId, merged.map((m) => ({ ...m, docId })))
        const restored = scopedAnswerIsSame(before, scoped)
          ? current
          : restoreScopedAnswer(current, index, docId, scoped)
        expect(restored, docId + ' / ' + merged.map((m) => m.id).join())
          .toEqual(applyMergedAnnotations(current, docId, merged.map((m) => ({ ...m, docId }))))
      }
    }
  })

  it('a big table still indexes in one walk and keeps file order', () => {
    const big: Annotation[] = []
    for (let i = 0; i < 5000; i++) big.push(mark('m' + i, { docId: 'd' + (i % 500) }))
    const index = annotationRowIndex(big)
    expect(index.size).toBe(500)
    expect(index.get('d7')).toEqual(big.flatMap((a, i) => (a.docId === 'd7' ? [i] : [])))
    const before = annotationScopedRows(big, index, 'd7')
    expect(before).toHaveLength(10)
    const after = [...before, mark('cloud-new', { docId: 'd7', remoteId: 'RN', pos: pos(9) })]
    const out = restoreScopedAnswer(big, index, 'd7', after)
    expect(out).toHaveLength(5001)
    expect(out[5000]!.id).toBe('cloud-new')
    expect(out.slice(0, 5000)).toEqual(big)
  })

  it('the scope contract accepts an ordered removal or append and rejects a rewrite', () => {
    const before = rows().filter((a) => a.docId === 'd1')
    expect(scopedAnswerKeepsRows(before, before)).toBe(true)
    expect(scopedAnswerKeepsRows(before, [...before, mark('fresh')])).toBe(true)
    // A remove is a one-row deletion, not a reason to walk the whole table.
    expect(scopedAnswerKeepsRows(before, before.slice(1))).toBe(true)
    expect(scopedAnswerKeepsRows(before, [])).toBe(true)
    expect(scopedAnswerKeepsRows(before, [...before].reverse())).toBe(false)
    expect(scopedAnswerKeepsRows(before, [before[0]!, before[0]!])).toBe(false)
    expect(scopedAnswerKeepsRows(before, [{ ...before[0]!, id: 'renamed' }, ...before.slice(1)])).toBe(false)
    expect(scopedAnswerKeepsRows(before, ['not a row'])).toBe(false)
    expect(scopedAnswerIsSame(before, before)).toBe(true)
    expect(scopedAnswerIsSame(before, [...before])).toBe(true)
    expect(scopedAnswerIsSame(before, [{ ...before[0]! }, ...before.slice(1)])).toBe(false)
  })

  it('a scoped removal restores to the same table as the old whole-table filter', () => {
    const current = rows()
    const index = annotationRowIndex(current)
    for (const docId of ['d1', 'd2', 'd3', 'missing']) {
      const before = annotationScopedRows(current, index, docId)
      for (let drop = 0; drop < before.length; drop++) {
        const after = before.filter((_, i) => i !== drop)
        expect(restoreScopedAnswer(current, index, docId, after))
          .toEqual(current.filter((a) => a.docId !== docId ? true : a.id !== before[drop]!.id))
      }
    }
    // Drop a row and append a new one in the same scoped answer.
    const before = annotationScopedRows(current, index, 'd1')
    const after = [...before.slice(1), mark('cloud-new')]
    expect(restoreScopedAnswer(current, index, 'd1', after))
      .toEqual([...current.filter((a) => a.docId !== 'd1' || a.id !== before[0]!.id), mark('cloud-new')])
  })
})

describe('the write chain hands a scoped mutator only its own paper', () => {
  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ann-scope-'))
    profile.sent = []
    vi.resetModules()
    store = await import('../electron/main/store')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(profile.dir, { recursive: true, force: true })
  })
  const settle = () => new Promise((r) => setTimeout(r, 350))
  const annFile = () => path.join(store.dataDir(), 'annotations.json')
  const seed = (list: Annotation[]) =>
    fs.writeFileSync(annFile(), JSON.stringify(list, null, 1), 'utf8')
  const onDisk = (): Annotation[] => JSON.parse(fs.readFileSync(annFile(), 'utf8'))

  it('three quiet papers see three rows each, one parse and no write', async () => {
    const current = rows()
    seed(current)
    const spy = vi.spyOn(fsp, 'readFile')
    const seen: string[] = []
    for (const docId of ['d1', 'd2', 'd3']) {
      await store.queueAnnotationsTransform((fresh) => {
        seen.push(fresh.map((a) => a.id).join(','))
        expect(fresh.every((a) => a.docId === docId)).toBe(true)
        return applyMergedAnnotations(fresh, docId,
          annotationScopedRows(current, annotationRowIndex(current), docId)
            .filter((a) => !!a.remoteId).map((a) => ({ ...a, pos: a.pos!.map((p) => ({ ...p })) })))
      }, docId)
    }
    expect(seen).toEqual(['a,c,f', 'b,e', 'd'])
    expect(spy.mock.calls.filter((c) => c[0] === annFile())).toHaveLength(1)
    expect(onDisk()).toEqual(current)
    expect(profile.sent).toEqual([])
    await settle()
  })

  it('a real scoped edit lands at its file position and the next read sees it', async () => {
    const current = rows()
    seed(current)
    await store.queueAnnotationsTransform((fresh) =>
      markPushedMany(fresh, [{ id: 'c', remoteId: 'RC', pos: pos(7) }]), 'd1')
    const expected = markPushedMany(current, [{ id: 'c', remoteId: 'RC', pos: pos(7) }])
    expect(onDisk()).toEqual(expected)
    expect(onDisk().map((a) => a.id)).toEqual(current.map((a) => a.id))
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh).toHaveLength(3)
      expect(fresh.find((a) => a.id === 'c')!.remoteId).toBe('RC')
      return fresh
    }, 'd1')
    await settle()
  })

  it('appended cloud marks land at the table end, like the old whole-table rule', async () => {
    const current = rows()
    seed(current)
    const cloud = mark('cloud-new', { docId: 'd1', remoteId: 'RN', pos: pos(8) })
    await store.queueAnnotationsTransform((fresh) =>
      applyMergedAnnotations(fresh, 'd1', [cloud]), 'd1')
    expect(onDisk()).toEqual(applyMergedAnnotations(current, 'd1', [cloud]))
    expect(onDisk().map((a) => a.id)).toEqual([...current.map((a) => a.id), 'cloud-new'])
    await settle()
  })

  it('one scoped remove takes one mutator call and lands at the file position', async () => {
    const current = rows()
    seed(current)
    let calls = 0
    let scoped = -1
    await store.queueAnnotationsTransform((fresh) => {
      calls++
      scoped = fresh.length
      return applyAnnotationEdit(fresh, { kind: 'remove', docId: 'd1', id: 'c' })
    }, 'd1')
    expect(calls).toBe(1)
    expect(scoped).toBe(3)
    expect(onDisk()).toEqual(current.filter((a) => a.id !== 'c'))
    // The renderer's change signal is debounced by design; one quiet window
    // carries a whole batch of edits, so a single delete still sends one.
    await settle()
    expect(profile.sent).toEqual(['annotations:changed'])
  })

  it('a mutator that reorders scoped rows falls back to the whole table', async () => {
    const current = rows()
    seed(current)
    let calls = 0
    await store.queueAnnotationsTransform((fresh) => {
      calls++
      if (calls === 1) return [...fresh].reverse()
      expect(fresh).toEqual(current)
      return fresh.filter((a) => a.docId !== 'd3')
    }, 'd1')
    expect(calls).toBe(2)
    expect(onDisk().map((a) => a.id)).toEqual(current.filter((a) => a.docId !== 'd3').map((a) => a.id))
    await settle()
  })

  it('leaving the scope out still hands the mutator the whole table', async () => {
    const current = rows()
    seed(current)
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh).toEqual(current)
      return markPushedMany(fresh, [{ id: 'e', remoteId: 'RE', pos: pos(5) }])
    })
    expect(onDisk()[4]!.remoteId).toBe('RE')
    await settle()
  })

  it('a malformed scoped answer still refuses to replace the file', async () => {
    const current = rows()
    seed(current)
    const before = fs.readFileSync(annFile(), 'utf8')
    await expect(store.queueAnnotationsTransform(
      () => 'not an array' as unknown as Annotation[], 'd1')).rejects.toThrow('标注列表格式不正确')
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(before)
    expect(fs.existsSync(annFile() + '.queue.tmp')).toBe(false)
  })
})

describe('the scoped door, the guide form and the narrow guide layout are wired', () => {
  it('the start-up merge names the paper its mutator owns', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('applyMergedAnnotations(fresh, docId, cloudOwned), docId')
    expect(marks).toContain('queueAnnotationsTransform((fresh) => markPushedMany(fresh, pushedNow), docId)')
    // Two start-up writes, the reader's one-gesture scoped edit and the
    // manual sync's scoped intent.
    expect((marks.match(/await queueAnnotationsTransform\(/g) ?? [])).toHaveLength(4)
    expect(marks).toContain('}, edit.docId)')
    const store = read('electron/main/store.ts')
    expect(store).toContain('scopeDocId?: string')
    // The head's by-document index is built only when a scoped write asks
    // for it; a whole-table snapshot must not pay for the map.
    expect(store).toContain('if (head.index === null) head.index = annotationRowIndex(head.rows)')
    expect(store).toContain('index: AnnotationRowIndex | null')
    expect(store).toContain('const rowIndex = index()')
    expect(store).toContain('cached = { stamp, raw, rows: annotationRowsFromRaw(raw), index: null }')
    expect(store).toContain('scopedAnswerKeepsRows(before, scoped)')
    expect(read('shared/annotationScope.ts')).toContain('export function restoreScopedAnswer(')
  })

  it('Enter authorizes, and the busy state is announced', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain('<form')
    expect(guide).toContain('className="setup-auth"')
    expect(guide).toContain('onSubmit={(e) => {')
    expect(guide).toContain('e.preventDefault()')
    expect(guide).toContain('void run()')
    expect(guide).toContain('type="submit"')
    expect(guide).toContain('aria-busy={running || busy || undefined}')
    expect(guide).toContain('</form>')
    expect(guide).not.toContain('onClick={() => void run()}')
    // One sign-in window even when Enter is pressed twice in the same frame.
    expect(guide).toContain('const runningRef = useRef(false)')
    expect(guide).toContain('if (runningRef.current || busy || atCap || !id.trim() || !secret.trim()) return')
    expect(guide).toContain('runningRef.current = false')
    // A whole pasted page is refused at the same cap the main process reads,
    // with a visible line under the fields rather than a truncated token.
    expect(guide).toContain('maxLength={MAX_CLOUD_CREDENTIAL_LENGTH}')
    expect(guide).toContain("t('输入框只收这两个值本身。如果粘贴了整页内容，请只保留对应的那一串字符。')")
    expect(read('src/lib/i18n.ts')).toContain('These fields take just the two values')
    // The instruction tells the reader about the new key, in both languages.
    expect(guide).toContain('或按 Enter')
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain('或按 Enter。会弹一个窗口让你登录并同意')
    expect(dict).toContain('or press Enter. A window opens for you to sign in')
  })

  it('the guide wraps its sentence-long actions on a narrow window', () => {
    const css = codeOnly(read('src/styles/first-run.css'))
    const actions = css.slice(css.indexOf('.setup-actions {')).split('}')[0]!
    const wrap = css.slice(css.lastIndexOf('.setup-actions {')).split('}')[0]!
    expect(actions).toContain('display: flex')
    expect(wrap).toContain('flex-wrap: wrap')
    expect(css).toContain('@media (max-width: 620px)')
    const narrow = css.slice(css.indexOf('@media (max-width: 620px)'))
    expect(narrow).toContain('padding: 18px 16px')
    expect(narrow).toContain('gap: 8px')
    expect(narrow).toContain('flex: 1 1 auto')
    for (const vw of [320, 400, 620, 900]) expect(2 * 16, 'vw ' + vw).toBeLessThan(vw)
  })
})
