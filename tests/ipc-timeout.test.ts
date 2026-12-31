/**
 * An invoke that never answers used to leave a pane in a permanent loading
 * state with no retry button. The ceiling must not leak a timer, must not
 * turn a late answer into an unhandled rejection, and must be wired to the
 * references status reads that can actually hang.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { IpcTimeoutError, raceWithTimeout, type TimeoutClock } from '../src/lib/ipcTimeout'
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

class ManualClock implements TimeoutClock {
  private jobs = new Map<number, () => void>()
  private next = 1
  readonly cleared: number[] = []
  set(fn: () => void, _ms: number): unknown {
    const id = this.next++
    this.jobs.set(id, fn)
    return id
  }
  clear(handle: unknown): void {
    this.cleared.push(handle as number)
    this.jobs.delete(handle as number)
  }
  fire(): void {
    for (const [id, fn] of [...this.jobs]) {
      this.jobs.delete(id)
      fn()
    }
  }
  pending(): number { return this.jobs.size }
}

function deferred<T>() {
  let resolve: (v: T) => void = () => {}
  let reject: (e: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('raceWithTimeout', () => {
  it('returns the answer and clears its timer', async () => {
    const clock = new ManualClock()
    const d = deferred<string>()
    const race = raceWithTimeout(d.promise, 8000, undefined, clock)
    expect(clock.pending()).toBe(1)
    d.resolve('ok')
    await expect(race).resolves.toBe('ok')
    expect(clock.pending()).toBe(0)
    expect(clock.cleared.length).toBe(1)
  })

  it('rejects with a named timeout when nothing answers', async () => {
    const clock = new ManualClock()
    const race = raceWithTimeout(deferred<string>().promise, 8000, undefined, clock)
    await Promise.resolve()
    clock.fire()
    await expect(race).rejects.toBeInstanceOf(IpcTimeoutError)
    expect(clock.cleared.length).toBe(1)
  })

  it('passes a real rejection through and still releases the timer', async () => {
    const clock = new ManualClock()
    const d = deferred<string>()
    const race = raceWithTimeout(d.promise, 8000, undefined, clock)
    d.reject(new Error('ENOENT'))
    await expect(race).rejects.toThrow('ENOENT')
    expect(clock.pending()).toBe(0)
  })

  it('uses the injected error maker and the named product duration', () => {
    expect(new IpcTimeoutError(8000).ms).toBe(8000)
    expect(IPC_STATUS_TIMEOUT_MS).toBe(8000)
    expect(read('src/lib/timing.ts')).toContain('IPC_STATUS_TIMEOUT_MS = 8000')
  })

  it('guards all three references status reads', () => {
    const app = readAppSource(read)
    expect(app).toContain('raceWithTimeout(window.api.refsStatus(), IPC_STATUS_TIMEOUT_MS)')
    expect((app.match(/readRefsStatus\(\)/g) ?? []).length).toBe(3)
    expect(app).not.toContain('void window.api.refsStatus()')
  })

  it('the references pane no longer tells the reader to close and reopen it', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('{!building && !status && error ? (')
    expect(refs).not.toContain('关掉这个面板再打开')
    const full = read('src/components/FullTextView.tsx')
    expect(full).toContain('{failureText ? (')
    expect(full).toContain('!groups.length && failureText')
    expect(read('src/lib/hooks/useFullText.ts')).toContain('(error) => setFtError(error)')
  })
})
