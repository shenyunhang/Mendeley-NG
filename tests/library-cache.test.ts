import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Annotation } from '../shared/types'

/**
 * `store.ts` now keeps the parsed library behind a file-identity check.
 * These cases cover the three ways such a cache can lie: a file changed by
 * another writer, an edit made locally but never saved, and a write performed
 * by this process. The first read is also asserted to be the only large parse.
 */
const m = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => m.dir }
}))

let mod!: typeof import('../electron/main/store')
let file = ''

const docs = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `id-${i}`,
  title: `Paper ${i}`,
  folder_uuids: [] as string[]
}))

function writeLib(n: number, syncedAt = '2026-01-01T00:00:00.000Z') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ docs: docs(n), folders: [{ id: 'f1', name: 'Folder' }], syncedAt }),
    'utf8'
  )
}

beforeEach(async () => {
  vi.resetModules()
  m.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-cache-'))
  file = path.join(m.dir, 'library', 'library.json')
  mod = await import('../electron/main/store')
  writeLib(40)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(m.dir, { recursive: true, force: true, maxRetries: 4 })
})

describe('stamp-checked library cache', () => {
  it('parses the large file once across repeated reads', () => {
    const spy = vi.spyOn(JSON, 'parse')
    const a = mod.loadLibrary()
    const b = mod.loadLibrary()
    const c = mod.loadLibrary()
    expect(a?.docs).toHaveLength(40)
    expect(b).toEqual(a)
    expect(c).toEqual(a)
    const bigParses = spy.mock.calls.filter(
      ([raw]) => typeof raw === 'string' && raw.length > 1000
    )
    expect(bigParses).toHaveLength(1)
  })

  it('reparses when another writer changes the file', () => {
    expect(mod.loadLibrary()?.docs).toHaveLength(40)
    writeLib(7)
    expect(mod.loadLibrary()?.docs).toHaveLength(7)
  })

  it('reparses a same-size edit with a newer timestamp', () => {
    const first = mod.loadLibrary()
    expect(first?.docs[0]?.title).toBe('Paper 0')
    const raw = fs.readFileSync(file, 'utf8')
    // Same byte length, different content: only the timestamp can tell them
    // apart, which is why the stamp uses nanoseconds rather than milliseconds.
    const changed = raw.replace('Paper 0', 'Paper X')
    expect(changed).toHaveLength(raw.length)
    fs.writeFileSync(file, changed, 'utf8')
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    expect(mod.loadLibrary()?.docs[0]?.title).toBe('Paper X')
  })

  it('does not let an unsaved local edit linger in the cache', () => {
    const a = mod.loadLibrary()!
    a.docs[0]!.title = 'unsaved edit'
    a.docs[0]!.folder_uuids!.push('f1')
    const b = mod.loadLibrary()!
    expect(b.docs[0]?.title).toBe('Paper 0')
    expect(b.docs[0]?.folder_uuids).toEqual([])
  })

  it('drops the entry on its own write and keeps the watermark', () => {
    const a = mod.loadLibrary()!
    mod.saveLibrary(docs(3), a.folders)
    const b = mod.loadLibrary()!
    expect(b.docs).toHaveLength(3)
    expect(b.syncedAt).toBe(a.syncedAt)
  })

  it('a write does not make the next read parse the rows it just serialised', () => {
    expect(mod.loadLibrary()?.docs).toHaveLength(40)
    mod.saveLibrary(docs(9), [{ id: 'f1', name: 'Folder' }])
    const spy = vi.spyOn(JSON, 'parse')
    expect(mod.loadLibrary()?.docs).toHaveLength(9)
    expect(mod.loadLibrarySnapshot()?.docs[3]?.title).toBe('Paper 3')
    expect(mod.libraryDocById('id-7')?.title).toBe('Paper 7')
    expect(spy.mock.calls.filter(
      ([raw]) => typeof raw === 'string' && raw.length > 1000
    )).toHaveLength(0)
  })

  it('an external writer still misses the refilled cache', () => {
    mod.saveLibrary(docs(9), [])
    expect(mod.loadLibrary()?.docs).toHaveLength(9)
    writeLib(3)
    expect(mod.loadLibrary()?.docs).toHaveLength(3)
  })

  it('a queued edit leaves a usable indexed cache behind', async () => {
    expect(mod.loadLibrary()?.docs).toHaveLength(40)
    await mod.queueLibraryWrite((_lib, draft) => {
      draft.replaceDoc('id-5', (d) => ({ ...d, title: 'Changed' }))
    })
    const spy = vi.spyOn(JSON, 'parse')
    expect(mod.libraryDocById('id-5')?.title).toBe('Changed')
    expect(mod.loadLibrarySnapshot()?.docs).toHaveLength(40)
    expect(spy.mock.calls.filter(
      ([raw]) => typeof raw === 'string' && raw.length > 1000
    )).toHaveLength(0)
  })

  it('a completed pull leaves its own answer cached', async () => {
    await mod.saveLibraryFromSync(() => ({
      docs: docs(2), folders: [], trashedIds: [], syncedAt: '2026-02-02T00:00:00.000Z'
    }))
    const spy = vi.spyOn(JSON, 'parse')
    expect(mod.loadLibrarySnapshot()?.docs).toHaveLength(2)
    expect(mod.libraryDocById('id-1')?.title).toBe('Paper 1')
    expect(spy.mock.calls.filter(
      ([raw]) => typeof raw === 'string' && raw.length > 1000
    )).toHaveLength(0)
  })

  it('answers null for a missing or malformed cache', () => {
    expect(mod.loadLibrary()?.docs).toHaveLength(40)
    fs.writeFileSync(file, '{"docs":null,"folders":null}', 'utf8')
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    expect(mod.loadLibrary()).toBeNull()
    fs.rmSync(file)
    expect(mod.loadLibrary()).toBeNull()
  })

  it('a library with an invalid UTF-8 byte inside a JSON string is never a valid snapshot', () => {
    expect(mod.loadLibrarySnapshot()?.docs).toHaveLength(40)
    const bytes = Buffer.concat([
      Buffer.from('{"docs":[{"id":"d1","title":"'),
      Buffer.from([0xff]),
      Buffer.from('"}],"folders":[],"syncedAt":"2026-01-01T00:00:00.000Z"}')
    ])
    fs.writeFileSync(file, bytes)
    const future = new Date(Date.now() + 5000)
    fs.utimesSync(file, future, future)
    // Non-fatal decoding would answer a library whose title is U+FFFD here.
    expect(mod.loadLibrarySnapshot()).toBeNull()
    expect(mod.loadLibrary()).toBeNull()
    expect(() => mod.readLibraryForUpdate()).toThrow('library.json')
    expect(() => mod.saveLibrary([], [])).toThrow('library.json')
    expect(fs.readFileSync(file)).toEqual(bytes)
  })
})

