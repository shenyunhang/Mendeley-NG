import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createPressClaim } from '../src/lib/pressClaim'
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
/** Source-string guards must survive a CRLF checkout on windows-latest. */
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const between = (src: string, from: string, to: string): string => {
  const at = src.indexOf(from)
  return src.slice(at, src.indexOf(to, at + from.length))
}

const nth = (src: string, needle: string, n: number): number => {
  let at = -1
  for (let i = 0; i <= n; i++) at = src.indexOf(needle, at + 1)
  return at
}

describe('one synchronous claim for one asynchronous run', () => {
  it('the second press in the same frame is refused before any state commit', () => {
    const claim = createPressClaim()
    expect(claim.claim()).toBe(true)
    expect(claim.claim()).toBe(false)
    expect(claim.claim()).toBe(false)
  })

  it('release is idempotent and the next real press can start', () => {
    const claim = createPressClaim()
    expect(claim.claim()).toBe(true)
    claim.release()
    claim.release()
    expect(claim.claim()).toBe(true)
  })

  it('two presses start one invoke, and the late finally cannot wipe the next one', async () => {
    const claim = createPressClaim()
    let started = 0
    let settled = 0
    let resolveRun!: () => void
    const invoke = new Promise<void>((r) => { resolveRun = r })
    const press = async (): Promise<boolean> => {
      if (!claim.claim()) return false
      started++
      try {
        await invoke
        return true
      } finally {
        settled++
        claim.release()
      }
    }
    // Both presses share one render closure; neither has committed `busy`.
    const first = press()
    const second = press()
    expect(await second).toBe(false)
    expect(started).toBe(1)
    expect(settled).toBe(0)
    resolveRun()
    expect(await first).toBe(true)
    expect(settled).toBe(1)
    // The third press is a real one, not the tail of the second.
    const third = press()
    expect(started).toBe(2)
    resolveRun()
    expect(await third).toBe(true)
  })

  it('a failure arm releases the gate as well as a success arm', async () => {
    const claim = createPressClaim()
    const run = async (fail: boolean) => {
      if (!claim.claim()) return 'refused'
      try {
        if (fail) throw new Error('lost channel')
        return 'done'
      } finally {
        claim.release()
      }
    }
    await expect(run(true)).rejects.toThrow('lost channel')
    expect(await run(false)).toBe('done')
  })

  it('a gate is released even when the answer arm refuses to report', () => {
    const claim = createPressClaim()
    const mayReport = () => false
    expect(claim.claim()).toBe(true)
    // The state write stays behind the scope door; the release cannot.
    claim.release()
    if (mayReport()) throw new Error('unreachable')
    expect(claim.claim()).toBe(true)
  })

  it('the rule is pure and typechecked with the other pure rules', () => {
    const rule = read('src/lib/pressClaim.ts')
    expect(rule).toContain('export function createPressClaim(): PressClaim')
    expect(rule).not.toContain("from 'react'")
    expect(rule).not.toContain("from 'electron'")
    expect(read('tsconfig.node.json')).toContain('"src/lib/pressClaim.ts"')
  })
})

describe('the two batch starts write to the cloud once per press', () => {
  it('query, add and retry share one claim in the identifier pane', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(view).toContain('const runClaim = useRef(createPressClaim())')
    expect((view.match(/if \(!runClaim\.current\.claim\(\)\) return/g) ?? [])).toHaveLength(3)
    expect((view.match(/runClaim\.current\.release\(\)/g) ?? [])).toHaveLength(3)
    // Releases live in the three existing finally arms, not in new ones.
    expect((view.match(/finally \{/g) ?? [])).toHaveLength(3)
    for (const at of [0, 1, 2].map((n) =>
      nth(view, 'runClaim.current.release()', n)
    )) {
      expect(view.slice(at - 500, at)).toContain('} finally {')
    }
    // The render-facing guards and the two dispatch paths stay as they were.
    expect(view).toContain('if (!q || busy || retrying !== null) return')
    expect(view).toContain('if (busy || !text.trim()) return')
    expect(view).toContain('void resolve()')
    // A StrictMode remount must not revive a claim owned by a live run.
    const effect = between(view, 'useEffect(() => {', '}, [])')
    expect(effect).toContain('aliveRef.current = true')
    expect(effect).not.toContain('runClaim.current')
  })

  it('the empty-paste early exit does not take the claim', () => {
    const resolve = between(read('src/components/AddByIdView.tsx'), 'const resolve = async () => {', '/** Replace one row in place.')
    expect(resolve.indexOf('if (!all.length) return')).toBeLessThan(
      resolve.indexOf('if (!runClaim.current.claim()) return')
    )
    expect(resolve.indexOf('if (!runClaim.current.claim()) return')).toBeLessThan(
      resolve.indexOf('setBusy(true)')
    )
  })

  it('the import pane keeps its state guard next to the claim', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(view).toContain('const runClaim = useRef(createPressClaim())')
    expect(view.indexOf('if (!runClaim.current.claim()) return')).toBeGreaterThan(
      view.indexOf('if (busy) return')
    )
    const run = between(view, 'const run = async () => {', 'return (')
    expect(run.indexOf('runClaim.current.release()')).toBeGreaterThan(run.indexOf('} finally {'))
    expect(run).toContain('const { answers, attempted, stopped } = await runStoppableBatch(')
  })

  it('the disabled states and the busy states now read the same domain', () => {
    const byId = read('src/components/AddByIdView.tsx')
    expect((byId.match(/aria-busy=\{busy \|\| undefined\}/g) ?? [])).toHaveLength(2)
    expect(byId).toContain("progress?.phase === 'add' ? t('添加中…')")
    expect(byId).toContain("progress?.phase === 'resolve' ? t('查询中…')")
    const imp = read('src/components/ImportView.tsx')
    expect(imp).toContain('aria-busy={busy || undefined}')
    expect(imp).toContain("title={busy ? t('导入中…') : undefined}")
    expect(imp).toContain('onClick={run}')
    expect(imp).toContain(">{t('重试')}</button>")
    const keys = new Set(translatedKeys())
    for (const label of ['查询中…', '添加中…', '导入中…']) {
      expect(keys.has(label)).toBe(true)
      expect(makeTranslator('en')(label).length).toBeGreaterThan(2)
    }
  })
})

