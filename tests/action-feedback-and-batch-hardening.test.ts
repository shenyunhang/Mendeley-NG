import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Source-level cover for the round that closed the last visible-failure and
 * bounded-batch gaps. The UI driving itself lives in the smoke run; these
 * guards are about the shape of the wiring, so a future refactor cannot
 * quietly reintroduce a silent resolved failure or a quadratic whole-library
 * map.
 */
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

const app = () => readAppSource(read)
const toolbar = () => read('src/components/Toolbar.tsx')
const viewer = () => read('src/components/PdfViewer.tsx')
const details = () => read('src/components/DetailsPanel.tsx')

describe('update commands answer for resolved failures too', () => {
  it('the menu reads both verdict shapes and keeps the action name a dictionary key', () => {
    expect(toolbar()).toContain("const what = t(installing ? '安装更新' : '检查更新')")
    expect(toolbar()).toContain('updateInstallAnswer(window.api.installUpdate()).then((r) => (r.ok ? null : r))')
    expect(toolbar()).toContain('updateCheckAnswer(window.api.checkUpdate()).then((r) => r.error ?? null)')
    expect(toolbar()).toContain('if (failure) p.onErr(friendlyError(failure, what, t))')
    expect(toolbar()).not.toContain('void call.catch(')
  })
})

describe('whole-library batches stay bounded and linear', () => {
  it('folder membership uses sets instead of includes over every row', () => {
    const src = app()
    // The old `failedLabels` set keyed on titles: a failed row dropped every
    // successful namesake from `moved`. Identity now comes from `failedItems`,
    // the objects runBatch returns for exactly this purpose.
    expect(src).toContain('const moved = succeededIds(todo, failedItems)')
    expect(src).not.toContain('const failedLabels = new Set(failed)')
    expect(src).toContain('const movedSet = new Set(moved)')
    expect(src).toContain('mapDocumentSetAnswer(docs, movedSet, (d) =>')
    expect(src).not.toContain('moved.includes(d.id)')
    // The tree's drop delegate reads the current rows through a live ref, so
    // its identity no longer changes with `docs` and memo(FolderTree) holds.
    expect(src).toContain('docsLive.current.filter((d) => droppedIds.has(d.id))')
    expect(src).toContain('const docsLive = useRef(docs)')
  })

  it('both undo paths go through the same bounded pool as the forward batch', () => {
    const src = app()
    // A registration now ends with the two workload counts its inverse batch
    // will need, so the opening line is the stable thing to count.
    expect((src.match(/pushUndo\(/g) ?? []).length).toBe(6)
    expect(src).toMatch(/await runBatch\(\s*moved,/)
    expect(src).toMatch(/await runBatch\(\s*changed,/)
    expect(src).not.toContain('changed.map((d) => window.api.patchDoc')
  })

  it('download progress uses the twenty-step ceiling of every cloud batch', () => {
    const src = app()
    expect(src).toContain('BATCH_PROGRESS_STEPS, DOWNLOAD_FLUSH_EVERY')
    expect(src).toContain('const every = progressEvery(need.length, BATCH_PROGRESS_STEPS)')
    expect(src).toContain('if (shouldPublishProgress(done, need.length, every))')
    expect(src).toContain('if (done % DOWNLOAD_FLUSH_EVERY === 0) flush()')
  })
})

describe('a page number is one edit, not one render per keystroke', () => {
  it('the box keeps a draft and commits on Enter or blur', () => {
    const src = viewer()
    expect(src).toContain("useEffect(() => setPageDraft(String(page)), [page])")
    expect(src).toContain('const commitPageDraft = () => {')
    expect(src).toContain('value={pageDraft}')
    expect(src).toContain('onChange={(e) => setPageDraft(clipInputText(e.target.value, PAGE_DRAFT_CAP).text)}')
    expect(src).toContain('maxLength={PAGE_DRAFT_CAP}')
    expect(src).toContain('onBlur={commitPageDraft}')
    expect(src).toContain('if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft(); paneRef.current?.focus() }')
    expect(src).toContain("else if (e.key === 'Escape')")
    expect(src).toContain('inputMode="numeric"')
    expect(src).not.toMatch(/value=\{page\}\s+aria-label=/)
  })
})

describe('the flag checkboxes answer one press with one request', () => {
  it('an in-flight patch disables both boxes and says so', () => {
    const src = details()
    expect(src).toContain('const [flagsBusy, setFlagsBusy] = useState(false)')
    expect(src).toContain('if (flagsBusy) return')
    expect(src).toContain('setFlagsBusy(true)')
    expect(src).toContain('if (scope.current.isCurrent(id, at)) setFlagsBusy(false)')
    expect(src).toContain('aria-busy={flagsBusy}')
    expect(src.match(/disabled=\{flagsBusy\}/g)).toHaveLength(2)
    expect(src).toContain("flagsBusy ? t('保存中…')")
  })
})

describe('small clickable controls keep the 26px baseline', () => {
  it('swatches keep a small chip inside a full-size target', () => {
    const css = read('src/styles/first-run.css')
    expect(css).toMatch(/\.swatch \{\s*[^}]*width: 26px;\s*height: 26px;\s*padding: 5px;\s*background-clip: content-box;/)
    expect(css).toMatch(/\.cite-open \{[^}]*min-height: 26px;/)
    expect(css).toMatch(/\.cite-open \{[^}]*padding: 4px 8px;/)
  })
})
