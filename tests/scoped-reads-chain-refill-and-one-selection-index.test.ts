/**
 * This round closes four gaps: the reader's first paint still moved the whole
 * annotation table over IPC, a chain of real annotation writes re-parsed the
 * table between them, the same id -> position map was built three times per
 * keystroke, and a late failure-path read could roll the export menu back.
 * It also gives the right-click menu the height ceiling the toolbar popover
 * already has and names the two page buttons for mouse users.
 *
 * Behaviour tests use the real pure module with an injected api and clock;
 * the store's indexed door has its own real-file cases in
 * `async-read-doors-and-last-column.test.ts`. Everything that needs a live
 * window is a source guard, in the style of the rest of the suite.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { readAnnotationRowsFor } from '../src/lib/annotationRead'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import type { TimeoutClock } from '../src/lib/ipcTimeout'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'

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
/** CSS comments explain why a rule exists; compare only its declarations. */
const codeOnly = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')
const blockOf = (css: string, selector: string): string =>
  codeOnly(css).slice(codeOnly(css).indexOf(selector + ' {')).split('}')[0] ?? ''

function fakeClock() {
  let current = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let nextHandle = 1
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const handle = nextHandle++
      timers.set(handle, { at: current + ms, fn })
      return handle
    },
    clear: (handle) => {
      cleared++
      timers.delete(handle as number)
    }
  }
  return {
    clock,
    advance(ms: number) {
      current += ms
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle)
          timer.fn()
        }
      }
    },
    pending: () => timers.size,
    cleared: () => cleared
  }
}

describe('the scoped read has the same bounded door as the whole-table read', () => {
  it('a stalled local channel rejects with neutral advice and no network blame', async () => {
    const fake = fakeClock()
    const api = { annotationRowsFor: () => new Promise<never>(() => {}) }
    const pending = readAnnotationRowsFor('d1', api, IPC_STATUS_TIMEOUT_MS, fake.clock)
    let caught: unknown = null
    void pending.catch((e) => { caught = e })
    expect(fake.pending()).toBe(1)
    fake.advance(IPC_STATUS_TIMEOUT_MS)
    await expect(pending).rejects.toThrow('IPC 未在')
    expect(caught).toBeInstanceOf(Error)
    expect(classifyActionFailure(caught)).toBe('other')
    expect(friendlyError(caught, '删除标注失败')).toContain('稍后重试')
    expect(friendlyError(caught, '删除标注失败')).not.toContain('检查连接')
    expect(fake.pending()).toBe(0)
  })

  it('passes the paper id through, returns the rows and releases the ceiling', async () => {
    const fake = fakeClock()
    const seen: string[] = []
    const rows = [{ id: 'L1', docId: 'd1' }]
    const api = {
      annotationRowsFor: async (docId: string) => {
        seen.push(docId)
        return rows as never
      }
    }
    expect(await readAnnotationRowsFor('d1', api, IPC_STATUS_TIMEOUT_MS, fake.clock)).toBe(rows)
    expect(seen).toEqual(['d1'])
    expect(fake.pending()).toBe(0)
    expect(fake.cleared()).toBe(1)
  })

  it('a rejected channel keeps its own error', async () => {
    const fake = fakeClock()
    const api = { annotationRowsFor: async () => { throw new Error('文献编号格式不正确。') } }
    await expect(readAnnotationRowsFor('d1', api, IPC_STATUS_TIMEOUT_MS, fake.clock))
      .rejects.toThrow('文献编号格式不正确。')
    expect(fake.pending()).toBe(0)
  })
})

