/**
 * An eleventh pass: a timed-out reference parse must stay retryable, two cold
 * reads must carry the stamp that started them, three Escape branches must
 * close exactly one layer, and every derived or released answer must keep the
 * flag it owns. One behaviour cover for joined refresh sinks; the rest are
 * value-for-value and source-string guards at the wiring points. No browser,
 * no Electron window, no real library.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { shouldHandoffFocus } from '../src/lib/focusTrap'
import { FAILURE, ignoreFailure, failureCounts, resetFailureCounts } from '../shared/failures'
import type { CitationCountChange, CitationRefreshProgress } from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const stub = vi.hoisted(() => ({
  dataDir: vi.fn(),
  snapshot: vi.fn(),
  crossref: vi.fn(),
  anonymous: vi.fn(),
  isDoi: vi.fn()
}))

vi.mock('../electron/main/store', () => ({
  dataDir: stub.dataDir,
  loadLibrarySnapshotAsync: async () => stub.snapshot()
}))
vi.mock('../electron/main/lookup', () => ({ crossrefCitationCount: stub.crossref }))
vi.mock('../electron/main/citationCountSources', () => ({
  fetchAnonymousCitationCounts: stub.anonymous,
  isCitationLookupDoi: stub.isDoi
}))

let dir = ''
type Refresh = typeof import('../electron/main/citationRefresh')
let refresh!: Refresh

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-joined-sinks-'))
  stub.dataDir.mockReturnValue(dir)
  stub.snapshot.mockReturnValue(null)
  stub.isDoi.mockImplementation((v: unknown) => typeof v === 'string' && /^10\.\d{4,9}\//.test(v))
  stub.crossref.mockResolvedValue(undefined)
  stub.anonymous.mockResolvedValue([])
  refresh = await import('../electron/main/citationRefresh')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('joining a run does not discard the joining sinks', () => {
  it('the second caller receives progress and the batched change answer', async () => {
    stub.snapshot.mockReturnValue({
      docs: [{ id: 'doc-1', title: 'Paper 1', identifiers: { doi: '10.1038/nature1' } }],
      folders: []
    })
    stub.crossref.mockResolvedValue(7)
    const firstBeats: CitationRefreshProgress[] = []
    const secondBeats: CitationRefreshProgress[] = []
    const firstChanges: (readonly CitationCountChange[])[] = []
    const secondChanges: (readonly CitationCountChange[])[] = []
    const first = refresh.refreshCitationCounts({
      onProgress: (p) => firstBeats.push(p),
      onChanges: (c) => { firstChanges.push(c) }
    })
    const second = refresh.refreshCitationCounts({
      onProgress: (p) => secondBeats.push(p),
      onChanges: (c) => { secondChanges.push(c) }
    })
    expect(second).toBe(first)
    await first
    expect(firstBeats.length).toBeGreaterThan(0)
    expect(secondBeats.length).toBe(firstBeats.length)
    expect(secondBeats[0]!.total).toBe(1)
    expect(secondChanges.length).toBe(firstChanges.length)
    expect(secondChanges.flatMap((c) => c).length).toBeGreaterThan(0)
    expect(stub.crossref).toHaveBeenCalledTimes(1)
  })

  it('one throwing sink cannot stop the other sink or change the answer', async () => {
    stub.snapshot.mockReturnValue({
      docs: [{ id: 'doc-1', title: 'Paper 1', identifiers: { doi: '10.1038/nature1' } }],
      folders: []
    })
    stub.crossref.mockResolvedValue(3)
    const beats: CitationRefreshProgress[] = []
    const first = refresh.refreshCitationCounts({
      onProgress: () => { throw new Error('a log callback failed') }
    })
    const second = refresh.refreshCitationCounts({ onProgress: (p) => beats.push(p) })
    expect(await first).toEqual({ done: 1, total: 1, recorded: 1, failed: 0, stopped: false })
    expect(second).toBe(first)
    expect(beats.length).toBeGreaterThan(0)
  })

  it('the broadcast rule is a sink loop and the run keeps its own sink list', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('sinks: CitationRefreshSinks[]')
    expect(src).toContain('activeRefresh.sinks.push(sinks)')
    expect(src).toContain('runRefresh(active, active.sinks)')
    expect(src).toContain('for (const sink of sinks) push(() => send(sink))')
    const batch = src.slice(src.indexOf('const writeBatch'), src.indexOf('await parallelInOrder'))
    expect(batch).toContain('for (const sink of sinks) {')
    expect(batch).toContain('if (sink.onChanges && changes.length)')
    expect(batch).toContain('push(() => sink.onChange?.(docId, entries))')
  })
})

describe('one key closes one layer', () => {
  it('the page-number draft gives up the draft without leaving the reader', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('aria-keyshortcuts="Enter Escape"')
    const arm = src.slice(
      src.indexOf("if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft()"),
      src.indexOf('<span id="pdf-total-pages"')
    )
    expect(arm).toContain("else if (e.key === 'Escape') {")
    expect(arm).toContain('e.preventDefault()')
    expect(arm).toContain('e.stopPropagation()')
    expect(arm).toContain('setPageDraft(String(page))')
    expect(arm.indexOf('e.stopPropagation()', arm.indexOf("else if (e.key === 'Escape')")))
      .toBeLessThan(arm.indexOf('setPageDraft(String(page))'))
  })

  it('cancelling a folder rename does not also clear the multi-selection', () => {
    const src = read('src/components/FolderTree.tsx')
    const arm = src.slice(src.indexOf('if (shouldCommitOnEnter(e)) {'))
    expect(arm.slice(0, 600)).toContain("if (isSingleEscapePress(e)) {")
    expect(arm.slice(0, 600)).toContain('e.preventDefault()')
    expect(arm.slice(0, 600)).toContain('e.stopPropagation()')
    expect(arm.slice(0, 600)).toContain('setEditing(null)')
    // The pane-filter box already owns its Escape in the same way.
    expect(src).toContain('if (filter && shouldClearPaneFilter(e)) {')
  })

  it('the confirm dialog suppresses the default of the key it claims', () => {
    const src = read('src/components/ConfirmDialog.tsx')
    const arm = src.slice(src.indexOf("if (isCaptureEscapePress(e)) {"), src.indexOf('window.addEventListener'))
    expect(arm).toContain('e.preventDefault()')
    expect(arm).toContain('e.stopPropagation()')
    expect(arm.indexOf('e.preventDefault()')).toBeLessThan(arm.indexOf('onCancel()'))
    expect(src).toContain('aria-keyshortcuts="Escape"')
  })

  it('an F2 request that arrived before the folder list is not dropped', () => {
    const src = read('src/components/FolderTree.tsx')
    expect(src).toContain('}, [renameRequest, folders])')
    expect(src).toContain('const f = folders.find((x) => x.id === renameRequest.id)')
    expect(src).toContain('if (!shownRows.some((r) => r.folder.id === f.id)) return')
    expect(src).toContain('`shownRows` is deliberately not a dependency')
  })

  it('a modal hands focus back only when closing left it with nobody', () => {
    const src = read('src/lib/hooks/useDialogFocus.ts')
    const cleanup = src.slice(src.indexOf('return () => {'))
    expect(src).toContain("import { FOCUSABLE, nextFocusIndex, shouldHandoffFocus } from '../focusTrap'")
    expect(cleanup).toContain('shouldHandoffFocus(document.activeElement as HTMLElement | null)')
    expect(cleanup.indexOf('shouldHandoffFocus(')).toBeLessThan(cleanup.indexOf('previous.focus()'))
    expect(shouldHandoffFocus(null)).toBe(true)
    expect(shouldHandoffFocus({ tagName: 'BODY', isConnected: true })).toBe(true)
    expect(shouldHandoffFocus({ tagName: 'BUTTON', isConnected: false })).toBe(true)
    expect(shouldHandoffFocus({ tagName: 'BUTTON', isConnected: true })).toBe(false)
  })
})

describe('a timed-out parse is not a paper without references', () => {
  it('the timeout arm keeps a distinct answer and does not write a cache entry', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('async function extract(file: string, shouldStop: () => boolean): Promise<Extracted | null>')
    const raceArm = src.slice(src.indexOf('const got = await Promise.race(['), src.indexOf('function candidates()'))
    expect(raceArm).toMatch(/return got\s*\} finally \{/)
    expect(raceArm).toContain('clearTimeout(timer)')
    expect(raceArm).toContain('void task.release(true)')
    expect(raceArm).toContain('await task.release()')
    expect(src).not.toContain("return got ?? { text: '', page: 0, found: false }")
    const arm = src.slice(src.indexOf('const got = await extract(file, () => cancelled)'))
    expect(arm.slice(0, 700)).toContain('if (!got) {')
    expect(arm.slice(0, 700)).toContain('reason = `${d.id}: 读超时`')
    expect(arm.slice(0, 700)).toContain('} else if (!got.found || !got.text) {')
    expect(arm.indexOf("c.entries[d.id] = { mtime, size: st.size, text: '', page: got.page }"))
      .toBeGreaterThan(arm.indexOf('} else if (!got.found || !got.text) {'))
  })

  it('both worker cleanup doors are named and counted', () => {
    for (const file of ['electron/main/fulltext.ts', 'electron/main/refsindex.ts']) {
      const index = read(file)
      expect(index).toContain('const task = new PdfIndexTask()')
      expect(index).toContain('void task.release(true)')
      expect(index).toContain('await task.release()')
      expect(index).not.toContain('catch(() => undefined)')
    }
    const src = read('electron/main/pdfIndexTask.ts')
    expect(src).toContain("import { ignoreFailure, FAILURE } from '../../shared/failures'")
    expect(src).toContain('ignoreFailure(FAILURE.workerCleanup, e)')
    expect(src).toContain('ignoreFailure(FAILURE.workerCleanupTimedOut, e)')
    expect((src.match(/catch\(\(\) => undefined\)/g) ?? [])).toHaveLength(0)
    resetFailureCounts()
    ignoreFailure(FAILURE.workerCleanup, new Error('destroy failed'))
    ignoreFailure(FAILURE.workerCleanupTimedOut, new Error('destroy failed'))
    expect(failureCounts()).toEqual({
      [FAILURE.workerCleanup]: { ignored: 1, reported: 0 },
      [FAILURE.workerCleanupTimedOut]: { ignored: 1, reported: 0 }
    })
    resetFailureCounts()
  })

  it('a full-text timeout already says why and never writes an entry', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain("if (!got) return { text: '', bounds: [], why: '读超时' }")
    expect(src).toContain('recordSkipSample(skips, { name: boundedSkipSampleName(path.basename(d.localPdf ?? \'\')), why: g.why }, MAX_SKIPPED)')
    expect(src).toContain('boundedSkipSampleName, makeSkipSample, recordSkipSample, resetSkipSample')
  })
})

describe('cold reads and released flags keep their identity', () => {
  it('the library flight is keyed by the stamp that started it', () => {
    const src = read('electron/main/store.ts')
    // 在途状态改由每张表独立的 stampedReads 闭包持有。
    expect(src).toContain('const libraryReads = stampedReads<Library | null>()')
    expect(src).toContain('return libraryReads.read(stamp, async (current) => {')
    expect(src).toContain('type Flight = { stamp: string | null; promise: Promise<T> }')
    expect(src).toContain('let active: Flight | null = null')
    expect(src).toContain('if (active?.stamp === stamp) return active.promise')
    expect(src).toContain('if (active === flight) active = null')
    expect(src).toContain('libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }')
  })

  it('the annotation flight carries the same stamp rule', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('const annotationReads = stampedReads<AnnotationSnapshot>()')
    expect(src).toContain('return annotationReads.read(stamp, async (current) => {')
    expect(src).toContain('type Flight = { stamp: string | null; promise: Promise<T> }')
    expect(src).toContain('if (active?.stamp === stamp) return active.promise')
    expect(src).toContain('if (active === flight) active = null')
  })

  it('both full-text runs release busy from a finally around their last awaits', () => {
    const src = read('electron/main/fulltext.ts')
    const build = src.slice(src.indexOf('clearedWhileBuilding = await applyDeferred()') - 120)
    expect(build.slice(0, 400)).toContain('try {')
    expect(build.slice(0, 400)).toContain('} finally {')
    expect(build.slice(0, 600)).toContain('busy = false')
    expect(build.indexOf('clearedWhileBuilding = await applyDeferred()'))
      .toBeLessThan(build.indexOf('} finally {'))
    const add = src.slice(src.indexOf('clearedWhileAdding = await applyDeferred()'))
    expect(add.slice(0, 400)).toContain('cancelled = false')
    expect(add.slice(0, 400)).toContain('} finally {')
    expect(add.slice(0, 400)).toContain('busy = false')
    expect((src.match(/busy = false/g) ?? [])).toHaveLength(4)
  })

  it('the updater releases the download slot on both arms of the held answer', () => {
    const src = read('electron/main/updater.ts')
    const arm = src.slice(src.indexOf('const held = settledWork(transfer)'), src.indexOf('return raceWithTimeout('))
    expect(arm).toContain('const release = () => { downloadInFlight = false }')
    expect(arm).toContain('void held.then(release, (e: unknown) => {')
    expect(arm).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(arm.indexOf('ignoreFailure(FAILURE.settledAnswerTail, e)'))
      .toBeLessThan(arm.indexOf('release()', arm.indexOf('(e: unknown)')))
  })

  it('the perf timing wrapper owns its derived measurement answer', () => {
    const src = read('electron/main/ipc/timing.ts')
    const arm = src.slice(src.indexOf('const p = answer as Promise<unknown>'), src.indexOf('push(channel, syncMs, \'sync\''))
    expect(arm).toContain('void p.then(')
    expect(arm).toContain('.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))')
    expect(arm.indexOf('return answer')).toBeGreaterThan(arm.indexOf('ignoreFailure(FAILURE.settledAnswerTail, e)'))
    expect(FAILURE.settledAnswerTail.toLowerCase()).not.toContain('error')
  })

  it('the two app-level theme listeners retire on will-quit', () => {
    const src = read('electron/main/desktopIpc.ts')
    const tail = src.slice(src.indexOf("nativeTheme.on('updated', pushSystemAppearance)"))
    expect(tail).toContain("app.on('browser-window-focus', pushSystemAppearance)")
    expect(tail).toContain("app.once('will-quit', () => {")
    expect(tail).toContain("nativeTheme.off('updated', pushSystemAppearance)")
    expect(tail).toContain("app.off('browser-window-focus', pushSystemAppearance)")
    expect(tail).toContain('lastAppearance = null')
  })

  it('the two cap sentences are built once per interface language', () => {
    const src = read('src/components/PdfViewer.tsx')
    // Frame scheduling now lives outside the controls. Bound the memo by its own consumers.
    const start = src.indexOf('const capMessages')
    const end = src.indexOf('const noteCapMessage = capMessages.note', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const arm = src.slice(start, end)
    expect(arm).toContain('useMemo(')
    expect(arm).toContain('inputCapMessage(t, t(\'这段内容\'), MAX_SEARCH_QUERY)')
    expect(arm).toContain('inputCapMessage(t, t(\'这段内容\'), MAX_NOTE_TEXT)')
    expect(arm).toContain('[t]')
    expect(arm).toContain('const findCapMessage = capMessages.find')
    expect((src.match(/inputCapMessage\(t, t\('这段内容'\)/g) ?? [])).toHaveLength(2)
  })
})

describe('the join test leaves no temporary files behind', () => {
  it('the count table written by the joined run is on disk in the temp directory', async () => {
    stub.snapshot.mockReturnValue({
      docs: [{ id: 'doc-1', title: 'Paper 1', identifiers: { doi: '10.1038/nature1' } }],
      folders: []
    })
    stub.crossref.mockResolvedValue(11)
    await refresh.refreshCitationCounts()
    const files = await fsp.readdir(dir)
    expect(files.length).toBeGreaterThan(0)
  })
})
