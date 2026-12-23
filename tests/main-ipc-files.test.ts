import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LibraryWriteDraft } from '../shared/libraryWriteDraft'

/**
 * Behaviour cover for the two channels that put PDF bytes on disk.
 *
 * Both used to ask the shared helper for a free name and then write to it in
 * a second step, which let two concurrent writes overwrite each other. The
 * unit test for the helper proves the naming rule; these prove that both IPC
 * handlers actually go through the atomic claim, that an empty body writes
 * nothing, and that the library cache and the index are updated only for a
 * file that really landed.
 *
 * Every stub is on the input side of the handler: Electron, the cloud client,
 * the JSON cache and the index driver. No product module is mocked itself.
 */
type Doc = { id: string; title?: string; localPdf?: string; file_attached?: boolean }

const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const state: {
    pdfDir: string
    docs: Doc[]
    saved: { docs: Doc[]; folders: unknown[] }[]
    indexed: Doc[]
    renameProgress: { phase: string; done: number; total: number }[]
    fileMeta: { id: string; file_name: string } | null
    download: Buffer
    created: Doc & { identifiers?: Record<string, string> }
    patch: (id: string, body: unknown) => Promise<Doc>
    pdfListing: { ok: boolean; names: string[]; error?: unknown }
    fail: string | null
  } = {
    pdfDir: '',
    docs: [],
    saved: [],
    indexed: [],
    renameProgress: [],
    fileMeta: null,
    download: Buffer.from(''),
    created: { id: 'new-1', title: 'Paper' },
    patch: async () => ({ id: 'new-1', title: 'Paper' }),
    pdfListing: { ok: true, names: [] },
    fail: null
  }
  const client = {
    fileMeta: async () => {
      if (state.fail) throw new Error(state.fail)
      return state.fileMeta
    },
    downloadFile: async () => {
      if (state.fail) throw new Error(state.fail)
      return state.download
    },
    createDocumentFromFile: async () => {
      if (state.fail) throw new Error(state.fail)
      // The cloud returns a fresh record for every upload. Sharing one object
      // would let the second handler's `doc.localPdf = ...` rewrite the first
      // answer, which no real response would do.
      return { ...state.created }
    },
    patchDocument: async (id: string, body: unknown) => state.patch(id, body),
    bearer: async () => 'token'
  }
  return { handlers, state, client }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      stub.handlers.set(channel, fn)
    }
  },
  app: { getPath: () => '/tmp/mendeley-ng-files-test', getVersion: () => '0.0.0' }
}))

vi.mock('../electron/main/library', () => ({ ensureClient: () => stub.client }))

vi.mock('../electron/main/window', () => ({
  getWin: () => ({
    webContents: {
      send: (channel: string, p: { phase: string; done: number; total: number }) => {
        if (channel === 'rename:progress') stub.state.renameProgress.push(p)
      }
    }
  }),
  status: () => {}
}))

vi.mock('../electron/main/store', async () => {
  const { createLibraryWriteDraft } = await import('../shared/libraryWriteDraft')
  return {
  DEFAULT_PDF_DIR: '/tmp/mendeley-ng-default-pdfs',
  loadConfig: () => ({ pdfDir: stub.state.pdfDir, pdfNameTemplate: '{title}' }),
  loadLibrary: () => ({ docs: stub.state.docs, folders: [] }),
  loadLibrarySnapshot: () => ({ docs: stub.state.docs, folders: [] }),
  loadLibrarySnapshotAsync: async () => ({ docs: stub.state.docs, folders: [] }),
  // The harness answers the indexed single-row question over its own rows,
  // so the two doors cannot disagree about what the "file" holds.
  libraryDocById: (id: string) => stub.state.docs.find((d) => d.id === id) ?? null,
  // The queued write hands the handler a fresh array of the current rows.
  // Mutators replace rows, so the harness commits the resulting array back as
  // its "file", which is what the assertions below read.
  queueLibraryWrite: async (
    mutate: (lib: { docs: Doc[]; folders: unknown[] }, draft: LibraryWriteDraft<Doc>) => void
  ) => {
    const lib = { docs: [...stub.state.docs], folders: [] as unknown[] }
    mutate(lib, createLibraryWriteDraft(lib))
    stub.state.docs = lib.docs
    stub.state.saved.push({ docs: lib.docs, folders: lib.folders })
  },
  loadAnnotations: () => [],
  saveAnnotations: () => {},
  loadNotes: () => ({}),
  setNote: () => {},
  setNoteAsync: async () => {},
  loadReading: () => ({}),
  saveReading: () => {},
  setReadingAsync: async () => {},
  saveConfig: () => {},
  dataDir: () => '/tmp/mendeley-ng-files-test/library'
  }
})

