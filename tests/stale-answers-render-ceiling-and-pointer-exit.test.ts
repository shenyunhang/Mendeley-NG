/**
 * Five questions that used to have five different, wrong answers.
 *
 * - A one-shot `getSystemTheme()` read could overwrite a newer OS push, so
 *   the accent colour visibly jumped back after a dark-mode switch.
 * - The find answer was tagged with its word but not its document, so a term
 *   carried over from the library search drew the previous paper's blue boxes
 *   on the new one during the debounce of the fresh scan.
 * - The references build published a fresh progress object every 200 ms into
 *   App state: thousands of whole-window renders for a percentage nobody can
 *   read that fast. Every other long run already used the shared step budget.
 * - The continuous column measured every mounted page's text layer to draw
 *   marks on the few pages that had hits.
 * - The row menu was the last window listener shaped like `mousedown`, so a
 *   touch outside it had no way to dismiss it.
 *
 * Pure rules are checked against the old behaviour and event grids; the rest
 * are source-level guards for wiring, the compiler whitelist, the smoke
 * drivers and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createThemeAnswer } from '../src/lib/themeAnswer'
import {
  answerBusy,
  answerHits,
  answerMatches,
  createFindScan,
  type ScanAnswer
} from '../src/lib/findScan'
import {
  REFS_PROGRESS_STEPS,
  refsProgressShouldRender
} from '../src/lib/refsBuildAnswer'
import { shouldMeasureFindLayer } from '../src/lib/findLayerMeasure'
import { popoverPressCloses } from '../src/lib/popoverDismiss'
import { progressEvery, shouldPublishProgress } from '../shared/progressSteps'
import { BATCH_PROGRESS_STEPS } from '../src/lib/budgets'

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

type Hit = { page: number }
type Answer = ScanAnswer<string, Hit>

/** The old hook: `dead` covered unmount and nothing else. */
const oldThemeRead = (dead: boolean): boolean => !dead

describe('a live appearance answer outranks the one-shot read', () => {
  it('a read with no push still lands, exactly as before', () => {
    const a = createThemeAnswer<string>()
    expect(a.observed()).toBe(false)
    expect(a.read('dark')).toBe('dark')
    expect(oldThemeRead(false)).toBe(true)
    expect(oldThemeRead(true)).toBe(false)
  })

  it('a push, a media query or unmount each retire the read, in either order', () => {
    for (const liveFirst of [true, false]) {
      const a = createThemeAnswer<{ dark: boolean; accent?: string }>()
      const value = { dark: true, accent: '#123456' }
      if (liveFirst) a.observe()
      const got = a.read({ dark: false, accent: '#000000' })
      if (!liveFirst) a.observe()
      expect(got, `liveFirst=${liveFirst}`).toEqual(liveFirst ? null : { dark: false, accent: '#000000' })
      expect(a.observed()).toBe(true)
      expect(a.read(value)).toBeNull()
    }
    const disposed = createThemeAnswer<number>()
    disposed.dispose()
    expect(disposed.read(7)).toBeNull()
    expect(disposed.observed()).toBe(true)
  })

  it('the hook asks the pure rule before rendering either answer', () => {
    const config = read('src/lib/hooks/useConfig.ts')
    expect(config).toContain("import { createThemeAnswer } from '../themeAnswer'")
    expect(config).toContain('const answer = createThemeAnswer<SystemTheme>()')
    expect(config).toContain('const accepted = answer.read(s)')
    expect(config).toContain('if (accepted) setSystemTheme(accepted)')
    expect(config).toContain('answer.observe()')
    expect(config).toContain('answer.dispose()')
    expect(config).not.toContain('if (!dead) setSystemTheme(s)')
  })
})

