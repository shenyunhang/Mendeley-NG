import { readAppSource } from './appSource'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, PdfPos } from '../shared/types'
import { applyMergedAnnotations, markPushedMany } from '../src/lib/annotationMerge'
import { annotationTableChanged } from '../shared/annotationWriteDraft'
import { NO_IDS } from '../src/lib/emptyIds'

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

/** The rule as it stood before the identity fast path: always a new array.
 *  Kept here so the value-parity matrix proves the detector still recognises
 *  the shape that was replaced. */
function referenceApply(current: Annotation[], docId: string, merged: Annotation[]): Annotation[] {
  const mine = current.filter((a) => a.docId === docId)
  const byId = new Map(mine.map((a) => [a.id, a] as const))
  const mergedById = new Map<string, Annotation>()
  for (const m of merged) if (!mergedById.has(m.id)) mergedById.set(m.id, m)
  const same = (a: PdfPos[] | undefined, b: PdfPos[] | undefined): boolean => {
    if (a === b) return true
    if (!a || !b || a.length !== b.length) return false
    return a.every((x, i) => x.page === b[i]!.page && x.x === b[i]!.x &&
      x.y === b[i]!.y && x.w === b[i]!.w && x.h === b[i]!.h)
  }
  const out: Annotation[] = []
  for (const a of current) {
    if (a.docId !== docId) { out.push(a); continue }
    const m = mergedById.get(a.id)
    if (!m) { out.push(a); continue }
    const p = m.pos ?? a.pos
    if (a.remoteId === m.remoteId && same(a.pos, p)) { out.push(a); continue }
    out.push({ ...a, remoteId: m.remoteId, pos: p })
  }
  for (const m of merged) if (!byId.has(m.id)) out.push(m)
  return out
}

function referencePush(
  current: Annotation[],
  pushed: readonly { id: string; remoteId: string; pos: PdfPos[] }[]
): Annotation[] {
  if (!pushed.length) return current
  const byId = new Map(pushed.map((p) => [p.id, p] as const))
  return current.map((a) => {
    const hit = byId.get(a.id)
    return hit ? { ...a, remoteId: hit.remoteId, pos: hit.pos } : a
  })
}

describe('a steady-state answer is the same array, not a fresh copy of the table', () => {
  const current: Annotation[] = [
    mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) }),
    mark('L2', { docId: 'd2', remoteId: 'R2', pos: pos(2) }),
    mark('L3', { docId: 'd1', pos: pos(3) }),
    mark('L4', { docId: 'd3' })
  ]
  const cleanCopy = (): Annotation[] => current.map((a) => ({
    ...a,
    rects: a.rects.map((r) => ({ ...r })),
    pos: a.pos?.map((p) => ({ ...p }))
  }))

  const mergeSets: Annotation[][] = [
    [],
    [mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1) })],
    cleanCopy().filter((a) => a.docId === 'd1'),
    cleanCopy().filter((a) => a.docId === 'd1')
      .concat([mark('cloud-new', { docId: 'd1', remoteId: 'R8', pos: pos(8) })]),
    [mark('L1', { docId: 'd1', remoteId: 'R9', pos: pos(9) })],
    [mark('L1', { docId: 'd1', remoteId: 'R1', pos: pos(1), text: 'changed' })]
  ]

  it('answer values match the copied pre-fast-path rule for every case', () => {
    for (const merged of mergeSets) {
      expect(applyMergedAnnotations(current, 'd1', merged), merged.map((a) => a.id).join())
        .toEqual(referenceApply(current, 'd1', merged))
    }
    const pushes = [{ id: 'L3', remoteId: 'R3', pos: pos(3) }]
    expect(markPushedMany(current, pushes)).toEqual(referencePush(current, pushes))
    expect(markPushedMany(current, [])).toEqual(referencePush(current, []))
  })

  it('only the no-change cases keep the array identity', () => {
    // Case 5 changes only `text`, a local field the cloud does not own, so
    // it is still a steady-state answer.
    const identity = [0, 1, 2, 5]
    for (let i = 0; i < mergeSets.length; i++) {
      const got = applyMergedAnnotations(current, 'd1', mergeSets[i]!)
      expect(got === current, 'merge ' + i).toBe(identity.includes(i))
      expect(annotationTableChanged(current, got), 'changed ' + i)
        .toBe(!identity.includes(i))
      expect(got).toEqual(referenceApply(current, 'd1', mergeSets[i]!))
    }
  })

  it('a steady-state merge lets the write door short-circuit on identity', () => {
    const merged = cleanCopy().filter((a) => a.docId === 'd1')
    const got = applyMergedAnnotations(current, 'd1', merged)
    expect(got).toBe(current)
    expect(annotationTableChanged(current, got)).toBe(false)
    const store = read('electron/main/store.ts')
    expect(store).toContain('annotationTableChanged(current, next)')
    expect(store).toContain('scopedAnswerChanged(before, scoped)')
    expect(read('shared/annotationWriteDraft.ts')).toContain('if (before === next) return false')
  })

  it('uploads that only repeat stored ids keep the array, real uploads do not', () => {
    const already = [{ id: 'L1', remoteId: 'R1', pos: pos(1) }]
    expect(markPushedMany(current, already)).toBe(current)
    expect(markPushedMany(current, [{ id: 'missing', remoteId: 'R0', pos: pos(0) }])).toBe(current)
    const fresh = [{ id: 'L3', remoteId: 'R3', pos: pos(3) }]
    const got = markPushedMany(current, fresh)
    expect(got).not.toBe(current)
    expect(got[2]!.remoteId).toBe('R3')
    expect(annotationTableChanged(current, got)).toBe(true)
    expect(markPushedMany(current, fresh.concat(already))).toEqual(got)
  })

  it('the source guards still point at the two index-based mutators', () => {
    const src = read('src/lib/annotationMerge.ts')
    expect(src).toContain('return same && appended === 0 ? current : out')
    expect(src).toContain('return same ? current : out')
    expect(src).toContain('mergedById.get(a.id)')
    expect(src).not.toContain('merged.find(')
  })
})

