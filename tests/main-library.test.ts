import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergeDocFields } from '../shared/libraryReconcile'
import { MAX_EXPORT_PATH_LENGTH } from '../shared/ipcInputCaps'

/**
 * Behaviour cover for the cloud pull, not for the pure merge rules it calls.
 *
 * reconcileSyncWrite and createSyncQueue have their own unit tests; what was
 * untested is whether the pull actually feeds them the right snapshots, asks
 * the cloud trash on every run, keeps a folder membership the API left blank,
 * re-reads the config before writing the watermark, and serialises two pulls.
 * Every stub is on the input side: the client, the JSON cache, the window
 * status channel and the PDF matcher. The real merge rules run unchanged.
 */
type Doc = {
  id: string
  title?: string
  folder_uuids?: string[]
  localPdf?: string
  file_attached?: boolean
  starred?: boolean
}
type Library = { docs: Doc[]; folders: { id: string }[]; syncedAt?: string }

const stub = vi.hoisted(() => {
  const state: {
    library: Library | null
    config: Record<string, unknown>
    folders: { id: string }[]
    trash: { id: string }[]
    changed: Doc[]
    withFiles: string[]
    sinceCalls: (string | undefined)[]
    statuses: unknown[]
    savedLibraries: { docs: Doc[]; folders: { id: string }[] }[]
    savedConfigs: Record<string, unknown>[]
    attachCalls: number
    fail: string | null
    configFail: string | null
    calls: string[]
    onPull: (() => void) | null
  } = {
    library: null,
    config: {},
    folders: [],
    trash: [],
    changed: [],
    withFiles: [],
    sinceCalls: [],
    statuses: [],
    savedLibraries: [],
    savedConfigs: [],
    attachCalls: 0,
    fail: null,
    configFail: null,
    calls: [],
    onPull: null
  }
  const client = {
    allFolders: async () => state.folders,
    listTrash: async () => state.trash,
    allDocuments: async (_onPage: (n: number) => void, since?: string) => {
      state.sinceCalls.push(since)
      state.onPull?.()
      if (state.fail) throw new Error(state.fail)
      return state.changed
    },
    fileDocumentIds: async () => new Set(state.withFiles),
    listAnnotations: async () => [],
    fileHash: async () => null,
    createAnnotation: async () => ({ id: 'remote' })
  }
  return { state, client }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/mendeley-ng-library-test', getVersion: () => '0.0.0' },
  ipcMain: { handle: () => {} },
  BrowserWindow: class {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) }
}))

vi.mock('../electron/main/mendeley', () => ({
  findToken: () => ({ path: '/tmp/token.json', tok: { access_token: 'x' } }),
  // A constructor may return another object; that keeps the real ensureClient
  // path while answering every cloud call from the stub above.
  Mendeley: class {
    constructor() {
      return stub.client as never
    }
  }
}))

vi.mock('../electron/main/store', () => ({
  DEFAULT_PDF_DIR: '/tmp/mendeley-ng-default-pdfs',
  loadLibrary: () => stub.state.library,
  readLibraryForUpdateAsync: async () => stub.state.library,
  // The real writer runs the reconcile at the head of the queue against a
  // fresh snapshot; the stub does the same so the pull's answer is the one
  // that "landed on disk".
  saveLibraryFromSync: async (
    reconcile: (current: Library) => {
      docs: Doc[]
      folders: { id: string }[]
      trashedIds: string[]
      syncedAt: string
    }
  ) => {
    const now = stub.state.library ?? { docs: [], folders: [], syncedAt: new Date(0).toISOString() }
    const answer = reconcile({
      docs: [...now.docs],
      folders: [...now.folders],
      syncedAt: now.syncedAt ?? new Date(0).toISOString()
    })
    stub.state.calls.push('library')
    stub.state.savedLibraries.push({ docs: answer.docs, folders: answer.folders })
    stub.state.library = { docs: answer.docs, folders: answer.folders, syncedAt: answer.syncedAt }
    return { docs: answer.docs, folders: answer.folders, trashedIds: answer.trashedIds }
  },
  loadConfig: () => stub.state.config,
  configFallback: () => ({ pdfDir: '/tmp/mendeley-ng-default-pdfs', fontSize: 15 }),
  saveConfig: (c: Record<string, unknown>) => {
    stub.state.calls.push('config')
    if (stub.state.configFail) throw new Error(stub.state.configFail)
    stub.state.savedConfigs.push(c)
    stub.state.config = c
  },
  saveLibrary: () => {},
  loadAnnotations: () => [],
  saveAnnotations: () => {},
  loadNotes: () => ({}),
  setNote: () => {},
  setNoteAsync: async () => {},
  loadReading: () => ({}),
  saveReading: () => {},
  setReadingAsync: async () => {},
  dataDir: () => '/tmp/mendeley-ng-library-test/library'
}))