describe('the four stop channels own one invoke each', () => {
  it('the export cancel releases its claim before the lifetime door', () => {
    const exp = read('src/lib/hooks/useExport.ts')
    expect(exp).toContain("import { createPressClaim } from '../pressClaim'")
    expect(exp).toContain('const leaveStopClaim = useRef(createPressClaim())')
    const cancel = between(exp, 'const cancelLeave = async () => {', '/**\n   * Exports ask')
    expect(cancel.indexOf('if (!leaveStopClaim.current.claim()) return')).toBeGreaterThan(
      cancel.indexOf('if (leaveStopping) return')
    )
    const tail = cancel.slice(cancel.indexOf('} finally {'))
    expect(tail.indexOf('leaveStopClaim.current.release()')).toBeLessThan(
      tail.indexOf('if (runLife.current.mayReport()) setLeaveStopping(false)')
    )
  })

  it('the references cancel keeps its three answer arms scoped', () => {
    const app = readAppSource(read)
    const cancel = between(app, 'const cancelRefsBuild = useCallback(async () => {', 'const retryRefs =')
    expect(cancel).toContain('if (!refsStopClaim.current.claim()) return')
    expect((cancel.match(/refsAnswerScope\.current\.mayReport\(from\)/g) ?? [])).toHaveLength(3)
    const tail = cancel.slice(cancel.indexOf('} finally {'))
    expect(tail.indexOf('refsStopClaim.current.release()')).toBeLessThan(tail.indexOf('mayReport(from)'))
    expect(tail).toContain('setRefsStopping(false)')
  })

  it('the rename cancel keeps its three lifetime checks scoped', () => {
    const app = readAppSource(read)
    const cancel = between(app, 'const cancelRename = async () => {', 'const renameStep =')
    expect(cancel).toContain('if (!renameStopClaim.current.claim()) return')
    expect((cancel.match(/renameLife\.current\.mayReport\(\)/g) ?? [])).toHaveLength(3)
    const tail = cancel.slice(cancel.indexOf('} finally {'))
    expect(tail.indexOf('renameStopClaim.current.release()')).toBeLessThan(
      tail.indexOf('if (renameLife.current.mayReport()) setRenameStopping(false)')
    )
  })

  it('the citation refresh stop has one exit for its in-flight claim', () => {
    const app = readAppSource(read)
    const stop = between(app, 'const stopCitationRefresh = async () => {', '  return {\n    citationCounts,')
    expect(stop).toContain('if (!citationStopClaim.current.claim()) return')
    expect(stop.indexOf('if (!citationStopClaim.current.claim()) return')).toBeGreaterThan(
      stop.indexOf('if (!citationRefreshActive.current || citationRefreshStopping) return')
    )
    expect(stop).toContain('const from = viewRef.current.read()')
    expect(stop).toContain('if (!viewRef.current.still(from)) return')
    const tail = stop.slice(stop.indexOf('} finally {'))
    expect(tail).toContain('citationStopClaim.current.release()')
    expect(tail).not.toContain('setCitationRefreshStopping(false)')
  })

  it('all four App claims are declared once and no new contract was added', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createPressClaim } from '../pressClaim'")
    for (const name of ['refsStopClaim', 'refsRetryClaim', 'renameStopClaim', 'citationStopClaim']) {
      expect((app.match(new RegExp(`const ${name} = useRef\\(createPressClaim\\(\\)\\)`, 'g')) ?? []))
        .toHaveLength(1)
      expect(app).toContain(`${name}.current.release()`)
    }
    expect(read('src/global.d.ts')).toContain('cancelLeaveLibrary: () => Promise')
  })
})
