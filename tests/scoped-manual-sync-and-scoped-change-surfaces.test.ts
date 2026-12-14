/**
 * The manual annotation sync answers one paper's question at the head of the
 * main-process write chain instead of carrying the whole table over IPC, and
 * a real scoped write no longer walks every other paper's highlights to find
 * out whether it changed anything.
 *
 * Both rules are checked against a copy of the old behaviour: the reader's
 * inline whole-table merge, and the chain head's `annotationTableChanged` on
 * the restored table. Everything needing a live window stays a source guard.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, CloudAnnotation, PdfPos } from '../shared/types'
import { annotationRowIndex, annotationScopedRows, restoreScopedAnswer, scopedAnswerChanged, scopedAnswerPlan } from '../shared/annotationScope'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import {
  MAX_ANNOTATION_SYNC_CLOUD,
  MAX_ANNOTATION_SYNC_UPLOADED,
  isAnnotationSyncIntentAllowed,
  type AnnotationSyncIntent,
  type AnnotationSyncUpload
} from '../shared/annotationSyncIntent'
import { syncScopedRows } from '../src/lib/annotationSyncRows'
import { DEFAULT_HIGHLIGHT_COLOR } from '../src/lib/pdfgeom'
import { syncAnnotations } from '../src/lib/annotationSyncChannel'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from '../src/lib/timing'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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
const cloud = (id: string, over: Partial<CloudAnnotation> = {}): CloudAnnotation => ({
  id,
  document_id: 'd1',
  type: 'highlight',
  text: 'cloud ' + id,
  positions: [
    { top_left: { x: 1, y: 2 }, bottom_right: { x: 4, y: 6 }, page: 1 }
  ],
  ...over
})
const rows = (): Annotation[] => [
  mark('a', { remoteId: 'RA', pos: pos(1) }),
  mark('b', { docId: 'd2', remoteId: 'RB', pos: pos(2) }),
  mark('c', { pos: pos(3) }),
  mark('d', { docId: 'd3' }),
  mark('e', { docId: 'd2', pos: pos(5) }),
  mark('f', { remoteId: 'RF', pos: pos(6) })
]

/** The reader's old inline rule, copied field for field. It took the whole
 *  table and put this paper's answer at the end of it. */
function legacySyncAnswer(
  all: Annotation[],
  docId: string,
  cloudAnswer: CloudAnnotation[],
  uploaded: AnnotationSyncUpload[],
  now: string
): Annotation[] {
  const mine = all.filter((a) => a.docId === docId)
  const byRemote = new Map(
    mine.filter((a) => a.remoteId).map((a) => [a.remoteId!, a] as const)
  )
  const merged: Annotation[] = []
  for (const c of cloudAnswer) {
    const points = (c.positions || []).map((p) => ({
      page: p.page,
      x: Math.min(p.top_left.x, p.bottom_right.x),
      y: Math.min(p.top_left.y, p.bottom_right.y),
      w: Math.abs(p.bottom_right.x - p.top_left.x),
      h: Math.abs(p.bottom_right.y - p.top_left.y)
    }))
    if (!points.length && c.type !== 'sticky_note') continue
    const prev = byRemote.get(c.id)
    byRemote.delete(c.id)
    merged.push({
      id: prev?.id ?? 'cloud-' + c.id,
      docId,
      page: points[0]?.page ?? prev?.page ?? 1,
      type: c.type === 'sticky_note' ? 'note' : 'highlight',
      color: prev?.color ?? DEFAULT_HIGHLIGHT_COLOR,
      rects: prev?.rects ?? [],
      text: prev?.text ?? c.text,
      note: prev?.note ?? c.text,
      created: prev?.created ?? c.created ?? now,
      remoteId: c.id,
      pos: points
    })
  }
  const localOnly = mine.filter((a) => !a.remoteId)
  for (const u of uploaded) {
    const a = localOnly.find((x) => x.id === u.id)
    if (a) {
      a.remoteId = u.remoteId
      a.pos = u.pos
    }
  }
  return [...all.filter((a) => a.docId !== docId), ...merged, ...localOnly]
}

/** Order differs by design, so compare the rows as a multiset of stable
 *  JSON strings with keys in a fixed order. */
