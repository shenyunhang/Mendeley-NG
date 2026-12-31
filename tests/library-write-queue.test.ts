import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { patchedRow } from '../shared/patchedRow'
import { reconcileSyncWrite } from '../shared/libraryReconcile'
import { syncAnswerChanged } from '../shared/syncWriteChanged'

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

describe('a batch that changes nothing', () => {
  it('does not stringify or rename the twelve-megabyte table', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    const rename = vi.spyOn(fsp, 'rename')
    const before = fs.readFileSync(file, 'utf8')
    await mod.queueLibraryWrite((_lib, draft) => {
      // `folder:add` for a paper already in that folder returns the same row.
      draft.replaceDoc('a', (d) => d)
      // A PATCH for a row the local cache does not have cannot replace it.
      draft.replaceDoc('missing', (d) => ({ ...d, title: 'No' }))
    })
    expect(write).not.toHaveBeenCalled()
    expect(rename).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
  })

  it('still writes once when the same batch has a real edit', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    await Promise.all([
      mod.queueLibraryWrite((_lib, draft) => {
        draft.replaceDoc('a', (d) => d)
      }),
      mod.queueLibraryWrite((_lib, draft) => {
        draft.replaceDoc('a', (d) => ({ ...d, title: 'Changed' }))
      })
    ])
    expect(write).toHaveBeenCalledTimes(1)
    expect(readFile().docs[0]?.title).toBe('Changed')
  })

  it('a cloud PATCH that echoes the row does not rewrite the file', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    const rename = vi.spyOn(fsp, 'rename')
    const before = fs.readFileSync(file, 'utf8')
    const found = mod.loadLibrarySnapshot()?.docs[0]
    const echo = patchedRow(found, { ...doc('a'), title: 'a' })
    expect(echo).toBe(found)
    await mod.queueLibraryWrite((_lib, draft) => {
      draft.replaceDoc('a', () => echo)
    })
    expect(write).not.toHaveBeenCalled()
    expect(rename).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
  })

  it('a cloud PATCH that really changes a field writes once', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    const found = mod.loadLibrarySnapshot()?.docs[0]
    const changed = patchedRow(found, { ...doc('a'), title: 'New title' })
    expect(changed).not.toBe(found)
    await mod.queueLibraryWrite((_lib, draft) => {
      draft.replaceDoc('a', () => changed)
    })
    expect(write).toHaveBeenCalledTimes(1)
    expect(readFile().docs[0]?.title).toBe('New title')
  })

  it('does not count a mutator that threw halfway through', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    await expect(mod.queueLibraryWrite((_lib, draft) => {
      draft.replaceDoc('a', (d) => ({ ...d, title: 'Doomed' }))
      throw new Error('bad edit')
    })).rejects.toThrow('bad edit')
    expect(write).not.toHaveBeenCalled()
    expect(readFile().docs[0]?.title).toBe('a')
  })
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

  it.each([true, false])('只为修正未来水位整写一次，空库：%s', async (empty) => {
    const rows = empty ? { docs: [], folders: [] } : readFile()
    fs.writeFileSync(file, JSON.stringify({ ...rows, syncedAt: '2099-02-01T00:00:00.000Z' }))
    const write = vi.spyOn(fsp, 'writeFile')
    const rename = vi.spyOn(fsp, 'rename')
    const pull = (syncedAt: string) => mod.saveLibraryFromSync((current) => ({
      docs: [...current.docs], folders: [...current.folders], trashedIds: ['gone'], syncedAt
    }))
    const repaired = '2026-01-01T00:00:00.000Z'
    expect((await pull(repaired)).trashedIds).toEqual(['gone'])
    expect(readFile()).toEqual({ ...rows, syncedAt: repaired })
    expect(mod.loadLibrarySnapshot()?.syncedAt).toBe(repaired)

    await pull('2026-01-01T00:10:00.000Z')
    expect(readFile().syncedAt).toBe(repaired)
    expect(write).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledTimes(1)
  })

  it.each(['not-a-date', ''])('把不可解析的水位 %j 修成合法时间戳，且只写一次', async (stamp) => {
    const rows = readFile()
    fs.writeFileSync(file, JSON.stringify({ ...rows, syncedAt: stamp }))
    const write = vi.spyOn(fsp, 'writeFile')
    const rename = vi.spyOn(fsp, 'rename')
    const pull = (syncedAt: string) => mod.saveLibraryFromSync((current) => ({
      docs: [...current.docs], folders: [...current.folders], trashedIds: [], syncedAt
    }))
    const repaired = '2026-01-01T00:00:00.000Z'
    await pull(repaired)
    expect(readFile().syncedAt).toBe(repaired)
    expect(mod.loadLibrarySnapshot()?.syncedAt).toBe(repaired)
    // A normal forward move on the next quiet pull must not pay a second write.
    await pull('2026-01-01T00:10:00.000Z')
    expect(readFile().syncedAt).toBe(repaired)
    expect(write).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledTimes(1)
  })

  it('文件夹重取同值时不写库，真实移动才写一次并推进水位', async () => {
    const before = mod.loadLibrarySnapshot()!
    const write = vi.spyOn(fsp, 'writeFile')
    const rename = vi.spyOn(fsp, 'rename')
    const syncedAt = '2026-03-03T00:00:00.000Z'
    const pull = (parent_id?: string) => mod.saveLibraryFromSync((current) => ({
      docs: [...current.docs],
      folders: reconcileSyncWrite({
        started: before.folders, current: current.folders, trashedIds: new Set(),
        proposed: [{ name: 'Folder', id: 'f1', parent_id }]
      }),
      trashedIds: ['gone'], syncedAt
    }))
    const quiet = await pull()
    expect(quiet.folders[0]).toBe(before.folders[0])
    expect(quiet.trashedIds).toEqual(['gone'])
    expect(readFile().syncedAt).toBe(before.syncedAt)
    expect(write).not.toHaveBeenCalled()
    expect(rename).not.toHaveBeenCalled()

    await pull('parent')
    expect(write).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledTimes(1)
    expect(readFile()).toMatchObject({ folders: [{ id: 'f1', parent_id: 'parent' }], syncedAt })
  })

  it('文件夹增删、重排、嵌套值变动或超过比较深度均不能跳写', () => {
    const a = { id: 'a', extra: { count: 1 } }, b = { id: 'b' }
    const current = { docs: [], folders: [a, b] }
    for (const folders of [[a], [a, b, { id: 'c' }], [b, a], [{ id: 'a', extra: { count: 2 } }, b]]) {
      expect(syncAnswerChanged(current, { docs: [], folders })).toBe(true)
    }
    const deep = () => ({ docs: [], folders: [{ id: 'a', extra: { a: { b: { c: {} } } } }] })
    expect(syncAnswerChanged(deep(), deep())).toBe(true)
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
    // The reconcile answered with the very rows already on disk, so the
    // no-op gate skips the twelve-megabyte write. The watermark stays where
    // it was; the next incremental pull asks with a sixty-second overlap and
    // advances it as soon as there is a real change to write.
    expect(readFile().syncedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('the same note and the same page do not rename their files', async () => {
    const notes = path.join(m.dir, 'library', 'notes.json')
    const reading = path.join(m.dir, 'library', 'reading.json')
    await mod.setNoteAsync('paper', '  First note  ')
    await mod.setReadingAsync('paper', 4)
    expect(JSON.parse(fs.readFileSync(notes, 'utf8'))).toEqual({ paper: 'First note' })
    expect(JSON.parse(fs.readFileSync(reading, 'utf8'))).toEqual({ paper: 4 })
    const noteStamp = fs.statSync(notes, { bigint: true }).mtimeNs
    const readStamp = fs.statSync(reading, { bigint: true }).mtimeNs
    // Let the filesystem clock move so a real rename would be visible.
    await new Promise<void>((r) => setTimeout(r, 20))
    await mod.setNoteAsync('paper', 'First note')
    await mod.setReadingAsync('paper', 4)
    expect(fs.statSync(notes, { bigint: true }).mtimeNs).toBe(noteStamp)
    expect(fs.statSync(reading, { bigint: true }).mtimeNs).toBe(readStamp)
    await mod.setNoteAsync('paper', 'Changed')
    await mod.setReadingAsync('paper', 5)
    expect(JSON.parse(fs.readFileSync(notes, 'utf8'))).toEqual({ paper: 'Changed' })
    expect(JSON.parse(fs.readFileSync(reading, 'utf8'))).toEqual({ paper: 5 })
    await mod.setNoteAsync('paper', '   ')
    expect(JSON.parse(fs.readFileSync(notes, 'utf8'))).toEqual({})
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

describe('edits queued in one turn share a single disk write', () => {
  it('writes the whole 12 MB library once for a batch of small edits', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc(`b${i}`)] })
      )
    )
    expect(write).toHaveBeenCalledTimes(1)
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', ...Array.from({ length: 20 }, (_, i) => `b${i}`)])
    expect(readFile().syncedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('a mutator that throws rejects only its own caller inside a batch', async () => {
    const results = await Promise.allSettled([
      mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('one')] }),
      mod.queueLibraryWrite(() => { throw new Error('bad edit') }),
      mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('three')] })
    ])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(results[1]).toMatchObject({ reason: expect.objectContaining({ message: 'bad edit' }) })
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'one', 'three'])
    await mod.queueLibraryWrite((lib) => { lib.docs = [...lib.docs, doc('after')] })
    expect(readFile().docs.map((d) => d.id)).toEqual(['a', 'one', 'three', 'after'])
  })

  it('keeps a pull queued between two batches in the same order as before', async () => {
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
  })
})

