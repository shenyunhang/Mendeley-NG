/**
 * The last round of the three boundaries this pass closed.
 *
 * - Five native dialogs still had no clock. Two of them hold busy refs that
 *   never lower, so a lost channel disabled the export items or the whole
 *   library export for the rest of the session; the import picker refused
 *   neither a second press nor an explanation.
 * - Successful and failed answers from those dialogs, and from the bin,
 *   rename and reference-index clusters, were still allowed to write global
 *   banners on a surface that had not asked the question.
 * - The dismissible PDF status line became a real control with pointer and
 *   keyboard exits but kept a 25px touch answer area.
 *
 * The clock is injected, the surface rules are pure, and the rest are
 * source-level guards for the wiring, the whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { answerBelongsToSurface, createAnswerSurface } from '../src/lib/answerScope'
import { createTokenAnswerScope, tokenAnswerIntent } from '../src/lib/tokenAnswer'
import { userDialogAnswer } from '../src/lib/dialogAnswer'
import { type TimeoutClock } from '../src/lib/ipcTimeout'
import { classifyActionFailure } from '../src/lib/actionFailure'
import { USER_DIALOG_TIMEOUT_MS } from '../src/lib/timing'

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

/** A clock whose timers only fire when the test says so. */
const fakeClock = () => {
  type Job = { at: number; fn: () => void }
  let now = 0
  let id = 0
  let sets = 0
  const jobs = new Map<number, Job>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      sets++
      const key = ++id
      jobs.set(key, { at: now + ms, fn })
      return key
    },
    clear: (h) => jobs.delete(h as number),
    now: () => now
  }
  return {
    clock,
    advance: (ms: number) => {
      now += ms
      for (const [key, job] of [...jobs]) {
        if (job.at > now) continue
        jobs.delete(key)
        job.fn()
      }
    },
    sets: () => sets,
    pending: () => jobs.size
  }
}

describe('an answer only speaks about the surface that opened it', () => {
  it('the old value-only comparison is refused by the grid', () => {
    // "Same word on screen" was the whole of the old rule. A trip out and
    // back, or a dismissed guide, both passed it.
    const cases: [number, number, boolean, boolean][] = [
      [3, 3, true, true],
      [3, 3, false, false],
      [3, 4, true, false],
      [3, 4, false, false],
      [0, 0, true, true],
      [0, 1, true, false]
    ]
    for (const [from, current, visible, wanted] of cases) {
      expect(answerBelongsToSurface(from, current, visible)).toBe(wanted)
      expect(answerBelongsToSurface(from, current, visible))
        .toBe(visible && from === current)
    }
    const valueOnly = (visible: boolean) => visible
    expect(valueOnly(true)).toBe(true)
    expect(answerBelongsToSurface(3, 4, true)).toBe(false)
  })

  it('observe advances only on a change of value and remembers visibility', () => {
    const surface = createAnswerSurface('library')
    const from = surface.read()
    expect(surface.value()).toBe('library')
    expect(surface.mayReport(from)).toBe(false)
    surface.observe('library', true)
    expect(surface.read()).toBe(from)
    expect(surface.mayReport(from)).toBe(true)
    surface.observe('trash', true)
    expect(surface.value()).toBe('trash')
    expect(surface.mayReport(from)).toBe(false)
    const inTrash = surface.read()
    expect(surface.mayReport(inTrash)).toBe(true)
    surface.observe('trash', false)
    expect(surface.read()).toBe(inTrash)
    expect(surface.mayReport(inTrash)).toBe(false)
  })

  it('a round trip out and back is a new context', () => {
    const surface = createAnswerSurface('references')
    surface.observe('references', true)
    const from = surface.read()
    surface.observe('all', true)
    surface.observe('references', true)
    expect(surface.value()).toBe('references')
    expect(surface.mayReport(from)).toBe(false)
    expect(surface.mayReport(surface.read())).toBe(true)
  })

  it('the token dialog has exactly three answer shapes', () => {
    expect(tokenAnswerIntent(null)).toBe('silent')
    expect(tokenAnswerIntent(undefined)).toBe('silent')
    expect(tokenAnswerIntent({ ok: true })).toBe('sync')
    expect(tokenAnswerIntent({ ok: false, error: 'EACCES' })).toBe('report')
    // A refused file with no error string still deserves the actionable
    // sentence; classifyActionFailure turns the missing detail into one.
    expect(tokenAnswerIntent({ ok: false })).toBe('report')
    expect(classifyActionFailure(new Error('EACCES'))).toBe('file')
  })

  it('the two token callers share the same surface factory', () => {
    const scope = createTokenAnswerScope('library')
    scope.observe('library', true)
    const from = scope.read()
    expect(scope.value()).toBe('library')
    expect(scope.mayReport(from)).toBe(true)
    scope.observe('library', false)
    expect(scope.mayReport(from)).toBe(false)
    scope.observe('reader', true)
    expect(scope.mayReport(from)).toBe(false)
  })
})