const rowKey = (a: Annotation): string =>
  JSON.stringify({
    id: a.id, docId: a.docId, page: a.page, type: a.type, color: a.color,
    rects: a.rects, text: a.text, note: a.note, created: a.created,
    remoteId: a.remoteId, pos: a.pos
  })
const bag = (list: Annotation[]): string[] => list.map(rowKey).sort()

describe('one manual sync keeps the old answer, one paper at a time', () => {
  const cases: {
    name: string
    cloud: CloudAnnotation[]
    uploaded: AnnotationSyncUpload[]
  }[] = [
    { name: 'a clean sync', cloud: [cloud('RA'), cloud('RF')], uploaded: [] },
    { name: 'a brand-new cloud mark', cloud: [cloud('RA'), cloud('RN')], uploaded: [] },
    { name: 'a cloud mark deleted elsewhere', cloud: [cloud('RA')], uploaded: [] },
    { name: 'local marks uploaded', cloud: [cloud('RA'), cloud('RF')], uploaded: [{ id: 'c', remoteId: 'RC', pos: pos(3) }] },
    { name: 'uploads plus a new cloud mark', cloud: [cloud('RA'), cloud('RN')], uploaded: [{ id: 'c', remoteId: 'RC', pos: pos(7) }] },
    { name: 'a sticky note with no positions', cloud: [cloud('RN', { type: 'sticky_note', positions: [] })], uploaded: [] },
    { name: 'a highlight with no positions', cloud: [cloud('RN', { positions: [] })], uploaded: [] },
    { name: 'duplicate cloud ids', cloud: [cloud('RA'), cloud('RA')], uploaded: [] },
    { name: 'an empty answer', cloud: [], uploaded: [] },
    { name: 'a cloud row with a fresh date and text', cloud: [cloud('RA', { created: '2020-01-01', text: 'new words' })], uploaded: [] }
  ]

  for (const c of cases) {
    it(`${c.name} matches the old whole-table rule by value`, () => {
      const current = rows()
      const mine = annotationScopedRows(current, annotationRowIndex(current), 'd1')
      const fresh = syncScopedRows([...mine], 'd1', c.cloud, c.uploaded, 'NOW')
      const old = legacySyncAnswer(
        current.map((a) => ({ ...a, rects: a.rects.map((r) => ({ ...r })) })),
        'd1', c.cloud, c.uploaded, 'NOW'
      )
      expect(bag(fresh)).toEqual(bag(old.filter((a) => a.docId === 'd1')))
      expect(bag(old.filter((a) => a.docId !== 'd1'))).toEqual(
        bag(current.filter((a) => a.docId !== 'd1'))
      )
    })

    it(`${c.name} keeps the scoped chain head's splice contract`, () => {
      const current = rows()
      const index = annotationRowIndex(current)
      const mine = annotationScopedRows(current, index, 'd1')
      const fresh = syncScopedRows([...mine], 'd1', c.cloud, c.uploaded, 'NOW')
      const plan = scopedAnswerPlan(mine, fresh)
      expect(plan, c.name).not.toBeNull()
      const restored = restoreScopedAnswer(current, index, 'd1', fresh)
      expect(bag(restored)).toEqual(bag(syncScopedRows([...current], 'd1', c.cloud, c.uploaded, 'NOW')))
      expect(restored.filter((a) => a.docId !== 'd1'))
        .toEqual(current.filter((a) => a.docId !== 'd1'))
    })
  }

  it('a quiet sync returns the very same array, so no write happens', () => {
    // A cloud row that agrees with the local one in every field: same
    // words, same colour, same created date, same PDF-point positions.
    const mine = [
      mark('qa', {
        remoteId: 'RA', pos: pos(1), color: DEFAULT_HIGHLIGHT_COLOR,
        rects: [], text: 'words', note: 'words'
      }),
      mark('qc', { pos: pos(3) })
    ]
    const answer = [cloud('RA', { text: 'words', created: '2026-12-13T00:00:00.000Z' })]
    const got = syncScopedRows(mine, 'd1', answer, [], 'NOW')
    expect(got).toBe(mine)
    expect(scopedAnswerChanged(mine, got)).toBe(false)
    expect(bag(got)).toEqual(bag(legacySyncAnswer([...mine], 'd1', answer, [], 'NOW')))
  })

  it('two damaged local rows sharing one cloud id collapse to one row', () => {
    const mine = [
      mark('x', { remoteId: 'RA', pos: pos(1) }),
      mark('y', { remoteId: 'RA', pos: pos(2), color: '#000000' }),
      mark('z', { pos: pos(3) })
    ]
    const got = syncScopedRows([...mine], 'd1', [cloud('RA')], [], 'NOW')
    const old = legacySyncAnswer([...mine], 'd1', [cloud('RA')], [], 'NOW')
    expect(bag(got)).toEqual(bag(old))
    expect(scopedAnswerPlan(mine, got)).not.toBeNull()
  })

  it('a cloud id attached while the network was answering is not erased', () => {
    // The chain head hands the mutator fresh rows. The stale renderer
    // snapshot would have answered with local-only 'c' and overwritten it.
    const stale = [mark('c', { pos: pos(3) })]
    const fresh = [mark('c', { remoteId: 'RC', pos: pos(3) })]
    const got = syncScopedRows([...fresh], 'd1', [cloud('RC')], [], 'NOW')
    expect(got[0]!.remoteId).toBe('RC')
    expect(bag(got)).toEqual(bag(legacySyncAnswer([...fresh], 'd1', [cloud('RC')], [], 'NOW')))
    expect(bag(stale)).not.toEqual(bag(got))
  })
})