vi.mock('../electron/main/ftops', () => ({
  ftDocs: () => [],
  ftDocsAsync: async () => [],
  ftStatusAnswerAsync: async () => ({ indexed: false }),
  indexAdded: (d: Doc) => {
    stub.state.indexed.push(d)
  },
  indexAddedMany: (docs: Doc[]) => {
    stub.state.indexed.push(...docs)
  },
  startBuildAsync: async () => ({ indexed: false })
}))

vi.mock('../electron/main/fulltext', () => ({
  ftCancel: () => {},
  ftClear: () => {},
  ftSearch: () => [],
  ftStatus: () => ({ indexed: false })
}))

vi.mock('../electron/main/pdfindex', () => ({
  matchPdfFiles: (docs: Doc[]) => docs,
  readPdfNames: async () => stub.state.pdfListing.names,
  readPdfNamesStrict: async () => stub.state.pdfListing,
  // The naming parser is its own pure rule with its own tests. Keep the
  // returned title empty so this handler has no patch to apply; what is under
  // test here is the local copy, not the metadata guess.
  parseName: () => ({ title: '', year: undefined })
}))

vi.mock('../electron/main/pdfname', () => ({
  // Deterministic basename: two imports of the same file must want the same
  // name, which is exactly the collision the atomic claim has to survive.
  pdfNameFor: (_doc: unknown, name: string) =>
    String(name ?? 'paper.pdf').split(/[\\/]/).pop() || 'paper.pdf'
}))

vi.mock('../electron/main/lookup', () => ({
  lookup: async () => [],
  resolveIdentifier: async () => []
}))

async function invoke(name: string, ...args: unknown[]): Promise<unknown> {
  const h = stub.handlers.get(name)
  if (!h) throw new Error('channel not registered: ' + name)
  return await h(null, ...args)
}