describe('a batch shares one indexed draft', () => {
  it('applies cell writes by id and rolls back only the mutator that threw', async () => {
    const results = await Promise.allSettled([
      mod.queueLibraryWrite((_lib, draft) => {
        draft.replaceDoc('a', (d) => ({ ...d, title: 'first' }))
      }),
      mod.queueLibraryWrite((_lib, draft) => {
        draft.replaceDoc('a', (d) => ({ ...d, title: 'doomed' }))
        throw new Error('bad edit')
      }),
      mod.queueLibraryWrite((_lib, draft) => {
        draft.replaceDoc('a', (d) => ({ ...d, title: 'third' }))
        draft.addDoc(doc('extra'))
      })
    ])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(readFile().docs.map((d) => [d.id, d.title]))
      .toEqual([['a', 'third'], ['extra', 'extra']])
  })

  it('a long batch with yields still writes the library exactly once', async () => {
    const write = vi.spyOn(fsp, 'writeFile')
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        mod.queueLibraryWrite((_lib, draft) => {
          draft.replaceDoc('a', (d) => ({ ...d, title: `pass ${i}` }))
        })
      )
    )
    expect(write).toHaveBeenCalledTimes(1)
    expect(readFile().docs[0]?.title).toBe('pass 24')
    expect(readFile().docs).toHaveLength(1)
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
