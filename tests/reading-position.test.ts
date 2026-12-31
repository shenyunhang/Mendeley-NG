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
    expect(src).toContain('if (!answer?.ok) report()')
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
    expect(src).toContain('if (!positionReady) return\n    const id = doc.id\n    const at = page')
    expect(src).toContain('const positionReady = !!openingKey && openedAt === openingKey')
    expect(src).toContain('exitPosition.current = positionReady ? { id: doc.id, at: page } : null')
    expect(src).toMatch(/const position = exitPosition\.current\s+if \(position\) savePosition\(position\.id, position\.at\)/)
    expect(src).not.toContain('savePosition(idRef.current, pageRef.current)')
    expect(src).not.toContain('const id = idRef.current')
    expect(src).not.toContain('const p = pageRef.current')
  })

  it('加载身份、页数和记忆位置就绪后才允许保存，笔记退出保存不受页码门控', () => {
    const src = viewer()
    expect(src).toContain('const currentPdf = loaded?.identity === readerIdentity ? loaded : null')
    expect(src).toContain('const openingKey = resumeReady && doc.localPdf && pdf && numPages && !err')
    expect(src).toContain('if (!openingKey || openingKey === openedAt) return')
    const exit = src.slice(src.indexOf('const onExit = () => {'), src.indexOf("window.addEventListener('beforeunload'"))
    expect(exit).toContain('if (position) savePosition(position.id, position.at)')
    expect(exit).toContain('flushNoteRef.current()')
    expect(exit).not.toContain('return')
  })

  it('the restore still reads the same resumeRef the writes keep current', () => {
    const src = viewer()
    expect(src).toContain('resumeRef.current[doc.id] ?? 1')
    expect(src).toContain('.loadReading()')
  })
})
