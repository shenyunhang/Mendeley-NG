import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { CitationCountsChanged, CitationCountsTable, FtStatus, Language, UpdateState } from '../shared/types'
import { useWindowSession } from '../src/lib/hooks/useWindowSession'
import { useSelection } from '../src/lib/hooks/useSelection'
import { useOverlayStack } from '../src/lib/hooks/useOverlayStack'
import { useSearchControls } from '../src/lib/hooks/useSearchControls'
import { useAppUpdates } from '../src/lib/hooks/useAppUpdates'
import { useBatchFeedback } from '../src/lib/hooks/useBatchFeedback'
import { useCitationRefresh } from '../src/lib/hooks/useCitationRefresh'
import { useLibraryNotes } from '../src/lib/hooks/useLibraryNotes'

// 只挂载状态域，所有持久化和推送均来自内存替身，不启动窗口或访问用户目录。
let root: ReturnType<typeof createRoot> | undefined
function unmount() {
  act(() => root?.unmount())
  root = undefined
}
afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function mount() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: {} } })
  const off = { notes: vi.fn(), updates: vi.fn(), counts: vi.fn(), refresh: vi.fn(), fullText: vi.fn() }
  let publishCounts!: (s: CitationCountsChanged) => void
  let publishUpdate!: (s: UpdateState) => void
  let publishProgress!: (s: FtStatus) => void
  let finishCounts!: (table: CitationCountsTable) => void
  let finishStatus!: (status: FtStatus) => void
  const api = {
    loadNotes: vi.fn(async () => ({})), loadAnnotations: vi.fn(async () => []),
    loadCitationCounts: vi.fn(() => new Promise<CitationCountsTable>(resolve => { finishCounts = resolve })),
    ftStatus: vi.fn(() => new Promise<FtStatus>(resolve => { finishStatus = resolve })),
    onAnnotationsChanged: () => off.notes,
    onUpdateState: (push: typeof publishUpdate) => { publishUpdate = push; return off.updates },
    onCitationCountsChanged: (push: typeof publishCounts) => { publishCounts = push; return off.counts },
    onCitationCountsRefreshProgress: () => off.refresh,
    onFtProgress: (push: typeof publishProgress) => { publishProgress = push; return off.fullText }
  }
  vi.stubGlobal('document', doc)
  vi.stubGlobal('api', api)
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document: doc, HTMLIFrameElement: class {}, api, setTimeout, clearTimeout
  }))
  root = createRoot(Object.assign(new EventTarget(), {
    nodeType: 1, tagName: 'DIV', ownerDocument: doc
  }) as unknown as HTMLDivElement)
  const config = { recentSearches: [], configHydrated: false, setRecentSearches: vi.fn() }
  function useDomains(language: Language) {
    const selection = useSelection()
    const overlays = useOverlayStack()
    const session = useWindowSession({ language }, selection)
    const search = useSearchControls(config, selection, overlays, session)
    const feedback = useBatchFeedback(session)
    const updates = useAppUpdates(session)
    const citations = useCitationRefresh(session, { lib: null }, feedback)
    const notes = useLibraryNotes(session)
    return { session, selection, search, updates, citations, notes, feedback }
  }
  let state!: ReturnType<typeof useDomains>
  function Probe({ language }: { language: Language }) {
    state = useDomains(language)
    return null
  }
  const render = (language: Language) => root!.render(createElement(Probe, { language }))
  await act(async () => render('zh'))
  return {
    get state() { return state }, api, off, render, publishCounts, publishUpdate, publishProgress,
    finishCounts, finishStatus: (status: FtStatus) => finishStatus(status)
  }
}

