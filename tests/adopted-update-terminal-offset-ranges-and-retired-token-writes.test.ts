/**
 * A twenty-sixth pass: the adopted update check that never left "checking",
 * the offset table whose numbers were only checked for finiteness, two
 * unbounded citation-marker lists, an intent envelope with no key whitelist,
 * a `finally` arm that could throw synchronously, and a retired client whose
 * late refresh still wrote the old token back to disk.
 *
 * Pure rules plus two small stubbed module surfaces (electron, the updater
 * emitter and the token file writer). Every stub is on the input side.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const stub = vi.hoisted(() => ({
  writes: [] as unknown[][],
  states: [] as Record<string, unknown>[],
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  listeners: new Map<string, (...a: unknown[]) => unknown>(),
  emitter: null as null | import('node:events').EventEmitter,
  resolveCheck: null as null | ((r: unknown) => void)
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/mendeley-ng-test',
    getVersion: () => '1.0.0',
    isPackaged: true
  },
  ipcMain: {
    on: (name: string, fn: (...a: unknown[]) => unknown) => { stub.listeners.set(name, fn) },
    handle: (name: string, fn: (...a: unknown[]) => unknown) => { stub.handlers.set(name, fn) }
  }
}))

vi.mock('node:fs/promises', () => ({
  default: {
    writeFile: async (...args: unknown[]) => { stub.writes.push(args) }
  }
}))

vi.mock('electron-updater', async () => {
  const { EventEmitter } = await import('node:events')
  const emitter = new EventEmitter()
  stub.emitter = emitter
  Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: () => new Promise((res) => { stub.resolveCheck = res }),
    downloadUpdate: () => Promise.resolve([]),
    quitAndInstall: () => undefined
  })
  return { autoUpdater: emitter }
})

import {
  isFullTextMetaShape,
  type FullTextEntry,
  type FullTextMeta
} from '../shared/fulltextRules'
import {
  MAX_FULLTEXT_ENTRY_BOUNDS,
  MAX_FULLTEXT_OFFSET
} from '../shared/readBudget'
import {
  MAX_CITE_SEGMENTS,
  MAX_CITED_REFERENCES,
  MAX_MARKERS_PER_LINE,
  citeNums,
  markersIn
} from '../src/lib/refly'
import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import { destroyLoadingTask } from '../src/lib/pdfTaskCleanup'
import { FAILURE, failureCounts, resetFailureCounts } from '../shared/failures'

const legalEntry = (over: Partial<FullTextEntry> = {}): FullTextEntry => ({
  start: 0, len: 20, bounds: [8, 20], mtime: 100, size: 20, ...over
})
const meta = (entry: unknown, over: Partial<FullTextMeta> = {}): unknown => ({
  version: 2, pages: 3, bytes: 20, entries: { a: entry }, ...over
})

describe('the full-text offset table has value ranges, not just finiteness', () => {
  it('accepts a table a real build would write', () => {
    expect(isFullTextMetaShape(meta(legalEntry()))).toBe(true)
    expect(isFullTextMetaShape({ version: 2, pages: 0, bytes: 0, entries: {} })).toBe(true)
  })

  it('refuses offsets that would break endOf, docAt and pageOf', () => {
    const bad = [
      legalEntry({ start: -1 }),
      legalEntry({ start: 0.5 }),
      legalEntry({ len: 1.5 }),
      legalEntry({ len: -2 }),
      legalEntry({ start: Number.MAX_SAFE_INTEGER, len: Number.MAX_SAFE_INTEGER }),
      legalEntry({ bounds: [20, 8] }),
      legalEntry({ bounds: [21] }),
      legalEntry({ bounds: [-1] }),
      legalEntry({ bounds: [8, Number.MAX_SAFE_INTEGER + 1] }),
      legalEntry({ bounds: new Array(MAX_FULLTEXT_ENTRY_BOUNDS + 1).fill(1) }),
      legalEntry({ mtime: 'later' } as unknown as Partial<FullTextEntry>),
      legalEntry({ size: Infinity } as unknown as Partial<FullTextEntry>)
    ]
    for (const entry of bad) expect(isFullTextMetaShape(meta(entry))).toBe(false)
  })

  it('refuses an impossible corpus length or page budget', () => {
    expect(isFullTextMetaShape(meta(legalEntry(), { bytes: MAX_FULLTEXT_OFFSET + 1 }))).toBe(false)
    expect(isFullTextMetaShape(meta(legalEntry(), { bytes: 1.5 }))).toBe(false)
    expect(isFullTextMetaShape(meta(legalEntry(), { pages: 9_999 }))).toBe(false)
    expect(isFullTextMetaShape(meta(legalEntry(), { pages: NaN }))).toBe(false)
  })

  it('keeps one key walk and the shared ceilings in the source', () => {
    const src = read('shared/fulltextRules.ts')
    expect(src).toContain('const keys = Object.keys(x.entries)')
    expect(src).toContain('if (keys.length > MAX_FULLTEXT_META_ENTRIES) return false')
    expect(src).toContain('if (!isAllowedPageBudget(x.pages)) return false')
    expect(src).toContain('if (!isOffset(e.start) || !isOffset(e.len)) return false')
  })
})

describe('one marker cannot allocate an unbounded list on the render thread', () => {
  it('keeps the small markers a real paper prints', () => {
    expect(citeNums('[1-3]')).toEqual([1, 2, 3])
    expect(citeNums('[1,1,2]')).toEqual([1, 2])
    expect(citeNums('[1-13]')).toHaveLength(13)
    expect(citeNums('[1-40]')).toBeNull()
    expect(markersIn('as shown in [3] and [2, 5] and (1-3)')).toHaveLength(3)
  })

  it('refuses more comma segments than the ceiling', () => {
    const inner = Array.from({ length: MAX_CITE_SEGMENTS + 1 }, (_, i) => String(i + 1)).join(',')
    expect(citeNums(`[${inner}]`)).toBeNull()
    const atLimit = Array.from({ length: MAX_CITE_SEGMENTS }, (_, i) => String(i + 1)).join(',')
    expect(citeNums(`[${atLimit}]`)).toHaveLength(MAX_CITED_REFERENCES)
  })

  it('refuses a long list of short ranges before the dedupe can grow', () => {
    const ranges: string[] = []
    for (let i = 1; i <= MAX_CITE_SEGMENTS; i++) ranges.push(`${i * 2}-${i * 2 + 1}`)
    expect(citeNums(`[${ranges.join(',')}]`)).toBeNull()
  })

  it('stops collecting markers at the per-line ceiling', () => {
    const line = Array.from({ length: MAX_MARKERS_PER_LINE + 20 }, () => '[3]').join(' ')
    expect(markersIn(line)).toHaveLength(MAX_MARKERS_PER_LINE)
  })
})

describe('the sync intent envelope has exactly three keys', () => {
  const intent = (over: Record<string, unknown> = {}) => ({
    docId: 'paper-1',
    cloud: [{ id: 'c1', type: 'highlight', text: 'a highlight' }],
    uploaded: [],
    ...over
  })

  it('accepts the legal intent', () => {
    expect(isAnnotationSyncIntentAllowed(intent())).toBe(true)
  })

  it('refuses an extra key, even a short one, and any missing arm', () => {
    expect(isAnnotationSyncIntentAllowed(intent({ debug: 'x'.repeat(200_000) }))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent({ debug: 'x' }))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent({ uploaded: undefined }))).toBe(false)
  })
})

describe('releasing a superseded pdf.js task cannot fail the finally arm', () => {
  it('swallows a synchronous throw through the named door', async () => {
    resetFailureCounts()
    await destroyLoadingTask({
      destroy: () => { throw new Error('worker already gone') }
    })
    expect(failureCounts()[FAILURE.workerCleanup]?.ignored).toBe(1)
  })

  it('swallows a non-promise answer just the same', async () => {
    resetFailureCounts()
    await destroyLoadingTask({ destroy: (() => undefined) as unknown as () => Promise<void> })
    expect(failureCounts()[FAILURE.workerCleanup]?.ignored).toBe(1)
  })
})

/** A quiet check that already retired its answer is adopted by a manual
 *  press: no later event will arrive, so the adopted result owes the reader
 *  a terminal phase. */
