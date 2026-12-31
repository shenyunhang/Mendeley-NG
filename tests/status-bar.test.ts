import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Wiring guards for the status row.  The rule itself (which update phases
 * retire on their own) has behaviour tests in pure-modules.test.ts; these
 * assertions only keep the row and the removal of the old ellipsis from
 * drifting apart.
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

describe('status prose has a row of its own', () => {
  it('the app renders the row and retires only the idle answer', () => {
    const app = readAppSource(read)
    // The row also carries the deferred restart action, so it is no longer a
    // one-line self-closing element.
    expect(app).toContain('<StatusBar')
    expect(app).toContain('upd={upd}')
    expect(app).toContain('status={status}')
    expect(app).toContain('onRestartUpdate=')
    expect(app).toContain('updateIdleDelayMs(s.phase)')
    expect(app).toContain('window.clearTimeout(updateIdleTimer.current)')
  })

  it('the toolbar no longer carries either status span', () => {
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).not.toContain('className="status"')
    expect(toolbar).not.toContain('status: SyncStatus')
    expect(toolbar).not.toContain('updateLine')
  })

  it('the sync row is translated and retires instead of printing IPC prose', () => {
    expect(read('src/components/StatusBar.tsx')).toContain('syncLine(status)')
    expect(read('src/components/StatusBar.tsx')).toContain('className="status-line sync"')
    expect(read('src/lib/hooks/useLibrary.ts')).toContain('syncIdleDelayMs(s.phase)')
    expect(read('src/lib/timing.ts')).toContain('SYNC_DONE_VISIBLE_MS')
  })

  it('the empty row never skips a hook on its way in or out', () => {
    // React #310 came from the line retiring after the last useMemo had
    // already run: the empty bailout sat between two hooks in one render.
    const bar = read('src/components/StatusBar.tsx')
    const body = bar.slice(bar.indexOf('export default memo(function StatusBar('))
    const hooks = [...body.matchAll(/\buse[A-Z]\w*\(/g)].map((m) => m.index ?? 0)
    const bailout = body.indexOf('  if (!updateText && !syncText && online) return null')
    const rendered = body.indexOf('return (\n    <div className="status-bar"')
    expect(hooks.length).toBeGreaterThan(0)
    expect(bailout).toBeGreaterThan(0)
    expect(Math.max(...hooks)).toBeLessThan(bailout)
    expect(rendered).toBeGreaterThan(bailout)
  })

  it('no rule can put the ellipsis back', () => {
    const css = read('src/styles/statusbar.css')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).not.toContain('text-overflow')
    expect(css).not.toMatch(/white-space:\s*nowrap/)
    expect(read('src/styles/settings.css')).not.toContain('max-width: 44%')
    expect(read('src/styles/layout.css')).not.toContain('.toolbar > .status')
    expect(read('src/styles.css')).toContain("@import './styles/statusbar.css';")
  })

  it('the real-window smoke suite looks for the row in any language', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain('querySelector(".status-line.sync")')
    expect(smoke).not.toContain('querySelector(".toolbar .status")')
    expect(smoke).not.toMatch(/\^\(增量同步\|同步完成\)/)
    // The poll must outlast the row's life, and the life has one source.
    expect(smoke).toContain('SYNC_DONE_VISIBLE_MS * 2')
    expect(smoke).toContain('SYNC_LINE_POLL_LIMIT')
  })
})