it('正文检索沿用书目词，推送优先于迟到的状态读取，清空搜索保留文件夹和筛选', async () => {
  const app = await mount()
  act(() => {
    app.state.search.onQuery('  optics  ')
    app.state.search.setFolderId('folder')
    app.state.search.toggleFilter('star')
  })
  act(() => app.state.search.onScope('body'))
  expect(app.state.session.view.kind).toBe('fulltext')
  expect(app.state.search.ftQuery).toBe('optics')
  const fresh: FtStatus = { indexed: 7, total: 8, building: true, done: 7, pages: 1, bytes: 20, skipped: [] }
  act(() => app.publishProgress(fresh))
  await act(async () => app.finishStatus({ ...fresh, done: 1, indexed: 1 }))
  expect(app.state.search.ftStat).toEqual(fresh)
  act(() => app.state.search.clearSearch())
  expect(app.state.session.view.kind).toBe('library')
  expect(app.state.search).toMatchObject({ scope: 'all', query: '', ftQuery: '', folderId: 'folder', filters: ['star'] })
  act(() => app.state.search.clearFilters())
  expect(app.state.search).toMatchObject({ folderId: null, filters: [] })
})

it('退出回收站同时清除固定预览和活动行，不清除库内多选', async () => {
  const app = await mount()
  act(() => {
    app.state.session.setView({ kind: 'trash', docs: [] })
    app.state.selection.setPinned({ id: 'gone' })
    app.state.selection.setSelId('gone')
    app.state.selection.setMulti(['a', 'b'])
  })
  act(() => app.state.search.leaveView())
  expect(app.state.session.view.kind).toBe('library')
  expect(app.state.selection).toMatchObject({ pinned: null, selId: null, multi: ['a', 'b'] })
})

it('切换语言不重读笔记或重建订阅，启动快照不得覆盖较新的被引推送', async () => {
  const app = await mount()
  const entry = { count: 9, source: 'crossref' as const, doi: '10.1000/example', fetchedAt: '2026-01-01' }
  act(() => app.publishCounts({ docId: 'a', entries: [entry] }))
  await act(async () => app.finishCounts({}))
  expect(app.state.citations.citationCounts.a.crossref).toEqual(entry)
  const notes = app.state.notes.notes
  act(() => app.render('en'))
  expect(app.state.notes.notes).toBe(notes)
  expect(app.api.loadNotes).toHaveBeenCalledTimes(1)
  expect(app.api.loadAnnotations).toHaveBeenCalledTimes(1)
  expect(app.api.loadCitationCounts).toHaveBeenCalledTimes(1)
  for (const off of Object.values(app.off)) expect(off).not.toHaveBeenCalled()
  act(() => app.publishUpdate({ phase: 'not-available' }))
  expect(vi.getTimerCount()).toBe(1)
  unmount()
  for (const off of Object.values(app.off)) expect(off).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('连续确认依次显示，卸载时拒绝所有未回答的请求', async () => {
  const app = await mount()
  const requests: Promise<boolean>[] = []
  act(() => {
    for (const title of ['甲', '乙', '丙']) requests.push(app.state.session.askConfirm({ title }))
  })
  expect(app.state.session.confirm?.req.title).toBe('甲')
  act(() => app.state.session.confirmQueue.current.settle(true))
  expect(app.state.session.confirm?.req.title).toBe('乙')
  unmount()
  expect(await Promise.all(requests)).toEqual([true, false, false])
})

it('批处理回执撤下进度但保留失败详情，更新推送不影响回执', async () => {
  const app = await mount()
  act(() => app.state.feedback.batchProgress('正在撤销', 1, 2))
  expect(app.state.feedback.batchProgressLine).toContain('1/2')
  act(() => app.state.feedback.reportBatch('已撤销', 1, ['example.pdf']))
  expect(app.state.feedback.batchStage).toBeNull()
  expect(app.state.feedback.batchProgressLine).toBeNull()
  expect(app.state.session.err).toContain('example.pdf')
  const message = app.state.feedback.batchMsg
  expect(message).toContain('1 条失败')
  act(() => app.publishUpdate({ phase: 'downloaded', version: '2' }))
  expect(app.state.updates.showUpdatePrompt).toBe(true)
  expect(app.state.feedback.batchMsg).toBe(message)
})
