import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Doc, Library, SyncStatus } from '../shared/types'

const input = vi.hoisted(() => ({
  dir: '',
  status: vi.fn<(s: SyncStatus) => void>(),
  documents: vi.fn<(progress: (n: number) => void, since?: string) => Promise<Doc[]>>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => input.dir }, BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../electron/main/window', () => ({ status: input.status }))
vi.mock('../electron/main/mendeley', () => ({
  findToken: () => ({ path: 'unused', tok: {} }),
  Mendeley: class {
    allFolders = async () => [{ id: 'folder', name: '原名' }]
    listTrash = async () => [{ id: 'restored' }, { id: 'gone' }]
    allDocuments = input.documents
    fileDocumentIds = async () => new Set(['paper'])
  }
}))

let store: typeof import('../electron/main/store')
let sync: typeof import('../electron/main/library').sync
let file: string
const syncedAt = '2024-05-01T12:00:00.000Z'
const original: Library = {
  docs: [{ id: 'paper', title: '旧标题', folder_uuids: ['folder'] }, { id: 'gone' }],
  folders: [{ id: 'folder', name: '原名' }], syncedAt
}

beforeEach(async () => {
  vi.resetModules()
  input.status.mockReset()
  input.documents.mockReset()
  input.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-sync-'))
  vi.spyOn(os, 'homedir').mockReturnValue(input.dir)
  vi.stubEnv('LOCALAPPDATA', input.dir)
  store = await import('../electron/main/store')
  sync = (await import('../electron/main/library')).sync
  store.saveConfig({ pdfDir: input.dir, fontSize: 15 })
  file = path.join(store.dataDir(), 'library.json')
  fs.writeFileSync(file, JSON.stringify(original))
})

afterEach(() => {
  store.disposeAnnotationNotify()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(input.dir, { recursive: true, force: true, maxRetries: 3 })
})

function gate() {
  let open!: () => void
  const ready = new Promise<void>((resolve) => { open = resolve })
  return { ready, open }
}

it('队列头合并文献与文件夹改动，过滤过期回收站记录，返回值和落盘一致', async () => {
  const cloud = Object.freeze({ id: 'paper', title: '云端标题' })
  const baseline = store.loadLibrarySnapshot()
  input.documents.mockImplementationOnce(async (progress) => {
    progress(1)
    await store.queueLibraryWrite((lib, draft) => {
      draft.replaceDoc('paper', (row) => ({ ...row, starred: true }))
      draft.addDoc({ id: 'restored' })
      lib.folders = [{ id: 'folder', name: '本地改名' }]
    })
    return [cloud]
  })
  const answer = await sync(false)
  expect(input.documents.mock.calls[0]?.[1]).toBe('2024-05-01T11:59:00.000Z')
  expect(baseline).toEqual(original)
  expect(answer).toEqual({
    docs: [
      { ...cloud, starred: true, file_attached: true, folder_uuids: ['folder'] },
      { id: 'restored' }
    ],
    folders: [{ id: 'folder', name: '本地改名' }], trashedIds: ['gone']
  })
  const disk = JSON.parse(fs.readFileSync(file, 'utf8')) as Library
  expect(disk).toEqual({ docs: answer.docs, folders: answer.folders, syncedAt: expect.any(String) })
  expect(store.currentLibrarySnapshot()).toEqual(disk)
  expect(input.status).toHaveBeenLastCalledWith(expect.objectContaining({
    phase: 'done', done: 2, summary: expect.objectContaining({ changed: 1, docs: 2, folders: 1, trash: 1 })
  }))
})

it('改名失败不发完成通知、不推进库水位，重试沿用原增量窗口', async () => {
  input.documents.mockResolvedValue([])
  vi.spyOn(fsp, 'rename').mockRejectedValueOnce(new Error('EBUSY'))
  await expect(sync(false)).rejects.toThrow('EBUSY')
  expect(input.status.mock.calls.map(([s]) => s.phase)).toEqual(['folders', 'documents', 'documents'])
  expect(fs.existsSync(file + '.tmp')).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(original))
  expect(store.currentLibrarySnapshot()).toEqual(original)
  const answer = await sync(false)
  expect(answer.docs.map((d) => d.id)).toEqual(['paper'])
  expect(input.documents.mock.calls.map(([, since]) => since)).toEqual(Array(2).fill('2024-05-01T11:59:00.000Z'))
  expect(input.status.mock.calls.at(-1)?.[0].phase).toBe('done')
})

it('同批失败只回滚自己的编辑，任何本地变换都不能改写同步水位', async () => {
  const rename = vi.spyOn(fsp, 'rename')
  const edits = await Promise.allSettled([
    store.queueLibraryWrite((lib, draft) => {
      lib.syncedAt = '2099-01-01T00:00:00.000Z'
      draft.addDoc({ id: 'first' })
    }),
    store.queueLibraryWrite((lib, draft) => {
      draft.removeDoc('first')
      lib.folders = []
      lib.syncedAt = 'invalid'
      throw new Error('撤销此项')
    }),
    store.queueLibraryWrite((lib, draft) => {
      expect(lib.syncedAt).toBe(syncedAt)
      draft.replaceDoc('first', (row) => ({ ...row, title: '保留' }))
    })
  ])
  expect(edits.map((e) => e.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  expect(edits[1]).toMatchObject({ reason: new Error('撤销此项') })
  expect(rename).toHaveBeenCalledTimes(1)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
    ...original, docs: [...original.docs, { id: 'first', title: '保留' }]
  })
})

it('旧冷读延迟失败不能清掉刚写回的库快照和索引', async () => {
  const reading = gate()
  const resume = gate()
  vi.spyOn(fsp, 'readFile').mockImplementationOnce(async () => {
    reading.open()
    await resume.ready
    throw new Error('EIO')
  })
  const late = store.loadLibrarySnapshotAsync()
  await reading.ready
  await store.queueLibraryWrite((_lib, draft) => { draft.addDoc({ id: 'new' }) })
  const committed = store.currentLibrarySnapshot()!
  resume.open()
  expect(await late).toBeNull()
  expect(store.currentLibrarySnapshot()).toBe(committed)
  expect(store.libraryDocById('new')).toBe(committed.docs.at(-1))
})

it('外部写坏库结构后，两个读口均不保留上一版的索引', async () => {
  expect(store.libraryDocById('paper')).toBeDefined()
  fs.writeFileSync(file, '{"docs":[],"folders":null}')
  await expect(store.readLibraryForUpdateAsync()).rejects.toThrow('library.json')
  expect(store.currentLibrarySnapshot()).toBeNull()
  expect(store.libraryDocById('paper')).toBeNull()
  expect(() => store.readLibraryForUpdate()).toThrow('library.json')
})

it('队列写入 remoteId 后即使文件戳相同，在途读与新请求也共享最新结果', async () => {
  const marks = path.join(store.dataDir(), 'annotations.json')
  const old = [{ id: 'local', docId: 'paper' }]
  const fresh = [{ ...old[0], remoteId: 'remote' }]
  fs.writeFileSync(marks, JSON.stringify(old))
  const stamp = fs.statSync(marks, { bigint: true })
  vi.spyOn(fsp, 'stat').mockResolvedValue(stamp)
  const reading = gate()
  const resume = gate()
  const read = vi.spyOn(fsp, 'readFile').mockImplementationOnce(async () => {
    const bytes = fs.readFileSync(marks)
    reading.open()
    await resume.ready
    return bytes
  })
  const late = store.readAnnotationRowsAsync()
  await reading.ready
  await store.queueAnnotationsTransform((rows) => rows.map((a) => ({ ...a, remoteId: 'remote' })))
  const next = store.readAnnotationRowsAsync()
  resume.open()
  const [retried, latest] = await Promise.all([late, next])
  expect(retried).toEqual(fresh)
  expect(retried).toBe(latest)
  expect(await store.readAnnotationRowsByDocAsync('paper')).toEqual(fresh)
  expect(read.mock.calls.filter(([name]) => name === marks)).toHaveLength(3)
})

it('按篇冷读晚于新快照返回时，使用最新索引且不污染缓存', async () => {
  const marks = path.join(store.dataDir(), 'annotations.json')
  const old = [{ id: 'old', docId: 'paper' }]
  const fresh = [{ ...old[0], remoteId: 'remote' }, { id: 'other', docId: 'another' }]
  fs.writeFileSync(marks, JSON.stringify(old))
  const reading = gate()
  const resume = gate()
  vi.spyOn(fsp, 'readFile').mockImplementationOnce(async () => {
    const bytes = fs.readFileSync(marks)
    reading.open()
    await resume.ready
    return bytes
  })
  const late = store.readAnnotationRowsByDocAsync('paper')
  await reading.ready
  fs.writeFileSync(marks, JSON.stringify(fresh))
  const latest = await store.readAnnotationRowsAsync()
  resume.open()
  const scoped = await late
  expect(scoped).toEqual([fresh[0]])
  expect(scoped[0]).toBe(latest[0])
  expect(latest).toEqual(fresh)
  expect(store.readAnnotationRows()).toBe(latest)
  expect(store.annotationRowsByDoc('paper')[0]).toBe(latest[0])
})

it('没有后续读请求时，按篇读也会重读文件戳变化后的 remoteId', async () => {
  const marks = path.join(store.dataDir(), 'annotations.json')
  const row = { id: 'local', docId: 'paper' }
  const fresh = [{ ...row, remoteId: 'remote' }]
  fs.writeFileSync(marks, JSON.stringify([row]))
  const read = vi.spyOn(fsp, 'readFile').mockImplementationOnce(async () => {
    const bytes = fs.readFileSync(marks)
    fs.writeFileSync(marks, JSON.stringify(fresh))
    return bytes
  })
  expect(await store.readAnnotationRowsByDocAsync('paper')).toEqual(fresh)
  expect(await store.readAnnotationRowsAsync()).toEqual(fresh)
  expect(read).toHaveBeenCalledTimes(2)
})

it('标注连续三次在读取期间变化时拒绝旧结果，下一次请求仍可正常读取', async () => {
  const marks = path.join(store.dataDir(), 'annotations.json')
  const row = { id: 'local', docId: 'paper' }
  fs.writeFileSync(marks, JSON.stringify([row]))
  let reads = 0
  vi.spyOn(fsp, 'readFile').mockImplementation(async () => {
    const bytes = fs.readFileSync(marks)
    if (++reads <= 3) fs.writeFileSync(marks, JSON.stringify([{ ...row, remoteId: 'r'.repeat(reads) }]))
    return bytes
  })
  await expect(store.readAnnotationRowsAsync()).rejects.toThrow('annotations.json 在读取期间持续变化')
  expect(reads).toBe(3)
  expect(await store.readAnnotationRowsByDocAsync('paper')).toEqual([{ ...row, remoteId: 'rrr' }])
  expect(reads).toBe(4)
})