describe('the long ceiling answers a dialog that never comes back', () => {
  it('rejects with the neutral local error at the named deadline', async () => {
    const c = fakeClock()
    let settle: (v: string) => void = () => {}
    const never = new Promise<string>((resolve) => { settle = resolve })
    let failure: unknown = null
    const answer = userDialogAnswer(never, c.clock).catch((e) => { failure = e; return 'lost' })
    c.advance(USER_DIALOG_TIMEOUT_MS - 1)
    expect(failure).toBeNull()
    c.advance(1)
    expect(await answer).toBe('lost')
    expect(failure).toBeInstanceOf(Error)
    // Neutral error: a local dialog must not tell a reader to check a network
    // that is perfectly fine. `IpcTimeoutError` says "timeout" on purpose,
    // `unresponsiveIpcError` deliberately does not.
    expect(String(failure)).not.toContain('timeout')
    expect(classifyActionFailure(failure)).toBe('other')
    expect(c.pending()).toBe(0)
    // The losing branch keeps a handler attached, so the late answer is not
    // an unhandled rejection and cannot write state behind a busy gate.
    settle('late')
    await never
  })

  it('a human answer clears the timer and is neither short nor network-shaped', async () => {
    const c = fakeClock()
    let settle: (v: string) => void = () => {}
    const work = new Promise<string>((resolve) => { settle = resolve })
    const answer = userDialogAnswer(work, c.clock)
    settle('picked')
    expect(await answer).toBe('picked')
    expect(c.pending()).toBe(0)
    expect(c.sets()).toBe(1)
    expect(USER_DIALOG_TIMEOUT_MS).toBeGreaterThan(60_000)
  })
})