async function withTmpDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-files-'))
  try {
    return await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** An ArrayBuffer like the one the renderer sends over IPC. */
function bytes(text: string): ArrayBuffer {
  const u = Uint8Array.from(Buffer.from(text))
  return u.buffer
}

beforeAll(async () => {
  const [{ registerFilesIpc }, { registerDocsIpc }] = await Promise.all([
    import('../electron/main/ipc/files'),
    import('../electron/main/ipc/docs')
  ])
  registerFilesIpc()
  registerDocsIpc()
})

beforeEach(() => {
  stub.state.docs = [{ id: 'd1', title: 'Paper' }]
  stub.state.saved = []
  stub.state.indexed = []
  stub.state.renameProgress = []
  stub.state.fileMeta = { id: 'f1', file_name: 'paper.pdf' }
  stub.state.download = Buffer.from('pdf bytes')
  stub.state.fail = null
  stub.state.created = { id: 'new-1', title: 'Paper' }
  stub.state.pdfListing = { ok: true, names: [] }
})

describe('the harness', () => {
  it('captures both writers', () => {
    expect(stub.handlers.has('pdf:download')).toBe(true)
    expect(stub.handlers.has('doc:importPdf')).toBe(true)
  })

  it('creating the PDF folder does not block the main process', () => {
    for (const file of ['electron/main/ipc/files.ts', 'electron/main/ipc/docs.ts']) {
      const src = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
      if (file === 'electron/main/ipc/files.ts') {
        // The download starts the mkdir with the cloud calls and holds its
        // answer as a value, so an early return cannot abandon a rejection.
        expect(src).toContain('settledWork(fsp.mkdir(dir, { recursive: true }))')
        expect(src).toContain('takeSettled(await dirReady)')
      } else {
        // The import starts its mkdir with the cloud upload and holds the
        // answer, so the old bare `await fsp.mkdir(...)` after the upload is
        // gone; `takeSettled` unwraps it at the same point in the handler.
        expect(src, file).toContain('settledWork(fsp.mkdir(dir, { recursive: true }))')
        expect(src, file).toContain('takeSettled(await dirReady)')
      }
      expect(src, file).not.toContain('fs.mkdirSync(dir')
    }
  })
})

describe('doc:patch before the first sync', () => {
  it('persists the cloud reply even when the local library has no row', async () => {
    stub.state.docs = []
    stub.state.patch = async (id) => ({ id, title: 'Patched Paper' } as Doc)
    const answer = await invoke('doc:patch', 'new-1', { title: 'Patched Paper' })
    expect(answer).toMatchObject({ id: 'new-1', title: 'Patched Paper' })
    // `replaceDoc` cannot add: only the append path can put this on disk.
    expect(stub.state.docs.map((d) => d.id)).toEqual(['new-1'])
    expect(stub.state.docs[0]?.title).toBe('Patched Paper')
    expect(stub.state.saved).toHaveLength(1)
  })

  it('merges the reply into an existing row without losing local fields', async () => {
    stub.state.docs = [{ id: 'd1', title: 'Old', localPdf: 'paper.pdf' }]
    stub.state.patch = async (id) => ({ id, title: 'New' } as Doc)
    await invoke('doc:patch', 'd1', { title: 'New' })
    expect(stub.state.docs).toEqual([
      { id: 'd1', title: 'New', localPdf: 'paper.pdf' }
    ])
    expect(stub.state.saved).toHaveLength(1)
  })
})

describe('pdf:download', () => {
  it('refuses an empty body before writing anything', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      stub.state.download = Buffer.from('')
      const r = (await invoke('pdf:download', 'd1')) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toBe('下载内容为空')
      expect(fs.readdirSync(dir)).toEqual([])
      expect(stub.state.saved).toEqual([])
      expect(stub.state.indexed).toEqual([])
    })
  })

  it('writes the bytes, points the doc at them and indexes the paper', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      const r = (await invoke('pdf:download', 'd1')) as {
        ok: boolean
        path: string
        size: number
      }
      expect(r.ok).toBe(true)
      expect(r.size).toBe(Buffer.byteLength('pdf bytes'))
      expect(fs.readFileSync(r.path, 'utf8')).toBe('pdf bytes')
      expect(stub.state.docs[0]?.localPdf).toBe(r.path)
      expect(stub.state.saved).toHaveLength(1)
      expect(stub.state.indexed).toHaveLength(1)
    })
  })

  it('two downloads wanting one name never overwrite each other', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      stub.state.download = Buffer.from('first')
      const a = (await invoke('pdf:download', 'd1')) as { path: string }
      stub.state.download = Buffer.from('second')
      const b = (await invoke('pdf:download', 'd1')) as { path: string }
      expect(a.path).not.toBe(b.path)
      expect(fs.readFileSync(a.path, 'utf8')).toBe('first')
      expect(fs.readFileSync(b.path, 'utf8')).toBe('second')
    })
  })

  it('reports a missing cloud attachment and a client failure honestly', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      stub.state.fileMeta = null
      expect(await invoke('pdf:download', 'd1')).toEqual({
        ok: false,
        error: '云端没有这篇的附件'
      })
      stub.state.fail = 'network down'
      const r = (await invoke('pdf:download', 'd1')) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('network down')
      expect(fs.readdirSync(dir)).toEqual([])
    })
  })

  it('does not leave an orphan PDF when the local library has no such doc', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      stub.state.docs = [{ id: 'someone-else', title: 'Other' }]
      const r = (await invoke('pdf:download', 'd1')) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('请先同步')
      expect(fs.readdirSync(dir)).toEqual([])
      expect(stub.state.saved).toEqual([])
      expect(stub.state.indexed).toEqual([])
    })
  })
})

