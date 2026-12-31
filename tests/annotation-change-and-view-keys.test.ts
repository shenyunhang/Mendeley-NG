import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { leaveViewEffects, libraryKeysActive, viewOwnsEscape, type ViewKind } from '../src/lib/viewKeys'
import { SHORTCUTS } from '../src/lib/shortcutHelp'
import type { Annotation } from '../shared/types'

const profile = vi.hoisted(() => ({ dir: '', sent: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (ch: string) => profile.sent.push(ch) } }
    ]
  }
}))

let store: typeof import('../electron/main/store')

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

const KINDS: ViewKind[] = [
  'library', 'reader', 'reauthorize', 'fulltext', 'import',
  'add', 'dupes', 'trash', 'annotations'
]

describe('Escape and the list shortcuts belong to a view', () => {
  it('Escape leaves every middle-pane view and only the library drops a selection there', () => {
    expect(KINDS.filter((k) => viewOwnsEscape(k)).sort()).toEqual(
      KINDS.filter((k) => k !== 'library').sort()
    )
  })

  it('list keys are live only where the table is mounted', () => {
    expect(KINDS.filter(libraryKeysActive)).toEqual(['library'])
  })

  it('the promised shortcut rows are the ones the rule covers', () => {
    const labels = SHORTCUTS.map(([, label]) => label)
    expect(labels).toContain('关闭当前面板或回到列表；在筛选框或搜索框内清空输入')
    expect(labels).toContain('全选当前列表')
    expect(labels).toContain('把选中的文献移入回收站')
  })

  it('leaving a view carries the state that belonged to it', () => {
    expect(leaveViewEffects('fulltext')).toEqual({
      closeSetup: false, resetBodyScope: true, clearTrashSelection: false
    })
    expect(leaveViewEffects('reauthorize')).toEqual({
      closeSetup: true, resetBodyScope: false, clearTrashSelection: false
    })
    expect(leaveViewEffects('trash')).toEqual({
      closeSetup: false, resetBodyScope: false, clearTrashSelection: true
    })
    expect(leaveViewEffects('reader')).toEqual({
      closeSetup: false, resetBodyScope: false, clearTrashSelection: false
    })
  })

  it('App shares one exit between Escape and the close buttons', () => {
    const app = readAppSource(read)
    expect(app).toContain('const effects = leaveViewEffects(view.kind)')
    expect(app).toContain('onClose={leaveView}')
    expect(app).toContain('if (viewOwnsEscape(view.kind)) {')
    expect(app).toContain('if (!libraryKeysActive(view.kind)) return')
    expect(app).toContain(
      'if (libraryKeysActive(view.kind) && !claimed && !inTreeRow && !e.ctrlKey && !e.metaKey && !e.altKey)'
    )
  })

  it('the new pure rule is in the node typecheck project', () => {
    expect(read('tsconfig.node.json')).toContain('src/lib/viewKeys.ts')
  })
})

describe('a written highlight reaches the window that decides the export menu', () => {
  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ann-signal-'))
    profile.sent = []
    vi.stubEnv('LOCALAPPDATA', profile.dir)
    vi.spyOn(os, 'homedir').mockReturnValue(profile.dir)
    vi.resetModules()
    store = await import('../electron/main/store')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    fs.rmSync(profile.dir, { recursive: true, force: true })
  })

  const mark = (id: string): Annotation => ({
    id,
    docId: 'paper',
    page: 1,
    type: 'highlight',
    color: '#ffd54f',
    rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
    created: '2026-12-10T00:00:00.000Z'
  })

  const settle = () => new Promise((r) => setTimeout(r, 350))

  it('a burst of writes produces one signal, after the table is on disk', async () => {
    await Promise.all([
      store.queueAnnotationsTransform((current) => [...current, mark('one')]),
      store.queueAnnotationsTransform((current) => [...current, mark('two')]),
      store.saveAnnotationsAsync([mark('one'), mark('two'), mark('three')])
    ])
    expect(profile.sent).toEqual([])
    await settle()
    expect(profile.sent).toEqual(['annotations:changed'])
    expect(JSON.parse(fs.readFileSync(path.join(store.dataDir(), 'annotations.json'), 'utf8')))
      .toHaveLength(3)
  })

  it('a second quiet window can signal again', async () => {
    await store.queueAnnotationsTransform((current) => [...current, mark('one')])
    await settle()
    expect(profile.sent).toEqual(['annotations:changed'])
    await store.queueAnnotationsTransform((current) => [...current, mark('two')])
    await settle()
    expect(profile.sent).toEqual(['annotations:changed', 'annotations:changed'])
  })

  it('a same-size config write cannot leave the old setting in the stamp cache', () => {
    const file = path.join(store.dataDir(), 'config.json')
    fs.writeFileSync(file, JSON.stringify({ fontSize: 15 }, null, 2), 'utf8')
    expect(store.loadConfig().fontSize).toBe(15)
    store.saveConfig({ ...store.loadConfig(), fontSize: 18 })
    expect(store.loadConfig().fontSize).toBe(18)
    expect(read('electron/main/store.ts')).toContain('configCache = null')
  })

  it('the contract, preload, receiver and emitter agree on the channel', () => {
    const contract = read('src/global.d.ts')
    const preload = read('electron/preload/index.ts')
    const source = read('electron/main/store.ts')
    const app = read('src/lib/hooks/useLibraryNotes.ts')
    expect(contract).toContain('onAnnotationsChanged: (cb: () => void) => () => void')
    expect(preload).toContain("ipcRenderer.on('annotations:changed', h)")
    expect(preload).toContain("ipcRenderer.removeListener('annotations:changed', h)")
    expect(source).toContain("w.webContents.send('annotations:changed')")
    expect(source).toContain('notifyAnnotationsChanged()')
    expect(app).toContain('const offAnns = window.api.onAnnotationsChanged(refreshAnns)')
    expect(app).toContain('offAnns()')
    expect(app).toContain('annRefreshTimer.current = null')
    expect(app).toContain('ANNOTATION_REFRESH_DEBOUNCE_MS')
  })
})

describe('the last narrow-pane and lifetime edges', () => {
  it('the outline yields to the page column instead of taxing it a fixed 190px', () => {
    const css = read('src/styles/pdf.css')
    const outline = css.slice(css.indexOf('.pdf-outline {'), css.indexOf('.pdf-outline {') + 220)
    expect(outline).toContain('flex: 0 1 190px')
    expect(outline).toContain('min-width: 120px')
    expect(outline).toContain('max-width: 32%')
    const find = css.slice(css.indexOf('.pdf-find input {'), css.indexOf('.pdf-find input {') + 180)
    expect(find).toContain('flex: 0 1 190px')
    expect(find).toContain('min-width: 90px')
  })

  it('the tree drop target keeps the same 26px baseline as the other small presses', () => {
    const css = read('src/styles/tree-actions.css')
    const drop = css.slice(css.indexOf('.drop-root {'), css.indexOf('.drop-root {') + 220)
    expect(drop).toContain('min-height: 26px')
  })

  it('a late reading-position answer cannot reach an unmounted reader', () => {
    const src = read('src/components/PdfViewer.tsx')
    const block = src.slice(src.indexOf('const [resumeReady, setResumeReady]'), src.indexOf('const currentDocId'))
    expect(block).toContain('let dead = false')
    expect(block).toContain('if (!dead) setResumeReady(true)')
    expect(block).toContain('return () => { dead = true }')
  })
})