describe('a real scoped write answers changed without walking the table', () => {
  const grid: Annotation[][] = (() => {
    const before = annotationScopedRows(rows(), annotationRowIndex(rows()), 'd1')
    return [
      before,
      [...before],
      before.slice(1),
      [before[0]!, before[2]!],
      [{ ...before[0]!, color: '#000000' }, ...before.slice(1)],
      [...before, mark('new', { remoteId: 'RN', pos: pos(9) })],
      [...before].reverse(),
      [before[1]!, before[0]!, before[2]!],
      [{ ...before[0]!, pos: pos(9) }, ...before.slice(1)],
      [{ ...before[2]!, note: 'a note' }, ...before.slice(0, 2)]
    ]
  })()

  it('agrees with the old whole-table comparison on every answer shape', () => {
    const current = rows()
    const index = annotationRowIndex(current)
    const before = annotationScopedRows(current, index, 'd1')
    for (const after of grid) {
      if (!scopedAnswerPlan(before, after)) continue
      const restored = restoreScopedAnswer(current, index, 'd1', after)
      expect(scopedAnswerChanged(before, after), rowKey(after[0] ?? mark('empty')))
        .toBe(annotationTableChanged(current, restored))
    }
  })

  it('a plan that cannot be spliced answers changed and takes the safe path', () => {
    const before = annotationScopedRows(rows(), annotationRowIndex(rows()), 'd1')
    expect(scopedAnswerChanged(before, [...before].reverse())).toBe(true)
    expect(scopedAnswerChanged(before, [{ ...before[0]!, id: 'renamed' }, ...before.slice(1)])).toBe(true)
    expect(scopedAnswerChanged(before, 'not an array' as never)).toBe(true)
  })

  it('looks only at this paper, so another paper cannot make it a write', () => {
    const before = annotationScopedRows(rows(), annotationRowIndex(rows()), 'd1')
    const after = before.map((a) => ({ ...a }))
    expect(scopedAnswerChanged(before, after)).toBe(false)
    expect(scopedAnswerChanged(before, [{ ...before[0]!, note: 'changed' }, ...before.slice(1)])).toBe(true)
    expect(scopedAnswerChanged(before, before.slice(0, 2))).toBe(true)
    expect(scopedAnswerChanged(before, [...before, mark('appended')])).toBe(true)
  })
})