describe('pdf:renameCancel', () => {
  it('says there is nothing to stop when no run owns the target', async () => {
    expect(await invoke('pdf:renameCancel')).toEqual({ ok: false })
  })

  it('a stop during the stat pass moves no file and releases the target', async () => {
    await withTmpDir(async (dir) => {
      const from = path.join(dir, 'a.pdf')
      fs.writeFileSync(from, 'pdf bytes')
      stub.state.docs = [{ id: 'd1', title: 'Paper', localPdf: from }]
      // The handler starts its stat pool synchronously; the next invoke is a
      // microtask, so the stop lands before any disk answer comes back.
      const run = invoke('pdf:rename', '{title}', true)
      expect(await invoke('pdf:renameCancel')).toEqual({ ok: true, phase: 'rename' })
      const r = (await run) as { stopped?: boolean; renamed: number }
      expect(r.stopped).toBe(true)
      expect(r.renamed).toBe(0)
      expect(fs.readdirSync(dir)).toEqual(['a.pdf'])
      expect(await invoke('pdf:renameCancel')).toEqual({ ok: false })
    })
  })

  it('a preview owns its own stop target, reports progress and moves nothing', async () => {
    await withTmpDir(async (dir) => {
      const from = path.join(dir, 'a.pdf')
      fs.writeFileSync(from, 'pdf bytes')
      stub.state.docs = [{ id: 'd1', title: 'Paper', localPdf: from }]
      const plan = invoke('pdf:rename', '{title}', false)
      // The preview is the step the reader used to have no way out of.
      expect(await invoke('pdf:renameCancel')).toEqual({ ok: true, phase: 'check' })
      const r = (await plan) as { total: number; stopped?: boolean; renamed: number }
      expect(r.stopped).toBe(true)
      expect(r.total).toBe(0)
      expect(r.renamed).toBe(0)
      expect(fs.readdirSync(dir)).toEqual(['a.pdf'])
      expect(await invoke('pdf:renameCancel')).toEqual({ ok: false })
    })
  })

  it('a completed preview pushes bounded progress and retires the run', async () => {
    await withTmpDir(async (dir) => {
      const docs = Array.from({ length: 20 }, (_, i) => {
        const from = path.join(dir, `p${i}.pdf`)
        fs.writeFileSync(from, 'pdf bytes')
        return { id: `d${i}`, title: `Paper ${i}`, localPdf: from }
      })
      stub.state.docs = docs
      const r = (await invoke('pdf:rename', '{title}', false)) as {
        total: number
        stopped?: boolean
      }
      // The stubbed name rule returns one basename for every row, so each
      // one has a target different from its current name.
      expect(r.total).toBe(20)
      expect(r.stopped).toBeUndefined()
      const pushes = stub.state.renameProgress
      expect(pushes.length).toBeGreaterThan(0)
      expect(pushes.length).toBeLessThanOrEqual(20)
      expect(pushes.every((p) => p.phase === 'check' && p.total === 20)).toBe(true)
      expect(pushes.at(-1)).toEqual({ phase: 'check', done: 20, total: 20 })
      expect(await invoke('pdf:renameCancel')).toEqual({ ok: false })
    })
  })

  it('an apply run pushes rename-phase progress after the check phase', async () => {
    await withTmpDir(async (dir) => {
      const from = path.join(dir, 'a.pdf')
      fs.writeFileSync(from, 'pdf bytes')
      stub.state.docs = [{ id: 'd1', title: 'Paper', localPdf: from }]
      const r = (await invoke('pdf:rename', '{title}', true)) as { renamed: number }
      expect(r.renamed).toBe(1)
      const phases = [...new Set(stub.state.renameProgress.map((p) => p.phase))]
      expect(phases).toEqual(['check', 'rename'])
    })
  })
})

describe('doc:importPdf', () => {
  it('keeps a local copy, marks the attachment and appends it to the cache', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      const doc = (await invoke('doc:importPdf', 'paper.pdf', bytes('imported pdf'), {})) as Doc
      expect(doc.localPdf).toBeTruthy()
      expect(doc.file_attached).toBe(true)
      expect(fs.readFileSync(doc.localPdf!, 'utf8')).toBe('imported pdf')
      expect(stub.state.saved).toHaveLength(1)
      expect(stub.state.saved[0]?.docs.map((d) => d.id)).toContain('new-1')
      expect(stub.state.indexed).toHaveLength(1)
    })
  })

  it('does not invent a local PDF when the upload body was empty', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      const doc = (await invoke('doc:importPdf', 'paper.pdf', bytes(''), {})) as Doc
      expect(doc.localPdf).toBeUndefined()
      expect(fs.readdirSync(dir)).toEqual([])
      expect(stub.state.indexed).toHaveLength(1)
    })
  })

  it('two imports of the same file keep both sets of bytes', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      const a = (await invoke('doc:importPdf', 'paper.pdf', bytes('first'), {})) as Doc
      const b = (await invoke('doc:importPdf', 'paper.pdf', bytes('second'), {})) as Doc
      expect(a.localPdf).not.toBe(b.localPdf)
      expect(fs.readFileSync(a.localPdf!, 'utf8')).toBe('first')
      expect(fs.readFileSync(b.localPdf!, 'utf8')).toBe('second')
    })
  })
})

