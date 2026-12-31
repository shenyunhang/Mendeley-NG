import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, PdfPos } from '../shared/types'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import { applyMergedAnnotations, markPushedMany } from '../src/lib/annotationMerge'
import { SKIP_JSON_WRITE, queueJsonTransform } from '../shared/jsonWriteQueue'
import {
  createStartupMarksBudget,
  STARTUP_MARKS_DEADLINE_SUBJECT,
  STARTUP_MARKS_TABLE_SUBJECT
} from '../shared/startupMarksBudget'
import { skipSubject } from '../src/lib/annotationSyncSkips'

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

const pos = (page: number, x = 1): PdfPos[] => [{ page, x, y: 2, w: 3, h: 4 }]
const mark = (id: string, over: Partial<Annotation> = {}): Annotation => ({
  id,
  docId: 'paper',
  page: 1,
  type: 'highlight',
  color: '#ffd54f',
  rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
  created: '2026-12-10T00:00:00.000Z',
  ...over
})

/** The old rule, copied out of annotationMerge.ts before the index. The
 *  parity cases below prove the detector can still see the shape it replaced. */
function oldApply(
  current: Annotation[],
  docId: string,
  merged: Annotation[]
): Annotation[] {
  const mine = current.filter((a) => a.docId === docId)
  const byId = new Map(mine.map((a) => [a.id, a] as const))
  const out = mine.map((a) => {
    const m = merged.find((x) => x.id === a.id)
    return m ? { ...a, remoteId: m.remoteId, pos: m.pos ?? a.pos } : a
  })
  for (const m of merged) if (!byId.has(m.id)) out.push(m)
  return [...current.filter((a) => a.docId !== docId), ...out]
}

describe('a whole-table write is decided by values, not by fresh objects', () => {
  const cases: { name: string; before: unknown[]; next: unknown[] }[] = [
    { name: 'same reference', before: [], next: [] },
    { name: 'cloned identical rows', before: [mark('a')], next: [{ ...mark('a') }] },
    {
      name: 'cloned nested coordinates',
      before: [mark('a', { pos: pos(3) })],
      next: [mark('a', { pos: pos(3) })]
    },
    {
      name: 'same rows in a different order',
      before: [mark('a'), mark('b')],
      next: [mark('b'), mark('a')]
    },
    { name: 'one more row', before: [mark('a')], next: [mark('a'), mark('b')] },
    { name: 'one fewer row', before: [mark('a'), mark('b')], next: [mark('a')] },
    {
      name: 'a changed coordinate',
      before: [mark('a', { pos: pos(3) })],
      next: [mark('a', { pos: pos(4) })]
    },
    {
      name: 'an added key',
      before: [mark('a')],
      next: [{ ...mark('a'), note: 'hello' }]
    },
    {
      name: 'a removed key',
      before: [{ ...mark('a'), note: 'hello' }],
      next: [mark('a')]
    },
    {
      name: 'undefined instead of a key',
      before: [{ ...mark('a'), note: undefined }],
      next: [mark('a')]
    },
    {
      name: 'a changed remote id',
      before: [mark('a', { remoteId: 'R1' })],
      next: [mark('a', { remoteId: 'R2' })]
    },
    {
      name: 'a changed rectangle',
      before: [mark('a')],
      next: [mark('a', { rects: [{ x: 0.2, y: 0.1, w: 0.2, h: 0.02 }] })]
    },
    { name: 'a non-object row', before: [null, 3, 'x'], next: [null, 3, 'x'] },
    { name: 'a non-object row changed', before: [null, 3], next: [null, 4] }
  ]

  it('agrees with the JSON.stringify reference on every shape', () => {
    for (const c of cases) {
      expect(annotationTableChanged(c.before, c.next), c.name)
        .toBe(JSON.stringify(c.before) !== JSON.stringify(c.next))
    }
  })

  it('answers "changed" for a shape it cannot safely compare', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } }
    expect(annotationTableChanged([deep], [{ a: { b: { c: { d: { e: 1 } } } } }])).toBe(true)
    expect(annotationTableChanged([deep], [deep])).toBe(false)
  })

  it('compares a long table without allocating its stringified form', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => mark('L' + i, { pos: pos(i % 20) }))
    const copy = rows.map((a) => ({ ...a, pos: a.pos!.map((p) => ({ ...p })) }))
    expect(annotationTableChanged(rows, copy)).toBe(false)
    copy[1999] = { ...copy[1999]!, remoteId: 'R1' }
    expect(annotationTableChanged(rows, copy)).toBe(true)
  })
})

