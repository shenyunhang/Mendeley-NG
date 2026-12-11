import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { claimRenameTargets, type RenameClaim } from '../shared/renameClaims'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const norm = (p: string) => path.posix.normalize(p.replace(/\\/g, '/'))
const row = (id: string, from: string, to: string): RenameClaim<string> => ({
  doc: id,
  from,
  to
})

describe('claimRenameTargets', () => {
  it('leaves an ordinary plan untouched and in order', () => {
    const plan = [
      row('a', '/lib/A.pdf', '/lib/Alpha.pdf'),
      row('b', '/lib/B.pdf', '/lib/Beta.pdf'),
      row('c', '/lib/C.pdf', '/lib/Gamma.pdf')
    ]
    const got = claimRenameTargets(plan, norm)
    expect(got.claims).toEqual(plan)
    expect(got.skipped).toBe(0)
  })

  it('gives a contested target to the first row only', () => {
    const plan = [
      row('a', '/lib/A.pdf', '/lib/Smith-2020.pdf'),
      row('b', '/lib/B.pdf', '/lib/Smith-2020.pdf'),
      row('c', '/lib/C.pdf', '/lib/Smith-2020.pdf')
    ]
    const got = claimRenameTargets(plan, norm)
    expect(got.claims.map((c) => c.doc)).toEqual(['a'])
    expect(got.skipped).toBe(2)
  })

  it('treats names that differ only in case as one name', () => {
    const got = claimRenameTargets(
      [
        row('a', '/lib/A.pdf', '/lib/Smith.pdf'),
        row('b', '/lib/B.pdf', '/lib/smith.PDF')
      ],
      norm
    )
    expect(got.claims.map((c) => c.doc)).toEqual(['a'])
    expect(got.skipped).toBe(1)
  })

  it('refuses a target that is still another paper current name', () => {
    // A->B, B->C: the old serial loop answered this one way only when A
    // happened to come first. The claim step makes that answer stable.
    const got = claimRenameTargets(
      [
        row('a', '/lib/A.pdf', '/lib/B.pdf'),
        row('b', '/lib/B.pdf', '/lib/C.pdf')
      ],
      norm
    )
    expect(got.claims.map((c) => c.doc)).toEqual(['b'])
    expect(got.skipped).toBe(1)
  })

  it('keeps the chain answer the same when the rows are reversed', () => {
    const plan = [
      row('b', '/lib/B.pdf', '/lib/C.pdf'),
      row('a', '/lib/A.pdf', '/lib/B.pdf')
    ]
    const got = claimRenameTargets(plan, norm)
    expect(got.claims.map((c) => c.doc)).toEqual(['b'])
    expect(got.skipped).toBe(1)
  })

  it('does not claim a name another row is about to vacate twice', () => {
    const got = claimRenameTargets(
      [
        row('a', '/lib/A.pdf', '/lib/X.pdf'),
        row('b', '/lib/B.pdf', '/lib/x.pdf'),
        row('c', '/lib/C.pdf', '/lib/Z.pdf')
      ],
      norm
    )
    expect(got.claims.map((c) => c.doc)).toEqual(['a', 'c'])
    expect(got.skipped).toBe(1)
  })

  it('handles an empty plan and normalises mismatched separators', () => {
    expect(claimRenameTargets([], norm)).toEqual({ claims: [], skipped: 0 })
    const got = claimRenameTargets(
      [
        row('a', 'C:\\lib\\A.pdf', 'C:\\lib\\Smith.pdf'),
        row('b', 'C:/lib/B.pdf', 'C:/lib/Smith.pdf')
      ],
      norm
    )
    expect(got.claims.map((c) => c.doc)).toEqual(['a'])
    expect(got.skipped).toBe(1)
  })
})

describe('the apply phase', () => {
  it('claims before the pool, keeps the pool bounded, and still yields', () => {
    const src = read('electron/main/ipc/files.ts')
    expect(src).toContain('claimRenameTargets(plan, path.normalize)')
    expect(src).toContain('RENAME_APPLY_LANES')
    expect(src).toContain('parallelInOrder(claims, RENAME_APPLY_LANES')
    expect(src).toContain('RENAME_YIELD_EVERY')
    expect(src).toContain('(i + 1) % RENAME_YIELD_EVERY')
    expect(src).not.toContain('fs.renameSync(')
    expect(src).toContain('draft.replaceDoc(id, (d) => ({ ...d, localPdf: to }))')
    expect(src).toContain('if (row) moved.push(row)')
    expect(src).not.toContain('moved = lib.docs.filter')
    expect(src).toContain('indexAddedMany(moved)')
  })
})
