import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Doc } from '../shared/types'
import {
  applyRestoredDocs,
  RESTORE_FLUSH_EVERY,
  shouldFlushRestores
} from '../src/lib/restoreBatch'
import { FIND_PUBLISH_EVERY, shouldPublishFindHits } from '../src/lib/findPublish'
import { PAGE_BATCH_SIZE } from '../src/lib/pageWalk'
import { createCommandEpoch } from '../src/lib/commandEpoch'
import { createFindScan } from '../src/lib/findScan'

function root(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = root()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const doc = (id: string, over: Partial<Doc> = {}): Doc => ({ id, title: `Title ${id}`, ...over }) as Doc

/** The rule App used to run once per restored paper. */
function oldOneAtATime(docs: Doc[], answers: Array<[string, Doc]>): Doc[] {
  let out = docs
  for (const [, back] of answers) {
    out = out.some((x) => x.id === back.id)
      ? out.map((x) => (x.id === back.id ? { ...x, ...back } : x))
      : [...out, back]
  }
  return out
}

describe('restoring a batch answers exactly what one commit per paper did', () => {
  it('merges answered rows and appends new ones in answer order', () => {
    const docs = [doc('a', { title: 'old a', year: 2001 }), doc('b'), doc('c')]
    const restored = new Map<string, Doc>([
      ['d', doc('d')],
      ['a', doc('a', { title: 'new a' })],
      ['e', doc('e')]
    ])
    expect(applyRestoredDocs(docs, restored)).toEqual([
      { ...doc('a', { year: 2001 }), title: 'new a' },
      doc('b'),
      doc('c'),
      doc('d'),
      doc('e')
    ])
    expect(applyRestoredDocs(docs, restored)).toEqual(
      oldOneAtATime(docs, [['d', doc('d')], ['a', doc('a', { title: 'new a' })], ['e', doc('e')]])
    )
  })

  it('keeps untopped rows by identity and does not mutate the input', () => {
    const docs = [doc('a'), doc('b')]
    const before = docs.slice()
    const out = applyRestoredDocs(docs, new Map([['a', doc('a', { year: 2026 })]]))
    expect(out[1]).toBe(docs[1])
    expect(out).not.toBe(docs)
    expect(docs).toEqual(before)
    expect(docs[0]!.year).toBeUndefined()
  })

  it('matches the old rule across 60 deterministic mixed answer streams', () => {
    let seed = 20261213
    const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
    for (let round = 0; round < 60; round++) {
      const docs = Array.from({ length: 8 }, (_, i) =>
        doc(`p${i}`, { title: `old ${i}`, year: 1900 + i })
      )
      const answers: Array<[string, Doc]> = []
      const restored = new Map<string, Doc>()
      for (let k = 0; k < 12; k++) {
        const id = next() < 0.6 ? `p${Math.floor(next() * 8)}` : `n${Math.floor(next() * 5)}`
        const back = doc(id, { title: `new ${round}-${k}`, localPdf: next() < 0.5 ? `${id}.pdf` : undefined })
        answers.push([id, back])
        restored.set(id, back)
      }
      expect(applyRestoredDocs(docs, restored)).toEqual(oldOneAtATime(docs, answers))
    }
  })

  it('an empty batch changes nothing', () => {
    const docs = [doc('a')]
    expect(applyRestoredDocs(docs, new Map())).toEqual(docs)
  })

  it('a handful, not every answer, earns a whole-library commit', () => {
    expect(RESTORE_FLUSH_EVERY).toBe(8)
    expect([0, 1, 7, 8, 9, 16, 17].map((n) => shouldFlushRestores(n))).toEqual([
      false, false, false, true, true, true, true
    ])
    expect(shouldFlushRestores(3, 3)).toBe(true)
    expect(shouldFlushRestores(0, 0)).toBe(false)
    // What App now costs for a 200-paper undo: one commit per handful plus
    // one final flush, instead of 200 full-window renders.
    let commits = 0
    let pending = 0
    for (let done = 1; done <= 200; done++) {
      pending++
      if (shouldFlushRestores(pending)) {
        commits++
        pending = 0
      }
    }
    if (pending) commits++
    expect(commits).toBe(25)
  })
})

describe('the find walk publishes a screenful at a time', () => {
  it('uses the same batch size as the other two page walks', () => {
    expect(FIND_PUBLISH_EVERY).toBe(PAGE_BATCH_SIZE)
    expect(PAGE_BATCH_SIZE).toBe(8)
  })

  it('only closes a batch before the last page', () => {
    expect([1, 7, 8, 9, 16, 20].map((n) => shouldPublishFindHits(n, 21))).toEqual([
      false, false, true, false, true, false
    ])
    expect(shouldPublishFindHits(21, 21)).toBe(false)
    expect(shouldPublishFindHits(8, 8)).toBe(false)
    expect(shouldPublishFindHits(0, 21)).toBe(false)
  })

  it('a hit on every page of a 1000-page paper costs ≤125 publishes', () => {
    const oldPublishes = Array.from({ length: 1000 }, (_, i) => i + 1).filter(() => true).length
    const batched = Array.from({ length: 1000 }, (_, i) => i + 1).filter((n) =>
      shouldPublishFindHits(n, 1000)
    )
    expect(oldPublishes).toBe(1000)
    expect(batched.length).toBeLessThanOrEqual(125)
    expect(batched[0]).toBe(8)
    expect(batched.at(-1)).toBe(992)
  })

  it('the final answer still carries every hit through the scan handle', () => {
    const seen: Array<{ hits: number[]; done: boolean }> = []
    const scan = createFindScan<number, number>((a) => seen.push({ hits: a.hits, done: a.done }), () => {})
    const s = scan.start(1)
    const all: number[] = []
    for (let page = 1; page <= 21; page++) {
      all.push(page)
      if (shouldPublishFindHits(page, 21)) s.publish([...all])
    }
    s.finish(all)
    expect(seen.at(-1)).toEqual({ hits: Array.from({ length: 21 }, (_, i) => i + 1), done: true })
    // start, two batched publishes, finish
    expect(seen.length).toBeLessThanOrEqual(4)
    // A cancelled walk cannot publish the old word's hits afterwards.
    const before = seen.length
    scan.cancel()
    s.publish([999])
    s.finish([999])
    expect(seen).toHaveLength(before)
  })
})

describe('a late index command answer cannot overwrite progress', () => {
  it('a send and a progress observation both advance the epoch', () => {
    const epoch = createCommandEpoch()
    const mine = epoch.send()
    expect(epoch.isCurrent(mine)).toBe(true)
    epoch.observe()
    expect(epoch.isCurrent(mine)).toBe(false)
    const newer = epoch.send()
    expect(epoch.isCurrent(newer)).toBe(true)
    expect(epoch.isCurrent(mine)).toBe(false)
  })

  it('an old answer is dropped even when the pane is still mounted', () => {
    const epoch = createCommandEpoch()
    const build = epoch.send()
    for (let i = 0; i < 12; i++) epoch.observe()
    const cancel = epoch.send()
    epoch.observe()
    expect(epoch.isCurrent(build)).toBe(false)
    expect(epoch.isCurrent(cancel)).toBe(false)
    const clear = epoch.send()
    expect(epoch.isCurrent(clear)).toBe(true)
  })

  it('the clear command still blanks hits when progress spoke first', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    const block = ft.slice(ft.indexOf('const clear = useCallback(() => {'))
    const then = block.slice(0, block.indexOf('}).catch('))
    expect(then).toContain('if (!alive.current) return')
    expect(then).toContain('if (commandEpoch.current.isCurrent(mine)) publishFtStat(s)')
    // Only the status is old news; cancelling and blanking the answer is the
    // command's own side effect and stays outside the generation guard.
    expect(then).toContain('search.current?.cancel()')
    expect(then).toContain('setAnswer(null)')
    expect(then).toContain('setFtEpoch((e) => e + 1)')
  })
})

