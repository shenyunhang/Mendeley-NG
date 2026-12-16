/**
 * Three things the reader can lose at a boundary, and one sentence that
 * promised the wrong thing.
 *
 * - The continuous column kept one generation for both "these bitmaps are
 *   stale" and "this jump belongs to the paper on screen". Every zoom bumped
 *   it, so a jump waiting for page heights was silently discarded. The two
 *   answers are now separate counters in `continuousGenerations.ts`.
 * - Highlighting was wired to `onMouseDown` / `onMouseMove` / `onMouseUp`,
 *   which never fire for a finger. The same handlers now take pointer events,
 *   so a touch draws the same rubber band as a mouse.
 * - The empty reader said a dropped PDF would attach to the entry being read.
 *   The import channel creates a *new* document. The sentence now says what
 *   happens and offers the real way to give this entry a local file.
 *
 * The pure controller is checked against a model of the old single counter
 * on event interleavings; the rest are source-level guards for the wiring,
 * the gesture props, the touch-action rule, the dictionary and the whitelist.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createContinuousGenerations, type PendingContinuousJump } from '../src/lib/continuousGenerations'
import { makeTranslator } from '../src/lib/i18n'

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

/** The old hook's one `gen`: bumped by `forgetPaints()` on every zoom and
 *  every document change; a jump was stamped with it and dropped on mismatch. */
function oldJumpAnswer(events: string[]): string[] {
  let gen = 0
  let jump: { n: number; gen: number } | null = null
  const out: string[] = []
  for (const e of events) {
    if (e === 'zoom' || e === 'open') {
      gen++
      if (e === 'open') jump = null
    } else if (e.startsWith('jump:')) {
      jump = { n: Number(e.slice(5)), gen }
    } else if (e === 'heights') {
      if (!jump) out.push('none')
      else if (jump.gen !== gen) {
        jump = null
        out.push('dropped')
      } else {
        out.push(`page ${jump.n}`)
        jump = null
      }
    }
  }
  return out
}

function newJumpAnswer(events: string[]): string[] {
  const gens = createContinuousGenerations()
  let jump: PendingContinuousJump | null = null
  const out: string[] = []
  for (const e of events) {
    if (e === 'zoom' || e === 'open') {
      gens.invalidatePaint()
      if (e === 'open') {
        gens.openDocument()
        jump = null
      }
    } else if (e.startsWith('jump:')) {
      jump = gens.claimJump(Number(e.slice(5)))
    } else if (e === 'heights') {
      if (!jump) out.push('none')
      else if (!gens.jumpIsWanted(jump)) {
        jump = null
        out.push('dropped')
      } else {
        out.push(`page ${jump.n}`)
        jump = null
      }
    }
  }
  return out
}