describe('one paper merge is linear and keeps its old answers', () => {
  const current: Annotation[] = [
    mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) }),
    mark('L2', { docId: 'd1', pos: pos(2) }),
    mark('L3', { docId: 'd2', remoteId: 'R3', pos: pos(3) }),
    mark('L4', { docId: 'd1' })
  ]
  const mergedSets: Annotation[][] = [
    [],
    [mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) })],
    [mark('L1', { docId: 'd1', remoteId: 'R9', pos: pos(7) })],
    [mark('cloud-R7', { docId: 'd1', remoteId: 'R7', pos: pos(5) })],
    [mark('L4', { docId: 'd1', remoteId: undefined, pos: undefined })],
    // duplicate id: first occurrence wins, exactly like find()
    [
      mark('L1', { docId: 'd1', remoteId: 'RA', pos: pos(8) }),
      mark('L1', { docId: 'd1', remoteId: 'RB', pos: pos(9) })
    ]
  ]

  const byId = (rows: Annotation[]) =>
    [...rows].sort((a, b) => a.id.localeCompare(b.id))

  it('matches the copied find rule value for value', () => {
    for (const merged of mergedSets) {
      // The old rule moved the other papers to the front; the new one keeps
      // file order. The set of rows and their values must still agree.
      expect(byId(applyMergedAnnotations(current, 'd1', merged)))
        .toEqual(byId(oldApply(current, 'd1', merged)))
    }
  })

  it('keeps file order where the old rule moved a paper to the end', () => {
    const got = applyMergedAnnotations(current, 'd1', [
      mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) })
    ])
    expect(got.map((a) => a.id)).toEqual(['L1', 'L2', 'L3', 'L4'])
    expect(oldApply(current, 'd1', []).map((a) => a.id))
      .toEqual(['L3', 'L1', 'L2', 'L4'])
  })

  it('reuses untouched rows instead of spreading every row of the table', () => {
    const same = applyMergedAnnotations(current, 'd1', [
      mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) })
    ])
    for (const row of current) expect(same).toContain(row)
    expect(read('src/lib/annotationMerge.ts')).toContain('mergedById.get(a.id)')
    expect(read('src/lib/annotationMerge.ts')).not.toContain('merged.find(')
  })

  it('one big paper takes one index build instead of a find per row', () => {
    const many = Array.from({ length: 800 }, (_, i) =>
      mark('L' + i, { docId: 'd1', remoteId: 'R' + i, pos: pos(i % 7) })
    )
    const cloudOwned = many.map((a) => ({ ...a, pos: a.pos!.map((p) => ({ ...p })) }))
    expect(applyMergedAnnotations(many, 'd1', cloudOwned))
      .toEqual(oldApply(many, 'd1', cloudOwned))
  })
})

describe('the write chain can answer "nothing changed" at its head', () => {
  let tmpDir: string
  let file: string
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-json-skip-'))
    file = path.join(tmpDir, 'table.json')
  })
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  it('a skipped transform leaves the file byte-identical and creates no temp file', async () => {
    const text = JSON.stringify([mark('a')], null, 1)
    fs.writeFileSync(file, text, 'utf8')
    await queueJsonTransform(file, async () => SKIP_JSON_WRITE, 1)
    expect(fs.readFileSync(file, 'utf8')).toBe(text)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('a skipped job keeps its place in the chain between two real writes', async () => {
    const order: string[] = []
    const first = queueJsonTransform(file, async () => { order.push('first'); return [mark('a')] }, 1)
    const skip = queueJsonTransform(file, async () => { order.push('skip'); return SKIP_JSON_WRITE }, 1)
    const last = queueJsonTransform(file, async () => {
      order.push('last')
      return [mark('a'), mark('b')]
    }, 1)
    await Promise.all([first, skip, last])
    expect(order).toEqual(['first', 'skip', 'last'])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((a: Annotation) => a.id))
      .toEqual(['a', 'b'])
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })
})

