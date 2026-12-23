import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_WORK_QUEUE_LIMIT,
  normalizedQueueLimit,
  queueAtCeiling,
  queueOverflowError
} from '../shared/workQueueCeiling'
import { createLookupFlights, LOOKUP_FLIGHT_LANES } from '../shared/lookupFlights'
import { createDownloadLimiter } from '../shared/downloadLanes'

/**
 * Both lane pools used to be bounded while the FIFO behind them was not. A
 * refused request has to be rejected rather than queued, and must not leave
 * a key in the flight map or a lane in limbo: the reader can then press again
 * and get a real answer instead of a replayed failure.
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

const never = <T,>(): Promise<T> => new Promise<T>(() => {})

describe('one ceiling for the work waiting behind the lanes', () => {
  it('the ceiling is a named budget larger than every lane pool', () => {
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBe(24)
    expect(DEFAULT_WORK_QUEUE_LIMIT).toBeGreaterThan(LOOKUP_FLIGHT_LANES)
    expect(normalizedQueueLimit(undefined)).toBe(DEFAULT_WORK_QUEUE_LIMIT)
    expect(normalizedQueueLimit(Number.NaN)).toBe(DEFAULT_WORK_QUEUE_LIMIT)
    expect(normalizedQueueLimit(2.7)).toBe(2)
    expect(normalizedQueueLimit(-4)).toBe(1)
    expect(queueAtCeiling(2, 2)).toBe(true)
    expect(queueAtCeiling(1, 2)).toBe(false)
    expect(queueOverflowError('lookup').message).toContain('lookup')
    // A full queue is a load answer, not a reason to blame the connection.
    expect(queueOverflowError('download').message).not.toContain('timeout')
  })

  it('a lookup refused at the ceiling is retryable and keeps the FIFO intact', async () => {
    const flights = createLookupFlights<string>(1, 0, 2)
    void flights.answer('a', never<string>).catch(() => {})
    void flights.answer('b', never<string>).catch(() => {})
    void flights.answer('c', never<string>).catch(() => {})
    expect(flights.active()).toBe(1)
    expect(flights.waiting()).toBe(2)
    await expect(flights.answer('d', never<string>)).rejects.toThrow('lookup queue is full')
    await expect(flights.answer('d', never<string>)).rejects.toThrow('lookup queue is full')
    expect(flights.waiting()).toBe(2)
    expect(flights.active()).toBe(1)
    // A key that is already queued still coalesces instead of being refused.
    expect(flights.answer('c', never<string>)).toBe(flights.answer('c', never<string>))
    expect(flights.waiting()).toBe(2)
  })

  it('a refused download does not leak a lane or retire a real waiter', async () => {
    const gates: Array<() => void> = []
    const limiter = createDownloadLimiter<string>(1, 2)
    const held = limiter.run(() => new Promise<string>((resolve) => gates.push(() => resolve('ok'))))
    const queued: Promise<string>[] = [
      limiter.run(async () => 'first'),
      limiter.run(async () => 'second')
    ]
    expect(limiter.active()).toBe(1)
    expect(limiter.queued()).toBe(2)
    await expect(limiter.run(async () => 'overflow')).rejects.toThrow('download queue is full')
    expect(limiter.queued()).toBe(2)
    expect(limiter.active()).toBe(1)
    gates[0]?.()
    expect(await held).toBe('ok')
    expect(await Promise.all(queued)).toEqual(['first', 'second'])
    expect(limiter.active()).toBe(0)
    expect(limiter.queued()).toBe(0)
  })

  it('the default ceiling still lets a short burst through', async () => {
    const flights = createLookupFlights<number>(2, 0)
    const work = Array.from({ length: DEFAULT_WORK_QUEUE_LIMIT }, (_, i) =>
      flights.answer('k' + i, async () => i)
    )
    expect(await Promise.all(work)).toHaveLength(DEFAULT_WORK_QUEUE_LIMIT)
    expect(flights.waiting()).toBe(0)
    expect(flights.active()).toBe(0)
  })

  it('both pools import and use the shared ceiling', () => {
    const module = read('shared/workQueueCeiling.ts')
    const lookups = read('shared/lookupFlights.ts')
    const downloads = read('shared/downloadLanes.ts')
    expect(module).toContain('export const DEFAULT_WORK_QUEUE_LIMIT = 24')
    expect(lookups).toContain("queueOverflowError('lookup')")
    expect(lookups).toContain('queueLimit: number = DEFAULT_WORK_QUEUE_LIMIT')
    expect(downloads).toContain("queueOverflowError('download')")
    expect(downloads).toContain('queueLimit: number = DEFAULT_WORK_QUEUE_LIMIT')
    // Neither caller has to name the ceiling: the default is the wiring.
    expect(read('electron/main/ipc/docs.ts')).toContain('const lookupFlights = createLookupFlights<MetaCandidate[]>()')
    expect(read('electron/main/ipc/files.ts')).toContain('createDownloadLimiter<PdfDownloadResult>(DOWNLOAD_LANES)')
  })
})
