import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryWriteDraft } from '../shared/libraryWriteDraft'

/**
 * A restore is not only a cloud call. `trash:restore` used to answer with the
 * restored row and leave library.json alone; the renderer put the paper back
 * in React state, so the next incremental pull (which treats the disk as the
 * truth) and the screen kept disagreeing. These cases drive the real IPC
 * handler with stubs on the input side only.
 */
type Doc = {
  id: string
  title?: string
  folder_uuids?: string[]
  localPdf?: string
  file_attached?: boolean
}
type Folder = { id: string }
type Library = { docs: Doc[]; folders: Folder[]; syncedAt: string }

const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const state: {
    library: Library
    restored: Doc
    attachPdf: string | null
    attachCalls: string[]
    matchCalls: string[]
    saved: { docs: Doc[]; folders: Folder[] }[]
    syncedWrites: string[]
    fail: string | null
  } = {
    library: { docs: [], folders: [], syncedAt: '2026-01-01T00:00:00.000Z' },
    restored: { id: 'back', title: 'Restored paper' },
    attachPdf: null,
    attachCalls: [],
    matchCalls: [],
    saved: [],
    syncedWrites: [],
    fail: null
  }
  const client = {
    restoreDocument: async (id: string) => {
      if (state.fail) throw new Error(state.fail)
      return { ...state.restored, id }
    }
  }
  return { handlers, state, client }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      stub.handlers.set(channel, fn)
    }
  }
}))

vi.mock('../electron/main/library', () => ({ ensureClient: () => stub.client }))

vi.mock('../electron/main/store', async () => {
  const { createLibraryWriteDraft } = await import('../shared/libraryWriteDraft')
  return {
  DEFAULT_PDF_DIR: '/tmp/mendeley-ng-default-pdfs',
  loadConfig: () => ({ pdfDir: '/papers' }),
  // The read-only snapshot: never edited in place by a handler.
  readLibraryForUpdate: () => stub.state.library,
  loadLibrarySnapshot: () => stub.state.library,
  libraryDocById: (id: string) => stub.state.library.docs.find((d) => d.id === id) ?? null,
  ensureLibrary: () => ({
    docs: stub.state.library.docs.map((d) => ({ ...d })),
    folders: stub.state.library.folders.map((f) => ({ ...f })),
    syncedAt: stub.state.library.syncedAt
  }),
  // A queued local write keeps the old watermark; saveLibraryFromSync is the
  // only writer allowed to advance it. The mutator gets fresh arrays over the
  // current rows, and the harness commits the result as its "file".
  queueLibraryWrite: async (
    mutate: (lib: Library, draft: LibraryWriteDraft<Doc>) => void
  ) => {
    const lib: Library = {
      docs: [...stub.state.library.docs],
      folders: [...stub.state.library.folders],
      syncedAt: stub.state.library.syncedAt
    }
    mutate(lib, createLibraryWriteDraft(lib))
    stub.state.saved.push({ docs: lib.docs, folders: lib.folders })
    stub.state.library = lib
  },
  saveLibraryFromSync: async (
    reconcile: (current: Library) => { syncedAt: string; docs: Doc[]; folders: Folder[]; trashedIds: string[] }
  ) => {
    const answer = reconcile({ ...stub.state.library })
    stub.state.syncedWrites.push(answer.syncedAt)
    return answer
  },
  loadAnnotations: () => [],
  saveAnnotations: () => {},
  loadNotes: () => ({}),
  setNote: () => {},
  loadReading: () => ({}),
  saveReading: () => {},
  dataDir: () => '/tmp/mendeley-ng-trash-restore-test/library'
  }
})

vi.mock('../electron/main/pdfindex', () => ({
  // The folder is read once, before the queued write; matching is pure.
  readPdfNames: async (pdfDir: string) => {
    stub.state.attachCalls.push(pdfDir)
    return stub.state.attachPdf ? ['restored.pdf'] : []
  },
  matchPdfFiles: (docs: Doc[], _pdfDir: string, names: string[]) => {
    stub.state.matchCalls.push(names.join(','))
    if (stub.state.attachPdf) {
      for (const d of docs) d.localPdf = stub.state.attachPdf
    }
    return { matched: docs.length, total: names.length, unmatchedFiles: [] }
  },
  attachPdfsAsync: async (docs: Doc[]) => ({ matched: 0, total: docs.length, unmatchedFiles: [] }),
  parseName: () => ({ title: '', year: undefined })
}))

vi.mock('../electron/main/lookup', () => ({
  lookup: async () => [],
  resolveIdentifier: async () => []
}))
vi.mock('../electron/main/pdfname', () => ({ pdfNameFor: () => 'paper.pdf' }))
vi.mock('../electron/main/ftops', () => ({ indexAdded: () => {} }))

beforeAll(async () => {
  const { registerDocsIpc } = await import('../electron/main/ipc/docs')
  registerDocsIpc()
})

beforeEach(() => {
  stub.state.library = {
    docs: [{ id: 'keep', localPdf: '/papers/keep.pdf' }],
    folders: [{ id: 'f1' }],
    syncedAt: '2026-01-01T00:00:00.000Z'
  }
  stub.state.restored = { id: 'back', title: 'Restored paper' }
  stub.state.attachPdf = null
  stub.state.attachCalls = []
  stub.state.matchCalls = []
  stub.state.saved = []
  stub.state.syncedWrites = []
  stub.state.fail = null
})

async function restore(id: string): Promise<Doc> {
  const h = stub.handlers.get('trash:restore')
  if (!h) throw new Error('channel not registered: trash:restore')
  return (await h(null, id)) as Doc
}

describe('trash:restore writes the row back to the local library', () => {
  it('appends the restored document without advancing the sync watermark', async () => {
    const back = await restore('back')
    expect(back).toEqual({ id: 'back', title: 'Restored paper' })
    expect(stub.state.saved).toHaveLength(1)
    expect(stub.state.saved[0]?.docs.map((d) => d.id)).toEqual(['keep', 'back'])
    expect(stub.state.saved[0]?.folders).toEqual([{ id: 'f1' }])
    expect(stub.state.library.syncedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(stub.state.syncedWrites).toEqual([])
  })

  it('merges into an existing row and keeps its local-only fields', async () => {
    stub.state.library.docs.push({ id: 'back', localPdf: '/papers/back.pdf', title: 'Old' })
    const back = await restore('back')
    expect(back.localPdf).toBe('/papers/back.pdf')
    expect(back.title).toBe('Restored paper')
    expect(stub.state.library.docs).toHaveLength(2)
    expect(stub.state.library.docs[1]?.localPdf).toBe('/papers/back.pdf')
    // A row that already names its PDF is neither re-matched nor made to
    // pay for a directory listing of every PDF on disk.
    expect(stub.state.attachCalls).toEqual([])
    expect(stub.state.matchCalls).toEqual([])
  })

  it('re-attaches the local PDF that trashing never deleted', async () => {
    stub.state.attachPdf = '/papers/restored.pdf'
    const back = await restore('back')
    expect(back.localPdf).toBe('/papers/restored.pdf')
    expect(stub.state.library.docs[1]?.localPdf).toBe('/papers/restored.pdf')
    expect(stub.state.attachCalls).toEqual(['/papers'])
    expect(stub.state.matchCalls).toEqual(['restored.pdf'])
  })

  it('does not touch the disk when the cloud restore failed', async () => {
    stub.state.fail = 'network down'
    await expect(restore('back')).rejects.toThrow('network down')
    expect(stub.state.saved).toEqual([])
    expect(stub.state.library.docs.map((d) => d.id)).toEqual(['keep'])
  })
})
