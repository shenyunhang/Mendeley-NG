import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A pull runs for seconds and re-reads the cache immediately before writing.
 * `finalDocs` has always gone through reconcileSyncWrite; the folder table
 * used to be written straight from the cloud snapshot taken at the top, so a
 * folder created, renamed or deleted locally while the network calls were in
 * flight was overwritten. These cases drive the real `pull` through stubs on
 * the input side (client, cache, status, PDF matcher) and assert the folder
 * write is a three-way reconcile too.
 */
type Doc = { id: string }
type Folder = { id: string; name?: string }
type Library = { docs: Doc[]; folders: Folder[]; syncedAt?: string }

const stub = vi.hoisted(() => {
  const state: {
    library: Library | null
    cloudFolders: Folder[]
    changed: Doc[]
    onPull: (() => void) | null
    savedFolders: Folder[][]
  } = {
    library: null,
    cloudFolders: [],
    changed: [],
    onPull: null,
    savedFolders: []
  }
  const client = {
    allFolders: async () => state.cloudFolders,
    listTrash: async () => [],
    allDocuments: async (_onPage: (n: number) => void, _since?: string) => {
      state.onPull?.()
      return state.changed
    },
    fileDocumentIds: async () => new Set<string>(),
    listAnnotations: async () => [],
    fileHash: async () => null,
    createAnnotation: async () => ({ id: 'remote' })
  }
  return { state, client }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/mendeley-ng-sync-folders-test', getVersion: () => '0.0.0' },
  ipcMain: { handle: () => {} },
  BrowserWindow: class {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) }
}))

vi.mock('../electron/main/mendeley', () => ({
  findToken: () => ({ path: '/tmp/token.json', tok: { access_token: 'x' } }),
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
  saveLibraryFromSync: async (
    reconcile: (current: { docs: Doc[]; folders: Folder[]; syncedAt: string }) => {
      docs: Doc[]
      folders: Folder[]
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
    stub.state.savedFolders.push(answer.folders)
    stub.state.library = { docs: answer.docs, folders: answer.folders, syncedAt: answer.syncedAt }
    return { docs: answer.docs, folders: answer.folders, trashedIds: answer.trashedIds }
  },
  loadConfig: () => ({ pdfDir: '/tmp/pdfs' }),
  configFallback: () => ({ pdfDir: '/tmp/mendeley-ng-default-pdfs', fontSize: 14 }),
  saveConfig: () => {},
  saveLibrary: () => {},
  dataDir: () => '/tmp/mendeley-ng-sync-folders-test/library'
}))

vi.mock('../electron/main/window', () => ({
  status: () => {},
  getWin: () => null,
  setWin: () => {}
}))

vi.mock('../electron/main/pdfindex', () => ({
  attachPdfsAsync: async (docs: Doc[]) => ({ matched: 0, total: docs.length }),
  parseName: () => ({ title: '', year: undefined })
}))

const { sync } = await import('../electron/main/library')

beforeEach(() => {
  stub.state.library = null
  stub.state.cloudFolders = []
  stub.state.changed = []
  stub.state.onPull = null
  stub.state.savedFolders = []
})

describe('sync keeps folders edited locally during the pull', () => {
  it('keeps a folder created locally while the network calls were in flight', async () => {
    stub.state.library = {
      docs: [],
      folders: [{ id: 'f-cloud' }],
      syncedAt: '2026-01-01T00:00:00.000Z'
    }
    stub.state.cloudFolders = [{ id: 'f-cloud' }]
    // A folder the reader created after `allFolders` returned is in the
    // re-read cache but not in the starting snapshot or the cloud answer.
    stub.state.onPull = () => {
      stub.state.library = {
        docs: [],
        folders: [{ id: 'f-cloud' }, { id: 'f-local', name: 'Local' }],
        syncedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    const r = await sync(false)
    expect(r.folders.map((f) => f.id).sort()).toEqual(['f-cloud', 'f-local'])
    expect(stub.state.savedFolders.at(-1)?.map((f) => f.id).sort()).toEqual([
      'f-cloud',
      'f-local'
    ])
  })

  it('does not resurrect a folder deleted locally during the pull', async () => {
    stub.state.library = {
      docs: [],
      folders: [{ id: 'f-keep' }, { id: 'f-deleted' }],
      syncedAt: '2026-01-01T00:00:00.000Z'
    }
    stub.state.cloudFolders = [{ id: 'f-keep' }, { id: 'f-deleted' }]
    stub.state.onPull = () => {
      stub.state.library = {
        docs: [],
        folders: [{ id: 'f-keep' }],
        syncedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    const r = await sync(false)
    expect(r.folders.map((f) => f.id)).toEqual(['f-keep'])
  })

  it('keeps a folder the reader renamed while the pull was in flight', async () => {
    stub.state.library = {
      docs: [],
      folders: [{ id: 'f1', name: 'Old' }],
      syncedAt: '2026-01-01T00:00:00.000Z'
    }
    stub.state.cloudFolders = [{ id: 'f1', name: 'Old' }]
    stub.state.onPull = () => {
      stub.state.library = {
        docs: [],
        folders: [{ id: 'f1', name: 'Renamed locally' }],
        syncedAt: '2026-01-01T00:00:00.000Z'
      }
    }
    const r = await sync(false)
    expect(r.folders).toEqual([{ id: 'f1', name: 'Renamed locally' }])
  })
})