describe('the cloud doors refuse unbounded shapes before any work starts', () => {
  it('doc:patch refuses an oversized body before the cloud call and the library write', async () => {
    stub.state.patch = async () => { throw new Error('the cloud was called') }
    await expect(
      invoke('doc:patch', 'd1', { abstract: 'x'.repeat(300_000) })
    ).rejects.toThrow('cloud input refused')
    expect(stub.state.saved).toHaveLength(0)
    expect(stub.state.docs).toEqual([{ id: 'd1', title: 'Paper' }])
  })

  it('doc:patch refuses a prototype-shaped key and still allows an ordinary edit', async () => {
    await expect(
      invoke('doc:patch', 'd1', JSON.parse('{"__proto__":{"x":1}}'))
    ).rejects.toThrow('cloud input refused')
    stub.state.patch = async (id) => ({ id, title: 'Renamed' } as Doc)
    await expect(invoke('doc:patch', 'd1', { title: 'Renamed' })).resolves.toMatchObject({
      title: 'Renamed'
    })
  })

  it('doc:importPdf refuses a huge guessed DOI before the upload', async () => {
    await expect(
      invoke('doc:importPdf', 'paper.pdf', bytes('pdf'), { doi: 'x'.repeat(600) })
    ).rejects.toThrow('cloud input refused')
    expect(stub.state.saved).toHaveLength(0)
    expect(stub.state.indexed).toHaveLength(0)
  })

  it('doc:importPdf still accepts a normal identifier pair', async () => {
    await withTmpDir(async (dir) => {
      stub.state.pdfDir = dir
      stub.state.created = { id: 'new-1', title: 'Paper', identifiers: { doi: '10.1/old' } }
      const doc = (await invoke('doc:importPdf', 'paper.pdf', bytes('pdf'), {
        doi: '10.1/old', arxiv: '2401.00001'
      })) as Doc
      expect(doc.id).toBe('new-1')
      expect(stub.state.saved).toHaveLength(1)
    })
  })

  it('pdf:download refuses a bad id without putting it in the in-flight map', async () => {
    const answer = await invoke('pdf:download', 'x'.repeat(300))
    expect(answer).toEqual({ ok: false, error: 'cloud input refused' })
    expect(stub.state.saved).toHaveLength(0)
    // A legal id still takes the ordinary path on the same handler.
    const good = await invoke('pdf:download', 'd1')
    expect(good).toMatchObject({ ok: true })
  })
})

describe('pdf:reattach needs a readable folder', () => {
  it('leaves the library untouched when the listing failed', async () => {
    stub.state.docs = [
      { id: 'd1', title: 'Paper', localPdf: '/papers/paper.pdf' },
      { id: 'd2', title: 'Other', localPdf: '/papers/other.pdf' }
    ]
    stub.state.pdfListing = { ok: false, names: [], error: new Error('EACCES') }
    const answer = await invoke('pdf:reattach')
    expect(answer).toEqual({ error: 'pdf folder could not be listed' })
    expect(stub.state.saved).toHaveLength(0)
    expect(stub.state.docs.map((d) => d.localPdf)).toEqual([
      '/papers/paper.pdf',
      '/papers/other.pdf'
    ])
  })

  it('re-matches and writes when the folder was really read', async () => {
    stub.state.docs = [{ id: 'd1', title: 'Paper', localPdf: '/papers/paper.pdf' }]
    stub.state.pdfListing = { ok: true, names: ['Paper.pdf'] }
    const answer = await invoke('pdf:reattach')
    expect(Array.isArray(answer)).toBe(true)
    expect(stub.state.saved).toHaveLength(1)
  })
})
