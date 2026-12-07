import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startUpdateSchedule } from '../electron/main/updateSchedule'

beforeEach(() => { vi.useFakeTimers({ now: new Date(2024, 0, 1, 12) }) })
afterEach(() => { vi.useRealTimers() })

it('每次启动都在第 4 秒检查，同日重启和提前 resume 不改变期限', () => {
  const check = vi.fn()
  for (let run = 1; run <= 2; run++) {
    const schedule = startUpdateSchedule(check)
    vi.advanceTimersByTime(2000)
    schedule.resume()
    vi.advanceTimersByTime(1999)
    expect(check).toHaveBeenCalledTimes(run - 1)
    vi.advanceTimersByTime(1)
    expect(check).toHaveBeenCalledTimes(run)
    schedule.stop()
  }
})

it.each([
  ['闰月末', 1, 28], ['跨年', 11, 30], ['夏令时切换周末', 2, 9]
] as const)('后台连续运行只在本地零点追加检查：%s', (_, month, day) => {
  const start = new Date(2024, month, day, 12)
  const midnight = (offset: number) => new Date(2024, month, day + offset)
  vi.setSystemTime(start)
  const checks: Date[] = []
  startUpdateSchedule(() => checks.push(new Date()))
  vi.advanceTimersByTime(midnight(3).getTime() - start.getTime() - 1)
  expect(checks).toEqual([new Date(start.getTime() + 4000), midnight(1), midnight(2)])
})

it('跨多日休眠只查恢复当天，重复 resume 不影响下次零点检查', () => {
  const check = vi.fn()
  const schedule = startUpdateSchedule(check)
  vi.advanceTimersByTime(4000)
  vi.setSystemTime(new Date(2024, 1, 1, 18))
  schedule.resume()
  expect(check).toHaveBeenCalledTimes(2)
  schedule.resume()
  const untilMidnight = new Date(2024, 1, 2).getTime() - Date.now()
  vi.advanceTimersByTime(untilMidnight - 1)
  expect(check).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  expect(check).toHaveBeenCalledTimes(3)
})

it('启动延时是相对计时：前两秒的时钟跳变不改变第 4 秒的检查', () => {
  const check = vi.fn()
  const schedule = startUpdateSchedule(check)
  vi.advanceTimersByTime(2000)
  vi.setSystemTime(new Date(2024, 0, 3, 12))
  vi.advanceTimersByTime(1999)
  expect(check).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(check).toHaveBeenCalledTimes(1)
  schedule.stop()
})

it('时钟被向前校正两天后，最多一小时内重新计算本地日', () => {
  const checks: Date[] = []
  const schedule = startUpdateSchedule(() => checks.push(new Date()))
  vi.advanceTimersByTime(4000)
  expect(checks).toHaveLength(1)
  vi.setSystemTime(new Date(2024, 0, 3, 12))
  vi.advanceTimersByTime(60 * 60 * 1000)
  expect(checks).toHaveLength(2)
  schedule.stop()
})

it('时钟被向回校正后不会按旧时钟睡上几天', () => {
  const checks: Date[] = []
  const schedule = startUpdateSchedule(() => checks.push(new Date()))
  vi.advanceTimersByTime(4000)
  vi.setSystemTime(new Date(2023, 11, 20, 12))
  vi.advanceTimersByTime(60 * 60 * 1000)
  expect(checks).toHaveLength(2)
  schedule.stop()
})

it('注入的时钟决定本地日，定时器本身仍是相对延时', () => {
  let current = new Date(2024, 0, 1, 12)
  const check = vi.fn()
  const schedule = startUpdateSchedule(check, () => current)
  vi.advanceTimersByTime(4000)
  expect(check).toHaveBeenCalledTimes(1)
  current = new Date(2024, 0, 2, 1)
  schedule.resume()
  expect(check).toHaveBeenCalledTimes(2)
  schedule.stop()
})

it.each([0, 1])('已检查 %i 次时退出会清理定时器，之后 resume 无效', count => {
  const check = vi.fn()
  const schedule = startUpdateSchedule(check)
  vi.advanceTimersByTime(count * 4000)
  schedule.stop()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(new Date(2024, 0, 3).getTime() - Date.now())
  schedule.resume()
  expect(vi.getTimerCount()).toBe(0)
  expect(check).toHaveBeenCalledTimes(count)
})