describe('the intent has a shape and a size at the IPC boundary', () => {
  const good = (): AnnotationSyncIntent => ({
    docId: 'd1',
    cloud: [cloud('RA')],
    uploaded: [{ id: 'c', remoteId: 'RC', pos: pos(3) }]
  })

  it('accepts the answer a normal sync sends', () => {
    expect(isAnnotationSyncIntentAllowed(good())).toBe(true)
    expect(isAnnotationSyncIntentAllowed({ docId: 'd1', cloud: [], uploaded: [] })).toBe(true)
  })

  it('refuses an oversized cloud answer or upload list', () => {
    const manyCloud = { ...good(), cloud: Array.from({ length: MAX_ANNOTATION_SYNC_CLOUD + 1 }, () => cloud('R')) }
    expect(isAnnotationSyncIntentAllowed(manyCloud)).toBe(false)
    const manyUploads = {
      ...good(),
      uploaded: Array.from({ length: MAX_ANNOTATION_SYNC_UPLOADED + 1 }, () => ({ id: 'c', remoteId: 'R', pos: pos(1) }))
    }
    expect(isAnnotationSyncIntentAllowed(manyUploads)).toBe(false)
  })

  it('refuses NaN coordinates, unknown cloud types and missing ids', () => {
    expect(isAnnotationSyncIntentAllowed({ ...good(), cloud: [cloud('R', {
      positions: [{ top_left: { x: NaN, y: 0 }, bottom_right: { x: 1, y: 1 }, page: 1 }]
    })] })).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ ...good(), cloud: [{ ...cloud('R'), type: 'unknown' }] })).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ ...good(), cloud: [{ ...cloud('R'), id: '' }] })).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ ...good(), uploaded: [{ id: 'c', remoteId: 'R', pos: [{ page: 1, x: NaN, y: 0, w: 1, h: 1 }] }] })).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ ...good(), docId: '' })).toBe(false)
    expect(isAnnotationSyncIntentAllowed(null)).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ docId: 'd1', cloud: [], uploaded: 'nope' })).toBe(false)
  })
})

describe('the bounded door to one scoped sync', () => {
  function fakeClock() {
    let current = 0
    const timers = new Map<number, { at: number; fn: () => void }>()
    let nextHandle = 1
    const clock: TimeoutClock = {
      set: (fn, ms) => {
        const handle = nextHandle++
        timers.set(handle, { at: current + ms, fn })
        return handle
      },
      clear: (handle) => { timers.delete(handle as number) }
    }
    return {
      clock,
      advance(ms: number) {
        current += ms
        for (const [handle, timer] of [...timers]) {
          if (timer.at <= current) { timers.delete(handle); timer.fn() }
        }
      }
    }
  }

  it('answers with one paper\'s rows and clears the clock', async () => {
    const fake = fakeClock()
    const intent: AnnotationSyncIntent = { docId: 'd1', cloud: [], uploaded: [] }
    const api = { syncAnnotations: async () => ({ rows: [mark('a')] }) }
    const got = await syncAnnotations(intent, api, IPC_LOCAL_WRITE_TIMEOUT_MS, fake.clock)
    expect(got.rows.map((a) => a.id)).toEqual(['a'])
  })

  it('a lost invoke is a local failure, not a network timeout', async () => {
    const fake = fakeClock()
    let reject!: (e: unknown) => void
    const api = { syncAnnotations: () => new Promise<never>((_r, rj) => { reject = rj }) }
    const run = syncAnnotations({ docId: 'd1', cloud: [], uploaded: [] }, api, 30, fake.clock)
    const answer = run.catch((e) => e as Error)
    fake.advance(30)
    const error = (await answer) as Error
    expect(error.message).toContain('IPC 未在 30 ms 内答复')
    expect(error.message.toLowerCase()).not.toContain('timeout')
    reject(new Error('late'))
  })
})