describe('the write chain reuses one private parse across a quiet start-up pass', () => {
  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ann-head-'))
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
  const seed = (rows: unknown[]) =>
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
  const reads = () => vi.spyOn(fsp, 'readFile')

  it('three steady-state papers parse the table once, not three times', async () => {
    const rows = ['d1', 'd2', 'd3'].flatMap((doc) => [
      mark(doc + '-a', { docId: doc, remoteId: 'R-' + doc, pos: pos(1) }),
      mark(doc + '-b', { docId: doc, pos: pos(2) })
    ])
    seed(rows)
    const spy = reads()
    for (const doc of ['d1', 'd2', 'd3']) {
      await store.queueAnnotationsTransform((fresh) =>
        applyMergedAnnotations(fresh, doc,
          rows.filter((a) => a.docId === doc).map((a) => ({
            ...a, pos: a.pos!.map((p) => ({ ...p }))
          }))))
    }
    const own = spy.mock.calls.filter((c) => c[0] === annFile())
    expect(own).toHaveLength(1)
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(JSON.stringify(rows, null, 1))
    await settle()
    expect(profile.sent).toEqual([])
  })

  it('the reused rows stay private from the shared read cache', async () => {
    seed([mark('base')])
    const cached = store.loadAnnotations()
    const heads: unknown[] = []
    for (let i = 0; i < 2; i++) {
      await store.queueAnnotationsTransform((fresh) => {
        heads.push(fresh)
        expect(fresh[0]).not.toBe(cached[0])
        expect(store.loadAnnotations()[0]!.id).toBe('base')
        return fresh
      })
    }
    expect(heads[0]).toBe(heads[1])
    expect(store.loadAnnotations()[0]!.id).toBe('base')
  })

  it('a chain of real writes refills the head so the next mutator still sees the new rows', async () => {
    seed([mark('L1', { pos: pos(1) })])
    const spy = reads()
    await store.queueAnnotationsTransform((fresh) =>
      markPushedMany(fresh, [{ id: 'L1', remoteId: 'R1', pos: pos(7) }]))
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh.map((a) => a.id)).toEqual(['L1'])
      expect(fresh[0]!.remoteId).toBe('R1')
      expect(fresh[0]!.pos![0]!.page).toBe(7)
      return fresh
    })
    // The first parse happened before the first rename. The rows that rename
    // put on disk are the private head for the second mutator, so a run of
    // real writes parses once instead of once per write.
    expect(spy.mock.calls.filter((c) => c[0] === annFile())).toHaveLength(1)
    // Freshness is unchanged: an edit outside the chain still misses the
    // refilled stamp and parses again before the next mutator runs.
    seed([mark('L1', { pos: pos(7) }), mark('L2', { docId: 'other' })])
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh.map((a) => a.id)).toEqual(['L1', 'L2'])
      return fresh
    })
    expect(spy.mock.calls.filter((c) => c[0] === annFile())).toHaveLength(2)
    await settle()
  })

  it('a hand edit outside the chain forces a fresh read before the next mutator', async () => {
    seed([mark('L1', { pos: pos(1) })])
    await store.queueAnnotationsTransform((fresh) => fresh)
    const outside = [mark('L1', { pos: pos(1) }), mark('L2', { docId: 'other' })]
    seed(outside)
    await store.queueAnnotationsTransform((fresh) => {
      expect(fresh.map((a) => a.id)).toEqual(['L1', 'L2'])
      return fresh
    })
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['L1', 'L2'])
  })

  it('an unchanged renderer snapshot reuses the head and a changed one lands', async () => {
    const rows = [mark('L1')]
    await store.saveAnnotationsAsync(cleanRows(rows))
    const spy = reads()
    const before = fs.readFileSync(annFile(), 'utf8')
    await store.saveAnnotationsAsync(cleanRows(rows))
    // The first call created the file and refilled the head from its own
    // rows, so no quiet snapshot needs to parse anything at all.
    expect(spy.mock.calls.filter((c) => c[0] === annFile())).toHaveLength(0)
    await store.saveAnnotationsAsync(cleanRows(rows))
    expect(spy.mock.calls.filter((c) => c[0] === annFile())).toHaveLength(0)
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(before)
    await store.saveAnnotationsAsync([...cleanRows(rows), mark('L2')])
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['L1', 'L2'])
    await settle()
  })

  it('a malformed table still refuses to be replaced on a cached head', async () => {
    seed([mark('L1'), 'not-a-row'])
    const before = fs.readFileSync(annFile(), 'utf8')
    await expect(store.saveAnnotationsAsync(cleanRows([mark('L1')])))
      .rejects.toThrow('含无效标注行')
    await expect(store.saveAnnotationsAsync([])).rejects.toThrow('含无效标注行')
    await expect(store.queueAnnotationsTransform((fresh) => fresh))
      .rejects.toThrow('含无效标注行')
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(before)
    expect(fs.existsSync(annFile() + '.queue.tmp')).toBe(false)
  })

  it('the head is stamp-checked, private and dropped by both writers', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('let annHeadCache:')
    expect(src).toContain('const stamp = await fileStampAsync(annFile())')
    expect(src).toContain('const raw = await readTableJsonAsync(annFile())')
    expect(src).toContain('} else assertAnnotationRaw(cached.raw)')
    // 两个异步入口在同一提交函数内取链头、清缓存并回填；同步入口只清缓存。
    expect(src).toContain('await queueAnnotationWrite(async ({ rows: current, index }) => {')
    expect(src).toContain('await queueAnnotationWrite(({ raw }) => {')
    expect(src).toContain('const answer = await decide(await annotationChainHead())')
    expect(src.match(/annHeadCache = null/g)).toHaveLength(1)
    expect(src.match(/^  invalidateAnnotations\(\)$/gm)).toHaveLength(2)
    expect(src).toContain('async function rememberAnnotationChainWrite(')
    expect(src).toContain('invalidateAnnotations()\n  await rememberAnnotationChainWrite(written)')
    expect(src.match(/await rememberAnnotationChainWrite\(/g)).toHaveLength(1)
    expect(src).toContain('const stamp = await fileStampAsync(annFile())')
    expect(src.indexOf('async function annotationChainHead()'))
      .toBeLessThan(src.indexOf('export async function queueAnnotationsTransform('))
  })
})