describe('the ceilings and the gates are wired at the doors that own them', () => {
  it('all five remaining native dialogs use the long ceiling', () => {
    const app = readAppSource(read)
    const exp = read('src/lib/hooks/useExport.ts')
    const bar = read('src/components/Toolbar.tsx')
    expect(exp).toContain("import { userDialogAnswer } from '../dialogAnswer'")
    expect(exp).toContain('return await userDialogAnswer(window.api.saveText(name, text, kind, ext, title))')
    expect(exp).toContain("await userDialogAnswer(window.api.pickDir(t('把这一库放到哪个文件夹')))")
    expect(app).toContain('await userDialogAnswer(window.api.openRefFiles({')
    expect(app).toContain('await userDialogAnswer(window.api.importToken())')
    expect(bar).toContain('void userDialogAnswer(window.api.importToken())')
    expect(read('src/components/PdfViewer.tsx'))
      .toContain('await userDialogAnswer(window.api.importToken())')
    expect(app).toContain('await userDialogAnswer(window.api.pickPdfDir())')
  })

  it('the two token answers ask the surface that started them', () => {
    const app = readAppSource(read)
    const bar = read('src/components/Toolbar.tsx')
    expect(app).toContain('const tokenScope = useRef(createTokenAnswerScope(view.kind))')
    expect(app).toContain("tokenScope.current.observe(view.kind, showSetup === true || view.kind === 'reauthorize')")
    expect(app).toContain('const from = tokenScope.current.read()')
    expect(app).toContain('if (!tokenScope.current.mayReport(from)) return')
    expect(app).toContain('.then((r) => ({ intent: tokenAnswerIntent(r), failure: r?.error as unknown }))')
    expect(bar).toContain('const tokenScope = useRef(createTokenAnswerScope(p.view.kind))')
    expect(bar).toContain('tokenScope.current.observe(p.view.kind, true)')
    expect(bar).toContain('if (!tokenScope.current.mayReport(from)) return')
    expect(bar).toContain('.then((r) => act(tokenAnswerIntent(r), r?.error))')
    expect(bar).toContain("if (intent === 'sync') return p.onSync(false)")
  })

  it('the references, bin and rename clusters now have the same door', () => {
    const app = readAppSource(read)
    expect(app).toContain('const refsAnswerScope = useRef(createAnswerSurface(scope))')
    expect(app).toContain('const trashAnswerScope = useRef(createAnswerSurface(view.kind))')
    expect(app).toContain("trashAnswerScope.current.observe(view.kind, view.kind === 'trash')")
    const cancel = app.slice(app.indexOf('const cancelRefsBuild ='), app.indexOf('const retryRefs ='))
    expect(cancel).toContain('refsAnswerScope.current.mayReport(from)')
    expect(cancel.match(/refsAnswerScope\.current\.mayReport\(from\)/g)).toHaveLength(3)
    const bin = app.slice(app.indexOf('const restoreTrashed ='), app.indexOf('const batchTrash ='))
    expect(bin.match(/trashAnswerScope\.current\.mayReport\(from\)/g)).toHaveLength(7)
    expect(bin).toContain('const from = trashAnswerScope.current.read()')
    const refEffect = app.slice(app.indexOf('if (scope !== \'references\') return'), app.indexOf('if (scope !== \'references\') return') + 700)
    expect(refEffect).toContain('setRefsError(null)')
    expect(refEffect).toContain('setRefsErrorDetail(null)')
    expect(refEffect).toContain('let live = true')
    const stop = app.slice(app.indexOf('const cancelRename ='), app.indexOf('const renameStep ='))
    expect(stop.match(/renameLife\.current\.mayReport\(\)/g)).toHaveLength(3)
  })

  it('the fifteenth coarse pass grows only the dismissible status line', () => {
    const css = read('src/styles/first-run.css')
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)'))
    const added = coarse.slice(coarse.indexOf('/* Fifteenth pass:'))
    expect(added).toContain('.pdf-msg[tabindex] {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('display: flex;')
    expect(added).toContain('align-items: center;')
    // Baseline messages and the measured mouse rectangle do not move.
    const baseline = css.slice(0, css.indexOf('@media (pointer: coarse)'))
    expect(baseline).toContain('.pdf-msg {')
    expect(baseline).toContain('padding: 4px 10px;')
  })

  it('the two new pure rules are in the node whitelist', () => {
    const cfg = read('tsconfig.node.json')
    expect(cfg).toContain('"src/lib/answerScope.ts"')
    expect(cfg).toContain('"src/lib/tokenAnswer.ts"')
    expect(cfg).toContain('"src/lib/dialogAnswer.ts"')
  })

  it('the handoff records the ceiling, the scope and the coarse pass', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('answerBelongsToSurface')
    expect(handoff).toContain('tokenAnswerIntent')
    expect(handoff).toContain('refsAnswerScope')
    expect(handoff).toContain('trashAnswerScope')
    expect(handoff).toContain('第十五批')
  })
})
