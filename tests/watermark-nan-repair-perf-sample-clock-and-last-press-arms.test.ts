import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/**
 * Round-79 gates: the no-op sync arm's non-finite watermark, the memory
 * sampler's deadline, the three raw find-term setter paths, the last
 * unclaimed async press in the toolbar, the short-word slice budget, and the
 * macOS signature chain's clock. All six are anchored in source that already
 * exists; the first two also have an injected-behaviour case.
 */
const ROOT = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
const store = () => read('electron/main/store.ts')
const perf = () => read('electron/main/perf.ts')
const find = () => read('src/lib/hooks/usePdfFind.ts')
const toolbar = () => read('src/components/Toolbar.tsx')
const fulltext = () => read('electron/main/fulltext.ts')
const signcheck = () => read('scripts/signcheck.mjs')

const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  expect(a).toBeGreaterThanOrEqual(0)
  expect(b).toBeGreaterThan(a)
  return src.slice(a, b)
}

describe('an unreadable watermark is repaired by the no-op sync arm', () => {
  it('uses a finite-number door rather than a bare comparison that NaN defeats', () => {
    const arm = between(store(), 'if (!syncAnswerChanged(current, answer)) {', 'await atomicWriteLibraryAsync({')
    expect(arm).toContain('const previousMs = Date.parse(current.syncedAt)')
    expect(arm).toContain('!Number.isFinite(previousMs)')
    expect(arm).toContain('Date.parse(answer.syncedAt) < previousMs')
    expect(arm).not.toContain('Date.parse(answer.syncedAt) < Date.parse(current.syncedAt)')
    // Skipping the write is still the common answer.
    expect(arm).toContain('if (!repairsWatermark)')
    expect(arm).toContain('return { docs: current.docs')
  })

  it('the shape gate really lets a non-date string through, so the door is needed', () => {
    const gate = read('shared/librarySnapshotRead.ts')
    expect(gate).toContain("if (lib.syncedAt !== undefined && typeof lib.syncedAt !== 'string') return null")
    expect(gate).not.toContain('Date.parse(lib.syncedAt)')
    expect(Number.isNaN(Date.parse('not-a-date'))).toBe(true)
    expect(Date.parse('2026-01-01T00:00:00.000Z') < Number.NaN).toBe(false)
  })

  it('a finite future stamp still takes the same repair arm', () => {
    const arm = between(store(), 'if (!syncAnswerChanged(current, answer)) {', 'await atomicWriteLibraryAsync({')
    expect(arm).toContain('Date.parse(answer.syncedAt) < previousMs')
    expect(read('electron/main/library.ts')).toContain('const futureWatermark = previousMs > pullStartedAt')
  })
})

describe('the memory sampler has a deadline', () => {
  it('races executeJavaScript against a named clock and clears it on both arms', () => {
    const src = perf()
    expect(src).toContain('const MAX_PERF_MEMORY_SAMPLE_MS = 8_000')
    expect(src).toContain("const PERF_MEMORY_TIMED_OUT = Symbol('perf-memory-timeout')")
    expect(src).toContain('await Promise.race([')
    expect(src).toContain('clock = setTimeout(() => resolve(PERF_MEMORY_TIMED_OUT), MAX_PERF_MEMORY_SAMPLE_MS)')
    const tail = between(src, '    if (renderer === PERF_MEMORY_TIMED_OUT) {', '  return { mainBytes, processes, renderer }')
    expect(tail).toContain('renderer = null')
    expect(tail).toContain("console.warn('[perf] renderer sample timed out')")
    expect(tail).toContain('if (clock !== undefined) clearTimeout(clock)')
    // The four checkpoints are unchanged.
    expect((src.match(/await samplePerfMemory\(js\)/g) ?? [])).toHaveLength(4)
    expect(src).toContain("log('memory', JSON.stringify(samples))")
  })

  it('a renderer that never answers yields a named null sample, not a hung run', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.resetModules()
    vi.doMock('electron', () => ({
      app: { getAppMetrics: () => [] },
      BrowserWindow: class {}
    }))
    vi.doMock('../electron/main/store', () => ({ loadLibrarySnapshot: () => null }))
    vi.doMock('../electron/main/window', () => ({ setWin: () => {} }))
    try {
      const { samplePerfMemory } = await import('../electron/main/perf')
      const sample = samplePerfMemory(() => new Promise<unknown>(() => {}))
      await vi.advanceTimersByTimeAsync(8_000)
      const data = await sample
      expect(data).toMatchObject({ renderer: null, processes: [] })
      expect(data.mainBytes.rss).toBeGreaterThan(0)
      expect(warn).toHaveBeenCalledWith('[perf] renderer sample timed out')
    } finally {
      warn.mockRestore()
      vi.doUnmock('electron')
      vi.doUnmock('../electron/main/store')
      vi.doUnmock('../electron/main/window')
      vi.useRealTimers()
    }
  })
})

