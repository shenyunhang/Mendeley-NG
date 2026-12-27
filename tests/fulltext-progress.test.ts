import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Doc, FtStatus } from '../shared/types'

vi.mock('electron', () => ({ app: { getAppPath: () => '' } }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({ items: [{ str: '合成 Corpus' }] }),
      cleanup() {}
    }),
    destroy: async () => {}
  }) })
}))

let dir: string

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('构建进度使用本次队列的 PDF 总数，不重复遍历无附件文献', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  fs.writeFileSync(local[0]!.localPdf, 'fixture')
  let visits = 0
  const remote: Doc[] = Array.from({ length: 5000 }, (_, i) => ({
    id: `remote${i}`,
    get localPdf() { visits++; return undefined }
  }))

  // 固定为单通道；每次推送后推进逻辑时钟，不依赖磁盘速度或真实定时器。
  vi.spyOn(os, 'cpus').mockReturnValue([])
  let now = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const statuses: FtStatus[] = []
  const duringBuild: number[] = []
  const finished = await ft.ftBuild([...remote, ...local], (status) => {
    if (status.building) duringBuild.push(visits)
    statuses.push(status)
    expect(status).toEqual(ft.ftStatus(local))
    expect(ft.ftStatus([]).total).toBe(0)
    now += 300
  })

  expect(statuses).toHaveLength(9)
  expect(statuses[0]).toMatchObject({ building: true, total: 8, done: 0, indexed: 0, bytes: 0, current: '0.pdf' })
  expect(finished).toEqual(statuses[8])
  expect(finished).toMatchObject({
    building: false, total: 8, done: 8, indexed: 1, bytes: Buffer.byteLength('合成 corpus '), current: '',
    skipped: local.slice(1).map((d) => ({ name: path.basename(d.localPdf), why: '文件不在原处' }))
  })
  expect(await ft.ftSearchAsync('corpus')).toEqual([{
    docId: 'd0', page: 1, snippet: '合成 corpus', matchOffset: 3, matchLength: 6
  }])
  expect(duringBuild).toEqual(Array(8).fill(remote.length))
})

it('进度回调抛错也不会中止建索引，已读的文献仍落盘可搜', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 3 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')
  let thrown = 0
  const finished = await ft.ftBuild(local, () => {
    thrown++
    throw new Error('window closed mid-build')
  })

  expect(thrown).toBeGreaterThan(0)
  expect(finished.building).toBe(false)
  expect(finished.indexed).toBe(3)
  expect(finished.bytes).toBeGreaterThan(0)
  expect(await ft.ftSearchAsync('corpus')).toHaveLength(3)
})