function cleanRows(rows: Annotation[]): Annotation[] {
  return rows.map((a) => ({ ...a, rects: a.rects.map((r) => ({ ...r })) }))
}

describe('a narrow window can still reach every control', () => {
  it('the settings sheet subtracts exactly the veil padding from the viewport', () => {
    const settings = codeOnly(read('src/styles/settings.css'))
    const overlays = codeOnly(read('src/styles/overlays.css'))
    const veil = overlays.slice(overlays.indexOf('.modal-veil {')).split('}')[0]!
    const sheet = settings.slice(settings.indexOf('.settings {')).split('}')[0]!
    const padding = Number(veil.match(/padding:\s*(\d+)px/)?.[1])
    const budget = Number(sheet.match(/calc\(100vw - (\d+)px\)/)?.[1])
    expect(padding).toBe(12)
    expect(budget).toBe(2 * padding)
    expect(sheet).toContain('width: min(520px, calc(100vw - 24px))')
    expect(sheet).toContain('max-width: 100%')
    expect(veil).toContain('overflow: auto')
    const modal = overlays.slice(overlays.indexOf('.modal {')).split('}')[0]!
    expect(modal).toContain('min-width: min(320px, 100%)')
    expect(modal).toContain('max-width: 100%')
    expect(modal).toContain('margin: auto')
    for (const vw of [280, 320, 400, 520, 900]) {
      expect(Math.min(520, vw - 24) + 24 <= vw, 'vw ' + vw).toBe(true)
      expect(Math.min(320, vw - 24) <= vw - 24, 'modal ' + vw).toBe(true)
    }
  })

  it('a long folder name ellipsizes instead of pushing the count out', () => {
    const tree = codeOnly(read('src/styles/tree.css'))
    const acts = codeOnly(read('src/styles/tree-actions.css'))
    const name = tree.slice(tree.indexOf('.folder-row .name {')).split('}')[0]!
    const count = tree.slice(tree.indexOf('.folder-row .n {')).split('}')[0]!
    const actions = acts.slice(acts.indexOf('.folder-row .acts {')).split('}')[0]!
    expect(name).toContain('flex: 1 1 auto')
    expect(name).toContain('min-width: 0')
    expect(name).toContain('text-overflow: ellipsis')
    expect(count).toContain('flex: 0 0 auto')
    expect(actions).toContain('flex: 0 0 auto')
    // The full text is still available to a reader whose row was clipped.
    const panel = read('src/components/FolderTree.tsx')
    expect(panel).toContain('title={rowLabels.dropHint}')
    expect(panel).toContain('title={savedTips.get(s.id) ?? \'\'}')
    expect(panel).toContain('savedSearchTips(shownSaved, t)')
  })
})