describe('an adopted update check still answers the press', () => {
  const emitter = () => stub.emitter as unknown as import('node:events').EventEmitter
  const check = (quiet?: boolean): Promise<unknown> =>
    Promise.resolve(stub.handlers.get('updater:check')!(null, quiet))

  beforeAll(async () => {
    const { initUpdater } = await import('../electron/main/updater')
    initUpdater((s) => { stub.states.push(s as unknown as Record<string, unknown>) })
  })

  beforeEach(async () => {
    await new Promise((r) => setTimeout(r, 0))
    stub.states.length = 0
    stub.resolveCheck = null
    emitter().emit('checking-for-update')
    stub.states.length = 0
  })

  it('pushes not-available when the quiet event preceded the adoption', async () => {
    const quiet = check(true)
    emitter().emit('update-not-available')
    expect(stub.states.at(-1)?.phase).toBe('idle')
    const loud = check(false)
    expect(stub.states.at(-1)?.phase).toBe('checking')
    stub.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await Promise.all([quiet, loud])
    expect(stub.states.at(-1)?.phase).toBe('not-available')
  })

  it('does not add a second answer when an event already retired the cycle', async () => {
    const quiet = check(true)
    const loud = check(false)
    emitter().emit('error', new Error('offline'))
    stub.resolveCheck!({ isUpdateAvailable: false, updateInfo: { version: '1.0.0' } })
    await Promise.all([quiet, loud])
    expect(stub.states.filter((s) => s.phase === 'error')).toHaveLength(1)
    expect(stub.states.filter((s) => s.phase === 'not-available')).toHaveLength(0)
  })

  it('names the adopted version when no event described an available update', async () => {
    const quiet = check(true)
    const loud = check(false)
    stub.resolveCheck!({ isUpdateAvailable: true, updateInfo: { version: '2.0.0' } })
    await Promise.all([quiet, loud])
    expect(stub.states.at(-1)).toMatchObject({ phase: 'available', version: '2.0.0' })
  })
})

