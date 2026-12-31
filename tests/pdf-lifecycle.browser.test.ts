import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement, type ComponentProps, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import PdfViewer from '../src/components/PdfViewer'
import { usePdfFind } from '../src/lib/hooks/usePdfFind'
import * as find from '../src/lib/pdffind'
import { FIND_LANES } from '../src/lib/findLanes'
import { FIND_QUERY_DEBOUNCE_MS, READING_POSITION_PERSIST_DEBOUNCE_MS } from '../src/lib/timing'

const getDocument = vi.hoisted(() => vi.fn())
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {}, getDocument,
  Util: { transform: (_: unknown, matrix: number[]) => matrix }
}))
vi.mock('../src/lib/hooks/usePdfAnnotations', () => ({ usePdfAnnotations: () => ({ anns: [], annsByPage: [] }) }))
vi.mock('../src/lib/hooks/usePdfLinks', () => ({ usePdfLinks: () => ({ links: {} }) }))
vi.mock('../src/lib/hooks/usePdfRefs', () => ({ usePdfRefs: () => ({ marks: {} }) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function paper(numPages: number, text: string | Promise<string> = '') {
  const getTextContent = vi.fn(async () => ({
    items: [{ str: await text, width: 40, height: 10, transform: [1, 0, 0, 10, 20, 50] }]
  }))
  const pdf = {
    numPages, getOutline: async () => [],
    getPage: async () => ({ getViewport: () => ({ width: 300, height: 500 }), getTextContent })
  } as unknown as PDFDocumentProxy
  return { pdf, getTextContent }
}

let root: ReturnType<typeof createRoot>
const save = vi.fn(async (_id: string, _page: number) => ({ ok: true }))
const load = vi.fn<() => Promise<Record<string, number>>>()
const exit = () => window.dispatchEvent(new Event('beforeunload'))
const unmount = () => act(() => root.unmount())
const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const doc = Object.assign(new EventTarget(), { baseURI: 'file:///test/', documentElement: { dataset: {} } })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document: doc, HTMLIFrameElement: class {},
    api: { pdfUrl: (path: string) => path, loadReading: load, setReading: save }
  }))
  root = createRoot(Object.assign(new EventTarget(), {
    nodeType: 1, tagName: 'DIV', ownerDocument: doc
  }) as unknown as HTMLDivElement)
  load.mockResolvedValue({ A: 7, B: 12 })
})

