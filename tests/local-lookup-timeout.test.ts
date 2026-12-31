/**
 * The two local-index lookups must answer even when their IPC channel never
 * does. A ceiling that reports the wrong cause is as bad as no ceiling: both
 * corpora live on this machine, so "check your connection" would send the
 * reader away from the retry button that actually helps.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  LocalLookupTimeoutError,
  describeLookupFailure,
  lookupWithTimeout
} from '../src/lib/localLookupTimeout'
import { IpcTimeoutError, type TimeoutClock } from '../src/lib/ipcTimeout'
import { IPC_LOOKUP_TIMEOUT_MS } from '../src/lib/timing'
import { classifyActionFailure } from '../src/lib/actionFailure'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const TIMEOUT_SENTENCE = '本地索引查询没能完成，请重试一次；仍然没有答复再重建索引。'

describe('a local lookup ceiling', () => {
  it('uses its own product duration and releases the clock on a real answer', async () => {
    expect(IPC_LOOKUP_TIMEOUT_MS).toBe(20000)
    const clock = new ManualClock()
    const d = deferred<string>()
    const race = lookupWithTimeout(d.promise, clock)
    expect(clock.pending()).toBe(1)
    d.resolve('hits')
    await expect(race).resolves.toBe('hits')
    expect(clock.pending()).toBe(0)
    expect(clock.cleared).toHaveLength(1)
  })

  it('rejects with the local error when nothing answers, and clears the clock', async () => {
    const clock = new ManualClock()
    const race = lookupWithTimeout(deferred<string>().promise, clock)
    await Promise.resolve()
    clock.fire()
    await expect(race).rejects.toBeInstanceOf(LocalLookupTimeoutError)
    expect(clock.cleared).toHaveLength(1)
  })

  it('does not look like a network fault to the shared classifier', () => {
    expect(classifyActionFailure(new LocalLookupTimeoutError(20000))).toBe('other')
    expect(new LocalLookupTimeoutError(20000).message.toLowerCase()).not.toContain('timeout')
  })

  it('answers a hung lookup with a retry/rebuild sentence, not connection advice', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    for (const error of [new LocalLookupTimeoutError(20000), new IpcTimeoutError(8000)]) {
      expect(describeLookupFailure(error, en('正文检索失败'), en))
        .toBe(en(TIMEOUT_SENTENCE))
      expect(describeLookupFailure(error, zh('正文检索失败'), zh))
        .toBe(TIMEOUT_SENTENCE)
      expect(describeLookupFailure(error, en('正文检索失败'), en))
        .not.toContain('connection')
    }
    expect(new Set(translatedKeys()).has(TIMEOUT_SENTENCE)).toBe(true)
  })

  it('leaves ordinary lookup failures on the normal friendly-error path', () => {
    const en = makeTranslator('en')
    const line = describeLookupFailure(new Error('ENOENT: missing index'), en('正文检索失败'), en)
    expect(line).toContain('Full-text search failed')
    expect(line).toContain('Check permissions or free disk space')
  })
})

describe('both local lookup panes are wired to the ceiling', () => {
  it('the full-text hook wraps ft:search so the searching state can end', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook).toContain('lookupWithTimeout(window.api.ftSearch(q))')
    expect(hook).toContain('(error) => setFtError(error)')
    expect(hook).not.toContain('(q) => window.api.ftSearch(q)')
  })

  it('the full-text view renders the shared sentence with its retry button', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain("describeLookupFailure(error, t('正文检索失败'), t)")
    expect(view).toContain('{failureText ? (')
    expect(view).toContain('onClick={onRetry}')
  })

  it('the references search is bounded and its fault reaches the banner', () => {
    const app = read('src/lib/hooks/useReferenceSearch.ts')
    expect(app).toContain('lookupWithTimeout(window.api.searchRefs(q))')
    expect(app).toContain('setRefsError(describeLookupFailure(e, tr(whatKey), tr))')
    // The rejection path has to release the searching state, or the banner
    // arrives under a label that still claims a lookup is in flight.
    expect(app).toContain('setRefsSearching(false)')
  })
})
