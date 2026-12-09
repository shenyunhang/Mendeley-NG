import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The 12 MB library write is now a single queue of async atomic renames.
 * These cases cover the three things such a queue must get right: two edits
 * queued at once must both survive, a failed job must not poison the chain,
 * and a local edit must never advance the incremental watermark.
 */
const m = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => m.dir }
}))

let mod!: typeof import('../electron/main/store')
let file = ''

const doc = (id: string, title = id) => ({ id, title, folder_uuids: [] as string[] })
const readFile = () => JSON.parse(fs.readFileSync(file, 'utf8')) as {
  docs: { id: string; title: string; folder_uuids?: string[] }[]
  folders: { id: string; name: string }[]
  syncedAt: string
}

beforeEach(async () => {
  vi.resetModules()
  m.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-write-queue-'))
  file = path.join(m.dir, 'library', 'library.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ docs: [doc('a')], folders: [{ id: 'f1', name: 'Folder' }], syncedAt: '2026-01-01T00:00:00.000Z' }),
    'utf8'
  )
  mod = await import('../electron/main/store')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(m.dir, { recursive: true, force: true })
})

describe('queued library writes', () => {
  it('two edits queued at once both land, because each reads at the queue head', async () => {
    await Promise.all([
      mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('b')] }),
      mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('c')] })
    ])
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'b', 'c'])
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('a mutator replaces rows instead of reaching into the read cache', async () => {
    const seen = mod.loadLibrarySnapshot()
    await mod.queueLibraryWrite((lib) => {
      lib.docs = lib.docs.map((d) => ({ ...d, folder_uuids: ['f1'] }))
    })
    expect(readFile().docs[0]?.folder_uuids).toEqual(['f1'])
    expect(seen?.docs[0]?.folder_uuids).toEqual([])
  })

  it('keeps the incremental watermark on a local write and only a pull advances it', async () => {
    await mod.queueLibraryWrite((lib) => { lib.folders = [...lib.folders, { id: 'f2', name: 'New' }] })
    expect(readFile().syncedAt).toBe('2026-01-01T00:00:00.000Z')
    const cursor = '2026-02-02T00:00:00.000Z'
    await mod.saveLibraryFromSync(() => ({ docs: [doc('pulled')], folders: [], trashedIds: [], syncedAt: cursor }))
    expect(readFile().syncedAt).toBe(cursor)
    expect(readFile().docs.map((d) => d.id)).toEqual(['pulled'])
  })

  it('a pull reconcile sees the local edit that landed while it waited in the queue', async () => {
    const first = mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('local')] })
    let seen: string[] = []
    const pull = mod.saveLibraryFromSync((current) => {
      seen = current.docs.map((d) => d.id)
      return {
        docs: current.docs,
        folders: current.folders,
        trashedIds: [],
        syncedAt: '2026-03-03T00:00:00.000Z'
      }
    })
    const answer = await Promise.all([first, pull]).then(([, r]) => r)
    // The old shape reconciled outside the queue and enqueued a fixed answer;
    // `local` would have been in neither `seen` nor the written file.
    expect(seen).toEqual(['a', 'local'])
    expect(answer.docs.map((d) => d.id)).toEqual(['a', 'local'])
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'local'])
    expect(readFile().syncedAt).toBe('2026-03-03T00:00:00.000Z')
  })

  it('a reconcile that throws reports it without writing or poisoning the queue', async () => {
    await expect(
      mod.saveLibraryFromSync(() => { throw new Error('bad reconcile') })
    ).rejects.toThrow('bad reconcile')
    await mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('after')] })
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'after'])
    expect(readFile().syncedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('a failed job reports the failure and does not poison a later write', async () => {
    await expect(
      mod.queueLibraryWrite(() => { throw new Error('bad edit') })
    ).rejects.toThrow('bad edit')
    await mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('after')] })
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'after'])
  })

  it('never replaces an unreadable existing library', async () => {
    fs.writeFileSync(file, '{"docs":', 'utf8')
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    await expect(mod.queueLibraryWrite((lib) => { lib.docs = [] })).rejects.toThrow('library.json')
    expect(fs.readFileSync(file, 'utf8')).toBe('{"docs":')
  })

  it('the first write creates the file with the epoch watermark', async () => {
    fs.rmSync(file)
    await mod.queueLibraryWrite((lib) => { lib.docs = [doc('first')] })
    expect(readFile().docs.map((d) => d.id)).toEqual(['first'])
    expect(readFile().syncedAt).toBe(new Date(0).toISOString())
  })

  it('the queue serialises with a pull that arrives between two edits', async () => {
    const first = mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('local')] })
    const pull = mod.saveLibraryFromSync((current) => ({
      docs: [doc('cloud')],
      folders: current.folders,
      trashedIds: [],
      syncedAt: '2026-03-03T00:00:00.000Z'
    }))
    const last = mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('after-pull')] })
    await Promise.all([first, pull, last])
    expect(readFile().docs.map((d) => d.id)).toEqual(['cloud', 'after-pull'])
    expect(readFile().syncedAt).toBe('2026-03-03T00:00:00.000Z')
  })
})

describe('the write path leaves the main thread free', () => {
  it('uses async disk IO and one queue for every library writer', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'electron/main/store.ts'), 'utf8')
    expect(src).toContain('await fsp.writeFile(tmp, text')
    expect(src).toContain('await fsp.rename(tmp, file)')
    expect(src).toContain('libraryWrites = run.then(() => {}, () => {})')
    const docsIpc = fs.readFileSync(path.join(process.cwd(), 'electron/main/ipc/docs.ts'), 'utf8')
    const filesIpc = fs.readFileSync(path.join(process.cwd(), 'electron/main/ipc/files.ts'), 'utf8')
    for (const src of [docsIpc, filesIpc]) {
      expect(src).toContain('await queueLibraryWrite(')
      expect(src).not.toContain('saveLibrary(')
      expect(src).not.toContain('ensureLibrary()')
    }
  })
})
