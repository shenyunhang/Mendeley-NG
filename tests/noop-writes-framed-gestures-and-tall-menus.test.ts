import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { rowsIdentityChanged } from '../shared/rowIdentity'
import { syncAnswerChanged } from '../shared/syncWriteChanged'
import { tableEntryChanged } from '../shared/tableEntryChanged'
import {
  createLibraryWriteDraft,
  libraryWriteChanged
} from '../shared/libraryWriteDraft'
import { reconcileSyncWrite } from '../shared/libraryReconcile'
import { dragRectFor } from '../src/lib/dragRect'
import { GAP, spotFor } from '../src/lib/cardSpot'
import { createFrameSchedule } from '../src/lib/frameSchedule'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

interface Row { id: string; title?: string }

/** The rule the write gates replaced: any new array counted as a write. */
const oldArrayRule = (before: unknown[], after: unknown[]) => before !== after
const row = (id: string, title = id): Row => ({ id, title })

describe('a fresh array over unchanged rows is not an edit', () => {
  it('answers changed only where a row really moved or changed', () => {
    const a = row('a'), b = row('b'), c = row('c')
    const start = [a, b]
    expect(rowsIdentityChanged(start, start)).toBe(false)
    expect(rowsIdentityChanged(start, [...start])).toBe(false)
    expect(rowsIdentityChanged(start, [a])).toBe(true)
    expect(rowsIdentityChanged(start, [b, a])).toBe(true)
    expect(rowsIdentityChanged(start, [a, { ...b, title: 'Changed' }])).toBe(true)
    expect(rowsIdentityChanged(start, [a, b, c])).toBe(true)
    expect(rowsIdentityChanged([], [])).toBe(false)
    // the detector still sees the shape an old implementation would have
    expect(oldArrayRule(start, [...start])).toBe(true)
    expect(oldArrayRule(start, [b, a])).toBe(true)
  })

  it('makes a no-op filter or map mutator free', () => {
    const a = row('a'), b = row('b')
    const before = { docs: [a, b], folders: [] as unknown[] }
    const lib = { docs: before.docs.filter((d) => d.id !== 'missing'), folders: before.folders }
    expect(lib.docs).not.toBe(before.docs)
    expect(libraryWriteChanged(before, lib, 0, 0)).toBe(false)
    lib.docs = lib.docs.map((d) => d)
    expect(libraryWriteChanged(before, lib, 0, 0)).toBe(false)
    lib.docs = lib.docs.map((d) => (d.id === 'b' ? { ...d, title: 'New' } : d))
    expect(libraryWriteChanged(before, lib, 0, 0)).toBe(true)
  })

  it('still counts an indexed cell write in the shared array', () => {
    const lib = { docs: [row('a')], folders: [] as unknown[] }
    const before = { docs: lib.docs, folders: lib.folders }
    const draft = createLibraryWriteDraft(lib)
    draft.begin()
    draft.replaceDoc('a', (d) => ({ ...d, title: 'Starred' }))
    draft.commit()
    // `before.docs` and `lib.docs` are the same array, so rows cannot see
    // the cell write; the counter is the half of the rule that does.
    expect(rowsIdentityChanged(before.docs, lib.docs)).toBe(false)
    expect(libraryWriteChanged(before, lib, 0, draft.writes())).toBe(true)
  })
})

describe('a quiet start-up pull does not rewrite the library', () => {
  it('reconcile hands back the same rows when nothing changed', () => {
    const a = row('a'), b = row('b')
    const current = { docs: [a, b], folders: [{ id: 'f', name: 'F' }] }
    const answer = reconcileSyncWrite({
      started: [a, b],
      proposed: [a, b],
      current: current.docs,
      trashedIds: new Set<string>()
    })
    expect(answer).not.toBe(current.docs)
    expect(syncAnswerChanged(current, { docs: answer, folders: current.folders })).toBe(false)
    expect(syncAnswerChanged(current, { docs: [{ ...a }, b], folders: current.folders })).toBe(true)
    expect(syncAnswerChanged(current, { docs: [a], folders: current.folders })).toBe(true)
    expect(syncAnswerChanged(current, { docs: answer, folders: [{ id: 'f', name: 'Renamed' }] })).toBe(true)
  })

  it('does not treat a watermark-only answer as a reason to write', () => {
    const current = { docs: [row('a')], folders: [] as unknown[] }
    expect(syncAnswerChanged(current, { docs: [...current.docs], folders: current.folders })).toBe(false)
    expect(rowsIdentityChanged(current.folders, [])).toBe(false)
  })

  it('the store asks the gate before the atomic write and returns the disk rows', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain("import { syncAnswerChanged } from '../../shared/syncWriteChanged'")
    expect(store).toContain('const current = libraryForWrite()')
    expect(store).toContain('const answer = reconcile(current)')
    expect(store).toContain('if (!syncAnswerChanged(current, answer))')
    expect(store).toContain('return { docs: current.docs, folders: current.folders, trashedIds: answer.trashedIds }')
    expect(store).toContain('await atomicWriteLibraryAsync({')
    expect(read('electron/main/smoke.ts')).toContain('if (!syncAnswerChanged(current, answer))')
  })
})

