/**
 * A reading position needs a live PDF and a real window to observe. These
 * guards pin the wiring instead of the timing: the debounce, the flush when
 * the document changes, and the last attempt before the window closes. The
 * reading:set handler's value shaping is covered in main-marks.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('the page the reader turned to is not lost', () => {
  const viewer = () => read('src/components/PdfViewer.tsx')

  it('writes through one door from the timer, the cleanup and beforeunload', () => {
    const src = viewer()
    expect(src).toContain('const savePosition = useCallback(')
    expect(src).toContain('if (at <= 1) {')
    expect(src).toContain('delete resumeRef.current[id]')
    expect(src).toContain('flushReadingPosition(id, 1)')
    expect(src).toContain('resumeRef.current[id] = at')
    expect(src).toContain('flushReadingPosition(id, at)')
    expect(src).toContain('void localAckAnswer(window.api.setReading(id, at))')
    expect(src).toContain('if (!answer?.ok) reportFailure(FAILURE.readingPosition)')
    expect(src).toContain(
      'setTimeout(() => savePosition(id, at), READING_POSITION_PERSIST_DEBOUNCE_MS)'
    )
    expect(src).toContain("window.addEventListener('beforeunload', onExit)")
    expect(src).toContain("window.removeEventListener('beforeunload', onExit)")
    expect(src).toContain('onExit()')
  })

  it('flushes on a document switch but only re-arms on a page turn', () => {
    const src = viewer()
    expect(src).toContain('if (currentDocId.current !== id) savePosition(id, at)')
    expect(src).toContain('clearTimeout(t)')
  })

  it('captures the id and page in the effect closure, not from the refs', () => {
    const src = viewer()
    expect(src).toContain('const id = doc.id')
    expect(src).toContain('const at = page')
    // idRef/pageRef still serve the keyboard handler and the exit save, but
    // a delayed write must not resolve against the *next* document's values.
    expect(src).not.toContain('const id = idRef.current')
    expect(src).not.toContain('const p = pageRef.current')
  })

  it('the restore still reads the same resumeRef the writes keep current', () => {
    const src = viewer()
    expect(src).toContain('resumeRef.current[doc.id] ?? 1')
    expect(src).toContain('.loadReading()')
  })
})