it('增量追加按批次读取一批新文献，偏移仍连续且每篇都能搜到', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, localPdf: path.join(dir, `a${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')

  const added = await ft.ftAdd(local, local.map((d) => d.id))
  expect(added).toBe(9)
  expect(ft.ftStatus(local).indexed).toBe(9)
  const hits = await ft.ftSearchAsync('corpus')
  expect(hits).toHaveLength(9)
  expect(new Set(hits.map((h) => h.docId))).toEqual(new Set(local.map((d) => d.id)))

  // Appending in queue order is what keeps docAt's binary search honest.
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'fulltext.json'), 'utf8')) as {
    entries: Record<string, { start: number; len: number }>
  }
  const rows = Object.values(meta.entries).sort((a, b) => a.start - b.start)
  let at = 0
  for (const e of rows) {
    expect(e.start).toBe(at)
    at += e.len
  }
  expect(at).toBeGreaterThan(0)
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/fulltext.ts'), 'utf8')
  const append = src.slice(src.indexOf('export async function ftAdd'))
  expect(append).toContain('const width = lanes()')
  expect(append).toContain('await Promise.all(')
  expect(append).toContain('setImmediate(r)')
})

it('缓存命中的快速重跑不按篇数重写偏移表', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')
  vi.spyOn(os, 'cpus').mockReturnValue([])
  await ft.ftBuild(local, () => {})

  // 固定时钟小于 checkpoint 间隔：整轮只有 finally 的一次写盘。偏移表
  // 走的是按目标文件串行化的异步原子写，所以计数落在 fsp.writeFile 上。
  vi.spyOn(Date, 'now').mockReturnValue(1000)
  const writes = vi.spyOn(fsp, 'writeFile')
  const finished = await ft.ftBuild(local, () => {})
  const metaWrites = writes.mock.calls.filter((c) => String(c[0]).endsWith('fulltext.json.tmp'))

  expect(finished.indexed).toBe(8)
  expect(metaWrites).toHaveLength(1)
  expect(finished.bytes).toBeGreaterThan(0)
  expect(finished).toEqual(ft.ftStatus(local))
})

it('冷启动的状态与检索都不在主线程解析偏移表或读整份语料', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const body = '合成 corpus for the cold start '
  fs.writeFileSync(path.join(dir, 'fulltext.dat'), body, 'utf8')
  fs.writeFileSync(path.join(dir, 'fulltext.json'), JSON.stringify({
    version: 2,
    pages: ft.fullTextPages(),
    bytes: Buffer.byteLength(body, 'utf8'),
    entries: { d0: { start: 0, len: body.length, bounds: [], mtime: 1, size: 1, file: 'd0.pdf' } }
  }), 'utf8')

  const reads = vi.spyOn(fs, 'readFileSync')
  const status = await ft.ftStatusAsync([])
  const hits = await ft.ftSearchAsync('corpus')
  const syncIndexReads = reads.mock.calls.filter((c) =>
    String(c[0]).endsWith('fulltext.json') || String(c[0]).endsWith('fulltext.dat')
  )

  expect(syncIndexReads).toHaveLength(0)
  expect(status.indexed).toBe(1)
  expect(status).toEqual(ft.ftStatus([]))
  expect(hits.map((h) => h.docId)).toEqual(['d0'])
})

it('偏移表落盘失败不会丢掉整轮索引', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  // A directory at the fixed temp name makes every atomic write fail: a full
  // disk must not turn a six-minute build into an exception and a lost table.
  fs.mkdirSync(path.join(dir, 'fulltext.json.tmp'))
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const local = Array.from({ length: 3 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')

  const finished = await ft.ftBuild(local, () => {})

  expect(finished.indexed).toBe(3)
  expect(finished.building).toBe(false)
  expect((await ft.ftSearchAsync('corpus')).map((h) => h.docId)).toEqual(['d0', 'd1', 'd2'])
  expect(errors.mock.calls.some((c) => String(c[0]).includes('cannot save the offset table'))).toBe(true)
  // The run released the file even though its last write failed: another
  // paper can still be appended and found in the same session.
  const late = { id: 'late', localPdf: path.join(dir, 'late.pdf') }
  fs.writeFileSync(late.localPdf, 'fixture')
  expect(await ft.ftAdd([late], ['late'])).toBe(1)
  expect((await ft.ftSearchAsync('corpus')).map((h) => h.docId)).toEqual(['d0', 'd1', 'd2', 'late'])
})

it('建索引途中清空不会与最后一次异步落盘抢同一个临时文件', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-progress-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 6 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')

  const running = ft.ftBuild(local, () => {})
  // The run owns the offset table. The clear must wait for its last queued
  // write, then truncate the corpus and write an empty table of its own.
  ft.ftClear()
  const finished = await running

  expect(finished.indexed).toBe(0)
  expect(ft.ftStatus([]).indexed).toBe(0)
  expect(fs.readFileSync(path.join(dir, 'fulltext.dat'), 'utf8')).toBe('')
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'fulltext.json'), 'utf8')) as {
    bytes: number
    entries: Record<string, unknown>
  }
  expect(meta.bytes).toBe(0)
  expect(Object.keys(meta.entries)).toHaveLength(0)
  expect(fs.existsSync(path.join(dir, 'fulltext.json.tmp'))).toBe(false)
  // The clear has to wait for real libuv writes. Under a loaded full-suite
  // run that wait can exceed Vitest's 5s default without anything hanging.
}, 20_000)

it('偏移表的读写两端都走异步门', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/fulltext.ts'), 'utf8')
  expect(src).toContain('await queueJsonWrite(metaFile(), owned)')
  expect(src).toContain('await saveMeta(fresh)')
  expect(src).toContain('await saveMeta(m)')
  expect(src).toContain('clearedWhileBuilding = await applyDeferred()')
  expect(src).toContain('export async function ftStatusAsync')
  expect(src).toContain('await Promise.all([textAsync(), loadMetaAsync()])')
  expect(fs.readFileSync(path.join(process.cwd(), 'electron/main/ipc/files.ts'), 'utf8'))
    .toContain("ipcMain.handle('ft:status', async () => ftStatusAsync(await ftDocsAsync()))")
})

it('建索引前的文件检查也走异步门', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/fulltext.ts'), 'utf8')
  expect(src).not.toContain('fs.statSync(d.localPdf')
  expect((src.match(/await fsp\.stat\(d\.localPdf as string\)/g) ?? [])).toHaveLength(2)
  // The two loops no longer own their filter: both hand the stats to the
  // shared rule, which answers the work, the disappeared files and the
  // already-indexed ones in one pass.
  expect((src.match(/pickIndexBatch\(/g) ?? [])).toHaveLength(2)
  expect(src).not.toContain('for (const { d, st } of stats)')
})

it('正文语料的打开、写入、截断与关闭都不再占用主线程', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/fulltext.ts'), 'utf8')
  for (const call of ['fs.openSync(', 'fs.writeSync(', 'fs.closeSync(', 'fs.ftruncateSync(', 'fs.statSync(dataFile(', 'fs.existsSync(dataFile(']) {
    expect(src, call).not.toContain(call)
  }
  expect((src.match(/await fsp\.open\(dataFile\(\)/g) ?? [])).toHaveLength(3)
  expect((src.match(/await out\.truncate\(/g) ?? [])).toHaveLength(2)
  expect((src.match(/await out\.close\(\)/g) ?? [])).toHaveLength(2)
  expect(src).toContain('await out.write(buf, 0, buf.length, anchor.byteAt)')
  expect((src.match(/await appendEntry\(handle/g) ?? [])).toHaveLength(2)
  expect((src.match(/await fsp\.stat\(dataFile\(\)\)\.catch\(\(\) => null\)/g) ?? [])).toHaveLength(2)
})

it('异步句柄写入后追加与搜索仍按原顺序对得上', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-handle-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 5 }, (_, i) => ({ id: `d${i}`, localPdf: path.join(dir, `${i}.pdf`) }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')
  const finished = await ft.ftBuild(local.slice(0, 3), () => {})
  expect(finished.indexed).toBe(3)
  expect((await ft.ftSearchAsync('corpus')).map((h) => h.docId)).toEqual(['d0', 'd1', 'd2'])
  // An r+ reopen has to truncate at the byte anchor, not append behind it.
  expect(await ft.ftAdd(local.slice(3), ['d3', 'd4'])).toBe(2)
  expect((await ft.ftSearchAsync('corpus')).map((h) => h.docId)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4'])
})

it('后台追加在冷启动经 libuv 读偏移表，不占用主线程', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-cold-add-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 3 }, (_, i) => ({
    id: `cold${i}`,
    localPdf: path.join(dir, `cold${i}.pdf`)
  }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')
  // An index from a previous session, with a cold in-process table. This is
  // the exact shape `warmFullTextMeta()` handles for the IPC commands; an
  // import reaches ftAdd from the background, with no such door in front.
  fs.writeFileSync(path.join(dir, 'fulltext.json'), JSON.stringify({
    version: 2, pages: 0, bytes: 0, entries: {}
  }))
  const syncReads = vi.spyOn(fs, 'readFileSync')
  const asyncReads = vi.spyOn(fsp, 'readFile')
  const isMeta = (c: unknown[]) => String(c[0]).endsWith('fulltext.json')
  expect(await ft.ftAdd(local, local.map((d) => d.id))).toBe(3)
  expect(asyncReads.mock.calls.filter(isMeta)).toHaveLength(1)
  expect(syncReads.mock.calls.filter(isMeta)).toHaveLength(0)
  expect(await ft.ftSearchAsync('corpus')).toHaveLength(3)
})

it('追加用集合判成员，全库 ids 不再逐篇线性查找', async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-add-set-'))
  vi.resetModules()
  const ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  const local = Array.from({ length: 4 }, (_, i) => ({
    id: `s${i}`,
    localPdf: path.join(dir, `s${i}.pdf`)
  }))
  for (const d of local) fs.writeFileSync(d.localPdf, 'fixture')
  // A production caller hands the ids of the whole library, duplicated here
  // to prove membership is by identity and not by occurrence count.
  const noise = Array.from({ length: 6000 }, (_, i) => `elsewhere${i}`)
  const ids = [...noise, ...local.map((d) => d.id), ...noise]
  expect(await ft.ftAdd(local, ids)).toBe(4)
  expect(await ft.ftAdd(local, ids)).toBe(0)
  expect(ft.ftStatus(local).indexed).toBe(4)

  const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/fulltext.ts'), 'utf8')
  const append = src.slice(src.indexOf('export async function ftAdd'))
  expect(append).toContain('const wanted = new Set(ids)')
  expect(append).toContain('wanted.has(d.id)')
  expect(append).toContain('pendingIds.has(d.id)')
  expect(append).not.toContain('new Set(pending.map((p) => p.id))')
  expect(append).not.toContain('ids.includes(d.id)')
  expect(append).toContain('await loadMetaAsync()')
})
