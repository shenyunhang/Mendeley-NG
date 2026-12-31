import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { paperTitleLine } from '../src/lib/paperTitleLine'
import { FAILURE } from '../shared/failures'

/** The main-process write doors and the truncated result head both need
 *  source-level guards: their wiring is exercised by the smoke run against a
 *  real window, while the pure answers are checked here. */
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

describe('the full line behind a clipped result title', () => {
  it('joins the name with the same year and source the row shows', () => {
    expect(paperTitleLine({ title: 'A Title', year: 2021, source: 'Nature' }))
      .toBe('A Title 2021 · Nature')
    expect(paperTitleLine({ title: 'A Title', source: 'Nature' }))
      .toBe('A Title Nature')
    expect(paperTitleLine({ title: 'A Title' })).toBe('A Title')
  })

  it('never invents a separator for missing halves', () => {
    expect(paperTitleLine(undefined)).toBe('')
    expect(paperTitleLine({})).toBe('')
    expect(paperTitleLine({ title: '', year: null, source: '  ' })).toBe('')
    expect(paperTitleLine({ title: '  Padded  ', source: '  Journal  ' }))
      .toBe('Padded Journal')
  })

  it('keeps reader data verbatim instead of sending it through a dictionary', () => {
    expect(paperTitleLine({ title: '设置', source: '笔记' })).toBe('设置 笔记')
  })
})

describe('notes and reading position write through one fresh-read chain', () => {
  it('the IPC doors await the async store functions', () => {
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('await setNoteAsync(docId, text)')
    expect(marks).toContain('await setReadingAsync(docId, page)')
    expect(marks).not.toContain('saveReading(reading)')
  })

  it('both store doors read the table inside the write chain', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('async function readTableJsonAsync(')
    expect(store).toContain('await queueJsonTransform(notesFile(),')
    expect(store).toContain('}, 1, undefined, assertNotesBytes)')
    expect(store).toContain("isWithinByteCap(Buffer.byteLength(text, 'utf-8'), MAX_LOCAL_TABLE_BYTES)")
    expect(store).toContain('await queueJsonTransform(readFile(),')
    expect(store).toContain('const raw = await readTableJsonAsync(readFile())')
    // 严格校验和归一化现在只走一趟。
    expect(store).toContain('const reading = readingFromRaw(raw, true)')
    expect(store).toContain("else if (strict) throw new Error('reading.json 含无效阅读位置，原阅读位置未被替换。')")
    // A dangling symlink remains an existing directory entry on the async
    // read too; treating it as a first run would replace someone's file.
    expect(store).toContain('fsp.lstat(file).catch(')
  })

  it('the queue calls the transform after every earlier write has landed', () => {
    const queue = read('shared/jsonWriteQueue.ts')
    expect(queue).toContain('export function queueJsonTransform(')
    expect(queue).toContain('const value = await makeValue()')
    // 旧四参调用不会把笔记字节校验交到链头；校验和写入必须使用同一份文本。
    expect(queue).toContain('const run = enqueue(file, transform, space, tmpSuffix, checkText)')
    const serialize = queue.indexOf('const text = JSON.stringify(value, null, space)')
    const check = queue.indexOf('checkText?.(text)')
    expect(serialize).toBeGreaterThan(queue.indexOf('const value = await makeValue()'))
    expect(check).toBeGreaterThan(serialize)
    expect(queue.indexOf("await fsp.writeFile(tmp, text, 'utf-8')")).toBeGreaterThan(check)
    expect(queue).toContain('if (queueAtCeiling(waiting, DEFAULT_WORK_QUEUE_LIMIT))')
    expect(queue).toContain("queueOverflowError('json-write-transform')")
    expect(queue).toContain('void run.then(retire, retire)')
    expect(queue).toContain('return run')
    expect(queue).toContain("tmpSuffix = '.tmp'")
  })

  it('turning back to page one retires the remembered page', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('delete resumeRef.current[id]')
    expect(viewer).toContain('flushReadingPosition(id, 1)')
    expect(viewer).toContain('if (!resumeRef.current[id]) return')
    expect(viewer).toContain('const want = fresh ? jumpTo!.page : resumeRef.current[doc.id] ?? 1')
  })

  it('a background measurement cannot raise the restart banner', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('ignoreFailure(FAILURE.pageMeasurementOptional, e)')
    expect(viewer).not.toMatch(/void sizeOf\(page\)\s*\n/)
    expect(FAILURE.pageMeasurementOptional).not.toMatch(/error/i)
  })

  it('one paper cannot put hundreds of annotation rows in one commit', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('g.rows.slice(0, shownRows).map(')
    expect(notes).toContain('Math.min(RESULT_PAGE_SIZE, g.rows.length)')
    expect(notes).toContain('aria-expanded={open}')
    expect(notes).toContain("className=\"ft-more\"")
    expect(notes).toContain('g.rows.length > RESULT_PAGE_SIZE')
  })
})

describe('the result head and the dense filter row keep their baseline', () => {
  it('both halves of the head truncate and the full line stays on hover', () => {
    const css = read('src/styles/overlays.css')
    const meta = css.slice(css.indexOf('.ft-meta {')).slice(0, 420)
    expect(meta).toContain('flex: 0 1 auto')
    expect(meta).toContain('text-overflow: ellipsis')
    expect(css.slice(css.indexOf('.ft-title {')).slice(0, 320)).toContain('overflow: hidden')
    expect(css).toContain('.ft-title:active {')
    expect(read('src/components/FullTextView.tsx')).toContain('title={paperTitleLine(d)}')
    expect(read('src/components/RefsView.tsx')).toContain('title={paperTitleLine(d)}')
  })

  it('the filter label reaches the 26px floor and answers the keyboard', () => {
    const css = read('src/styles/overlays.css')
    expect(css.slice(css.indexOf('.col-row label {')).slice(0, 420))
      .toContain('min-height: 26px')
    expect(css).toContain('.col-row:focus-within {')
    expect(css).toContain('.col-row label:active {')
  })
})
