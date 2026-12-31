import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePdfAnnotations } from '../src/lib/hooks/usePdfAnnotations'
import { IPC_LOCAL_WRITE_TIMEOUT_MS } from '../src/lib/timing'

// One mounted reader snapshot. Only the hook inputs are stubbed; the write
// queue, local deadline, confirmation and remote follow-up are production code.
const state = vi.hoisted(() => ({ initial: [] as unknown[] }))
vi.mock('react', () => ({
  useState: (initial: unknown) => [state.initial.length ? state.initial.shift() : initial, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useMemo: (fn: () => unknown) => fn(),
  useEffect: () => {}
}))

function reader(confirmed = true) {
  const mark = { id: 'a', docId: 'paper', type: 'highlight', remoteId: 'painted' }
  state.initial = [{ docId: 'paper', value: [mark] }]
  const api = { editAnnotations: vi.fn(), deleteRemoteAnnotation: vi.fn().mockResolvedValue(undefined) }
  vi.stubGlobal('api', api)
  vi.stubGlobal('window', { api })
  const onMsg = vi.fn()
  const result = usePdfAnnotations({
    docId: 'paper', sizes: {}, sizeOf: async () => null, confirm: async () => confirmed,
    busy: false, onBusy: vi.fn(), onMsg
  })
  return { ...api, ...result, mark, onMsg }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('阅读器删除标注', () => {
  it('取消确认时不发起本地或云端删除', async () => {
    const r = reader(false)
    await r.remove('a')
    expect(r.editAnnotations).not.toHaveBeenCalled()
    expect(r.deleteRemoteAnnotation).not.toHaveBeenCalled()
  })

  it.each(['拒绝', '超时', '已不存在', '仅本地'])('%s：不删除云端，后续写入仍可用', async (scenario) => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = reader()
    if (scenario === '拒绝') r.editAnnotations.mockRejectedValueOnce(Error('disk full'))
    else if (scenario === '超时') r.editAnnotations.mockReturnValueOnce(new Promise(() => {}))
    else r.editAnnotations.mockResolvedValueOnce({
      rows: [], removed: scenario === '仅本地' ? { ...r.mark, remoteId: undefined } : undefined
    })
    const removal = r.remove('a')
    await vi.advanceTimersByTimeAsync(IPC_LOCAL_WRITE_TIMEOUT_MS + 1)
    await removal
    expect(r.editAnnotations).toHaveBeenCalledWith({ kind: 'remove', docId: 'paper', id: 'a' })
    expect(r.deleteRemoteAnnotation).not.toHaveBeenCalled()
    expect(r.onMsg).toHaveBeenCalledTimes(['拒绝', '超时'].includes(scenario) ? 1 : 0)
    r.editAnnotations.mockResolvedValueOnce({ rows: [] })
    await r.saveNote('b', 'note')
    expect(r.editAnnotations).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['remove', 'undoHighlight'] as const)('%s：只删除实际移除的云端副本', async (action) => {
    const r = reader()
    let finish!: () => void
    r.editAnnotations.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ rows: [], removed: { ...r.mark, remoteId: 'confirmed' } })
    }))
    const pending = r[action]('a')
    await Promise.resolve()
    await Promise.resolve()
    expect(r.editAnnotations).toHaveBeenCalledTimes(1)
    expect(r.deleteRemoteAnnotation).not.toHaveBeenCalled()
    finish()
    await pending
    expect(r.deleteRemoteAnnotation.mock.calls).toEqual([['confirmed']])
  })
})