describe('the wiring, the whitelist and the touch affordances', () => {
  it('names both new channels in the contract, preload and handler', () => {
    const contract = read('src/global.d.ts')
    const preload = read('electron/preload/index.ts')
    const marks = read('electron/main/ipc/marks.ts')
    expect(contract).toContain('annotationRowsFor: (docId: string) => Promise<Annotation[]>')
    expect(contract).toContain('syncAnnotations: (intent: AnnotationSyncIntent) => Promise<AnnotationSyncAnswer>')
    expect(preload).toContain("ipcRenderer.invoke('annotations:rowsFor', docId)")
    expect(preload).toContain("ipcRenderer.invoke('annotations:sync', intent)")
    expect(marks).toContain("ipcMain.handle('annotations:rowsFor'")
    expect(marks).toContain("ipcMain.handle('annotations:sync'")
    expect(marks).toContain('if (!isAnnotationSyncIntentAllowed(intent))')
    expect(marks).toContain('syncScopedRows(')
    expect(marks).toContain('}, intent.docId)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/annotationSyncRows.ts"')
    expect(read('tsconfig.node.json')).toContain('"src/lib/annotationSyncChannel.ts"')
  })

  it('starts the three independent answers together and sends only the intent', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('const rowsReady = settledWork(deadline.race(window.api.annotationRowsFor(docId)))')
    expect(hook).toContain('const hashReady = settledWork(deadline.race(window.api.fileHash(docId)))')
    expect(hook).toContain('const run = enqueueWrite(')
    expect(hook).toContain('await syncAnnotations(intent)')
    expect(hook).toContain('return { docId, cloud, uploaded: pushedNow }')
    expect(hook).not.toContain('const all = await readAnnotationTable()')
    expect(hook).not.toContain('writeAnnotationTable(next)')
    expect(hook).toContain('const saved = await deadline.race(run)')
    expect(hook).toContain('parallelInOrder(localOnly, SYNC_PUSH_LANES')
  })

  it('explains the sync button in both languages and announces the wait', () => {
    const key = '把云端标注取回本篇，并上传还没同步的高亮'
    expect(translatedKeys()).toContain(key)
    expect(makeTranslator('zh')(key)).toBe(key)
    expect(makeTranslator('en')(key)).toContain('cloud annotations')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-busy={busy}')
    expect(viewer).toContain(`title={t('${key}')}`)
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('min-width: 44px')
    expect(block).toContain('overscroll-behavior-x: contain')
  })

  it('the scoped write door asks only the paper it owns whether it changed', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('scopedAnswerChanged(before, scoped)')
    expect(store).toContain('let scopedChanged: boolean | null = null')
    expect(store).toContain('annotationTableChanged(current, next)')
    expect(read('shared/annotationScope.ts')).toContain('export function scopedAnswerChanged(')
  })
})

/** The real chain head on a real file: a value-identical scoped answer must
 *  not stringify and rename, and a real change must still land once. */
describe('the chain head on a real annotations file', () => {
  const profile = vi.hoisted(() => ({ dir: '', sent: [] as string[] }))
  vi.mock('electron', () => ({
    app: { getPath: () => profile.dir },
    BrowserWindow: {
      getAllWindows: () => [
        { isDestroyed: () => false, webContents: { send: (ch: string) => profile.sent.push(ch) } }
      ]
    }
  }))

  const settle = () => new Promise((r) => setTimeout(r, 350))
  let store: typeof import('../electron/main/store')

  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-scoped-change-'))
    profile.sent = []
    vi.resetModules()
    store = await import('../electron/main/store')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(profile.dir, { recursive: true, force: true })
  })

  it('a value-identical scoped replacement writes nothing, a real edit writes once', async () => {
    const current = rows()
    const file = path.join(store.dataDir(), 'annotations.json')
    fs.writeFileSync(file, JSON.stringify(current, null, 1), 'utf8')
    const before = fs.readFileSync(file, 'utf8')
    const spy = vi.spyOn(fsp, 'writeFile')

    // Fresh row objects carrying exactly the same values. The scoped rule
    // reaches the same "no write" answer as the old whole-table guard, but
    // the mutator and the comparison only ever see this paper's rows.
    const seen: string[][] = []
    await store.queueAnnotationsTransform((fresh) => {
      seen.push(fresh.map((a) => a.id))
      return fresh.map((a) => ({ ...a }))
    }, 'd1')
    expect(seen).toEqual([['a', 'c', 'f']])
    expect(spy.mock.calls.filter((c) => String(c[0]).includes('annotations.json'))).toHaveLength(0)
    expect(fs.readFileSync(file, 'utf8')).toBe(before)

    await store.queueAnnotationsTransform((fresh) => fresh.map((a) =>
      a.id === 'a' ? { ...a, color: '#112233' } : a), 'd1')
    expect(spy.mock.calls.filter((c) => String(c[0]).includes('annotations.json') && !String(c[0]).endsWith('.tmp')))
      .toHaveLength(0)
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as Annotation[]).find((a) => a.id === 'a')?.color)
      .toBe('#112233')
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as Annotation[]).filter((a) => a.docId !== 'd1'))
      .toEqual(current.filter((a) => a.docId !== 'd1'))
    await settle()
  })
})