describe('a find answer belongs to one word in one document', () => {
  const oldMatches = (a: Answer | null, q: string): boolean => !!a && a.question === q
  const answers: (Answer | null)[] = [
    null,
    { question: 'mamba', hits: [{ page: 2 }], done: true, epoch: 0 },
    { question: 'mamba', hits: [], done: false, epoch: 1 },
    { question: 'fusion', hits: [{ page: 9 }], done: true, epoch: 1 }
  ]

  it('the question alone still decides when no epoch is supplied', () => {
    for (const a of answers) {
      for (const q of ['mamba', 'fusion', '']) {
        expect(answerMatches(a, q)).toBe(oldMatches(a, q))
        expect(answerHits(a, q)).toBe(oldMatches(a, q) ? a!.hits : null)
        expect(answerBusy(a, q)).toBe(oldMatches(a, q) && !a!.done)
      }
    }
  })

  it('the same word in a new document is not an answer in the new document', () => {
    const old = answers[1]!
    for (const epoch of [0, 1, 2, undefined]) {
      expect(answerMatches(old, 'mamba', epoch), String(epoch)).toBe(
        epoch === undefined || epoch === 0
      )
      expect(answerHits(old, 'mamba', epoch), String(epoch)).toEqual(
        epoch === undefined || epoch === 0 ? [{ page: 2 }] : null
      )
      expect(answerBusy(old, 'mamba', epoch), String(epoch)).toBe(false)
    }
    // The old rule is exactly the bug: the word survived the paper change.
    expect(oldMatches(old, 'mamba')).toBe(true)
    expect(answerBusy(answers[2]!, 'mamba', 0)).toBe(false)
    expect(answerBusy(answers[2]!, 'mamba', 1)).toBe(true)
  })

  it('start, publish and finish all carry the epoch, and cancel still invalidates', () => {
    const rendered: Answer[] = []
    const finished: string[] = []
    const scan = createFindScan<string, Hit>(
      (a) => rendered.push(a),
      (q) => finished.push(q)
    )
    const first = scan.start('mamba', 3)
    first.publish([{ page: 1 }])
    first.finish([{ page: 1 }, { page: 4 }])
    expect(rendered.map((a) => a.epoch)).toEqual([3, 3, 3])
    expect(rendered.map((a) => a.done)).toEqual([false, false, true])
    expect(finished).toEqual(['mamba'])
    const second = scan.start('mamba', 4)
    first.publish([{ page: 99 }])
    first.finish([{ page: 99 }])
    second.publish([{ page: 2 }])
    expect(rendered).toHaveLength(5)
    expect(rendered[4]).toMatchObject({ question: 'mamba', epoch: 4, done: false })
    scan.cancel()
    second.finish([{ page: 2 }])
    expect(rendered).toHaveLength(5)
    expect(finished).toEqual(['mamba'])
  })

  it('the hook bumps the epoch during render and passes it on both sides', () => {
    const hook = read('src/lib/hooks/usePdfFind.ts')
    expect(hook).toContain('const docEpoch = useRef(0)')
    expect(hook).toContain('if (docKeySeen.current !== o.docKey) {')
    expect(hook).toContain('docEpoch.current += 1')
    expect(hook).toContain('answerHits(answer, key, docEpoch.current)')
    expect(hook).toContain('answerBusy(answer, key, docEpoch.current)')
    expect(hook).toContain('!answerMatches(answer, key, docEpoch.current)')
    expect(hook).toContain('scan.current!.start(needle, docEpoch.current)')
  })
})

describe('a long references build pays a bounded number of renders', () => {
  it('the shared step budget is the answer, including broken input', () => {
    for (const total of [0, 1, 7, 19, 20, 21, 100, 1000, NaN, Infinity]) {
      for (const done of [0, 1, 5, 19, 20, 21, 100, 1000]) {
        expect(refsProgressShouldRender(done, total), `${done}/${total}`).toBe(
          shouldPublishProgress(done, total, progressEvery(total, BATCH_PROGRESS_STEPS))
        )
      }
    }
    expect(REFS_PROGRESS_STEPS).toBe(BATCH_PROGRESS_STEPS)
  })

  it('a thousand beats cost about twenty writes, the last one always lands', () => {
    const total = 1000
    let writes = 0
    let beats = 0
    const last: { done: number }[] = []
    for (let done = 1; done <= total; done++) {
      beats++
      if (refsProgressShouldRender(done, total)) {
        writes++
        last.push({ done })
      }
    }
    expect(beats).toBe(1000)
    expect(writes).toBeLessThanOrEqual(BATCH_PROGRESS_STEPS + 1)
    expect(writes).toBeGreaterThan(BATCH_PROGRESS_STEPS / 2)
    expect(last[last.length - 1]).toEqual({ done: total })
  })

  it('the subscription caps state writes but never the stall heartbeat', () => {
    const app = read('src/lib/hooks/useReferenceSearch.ts')
    expect(app).toContain('createRefsProgressPublisher, refsBuildOutcome, refsProgressIsCurrent')
    expect(app).toContain('if (refsProgressPublisher.current.shouldPublish(p)) setRefsProgress(p)')
    expect(app).toContain('refsProgressPublisher.current.reset()')
    expect(app).toContain('refsBeatRef.current?.()')
    const body = app.slice(app.indexOf('useEffect(() => window.api.onRefsProgress'))
    const subscription = body.slice(0, body.indexOf('}), [])'))
    expect(subscription).toContain('refsProgressIsCurrent(')
    expect(subscription).toContain('refsBeatRef.current?.()')
  })
})

