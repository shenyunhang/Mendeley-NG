import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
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
  expect(await ft.ftSearchAsync('corpus')).toEqual([{ docId: 'd0', page: 1, snippet: '合成 corpus' }])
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

  // 固定时钟小于 checkpoint 间隔：整轮只有 finally 的一次写盘。
  vi.spyOn(Date, 'now').mockReturnValue(1000)
  const renames = vi.spyOn(fs, 'renameSync')
  const finished = await ft.ftBuild(local, () => {})
  const metaWrites = renames.mock.calls.filter((c) => String(c[0]).endsWith('fulltext.json.tmp'))

  expect(finished.indexed).toBe(8)
  expect(metaWrites).toHaveLength(1)
  expect(finished.bytes).toBeGreaterThan(0)
  expect(finished).toEqual(ft.ftStatus(local))
})
