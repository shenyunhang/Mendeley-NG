/**
 * Three resident-answer costs that had no named rule.
 *
 * The full-text corpus held 728 MB of heap for the life of the window, the
 * references table kept a second copy of every reference list and normalised
 * it again on each keystroke, and the find walk published an unchanged answer
 * at every eight-page boundary. Each now has one pure rule and one wiring
 * point; these cases hold the rules value for value and keep the wiring from
 * drifting back.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { CORPUS_IDLE_MS, corpusIdleShouldEvict, createCorpusIdle } from '../shared/corpusIdle'
import { createRefHay } from '../shared/refHay'
import {
  countFindPublishes,
  createFindPublishBeat
} from '../src/lib/findPublishBeat'
import { shouldPublishFindHits } from '../src/lib/findPublish'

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

describe('the idle clock for the resident corpus', () => {
  it('evicts only an armed, elapsed, idle and quiet corpus', () => {
    expect(CORPUS_IDLE_MS).toBe(600_000)
    expect(corpusIdleShouldEvict(true, 100, 100 + CORPUS_IDLE_MS, CORPUS_IDLE_MS, false, false)).toBe(true)
    expect(corpusIdleShouldEvict(true, 100, 100 + CORPUS_IDLE_MS - 1, CORPUS_IDLE_MS, false, false)).toBe(false)
    expect(corpusIdleShouldEvict(false, 0, 10_000_000, CORPUS_IDLE_MS, false, false)).toBe(false)
    expect(corpusIdleShouldEvict(true, 100, 10_000_000, CORPUS_IDLE_MS, true, false)).toBe(false)
    expect(corpusIdleShouldEvict(true, 100, 10_000_000, CORPUS_IDLE_MS, false, true)).toBe(false)
    expect(corpusIdleShouldEvict(true, 100, 100 + CORPUS_IDLE_MS, 30_000, false, false)).toBe(true)
  })

  it('a hit moves the deadline, an invalidation disarms it', () => {
    let now = 1_000
    const idle = createCorpusIdle(() => now, 100)
    expect(idle.idleMs).toBe(100)
    expect(idle.touch()).toBe(100)
    expect(idle.expired(false, false)).toBe(false)
    now = 1_099
    expect(idle.expired(false, false)).toBe(false)
    now = 1_100
    expect(idle.expired(false, false)).toBe(true)
    expect(idle.expired(true, false)).toBe(false)
    expect(idle.expired(false, true)).toBe(false)
    idle.touch()
    expect(idle.expired(false, false)).toBe(false)
    now += 100
    expect(idle.expired(false, false)).toBe(true)
    idle.retire()
    expect(idle.expired(false, false)).toBe(false)
    now += 10_000
    expect(idle.expired(false, false)).toBe(false)
    expect(idle.touch()).toBe(100)
    expect(idle.expired(false, false)).toBe(false)
  })

  it('fulltext.ts uses one timer, touches on hits and fills, and voids through the one door', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain("import { CORPUS_IDLE_MS, createCorpusIdle } from '../../shared/corpusIdle'")
    expect(src).toContain('const corpusIdle = createCorpusIdle(() => Date.now(), CORPUS_IDLE_MS)')
    expect(src).toContain('corpusIdleTimer.unref?.()')
    expect(src).toContain('if (!corpusIdle.expired(busy, reading !== null)) {')
    expect(src).toContain('corpusIdle.retire()')
    expect((src.match(/keepCorpusAlive\(\)/g) ?? [])).toHaveLength(7)
    expect((src.match(/invalidateCorpus\(\)/g) ?? [])).toHaveLength(8)
    expect(src).toContain('const startedAt = flight.generation')
    expect(src).toContain('if (!current()) return blob ?? \'\'')
    expect(src).toContain('await Promise.all([textAsync(), loadMetaAsync()])')
  })
})

describe('one normalised copy per reference row', () => {
  it('computes once for a row and again only when the row is replaced', () => {
    let calls = 0
    const refHay = createRefHay((text) => {
      calls++
      return text.toLowerCase()
    })
    const row = { text: 'Alpha Beta' }
    expect(refHay(row)).toBe('alpha beta')
    expect(refHay(row)).toBe('alpha beta')
    expect(refHay(row)).toBe('alpha beta')
    expect(calls).toBe(1)
    expect(refHay({ text: 'Alpha Beta' })).toBe('alpha beta')
    expect(calls).toBe(2)
    expect(refHay({ text: '  ' })).toBe('  ')
    expect(calls).toBe(3)
  })

  it('reads a stored hay from an older cache without recomputing it', () => {
    let calls = 0
    const refHay = createRefHay((text) => {
      calls++
      return `new:${text}`
    })
    const legacy = { text: 'Smith 2020', hay: 'old:smith 2020' }
    expect(refHay(legacy)).toBe('old:smith 2020')
    expect(refHay(legacy)).toBe('old:smith 2020')
    expect(calls).toBe(0)
    expect(refHay({ text: 'Smith 2021' })).toBe('new:Smith 2021')
    expect(calls).toBe(1)
  })

  it('refsindex.ts writes one copy of the prose and reads both scans through the rule', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain("import { createRefHay } from '../../shared/refHay'")
    expect(src).toContain('const refHay = createRefHay(normaliseQuery)')
    expect((src.match(/const hay = refHay\(e\)/g) ?? [])).toHaveLength(2)
    expect(src).not.toContain('hay: normaliseQuery(got.text)')
    expect(src).not.toContain("hay: ''")
    expect(src).toContain("(e.hay === undefined || (typeof e.hay === 'string' && isWithinLength(e.hay, MAX_REF_ENTRY_TEXT)))")
    expect((src.match(/for \(const docId of sortedDocIds\(c\)\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('const nearIn = (hay: string) => nearSpansInWindows(hay, anchors, needle)')
  })
})

describe('a find boundary is only a render when the answer changed', () => {
  it('holds one dirty bit between boundaries', () => {
    const beat = createFindPublishBeat()
    expect(beat.shouldPublish(true)).toBe(false)
    beat.note(0)
    expect(beat.shouldPublish(true)).toBe(false)
    beat.note(3)
    expect(beat.shouldPublish(false)).toBe(false)
    expect(beat.shouldPublish(true)).toBe(true)
    expect(beat.shouldPublish(true)).toBe(false)
    beat.note(1)
    beat.note(2)
    expect(beat.shouldPublish(true)).toBe(true)
  })

  it('a sparse term drops 124 unchanged answers to two changed ones', () => {
    const dense = countFindPublishes(1000, new Set(Array.from({ length: 1000 }, (_, i) => i + 1)))
    expect(dense).toEqual({ boundaries: 124, changed: 124 })
    const sparse = countFindPublishes(1000, new Set([3, 900]))
    expect(sparse).toEqual({ boundaries: 124, changed: 2 })
    const none = countFindPublishes(1000, new Set())
    expect(none).toEqual({ boundaries: 124, changed: 0 })
    expect(countFindPublishes(8, new Set([1]))).toEqual({ boundaries: 0, changed: 0 })
  })

  it('the beat never changes the boundary rule itself', () => {
    expect(shouldPublishFindHits(8, 21)).toBe(true)
    expect(shouldPublishFindHits(16, 21)).toBe(true)
    expect(shouldPublishFindHits(21, 21)).toBe(false)
    expect(countFindPublishes(21, new Set([1, 9, 20]), 8).changed).toBeLessThanOrEqual(3)
  })

  it('usePdfFind.ts notes the new hits and publishes through the beat', () => {
    const src = read('src/lib/hooks/usePdfFind.ts')
    expect(src).toContain("import { createFindPublishBeat } from '../findPublishBeat'")
    expect(src).toContain('const beat = createFindPublishBeat()')
    expect(src).toContain('beat.note(hits.length)')
    expect(src).toContain('if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])')
    expect(src).toContain('s.finish(all)')
    expect(src).toContain('await consumeOrderedBatches(')
  })
})

describe('the new rules stay inside the build and the conventions', () => {
  it('the node project compiles the new renderer rule and all of shared', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/findPublishBeat.ts"')
    expect(config).toContain('"shared/**/*.ts"')
  })

  it('the conventions name the idle door, the row key and the beat', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('CORPUS_IDLE_MS')
    expect(handoff).toContain('createRefHay')
    expect(handoff).toContain('createFindPublishBeat')
  })
})
