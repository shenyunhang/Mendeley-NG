import { readAppSource } from './appSource'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { MAX_SAVED_SEARCHES, MAX_SAVED_VIEWS } from '../shared/types'
import { safeConfigPatch } from '../shared/pathPolicy'

/**
 * The three renderer read doors and the last column's checkbox.
 *
 * The store cases use a real temp directory so the async doors are compared
 * with the synchronous ones byte for byte, including BOM and fatal UTF-8
 * rules. The rest are source guards: a disabled checkbox and a bounded
 * config list are small decisions that are easy to undo by accident.
 */
const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: { getAllWindows: () => [] }
}))

let store: typeof import('../electron/main/store')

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

beforeEach(async () => {
  profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-doors-'))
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

function seed(name: string, value: unknown) {
  fs.writeFileSync(path.join(store.dataDir(), name), '\uFEFF' + JSON.stringify(value), 'utf8')
}
function seedRaw(name: string, raw: string | Buffer) {
  fs.writeFileSync(path.join(store.dataDir(), name), raw)
}

describe('the annotation read door answers the same on libuv', () => {
  it('returns the same tolerant rows as the synchronous door', async () => {
    seed('annotations.json', [
      { id: 'L1', docId: 'd1', pos: [{ page: 2, x: 1, y: 2, w: 3, h: 4 }] },
      null,
      7,
      { id: 'L2', docId: 'd2' }
    ])
    expect(await store.readAnnotationRowsAsync()).toEqual(store.readAnnotationRows())
    expect((await store.readAnnotationRowsAsync()).map((a) => a.id)).toEqual(['L1', 'L2'])
  })

  it('answers an absent file with an empty list, like the synchronous door', async () => {
    expect(await store.readAnnotationRowsAsync()).toEqual([])
    expect(store.readAnnotationRows()).toEqual([])
  })

  it('shares the stamp cache, so findAnnotation still has its by-id index', async () => {
    seed('annotations.json', [{ id: 'L1', docId: 'd1' }])
    const rows = await store.readAnnotationRowsAsync()
    expect(rows.map((a) => a.id)).toEqual(['L1'])
    const one = store.findAnnotation('L1')
    expect(one).toEqual({ id: 'L1', docId: 'd1' })
    expect(one).not.toBe(rows[0])
  })

  it('rejects a malformed table instead of answering []', async () => {
    seedRaw('annotations.json', '{"not":"an array"}')
    await expect(store.readAnnotationRowsAsync()).rejects.toThrow('annotations.json 格式不正确')
    expect(() => store.readAnnotationRows()).toThrow('annotations.json 格式不正确')
  })

  it('rejects illegal UTF-8 bytes rather than substituting them', async () => {
    seedRaw('annotations.json', Buffer.from([0x5b, 0x7b, 0x22, 0x69, 0x64, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d, 0x5d]))
    await expect(store.readAnnotationRowsAsync()).rejects.toThrow()
  })
})

describe('one paper\'s read door answers off the by-document index', () => {
  const annotations = () => path.join(store.dataDir(), 'annotations.json')

  it('answers the same rows as filtering the cached whole table, in file order', async () => {
    seed('annotations.json', [
      { id: 'L1', docId: 'd1' },
      null,
      { id: 'M1', docId: 'd2' },
      { id: 'L2', docId: 'd1' }
    ])
    const whole = await store.readAnnotationRowsAsync()
    expect((await store.readAnnotationRowsByDocAsync('d1')).map((a) => a.id))
      .toEqual(['L1', 'L2'])
    expect(await store.readAnnotationRowsByDocAsync('d1'))
      .toEqual(whole.filter((a) => a.docId === 'd1'))
    expect(await store.readAnnotationRowsByDocAsync('missing')).toEqual([])
  })

  it('asks several papers without parsing the table again', async () => {
    seed('annotations.json', [
      { id: 'L1', docId: 'd1' },
      { id: 'M1', docId: 'd2' },
      { id: 'N1', docId: 'd3' }
    ])
    const spy = vi.spyOn(fsp, 'readFile')
    for (const docId of ['d1', 'd2', 'd3', 'd1']) {
      expect((await store.readAnnotationRowsByDocAsync(docId)).map((a) => a.id))
        .toEqual([{ d1: 'L1', d2: 'M1', d3: 'N1' }[docId]])
    }
    expect(spy.mock.calls.filter((c) => c[0] === annotations())).toHaveLength(1)
  })

  it('sees a hand edit before the next answer and still rejects a malformed table', async () => {
    seed('annotations.json', [{ id: 'L1', docId: 'd1' }])
    expect((await store.readAnnotationRowsByDocAsync('d1')).map((a) => a.id)).toEqual(['L1'])
    seedRaw('annotations.json', JSON.stringify([{ id: 'L2', docId: 'd1' }], null, 1))
    expect((await store.readAnnotationRowsByDocAsync('d1')).map((a) => a.id)).toEqual(['L2'])
    seedRaw('annotations.json', '{"not":"an array"}')
    await expect(store.readAnnotationRowsByDocAsync('d1'))
      .rejects.toThrow('annotations.json 格式不正确')
  })
})

describe('notes and reading position read on libuv', () => {
  it('answers the same notes, including an interior U+FEFF', async () => {
    seed('notes.json', { a: '第一段\uFEFF第二段', b: '旧笔记' })
    expect(await store.loadNotesAsync()).toEqual(store.loadNotes())
  })

  it('answers the same normalised reading pages', async () => {
    seedRaw('reading.json', '{"a":4.9,"b":-1,"c":"oops"}')
    expect(await store.loadReadingAsync()).toEqual(store.loadReading())
    expect(await store.loadReadingAsync()).toEqual({ a: 4 })
  })

  it('both notes doors reject a non-string value', async () => {
    seed('notes.json', { a: 3 })
    await expect(store.loadNotesAsync()).rejects.toThrow('notes.json 格式不正确')
    expect(() => store.loadNotes()).toThrow('notes.json 格式不正确')
  })

  it('the async doors do not contain a synchronous read', () => {
    const src = read('electron/main/store.ts')
    const asyncBody = src.slice(
      src.indexOf('async function annotationRowsAsync()'),
      src.indexOf('export function loadAnnotations()')
    )
    expect(asyncBody).toContain('fileStampAsync(annFile())')
    expect(asyncBody).toContain('readTableJsonAsync(annFile())')
    expect(asyncBody).not.toContain('readTableJson(')
    expect(src).toContain('export async function loadNotesAsync()')
    expect(src).toContain('export async function loadReadingAsync()')
    expect(src).toContain('async function fileStampAsync(')
  })
})

describe('the last column says why it cannot be switched off', () => {
  it('disables the one remaining checkbox and explains the boundary', () => {
    const picker = read('src/components/ColumnPicker.tsx')
    expect(picker).toContain('const lastOne = on && cols.length === 1')
    expect(picker).toContain('disabled={lastOne}')
    expect(picker).toContain('title={lastOne ? labels.lastOne : undefined}')
    expect(picker).toContain('if (cols.length === 1) return')
    const css = read('src/styles/overlays.css')
    expect(css).toContain('.col-row label:has(input:disabled)')
    expect(css).toContain('.col-row label:has(input:disabled):active')
  })

  it('the new interface sentences are whole dictionary keys', () => {
    const keys = new Set(translatedKeys())
    const en = makeTranslator('en')
    for (const key of [
      '至少保留一列',
      '最多保存 {n} 个视图，先删掉一个再保存',
      '最多保存 {n} 个搜索，先删掉一个再保存'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key, { n: 50 })).not.toContain('个')
    }
    expect(en('最多保存 {n} 个视图，先删掉一个再保存', { n: 50 }))
      .toBe('You can save up to 50 views. Delete one first.')
    expect(makeTranslator('zh')('最多保存 {n} 个搜索，先删掉一个再保存', { n: 100 }))
      .toBe('最多保存 100 个搜索，先删掉一个再保存')
  })
})

describe('user-grown config lists have a ceiling', () => {
  it('the writer and the validator quote the same numbers', () => {
    expect(MAX_SAVED_SEARCHES).toBe(100)
    expect(MAX_SAVED_VIEWS).toBe(50)
    const policy = read('shared/pathPolicy.ts')
    expect(policy).toContain('v.length <= MAX_SAVED_SEARCHES')
    expect(policy).toContain('v.length <= MAX_SAVED_VIEWS')
    const app = readAppSource(read)
    expect(app).toContain('if (views.length >= MAX_SAVED_VIEWS)')
    expect(app.match(/if \(saved.length >= MAX_SAVED_SEARCHES\)/g)).toHaveLength(2)
    expect(app).toContain('const warnSavedLimit = (message: string) =>')
    // refused before the naming dialog, not after the reader typed a name
    expect(app.indexOf('if (views.length >= MAX_SAVED_VIEWS)'))
      .toBeLessThan(app.indexOf("title: '给这个视图起个名字'"))
  })

  it('the two messages share the existing rejection-note duration', () => {
    const app = readAppSource(read)
    // 原先一个导入和五个使用点，迁移后每个使用点所在模块各自导入。
    expect(app.match(/BATCH_FAILED_MESSAGE_VISIBLE_MS/g)).toHaveLength(10)
    expect(app.replace(/import [^']+ from '[^']+'/g, '').match(/BATCH_FAILED_MESSAGE_VISIBLE_MS/g)).toHaveLength(5)
    expect(read('electron/main/smoke.ts')).toContain('BATCH_FAILED_MESSAGE_VISIBLE_MS: 6')
  })

  it('one oversized list does not invalidate the rest of a patch', () => {
    expect(safeConfigPatch({ views: Array(MAX_SAVED_VIEWS + 1).fill({ id: 'v', name: 'n', cols: [] }), cols: ['title'] }))
      .toEqual({ cols: ['title'] })
  })
})

describe('the details fold keeps the 8px rhythm in CSS', () => {
  it('static widths and margins are no longer inline', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    expect(panel).not.toContain('marginTop: 6')
    expect(panel).not.toContain('marginTop: 4')
    expect(panel).toContain('className="field-select"')
    const css = read('src/styles/details.css')
    expect(css).toContain('.folder-chips + .field-select')
    expect(css.slice(css.indexOf('.technical-details > .technical-body')).slice(0, 120)).toContain('margin-top: 8px')
    expect(css).toContain('.technical-details .mini-btn')
  })
})