describe('a blur on an unchanged note does not rewrite years of text', () => {
  it('answers on presence and on the value itself', () => {
    const table = { a: 'first', b: 4 }
    expect(tableEntryChanged(table, 'a', 'first')).toBe(false)
    expect(tableEntryChanged(table, 'a', 'second')).toBe(true)
    expect(tableEntryChanged(table, 'b', 4)).toBe(false)
    expect(tableEntryChanged(table, 'b', 5)).toBe(true)
    expect(tableEntryChanged(table, 'missing', 'new')).toBe(true)
    expect(tableEntryChanged(table, 'a', undefined)).toBe(true)
    expect(tableEntryChanged(table, 'missing', undefined)).toBe(false)
    expect(tableEntryChanged({}, 'x', '')).toBe(true)
  })

  it('both queued doors use the skip answer at the chain head', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain("import { tableEntryChanged } from '../../shared/tableEntryChanged'")
    expect(store).toContain('if (!tableEntryChanged(notes, docId, value || undefined)) return SKIP_JSON_WRITE')
    expect(store).toContain('if (!tableEntryChanged(reading, docId, next)) return SKIP_JSON_WRITE')
    expect(store).toContain('const next = normalizeReadingPage(page)')
    expect(store).toContain("import { normalizeReadingPage } from '../../shared/readingPage'")
  })
})

describe('a hundred pointer moves still draw one rectangle per frame', () => {
  /** The formula that used to live inside `onMove`. */
  const oldRect = (
    start: { x: number; y: number },
    end: { x: number; y: number },
    box: { width: number; height: number }
  ) => ({
    x: Math.min(start.x, end.x) / box.width,
    y: Math.min(start.y, end.y) / box.height,
    w: Math.abs(end.x - start.x) / box.width,
    h: Math.abs(end.y - start.y) / box.height
  })

  it('answers the same rectangle as the inline rule, in both directions', () => {
    const box = { width: 600, height: 800 }
    const starts = [{ x: 10, y: 20 }, { x: 500, y: 700 }, { x: 300, y: 400 }]
    const ends = [{ x: 500, y: 700 }, { x: 10, y: 20 }, { x: 300, y: 400 }]
    for (const start of starts) {
      for (const end of ends) {
        expect(dragRectFor(start, end, box)).toEqual(oldRect(start, end, box))
      }
    }
    expect(dragRectFor({ x: 0, y: 0 }, { x: 300, y: 400 }, box))
      .toEqual({ x: 0, y: 0, w: 0.5, h: 0.5 })
  })

  it('never answers Infinity or NaN for a zero-sized page box', () => {
    const rect = dragRectFor({ x: 0, y: 0 }, { x: 10, y: 20 }, { width: 0, height: 0 })
    expect(Object.values(rect).every(Number.isFinite)).toBe(true)
  })

  it('a burst of schedules publishes only the last point of one frame', () => {
    const callbacks = new Map<number, () => void>()
    let nextId = 0
    const published: number[] = []
    let point = 0
    const frames = createFrameSchedule(
      (run) => { const id = ++nextId; callbacks.set(id, run); return id },
      (id) => callbacks.delete(id),
      () => published.push(point)
    )
    for (let i = 0; i < 12; i++) { point = i; frames.schedule() }
    expect(callbacks.size).toBe(1)
    const flush = () => { for (const run of [...callbacks.values()]) { callbacks.clear(); run() } }
    flush()
    expect(published).toEqual([11])
    for (let i = 12; i < 24; i++) { point = i; frames.schedule() }
    flush()
    expect(published).toEqual([11, 23])
    frames.dispose()
    expect(callbacks.size).toBe(0)
  })

  it('the viewer publishes from a frame and commits the latest point on release', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { dragRectFor } from '../lib/dragRect'")
    expect(viewer).toContain('const dragNext = useRef<Rect | null>(null)')
    expect(viewer).toContain('dragFrames.schedule()')
    expect(viewer).toContain('useEffect(() => () => dragFrames.dispose(), [dragFrames])')
    expect(viewer).toContain('const drawn = dragNext.current ?? drag')
    expect(viewer).not.toContain('x: Math.min(dragStart.current.x')
    expect(read('tsconfig.node.json')).toContain('"src/lib/dragRect.ts"')
  })

  it('the single page reads the one annotation index instead of filtering', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const pageAnns = annsByPageNumber.get(page) ?? NO_PAGE_ANNOTATIONS')
    expect(viewer).not.toContain('const pageAnns = annsOn(page)')
    expect(viewer.indexOf('const annsByPageNumber = useMemo('))
      .toBeLessThan(viewer.indexOf('const pageAnns ='))
    expect(viewer).toContain('(content.annsByPageNumber.get(n) ?? NO_PAGE_ANNOTATIONS).map(')
  })

  it('the memoised reader keeps its open-paper delegate across a whole-library write', () => {
    const app = readAppSource(read)
    expect(app).toContain('const d = docsByIdRef.current.get(id)')
    expect(app).toContain('}, [openPaper])')
    expect(app).toContain('const batchExportItems = useMemo<MenuItem[]>')
    expect(app).toContain('items={batchExportItems}')
    expect(app).toContain('query={deferredQuery}')
    expect(app).toContain('searching={deferredQuery !== query}')
  })
})

describe('cards, marks and short windows', () => {
  it('a card taller than the window is clamped to the top gap', () => {
    const anchor = { top: 40, bottom: 64, left: 10, width: 120, height: 24 }
    const card = { top: 0, bottom: 900, left: 0, width: 200, height: 900 }
    expect(spotFor(anchor, card, { width: 1366, height: 768 })).toEqual({ top: GAP, left: 10 })
  })

  it('the menu owns the scroll that keeps its last choices reachable', () => {
    const block = read('src/styles/layout.css').slice(
      read('src/styles/layout.css').indexOf('.menu-pop {')
    ).slice(0, 900)
    expect(block).toContain('max-height: calc(100vh - 8px)')
    expect(block).toContain('overflow-y: auto')
    expect(block).toContain('overscroll-behavior: contain')
  })

  it('the result list says when its answer is still settling', () => {
    const results = read('src/components/SearchResults.tsx')
    expect(results).toContain('searching?: boolean')
    expect(results).toContain('aria-busy={searching || undefined}')
    expect(results).toContain('const q = normaliseQuery(query)')
  })
})