describe('continuous generations separate bitmaps from destinations', () => {
  it('a zoom between the jump and the page heights keeps the destination', () => {
    const events = ['jump:20', 'zoom', 'heights']
    expect(oldJumpAnswer(events)).toEqual(['dropped'])
    expect(newJumpAnswer(events)).toEqual(['page 20'])
  })

  it('several zooms and a late measurement keep the same page', () => {
    const events = ['jump:7', 'zoom', 'zoom', 'heights']
    expect(oldJumpAnswer(events)).toEqual(['dropped'])
    expect(newJumpAnswer(events)).toEqual(['page 7'])
  })

  it('opening another paper still discards the old destination', () => {
    const events = ['jump:30', 'open', 'heights']
    expect(oldJumpAnswer(events)).toEqual(['none'])
    expect(newJumpAnswer(events)).toEqual(['none'])
    expect(newJumpAnswer(['jump:30', 'open', 'jump:3', 'heights'])).toEqual(['page 3'])
  })

  it('a jump claimed after a zoom is answered at the new generation', () => {
    expect(newJumpAnswer(['zoom', 'jump:12', 'heights'])).toEqual(['page 12'])
    expect(oldJumpAnswer(['zoom', 'jump:12', 'heights'])).toEqual(['page 12'])
  })

  it('the two models agree on every sequence without an intervening zoom', () => {
    const sequences = [
      ['jump:1', 'heights'],
      ['open', 'jump:2', 'heights'],
      ['jump:5', 'heights', 'jump:9', 'heights'],
      ['open', 'open', 'jump:4', 'heights', 'open', 'jump:6', 'heights'],
      ['heights', 'jump:3', 'zoom', 'zoom', 'jump:8', 'heights']
    ]
    for (const events of sequences) {
      // The last one has a zoom between the claim and the answer, which is
      // exactly the difference the new rule exists for.
      if (events.includes('zoom')) continue
      expect(newJumpAnswer(events), events.join(' > ')).toEqual(oldJumpAnswer(events))
    }
  })

  it('a jump from before a document change is refused even after a zoom', () => {
    const gens = createContinuousGenerations()
    const stale = gens.claimJump(41)
    gens.invalidatePaint()
    expect(gens.jumpIsWanted(stale)).toBe(true)
    gens.openDocument()
    expect(gens.jumpIsWanted(stale)).toBe(false)
    expect(gens.jumpIsWanted(null)).toBe(false)
    expect(gens.jumpIsWanted(gens.claimJump(2))).toBe(true)
  })

  it('paint answers are retired by a zoom, a document change and an unmount', () => {
    for (const invalidate of ['zoom', 'open'] as const) {
      const gens = createContinuousGenerations()
      const at = gens.paintAtStart()
      expect(gens.paintIsWanted(at)).toBe(true)
      gens.invalidatePaint()
      if (invalidate === 'open') gens.openDocument()
      expect(gens.paintIsWanted(at)).toBe(false)
      expect(gens.paintIsWanted(gens.paintAtStart())).toBe(true)
    }
  })

  it('paint staleness matches the old single counter on an event grid', () => {
    for (const events of [
      [], ['zoom'], ['open'], ['zoom', 'zoom'], ['open', 'zoom'],
      ['zoom', 'open'], ['zoom', 'zoom', 'zoom', 'open']
    ]) {
      const gens = createContinuousGenerations()
      const claims: { at: number; oldAt: number }[] = []
      let oldGen = 0
      for (const e of events) {
        claims.push({ at: gens.paintAtStart(), oldAt: oldGen })
        oldGen++
        gens.invalidatePaint()
        if (e === 'open') gens.openDocument()
      }
      for (const claim of claims) {
        expect(gens.paintIsWanted(claim.at)).toBe(claim.oldAt === oldGen)
      }
    }
  })

  it('the counter never wraps a jump into another document by accident', () => {
    const gens = createContinuousGenerations()
    const claims: PendingContinuousJump[] = []
    for (let i = 0; i < 40; i++) {
      gens.invalidatePaint()
      if (i % 7 === 0) gens.openDocument()
      claims.push(gens.claimJump(i + 1))
    }
    for (let i = 0; i < claims.length; i++) {
      // Only claims from the most recently opened document may still answer.
      expect(gens.jumpIsWanted(claims[i])).toBe(i >= 35)
    }
  })
})

describe('the continuous hook uses the two counters', () => {
  const hook = () => read('src/lib/hooks/useContinuousPages.ts')

  it('imports the controller and the pending jump type', () => {
    expect(hook()).toContain("createContinuousGenerations,")
    expect(hook()).toContain("type PendingContinuousJump")
    expect(hook()).toContain("} from '../continuousGenerations'")
  })

  it('invalidates paint in forgetPaints and documents on a new proxy', () => {
    const src = hook()
    expect(src).toContain('gens.current.invalidatePaint()')
    expect(src).toContain('gens.current.openDocument()')
    expect(src).toContain('gens.current.claimJump(n)')
    expect(src).toContain('gens.current.jumpIsWanted(t)')
    expect(src).toContain('gens.current.paintIsWanted(g)')
    expect(src).not.toContain('gen.current')
  })

  it('the doc effect still clears the jump and resets failure and window', () => {
    const src = hook()
    const at = src.indexOf('}, [o.docKey, pdf])')
    expect(at).toBeGreaterThan(0)
    const body = src.slice(at - 400, at)
    expect(body).toContain('forgetPaints()')
    expect(body).toContain('gens.current.openDocument()')
    expect(body).toContain('jump.current = null')
    expect(body).toContain('setPaintFailure(null)')
  })

  it('the whitelist and the handoff both name the controller', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/continuousGenerations.ts"')
    expect(read('HANDOFF.md')).toContain('createContinuousGenerations')
  })
})