describe('the annotation table is not rewritten when the answer is already on disk', () => {
  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ann-noop-'))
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

  it('a steady-state merge neither rewrites the file nor broadcasts a refresh', async () => {
    const rows = [mark('L1', { remoteId: 'R1', pos: pos(1) }), mark('L2')]
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    const before = fs.readFileSync(annFile(), 'utf8')
    const stamp = fs.statSync(annFile(), { bigint: true }).mtimeNs
    // The start-up pass hands the cloud-owned rows to the chain head.
    await store.queueAnnotationsTransform((fresh) =>
      applyMergedAnnotations(fresh, 'paper', [
        mark('L1', { remoteId: 'R1', pos: pos(1) })
      ])
    )
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(before)
    expect(fs.statSync(annFile(), { bigint: true }).mtimeNs).toBe(stamp)
    expect(fs.existsSync(annFile() + '.queue.tmp')).toBe(false)
    await settle()
    expect(profile.sent).toEqual([])
  })

  it('a quiet pass over two papers cannot reorder the table into a write', async () => {
    const rows = [
      mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) }),
      mark('L2', { docId: 'd2', remoteId: 'R2', pos: pos(2) }),
      mark('L3', { docId: 'd1', remoteId: 'R3', pos: pos(3) })
    ]
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    const before = fs.readFileSync(annFile(), 'utf8')
    for (const docId of ['d1', 'd2']) {
      await store.queueAnnotationsTransform((fresh) =>
        applyMergedAnnotations(
          fresh,
          docId,
          rows.filter((a) => a.docId === docId).map((a) => ({
            ...a,
            pos: a.pos!.map((p) => ({ ...p }))
          }))
        )
      )
    }
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(before)
    await settle()
    expect(profile.sent).toEqual([])
  })

  it('the mutator reads the fresh private rows and a real edit still lands', async () => {
    const rows = [mark('L1', { pos: pos(1) }), mark('L2', { docId: 'other' })]
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    await store.queueAnnotationsTransform((fresh) => {
      // The chain head hands over the rows it just parsed, nested values
      // included; no deep clone stands between the file and the mutator.
      expect(fresh).toHaveLength(2)
      expect(fresh[0]!.pos![0]!.page).toBe(1)
      expect(fresh[1]!.docId).toBe('other')
      return markPushedMany(fresh, [{ id: 'L1', remoteId: 'R1', pos: pos(7) }])
    })
    const written = JSON.parse(fs.readFileSync(annFile(), 'utf8'))
    expect(written[0].remoteId).toBe('R1')
    expect(written[0].pos[0].page).toBe(7)
    expect(written[1].id).toBe('L2')
    expect(store.loadAnnotations()[1]!.id).toBe('L2')
    // Drain the debounced broadcast so it cannot land in the next test's
    // quiet window and look like a write that test did not make.
    await settle()
  })

  it('the fresh parse is private: a row edited in the mutator cannot reach the read cache', async () => {
    fs.writeFileSync(annFile(), JSON.stringify([mark('base')], null, 1), 'utf8')
    const cached = store.loadAnnotations()
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh[0]).not.toBe(cached[0])
      fresh[0]!.id = 'tampered'
      expect(store.loadAnnotations()[0]!.id).toBe('base')
      return [mark('written')]
    })
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['written'])
    await settle()
  })

  it('a real merge still writes and still broadcasts once', async () => {
    const rows = [mark('L1', { remoteId: 'R1', pos: pos(1) })]
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    await store.queueAnnotationsTransform((fresh) =>
      applyMergedAnnotations(fresh, 'paper', [
        mark('L1', { remoteId: 'R1', pos: pos(9) })
      ])
    )
    expect(JSON.parse(fs.readFileSync(annFile(), 'utf8'))[0].pos[0].page).toBe(9)
    await settle()
    expect(profile.sent).toEqual(['annotations:changed'])
  })

  it('an unchanged renderer snapshot is not a new answer, a missing file still is', async () => {
    const rows = [mark('L1')]
    await store.saveAnnotationsAsync([{ ...rows[0]! }])
    const first = fs.statSync(annFile(), { bigint: true }).mtimeNs
    await store.saveAnnotationsAsync([{ ...rows[0]! }])
    expect(fs.statSync(annFile(), { bigint: true }).mtimeNs).toBe(first)
    fs.rmSync(annFile())
    await store.saveAnnotationsAsync([])
    expect(fs.readFileSync(annFile(), 'utf8')).toContain('[')
  })

  it('the snapshot answers both start-up questions from one indexed read', () => {
    const rows = [
      mark('L1', { docId: 'd1', pos: pos(1) }),
      mark('L2', { docId: 'd2', remoteId: 'R2', pos: pos(2) }),
      mark('L3', { docId: 'd1' }),
      mark('L4', { docId: 'd3' })
    ]
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    expect(store.annotationDocIds()).toEqual(['d1', 'd2', 'd3'])
    expect(store.annotationStartSnapshot()).toEqual({
      docIds: ['d1', 'd2', 'd3'],
      pushCandidateIds: ['d1']
    })
    expect(read('electron/main/store.ts')).toContain('annCache?.byDocId.keys()')
  })
})

