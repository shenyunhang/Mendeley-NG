/**
 * The four surfaces this pass closed.
 *
 * - A finished duplicate merge spread either the cloud's whole-row PATCH
 *   reply or, with no patch, the keeper captured at confirm time over the
 *   current row. `applyMergeDupesAnswer` narrows that ending to the rows it
 *   removed and the fields the answer names.
 * - Three `installUpdate()` presses still had no ceiling, and the project
 *   homepage / redirect-URL copy presses were the last two short verdict
 *   channels with a handwritten then/catch. `updateInstallAnswer` and
 *   `runBoundAcknowledgedAction` give them a named local deadline.
 * - The twenty-fourth coarse pass raises the empty-state action and the
 *   all-fields input, the last two press surfaces on the generic baseline.
 *
 * The answer rule and the ceiling are pure and tested with a fake clock.
 * The rest are source-level guards for the wiring, CSS, whitelist, smoke
 * assertions and handoff conventions.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyMergeDupesAnswer } from '../src/lib/mergeAnswer'
import {
  localAckAnswer,
  runBoundAcknowledgedAction
} from '../src/lib/localAckAnswer'
import { IPC_STATUS_TIMEOUT_MS } from '../src/lib/timing'
import { makeTranslator } from '../src/lib/i18n'
import type { TimeoutClock } from '../shared/clocks'
import type { Doc } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const row = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, title: id, ...extra })

/** A clock whose deadlines only fire when the test says so. */
function manualClock() {
  const tasks = new Map<number, () => void>()
  let id = 0
  let cleared = 0
  const clock: TimeoutClock = {
    set: (fn) => {
      const key = ++id
      tasks.set(key, fn)
      return key
    },
    clear: (h) => {
      tasks.delete(h as number)
      cleared += 1
    },
    now: () => 0
  }
  return {
    clock,
    tick: () => {
      for (const [key, fn] of [...tasks]) {
        tasks.delete(key)
        fn()
      }
    },
    pending: () => tasks.size,
    clears: () => cleared
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** The old ending: spread the answer or the captured keeper over the row. */
function oldMerge(
  current: Doc[],
  removed: ReadonlySet<string>,
  keeperId: string,
  answer: Doc
): Doc[] {
  return current
    .filter((d) => !removed.has(d.id))
    .map((d) => (d.id === keeperId ? { ...d, ...answer } : d))
}

describe('a finished merge owns its removals and its answer', () => {
  it('an empty removal and no answer hand back the very same array', () => {
    const current = [row('a'), row('b')]
    expect(applyMergeDupesAnswer(current, new Set(), null)).toBe(current)
    expect(applyMergeDupesAnswer(current, new Set(['x']), null)).toBe(current)
  })

  it('removing the losers keeps row order and every other row identity', () => {
    const a = row('a')
    const b = row('b')
    const c = row('c')
    const docs = [a, b, c]
    const next = applyMergeDupesAnswer(docs, new Set(['b']), null)
    expect(next).not.toBe(docs)
    expect(next).toEqual([a, c])
    expect(next[0]).toBe(a)
    expect(next[1]).toBe(c)
  })

  it('no patch never folds the captured keeper back into the current row', () => {
    const captured = row('a', { starred: false })
    const current = [row('a', { starred: true, localPdf: 'a.pdf' }), row('b')]
    const next = applyMergeDupesAnswer(current, new Set(['b']), null)
    expect(next[0]).toBe(current[0])
    const old = oldMerge(current, new Set(['b']), 'a', captured)[0]
    expect(old.starred).toBe(false)
    expect(next[0].starred).toBe(true)
  })

  it('an answer names its fields and every unnamed field comes from the current row', () => {
    const answer = row('a', { title: 'Cloud title', starred: true })
    const current = [row('a', { localPdf: 'downloaded.pdf', tags: ['later'] }), row('b')]
    const next = applyMergeDupesAnswer(current, new Set(['b']), answer)
    expect(next[0]).toMatchObject({
      id: 'a', title: 'Cloud title', starred: true,
      localPdf: 'downloaded.pdf', tags: ['later']
    })
  })

  it('an answer identical to the current row does not rebuild it', () => {
    const a = row('a', { title: 'Same', tags: ['x'] })
    const docs = [a, row('b')]
    const next = applyMergeDupesAnswer(docs, new Set(['b']), { ...a })
    expect(next[0]).toBe(a)
  })

  it('an answer for a different row changes nothing on the keeper', () => {
    const a = row('a')
    const docs = [a, row('b')]
    const next = applyMergeDupesAnswer(docs, new Set(['b']), row('z', { title: 'Other' }))
    expect(next[0]).toBe(a)
    expect(next).toHaveLength(1)
  })

  it('a missing keeper row is not resurrected by the answer', () => {
    const docs = [row('b'), row('c')]
    const next = applyMergeDupesAnswer(docs, new Set(['b']), row('a'))
    expect(next.map((d) => d.id)).toEqual(['c'])
  })

  it('removal and a changed answer happen in one pass', () => {
    const docs = [row('a'), row('b'), row('c')]
    const next = applyMergeDupesAnswer(docs, new Set(['b', 'c']), row('a', { title: 'New' }))
    expect(next.map((d) => d.id)).toEqual(['a'])
    expect(next[0].title).toBe('New')
  })
})

describe('short local verdict channels have one named ceiling', () => {
  it('the local ceiling uses the status budget', () => {
    expect(IPC_STATUS_TIMEOUT_MS).toBe(8000)
  })

  it('an answer that arrives first is the answer and the timer is cleared', async () => {
    const c = manualClock()
    const r = { ok: true }
    await expect(localAckAnswer(Promise.resolve(r), c.clock)).resolves.toBe(r)
    expect(c.pending()).toBe(0)
    expect(c.clears()).toBe(1)
    c.tick()
    expect(c.pending()).toBe(0)
  })

  it('a stalled local channel gives a neutral error, not a connection line', async () => {
    const c = manualClock()
    const pending = deferred<boolean>()
    const answer = localAckAnswer(pending.promise, c.clock)
    expect(c.pending()).toBe(1)
    c.tick()
    await expect(answer).rejects.toThrow('IPC 未在 8000 ms 内答复')
    await expect(answer).rejects.not.toThrow('timeout')
    expect(c.clears()).toBe(1)
    // Promise.race keeps a handler on the loser, so this is not unhandled.
    pending.resolve(true)
    await Promise.resolve()
  })

  it('a real rejection keeps its own cause before the deadline', async () => {
    const c = manualClock()
    const answer = localAckAnswer(Promise.reject(new Error('channel lost')), c.clock)
    await expect(answer).rejects.toThrow('channel lost')
    expect(c.pending()).toBe(0)
  })

  it('a successful copy still gives the receipt and reports no failure', async () => {
    const lines: string[] = []
    const ok = await runBoundAcknowledgedAction(
      () => localAckAnswer(Promise.resolve(true)),
      '复制失败', makeTranslator('en'),
      (line) => lines.push(line),
      () => undefined
    )
    expect(ok).toBe(true)
    expect(lines).toEqual([])
  })

  it('a resolved ok:false reports one actionable line', async () => {
    const lines: string[] = []
    const ok = await runBoundAcknowledgedAction(
      () => localAckAnswer(Promise.resolve({ ok: false, error: 'ENOENT' })),
      '打开项目主页失败', makeTranslator('en'),
      (line) => lines.push(line),
      () => undefined
    )
    expect(ok).toBe(false)
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('ENOENT')
  })
})

describe('wiring and interface guards', () => {
  it('the merge delegate uses the answer rule and keeps the no-patch shape', () => {
    const app = readAppSource(read)
    expect(app).toContain('const docs = applyMergeDupesAnswer(l.docs, gone, answer)')
    expect(app).toContain('let answer: Doc | null = null')
    expect(app).toContain('return docs === l.docs ? l : { ...l, docs }')
    expect(app).toContain('if (hadPatch) {')
    expect(app).not.toContain('{ ...d, ...updated }')
    expect(read('src/lib/mergeAnswer.ts')).toContain('patchedRow(row, answer)')
  })

  it('all three install presses and the two short channels go through a ceiling', () => {
    const app = readAppSource(read)
    expect((app.match(/updateInstallAnswer\(window\.api\.installUpdate\(\)\)/g) ?? []).length).toBe(3)
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('runBoundAcknowledgedAction(')
    expect(toolbar).toContain("'打开项目主页失败', t, (message) => {")
    expect(toolbar).toContain('if (!tokenScope.current.mayReport(from)) return')
    expect(toolbar).toContain('updateInstallAnswer(window.api.installUpdate()).then(')
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain('window.api.copyText(OAUTH_REDIRECT)')
    expect(guide).toContain("'复制失败', t,")
    expect(guide).toContain('copyingRef.current = false')
  })

  it('the twenty-fourth coarse pass grows press surfaces on touch only', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('/* Twenty-fourth pass:'))
    expect(css.indexOf('/* Twenty-fourth pass:')).toBeGreaterThan(css.indexOf('/* Twenty-third pass:'))
    expect(block).toContain('.ft-empty-action,')
    expect(block).toContain('.all-fields-input {')
    expect(block).toContain('min-height: 44px;')
    expect(block).not.toContain('min-width: 44px')
    expect(read('src/styles/overlays.css')).toContain('margin-top: 10px;')
    expect(read('src/styles/details.css')).toContain('min-width: 0;')
  })

  it('both new pure modules, whitelist entries, smoke guards and conventions are in the project', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/mergeAnswer.ts"')
    expect(read('tsconfig.node.json')).toContain('"src/lib/localAckAnswer.ts"')
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('const docs = applyMergeDupesAnswer(l.docs, gone, answer)')
    expect(smoke).toContain('runBoundAcknowledgedAction(')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('合并重复文献的迟到答复只合进当前行')
    expect(handoff).toContain('最后三个安装更新按压与两个短通道各有具名上限')
    expect(handoff).toContain('第二十四批 coarse 触控')
  })
})