vi.mock('../electron/main/window', () => ({
  status: (s: unknown) => {
    stub.state.statuses.push(s)
  },
  getWin: () => null,
  setWin: () => {}
}))

vi.mock('../electron/main/pdfindex', () => ({
  attachPdfsAsync: async (docs: Doc[]) => {
    stub.state.attachCalls++
    return { matched: 0, total: docs.length }
  },
  parseName: () => ({ title: '', year: undefined })
}))

const { sync } = await import('../electron/main/library')

/** Await the body before cleaning up: the pull checks PDF paths with an
 *  async access after its awaits, so a synchronous cleanup would delete the
 *  file before the assertion ever ran. */
async function withTmpDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-sync-'))
  try {
    return await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

beforeEach(() => {
  stub.state.library = null
  stub.state.config = { fontSize: 15, pdfDir: '/tmp/pdfs' }
  stub.state.folders = [{ id: 'f1' }]
  stub.state.trash = []
  stub.state.changed = []
  stub.state.withFiles = []
  stub.state.sinceCalls = []
  stub.state.statuses = []
  stub.state.savedLibraries = []
  stub.state.savedConfigs = []
  stub.state.attachCalls = 0
  stub.state.fail = null
  stub.state.configFail = null
  stub.state.calls = []
  stub.state.onPull = null
})

describe('full pull', () => {
  it('asks for every document, reconciles, writes the cache and reports done', async () => {
    stub.state.changed = [{ id: 'd1', title: 'One' }, { id: 'd2', title: 'Two' }]
    const r = await sync(true)
    expect(stub.state.sinceCalls).toEqual([undefined])
    expect(r.docs.map((d) => d.id)).toEqual(['d1', 'd2'])
    expect(r.folders).toEqual([{ id: 'f1' }])
    expect(stub.state.savedLibraries).toHaveLength(1)
    expect(stub.state.attachCalls).toBe(1)
    const done = stub.state.statuses.at(-1) as { phase: string; done: number }
    expect(done.phase).toBe('done')
    expect(done.done).toBe(2)
  })

  it('marks file_attached from the cloud file list', async () => {
    stub.state.changed = [{ id: 'd1' }, { id: 'd2' }]
    stub.state.withFiles = ['d2']
    const r = await sync(true)
    expect(r.docs.find((d) => d.id === 'd1')?.file_attached).toBe(false)
    expect(r.docs.find((d) => d.id === 'd2')?.file_attached).toBe(true)
  })

  it('answers with the same trash ids the renderer reconcile needs', async () => {
    stub.state.changed = [{ id: 'd1' }]
    stub.state.trash = [{ id: 'gone' }, { id: 'also-gone' }]
    const r = await sync(true)
    expect(r.trashedIds).toEqual(['gone', 'also-gone'])
  })

  it('cross-checks the cloud trash on every pull, not only a full one', async () => {
    stub.state.library = {
      docs: [{ id: 'gone' }],
      folders: [],
      syncedAt: '2026-01-01T00:00:00.000Z'
    }
    stub.state.changed = [{ id: 'gone', title: 'back again' }]
    stub.state.trash = [{ id: 'gone' }]
    const r = await sync(false)
    expect(r.docs.map((d) => d.id)).toEqual([])
    expect(stub.state.savedLibraries[0]?.docs).toEqual([])
  })
})

describe('incremental pull', () => {
  const WATERMARK = '2026-01-01T00:00:00.000Z'

  it('sends a since filter overlapped by one minute and merges into the cache', async () => {
    stub.state.library = {
      docs: [{ id: 'old', title: 'Old' }],
      folders: [],
      syncedAt: WATERMARK
    }
    stub.state.changed = [{ id: 'new', title: 'New' }]
    const r = await sync(false)
    expect(stub.state.sinceCalls).toEqual(['2025-12-31T23:59:00.000Z'])
    expect(r.docs.map((d) => d.id).sort()).toEqual(['new', 'old'])
  })

  it('does not skip cloud edits made while an earlier page of a long pull was in flight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(WATERMARK))
      stub.state.onPull = () => vi.setSystemTime(new Date('2026-01-01T00:10:00.000Z'))
      await sync(true)
      expect(stub.state.library?.syncedAt).toBe(WATERMARK)
      expect(stub.state.config.lastSync).toBe('2026-01-01T00:10:00.000Z')
      await sync(false)
      expect(stub.state.sinceCalls[1]).toBe('2025-12-31T23:59:00.000Z')
    } finally { vi.useRealTimers() }
  })

  it('keeps a folder membership the API omitted', async () => {
    stub.state.library = {
      docs: [{ id: 'd1', folder_uuids: ['f1'] }],
      folders: [],
      syncedAt: WATERMARK
    }
    // The field is missing entirely, not an explicit empty list: that is the
    // occasional API lapse, so the known value is restored.
    stub.state.changed = [{ id: 'd1', title: 'renamed' }]
    const r = await sync(false)
    expect(r.docs[0]?.folder_uuids).toEqual(['f1'])
  })

  it('lets an explicit empty folder list stand for a real move out', async () => {
    stub.state.library = {
      docs: [{ id: 'd1', folder_uuids: ['f1'] }],
      folders: [],
      syncedAt: WATERMARK
    }
    stub.state.changed = [{ id: 'd1', folder_uuids: [] }]
    const r = await sync(false)
    expect(r.docs[0]?.folder_uuids).toEqual([])
    expect(stub.state.library?.docs[0]?.folder_uuids).toEqual([])
  })

  it('does not bring a removed membership back over several increments', async () => {
    stub.state.library = {
      docs: [{ id: 'd1', folder_uuids: ['f1'] }],
      folders: [],
      syncedAt: WATERMARK
    }
    const answers: Doc[][] = [
      [{ id: 'd1', folder_uuids: [] }],
      [{ id: 'd1', title: 'renamed' }],
      [{ id: 'd1', title: 'renamed again' }]
    ]
    for (const changed of answers) {
      stub.state.changed = changed
      const r = await sync(false)
      expect(r.docs[0]?.folder_uuids).toEqual([])
      expect(stub.state.library?.docs[0]?.folder_uuids).toEqual([])
    }
    expect(stub.state.library?.docs[0]?.title).toBe('renamed again')
    // The watermark advanced past every answer; the deletion intent still
    // has to be the final state, not an artefact of the merge rule.
    expect(Date.parse(stub.state.library?.syncedAt ?? '')).toBeGreaterThan(Date.parse(WATERMARK))
  })

  it('does not alter cached rows while reconciling new attachment flags', async () => {
    const before = Object.freeze({ id: 'old', title: 'cached', file_attached: false })
    stub.state.library = { docs: [before], folders: [], syncedAt: WATERMARK }
    stub.state.changed = [{ id: 'new' }]
    stub.state.withFiles = ['old']
    const result = await sync(false)
    expect(result.docs.find((row) => row.id === before.id)?.file_attached).toBe(true)
    expect(before.file_attached).toBe(false)
  })

  it('a full pull treats an empty folder list as authoritative', async () => {
    stub.state.changed = [{ id: 'd1', folder_uuids: [] }]
    const r = await sync(true)
    expect(r.docs[0]?.folder_uuids).toEqual([])
  })

  it.each([false, true])('拉取期间同 ID 导入只保留本机路径，元数据以云端为准，全量：%s', async (full) => {
    await withTmpDir(async (dir) => {
      const localPdf = path.join(dir, 'import.pdf')
      fs.writeFileSync(localPdf, 'bytes')
      const imported = Object.freeze({ id: 'new', title: '本地', starred: true, localPdf })
      stub.state.library = { docs: [], folders: [], syncedAt: WATERMARK }
      stub.state.changed = [{ id: 'new', title: '云端', folder_uuids: ['f1'] }]
      stub.state.withFiles = ['new']
      stub.state.trash = [{ id: 'new' }]
      stub.state.onPull = () => {
        stub.state.library = { docs: [imported], folders: [], syncedAt: WATERMARK }
      }
      const answer = await sync(full)
      expect(answer.docs).toEqual([
        { id: 'new', title: '云端', folder_uuids: ['f1'], file_attached: true, localPdf }
      ])
      expect(answer.trashedIds).toEqual([])
      expect(stub.state.savedLibraries[0]?.docs).toEqual(answer.docs)
    })
  })

  it('同 ID 的本地导入路径优先于匹配路径，无效值不覆盖也不改原行', () => {
    const proposed = Object.freeze({ id: 'new', title: '云端', localPdf: '/matched.pdf' })
    const merge = (localPdf: unknown) => mergeDocFields<{ id: string; localPdf: unknown }>(
      undefined, { id: 'new', localPdf }, proposed
    )
    expect(merge('/import.pdf')).toEqual({ ...proposed, localPdf: '/import.pdf' })
    for (const bad of [null, 1, '', '  ', 'a\0b.pdf', 'x'.repeat(MAX_EXPORT_PATH_LENGTH + 1)]) {
      expect(merge(bad)).toBe(proposed)
    }
  })

  it('keeps a resolved local PDF path when the file is still there', async () => {
    await withTmpDir((dir) => {
      const pdf = path.join(dir, 'paper.pdf')
      fs.writeFileSync(pdf, 'bytes')
      stub.state.library = {
        docs: [{ id: 'd1', localPdf: pdf }],
        folders: [],
        syncedAt: WATERMARK
      }
      stub.state.changed = [{ id: 'd1', title: 'renamed in the cloud' }]
      return sync(false).then((r) => {
        expect(r.docs[0]?.localPdf).toBe(pdf)
        expect(r.docs[0]?.title).toBe('renamed in the cloud')
      })
    })
  })

  it('skips the two expensive steps when nothing changed', async () => {
    stub.state.library = {
      docs: [{ id: 'old' }],
      folders: [],
      syncedAt: WATERMARK
    }
    stub.state.changed = []
    const r = await sync(false)
    expect(stub.state.attachCalls).toBe(0)
    expect(r.docs).toHaveLength(1)
  })

  it('does not resurrect a paper trashed locally while the pull was in flight', async () => {
    stub.state.library = {
      docs: [{ id: 'd1' }, { id: 'd2' }],
      folders: [],
      syncedAt: WATERMARK
    }
    stub.state.changed = [{ id: 'd1' }]
    // the reader deleted d2 from the cache while the network call was open
    stub.state.onPull = () => {
      stub.state.library = { docs: [{ id: 'd1' }], folders: [], syncedAt: WATERMARK }
    }
    const r = await sync(false)
    expect(r.docs.map((d) => d.id)).toEqual(['d1'])
  })

  it('keeps a paper restored locally during the pull despite the earlier trash answer', async () => {
    stub.state.library = {
      docs: [{ id: 'd1' }],
      folders: [],
      syncedAt: WATERMARK
    }
    // GET /trash ran before allDocuments: by the time the answer comes back
    // the row is no longer in the cloud trash, but the set still names it.
    stub.state.trash = [{ id: 'restored' }]
    stub.state.changed = [{ id: 'd1' }]
    stub.state.onPull = () => {
      stub.state.library = {
        docs: [{ id: 'd1' }, { id: 'restored', title: 'Restored locally' }],
        folders: [],
        syncedAt: WATERMARK
      }
    }
    const r = await sync(false)
    expect(r.docs.map((d) => d.id)).toEqual(['d1', 'restored'])
    expect(stub.state.savedLibraries.at(-1)?.docs.map((d) => d.id)).toEqual(['d1', 'restored'])
    // The renderer gets the same protected set the main reconcile used.
    expect(r.trashedIds).toEqual([])
  })

  it('still drops a stale cloud trash id that was not restored locally', async () => {
    stub.state.library = {
      docs: [{ id: 'd1' }],
      folders: [],
      syncedAt: WATERMARK
    }
    stub.state.trash = [{ id: 'gone' }]
    stub.state.changed = [{ id: 'd1' }, { id: 'gone' }]
    const r = await sync(false)
    expect(r.docs.map((d) => d.id)).toEqual(['d1'])
    expect(r.trashedIds).toEqual(['gone'])
  })
})

