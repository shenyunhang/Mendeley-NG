/**
 * A twentieth pass: the three remaining derived-answer chains whose terminal
 * arm can itself reject, the two local tables whose byte gate had no entry
 * gate, and the answer-key whose size the LRU never bounded. Pure rules,
 * one real async boundary and source-shape guards: no browser, no Electron.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { runAcknowledgedAction } from '../src/lib/openAction'
import { makeTranslator } from '../src/lib/i18n'
import { isFullTextMetaShape, type FullTextMeta } from '../shared/fulltextRules'
import {
  LOOKUP_ANSWER_CACHE_LIMIT,
  MAX_LOOKUP_KEY_FIELD,
  lookupAnswerKey
} from '../shared/lookupFlights'
import {
  MAX_FULLTEXT_META_BYTES,
  MAX_FULLTEXT_META_ENTRIES,
  MAX_LOCAL_ANNOTATION_ROWS
} from '../shared/readBudget'
import { MAX_ANNOTATION_ROWS } from '../shared/ipcInputCaps'
import { FAILURE, ignoreFailure } from '../shared/failures'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const zh = makeTranslator('zh')
const en = makeTranslator('en')

describe('the acknowledged-action boundary owns its reporter arm', () => {
  it('a reporter that throws while explaining a rejection still answers false', async () => {
    const report = () => { throw new Error('banner failed') }
    await expect(runAcknowledgedAction(
      () => Promise.reject(new Error('ENOENT: moved')),
      '显示文件失败', zh, report, () => {}
    )).resolves.toBe(false)
  })

  it('a reporter that throws on a resolved ok:false does not reject either', async () => {
    const report = () => { throw new Error('banner failed') }
    await expect(runAcknowledgedAction(
      () => Promise.resolve({ ok: false, error: 'EACCES' }),
      '打开文件失败', en, report, () => {}
    )).resolves.toBe(false)
  })

  it('a log that throws cannot turn one visible line into an unhandled answer', async () => {
    const lines: string[] = []
    await expect(runAcknowledgedAction(
      () => Promise.resolve({ ok: false }),
      '复制失败', zh,
      (m) => lines.push(m),
      () => { throw new Error('console failed') }
    )).resolves.toBe(false)
    expect(lines).toEqual([])
  })

  it('keeps the ordinary verdict and error line for a well-behaved reporter', async () => {
    const reported: string[] = []
    expect(await runAcknowledgedAction(
      () => Promise.resolve({ ok: true }), '复制失败', en, (m) => reported.push(m)
    )).toBe(true)
    expect(await runAcknowledgedAction(
      () => Promise.resolve(false), '复制失败', en, (m) => reported.push(m)
    )).toBe(false)
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('Could not copy')
  })

  it('names the tail instead of swallowing it anonymously', () => {
    const src = read('src/lib/openAction.ts')
    expect(src).toContain('ignoreFailure(FAILURE.settledAnswerTail, e)')
    expect(src).toContain('import { FAILURE, ignoreFailure }')
    // The outer door is outside the inner answer, so both reporter arms reach it.
    expect(src.indexOf('try {')).toBeLessThan(src.indexOf('const result = await action()'))
    expect(src.indexOf('ignoreFailure(FAILURE.settledAnswerTail, e)'))
      .toBeGreaterThan(src.indexOf('report?.(friendlyError(error, t(what), t))'))
    expect(typeof FAILURE.settledAnswerTail).toBe('string')
    expect(() => ignoreFailure(FAILURE.settledAnswerTail, new Error('x'))).not.toThrow()
  })
})

describe('the index commands and the bitmap release arm name their tails', () => {
  it('each of the three command chains ends in a named door after onError', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook.match(/onError\(e\)/g) ?? []).toHaveLength(3)
    // Three tails belong to the command chains; the fourth owns the promise
    // that `finally` itself derives on the stop button's chain.
    expect(
      hook.match(/\.catch\(\(e: unknown\) => ignoreFailure\(FAILURE\.settledAnswerTail, e\)\)/g) ?? []
    ).toHaveLength(4)
    const release = hook.indexOf('.finally(() => {')
    expect(hook.indexOf('cancelClaim.current.release()', release)).toBeGreaterThan(release)
    expect(release).toBeGreaterThan(-1)
    expect(hook.indexOf(
      '.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))', release
    )).toBeGreaterThan(release)
    expect(hook).toContain("import { FAILURE, ignoreFailure } from '../../../shared/failures'")
    for (const name of ['ftBuild(rebuild)', 'ftCancel()', 'ftClear()']) {
      const at = hook.indexOf(`boundedIndexCommand(window.api.${name})`)
      const tail = hook.indexOf(
        '.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))', at
      )
      expect(at).toBeGreaterThan(-1)
      expect(tail).toBeGreaterThan(at)
      expect(tail - at).toBeLessThan(1400)
    }
  })

  it('the prefetch release arm does not leave a derived promise in the air', () => {
    const src = read('src/lib/pdfcache.ts')
    expect(src).toContain("import { FAILURE, ignoreFailure } from '../../shared/failures'")
    const release = src.indexOf('p.catch(() => {')
    expect(release).toBeGreaterThan(-1)
    expect(src.indexOf(
      '.catch((e: unknown) => ignoreFailure(FAILURE.settledAnswerTail, e))', release
    )).toBeGreaterThan(release)
    expect(src.indexOf('return p.then(() => undefined)', release)).toBeGreaterThan(release)
  })
})

describe('the full-text offset table has an entry gate as well as a byte gate', () => {
  const entry = () => ({ start: 0, len: 0, bounds: [], mtime: 0, size: 0 })
  const meta = (entries: Record<string, ReturnType<typeof entry>>): FullTextMeta =>
    ({ version: 2, pages: 5, bytes: 0, entries })

  it('accepts a small legal table and refuses the usual malformed ones', () => {
    expect(isFullTextMetaShape(meta({ a: entry() }))).toBe(true)
    expect(isFullTextMetaShape(meta({}))).toBe(true)
    expect(isFullTextMetaShape(null)).toBe(false)
    expect(isFullTextMetaShape({ ...meta({}), version: 3 })).toBe(false)
    expect(isFullTextMetaShape({ ...meta({}), entries: [] })).toBe(false)
    expect(isFullTextMetaShape(meta({ a: { ...entry(), start: NaN } }))).toBe(false)
  })

  it('refuses a table with more keys than the entry ceiling', () => {
    const atLimit: Record<string, ReturnType<typeof entry>> = {}
    for (let i = 0; i < MAX_FULLTEXT_META_ENTRIES; i++) atLimit[`d${i}`] = entry()
    expect(isFullTextMetaShape(meta(atLimit))).toBe(true)
    atLimit.oneTooMany = entry()
    expect(isFullTextMetaShape(meta(atLimit))).toBe(false)
  })

  it('walks keys once and keeps the gate shared with the other read budgets', () => {
    const src = read('shared/fulltextRules.ts')
    expect(src).toContain("} from './readBudget'")
    for (const name of [
      'MAX_CORPUS_BYTES',
      'MAX_FULLTEXT_ENTRY_BOUNDS',
      'MAX_FULLTEXT_META_ENTRIES',
      'MAX_FULLTEXT_OFFSET'
    ]) expect(src).toContain(name)
    expect(src).toContain('const keys = Object.keys(x.entries)')
    expect(src).toContain('if (keys.length > MAX_FULLTEXT_META_ENTRIES) return false')
    expect(src).not.toContain('for (const e of Object.values(x.entries))')
    expect(MAX_FULLTEXT_META_ENTRIES).toBe(20_000)
    expect(MAX_FULLTEXT_META_BYTES).toBe(32 * 1024 * 1024)
  })
})

describe('a library row cannot size an answer-cache key', () => {
  it('keeps the stable shape and the identity rules for ordinary fields', () => {
    expect(lookupAnswerKey('a')).toBe('["a","","",""]')
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .toBe('["a","10.1/x","Paper A",2024]')
    expect(lookupAnswerKey('a', undefined, '"quoted"'))
      .not.toBe(lookupAnswerKey('a', '"', 'quoted'))
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .not.toBe(lookupAnswerKey('a', '10.1/x', 'Paper A', 2025))
  })

  it('clamps both free-text fields to a constant-size key', () => {
    const long = 'x'.repeat(256 * 1024)
    const key = lookupAnswerKey('a', long, long, 2024)
    expect(key.length).toBeLessThan(2 * MAX_LOOKUP_KEY_FIELD + 64)
    expect(key.length).toBeLessThan(long.length)
    expect(JSON.parse(key)[1]).toHaveLength(MAX_LOOKUP_KEY_FIELD)
    expect(JSON.parse(key)[2]).toHaveLength(MAX_LOOKUP_KEY_FIELD)
  })

  it('a difference inside the clamped window still changes the key', () => {
    const prefix = 't'.repeat(MAX_LOOKUP_KEY_FIELD - 1)
    expect(lookupAnswerKey('a', undefined, prefix + 'A'))
      .not.toBe(lookupAnswerKey('a', undefined, prefix + 'B'))
  })

  it('the cap is a shared rule, not a per-call-site slice', () => {
    const src = read('shared/lookupFlights.ts')
    expect(src).toContain('export const MAX_LOOKUP_KEY_FIELD = 512')
    expect(src).toContain('slice(0, MAX_LOOKUP_KEY_FIELD)')
    expect(src.match(/slice\(0, MAX_LOOKUP_KEY_FIELD\)/g) ?? []).toHaveLength(1)
    expect(LOOKUP_ANSWER_CACHE_LIMIT).toBe(24)
  })
})

describe('the annotation read door shares the write door row count', () => {
  it('the shared ceiling agrees with the IPC write gate', () => {
    expect(MAX_LOCAL_ANNOTATION_ROWS).toBe(MAX_ANNOTATION_ROWS)
    expect(MAX_LOCAL_ANNOTATION_ROWS).toBe(20_000)
  })

  it('both read doors go through the one bounded shape rule', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('MAX_LOCAL_ANNOTATION_ROWS')
    expect(store).toContain('if (raw.length > MAX_LOCAL_ANNOTATION_ROWS)')
    expect(store.indexOf('if (raw.length > MAX_LOCAL_ANNOTATION_ROWS)'))
      .toBeGreaterThan(store.indexOf('function annotationRowsFromRaw'))
    // The sync door, the libuv door and the cached snapshot door must not diverge.
    expect(store.match(/annotationRowsFromRaw\(/g) ?? []).toHaveLength(4)
    expect(store).toContain('annotationRowsFromRaw(readTableJson(annFile()))')
    expect(store).toContain('annotationRowsFromRaw(await readTableJsonAsync(annFile()))')
    expect(store).toContain('rows: annotationRowsFromRaw(raw), index: null')
    expect(read('shared/readBudget.ts')).toContain(
      'export const MAX_LOCAL_ANNOTATION_ROWS = 20_000'
    )
  })
})
