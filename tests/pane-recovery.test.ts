/**
 * A single bad pane used to blank the whole window. These cases check the
 * boundary's rules, its wiring into App, and the recovery card's wording and
 * geometry; the DOM driving lives in the smoke run.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator } from '../src/lib/i18n'
import { paneFailed, shouldRetryPane } from '../src/lib/paneRecovery'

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
const read = (p: string): string =>
  fs.readFileSync(path.join(repoRoot(), p), 'utf-8').replace(/\r\n/g, '\n')

describe('a broken pane stays local', () => {
  it('marks itself failed and clears the failure only on a new scope', () => {
    expect(paneFailed()).toEqual({ failed: true })
    expect(shouldRetryPane('details', 'details', true)).toBe(false) // same pane, still broken
    expect(shouldRetryPane('details', 'pdf', true)).toBe(true) // switching tabs is a fresh try
    expect(shouldRetryPane('details', 'pdf', false)).toBe(false) // nothing to clear
  })

  it('the component uses those rules and logs the technical detail', () => {
    const src = read('src/components/PaneBoundary.tsx')
    expect(src).toContain('static getDerivedStateFromError()')
    expect(src).toContain('return paneFailed()')
    expect(src).toContain('shouldRetryPane(previous.scope, this.props.scope, this.state.failed)')
    expect(src).toContain('componentDidCatch(')
    expect(src).toContain('console.error(\'[mendeley-ng] a pane could not render:\', error, info.componentStack)')
    expect(src).toContain('return this.props.children') // an unfallen boundary adds no DOM
    expect(src).toContain('useI18n()')
  })

  it('offers two real commands and no developer text in the recovery card', () => {
    const src = read('src/components/PaneBoundary.tsx')
    const card = src.slice(src.indexOf('return (\n      <div className="pane-error"'))
    expect(card).toContain('role="alert"')
    expect(card).toContain("t('这一栏没能显示。')")
    expect(card).toContain("t('文献库本身没有改动。可以重新打开这一栏；如果反复出现，重启窗口即可。')")
    expect(card).toContain("t('重新打开这一栏')")
    expect(card).toContain("t('重新载入窗口')")
    expect(card).toContain('window.location.reload()')
    expect(card).not.toContain('String(error)')
    expect(card).not.toContain('componentStack')
  })

  it('wraps the independent panes and cleans up the rejection listener', () => {
    const app = readAppSource(read)
    // Four pane-sized boundaries plus the toolbar, status strip, dialog row
    // and folder tree. A failed chrome strip must not unmount the library.
    expect((app.match(/<PaneBoundary\b/g) ?? []).length).toBe(8)
    expect(app).toContain('scope={view.kind}')
    expect(app).toContain("scope={rightTab + ':' + (selected?.id ?? '')}")
    expect(app).toContain("window.addEventListener('unhandledrejection', onRejection)")
    expect(app).toContain("window.removeEventListener('unhandledrejection', onRejection)")
    expect(app).toContain("console.error('[mendeley-ng] unhandled rejection:', e.reason)")
  })

  it('the recovery card and the stray-rejection line speak English in English mode', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(en('这一栏没能显示。')).toBe('This pane could not be shown.')
    expect(en('重新打开这一栏')).toBe('Reopen this pane')
    expect(en('重新载入窗口')).toBe('Reload the window')
    expect(en('文献库本身没有改动。可以重新打开这一栏；如果反复出现，重启窗口即可。'))
      .toContain('Your library was not changed.')
    // Chinese mode keeps the byte-for-byte interface wording
    const key = '有个操作没能完成，文献库没有改动。可以再试一次；如果反复出现，重启窗口即可。'
    expect(zh(key)).toBe(key)
    expect(en(key)).toBe(
      'An action could not finish and your library was not changed. Try again; if it keeps happening, restart the window.'
    )
  })

  it('uses the shared spacing and contrast tokens in both themes', () => {
    const css = read('src/styles/panes.css')
    const block = css.slice(css.indexOf('.pane-error {'))
    expect(block).toContain('gap: 8px')
    expect(block).toContain('border: 1px solid var(--danger-border)')
    expect(block).toContain('background: var(--surface)')
    expect(block).toContain('color: var(--fg)')
    expect(block).toContain('overflow-wrap: anywhere')
    expect(block).toContain('flex-wrap: wrap')
    expect(block).toContain('min-height: 26px')
  })
})
