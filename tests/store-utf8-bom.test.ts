import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../shared/types'

const profile = vi.hoisted(() => ({ dir: '' }))
// A queued annotation write signals the renderer on a 250ms timer. The
// signal has no windows to reach in a pure-Node test, but the electron mock
// still has to export the name: the timer can fire after this file's tests
// are done, when vitest has already torn a partial mock down.
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: { getAllWindows: () => [] }
}))

let store: typeof import('../electron/main/store')

beforeEach(async () => {
  profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-bom-'))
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
  const file = path.join(store.dataDir(), name)
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(value), 'utf8')
  return file
}

describe('本地文献笔记的安全写入', () => {
  it('编辑一篇文献后，其他文献的笔记及正文中的 U+FEFF 仍在磁盘上', () => {
    const old = { first: '第一段\uFEFF第二段', second: '旧笔记' }
    const file = seed('notes.json', old)
    store.setNote('second', '新笔记')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...old, second: '新笔记' })
  })

  it('新增、修改和清空都基于磁盘最新版本，只改目标文献', () => {
    expect(store.loadNotes()).toEqual({})
    store.setNote('a', ' 甲 ')
    const file = path.join(store.dataDir(), 'notes.json')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ a: '甲' })
    seed('notes.json', { a: '甲', other: '另一个写入者' })
    store.setNote('__proto__', '保留此键')
    store.setNote('a', '改')
    store.setNote('a', '  ')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ other: '另一个写入者', ['__proto__']: '保留此键' })
  })

  it.each(['', '{', '[]', 'null', '{"a":"仍可恢复","b":3}'])('损坏或结构异常的原文件逐字节保留：%j', (raw) => {
    const file = path.join(store.dataDir(), 'notes.json')
    fs.writeFileSync(file, raw)
    expect(() => store.loadNotes()).toThrow()
    expect(() => store.setNote('a', '')).toThrow()
    expect(fs.readFileSync(file)).toEqual(Buffer.from(raw))
  })

  it('JSON 字符串内有非法 UTF-8 时不写回替代字符', () => {
    const file = path.join(store.dataDir(), 'notes.json')
    const bytes = Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff]), Buffer.from('"}')])
    fs.writeFileSync(file, bytes)
    expect(() => store.setNote('b', '新')).toThrow()
    expect(fs.readFileSync(file)).toEqual(bytes)
  })

  it('磁盘读取失败不能作为首次运行；失败后原笔记仍可读取', () => {
    seed('notes.json', { a: '旧笔记' })
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('拒绝读取'), { code: 'EACCES' })
    })
    expect(() => store.setNote('b', '新')).toThrow('拒绝读取')
    expect(store.loadNotes()).toEqual({ a: '旧笔记' })
  })

  it.each(['同步', '队列'])('%s拒绝超限新增而非假报保存成功，仍允许修改和删除', async (mode) => {
    vi.resetModules()
    vi.doMock('../shared/readBudget', async (original) => ({
      ...await original<typeof import('../shared/readBudget')>(), MAX_LOCAL_NOTES_ROWS: 1
    }))
    try {
      const bounded = await import('../electron/main/store')
      const file = seed('notes.json', { first: 'original' })
      const before = fs.readFileSync(file)
      const save = async (id: string, text: string) => mode === '同步'
        ? bounded.setNote(id, text) : bounded.setNoteAsync(id, text)
      await expect(save('second', 'draft')).rejects.toThrow(/条数/)
      await expect(save('first', 'x'.repeat(1_000_000))).rejects.toThrow(/内容/)
      expect(fs.readFileSync(file)).toEqual(before)
      await save('first', 'changed')
      expect(bounded.loadNotes()).toEqual({ first: 'changed' })
      await save('first', '')
      await save('second', 'draft')
      expect(bounded.loadNotes()).toEqual({ second: 'draft' })
    } finally {
      vi.doUnmock('../shared/readBudget')
    }
  })

  it.each(['同步', '队列'])('%s写笔记按最终 UTF-8 字节数拒绝超限，等于预算可写且仅序列化一次', async (mode) => {
    const old = { other: '保留' }
    const value = '中文\n"引号"'
    const expected = JSON.stringify({ ...old, paper: value }, null, 1)
    const budget = Buffer.byteLength(expected)
    const over = JSON.stringify({ ...old, paper: value + 'x' }, null, 1)
    expect(Buffer.byteLength(over)).toBe(budget + 1)
    expect(over.length).toBeLessThan(budget)
    // 只缩小读写共用的预算，实际读、排队、序列化和替换都走产品代码。
    vi.resetModules()
    vi.doMock('../shared/readBudget', async (original) => ({
      ...await original<typeof import('../shared/readBudget')>(), MAX_LOCAL_TABLE_BYTES: budget
    }))
    try {
      const bounded = await import('../electron/main/store')
      const file = seed('notes.json', old)
      const bytes = fs.readFileSync(file)
      const stringify = vi.spyOn(JSON, 'stringify')
      const count = () => stringify.mock.calls.filter(([obj]) => obj?.other === old.other).length
      const save = async (text: string) => mode === '同步'
        ? bounded.setNote('paper', text) : bounded.setNoteAsync('paper', text)
      await expect(save(value + 'x')).rejects.toThrow(/notes\.json/)
      expect(count()).toBe(1)
      expect(fs.readFileSync(file)).toEqual(bytes)
      expect(fs.existsSync(file + '.tmp')).toBe(false)
      expect(await bounded.loadNotesAsync()).toEqual(old)

      await save(value)
      expect(count()).toBe(2)
      expect(fs.readFileSync(file, 'utf8')).toBe(expected)
      expect(bounded.loadNotes()).toEqual({ ...old, paper: value })
      if (mode === '队列') {
        await save(value)
        expect(count()).toBe(2)
      }
    } finally {
      vi.doUnmock('../shared/readBudget')
    }
  })

  it('拒绝整表或缺少正文的输入，不将其解释为删除', () => {
    seed('notes.json', { a: '原文' })
    expect(() => store.setNote({ a: '改' } as unknown as string, '')).toThrow()
    expect(() => store.setNote('a', undefined as unknown as string)).toThrow()
    expect(store.loadNotes()).toEqual({ a: '原文' })
  })
})