/** Importing a token retires the client that may still be refreshing. */
describe('a retired client may not write its old token back to disk', () => {
  beforeEach(() => {
    stub.writes.length = 0
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'fresh', expires_in: 3600 })
    }))
  })

  it('writes for the live generation and skips a stale refresh', async () => {
    const { Mendeley, retireClientGenerations } = await import('../electron/main/mendeley')
    const refresh = (c: unknown) =>
      (c as unknown as { refresh: () => Promise<void> }).refresh()
    const oldClient = new Mendeley('/tmp/token.json', { access_token: 'old', refresh_token: 'r' })
    await refresh(oldClient)
    expect(stub.writes).toHaveLength(1)

    retireClientGenerations()
    const freshClient = new Mendeley('/tmp/token.json', { access_token: 'new', refresh_token: 'r' })
    await refresh(oldClient)
    expect(stub.writes).toHaveLength(1)

    await refresh(freshClient)
    expect(stub.writes).toHaveLength(2)
    expect(String(stub.writes[1]?.[1])).toContain('fresh')
  })

  it('resetClient retires the generation before constructing the client', () => {
    const src = read('electron/main/library.ts')
    expect(src).toContain('retireClientGenerations()')
    const body = src.slice(src.indexOf('export function resetClient'))
    expect(body.indexOf('retireClientGenerations()')).toBeGreaterThan(-1)
    expect(body.indexOf('retireClientGenerations()')).toBeLessThan(body.indexOf('client = new Mendeley'))
    expect(read('electron/main/mendeley.ts')).toContain('if (this.generation !== tokenGeneration) return')
  })
})
