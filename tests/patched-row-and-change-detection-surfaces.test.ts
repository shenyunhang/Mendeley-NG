import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { patchedRow } from '../shared/patchedRow'
import {
  createLibraryWriteDraft,
  libraryWriteChanged
} from '../shared/libraryWriteDraft'
import type { Doc } from '../shared/types'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const row = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, ...extra })

/**
 * Two answers that used to be guessed from the shape of the call instead of
 * the state it was applied to: what a cloud PATCH leaves behind on an empty
 * cache, and whether a queued mutator actually changed anything at all.
 */
describe('a patch reply is a row when there is no row', () => {
  it('merges into the existing row and keeps local-only fields', () => {
    const existing = row('d1', { title: 'Old', localPdf: 'paper.pdf' })
    const updated = row('d1', { title: 'New', year: 2024 })
    expect(patchedRow(existing, updated)).toEqual({
      id: 'd1', title: 'New', year: 2024, localPdf: 'paper.pdf'
    })
    expect(patchedRow(existing, updated)).not.toBe(existing)
    expect(existing.title).toBe('Old')
  })

  it('is the reply itself when the local cache has never seen the id', () => {
    const updated = row('new-1', { title: 'Fresh' })
    const made = patchedRow(undefined, updated)
    expect(made).toEqual(updated)
    expect(made).not.toBe(updated)
    expect(patchedRow(null as unknown as undefined, updated)).toEqual(updated)
  })
})

describe('only a real change is worth a whole-file write', () => {
  const before = () => ({ docs: [row('a')], folders: [] as unknown[] })

  it('answers on references and on the indexed write count', () => {
    const start = before()
    const same = { docs: start.docs, folders: start.folders }
    expect(libraryWriteChanged(start, same, 3, 3)).toBe(false)
    expect(libraryWriteChanged(start, same, 3, 4)).toBe(true)
    // a new array over the same rows is what filter/map mutators produce
    expect(libraryWriteChanged(start, { ...same, docs: [...start.docs] }, 3, 3)).toBe(false)
    expect(libraryWriteChanged(start, { ...same, docs: [{ ...start.docs[0]! }] }, 3, 3)).toBe(true)
    expect(libraryWriteChanged(start, { ...same, folders: [{}] }, 3, 3)).toBe(true)
    // a rollback cannot leave the count above its starting point
    expect(libraryWriteChanged(start, same, 3, 2)).toBe(false)
  })

  it('counts cells, appends and removals but not identity answers', () => {
    const lib = { docs: [row('a'), row('b')], folders: [] as unknown[] }
    const draft = createLibraryWriteDraft(lib)
    expect(draft.writes()).toBe(0)
    draft.begin()
    draft.replaceDoc('a', (d) => d)
    draft.commit()
    expect(draft.writes()).toBe(0)

    draft.begin()
    draft.replaceDoc('a', (d) => ({ ...d, title: 'Changed' }))
    draft.replaceDoc('missing', (d) => ({ ...d, title: 'No' }))
    draft.replaceDoc('b', (d) => d)
    draft.commit()
    expect(draft.writes()).toBe(1)
    expect(lib.docs[0]?.title).toBe('Changed')

    draft.begin()
    draft.addDoc(row('c'))
    draft.commit()
    expect(draft.writes()).toBe(2)
    expect(draft.removeDoc('c')).toBe(true)
    expect(draft.writes()).toBe(3)
    expect(draft.removeDoc('not-there')).toBe(false)
    expect(draft.writes()).toBe(3)
  })

  it('rolls a thrown mutator back to the count it started with', () => {
    const lib = { docs: [row('a')] }
    const draft = createLibraryWriteDraft(lib)
    draft.begin()
    draft.replaceDoc('a', (d) => ({ ...d, title: 'Doomed' }))
    draft.rollback()
    expect(draft.writes()).toBe(0)
    expect(lib.docs[0]?.title).toBeUndefined()
    draft.begin()
    draft.replaceDoc('a', (d) => ({ ...d, title: 'Kept' }))
    draft.commit()
    expect(draft.writes()).toBe(1)
    draft.begin()
    draft.replaceDoc('a', (d) => ({ ...d, title: 'Also doomed' }))
    draft.rollback()
    expect(draft.writes()).toBe(1)
  })
})

describe('the wiring decides from the state, not from the call', () => {
  it('the PATCH handler appends a missing row and replaces an existing one', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain("import { patchedRow } from '../../../shared/patchedRow'")
    expect(docs).toContain('const found = draft.docById(id)')
    expect(docs).toContain('const row = patchedRow(found, updated)')
    expect(docs).toContain('if (found) draft.replaceDoc(id, () => row)')
    expect(docs).toContain('else draft.addDoc(row)')
    expect(docs).not.toContain('draft.replaceDoc(id, (d) => ({ ...d, ...updated }))')
  })

  it('the queue asks whether the batch changed before writing', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('libraryWriteChanged,')
    expect(store).toContain('const writesBefore = draft.writes()')
    expect(store).toContain(
      'if (libraryWriteChanged(before, lib, writesBefore, draft.writes())) changed = true'
    )
    expect(store).toContain('if (changed) await atomicWriteLibraryAsync(lib)')
    expect(store).not.toMatch(/^\s+changed = true$/m)
  })

  it('both behaviours have a real test, not only a source assertion', () => {
    expect(read('tests/main-ipc-files.test.ts'))
      .toContain("describe('doc:patch before the first sync'")
    expect(read('tests/library-write-queue.test.ts'))
      .toContain("describe('a batch that changes nothing'")
  })
})
