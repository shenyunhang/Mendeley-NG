import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { act, createElement, type ComponentProps, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import PdfViewer from '../src/components/PdfViewer'
import { usePdfFind } from '../src/lib/hooks/usePdfFind'
import { FIND_PUBLISH_EVERY } from '../src/lib/findPublish'
import { FIND_QUERY_DEBOUNCE_MS } from '../src/lib/timing'

const getDocument = vi.hoisted(() => vi.fn())
vi.mock('pdfjs-dist', () => ({
  getDocument, GlobalWorkerOptions: {}, Util: { transform: (_: unknown, m: number[]) => m }
}))

function paper(pages: number, text: (n: number) => string | Promise<string> = () => '') {
  return {
    numPages: pages, getOutline: async () => [],
    getPage: async (n: number) => ({
      getViewport: () => ({ width: 300, height: 500 }), getAnnotations: async () => [],
      getTextContent: async () => ({
        items: [{ str: await text(n), width: 40, height: 10, transform: [1, 0, 0, 10, 20, 50] }]
      })
    })
  } as unknown as PDFDocumentProxy
}

let root: ReturnType<typeof createRoot>
const mark = { id: 'mark', docId: 'A', type: 'highlight', page: 1, rects: [], note: '旧笔记' }
const editAnnotations = vi.fn(async (_edit: unknown) => ({ rows: [mark] }))
const frame = vi.fn(() => 17)
const cancel = vi.fn()
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('requestAnimationFrame', frame)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const doc = Object.assign(new EventTarget(), { baseURI: 'file:///test/', documentElement: { dataset: {} } })
  const api = {
    pdfUrl: (path: string) => path, loadReading: async () => ({}), setReading: async () => ({ ok: true }),
    annotationRowsFor: async (id: string) => id === 'A' ? [mark] : [], editAnnotations
  }
  vi.stubGlobal('api', api)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document: doc, api, HTMLIFrameElement: class {}, getSelection: () => null
  }))
  root = createRoot(Object.assign(new EventTarget(), {
    nodeType: 1, tagName: 'DIV', ownerDocument: doc
  }) as unknown as HTMLDivElement)
  getDocument.mockImplementation(() => ({ promise: Promise.resolve(paper(12)), destroy: async () => {} }))
})
afterEach(async () => {
  await act(async () => root.unmount())
  await vi.advanceTimersByTimeAsync(0)
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// 与生命周期探针一样运行真实组件，截取元素而不挂载画布。输入框另有自己的 React 实例。
type Props = ComponentProps<typeof PdfViewer>
const viewer = (PdfViewer as unknown as { type: (props: Props) => ReactElement }).type
let pane: ReactElement
let field: ReactElement
function elements(node: React.ReactNode): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!React.isValidElement<{ children?: React.ReactNode }>(node)) return []
  return [node, ...elements(node.props.children)]
}
function Field({ element }: { element: ReactElement }) {
  const render = element.type as (props: unknown) => ReactElement
  field = elements(render(element.props)).find((el) => el.type === 'input')!
  return null
}
function Reader({ id, continuous }: { id: string; continuous: boolean }) {
  pane = viewer({
    doc: { id, localPdf: `${id}.pdf` } as Props['doc'], continuous,
    onToggleContinuous: vi.fn(), onOpenSettings: vi.fn(), confirm: async () => false
  })
  const editor = elements(pane).find((el) => el.props.saveNote) ?? elements(pane).find((el) => el.props.goPage)!
  return createElement(Field, { key: editor.key, element: editor })
}
const open = (id = 'A', continuous = false) => act(async () => {
  root.render(createElement(Reader, { id, continuous }))
})
const type = (value: string) => act(() => {
  field.props.onChangeCapture?.()
  field.props.onChange({ target: { value } })
})
const key = (key: string) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() })