afterEach(async () => {
  unmount()
  // 页尺寸测量和写回回执还可能有微任务，先让它们在模拟窗口内结束。
  await vi.advanceTimersByTimeAsync(0)
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('PDF 查找的文档代次', () => {
  let result: ReturnType<typeof usePdfFind>
  const paneRef = { current: null }
  function Probe({ docKey, pdf, hitQuery }: { docKey: string; pdf: PDFDocumentProxy; hitQuery: string }) {
    result = usePdfFind({ docKey, pdf, numPages: pdf.numPages, hitQuery, paneRef, pageRef: { current: 1 }, onJump: vi.fn() })
    return null
  }
  const show = (docKey: string, pdf: PDFDocumentProxy, hitQuery = 'alpha') =>
    act(() => root.render(createElement(Probe, { docKey, pdf, hitQuery })))

  it('旧页迟到且旧批次继续分配页时，不改写新文档的同页文本，换词仍复用缓存', async () => {
    const read = vi.spyOn(find, 'findInPage')
    const late = deferred<string>()
    const a = paper(FIND_LANES + 1, late.promise)
    const b = paper(FIND_LANES + 1, 'alpha beta')
    show('A', a.pdf)
    await tick(FIND_QUERY_DEBOUNCE_MS)
    expect(a.getTextContent).toHaveBeenCalledTimes(FIND_LANES)
    const old = read.mock.calls[0]![1]
    const staleScan = result.runFind
    show('B', b.pdf)
    await tick(FIND_QUERY_DEBOUNCE_MS)
    const current = read.mock.calls[FIND_LANES]![1]
    expect(current).not.toBe(old)
    expect(result.findHits).toHaveLength(b.pdf.numPages)
    await act(async () => { late.resolve('old'); await staleScan('old') })
    const oldCalls = read.mock.calls.filter(([pdf]) => pdf === a.pdf)
    expect(oldCalls).toHaveLength(a.pdf.numPages)
    expect(oldCalls.every(([, cache]) => cache === old)).toBe(true)
    expect(old.get(1)).toBeUndefined()
    expect(current.get(1)?.[0]?.str).toBe('alpha beta')
    show('B', b.pdf, 'beta')
    await tick(FIND_QUERY_DEBOUNCE_MS)
    expect(result.findHits.map((hit) => hit.page)).toEqual(Array.from({ length: b.pdf.numPages }, (_, i) => i + 1))
    expect(b.getTextContent).toHaveBeenCalledTimes(b.pdf.numPages)
    show('A', a.pdf)
    expect(current.get(1)).toBeUndefined()
    await tick(FIND_QUERY_DEBOUNCE_MS)
    expect(result.findHits).toEqual([])
    expect(read.mock.calls.at(-1)![1]).not.toBe(old)
  })

  it('卸载之后才返回的文本不会重新占用旧缓存', async () => {
    const read = vi.spyOn(find, 'findInPage')
    const late = deferred<string>()
    show('A', paper(1, late.promise).pdf)
    await tick(FIND_QUERY_DEBOUNCE_MS)
    const cache = read.mock.calls[0]![1]
    unmount()
    late.resolve('alpha')
    await read.mock.results[0]!.value
    expect(cache.get(1)).toBeUndefined()
  })
})

// 执行真实组件的 hooks 和提交清理，只截取返回的阅读区按键入口，不挂载画布。
type Props = ComponentProps<typeof PdfViewer>
const viewer = (PdfViewer as unknown as { type: (props: Props) => ReactElement }).type
let pane: ReactElement
function Reader(props: Props) {
  pane = viewer(props)
  return null
}
async function open(id: string, task?: Promise<PDFDocumentProxy>, jumpTo?: Props['jumpTo']) {
  if (task) getDocument.mockReturnValueOnce({ promise: task, destroy: async () => {} })
  await act(async () => {
    root.render(createElement(Reader, {
      doc: { id, localPdf: task ? 'test.pdf' : undefined }, jumpTo,
      continuous: false, onToggleContinuous: vi.fn(), onOpenSettings: vi.fn(), confirm: async () => false
    }))
  })
}
const press = (key: string) => act(() => {
  pane.props.onKeyDown({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() })
})

describe('PDF 阅读位置写回', () => {
  it.each(['无本地文件', '加载中', '加载失败', '无有效页数'])('%s：退出与卸载都不删除原位置', async (state) => {
    const task = deferred<PDFDocumentProxy>()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await open('A', state === '无本地文件' ? undefined : task.promise)
    if (state === '加载失败') {
      await act(async () => task.reject(new Error('test')))
      expect(warn).toHaveBeenCalledWith('[mendeley-ng] open pdf:', expect.anything())
    }
    if (state === '无有效页数') await act(async () => task.resolve(paper(0).pdf))
    await tick(READING_POSITION_PERSIST_DEBOUNCE_MS)
    exit()
    unmount()
    expect(save).not.toHaveBeenCalled()
  })

  it('位置读取未完成时不写，恢复后翻页只重置计时，切换立即保存旧页', async () => {
    const positions = deferred<Record<string, number>>()
    load.mockReturnValueOnce(positions.promise)
    await open('A', Promise.resolve(paper(20).pdf))
    press('PageDown')
    exit()
    expect(save).not.toHaveBeenCalled()
    await act(async () => positions.resolve({ A: 7, B: 12 }))
    press('PageDown')
    await tick(READING_POSITION_PERSIST_DEBOUNCE_MS - 1)
    press('PageDown')
    await tick(1)
    expect(save).not.toHaveBeenCalled()
    await tick(READING_POSITION_PERSIST_DEBOUNCE_MS - 1)
    expect(save.mock.calls).toEqual([['A', 9]])
    press('PageDown')
    const b = deferred<PDFDocumentProxy>()
    await open('B', b.promise)
    exit()
    expect(save.mock.calls).toEqual([['A', 9], ['A', 10]])
    await act(async () => b.resolve(paper(20).pdf))
    exit()
    expect(save.mock.calls.at(-1)).toEqual(['B', 12])
    press('PageDown')
    unmount()
    expect(save.mock.calls).toEqual([['A', 9], ['A', 10], ['B', 12], ['B', 13]])
  })

  it('切换时的跳转只用新文档页数，主动回到首页仍清除记忆且不重复写', async () => {
    await open('A', Promise.resolve(paper(3).pdf))
    await open('B', Promise.resolve(paper(20).pdf), { page: 16, nonce: 1 })
    exit()
    expect(save.mock.calls).toEqual([['A', 3], ['B', 16]])
    press('Home')
    await tick(READING_POSITION_PERSIST_DEBOUNCE_MS)
    exit()
    unmount()
    expect(save.mock.calls).toEqual([['A', 3], ['B', 16], ['B', 1]])
  })
})
