/**
 * The surfaces this pass closed.
 *
 * - `refIx` was the last large derived answer that walked the whole library
 *   whenever `docs` got a new array identity with the same rows. The two id
 *   Maps and the two sorted arrays already hold still in that case.
 * - Three optional reads still ended in a bare `catch` that said nothing, so
 *   a timed-out worker was indistinguishable from a legitimate empty answer.
 * - Four pane head stats carried their whole sentence in `title` but never
 *   announced a changed count; one ellipsised progress hint had no tooltip.
 *
 * The cache and the failure reasons are pure. The rest are source-level
 * guards for wiring, the whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createRefIndexCache, sameRefIndex, type RefIndex } from '../src/lib/refIndexCache'
import { idIndex, idIndexVersion } from '../src/lib/refly'
import {
  FAILURE,
  failureCounts,
  ignoreFailure,
  resetFailureCounts,
  setFailureSink
} from '../shared/failures'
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

/** A deterministic shelf with duplicate IDs, both identifier homes and rows
 *  that carry nothing at all, so first-paper-wins and insertion order are
 *  exercised rather than assumed. */
function makeDocs(n: number, seed = 20261219): Doc[] {
  let s = seed
  const next = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s
  }
  const out: Doc[] = []
  for (let i = 0; i < n; i++) {
    const r = next()
    const d: Doc = { id: `doc-${i}`, title: `Paper ${r % 11}` }
    if (r % 4 !== 0) d.doi = `10.1000/${r % 7}`
    if (r % 3 !== 0) d.arxiv = `arXiv:250${r % 5}.${String(1000 + (r % 9)).padStart(5, '0')}`
    if (r % 9 === 0) {
      d.identifiers = { doi: `10.2000/${r % 3}`, arxiv: `2501.${String(10000 + (r % 4)).padStart(5, '0')}` }
    }
    out.push(d)
  }
  return out
}

function mapsEqual(a: Map<string, Doc>, b: Map<string, Doc>): boolean {
  if (a.size !== b.size) return false
  const keys = b.keys()
  for (const [k, v] of a) {
    if (keys.next().value !== k) return false
    if (!Object.is(b.get(k), v)) return false
  }
  return true
}

function agreesWithReference(ix: RefIndex, docs: Doc[]): boolean {
  const ref = idIndex(docs)
  return mapsEqual(ix.doi, ref.doi) && mapsEqual(ix.arxiv, ref.arxiv)
}

describe('the identifier index answers exactly what the reference walk answers', () => {
  it('matches both maps and the version for many shelves, including an empty one', () => {
    const cache = createRefIndexCache()
    for (const n of [0, 1, 2, 7, 40, 300]) {
      for (const seed of [1, 77, 20261219]) {
        const docs = makeDocs(n, seed)
        const got = cache.index(docs)
        expect(agreesWithReference(got, docs), `${n}/${seed}`).toBe(true)
        expect(idIndexVersion(got), `${n}/${seed}`).toBe(idIndexVersion(idIndex(docs)))
      }
    }
  })

  it('hands back the same index for a new array holding the same rows', () => {
    const cache = createRefIndexCache()
    const docs = makeDocs(120)
    const first = cache.index(docs)
    const copied = [...docs]
    expect(cache.index(copied)).toBe(first)
    expect(cache.index(docs.slice())).toBe(first)
    expect(cache.index(docs)).toBe(first)
    expect(idIndexVersion(cache.index(copied))).toBe(idIndexVersion(first))
  })

  it('a changed row that no map points at still gives the same answer', () => {
    const cache = createRefIndexCache()
    const docs = makeDocs(80)
    const first = cache.index(docs)
    const bare = docs.findIndex((d) => !d.doi && !d.arxiv)
    expect(bare).toBeGreaterThanOrEqual(0)
    const edited = [...docs]
    edited[bare] = { ...edited[bare], starred: true }
    expect(cache.index(edited)).toBe(first)
    expect(agreesWithReference(cache.index(edited), edited)).toBe(true)
  })

  it('a row that is the first carrier of an id is never served from the old index', () => {
    const cache = createRefIndexCache()
    const docs = makeDocs(60)
    const first = cache.index(docs)
    expect(first.doi.size).toBeGreaterThan(0)
    const carrierDoc = [...first.doi.values()][0]
    const carrier = docs.indexOf(carrierDoc)
    expect(carrier).toBeGreaterThanOrEqual(0)
    const key = [...first.doi].find(([, d]) => d === carrierDoc)![0]
    const changed = [...docs]
    const fresh = { ...changed[carrier], starred: true }
    changed[carrier] = fresh
    const next = cache.index(changed)
    expect(next).not.toBe(first)
    expect(agreesWithReference(next, changed)).toBe(true)
    expect(next.doi.get(key)).toBe(fresh)
  })

  it('a reordered shelf, a growing shelf and a shrinking shelf keep the reference walk', () => {
    const cache = createRefIndexCache()
    const docs = makeDocs(90)
    cache.index(docs)
    const reversed = [...docs].reverse()
    expect(agreesWithReference(cache.index(reversed), reversed)).toBe(true)
    const grown = [...docs, ...makeDocs(12, 999)]
    expect(agreesWithReference(cache.index(grown), grown)).toBe(true)
    const shrunk = docs.slice(0, 5)
    expect(agreesWithReference(cache.index(shrunk), shrunk)).toBe(true)
    expect(idIndexVersion(cache.index(shrunk))).toBe(idIndexVersion(idIndex(shrunk)))
    expect(agreesWithReference(cache.index([]), [])).toBe(true)
  })

  it('sameRefIndex refuses a changed size, key order or row object', () => {
    const docs = makeDocs(20)
    const a = idIndex(docs)
    const b = idIndex(docs.slice())
    expect(sameRefIndex(a, a)).toBe(true)
    expect(sameRefIndex(a, b)).toBe(true)
    const fewer = new Map([...a.doi].slice(0, Math.max(0, a.doi.size - 1)))
    expect(sameRefIndex(a, { doi: fewer, arxiv: a.arxiv })).toBe(false)
    if (a.doi.size > 1) {
      const reordered = new Map([...a.doi].reverse())
      expect(sameRefIndex(a, { doi: reordered, arxiv: a.arxiv })).toBe(false)
    }
    const firstKey = a.doi.keys().next().value as string | undefined
    if (firstKey) {
      const replaced = new Map(a.doi)
      replaced.set(firstKey, { ...a.doi.get(firstKey)!, starred: true })
      expect(sameRefIndex(a, { doi: replaced, arxiv: a.arxiv })).toBe(false)
    }
    if (a.arxiv.size) {
      const k = a.arxiv.keys().next().value as string
      const replaced = new Map(a.arxiv)
      replaced.set(k, { id: 'other' })
      expect(sameRefIndex(a, { doi: a.doi, arxiv: replaced })).toBe(false)
    }
  })
})