describe('read-only library snapshots', () => {
  it('hands out the cached object itself, so repeated reads copy nothing', () => {
    const a = mod.loadLibrarySnapshot()
    const b = mod.loadLibrarySnapshot()
    expect(a).toBe(b)
    expect(a?.docs).toHaveLength(40)
    // The first snapshot above already parsed the file; these must not parse
    // it again, and must not walk the rows to build a copy either.
    const spy = vi.spyOn(JSON, 'parse')
    mod.loadLibrarySnapshot()
    mod.loadLibrarySnapshot()
    expect(
      spy.mock.calls.filter(([raw]) => typeof raw === 'string' && raw.length > 1000)
    ).toHaveLength(0)
  })

  it('loadLibrary still returns an editable copy that cannot reach the cache', () => {
    const snapshot = mod.loadLibrarySnapshot()!
    const editable = mod.loadLibrary()!
    expect(editable).not.toBe(snapshot)
    expect(editable.docs[0]).not.toBe(snapshot.docs[0])
    editable.docs[0]!.title = 'unsaved edit'
    editable.docs[0]!.folder_uuids!.push('f1')
    expect(snapshot.docs[0]?.title).toBe('Paper 0')
    expect(mod.loadLibrarySnapshot()?.docs[0]?.folder_uuids).toEqual([])
  })

  it('follows an external writer through the same stamp check', () => {
    expect(mod.loadLibrarySnapshot()?.docs).toHaveLength(40)
    writeLib(7)
    expect(mod.loadLibrarySnapshot()?.docs).toHaveLength(7)
  })
})

describe('ensureLibrary for first writes', () => {
  it('gives an empty library when the file is missing, and the first write creates it', () => {
    fs.rmSync(file)
    expect(mod.loadLibrary()).toBeNull()
    const empty = mod.ensureLibrary()
    expect(empty.docs).toEqual([])
    expect(empty.folders).toEqual([])
    expect(empty.syncedAt).toBe(new Date(0).toISOString())

    // A write handler edits the copy and persists it: a cache that did not
    // exist before must no longer answer null.
    empty.docs.push({ id: 'first', title: 'First' })
    mod.saveLibrary(empty.docs, empty.folders)
    expect(fs.existsSync(file)).toBe(true)
    const after = mod.loadLibrary()!
    expect(after.docs.map((d) => d.id)).toEqual(['first'])
    // The epoch watermark tells the next pull to do a full sync.
    expect(after.syncedAt).toBe(new Date(0).toISOString())
  })

  it.each(['{"docs":', '{"docs":[],"folders":null}'])('never replaces an unreadable existing library: %s', (damaged) => {
    fs.writeFileSync(file, damaged)
    expect(() => mod.readLibraryForUpdate()).toThrow('library.json')
    expect(() => mod.ensureLibrary()).toThrow('library.json')
    expect(() => mod.saveLibrary([], [])).toThrow('library.json')
    expect(fs.readFileSync(file, 'utf8')).toBe(damaged)
    writeLib(7)
    expect(mod.readLibraryForUpdate()?.docs).toHaveLength(7)
  })

  it('persists the pull start as the cursor even after the clock has moved on', async () => {
    const cursor = '2026-01-01T02:03:04.000Z'
    await mod.saveLibraryFromSync(() => ({ docs: docs(2), folders: [], trashedIds: [], syncedAt: cursor }))
    expect(mod.loadLibrarySnapshot()?.syncedAt).toBe(cursor)
  })

  it('returns the real cache, still behind the stamp check, when a file exists', () => {
    const a = mod.ensureLibrary()
    expect(a.docs).toHaveLength(40)
    writeLib(3)
    expect(mod.ensureLibrary().docs).toHaveLength(3)
  })
})