describe('every find-term setter moves the ref the debounce reads', () => {
  it('closing the box and switching papers both clear it before setFindQ', () => {
    const src = find()
    expect((src.match(/findTerm\.current = ''/g) ?? [])).toHaveLength(2)
    expect((src.match(/setFindQ\(''\)/g) ?? [])).toHaveLength(2)
    for (const at of [0, 1]) {
      const marker = "setFindQ('')"
      const from = at === 0 ? 0 : src.indexOf(marker) + marker.length
      const setter = src.indexOf(marker, from)
      const clear = src.indexOf("findTerm.current = ''", from)
      expect(clear).toBeGreaterThanOrEqual(0)
      expect(clear).toBeLessThan(setter)
      // The recent-search term is read before the ref is cleared.
      expect(src.indexOf('rememberRecentSearch(prev, findTerm.current)', from)).toBeLessThan(clear)
    }
  })

  it('the library query effect keeps its pinned setter and advances the ref first', () => {
    const src = find()
    expect(src).toContain('findTerm.current = raw')
    expect(src).toContain('setFindQ(raw)')
    expect(src.indexOf('findTerm.current = raw')).toBeLessThan(src.indexOf('setFindQ(raw)'))
    // The manual-takeover wrapper and the timer's word gate stay intact.
    expect(src).toContain('setFindQ: setManualFindQ')
    expect(src).toContain('if (findTerm.current !== findQ) return')
    expect(src).toContain('scan.current?.cancel()')
  })
})

describe('the last async toolbar press owns a synchronous claim', () => {
  it('claims only the arm with the status read and releases it in finally', () => {
    const src = toolbar()
    expect(src).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(src).toContain('const toggleClaim = useRef(createPressClaim())')
    const arm = between(src, '          if (next) {', "        title={t(toggleView.titleKey)}")
    expect(arm).toContain('if (!toggleClaim.current.claim()) return')
    expect(arm).toContain('const claim = toggleClaim.current')
    expect(arm).toContain('claim.release()')
    expect(arm.indexOf('if (!toggleClaim.current.claim()) return')).toBeLessThan(arm.indexOf('setStatusPending(true)'))
    expect(arm).toContain('if (belongsHere()) setStatusPending(false)')
  })

  it('leaving the pane swaps the instance so an old finally cannot unlock a new press', () => {
    const effect = between(toolbar(), '  useEffect(() => {', '  const searching =')
    expect(effect).toContain("if (p.view.kind !== 'fulltext') setStatusPending(false)")
    expect(effect).toContain('toggleClaim.current = createPressClaim()')
    expect(effect).toContain('}, [p.view.kind])')
  })
})

describe('the short-word pass bounds how much corpus one step may copy', () => {
  it('yields before a slice that would cross the room, keeping absolute offsets', () => {
    const src = fulltext()
    expect(src).toContain('const MAX_SEARCH_SLICE_UNITS_PER_STEP = 1 << 20')
    const loop = between(src, '    let candidatesSeen = 0', '  for (const [id, at] of docsWithAllWords')
    expect(loop).toContain('let sliceUnits = 0')
    expect(loop).toContain('if (++candidatesSeen % CHUNK_DOCS === 0) yield')
    // A neighbouring paper can no longer supply a trailing code unit.
    expect(loop).toMatch(/const want = e\.len\s*$/m)
    expect(loop).toContain('if (sliceUnits + want > MAX_SEARCH_SLICE_UNITS_PER_STEP) {')
    expect(loop).toContain('sliceUnits += want')
    expect(loop).toContain('const piece = body.slice(e.start, end)')
    expect(loop).toContain('const at = e.start + local')
    expect(loop).toContain('if (!wordBoundaryMatch(piece, local, t)) continue')
    expect(loop.indexOf('const want =')).toBeLessThan(loop.indexOf('const piece ='))
    expect(loop.indexOf('sliceUnits = 0\n        yield')).toBeLessThan(loop.indexOf('const piece ='))
  })
})

describe('the macOS signature chain has a clock of its own', () => {
  it('uses one deadline for the dmg, zip and app loops', () => {
    const src = signcheck()
    expect(src).toContain('const SIGNCHECK_CHAIN_BUDGET_MS = 20 * 60_000')
    expect(src).toContain('const chainDeadline = Date.now() + SIGNCHECK_CHAIN_BUDGET_MS')
    expect(src).toContain("throw new Error('signcheck chain clock expired')")
    expect((src.match(/withinChainClock\(\)/g) ?? [])).toHaveLength(3)
    // The three per-call clocks and the installer cap are unchanged.
    expect((src.match(/timeout: OS_CALL_TIMEOUT_MS/g) ?? [])).toHaveLength(3)
    expect(src).toContain('const MAX_SIGNCHECK_INSTALLERS = 16')
    expect(src).toContain('const MAX_SIGNCHECK_APPS = 8')
  })
})
