/**
 * The last three unbounded index commands, one listener that kept rebinding,
 * and the two focus indicators that still used a decorative ring.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundedIndexCommand } from '../src/lib/indexCommand'
import { IPC_INDEX_COMMAND_TIMEOUT_MS, IPC_LOCAL_WRITE_TIMEOUT_MS } from '../src/lib/timing'
import { classifyActionFailure, friendlyError } from '../src/lib/actionFailure'
import { makeTranslator } from '../src/lib/i18n'
import type { TimeoutClock } from '../src/lib/ipcTimeout'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

/** A clock whose timer is fired by the test, so both branches run at once. */
function manualClock() {
  let fn: (() => void) | null = null
  let ms = 0
  let cleared = false
  const clock: TimeoutClock = {
    set: (f, m) => { fn = f; ms = m; return 'handle' },
    clear: () => { cleared = true }
  }
  return { clock, fire: () => fn!(), ms: () => ms, cleared: () => cleared }
}

describe('an index command that never answers still reaches the failure line', () => {
  it('uses the local-write ceiling', () => {
    expect(IPC_INDEX_COMMAND_TIMEOUT_MS).toBe(IPC_LOCAL_WRITE_TIMEOUT_MS)
    expect(IPC_INDEX_COMMAND_TIMEOUT_MS).toBeGreaterThan(8000)
  })

  it('rejects with a neutral error that does not blame the connection', async () => {
    const c = manualClock()
    const pending = new Promise<{ building: boolean }>(() => undefined)
    const answer = boundedIndexCommand(pending, c.clock)
    expect(c.ms()).toBe(IPC_INDEX_COMMAND_TIMEOUT_MS)
    c.fire()
    let error: unknown = null
    try { await answer } catch (e) { error = e }
    expect(error).toBeInstanceOf(Error)
    expect(classifyActionFailure(error)).toBe('other')
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(friendlyError(error, zh('索引操作失败'), zh)).not.toContain('检查')
    expect(friendlyError(error, en('索引操作失败'), en)).toContain('retry in a moment')
    expect(c.cleared()).toBe(true)
  })

  it('a real answer wins the race and clears the clock', async () => {
    const c = manualClock()
    const status = { building: false }
    const answer = boundedIndexCommand(Promise.resolve(status), c.clock)
    expect(await answer).toBe(status)
    expect(c.cleared()).toBe(true)
  })

  it('all three commands go through the ceiling and keep their failure lines', () => {
    const src = read('src/lib/hooks/useFullText.ts')
    for (const name of ['ftBuild(rebuild)', 'ftCancel()', 'ftClear()']) {
      expect(src).toContain(`boundedIndexCommand(window.api.${name})`)
    }
    expect(src.match(/onError\(e\)/g) ?? []).toHaveLength(3)
    expect(src.match(/setFtEpoch\(\(e\) => e \+ 1\)/g)?.length ?? 0).toBeGreaterThanOrEqual(4)
    expect(read('src/lib/indexCommand.ts')).toContain('unresponsiveIpcError(')
    expect(read('tsconfig.node.json')).toContain('"src/lib/indexCommand.ts"')
  })
})

describe('the find listener is not rebound while results arrive', () => {
  it('reads the current hit from a ref and depends only on the open state', () => {
    const src = read('src/lib/hooks/usePdfFind.ts')
    expect(src).toContain('const findAtRef = useRef(findAt)')
    expect(src).toContain('findAtRef.current = findAt')
    expect(src).toContain('findWalkDelta({')
    expect(src).toContain('gotoRef.current(findAtRef.current + delta)')
    expect(src).toContain('}, [findOpen, closeFind])')
    expect(src).not.toContain('}, [findOpen, findAt, findHits, closeFind])')
    expect(src).toContain('window.addEventListener(\'keydown\', h, true)')
  })
})

/** WCAG relative luminance and contrast ratio on sRGB hex colours. */
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}
function ratio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function blend(fg: string, bg: string, alpha: number): string {
  return '#' + [1, 3, 5].map((i) => {
    const f = parseInt(fg.slice(i, i + 2), 16)
    const b = parseInt(bg.slice(i, i + 2), 16)
    return Math.round(f * alpha + b * (1 - alpha)).toString(16).padStart(2, '0')
  }).join('')
}

describe('focus indicators are solid on both themes', () => {
  const themes = [
    { name: 'dark', ring: '#5aa8d8', accent: '#7cc7f5', alpha: 0.34, wells: ['#172b3d', '#131d28'] },
    { name: 'light', ring: '#175f9e', accent: '#1d6fb8', alpha: 0.28, wells: ['#e5f1fc', '#e9f3fd'] }
  ]

  it('the solid ring clears 3:1 where the old translucent one did not', () => {
    for (const theme of themes) {
      for (const well of theme.wells) {
        expect(ratio(theme.ring, well), `${theme.name}/${well}`).toBeGreaterThanOrEqual(3)
        expect(ratio(blend(theme.accent, well, theme.alpha), well), `${theme.name}/${well}`)
          .toBeLessThan(3)
      }
    }
  })

  it('the status row and the dismissible banner use it as the indicator', () => {
    const status = read('src/styles/statusbar.css')
    const focused = '.status-line[tabindex]:focus-visible:not(.splitter):not(.pdf-pane)'
    const statusBlock = status.slice(
      status.indexOf(focused),
      status.indexOf('}', status.indexOf(focused)) + 1
    )
    expect(statusBlock).toContain('0 0 0 2px var(--focus-ring)')
    // The inset edge follows the row's own state colour instead of overriding
    // it with the accent; the solid focus ring is still the indicator.
    expect(statusBlock).toContain('inset 2px 0 0 currentColor')
    expect(statusBlock).not.toContain('var(--accent-ring)')

    const first = read('src/styles/first-run.css')
    const focusBlock = first.slice(
      first.indexOf('.pdf-msg[tabindex]:focus-visible {'),
      first.indexOf('}', first.indexOf('.pdf-msg[tabindex]:focus-visible {')) + 1
    )
    expect(focusBlock).toContain('inset 0 0 0 1px var(--focus-ring)')
    expect(focusBlock).toContain('0 0 0 2px var(--focus-ring)')
    expect(focusBlock).not.toContain('var(--accent-ring)')
    // Hover is the line's only "this is a control" cue, so it uses the solid
    // state token too; focus still reads as a new state by its 2px outer ring.
    const hoverBlock = first.slice(
      first.indexOf('.pdf-msg[tabindex]:hover {'),
      first.indexOf('}', first.indexOf('.pdf-msg[tabindex]:hover {')) + 1
    )
    expect(hoverBlock).toContain('inset 0 0 0 1px var(--focus-ring)')
    expect(hoverBlock).not.toContain('var(--accent-ring)')
  })
})
