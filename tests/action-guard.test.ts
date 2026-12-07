import { describe, expect, it, vi } from 'vitest'
import { createActionGuard } from '../src/lib/actionGuard'

function harness() {
  const report = vi.fn<(message: string) => void>()
  const log = vi.fn<(what: string, error: unknown) => void>()
  const guard = createActionGuard<string>({
    report,
    log,
    describe: (error, what) => `${what}: ${String(error)}`,
    busy: (what) => `${what} 还在进行中`
  })
  return { guard, report, log }
}

/** A promise whose resolution the test controls. */
function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

describe('a click that starts an asynchronous action', () => {
  it('reports a rejection as one line and keeps the detail in the log', async () => {
    const { guard, report, log } = harness()
    const boom = new Error('ENOENT: library.json')
    expect(await guard.run('重命名文件夹', () => Promise.reject(boom))).toBe(false)
    expect(report).toHaveBeenCalledWith('重命名文件夹: Error: ENOENT: library.json')
    expect(log).toHaveBeenCalledWith('重命名文件夹', boom)
  })

  it('releases the gate after a failure so the same action can be retried', async () => {
    const { guard, report } = harness()
    const action = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined)
    expect(await guard.run('选择 PDF 目录', action)).toBe(false)
    expect(guard.isBusy()).toBe(false)
    expect(await guard.run('选择 PDF 目录', action)).toBe(true)
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('refuses a second press while the first is still out, and says why', async () => {
    const { guard, report } = harness()
    const pending = deferred()
    const first = guard.run('重命名本地 PDF', () => pending.promise)
    expect(guard.isBusy()).toBe(true)
    expect(await guard.run('重命名本地 PDF', () => Promise.resolve())).toBe(false)
    expect(report).toHaveBeenCalledWith('重命名本地 PDF 还在进行中')
    pending.release()
    expect(await first).toBe(true)
    expect(guard.isBusy()).toBe(false)
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('does not let a throwing reporter lock the gate', async () => {
    const guard = createActionGuard<string>({
      report: () => { throw new Error('banner failed') },
      describe: () => 'unreachable',
      busy: () => 'unreachable'
    })
    await expect(
      guard.run('全量同步', () => Promise.reject(new Error('offline')))
    ).rejects.toThrow('banner failed')
    expect(guard.isBusy()).toBe(false)
  })

  it('attempt reports but never excludes another command', async () => {
    const { guard, report } = harness()
    const pending = deferred()
    const checking = guard.attempt('检查更新', () => pending.promise)
    expect(guard.isBusy()).toBe(false)
    expect(await guard.attempt('下载更新', () => Promise.reject(new Error('failed')))).toBe(false)
    pending.release()
    expect(await checking).toBe(true)
    expect(report).toHaveBeenCalledWith('下载更新: Error: failed')
  })
})