describe('three optional failures are named but stay invisible', () => {
  it('all three are counted as ignored and none reaches the failure sink', () => {
    resetFailureCounts()
    const sink: string[] = []
    setFailureSink((reason) => { sink.push(reason) })
    const reasons = [
      FAILURE.bitmapPrefetchOptional,
      FAILURE.pdfOutlineOptional,
      FAILURE.pdfMetaIdsOptional
    ]
    for (const reason of reasons) ignoreFailure(reason, new Error('worker did not answer'))
    for (const reason of reasons) {
      expect(failureCounts()[reason]).toEqual({ ignored: 1, reported: 0 })
    }
    expect(sink).toEqual([])
    expect(failureCounts()[FAILURE.readingPosition]).toBeUndefined()
    setFailureSink(null)
    resetFailureCounts()
  })

  it('the three call sites name the reason instead of swallowing it', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('ignoreFailure(FAILURE.bitmapPrefetchOptional, e)')
    expect(viewer).toContain('if (!dead) ignoreFailure(FAILURE.pdfOutlineOptional, e)')
    const meta = read('src/lib/pdfMetaIds.ts')
    expect(meta).toContain('ignoreFailure(FAILURE.pdfMetaIdsOptional, e)')
    expect(meta).toContain('return {}')
    const failures = read('shared/failures.ts')
    expect(failures).toContain("bitmapPrefetchOptional: 'a warmed bitmap ahead of the reader is optional'")
    expect(failures).toContain("pdfOutlineOptional: 'a PDF without a readable outline is optional'")
    expect(failures).toContain("pdfMetaIdsOptional: 'identifiers from an imported PDF are optional'")
  })
})

describe('the wiring keeps every surface together', () => {
  it('App asks the cache and keeps the version door unchanged', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createRefIndexCache } from '../refIndexCache'")
    expect(app).toContain('useMemo(() => createRefIndexCache(), [])')
    expect(app).toContain('refIndexCache.index(docs)')
    expect(app).toContain('idIndexVersion(refIx)')
    expect(app).not.toContain('const refIx = useMemo(() => idIndex(docs), [docs])')
    const cache = read('src/lib/refIndexCache.ts')
    expect(cache).toContain('export function createRefIndexCache(): RefIndexCache')
    expect(cache).toContain('const next = idIndex(docs)')
    expect(cache).toContain('sameRefIndex(slot.answer, next)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/refIndexCache.ts"')
  })

  it('the four remaining dynamic head stats announce their changes', () => {
    const files = [
      ['src/components/FullTextView.tsx', 'className="pane-head-stat" title={indexStat} role="status"'],
      ['src/components/TrashView.tsx', 'className="pane-head-stat" title={headStat} role="status"'],
      ['src/components/ImportView.tsx', 'className="pane-head-stat" title={headStat} role="status"'],
      ['src/components/DupesView.tsx', 'className="pane-head-stat" title={headStat} role="status"']
    ]
    for (const [file, needle] of files) {
      expect(read(file), file).toContain(needle)
    }
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain("const currentHint = t('只读取每篇 PDF 末尾的参考文献段')")
    expect(refs).toContain('className="ft-current" title={currentHint}')
    expect(refs).toContain('{currentHint}')
    expect(refs).toContain('className="pane-head-stat" title={headStat} role="status"')
  })

  it('the handoff records the three conventions', () => {
    // The convention list grows at the end of §8.11; a fixed tail window
    // eventually pushes the older entries out of reach of this check.
    const tail = read('HANDOFF.md').slice(-64000)
    expect(tail).toContain('最后一份大数组派生答案也按行级身份交回同一个对象')
    expect(tail).toContain('三处可选失败各有具名理由')
    expect(tail).toContain('剩下的动态状态行与截断说明都能被读屏读到')
  })
})
