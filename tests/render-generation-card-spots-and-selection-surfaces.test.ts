/**
 * Three surfaces that were still answering from an older frame:
 *
 * - the single-page reader shared one canvas and one text layer between an
 *   old cached draw and the page now on screen;
 * - the citation card re-rendered the whole reader on every resize event;
 * - the virtualised result cards never scrolled to a selection moved by the
 *   keyboard, and the notes pane copied a different label than it showed.
 *
 * The pure answers live in `renderGeneration`, `cardSpot`, `frameSchedule` and
 * `virtualSelection`; the rest of the file pins their wiring in the renderer.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  createRenderGeneration,
  stillRender
} from '../src/lib/renderGeneration'
import { createFrameSchedule } from '../src/lib/frameSchedule'
import { createCardSpotter, sameSpot, spotState, type Spot } from '../src/lib/cardSpot'
import {
  buildSelectionIndex,
  createSelectionFollower,
  selectionScrollTarget
} from '../src/lib/virtualSelection'
import { makeTranslator } from '../src/lib/i18n'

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

describe('the reader only lets the newest draw touch shared layers', () => {
  it('a claim is stale as soon as a later draw begins', () => {
    const gen = createRenderGeneration()
    const first = gen.begin()
    expect(gen.isCurrent(first)).toBe(true)
    const second = gen.begin()
    expect(gen.isCurrent(first)).toBe(false)
    expect(gen.isCurrent(second)).toBe(true)
    const still = stillRender(gen, first)
    expect(still()).toBe(false)
    gen.invalidate()
    expect(gen.isCurrent(second)).toBe(false)
  })

  it('invalidate retires an in-flight draw without claiming one', () => {
    const gen = createRenderGeneration()
    const id = gen.begin()
    const still = stillRender(gen, id)
    gen.invalidate()
    expect(still()).toBe(false)
    expect(gen.isCurrent(gen.begin())).toBe(true)
    expect(still()).toBe(false)
  })

  it('a late cached draw stops at every await boundary, unlike the old uncached-only guard', async () => {
    // A hand-ordered interleaving of the four awaits in `render()`: getPage,
    // the prefetched bitmap, the text content and the post-layer writes.
    const gen = createRenderGeneration()
    const order: string[] = []
    const draw = async (label: string) => {
      const id = gen.begin()
      const still = stillRender(gen, id)
      for (const step of ['getPage', 'flight', 'text', 'warm']) {
        await Promise.resolve()
        if (!still()) return order.push(`${label}:stopped-at-${step}`)
        order.push(`${label}:${step}`)
      }
      return order.push(`${label}:done`)
    }
    const old = draw('old')
    // Start the new draw before the old one resumes from getPage.
    const id = gen.begin()
    expect(gen.isCurrent(id)).toBe(true)
    await old
    expect(order).toEqual(['old:stopped-at-getPage'])
    // A draw that is not overtaken still completes every step.
    order.length = 0
    await draw('solo')
    expect(order).toEqual([
      'solo:getPage', 'solo:flight', 'solo:text', 'solo:warm', 'solo:done'
    ])
  })

  it('the render effect claims before the first await and retires on cleanup', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const generation = useRef(createRenderGeneration())')
    expect(viewer).toContain('const id = gen.begin()')
    expect(viewer).toContain('const still = stillRender(gen, id)')
    expect(viewer).toContain("return () => generation.current.invalidate()")
    // getPage, the joined bitmap, both cached/uncached branches, and the text
    // layer are all guarded; the old single `renderId` is gone.
    expect(viewer).not.toContain('renderId.current')
    expect((viewer.match(/if \(!still\(\)\) return/g) ?? []).length).toBeGreaterThanOrEqual(8)
    expect((viewer.match(/layerRef\.current, still\)/g) ?? []).length).toBe(2)
    const textLayer = read('src/lib/pdftext.ts')
    expect(textLayer).toContain('still?: () => boolean')
    expect(textLayer).toContain('if (!layer || (still && !still())) return')
    expect(textLayer).toContain('const tc = await boundedPdfPageRead(() => pg.getTextContent())')
    expect(textLayer).toContain('if (still && !still()) return')
  })
})

describe('one placement reading per frame, and no render for an unchanged spot', () => {
  it('many events in one frame ask for one reading', () => {
    let frame = 0
    let pending: (() => void) | null = null
    const cancel = vi.fn()
    const run = vi.fn()
    const schedule = createFrameSchedule(
      (cb) => {
        frame++
        pending = cb
        return frame
      },
      cancel,
      run
    )
    schedule.schedule()
    schedule.schedule()
    schedule.schedule()
    expect(frame).toBe(1)
    expect(run).not.toHaveBeenCalled()
    pending!()
    expect(run).toHaveBeenCalledTimes(1)
    schedule.schedule()
    expect(frame).toBe(2)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('dispose cancels the pending frame and a later schedule is a new one', () => {
    let frame = 0
    let pending: (() => void) | null = null
    const cancel = vi.fn()
    const run = vi.fn()
    const schedule = createFrameSchedule(
      (cb) => {
        frame++
        pending = cb
        return frame
      },
      cancel,
      run
    )
    schedule.schedule()
    schedule.dispose()
    expect(cancel).toHaveBeenCalledWith(1)
    pending!()
    expect(run).not.toHaveBeenCalled()
    schedule.schedule()
    expect(frame).toBe(2)
  })

  it('spotState keeps the previous object when the coordinates did not move', () => {
    const prev: Spot = { top: 10, left: 20 }
    expect(spotState(prev, { top: 10, left: 20 })).toBe(prev)
    const moved = { top: 11, left: 20 }
    expect(spotState(prev, moved)).toBe(moved)
    expect(spotState(null, moved)).toBe(moved)
    expect(spotState(prev, null)).toBeNull()
    expect(spotState(null, null)).toBeNull()
    expect(sameSpot(prev, moved)).toBe(false)
  })

  it('a resize storm renders one spot, not one object per event', () => {
    const renders: Array<Spot | null> = []
    let state: Spot | null = null
    const setSpot = (answer: (prev: Spot | null) => Spot | null) => {
      const next = answer(state)
      if (next === state) return
      state = next
      renders.push(next)
    }
    const readBoxes = vi.fn(() => ({
      anchor: { top: 10, bottom: 30, left: 40, width: 20, height: 20 },
      card: { top: 10, bottom: 90, left: 40, width: 120, height: 80 },
      view: { width: 800, height: 600 }
    }))
    const spotter = createCardSpotter(
      readBoxes,
      (next) => setSpot((prev) => spotState(prev, next)),
      () => {}
    )
    spotter.measure()
    for (let i = 0; i < 6; i++) spotter.resize()
    expect(readBoxes).toHaveBeenCalledTimes(7)
    expect(renders).toEqual([{ top: 34, left: 40 }])
    spotter.dispose()
    spotter.resize()
    expect(readBoxes).toHaveBeenCalledTimes(7)
  })

  it('the citation card wires both the comparator and the frame schedule', () => {
    const hook = read('src/lib/hooks/useCiteCard.ts')
    expect(hook).toContain('createFrameSchedule(')
    expect(hook).toContain('(next) => setSpot((prev) => spotState(prev, next))')
    expect(hook).toContain('() => spotter.follow()')
    expect(hook).toContain('const schedule = () => frames.schedule()')
    expect(hook).toContain("window.addEventListener('scroll', schedule, true)")
    expect(hook).toContain('frames.dispose()')
  })
})

describe('the virtualised answer follows the keyboard selection', () => {
  it('one id to index pass matches findIndex, including a re-sort', () => {
    const docs = [{ id: 'c' }, { id: 'a' }, { id: 'b' }]
    const index = buildSelectionIndex(docs)
    expect([...index]).toEqual([['c', 0], ['a', 1], ['b', 2]])
    for (const id of ['a', 'b', 'c', 'missing']) {
      expect(selectionScrollTarget(index, id)).toBe(
        docs.findIndex((d) => d.id === id) === -1 ? null : docs.findIndex((d) => d.id === id)
      )
    }
    expect(selectionScrollTarget(index, null)).toBeNull()
    expect([...buildSelectionIndex([{ id: 'x' }, { id: 'x' }])]).toEqual([['x', 1]])
  })

  it('a changed answer does not steal the scroll position', () => {
    const follow = createSelectionFollower('a')
    const index = buildSelectionIndex([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    // The id the pane was mounted with is the baseline, not a navigation.
    expect(follow(index, 'a')).toBeNull()
    // Same selection, new answer with the paper at a different index: this is
    // a keystroke, not an arrow key, so the pane stays where it is.
    const reordered = buildSelectionIndex([{ id: 'c' }, { id: 'b' }, { id: 'a' }])
    expect(follow(reordered, 'a')).toBeNull()
    expect(follow(reordered, 'c')).toBe(0)
    expect(follow(reordered, null)).toBeNull()
    expect(follow(reordered, 'c')).toBe(0)
    expect(follow(reordered, 'missing')).toBeNull()
  })

  it('both virtual lists use the one index App builds and the shared rule', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain("import { selectionScrollTarget } from '../lib/virtualSelection'")
    expect(table).toContain('indexById: Map<string, number>')
    expect(table).toContain('const i = selectionScrollTarget(indexById, selectedId)')
    const results = read('src/components/SearchResults.tsx')
    for (const file of [table, results]) {
      expect(file).not.toContain('buildSelectionIndex(docs)')
      expect(file).toContain('  indexById,')
      expect(file).toContain("v.scrollToIndex(i, { align: 'auto' })")
      expect(file).toContain('}, [selectedId, indexById, v])')
    }
    expect(results).toContain("import { createSelectionFollower } from '../lib/virtualSelection'")
    expect(results).toContain('const follower = useRef(createSelectionFollower(selectedId))')
    expect(results).toContain('const i = follower.current(indexById, selectedId)')
    const app = readAppSource(read)
    expect((app.match(/indexById=\{filteredIndex\}/g) ?? [])).toHaveLength(2)
    expect((app.match(/documentIndexes\.rowNumbers\(filtered\)/g) ?? [])).toHaveLength(1)
  })
})

describe('the interface word is shown, copied and filtered in one language', () => {
  it('the English dictionary names the two fallback labels', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(en('高亮')).toBe('Highlight')
    expect(en('笔记')).toBe('Note')
    expect(zh('高亮')).toBe('高亮')
  })

  it('copy and filter use the same translated label as the row', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('title={labels.text}')
    expect(notes).toContain('labelCache.labelsFor(r, tr, shownAnnotationLabel)')
    expect(notes).toContain('`${shownAnnotationLabel(r.a, tr)}\\t${r.doc?.title ?? \'\'}\\tp${r.page}`')
    expect(notes).toContain('[sorted, deferredQuery, tr]')
    // the haystack moved with the filter rule into the pure module
    expect(read('src/lib/notesRows.ts')).toContain('[label(a), a.note ?? \'\'')
    expect(notes).toContain('if (aliveRef.current && ok) flashCopied')
  })

  it('toolbar menu items keep the 26px target when the font shrinks', () => {
    const css = read('src/styles/layout.css')
    const from = css.indexOf('.menu-item {')
    const block = css.slice(from, css.indexOf('}', from))
    expect(block).toContain('min-height: 26px')
    expect(block).toContain('box-sizing: border-box')
  })
})

describe('the always-mounted chrome truly gets stable callbacks', () => {
  const EXTRA = [
    'onSync', 'onImportPdfs', 'onExportBib', 'onExportRis', 'onExportEndnote',
    'onScope', 'onQuery', 'onToggleFilter', 'onSaveView', 'onApplyView',
    'onDeleteView', 'onTrash', 'onSaveSearch', 'onRefreshCitationCounts',
    'onTheme', 'onThemeSystem'
  ]

  it('every remaining unstable toolbar callback is a fixed delegate', () => {
    const app = readAppSource(read)
    const from = app.indexOf('  const chrome = chromeDelegates.current ??= {')
    const body = app.slice(from, app.indexOf('\n  }\n', from))
    for (const name of EXTRA) {
      expect(app, name).toContain(`${name}={chrome.${name}}`)
      expect(body, name).toContain(`${name}: (`)
      const line = body.split('\n').find((l) => l.trim().startsWith(`${name}: (`)) ?? ''
      expect(line, name).toContain('chromeLive.current.')
    }
  })

  it('the live object carries the closures a press must see', () => {
    const app = readAppSource(read)
    const from = app.indexOf('  const chromeLive = useRef({')
    const block = app.slice(from, app.indexOf('  const chromeDelegates', from))
    for (const name of [
      'syncAndFetchPdfs', 'importPickedPdfs', 'exportBib', 'exportRis',
      'exportEndnote', 'onScope', 'onQuery', 'toggleFilter', 'saveView',
      'applyView', 'deleteView', 'openTrash', 'saveSearch', 'toggleTheme',
      'followSystemTheme', 'refreshCitationCounts'
    ]) {
      expect(block, name).toContain(name)
    }
    expect(block).toContain('chromeLive.current = {')
  })

  it('the toolbar block still has no inline arrows', () => {
    const app = readAppSource(read)
    const from = app.indexOf('      <Toolbar\n')
    const to = app.indexOf('      />\n', from)
    const block = app.slice(from, to)
    expect(block).not.toContain('={() =>')
    expect(block).toContain('onSettings={toggleSettings}')
    expect(block).toContain('onCiteStyle={selectCiteStyle}')
    expect(block).toContain('onView={selectView}')
  })
})