describe('only one paper\'s rows cross the reader boundary', () => {
  it('the channel, the handler, the store door and the hook agree on the scope', () => {
    expect(read('src/global.d.ts'))
      .toContain('annotationRowsFor: (docId: string) => Promise<Annotation[]>')
    expect(read('electron/preload/index.ts'))
      .toContain("ipcRenderer.invoke('annotations:rowsFor', docId)")
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('readAnnotationRowsByDocAsync,')
    expect(marks).toContain('return await readAnnotationRowsByDocAsync(docId)')
    expect(marks).not.toContain('readAnnotationRowsAsync()).filter(')
    const store = read('electron/main/store.ts')
    expect(store).toContain('export async function readAnnotationRowsByDocAsync(')
    // 按篇查询取本次读取对应的索引，不借用另一个请求已替换的全局缓存。
    expect(store).toContain('const snapshot = await annotationRowsAsync()\n  return snapshot.byDocId.get(docId) ?? []')
    const mod = read('src/lib/annotationRead.ts')
    expect(mod).toContain('export function readAnnotationRowsFor(')
    expect(mod).toContain('api.annotationRowsFor(docId)')
    expect(mod).toContain('() => unresponsiveIpcError(ms)')
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain("import { readAnnotationRowsFor } from '../annotationRead'")
    expect(hook).toContain('(docId) => readAnnotationRowsFor(docId)')
    expect(hook).not.toContain('readAnnotationTable()')
  })

  it('the real write chain refills its private head instead of dropping it', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('async function rememberAnnotationChainWrite(')
    expect(store).toContain('const stamp = await fileStampAsync(annFile())')
    expect(store).toContain('annHeadCache = { stamp, raw: rows, rows, index: null }')
    expect(store).toContain('index: () => {')
    // 原来分散在三处的失效动作、两处的回填动作各自收口。仍检查所有写入路径。
    expect(store.match(/await queueAnnotationWrite\(/g)).toHaveLength(2)
    expect(store).toContain('if (answer !== SKIP_JSON_WRITE) written = answer')
    expect(store).toContain('if (!written) return\n  invalidateAnnotations()\n  await rememberAnnotationChainWrite(written)')
    expect(store.match(/await rememberAnnotationChainWrite\(/g)).toHaveLength(1)
    expect(store).toContain('atomicWriteJson(annFile(), list, 1, assertAnnotationsBytes)\n  invalidateAnnotations()')
    expect(store).toContain('annotationReads.retire()\n  annCache = null\n  annHeadCache = null')
    expect(store.match(/annHeadCache = null/g)).toHaveLength(1)
  })
})

describe('one index, one paging key and one generation for late answers', () => {
  it('App builds the map once and hands it to both virtual panes', () => {
    const app = readAppSource(read)
    expect((app.match(/documentIndexes\.rowNumbers\(filtered\)/g) ?? []))
      .toHaveLength(1)
    expect((app.match(/indexById=\{filteredIndex\}/g) ?? [])).toHaveLength(2)
    for (const file of ['src/components/DocTable.tsx', 'src/components/SearchResults.tsx']) {
      const pane = read(file)
      expect(pane).not.toContain('buildSelectionIndex(docs)')
      expect(pane).toContain('indexById: Map<string, number>')
      expect(pane).toContain('}, [selectedId, indexById, v])')
    }
  })

  it('the delete path\'s failure read carries the same generation as the refresh', () => {
    const app = readAppSource(read)
    const block = app.slice(
      app.indexOf('const deleteAnnotation = async (mark: Annotation) => {'),
      app.indexOf('/**', app.indexOf('const deleteAnnotation = async (mark: Annotation) => {') + 10)
    )
    expect(block).toContain('const mine = annEpoch.current.claim()')
    expect(block).toContain('if (!annEpoch.current.isCurrent(mine)) return')
    expect(block).toContain('void readAnnotationTable()')
    const landed = '.then((a) => { if (annEpoch.current.isCurrent(mine)) setAnns(annsLive.current.publish(a ?? [])) })'
    expect(app).toContain(landed)
    expect(app).not.toContain('annGeneration')
  })

  it('the result pane caches the paging identity of a finished lookup', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain('const windowKey = useMemo(')
    expect(view).toContain('() => pagingKey(found.length, found.reduce((n, f) => n + f.cands.length, 0)),')
    expect(view).toContain('[found]')
    expect(view).toContain('const [page, setPage] = useState(() => firstPage(windowKey))')
  })
})

describe('short windows and mouse users reach the same controls', () => {
  it('the right-click menu takes the toolbar popover\'s height ceiling', () => {
    const menu = blockOf(read('src/styles/settings.css'), '.row-menu')
    const pop = blockOf(read('src/styles/layout.css'), '.menu-pop')
    expect(menu).toContain('max-height: calc(100vh - 8px)')
    expect(menu).toContain('overflow-y: auto')
    expect(menu).toContain('overscroll-behavior: contain')
    expect(pop).toContain('max-height: calc(100vh - 8px)')
    expect(pop).toContain('overscroll-behavior: contain')
  })

  it('the two page buttons name themselves on hover as well as to a reader', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("title={t('上一页')} aria-label={t('上一页')}")
    expect(viewer).toContain("title={t('下一页')} aria-label={t('下一页')}")
    const dict = read('src/lib/i18n.ts')
    expect(dict).toContain("'上一页': 'Previous page'")
    expect(dict).toContain("'下一页': 'Next page'")
  })
})