describe('PDF 阅读器控制', () => {
  it('页码草稿不触发整页渲染，Esc 后同步失焦不跳转，Enter 才提交并夹取', async () => {
    await open()
    const before = pane
    type('11')
    expect(field.props.value).toBe('11')
    expect(pane).toBe(before)
    act(() => {
      field.props.onKeyDown(key('Escape'))
      field.props.onBlur()
    })
    expect(field.props.value).toBe('1')
    type('99')
    act(() => field.props.onKeyDown({ ...key('Enter'), nativeEvent: { isComposing: true } }))
    expect(field.props.value).toBe('99')
    await act(async () => {
      field.props.onKeyDown(key('Enter'))
      field.props.onBlur()
    })
    expect(field.props.value).toBe('12')
  })

  it('按钮空格、组合输入和连续模式方向键留给原控件，翻页键只由阅读区消费', async () => {
    await open()
    for (const e of [
      { ...key(' '), target: { closest: () => ({}) } },
      { ...key('PageDown'), nativeEvent: { isComposing: true } },
      { ...key('ArrowRight'), target: { tagName: 'INPUT' } }
    ]) {
      act(() => pane.props.onKeyDown(e))
      expect(e.preventDefault).not.toHaveBeenCalled()
    }
    expect(field.props.value).toBe('1')
    await open('A', true)
    const arrow = key('ArrowRight')
    act(() => pane.props.onKeyDown(arrow))
    expect(arrow.preventDefault).not.toHaveBeenCalled()
    const next = key('PageDown')
    act(() => pane.props.onKeyDown(next))
    expect(next.stopPropagation).toHaveBeenCalledTimes(1)
    expect(field.props.value).toBe('2')
  })

  it('笔记编辑不重绘页面，切换文档时只向原文档提交一次', async () => {
    await open()
    const hit = elements(pane).find((el) => el.props.onSelect && el.props.id === mark.id)
    if (hit) act(() => hit.props.onSelect(mark.id))
    else {
      const sidebar = elements(pane).find((el) => el.props.title?.includes('列出本篇全部标注'))!
      act(() => sidebar.props.onClick())
      const row = elements(pane).find((el) => el.props.className === 'ol-row')!
      act(() => row.props.onClick())
    }
    expect(field.props.value).toBe('旧笔记')
    const before = pane
    type('新笔记')
    expect(pane).toBe(before)
    await open('B')
    expect(editAnnotations.mock.calls).toEqual([[{ kind: 'note', docId: 'A', id: 'mark', text: '新笔记' }]])
  })

  it('连续页高亮只接受当前指针，旧保存回执不清除下一笔，取消不写入', async () => {
    await open('A', true)
    const gestures = () => elements(pane).find((el) => el.props.n === 2 && el.props.content)!.props.content
    const box = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 400 }) }
    const target = {
      closest: () => ({ dataset: { page: '2' }, querySelector: () => box }),
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn()
    }
    const point = (pointerId: number, clientX = 30, clientY = 60) => ({ pointerId, clientX, clientY, currentTarget: target })
    act(() => gestures().onDown(point(1)))
    expect(target.setPointerCapture).not.toHaveBeenCalled()
    act(() => elements(pane).find((el) => el.props.title?.includes('开启后，在页面上拖选'))!.props.onClick())
    let finish!: () => void
    editAnnotations.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ rows: [mark] }) }))
    const g = gestures()
    let saved!: Promise<void>
    await act(async () => {
      g.onDown(point(1))
      g.onMove(point(1, 130, 160))
      g.onDown(point(2))
      g.onMove(point(2, 190, 150))
      g.onCancel(point(2))
      await g.onUp(point(2))
      expect(editAnnotations).not.toHaveBeenCalled()
      saved = g.onUp(point(1))
    })
    expect(target.setPointerCapture.mock.calls).toEqual([[1]])
    expect(editAnnotations.mock.calls[0][0]).toMatchObject({
      kind: 'add', docId: 'A', annotation: { page: 2, rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.25 }] }
    })
    await act(async () => {
      g.onDown(point(3))
      g.onMove(point(3, 80, 260))
      finish()
      await saved
      await g.onUp(point(3))
      g.onDown(point(4))
      g.onMove(point(4, 80, 260))
      g.onCancel(point(4))
      await g.onUp(point(4))
    })
    expect(editAnnotations).toHaveBeenCalledTimes(2)
    expect(editAnnotations.mock.calls[1][0]).toMatchObject({
      annotation: { page: 2, rects: [{ x: 0.1, y: 0.1, w: 0.25, h: 0.5 }] }
    })
    expect(target.releasePointerCapture.mock.calls).toEqual([[1], [3], [4]])
  })

  it('关闭查找取消待聚焦帧，后续命中不能重新打开查找条', async () => {
    await open()
    const toggle = () => elements(pane).find((el) => el.props.title?.includes('Ctrl+F'))!
    act(() => toggle().props.onClick())
    const input = elements(pane).find((el) => el.props.list === 'pdf-find-history')!
    act(() => input.props.onChange({ target: { value: 'alpha' } }))
    act(() => toggle().props.onClick())
    expect(cancel).toHaveBeenCalledWith(17)
    await act(async () => { await vi.advanceTimersByTimeAsync(FIND_QUERY_DEBOUNCE_MS) })
    expect(toggle().props['aria-pressed']).toBe(false)
    act(() => toggle().props.onClick())
    expect(elements(pane).find((el) => el.props.list === 'pdf-find-history')!.props.value).toBe('')
    expect(elements(pane).some((el) => el.type === 'option' && el.props.value === 'alpha')).toBe(true)
  })

  it('批末页无命中仍发布前面页的匹配，关框后延迟页不能跳转或重开', async () => {
    let finish!: (value: string) => void
    const last = new Promise<string>((resolve) => { finish = resolve })
    const pdf = paper(FIND_PUBLISH_EVERY + 1, (n) => n === 1 ? 'alpha' : n === pdf.numPages ? last : 'none')
    const onJump = vi.fn()
    const pageRef = { current: 1 }
    const paneRef = { current: null }
    let find!: ReturnType<typeof usePdfFind>
    function Probe() {
      find = usePdfFind({ pdf, numPages: pdf.numPages, pageRef, docKey: 'A', paneRef, hitQuery: 'alpha', onJump })
      return null
    }
    act(() => root.render(createElement(Probe)))
    await act(async () => { await vi.advanceTimersByTimeAsync(FIND_QUERY_DEBOUNCE_MS) })
    expect(find.findBusy).toBe(true)
    expect(find.findHits.map((h) => h.page)).toEqual([1])
    act(() => find.closeFind())
    await act(async () => { finish('alpha') })
    expect(find.findOpen).toBe(false)
    expect(find.findHits).toEqual([])
    expect(onJump).not.toHaveBeenCalled()
  })
})
