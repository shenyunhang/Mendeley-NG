/**
 * The two chrome rows are always mounted. A search keystroke, an index
 * progress message or a selection change used to rebuild the 646-line
 * toolbar, its menu arrays, and the status row's `aria-live` region. These
 * guards pin the memoisation and the stable identity of every callback handed
 * to them.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

const DELEGATES = [
  'onSetup', 'onRead', 'onImportRefs', 'onImportFiles', 'onExportNotes',
  'onExportAnnotations', 'onLeave', 'onCopyCitation', 'onNotes'
]

describe('the always-mounted chrome is memoised', () => {
  it('both rows are wrapped in memo', () => {
    expect(read('src/components/Toolbar.tsx')).toContain('export default memo(function Toolbar(')
    expect(read('src/components/StatusBar.tsx')).toContain('export default memo(function StatusBar(')
  })

  it('every delegate is created once and reads a live ref', () => {
    const app = readAppSource(read)
    expect(app).toContain('const chromeLive = useRef({')
    expect(app).toContain('chromeLive.current = {')
    expect(app).toContain('const chromeDelegates = useRef<')
    expect(app).toContain('const chrome = chromeDelegates.current ??= {')
    for (const name of DELEGATES) {
      expect(app, name).toContain(`${name}: (`)
      expect(app, name).toContain(`${name}={chrome.${name}}`)
    }
    // A delegate must never capture a render-local value directly.
    for (const name of ['openImportFiles', 'exportNotes', 'exportAnnotations', 'leaveLibrary', 'copyCitation', 'openNotes']) {
      expect(app, name).toContain(`chromeLive.current.${name}`)
    }
  })

  it('the toolbar receives no inline arrows', () => {
    const app = readAppSource(read)
    const from = app.indexOf('      <Toolbar\n')
    const to = app.indexOf('      />\n', from)
    expect(from).toBeGreaterThan(0)
    expect(to).toBeGreaterThan(from)
    const block = app.slice(from, to)
    expect(block).not.toContain('={() =>')
    expect(block).not.toContain('={(s) =>')
    expect(block).not.toContain('={(v) =>')
    expect(block).toContain('onSettings={toggleSettings}')
    expect(block).toContain('onCiteStyle={selectCiteStyle}')
    expect(block).toContain('onView={selectView}')
  })

  it('the four callbacks that read state use named hooks', () => {
    const app = readAppSource(read)
    for (const name of ['toggleSettings', 'selectCiteStyle', 'selectView', 'restartUpdate']) {
      expect(app, name).toContain(`const ${name} = useCallback(`)
    }
    expect(app).toContain('onRestartUpdate={')
    expect(app).toContain('? restartUpdate : undefined')
  })

  it('the status row owns a text-only live region and the restart button', () => {
    const bar = read('src/components/StatusBar.tsx')
    // The whole row used to be the live region: every percent push re-read
    // the sentence and the buttons inside it. Politeness now belongs to one
    // sr-only status span, and the commands sit outside that span.
    expect(bar).toContain('className="sr-only"')
    expect(bar).toContain('role="status"')
    expect(bar).toContain("aria-live={upd?.phase === 'error' ? 'assertive' : 'polite'}")
    expect(bar).toContain('updateSpokenLine(upd')
    expect(bar).not.toContain('className="status-bar" role="status"')
    expect(bar).toContain('onClick={onRestartUpdate}')
  })
})