describe('the incremental watermark', () => {
  it('keeps the start of a long pull without going backwards', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-01-01T00:05:00.000Z'))
      stub.state.library = {
        docs: [{ id: 'd1' }],
        folders: [],
        syncedAt: '2026-01-01T00:00:00.000Z'
      }
      stub.state.onPull = () => vi.setSystemTime(new Date('2026-01-01T00:10:00.000Z'))
      await sync(false)
      expect(stub.state.library?.syncedAt).toBe('2026-01-01T00:05:00.000Z')
      expect(stub.state.config.lastSync).toBe('2026-01-01T00:10:00.000Z')
    } finally { vi.useRealTimers() }
  })

  it('does not write a future watermark when a forward clock jump is corrected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // The clock had jumped a month ahead when the pull began.
      vi.setSystemTime(new Date('2026-02-01T00:00:00.000Z'))
      stub.state.onPull = () => vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
      await sync(true)
      expect(stub.state.library?.syncedAt).toBe('2026-01-01T00:00:00.000Z')
      // The next default incremental pull starts from a real window, not
      // from a modified_since in the future that filters out every change.
      await sync(false)
      expect(stub.state.sinceCalls[1]).toBe('2025-12-31T23:59:00.000Z')
    } finally { vi.useRealTimers() }
  })

  it.each(['2026-02-01T00:00:00.000Z', '2026-01-01T00:00:00.001Z'])(
    '水位 %s 晚于开始时间时先全量，再从开始时间回退一分钟增量拉取', async (syncedAt) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const start = '2026-01-01T00:00:00.000Z'
        vi.setSystemTime(new Date(start))
        const docs = [{ id: 'stale' }]
        stub.state.library = { docs, folders: [], syncedAt }
        stub.state.changed = [{ id: 'cloud' }]
        stub.state.trash = [{ id: 'restored' }]
        stub.state.onPull = () => {
          vi.setSystemTime(new Date('2026-01-01T00:10:00.000Z'))
          stub.state.library = { docs: [...docs, { id: 'restored' }], folders: [], syncedAt }
        }
        const first = await sync(false)
        expect(stub.state.sinceCalls).toEqual([undefined])
        expect(first.docs.map((d) => d.id)).toEqual(['cloud', 'restored'])
        expect(first.trashedIds).toEqual([])
        expect(stub.state.statuses.at(-1)).toMatchObject({ phase: 'done', summary: { kind: 'full' } })
        expect(stub.state.library?.syncedAt).toBe(start)

        stub.state.onPull = null
        stub.state.trash = []
        stub.state.changed = [{ id: 'late' }]
        const second = await sync(false)
        expect(stub.state.sinceCalls).toEqual([undefined, '2025-12-31T23:59:00.000Z'])
        expect(stub.state.statuses.at(-1)).toMatchObject({ summary: { kind: 'incremental' } })
        expect(second.docs.map((d) => d.id).sort()).toEqual(['cloud', 'late', 'restored'])
      } finally { vi.useRealTimers() }
    }
  )

  it('全量恢复遇到网络失败时保留未来水位，重试仍完整拉取空库', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const start = '2026-01-01T00:00:00.000Z'
      vi.setSystemTime(new Date(start))
      const future = '2026-02-01T00:00:00.000Z'
      stub.state.library = { docs: [], folders: [], syncedAt: future }
      stub.state.folders = []
      stub.state.fail = 'network down'
      await expect(sync(false)).rejects.toThrow('network down')
      expect(stub.state.calls).toEqual([])
      expect(stub.state.library.syncedAt).toBe(future)

      stub.state.fail = null
      await sync(false)
      expect(stub.state.library.syncedAt).toBe(start)
      await sync(false)
      expect(stub.state.sinceCalls).toEqual([undefined, undefined, '2025-12-31T23:59:00.000Z'])
    } finally { vi.useRealTimers() }
  })
})