describe('wiring, layout and interaction guards', () => {
  it('the three pure modules are in the Node typecheck whitelist', () => {
    const ts = read('tsconfig.node.json')
    for (const m of ['restoreBatch.ts', 'findPublish.ts', 'commandEpoch.ts']) {
      expect(ts).toContain(`"src/lib/${m}"`)
    }
  })

  it('the restore flush and the find publish are wired at their call sites', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { applyRestoredDocs, RESTORE_FLUSH_EVERY, shouldFlushRestores } from '../restoreBatch'")
    expect(app).toContain('const pendingRestores = new Map<string, Doc>()')
    expect(app).toContain('readmitDoc(d, (id, back) => pendingRestores.set(id, back))')
    expect(app).toContain('} finally {')
    expect(app).toContain('flushRestores()')
    // The old quadratic shape is gone.
    expect(app).not.toContain("docs: l.docs.some((x) => x.id === d.id)")
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain("import { shouldPublishFindHits } from '../findPublish'")
    expect(find).toContain('if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])')
    expect(find).toContain('if (queryDriven.current && !openedBar) {')
  })

  it('the index commands share one generation with the progress subscription', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    expect(ft).toContain("import { createCommandEpoch } from '../commandEpoch'")
    expect(ft).toContain('commandEpoch.current.observe()')
    expect(ft.match(/const mine = commandEpoch\.current\.send\(\)/g) ?? []).toHaveLength(3)
    expect(ft.match(/!commandEpoch\.current\.isCurrent\(mine\)/g) ?? []).toHaveLength(5)
  })

  it('swatch focus and press feedback live in CSS, not in an inline outline', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('data-selected={selected.color === c')
    expect(viewer).not.toContain("outline: selected.color === c")
    const css = read('src/styles/first-run.css')
    expect(css).toContain(".swatch[data-selected='true']")
    expect(css).toContain('outline: 2px solid var(--focus-ring)')
    expect(css).toContain('.swatch:active {')
    expect(css).toContain('.setup button.copyable:active:not(:disabled)')
    const prompt = read('src/styles/update-prompt.css')
    expect(prompt).toContain('.update-prompt-acts .primary:active:not(:disabled)')
  })

  it('the narrow pane keeps an editable value column and 26px targets', () => {
    const details = read('src/styles/details.css')
    expect(details).toContain('grid-template-columns: minmax(0, 9rem) minmax(4rem, 1fr)')
    expect(details).toContain('min-height: 26px;')
    const panes = read('src/styles/panes.css')
    const label = panes.slice(panes.indexOf('.paper-tab-label {'), panes.indexOf('.paper-tab-pin {'))
    expect(label).toContain('min-height: 26px')
    expect(label).toContain('display: flex')
  })

  it('a held Delete cannot enqueue a stack of confirm dialogs', () => {
    const app = read('src/lib/hooks/useWindowShortcuts.ts')
    const block = app.slice(app.indexOf('if (libraryKeysActive(view.kind) && !claimed'))
    expect(block.slice(0, 700)).toContain("e.repeat && (e.key === 'Delete' || e.key === 'Enter')")
    expect(block.slice(0, 700)).toContain('e.preventDefault()')
  })

  it('the settings dialog opens on its own name, not its first command', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('useDialogFocus(sheet, sheet)')
    expect(settings).toContain('tabIndex={-1}')
  })
})