describe('带 UTF-8 BOM 的其他本地存储', () => {
  it('新增高亮不覆盖另一篇文献已有的离线高亮', () => {
    const old: Annotation = {
      id: 'mark-1', docId: 'paper-1', page: 1, type: 'highlight', color: '#ffff00',
      rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }], created: '2026-01-01', text: '原文'
    }
    const file = seed('annotations.json', [old])
    const added = { ...old, id: 'mark-2', docId: 'paper-2' }
    store.saveAnnotations([...store.loadAnnotations(), added])
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([old, added])
  })

  it('修改字号保留原 PDF 目录及其他设置', () => {
    const old = { pdfDir: path.join(profile.dir, 'papers'), fontSize: 16, theme: 'dark' }
    const file = seed('config.json', old)
    store.saveConfig({ ...store.loadConfig(), fontSize: 18 })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...old, fontSize: 18 })
  })

  it('文献库保留文献和同步水位，单纯读取不改写文件', () => {
    const lib = { docs: [{ id: 'paper-1' }], folders: [], syncedAt: '2026-01-01T00:00:00.000Z' }
    const file = seed('library.json', lib)
    const original = fs.readFileSync(file)
    expect(store.loadLibrary()).toEqual(lib)
    expect(fs.readFileSync(file)).toEqual(original)
  })

  it('阅读位置仍按原规则归一化', () => {
    seed('reading.json', { first: 4.9, second: -1 })
    expect(store.loadReading()).toEqual({ first: 4 })
  })
})

