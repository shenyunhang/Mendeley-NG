/**
 * One cold read, one push rule, and the last few values that were only
 * reachable by hovering: source-level guards for the wiring plus the pure
 * rules behind the async library snapshot.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { librarySnapshotFromRaw, snapshotStampStillCurrent } from '../shared/librarySnapshotRead'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
import { safeSend } from '../shared/safeSend'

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

describe('the two pure answers behind an async library snapshot', () => {
  it('refuses the same bad shapes as the synchronous door', () => {
    expect(librarySnapshotFromRaw(undefined)).toBeNull()
    expect(librarySnapshotFromRaw(null)).toBeNull()
    expect(librarySnapshotFromRaw('not a table')).toBeNull()
    expect(librarySnapshotFromRaw({ docs: [], folders: null })).toBeNull()
    expect(librarySnapshotFromRaw({ docs: 'no', folders: [] })).toBeNull()
    expect(librarySnapshotFromRaw({ docs: [], folders: [], syncedAt: 12 })).toBeNull()
  })

  it('hands back the parsed object itself, including a missing watermark', () => {
    const lib = { docs: [{ id: 'a', title: 'A Paper' }], folders: [] }
    expect(librarySnapshotFromRaw(lib)).toBe(lib)
    const stamped = { ...lib, syncedAt: '2026-12-22T00:00:00.000Z' }
    expect(librarySnapshotFromRaw(stamped)).toBe(stamped)
  })

  it('only caches the bytes when the stamp survived the await', () => {
    expect(snapshotStampStillCurrent('1:2:3', '1:2:3')).toBe(true)
    expect(snapshotStampStillCurrent('1:2:3', '4:5:6')).toBe(false)
    expect(snapshotStampStillCurrent('1:2:3', null)).toBe(false)
    expect(snapshotStampStillCurrent(null, null)).toBe(false)
  })
})

describe('the cold twelve-megabyte read answers on libuv', () => {
  it('the store keeps one in-flight parse and one shape rule', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain("import { librarySnapshotFromRaw, snapshotStampStillCurrent } from '../../shared/librarySnapshotRead'")
    expect(store).toContain('export async function loadLibrarySnapshotAsync()')
    expect(store).toContain('export async function readLibraryForUpdateAsync()')
    expect(store).toContain('const lib = librarySnapshotFromRaw(raw)')
    expect(store).toContain('const stamp = await fileStampAsync(libFile())')
    expect(store).toContain('readTableJsonAsync(libFile())')
    expect(store).toContain('if (snapshotStampStillCurrent(stamp, after))')
    expect(store).toContain('libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }')
    // 两张表共用在途读逻辑，各自持有独立实例。
    expect(store).toContain('const libraryReads = stampedReads<Library | null>()')
    expect(store).toContain('return libraryReads.read(stamp, async (current) => {')
    expect(store).toContain('if (active === flight) active = null')
    expect(store).toContain('libraryReads.retire()')
    expect(store).toContain('const snapshot = await loadLibrarySnapshotAsync()')
    // The synchronous door and its own tests stay exactly where they were.
    expect(store).toContain('export function loadLibrarySnapshot(): Library | null')
    expect(store).toContain('const snapshot = loadLibrarySnapshot()')
    expect(read('tsconfig.node.json')).toContain('"shared/**/*.ts"')
  })

  it('the first renderer invoke and every range request await it', () => {
    const ipc = read('electron/main/ipc/library.ts')
    expect(ipc).toContain('readLibraryForUpdateAsync, saveConfig')
    expect(ipc).toContain("ipcMain.handle('library:load', async () => {")
    expect(ipc).toContain('return await readLibraryForUpdateAsync()')
    const main = read('electron/main/index.ts')
    expect(main).toContain('loadConfig, loadLibrarySnapshotAsync')
    expect(main).toContain('async function knownLocalPdfsAsync()')
    expect(main).toContain('const lib = await loadLibrarySnapshotAsync()')
    expect(main).toContain('roots: [knownPdfRoot()]')
    expect(main).toContain('knownSet: await knownLocalPdfsAsync()')
    expect(main).toContain('const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)')
    expect(main).toContain('clearTimeout(deadline)')
  })
})

describe('every remaining push uses the one notification rule', () => {
  it('a destroyed webContents cannot change an answer anywhere', () => {
    expect(read('electron/main/ipc/refs.ts')).toContain("import { safeSend } from '../../../shared/safeSend'")
    expect(read('electron/main/ipc/refs.ts')).toContain("safeSend(() => getWin()?.webContents.send('refs:progress', p))")
    expect(read('electron/main/ipc/files.ts')).toContain("safeSend(() => getWin()?.webContents.send('rename:progress', p)")
    expect(read('electron/main/ipc/system.ts')).toContain("safeSend(() => getWin()?.webContents.send('leave:progress', p)")
    expect(read('electron/main/ipc/system.ts')).toContain('createProgressSender<LeaveProgress>(runProgressShouldPublish)')
    expect(read('electron/main/ipc/system.ts')).toContain("if (p.phase !== 'pdf') leaveProgressSender.accept(p)")
    expect(read('electron/main/window.ts')).toContain("safeSend(() => win?.webContents.send('sync:status', s)")
    expect(read('electron/main/index.ts')).toContain("safeSend(() => getWin()?.webContents.send('updater:state', s))")
    const send = () => {
      throw new Error('Object has been destroyed')
    }
    expect(() => safeSend(send)).not.toThrow()
  })
})

describe('the settings sheet, the dialog fields and the clipped values announce themselves', () => {
  it('Escape is in the accessibility tree of the topmost sheet', () => {
    expect(read('src/components/Settings.tsx')).toContain('aria-keyshortcuts="Escape"')
  })

  it('the three submit surfaces name only the keys they handle', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.dialogField).toBe('Enter Escape')
    expect(SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit).toBe('Enter')
    expect(read('src/components/AskDialog.tsx')).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}')
    expect(read('src/components/BatchEdit.tsx')).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}')
    expect((read('src/components/SetupGuide.tsx').match(/aria-keyshortcuts=\{SHORTCUT_ACCESSIBLE_KEYS\.dialogSubmit\}/g) ?? []))
      .toHaveLength(2)
  })

  it('a pasted identifier gets the shared copy surface and a full sentence in both languages', () => {
    const add = read('src/components/AddByIdView.tsx')
    const head = add.slice(add.indexOf('className="dupe-head"'), add.indexOf('className="dupe-head"') + 900)
    expect(head).toContain('<CopyValueButton')
    expect(head).toContain('value={f.query}')
    expect(head).toContain('label="把这个标识符或标题复制到剪贴板"')
    expect(head).toContain('onErr={onErr}')
    expect(add).toContain('onErr={setMsg}')
    expect(new Set(translatedKeys()).has('把这个标识符或标题复制到剪贴板')).toBe(true)
    expect(makeTranslator('en')('把这个标识符或标题复制到剪贴板'))
      .toBe('Copy this identifier or title to the clipboard')
  })

  it('a candidate row carries its whole value on the focusable row', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).toContain('const metaId = useId()')
    expect(panel).toContain('aria-describedby={metaId}')
    expect(panel).toContain('title={whole}')
    expect(panel).toContain('<span className="sr-only" id={metaId}>{whole}</span>')
    expect(panel).toContain('<span className="n" title={meta}>{meta}</span>')
    expect((panel.match(/candidateRowMeta\(c\.patch\)/g) ?? [])).toHaveLength(1)
    expect(read('src/components/AddByIdView.tsx')).toContain('title={`${candidateTitleText(c)} · ${meta}`}')
  })
})
