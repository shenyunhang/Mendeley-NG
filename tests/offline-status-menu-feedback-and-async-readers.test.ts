import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { makeTranslator } from '../src/lib/i18n'

/**
 * Wiring guards for the last round of feedback and cold-read changes. The
 * behaviour of the pure rules lives in their own tests; these assertions only
 * stop the surfaces from drifting apart after the next refactor.
 */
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

describe('offline is a visible, translated, cleaned-up state', () => {
  it('the row listens for both events and removes both handlers', () => {
    const bar = read('src/components/StatusBar.tsx')
    expect(bar).toContain('useState(() => navigator.onLine)')
    expect(bar).toContain("window.addEventListener('online', onChange)")
    expect(bar).toContain("window.addEventListener('offline', onChange)")
    expect(bar).toContain("window.removeEventListener('online', onChange)")
    expect(bar).toContain("window.removeEventListener('offline', onChange)")
    expect(bar).toContain('if (!updateText && !syncText && online) return null')
    expect(bar).toContain('className="status-line offline"')
    // Every hook still sits above the bailout (React #310).
    const hooks = [...bar.matchAll(/\buse[A-Z]\w*\(/g)].map((m) => m.index ?? 0)
    expect(Math.max(...hooks)).toBeLessThan(bar.indexOf('&& online) return null'))
  })

  it('the sentence says what still works, in both languages', () => {
    const key = '当前没有联网，同步和下载暂不可用；本地文献照常能读。'
    expect(read('src/components/StatusBar.tsx')).toContain(`t('${key}')`)
    expect(makeTranslator('zh')(key)).toBe(key)
    const en = makeTranslator('en')(key)
    expect(en).not.toBe(key)
    expect(en.toLowerCase()).toContain('local library')
    expect(read('src/styles/statusbar.css')).toContain('.status-line.offline {')
  })

  it('a cold read has a busy affordance and the empty state leads with the account-free path', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    expect(app).toContain("<span className=\"busy-dot\" />{translator('正在读取本地文献库…')}")
    expect(app).toContain("<button className=\"primary\" onClick={() => setView({ kind: 'add' })}>")
    expect(app.indexOf('没有 PDF 也能先建阅读清单'))
      .toBeLessThan(app.indexOf('className="primary" onClick={() => setView'))
    expect(read('src/styles/base.css')).toContain('.busy-dot {')
  })
})

describe('the last interactive snaps share the project rhythm', () => {
  it('the error dismiss control has hover, press and transition states', () => {
    const css = read('src/styles/results.css')
    expect(css).toContain('transition: background-color var(--t) ease, color var(--t) ease;')
    expect(css).toContain('.err-close:hover:not(:disabled) {\n  background: var(--btn-hover);')
    expect(css).toContain('.err-close:active:not(:disabled) {\n  background: var(--btn-active);')
    expect(css.indexOf('.err-close:hover:not(:disabled)'))
      .toBeLessThan(css.indexOf('.err-close:active:not(:disabled)'))
  })

  it('both menus use the shared transition token', () => {
    const layout = read('src/styles/layout.css')
    const settings = read('src/styles/settings.css')
    const shared = 'transition: background-color var(--t) ease, color var(--t) ease;'
    expect(layout).toContain(shared)
    expect(settings).toContain(shared)
    expect(read('src/styles/base.css')).toContain('@media (prefers-reduced-motion: reduce)')
  })
})

describe('the remaining cold table reads and the cloud call are bounded', () => {
  it('all three async handlers use the libuv snapshot door', () => {
    expect(read('electron/main/refsindex.ts'))
      .toContain('const snapshot = await loadLibrarySnapshotAsync()')
    expect(read('electron/main/ipc/system.ts'))
      .toContain('const lib = await loadLibrarySnapshotAsync()')
    expect(read('electron/main/ipc/files.ts'))
      .toContain('(await loadLibrarySnapshotAsync())?.docs ?? []')
    // The synchronous door stays for the writer and the single-row questions.
    expect(read('electron/main/store.ts'))
      .toContain('export function loadLibrarySnapshot(): Library | null')
    expect(read('electron/main/store.ts'))
      .toContain('export async function loadLibrarySnapshotAsync(): Promise<Library | null>')
  })

  it('a whole cloud answer has one ceiling on top of its per-attempt clocks', () => {
    const mendeley = read('electron/main/mendeley.ts')
    expect(mendeley).toContain('function wholeRequestCeiling(timeoutMs: number): number')
    expect(mendeley).toContain('return Math.min(timeoutMs * 2, WHOLE_REQUEST_CEILING_MS)')
    expect(mendeley).toContain('raceWithTimeout(')
    expect(mendeley).toContain('private async sendOnce(')
    expect((mendeley.match(/AbortSignal\.timeout\(/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })
})
