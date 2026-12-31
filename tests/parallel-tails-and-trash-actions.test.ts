import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { pullPdfTail } from '../electron/main/pdfTail'
import { settledWork, takeSettled } from '../shared/settledWork'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

/**
 * The last serial waits on the main-process pull, the trash list and the PDF
 * download, plus the two destructive bin actions that used to run outside
 * the window's one action gate. The pure rules are exercised with hand-held
 * promises; the source guards keep the wiring from drifting back.
 */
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

interface Row {
  id: string
  title: string
  file_attached?: boolean
  localPdf?: string
}

const deferred = <T,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** The old serial shape, kept as the value reference for every answer. */
async function serialTail(
  rows: Row[],
  fileIds: () => Promise<Set<string>>,
  attach: (rows: Row[]) => Promise<{ matched: number; total: number }>
) {
  const withFile = await fileIds()
  for (const d of rows) {
    if (withFile.size) d.file_attached = withFile.has(d.id)
  }
  return attach(rows)
}

describe('pullPdfTail overlaps the two independent reads', () => {
  it('starts both before either answer arrives', async () => {
    const ids = deferred<Set<string>>()
    const match = deferred<{ matched: number; total: number }>()
    let idsStarted = false
    let attachStarted = false
    const answer = pullPdfTail(
      [{ id: 'a', title: 'A' } as Row],
      () => {
        idsStarted = true
        return ids.promise
      },
      () => {
        attachStarted = true
        return match.promise
      },
      (d) => d.id,
      (d, attached) => {
        d.file_attached = attached
      }
    )
    expect(idsStarted).toBe(true)
    expect(attachStarted).toBe(true)
    let settled = false
    void answer.then(() => {
      settled = true
    })
    ids.resolve(new Set(['a']))
    await Promise.resolve()
    expect(settled).toBe(false)
    match.resolve({ matched: 1, total: 1 })
    expect(await answer).toEqual({ matched: 1, total: 1 })
  })

  it('answers exactly what the serial version did, including an empty /files answer', async () => {
    for (const withFiles of [[], ['a'], ['a', 'c'], ['b', 'missing']]) {
      const ids = new Set(withFiles)
      const pdf = { matched: 2, total: 3 }
      const makeRows = (): Row[] => [
        { id: 'a', title: 'A', file_attached: true },
        { id: 'b', title: 'B' },
        { id: 'c', title: 'C', file_attached: false }
      ]
      const before = makeRows()
      const after = makeRows()
      const marks: [string, boolean][] = []
      const serial = await serialTail(before, async () => ids, async (rows) => {
        rows[0].localPdf = '/pdfs/a.pdf'
        rows[2].localPdf = '/pdfs/c.pdf'
        return pdf
      })
      const parallel = await pullPdfTail(
        after,
        async () => ids,
        async (rows) => {
          rows[0].localPdf = '/pdfs/a.pdf'
          rows[2].localPdf = '/pdfs/c.pdf'
          return pdf
        },
        (d) => d.id,
        (d, attached) => {
          d.file_attached = attached
          marks.push([d.id, attached])
        }
      )
      expect(after).toEqual(before)
      expect(parallel).toEqual(serial)
      expect(parallel).toBe(pdf)
      // An empty answer means "the cloud told us nothing", so the cached
      // flags stay as they were; a real answer is applied once per row.
      expect(marks).toEqual(ids.size ? [['a', ids.has('a')], ['b', ids.has('b')], ['c', ids.has('c')]] : [])
    }
  })

  it('propagates either failure without hiding the other started read', async () => {
    const boom = new Error('cloud /files refused')
    let attachStarted = false
    await expect(
      pullPdfTail(
        [{ id: 'a', title: 'A' }],
        async () => {
          throw boom
        },
        async () => {
          attachStarted = true
          return { matched: 0, total: 0 }
        },
        (d) => d.id,
        () => {}
      )
    ).rejects.toBe(boom)
    expect(attachStarted).toBe(true)

    let idsStarted = false
    await expect(
      pullPdfTail(
        [{ id: 'a', title: 'A' }],
        async () => {
          idsStarted = true
          return new Set(['a'])
        },
        async () => {
          throw new Error('readdir refused')
        },
        (d) => d.id,
        () => {}
      )
    ).rejects.toThrow('readdir refused')
    expect(idsStarted).toBe(true)
  })
})

