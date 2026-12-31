/**
 * The write-side half of the read doors: `checkText` reached notes.json but
 * not the other whole-table writers, the synchronous half of the tmp+rename
 * contract had no cleanup arm, two exceptional exits had no named arm, and
 * the keys announced in the shortcut sheet were missing from the controls
 * that answer them. Behaviour first, then the source-string anchors the rest
 * of the suite relies on. No real Electron, no DOM, no real clocks.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { atomicWriteJson } from '../shared/atomicJson'
import { MAX_LOCAL_TABLE_BYTES } from '../shared/readBudget'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: { getAllWindows: () => [] }
}))

let store: typeof import('../electron/main/store')
let dir = ''

beforeEach(async () => {
  profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-table-ceilings-'))
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-json-'))
  vi.stubEnv('LOCALAPPDATA', profile.dir)
  vi.spyOn(os, 'homedir').mockReturnValue(profile.dir)
  vi.resetModules()
  store = await import('../electron/main/store')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(profile.dir, { recursive: true, force: true })
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the synchronous half of the tmp-then-rename contract cleans up', () => {
  it('asks checkText before any IO and leaves the destination alone when refused', () => {
    const file = path.join(dir, 'notes.json')
    fs.writeFileSync(file, '{"old":true}', 'utf8')
    const refuse = vi.fn((_text: string) => { throw new Error('too large') })
    expect(() => atomicWriteJson(file, { fresh: true }, 1, refuse)).toThrow('too large')
    expect(refuse).toHaveBeenCalledTimes(1)
    expect(refuse.mock.calls[0]?.[0]).toBe(JSON.stringify({ fresh: true }, null, 1))
    expect(fs.readFileSync(file, 'utf8')).toBe('{"old":true}')
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('unlinks a whole temp table when the rename is refused', () => {
    const file = path.join(dir, 'library.json')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('EBUSY') })
    expect(() => atomicWriteJson(file, { fresh: true })).toThrow('EBUSY')
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('unlinks a partial temp table when the write itself fails', () => {
    const file = path.join(dir, 'annotations.json')
    const real = fs.writeFileSync
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((target, ...rest) => {
      real(target, 'half', 'utf8')
      throw new Error('ENOSPC')
    })
    expect(() => atomicWriteJson(file, [{ id: 'a' }], 1)).toThrow('ENOSPC')
    expect(fs.existsSync(file + '.tmp')).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('keeps the original failure when the cleanup unlink also fails', () => {
    const file = path.join(dir, 'reading.json')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('EPERM') })
    vi.spyOn(fs, 'unlinkSync').mockImplementationOnce(() => { throw new Error('ENOENT') })
    expect(() => atomicWriteJson(file, { 1: 1 })).toThrow('EPERM')
  })

  it('still renames the temp file away on the normal path', () => {
    const file = path.join(dir, 'config.json')
    atomicWriteJson(file, { ok: true }, 2)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ok: true })
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })
})

describe('the annotations writer asks the same 64 MiB door as its reader', () => {
  const huge = () => [{ id: 'a', text: 'x'.repeat(MAX_LOCAL_TABLE_BYTES) }] as never

  it('the synchronous whole-table overwrite refuses before replacing the file', () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    fs.writeFileSync(file, '[]', 'utf8')
    expect(() => store.saveAnnotations(huge())).toThrow('annotations.json 超出读取大小上限')
    expect(fs.readFileSync(file, 'utf8')).toBe('[]')
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('the queued whole-table overwrite refuses at the chain head', async () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    fs.writeFileSync(file, '[]', 'utf8')
    await expect(store.saveAnnotationsAsync(huge())).rejects.toThrow('annotations.json 超出读取大小上限')
    expect(fs.readFileSync(file, 'utf8')).toBe('[]')
    expect(fs.existsSync(file + '.queue.tmp')).toBe(false)
    // The queue is not poisoned: a legal answer still lands afterwards.
    await store.saveAnnotationsAsync([{ id: 'a', text: 'ok' }] as never)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([{ id: 'a', text: 'ok' }])
  })

  it('a normal annotation write still keeps the pretty-printed format', () => {
    store.saveAnnotations([{ id: 'a', text: 'ok' }] as never)
    expect(fs.readFileSync(path.join(store.dataDir(), 'annotations.json'), 'utf8'))
      .toContain(String.fromCharCode(10) + '  "id": "a"')
  })
})

describe('source anchors for the write doors and their cleanup arms', () => {
  it('store.ts declares one labelled door and three named wrappers', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('function assertLocalTableBytes(text: string, label: string): void')
    expect(src).toContain("isWithinByteCap(Buffer.byteLength(text, 'utf-8'), MAX_LOCAL_TABLE_BYTES)")
    for (const name of ['assertLibraryBytes', 'assertAnnotationsBytes', 'assertReadingBytes']) {
      expect(src).toContain(`const ${name} = (text: string) => assertLocalTableBytes(text,`)
    }
    // notes.json keeps its original message and its original call site.
    expect(src).toContain('}, 1, undefined, assertNotesBytes)')
    expect(src).toContain("throw new Error('notes.json 超出读取大小上限，原笔记未被替换。')")
  })

  it('all seven remaining whole-table exits pass the door', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('atomicWriteJson(libFile(), lib, undefined, assertLibraryBytes)')
    expect(src).toContain('assertLibraryBytes(text)')
    expect(src).toContain('atomicWriteJson(readFile(), m, undefined, assertReadingBytes)')
    expect(src).toContain('}, undefined, undefined, assertReadingBytes)')
    expect(src).toContain('atomicWriteJson(annFile(), list, 1, assertAnnotationsBytes)')
    // 原来两次传参的地方现在共用一个提交函数，仍逐个检查入口。
    const commit = src.slice(src.indexOf('async function queueAnnotationWrite('), src.indexOf('export async function queueAnnotationsTransform('))
    expect(commit).toContain('await queueJsonTransform(annFile(), async () => {')
    expect(commit.match(/}, 1, '\.queue\.tmp', assertAnnotationsBytes\)/g)).toHaveLength(1)
    expect(src).toContain('await queueAnnotationWrite(async ({ rows: current, index }) => {')
    expect(src).toContain('await queueAnnotationWrite(({ raw }) => {')
    const head = src.indexOf('const text = JSON.stringify(lib)')
    const check = src.indexOf('assertLibraryBytes(text)')
    const write = src.indexOf("await fsp.writeFile(tmp, text, 'utf-8')")
    expect(head).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(head)
    expect(write).toBeGreaterThan(check)
  })

  it('the queued library writer owns its own temp-file cleanup arm', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('await fsp.unlink(tmp).catch(() => undefined)')
    expect(src).toContain('await fsp.rename(tmp, file)')
    expect(src.indexOf('await fsp.unlink(tmp).catch(() => undefined)'))
      .toBeGreaterThan(src.indexOf('await fsp.rename(tmp, file)'))
  })

  it('citationCounts.ts asks its 16 MiB read ceiling on the text it writes', () => {
    const src = read('electron/main/citationCounts.ts')
    expect(src).toContain('function assertCitationCountsBytes(text: string): void')
    expect(src).toContain("Buffer.byteLength(text, 'utf-8') > MAX_CITATION_COUNTS_BYTES")
    expect(src).toContain('}, undefined, undefined, assertCitationCountsBytes)')
    expect(src).toContain('if (buf.byteLength > MAX_CITATION_COUNTS_BYTES) return null')
    expect(src).toContain('return changed ? c : SKIP_JSON_WRITE')
    const check = src.indexOf('}, undefined, undefined, assertCitationCountsBytes)')
    expect(check).toBeGreaterThan(src.indexOf('return changed ? c : SKIP_JSON_WRITE'))
  })

  it('the queue still calls checkText on the serialised text before writing', () => {
    const queue = read('shared/jsonWriteQueue.ts')
    expect(queue).toContain('const run = enqueue(file, transform, space, tmpSuffix, checkText)')
    expect(queue).toContain('checkText?.(text)')
    expect(queue.indexOf('checkText?.(text)'))
      .toBeLessThan(queue.indexOf("await fsp.writeFile(tmp, text, 'utf-8')"))
    expect(queue).toContain('return enqueue(file, () => value, space, tmpSuffix)')
  })

  it('atomicJson.ts keeps checkText before IO and the cleanup after both steps', () => {
    const src = read('shared/atomicJson.ts')
    expect(src).toContain('checkText?.(text)')
    expect(src.indexOf('checkText?.(text)')).toBeLessThan(src.indexOf("fs.writeFileSync(tmp, text, 'utf-8')"))
    expect(src).toContain('try { fs.unlinkSync(tmp) } catch')
    expect(src.indexOf('fs.renameSync(tmp, file)'))
      .toBeLessThan(src.indexOf('try { fs.unlinkSync(tmp) } catch'))
    expect(src.indexOf('try { fs.unlinkSync(tmp) } catch')).toBeLessThan(src.indexOf('throw error'))
  })

  it('the over-ceiling SSO popup close goes through the named ignore arm', () => {
    const src = read('electron/main/auth.ts')
    const arm = src.slice(src.indexOf("win.webContents.on('did-create-window'"))
    expect(arm.slice(0, 900)).toContain('if (!child.isDestroyed()) child.close()')
    expect(arm.slice(0, 900)).toContain('ignoreFailure(FAILURE.workerCleanup, e)')
    expect((src.match(/ignoreFailure\(FAILURE\.workerCleanup, e\)/g) ?? [])).toHaveLength(3)
  })

  it('the demo launcher resolves on spawn failure and retires its clock and listeners', () => {
    const src = read('scripts/demo.mjs')
    const head = src.slice(src.indexOf('const code = await new Promise'))
    expect(head.slice(0, 900)).not.toContain('reject)')
    expect(head.slice(0, 900)).toContain("console.error('[demo] could not launch:', String(e))")
    expect(head.slice(0, 900)).toContain('resolve(1)')
    expect(src).toContain("process.off('SIGINT', stop)")
    expect(src).toContain("process.off('SIGTERM', stop)")
    expect(src.indexOf('clearTimeout(timer)'))
      .toBeGreaterThan(src.indexOf('const code = await new Promise'))
    expect(src.indexOf("process.off('SIGINT', stop)"))
      .toBeGreaterThan(src.indexOf('clearTimeout(timer)'))
    expect(src).toContain('timer.unref()')
  })
})

describe('the keys the shortcut sheet promises are announced on their controls', () => {
  it('the six middle-pane close buttons announce Escape', () => {
    const files = ['FullTextView', 'RefsView', 'NotesView', 'TrashView', 'DupesView', 'ImportView']
    for (const file of files) {
      expect(read(`src/components/${file}.tsx`)).toContain('aria-keyshortcuts="Escape"')
    }
    expect(readAppSource(read)).toContain('className="pane-head-btn" aria-keyshortcuts="Escape"')
    expect(read('src/components/Toolbar.tsx')).not.toContain('aria-keyshortcuts="Escape"')
    expect(read('src/lib/viewKeys.ts')).toContain('return kind !==')
  })

  it('the F2 rename field and the two single-line commit fields name their keys', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.dialogField).toBe('Enter Escape')
    expect(SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit).toBe('Enter')
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}')
    expect(tree.indexOf('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogField}'))
      .toBeLessThan(tree.indexOf('if (shouldCommitOnEnter(e)) {'))
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.dialogSubmit}')
    expect(viewer).toContain('aria-keyshortcuts="Enter Escape"')
    expect(read('src/components/DetailsPanel.tsx')).toContain('aria-keyshortcuts="Enter"')
  })

  it('the two Enter commit bodies are still pinned verbatim', () => {
    expect(read('src/components/PdfViewer.tsx')).toContain('if (shouldCommitOnEnter(e)) commitNote()')
    expect(read('src/components/DetailsPanel.tsx')).toContain('if (shouldCommitOnEnter(e)) {')
    expect((read('src/components/PdfViewer.tsx').match(/shouldCommitOnEnter\(e\)/g) ?? [])).toHaveLength(2)
  })
})