describe('only a page with hits measures its text layer', () => {
  it('the old unconditional question is answered by the page index', () => {
    const old = (): boolean => true
    for (const hits of [0, 1, 3, -1, NaN, Infinity]) {
      for (const q of ['mamba', '']) {
        expect(shouldMeasureFindLayer(hits, q), `${hits}/${q}`).toBe(
          old() && Number.isFinite(hits) && hits > 0 && !!q
        )
      }
    }
    expect(shouldMeasureFindLayer(2, 'mamba')).toBe(true)
  })

  it('the column asks the rule before touching the DOM', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { shouldMeasureFindLayer } from '../lib/findLayerMeasure'")
    expect(viewer).toContain('const onThisPage = findHitsByPage.get(n) ?? []')
    expect(viewer).toContain('shouldMeasureFindLayer(onThisPage.length, findQ)')
    expect(viewer).toContain(': NO_FIND_RECTS')
    expect(viewer).toContain('const NO_FIND_RECTS: Rect[] = []')
    expect(viewer.indexOf('shouldMeasureFindLayer(onThisPage.length, findQ)'))
      .toBeLessThan(viewer.indexOf('findLayerRects(layerOf(n), findQ)'))
  })
})

describe('the last mouse-shaped exit and the touch surfaces', () => {
  it('one press rule serves the toolbar dropdown and the row menu', () => {
    for (const insideCard of [true, false]) {
      for (const insideAnchor of [true, false]) {
        expect(popoverPressCloses(insideCard, insideAnchor)).toBe(!insideCard && !insideAnchor)
      }
    }
    const row = read('src/components/RowMenu.tsx')
    expect(row).toContain("import { popoverPressCloses } from '../lib/popoverDismiss'")
    expect(row).toContain('const onDown = (e: PointerEvent) => {')
    expect(row).toContain("window.addEventListener('pointerdown', onDown, true)")
    expect(row).toContain("window.removeEventListener('pointerdown', onDown, true)")
    expect(row).not.toContain("window.addEventListener('mousedown'")
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('popoverPressCloses(insideCard, insideAnchor)')
    expect(menu).toContain("window.addEventListener('pointerdown', outside, true)")
    const app = readAppSource(read)
    expect(app).toContain('key={`${menu.docId}:${menu.x}:${menu.y}`}')
  })

  it('the smoke run proves a touch press and a mouse press both dismiss', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('a touch outside the row menu dismisses it')
    expect(smoke).toContain('a mouse press outside the row menu dismisses it')
    expect(smoke).toContain('new PointerEvent("pointerdown",{bubbles:true,pointerType:"touch"})')
    expect(smoke).not.toContain('new MouseEvent("mousedown"')
  })

  it('the first-run guide gets the ninth coarse pass without changing its shapes', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = block.slice(block.indexOf('/* Ninth pass'), block.indexOf('/* Tenth pass'))
    expect(added).toContain('.setup-hint button,')
    expect(added).toContain('.setup-actions button,')
    expect(added).toContain('.setup-tech summary {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('.setup button.copyable {')
    expect(added).toContain('display: inline-flex;')
    expect(added).not.toContain('min-width: 44px')
    expect(css).toContain('overflow-wrap: anywhere;')
  })

  it('a successful retry re-registers the fit observer', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('}, [doc.localPdf, continuous, err, openRetry])')
    expect(viewer).toContain('ro.disconnect()')
    expect(viewer).toContain('frames.dispose()')
  })

  it('the two new pure modules are in the node project and the handoff names them', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/themeAnswer.ts"')
    expect(config).toContain('"src/lib/findLayerMeasure.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('themeAnswer.ts')
    expect(handoff).toContain('refsProgressShouldRender')
    expect(handoff).toContain('shouldMeasureFindLayer')
    expect(handoff).toContain('第九批')
  })
})