describe('a started filesystem wait never becomes an unhandled rejection', () => {
  it('holds the answer as a value until the one caller that can act on it', async () => {
    const ok = await settledWork(Promise.resolve('ready'))
    expect(ok).toEqual({ ok: true, value: 'ready' })
    expect(takeSettled(ok)).toBe('ready')
    const boom = new Error('EACCES')
    const bad = await settledWork(Promise.reject(boom))
    expect(bad).toEqual({ ok: false, error: boom })
    expect(() => takeSettled(bad)).toThrow(boom)
    // The held promise itself never rejects, so an early `return` in the
    // download handler cannot leave a rejected floating promise behind.
    let floating: Promise<unknown> = settledWork(Promise.reject(boom))
    void floating
    await Promise.resolve()
    expect(floating).toBeInstanceOf(Promise)
    floating = Promise.resolve(null)
    expect(await floating).toBeNull()
  })
})

describe('the wiring keeps the overlap and the honest trash semantics', () => {
  it('starts the pull tail and the bin listing before their cloud answers', () => {
    const lib = read('electron/main/library.ts')
    expect(lib).toContain('import { pullPdfTail }')
    expect(lib.indexOf("status({ phase: 'pdf'")).toBeLessThan(lib.indexOf('pdf = await pullPdfTail('))
    expect(lib).toContain('() => c.fileDocumentIds()')

    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).not.toContain('attachPdfsAsync')
    expect(docs.indexOf('const namesReady = cfg.pdfDir ? settledWork(readPdfNames(cfg.pdfDir))')).toBeLessThan(
      docs.indexOf('const docs = await c.listTrash()')
    )
    expect(docs).toContain('matchPdfFiles(docs, cfg.pdfDir, takeSettled(await namesReady))')

    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain('settledWork(fsp.mkdir(dir, { recursive: true }))')
    expect(files).toContain('takeSettled(await dirReady)')
    // The local row is resolved before the two cloud calls, so a stale tab
    // cannot cost a full PDF transfer before it says "请先同步".
    expect(files.indexOf('const doc = libraryDocById(docId)')).toBeLessThan(
      files.indexOf('const meta = await c.fileMeta(docId)')
    )
  })

  it('the two destructive bin actions share the window action gate', () => {
    const app = readAppSource(read)
    expect(app).toContain("actionGuard.run('彻底删除文献'")
    expect(app).toContain("actionGuard.run('清空回收站'")
    expect(app).toContain('const purgeAllTrashed = async () => {')
    const keys = new Set(translatedKeys())
    for (const name of ['恢复文献', '彻底删除文献', '清空回收站']) {
      expect(keys.has(name), name).toBe(true)
      expect(makeTranslator('en')(name)).not.toBe(name)
    }
  })

  it('a trash row is a container with three real buttons', () => {
    const view = read('src/components/TrashView.tsx')
    expect(view).not.toContain('role="button"')
    expect(view).not.toContain('aria-pressed=')
    expect(view).toContain('className="trash-row-open"')
    expect(view).toContain("aria-current={d.id === openId ? 'true' : undefined}")
    expect(view).toContain('aria-label={openHint}')
    expect(view).toContain('aria-describedby={metaHintId}')
    expect(view).toContain('const metaHintId = useId()')
    expect(view).toContain('e.stopPropagation()')
    const css = read('src/styles/tree-actions.css')
    expect(css).toContain('.trash-row-open {')
    expect(css).toContain('.trash-list .trash-row:focus-within')
    expect(css).toContain('box-shadow: none;')
  })
})
