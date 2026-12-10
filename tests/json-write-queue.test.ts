import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { queueJsonWrite } from '../shared/jsonWriteQueue'

/**
 * The index checkpoints write the same file from more than one place.  A fixed
 * `.tmp` name plus two overlapping writes is the whole reason this queue
 * exists, so the cases below race real writes against each other.
 */
let dir = ''
let file = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-write-queue-'))
  file = path.join(dir, 'table.json')
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('queueJsonWrite', () => {
  it('serialises overlapping writes so the last one lands and no temp file is left', async () => {
    const writes = Array.from({ length: 12 }, (_, n) =>
      queueJsonWrite(file, { n, entries: 'x'.repeat(1000) })
    )
    await Promise.all(writes)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ n: 11, entries: 'x'.repeat(1000) })
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('does not poison the queue when one write fails', async () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const bad = queueJsonWrite(file, cyclic)
    await expect(bad).rejects.toThrow()
    await queueJsonWrite(file, { ok: true })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ok: true })
    expect(fs.existsSync(file + '.tmp')).toBe(false)
  })

  it('keeps different destinations independent', async () => {
    const other = path.join(dir, 'other.json')
    const first = queueJsonWrite(file, { a: 1 }, 2)
    const second = queueJsonWrite(other, { b: 2 }, '\t')
    await Promise.all([first, second])
    expect(fs.readFileSync(file, 'utf8')).toBe('{\n  "a": 1\n}')
    expect(fs.readFileSync(other, 'utf8')).toBe('{\n\t"b": 2\n}')
  })

  it('lets one destination keep its synchronous writer without sharing a temp file', async () => {
    const syncTmp = file + '.tmp'
    // Stand in for the synchronous atomicWriteJson that the start-up
    // annotation pass still uses on this destination.
    fs.writeFileSync(syncTmp, 'a half-written synchronous temp file', 'utf8')
    const asyncWrite = queueJsonWrite(file, { ok: true }, 1, '.queue.tmp')
    expect(fs.readFileSync(syncTmp, 'utf8')).toBe('a half-written synchronous temp file')
    await asyncWrite
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ok: true })
    expect(fs.existsSync(file + '.queue.tmp')).toBe(false)
    // The queue must not have touched the other writer's temp file.
    expect(fs.readFileSync(syncTmp, 'utf8')).toBe('a half-written synchronous temp file')
  })

  it('chains writes that use different suffixes for the same destination', async () => {
    await Promise.all([
      queueJsonWrite(file, { n: 1 }, undefined, '.a.tmp'),
      queueJsonWrite(file, { n: 2 }, undefined, '.b.tmp'),
      queueJsonWrite(file, { n: 3 }, undefined, '.a.tmp')
    ])
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ n: 3 })
    expect(fs.existsSync(file + '.a.tmp')).toBe(false)
    expect(fs.existsSync(file + '.b.tmp')).toBe(false)
  })

  it('is an async write, not a synchronous one', async () => {
    const order: string[] = []
    const run = queueJsonWrite(file, { done: true }).then(() => order.push('write'))
    await new Promise<void>((r) => setImmediate(() => {
      order.push('tick')
      r()
    }))
    await run
    expect(order[0]).toBe('tick')
  })
})