describe('one annotation row after an await', () => {
  const annFile = () => path.join(m.dir, 'library', 'annotations.json')
  const rows = (n: number): Annotation[] => Array.from({ length: n }, (_, i) => ({
    id: `a-${i}`,
    docId: `d-${i}`,
    page: 1,
    type: 'highlight',
    color: '#4a90d9',
    rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
    created: '2026-01-01T00:00:00.000Z',
    pos: [{ page: 1, x: 1, y: 2, w: 3, h: 4 }]
  }))

  it('finds one row by id without cloning the whole table', () => {
    fs.writeFileSync(annFile(), JSON.stringify(rows(200)), 'utf8')
    const spy = vi.spyOn(JSON, 'parse')
    const hit = mod.findAnnotation('a-137')
    expect(hit?.docId).toBe('d-137')
    expect(mod.findAnnotation('missing')).toBeUndefined()
    // The stamp check made one parse; 200 more calls do not parse anything.
    for (let i = 0; i < 200; i++) mod.findAnnotation('a-137')
    expect(spy.mock.calls.length).toBe(1)
    expect(spy.mock.calls[0]?.[0]).toBe(fs.readFileSync(annFile(), 'utf8'))
  })

  it('hands out a copy and still sees a write made during the await', () => {
    fs.writeFileSync(annFile(), JSON.stringify(rows(3)), 'utf8')
    const hit = mod.findAnnotation('a-1')!
    hit.remoteId = 'edited-in-memory'
    expect(mod.findAnnotation('a-1')?.remoteId).toBeUndefined()
    // A different process (or this one's save) changes the file stamp; the
    // next lookup must answer from the new table, not the cached one.
    const changed = rows(3)
    changed[1] = { ...changed[1]!, remoteId: 'R1' }
    fs.writeFileSync(annFile(), JSON.stringify(changed), 'utf8')
    const future = new Date(Date.now() + 4000)
    fs.utimesSync(annFile(), future, future)
    expect(mod.findAnnotation('a-1')?.remoteId).toBe('R1')
  })

  it('a save drops the index so the next lookup reads the written row', () => {
    const list = rows(2)
    mod.saveAnnotations(list)
    expect(mod.findAnnotation('a-0')?.id).toBe('a-0')
    mod.saveAnnotations([])
    expect(mod.findAnnotation('a-0')).toBeUndefined()
  })

  it('answers one paper from the by-document index with the old filter answer', () => {
    const list = rows(200)
    // Several marks on the same paper, in file order, and papers with none.
    list[3] = { ...list[3]!, docId: 'd-7' }
    list[17] = { ...list[17]!, docId: 'd-7' }
    list[91] = { ...list[91]!, docId: 'd-7', remoteId: 'R91' }
    fs.writeFileSync(annFile(), JSON.stringify(list), 'utf8')
    for (const id of ['d-7', 'd-137', 'd-199', 'not-there']) {
      expect(mod.annotationRowsByDoc(id).map((a) => a.id)).toEqual(
        list.filter((a) => a.docId === id).map((a) => a.id)
      )
    }
    // One stamp-checked parse serves the whole start-up pool: no paper walks
    // or re-parses the table to find its own handful of marks.
    const spy = vi.spyOn(JSON, 'parse')
    for (let i = 0; i < 200; i++) mod.annotationRowsByDoc(`d-${i}`)
    expect(spy.mock.calls.length).toBe(0)
  })

  it('the by-document index dies with the same stamp and write rules as by-id', () => {
    fs.writeFileSync(annFile(), JSON.stringify(rows(3)), 'utf8')
    expect(mod.annotationRowsByDoc('d-1')).toHaveLength(1)
    const changed = rows(3)
    changed[1] = { ...changed[1]!, docId: 'd-0' }
    fs.writeFileSync(annFile(), JSON.stringify(changed), 'utf8')
    const future = new Date(Date.now() + 4000)
    fs.utimesSync(annFile(), future, future)
    expect(mod.annotationRowsByDoc('d-1')).toEqual([])
    expect(mod.annotationRowsByDoc('d-0')).toHaveLength(2)
    mod.saveAnnotations([])
    expect(mod.annotationRowsByDoc('d-0')).toEqual([])
  })
})