describe('config and queue', () => {
  it('re-reads the config before writing, so a change during the pull survives', async () => {
    stub.state.changed = [{ id: 'd1' }]
    stub.state.onPull = () => {
      stub.state.config = { ...stub.state.config, fontSize: 22 }
    }
    await sync(true)
    const written = stub.state.savedConfigs.at(-1)!
    expect(written.fontSize).toBe(22)
    expect(typeof written.lastSync).toBe('string')
  })

  it('persists config before the library, so a config failure aborts a whole pull', async () => {
    stub.state.changed = [{ id: 'd1' }]
    await sync(true)
    expect(stub.state.calls).toEqual(['config', 'library'])

    stub.state.calls = []
    stub.state.library = { docs: [{ id: 'old' }], folders: [], syncedAt: '2026-01-01T00:00:00.000Z' }
    stub.state.configFail = 'config.json 格式不正确'
    await expect(sync(true)).rejects.toThrow('config.json 格式不正确')
    expect(stub.state.calls).toEqual(['config'])
    expect(stub.state.savedLibraries).toHaveLength(1) // only the successful pull
    expect(stub.state.library.docs.map((d) => d.id)).toEqual(['old'])
    expect((stub.state.statuses.at(-1) as { phase: string }).phase).not.toBe('done')
  })

  it('two concurrent pulls are serialised and the second sees the first result', async () => {
    stub.state.changed = [{ id: 'first' }]
    const a = sync(true)
    // the queue has not started the second pull yet, so its snapshot is the
    // library the first one is about to write
    const b = sync(false)
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.docs.map((d) => d.id)).toEqual(['first'])
    expect(stub.state.savedLibraries).toHaveLength(2)
    expect(stub.state.sinceCalls.length).toBe(2)
    expect(rb.docs.map((d) => d.id)).toEqual(['first'])
  })

  it('a failed pull does not poison the queue', async () => {
    stub.state.fail = 'network down'
    await expect(sync(true)).rejects.toThrow('network down')
    stub.state.fail = null
    stub.state.changed = [{ id: 'after' }]
    const r = await sync(true)
    expect(r.docs.map((d) => d.id)).toEqual(['after'])
  })
})