describe('highlight gestures answer to a pointer, not only a mouse', () => {
  const viewer = () => read('src/components/PdfViewer.tsx')

  it('the three handlers take pointer events', () => {
    const src = viewer()
    expect(src).toContain('const onDown = (e: React.PointerEvent)')
    expect(src).toContain('const onMove = (e: React.PointerEvent)')
    expect(src).toContain('const onPageDown = useCallback((e: React.PointerEvent)')
    expect(src).toContain('const onPageMove = useCallback((e: React.PointerEvent)')
  })

  it('single-page and continuous wrappers use the pointer props', () => {
    const src = viewer()
    expect(src).toContain('onPointerDown={onPageDown}')
    expect(src).toContain('onPointerMove={onPageMove}')
    expect(src).toContain('onPointerUp={onPageUp}')
    expect(src).toContain('gestureLive.current.onDown(e)')
    expect(src).not.toContain('onMouseDown={onPageDown}')
    expect(src).not.toContain('onMouseMove={onPageMove}')
    expect(src).not.toContain('onMouseUp={onPageUp}')
    // The column's wrappers now read the four delegates from one content
    // bundle; only the single-page wrapper takes them as direct props.
    expect((src.match(/onPointerUp=\{onPageUp\}/g) ?? []).length).toBe(1)
    expect(src).toContain('onPointerUp={content.onUp}')
    expect(src).toContain('onPointerDown={content.onDown}')
  })

  it('a drag captures its pointer so the release reaches the same page', () => {
    const src = viewer()
    expect(src).toContain('setPointerCapture(e.pointerId)')
    expect((src.match(/releasePointerCapture\(e\.pointerId\)/g) ?? []).length).toBe(2)
    expect(src).toContain('e.pointerId === pointerId.current')
    expect(src).toContain('pointerId.current = null')
  })

  it('a cancelled gesture leaves no rubber band and no captured pointer', () => {
    const src = viewer()
    expect(src).toContain('const onCancel = (e: React.PointerEvent)')
    expect(src).toContain('const onPageCancel = useCallback((e: React.PointerEvent)')
    expect(src).toContain('gestureLive.current.onCancel(e)')
    expect((src.match(/onPointerCancel=\{onPageCancel\}/g) ?? []).length).toBe(1)
    expect(src).toContain('onPointerCancel={content.onCancel}')
    const body = src.slice(src.indexOf('const onCancel'), src.indexOf('const gestureLive'))
    expect(body).toContain('dragFrames.dispose()')
    expect(body).toContain('setDrag(null)')
    expect(body).toContain('dragBox.current = null')
  })

  it('marking a page stops the browser from scrolling the finger away', () => {
    const css = read('src/styles/tree-actions.css')
    expect(css).toMatch(/\.marking \{\s*touch-action: none;\s*\}/)
    expect(css).toContain('.marking .tx-layer span.tx')
  })

  it('the old wiring guard follows the pointer props', () => {
    expect(read('tests/identity-writes-stable-page-props-and-watched-runs.test.ts'))
      .toContain('onPointerUp={onPageUp}')
  })
})

describe('the empty reader tells the truth about dropped PDFs', () => {
  const zh = makeTranslator('zh')
  const en = makeTranslator('en')

  it('both languages have the corrected sentence', () => {
    const key = 'Mendeley 云端没有这篇的附件，得自己找一份。把 PDF 拖进窗口会新建一条文献，不会挂到当前这条；要给这条补上本地文件，请把它放进设置里的 PDF 目录，文件名按「作者 - 年份 - 标题.pdf」，再在设置里重选一次目录按标题匹配。'
    expect(zh(key)).toBe(key)
    expect(en(key)).toBe(
      'Mendeley has no attachment for this paper, so you will need to find one. Dropping a PDF into the window creates a new entry rather than attaching it to this one. To give this entry a local file, put the PDF in the folder chosen in Settings, name it "authors - year - title.pdf", then pick that folder in Settings again to match it by title.'
    )
  })

  it('the promise that was wrong is gone from the reader and the dictionary', () => {
    const gone = 'Mendeley 云端没有这篇的附件——那就得自己找一份。把 PDF 拖进窗口，会按里面读到的 DOI / arXiv id 挂到这条上。'
    expect(read('src/components/PdfViewer.tsx')).not.toContain(gone)
    expect(read('src/lib/i18n.ts')).not.toContain(gone)
    expect(read('tests/i18n.test.ts')).not.toContain(gone)
  })

  it('the empty state still offers the cloud download when there is a file', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('<p>{t(\'这篇还没有本地 PDF。\')}</p>')
    expect(src).toContain("{t(busy ? '下载中…' : '从云端下载 PDF')}")
  })

  it('the handoff records the boundary', () => {
    expect(read('HANDOFF.md')).toContain('拖进窗口会新建一条文献')
  })
})
