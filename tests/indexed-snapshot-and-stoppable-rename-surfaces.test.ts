/**
 * Source-level guards for this round: one indexed answer to "which row has
 * this id", a reader whose scroll no longer walks its highlights, a bounded
 * pool that really gives the event loop a turn, and the one long disk action
 * that finally has a stop button.
 *
 * Behaviour cover lives beside the modules: `main-ipc-files.test.ts` drives
 * the cancel channel against real files, `async-pdf-matching.test.ts` proves
 * the yield reaches a queued macrotask, and `pdf-zoom-mode.test.ts` checks
 * the measurement batches themselves.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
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

const keys = new Set(translatedKeys())

describe('one row after an await is an indexed answer', () => {
  const store = read('electron/main/store.ts')

  it('the snapshot cache builds the id index in the same pass as the parse', () => {
    expect(store).toContain('byId: Map<string, Doc>')
    expect(store).toContain('libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }')
    // A failed read, a missing file and a stamp that vanished all drop the
    // whole entry, so a stale index can never outlive the rows it describes.
    // The libuv door adds a missing-file and a failed-read drop of its own
    // (five in the file), and the
    // stamp-after-read rule keeps it from refilling a cache a write won.
    // A successful write refills it from the rows it just serialised instead.
    expect(store.match(/libCache = null/g)).toHaveLength(5)
    expect(store).toContain('if (snapshotStampStillCurrent(stamp, after))')
    expect(store).toContain('function rememberLibraryWrite(lib: Library): void')
    expect(store).toContain('rememberLibraryWrite(lib)')
  })

  it('the single-row door keeps the stamp check and never clones the library', () => {
    const block = store.slice(store.indexOf('export function libraryDocById'))
    const body = block.slice(0, block.indexOf('/** Missing is a valid first run'))
    expect(body).toContain('loadLibrarySnapshot()')
    expect(body.indexOf('loadLibrarySnapshot()')).toBeLessThan(body.indexOf('libCache?.byId.get(id)'))
    expect(body).not.toContain('libraryCopy')
    expect(body).not.toContain('.docs.find(')
  })

  it('the three hot single-row questions use the door', () => {
    const files = read('electron/main/ipc/files.ts')
    const docs = read('electron/main/ipc/docs.ts')
    expect(files).toContain('const doc = libraryDocById(docId)')
    expect(docs).toContain('const existing = libraryDocById(id)')
    expect(docs).toContain('const doc = libraryDocById(docId)')
    expect(files + docs).not.toContain('docs.find((d) => d.id === ')
    // The rename still needs the whole read-only snapshot for its plan.
    expect(files).toContain('const rows = ((await loadLibrarySnapshotAsync())?.docs ?? []).slice(0, MAX_PDF_LISTING_ENTRIES)')
  })
})

describe('scrolling no longer walks the annotation table', () => {
  it('the annotated page list is a memo and the effect only adds to it', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const annotationPageNumbers = useMemo(')
    const memo = viewer.slice(viewer.indexOf('const annotationPageNumbers = useMemo(')).slice(0, 400)
    expect(memo).toContain('for (const a of anns) for (const n of annotationPages(a)) need.add(n)')
    expect(memo).toContain('}, [anns])')
    const effect = viewer.slice(
      viewer.indexOf('const need = new Set<number>([page])'),
      viewer.indexOf('// the fitted scale depends')
    )
    expect(effect).toContain('for (const n of annotationPageNumbers) need.add(n)')
    expect(effect).toContain('}, [pdf, annotationPageNumbers, page, sizeOfBatch])')
  })

  it('the details pane releases its own gate, not the next document\'s', () => {
    const details = read('src/components/DetailsPanel.tsx')
    const block = details.slice(details.indexOf('const setFlags = async'))
      .slice(0, details.indexOf('const saveTags'))
    expect(block).toContain('if (scope.current.isCurrent(id, at)) setFlagsBusy(false)')
    expect(block).not.toMatch(/\n\s*setFlagsBusy\(false\)/)
  })
})

describe('a warm cache cannot starve the event loop', () => {
  it('all lanes share one macrotask gate and yield on checks', () => {
    const sync = read('shared/librarySync.ts')
    const pool = sync.slice(sync.indexOf('export async function keepLocalPdfPathsAsync'))
    expect(pool).toContain('let gate: Promise<void> | null = null')
    expect(pool).toContain('if (gate) {')
    expect(pool).toContain('await gate')
    expect(pool).toContain('if (++checked % LOCAL_PDF_YIELD_EVERY === 0)')
    expect(pool).toContain('setImmediate(() => {')
    expect(pool).toContain('gate = null')
    expect(sync).toContain('export const LOCAL_PDF_YIELD_EVERY = 16')
  })
})

describe('the template rename has a stop that keeps the library honest', () => {
  const files = read('electron/main/ipc/files.ts')

  it('every in-flight run owns a stop target, named by phase and released by identity', () => {
    expect(files).toContain('const activeRenameRuns = new Set<RenameRun>()')
    expect(files).toContain('const shouldApply = apply === true')
    expect(files).toContain("phase: shouldApply ? 'rename' : 'check'")
    expect(files).toContain('activeRenameRuns.add(run)')
    expect(files).toContain('activeRenameRuns.delete(run)')
    expect(files).toContain("ipcMain.handle('pdf:renameCancel'")
    expect(files).toContain('if (!activeRenameRuns.size) return { ok: false }')
    expect(files).toContain('run.stopped = true')
    expect(files).toContain('return { ok: true, phase }')
  })

  it('both pools ask about the stop and a stopped stat pass moves nothing', () => {
    expect(files.match(/if \(run\.stopped\) return null/g)).toHaveLength(2)
    expect(files).toContain('if (run.stopped) return { total: 0, renamed: 0, skipped: 0, sample: [], stopped: true }')
    // Every result is still written back: the in-flight workers really moved
    // those files, so breaking out of the result loop would lie to the cache.
    expect(files).toContain('for (let i = 0; i < results.length; i++)')
    expect(files.indexOf('Every result is applied even after a stop'))
      .toBeLessThan(files.indexOf('if (renamed) {'))
    expect(files).toContain('const wasStopped = run.stopped')
    expect(files).toContain('stopped: wasStopped')
  })

  it('both passes publish bounded progress over their own channel', () => {
    expect(files).toContain("getWin()?.webContents.send('rename:progress', p)")
    expect(files).toContain('renameProgressEvery(checkTotal)')
    expect(files).toContain('shouldReportRenameProgress(at, checkTotal, checkEvery)')
    expect(files).toContain('renameProgressEvery(applyTotal)')
    expect(files).toContain('shouldReportRenameProgress(at, applyTotal, applyEvery)')
    expect(files).toContain('if (checkDone % RENAME_YIELD_EVERY === 0) await new Promise((r) => setImmediate(r))')
    expect(files).toContain('reportCheck(checkTotal)')
    expect(files).toContain('reportApply(applyTotal)')
  })

  it('the channel crosses the preload and the renderer type', () => {
    const preload = read('electron/preload/index.ts')
    const types = read('src/global.d.ts')
    expect(preload).toContain("ipcRenderer.invoke('pdf:renameCancel')")
    expect(preload).toContain('cancelRenamePdfs: () =>')
    expect(preload).toContain('stopped?: boolean')
    expect(preload).toContain("ipcRenderer.on('rename:progress', h)")
    expect(preload).toContain("removeListener('rename:progress', h)")
    expect(types).toContain("cancelRenamePdfs: () => Promise<{ ok: boolean; phase?: RenameProgress['phase'] }>")
    expect(types).toContain('onRenameProgress: (cb: (s: RenameProgress) => void) => () => void')
    expect(types).toContain('stopped?: boolean')
  })

  it('the bar is outside the action gate, bounded and translated as whole sentences', () => {
    const app = readAppSource(read)
    expect(app).toContain('const [renameRun, setRenameRun] = useState<RenameProgress | null>(null)')
    expect(app).toContain('window.api.cancelRenamePdfs(), IPC_STATUS_TIMEOUT_MS,')
    // A local stop flag must not be reported as a network failure.
    expect(app.slice(app.indexOf('const cancelRename = async () =>'), app.indexOf('const renameStep = async (')))
      .toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(app).toContain('{renameRun && (')
    expect(app).toContain('onClick={() => void cancelRename()}')
    expect(app).toContain('r.stopped')
    expect(app).toContain("translator('已停止，重命名了 {n} 个文件', { n: r.renamed })")
    expect(app).toContain('const budgetMs = renameBudgetMs(lib?.docs?.length ?? 0, apply ? 2 : 1)')
    expect(app).toContain('if (renameProgress.current.shouldPublish(p)) setRenameRun(p)')
    expect(app).toContain('() => unresponsiveIpcError(budgetMs)')
    expect(app).toContain('ignoreFailure(FAILURE.renameStopAfterTimeout, e)')
    expect(app).toContain('preview.stopped')
    // One call site keeps the smoke run's named-duration census unchanged.
    expect(app.match(/RENAME_RESULT_MESSAGE_VISIBLE_MS/g)).toHaveLength(2)
    for (const key of [
      '已停止，重命名了 {n} 个文件',
      '正在按新模板改名本地 PDF…',
      '正在按新模板改名本地 PDF {done} / {total}…',
      '正在检查本地 PDF 文件名…',
      '正在检查本地 PDF 文件名 {done} / {total}…',
      '停下。这次只是检查，不会改动文件',
      '已停止检查文件名',
      '停下。已经改名的文件会留着',
      '停止改名失败'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(makeTranslator('en')(key)).not.toBe(key)
    }
  })
})