describe('an unreadable table stops the claiming loop, not just one paper', () => {
  it('stop ends claiming without pretending the deadline was reached', () => {
    const budget = createStartupMarksBudget(500, { timeoutMs: 1000, now: () => 0 })
    expect([budget.claim(), budget.claim()]).toEqual([0, 1])
    expect(budget.stopped()).toBe(false)
    budget.stop()
    expect(budget.stopped()).toBe(true)
    expect(budget.claim()).toBeNull()
    expect(budget.claimed()).toBe(2)
    expect(budget.expired()).toBe(false)
    expect(budget.remainingMs()).toBe(1000)
    expect(500 - budget.claimed()).toBe(498)
  })

  it('the named subjects stay distinct in the bounded diagnostic sample', () => {
    expect(skipSubject(`${STARTUP_MARKS_TABLE_SUBJECT}: 498 papers not started`))
      .toBe(STARTUP_MARKS_TABLE_SUBJECT)
    expect(STARTUP_MARKS_TABLE_SUBJECT).not.toBe(STARTUP_MARKS_DEADLINE_SUBJECT)
  })

  it('the handler starts the two independent GETs together and stops on a bad table', () => {
    const marks = read('electron/main/ipc/marks.ts')
    const sync = marks.indexOf('const syncDoc = async')
    const hash = marks.indexOf('settledWork(c.fileHash(docId))', sync)
    const list = marks.indexOf('await c.listAnnotations(docId)', sync)
    const write = marks.indexOf('await queueAnnotationsTransform(', sync)
    expect(hash).toBeGreaterThan(-1)
    expect(hash).toBeLessThan(list)
    expect(list).toBeLessThan(write)
    expect(marks).toContain('const start = annotationStartSnapshot()')
    expect(marks).toContain('pushCandidates = new Set(start.pushCandidateIds)')
    expect(marks).toContain('budget.stop()')
    expect(marks).toContain('budget.stopped()')
    expect(marks).toContain('STARTUP_MARKS_TABLE_SUBJECT')
    expect(marks).not.toContain('const candidates = current')
  })

  it('the store and the queue agree on the skip door', () => {
    const storeSrc = read('electron/main/store.ts')
    expect(storeSrc).toContain('annotationTableChanged(current, next)')
    expect(storeSrc).toContain('return changed ? next : SKIP_JSON_WRITE')
    expect(storeSrc).toContain('return changed ? list : SKIP_JSON_WRITE')
    // 共用的提交函数仅在变换返回非跳写结果时取得待回填行。
    expect(storeSrc).toContain('if (answer !== SKIP_JSON_WRITE) written = answer')
    expect(storeSrc).toContain('if (!written) return\n  invalidateAnnotations()')
    const queue = read('shared/jsonWriteQueue.ts')
    expect(queue).toContain('export const SKIP_JSON_WRITE')
    expect(queue).toContain('if (value === SKIP_JSON_WRITE) return')
  })
})