describe('损坏的本地表不能被写路径当成空值覆盖', () => {
  const corruptedAnnotations = ['', '{', '{}', 'null', '"x"', '3']
  const corruptedObjects = ['', '{', '[]', 'null', '"x"', '3']

  it.each(corruptedAnnotations)('annotations.json 损坏后读与写都失败，原文件逐字节保留：%j', (raw) => {
    const file = path.join(store.dataDir(), 'annotations.json')
    fs.writeFileSync(file, raw)
    expect(() => store.loadAnnotations()).toThrow()
    // annotations:save 传的是整表；删除一条标注同样会走这里。
    expect(() => store.saveAnnotations([])).toThrow()
    expect(fs.readFileSync(file)).toEqual(Buffer.from(raw))
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('annotations.json 含非法 UTF-8 时不写回替代字符', () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    const bytes = Buffer.concat([Buffer.from('[{"text":"'), Buffer.from([0xff]), Buffer.from('"}]')])
    fs.writeFileSync(file, bytes)
    expect(() => store.saveAnnotations([])).toThrow()
    expect(fs.readFileSync(file)).toEqual(bytes)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it.each(corruptedObjects)('reading.json 损坏后读与写都失败，原文件逐字节保留：%j', (raw) => {
    const file = path.join(store.dataDir(), 'reading.json')
    fs.writeFileSync(file, raw)
    expect(() => store.loadReading()).toThrow()
    // reading:set 会先 loadReading() 再合并再整表写回。
    expect(() => store.saveReading({ first: 3 })).toThrow()
    expect(fs.readFileSync(file)).toEqual(Buffer.from(raw))
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('reading.json 含非法 UTF-8 时不写回替代字符', () => {
    const file = path.join(store.dataDir(), 'reading.json')
    const bytes = Buffer.concat([Buffer.from('{"a":'), Buffer.from([0xff]), Buffer.from('}')])
    fs.writeFileSync(file, bytes)
    expect(() => store.saveReading({ a: 1 })).toThrow()
    expect(fs.readFileSync(file)).toEqual(bytes)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it.each(corruptedObjects)('config.json 损坏后 loadConfig 仍宽容，saveConfig 拒绝覆盖：%j', (raw) => {
    const file = path.join(store.dataDir(), 'config.json')
    fs.writeFileSync(file, raw)
    expect(store.loadConfig()).toMatchObject({ pdfDir: store.DEFAULT_PDF_DIR, fontSize: 15 })
    expect(() => store.saveConfig({ ...store.loadConfig(), fontSize: 18 })).toThrow()
    expect(fs.readFileSync(file)).toEqual(Buffer.from(raw))
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('config.json 含非法 UTF-8 时写回路径也拒绝', () => {
    const file = path.join(store.dataDir(), 'config.json')
    const bytes = Buffer.concat([Buffer.from('{"pdfDir":"'), Buffer.from([0xff]), Buffer.from('"}')])
    fs.writeFileSync(file, bytes)
    expect(() => store.saveConfig({ ...store.loadConfig(), fontSize: 18 })).toThrow()
    expect(fs.readFileSync(file)).toEqual(bytes)
  })

  it('字段类型错误的合法 config 仍按宽容读取的语义写回', () => {
    const file = seed('config.json', { pdfDir: 123, fontSize: 'big', theme: 'dark' })
    store.saveConfig({ ...store.loadConfig(), fontSize: 18 })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      pdfDir: store.DEFAULT_PDF_DIR, fontSize: 18, theme: 'dark'
    })
  })

  it('磁盘读取失败不能当作空表覆盖', () => {
    const file = seed('annotations.json', [{ id: 'mark-1', docId: 'paper-1' }])
    const original = fs.readFileSync(file)
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('拒绝读取'), { code: 'EACCES' })
    })
    expect(() => store.saveAnnotations([])).toThrow('拒绝读取')
    expect(fs.readFileSync(file)).toEqual(original)
  })
})

describe('标注表读取按文件戳复用解析结果', () => {
  const mark = (id: string) => ({
    id,
    docId: 'd1',
    page: 1,
    type: 'highlight',
    color: '#8ed6f5',
    rects: [{ x: 0, y: 0, w: 1, h: 1 }],
    created: '2026-01-01',
    pos: [{ page: 1, x: 0, y: 0, w: 1, h: 1 }]
  })

  it('重复读取只解析一次，返回行是副本，写入后立刻失效', () => {
    const file = seed('annotations.json', [mark('keep')])
    const spy = vi.spyOn(fs, 'readFileSync')
    const reads = () => spy.mock.calls.filter((c) => String(c[0]) === file).length

    const first = store.loadAnnotations()
    expect(store.loadAnnotations()).toEqual(first)
    expect(reads()).toBe(1)

    // 调用方改了没保存的行，不能污染下一次读取。
    first[0]!.rects.push({ x: 9, y: 9, w: 9, h: 9 })
    expect(store.loadAnnotations()[0]!.rects).toHaveLength(1)

    store.saveAnnotations([mark('next')] as Annotation[])
    expect(store.loadAnnotations()[0]!.id).toBe('next')
  })

  it('外部写入改了文件戳后，下一次读取看到新内容', () => {
    const file = seed('annotations.json', [mark('old')])
    expect(store.loadAnnotations()[0]!.id).toBe('old')
    fs.writeFileSync(file, JSON.stringify([mark('new'), mark('extra')]), 'utf8')
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['new', 'extra'])
  })

  it('异步标注写用独立临时名，落盘后读缓存立刻失效', async () => {
    const file = seed('annotations.json', [mark('old')])
    expect(store.loadAnnotations()[0]!.id).toBe('old')
    const p = store.saveAnnotationsAsync([mark('next')] as Annotation[])
    expect(p).toBeInstanceOf(Promise)
    await p
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['next'])
    expect(fs.existsSync(file + '.queue.tmp')).toBe(false)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('异步标注写也守住畸形表，拒绝时原文件逐字节不变', async () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    const raw = '[{"id":"keep"},null]'
    fs.writeFileSync(file, raw)
    await expect(store.saveAnnotationsAsync([mark('next')] as Annotation[]))
      .rejects.toThrow('含无效标注行')
    expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  })
})

describe('标注表的读改写都在同一条链上', () => {
  const mark = (id: string): Annotation => ({ id, docId: 'd1', page: 1, type: 'highlight', color: '#8ed6f5', rects: [], created: 'now' })

  it('并发的链头变换不会互相抹掉刚写入的标注', async () => {
    const file = seed('annotations.json', [mark('base')])
    const writes = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      store.queueAnnotationsTransform((current) => [...current, mark(id)])
    )
    await Promise.all(writes)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((a: Annotation) => a.id))
      .toEqual(['base', 'a', 'b', 'c', 'd', 'e'])
    expect(store.loadAnnotations().map((a) => a.id))
      .toEqual(['base', 'a', 'b', 'c', 'd', 'e'])
    expect(fs.existsSync(file + '.queue.tmp')).toBe(false)
  })

  it('渲染端的整表写与启动期的变换按入链顺序落盘', async () => {
    const file = seed('annotations.json', [mark('base')])
    // A whole-table overwrite that joined the chain first cannot land after
    // a transform that read the fresh file, nor vice versa.
    const overwrite = store.saveAnnotationsAsync([mark('renderer')])
    const transform = store.queueAnnotationsTransform((current) => [...current, mark('startup')])
    await Promise.all([overwrite, transform])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).map((a: Annotation) => a.id))
      .toEqual(['renderer', 'startup'])
  })

  it('链头读到畸形表时拒绝覆盖，原文件逐字节不变，后续写仍可用', async () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    const raw = '[{"id":"keep"},null]'
    fs.writeFileSync(file, raw)
    await expect(store.queueAnnotationsTransform((current) => [...current, mark('next')]))
      .rejects.toThrow('含无效标注行')
    expect(fs.readFileSync(file, 'utf8')).toBe(raw)
    fs.writeFileSync(file, JSON.stringify([{ id: 'keep' }]))
    await store.queueAnnotationsTransform((current) => [...current, mark('later')])
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['keep', 'later'])
  })

  it('变换拿到的是行副本，改坏它不会污染读缓存', async () => {
    seed('annotations.json', [mark('base')])
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['base'])
    await store.queueAnnotationsTransform((current) => {
      current[0]!.id = 'tampered'
      expect(store.loadAnnotations()[0]!.id).toBe('base')
      return [mark('written')]
    })
    expect(store.loadAnnotations().map((a) => a.id)).toEqual(['written'])
  })
})