describe('the notes pane joins the stable delegates', () => {
  it('App hands it four named callbacks instead of four inline arrows', () => {
    const app = readAppSource(read)
    const notes = read('src/components/NotesView.tsx')
    const start = app.indexOf('<NotesView')
    const block = app.slice(start, app.indexOf('/>', start) + 2)
    expect(block).toContain('onClose={panes.onNotesClose}')
    expect(block).toContain('onOpen={panes.onNotesOpen}')
    expect(block).toContain('onDelete={panes.onNotesDelete}')
    expect(block).toContain('onCopy={panes.onNotesCopy}')
    expect(block).not.toContain('onClose={() =>')
    expect(block).not.toContain('onCopy={(a, d) =>')
    expect(app).toContain('onNotesCopy: (a: Annotation, d: Doc | undefined) => Promise<boolean>')
    expect(app).toContain('paneLive.current.deleteAnnotation(a)')
    expect(notes).toContain('memo, useCallback, useDeferredValue')
    expect(notes).toContain('export default memo(NotesView)')
    expect(notes).not.toContain('export default function NotesView')
  })

  it('the live object carries the only callback that App rebuilds each render', () => {
    const app = readAppSource(read)
    const live = app.slice(app.indexOf('const paneLive = useRef({'), app.indexOf('const paneDelegates'))
    expect((live.match(/deleteAnnotation/g) ?? [])).toHaveLength(2)
    expect(app.indexOf('paneLive.current = {')).toBeLessThan(app.indexOf('const paneDelegates'))
  })
})

describe('the folded panes share one empty set', () => {
  it('each pane falls back to the read-only module constant', () => {
    expect(NO_IDS.size).toBe(0)
    expect(NO_IDS.has('anything')).toBe(false)
    for (const file of [
      'src/components/FullTextView.tsx',
      'src/components/RefsView.tsx',
      'src/components/NotesView.tsx'
    ]) {
      const src = read(file)
      expect(src, file).toContain("import { NO_IDS } from '../lib/emptyIds'")
      expect(src, file).toContain('? expanded')
      expect(src, file).toContain(': NO_IDS')
    }
    expect(read('tsconfig.node.json')).toContain('"src/lib/emptyIds.ts"')
    expect(read('src/lib/emptyIds.ts')).toContain('ReadonlySet<string>')
  })
})