describe('宽容的读取器不能让整表覆盖删掉畸形行', () => {
  it('annotations.json 含非对象行时读取仍宽容，但保存拒绝覆盖', () => {
    const file = path.join(store.dataDir(), 'annotations.json')
    const raw = '[{"id":"keep","docId":"d1"},null,3,"junk"]'
    fs.writeFileSync(file, raw)
    expect(store.loadAnnotations()).toEqual([{ id: 'keep', docId: 'd1' }])
    expect(() => store.saveAnnotations([{ id: 'new' } as Annotation])).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe(raw)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('reading.json 含无效页码时读取仍归一化，但保存拒绝覆盖', () => {
    const file = path.join(store.dataDir(), 'reading.json')
    const raw = '{"a":4.9,"b":-1,"c":"oops"}'
    fs.writeFileSync(file, raw)
    expect(store.loadReading()).toEqual({ a: 4 })
    expect(() => store.saveReading({ a: 4 })).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe(raw)
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('合法表仍按原规则整表写回', () => {
    seed('annotations.json', [{ id: 'keep' }])
    expect(() => store.saveAnnotations([{ id: 'next' } as Annotation])).not.toThrow()
    expect(store.loadAnnotations()).toEqual([{ id: 'next' }])
    seed('reading.json', { a: 2 })
    expect(() => store.saveReading({ a: 7 })).not.toThrow()
    expect(store.loadReading()).toEqual({ a: 7 })
  })
})
