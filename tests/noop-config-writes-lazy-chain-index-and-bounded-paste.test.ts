/**
 * Three surfaces that answer "did anything actually change?".
 *
 * A settings replay, a font step held against its limit and a paste that
 * reached the box's ceiling all look like work to the machine but not to the
 * reader. The rules here are compared against the behaviour they replaced,
 * and the store is driven against a real config.json so the no-op claim is
 * about bytes on disk rather than about a source string.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { changedConfigKeys, configWriteNeeded, CONFIG_VALUE_MAX_DEPTH } from '../shared/configWriteGate'
import { nextFontSize } from '../shared/fontStep'
import { clampToRange } from '../shared/clamp'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, restoredFontSize } from '../shared/fontSize'
import { MAX_IDENTIFIER_LENGTH, MAX_ID_PASTE_TEXT } from '../shared/ipcInputCaps'
import { pasteAtCap, splitQueryBatch } from '../src/lib/queryBatches'
import { candidateMetaLine } from '../src/lib/candidateLabels'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { SHORTCUTS } from '../src/lib/shortcutHelp'
import { annotationRowIndex } from '../shared/annotationScope'
import type { Annotation, MetaCandidate, PdfPos } from '../shared/types'

function root(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = root()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** The old door: every config:set wrote the file, whatever the patch held. */
function oldConfigWrote(_raw: unknown, _next: unknown): boolean { return true }

/** The old side-effect rule: presence in the patch was the whole question. */
function oldChangedKeys(patch: Record<string, unknown>): string[] { return Object.keys(patch) }

describe('a settings replay is not a settings write', () => {
  it('agrees with the bytes JSON.stringify would have produced', () => {
    const shapes: Record<string, unknown>[] = [
      {},
      { fontSize: 15, pdfDir: '/tmp/papers' },
      { theme: 'dark', language: 'zh', skyMode: 'still' },
      { cols: ['title', 'authors', 'year'], colWidths: { title: 300 } },
      { sort: { key: 'year', dir: -1 } },
      { savedSearches: [{ id: 's1', name: 'mamba', query: 'fusion' }] },
      { views: [{ id: 'v1', name: 'reading', kind: 'library' }] },
      { window: { x: -1200, y: 40, width: 1500, height: 950 } },
      { recentSearches: ['fusion mamba', 'cross modality'] },
      { dupeIgnores: [['a', 'b'], ['c']] },
      { theme: 'system', accent: undefined },
      { pdfDir: '/tmp/papers', fontSize: 15, syncOnStart: true, syncPdfsOnSync: false }
    ]
    for (const shape of shapes) {
      const byteEqual = JSON.stringify(shape) === JSON.stringify({ ...shape })
      expect(configWriteNeeded(shape, { ...shape }), JSON.stringify(shape)).toBe(!byteEqual)
    }
    const changed = { ...shapes[1]!, fontSize: 18 }
    expect(configWriteNeeded(shapes[1], changed)).toBe(true)
    expect(oldConfigWrote(shapes[1], { ...shapes[1] })).toBe(true)
    expect(configWriteNeeded(shapes[1], { ...shapes[1], fontSize: 18 })).toBe(true)
    expect(configWriteNeeded(shapes[1], { ...shapes[1], pdfDir: '/tmp/other' })).toBe(true)
  })

  it('a missing file is created and unreadable shapes stay on the throwing path', () => {
    expect(configWriteNeeded(undefined, { fontSize: 15 })).toBe(true)
    for (const raw of [null, 'dark', 12, [1, 2]]) {
      expect(configWriteNeeded(raw, { fontSize: 15 }), String(raw)).toBe(true)
    }
    // The trust guard still runs before the skip.
    expect(read('electron/main/store.ts').indexOf('throw new Error(\'config.json 格式不正确'))
      .toBeLessThan(read('electron/main/store.ts').indexOf('if (!configWriteNeeded(raw, c)) return'))
  })

  it('an unexpectedly deep shape takes the safe always-write path', () => {
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } }
    // Identity is the cheapest no-op; only a *different* object that is too
    // deep to compare safely has to take the write path.
    expect(configWriteNeeded(deep, deep)).toBe(false)
    expect(configWriteNeeded(deep, JSON.parse(JSON.stringify(deep)))).toBe(true)
    expect(CONFIG_VALUE_MAX_DEPTH).toBe(4)
  })

  it('changed keys match the old rule on real changes and only differ on replays', () => {
    const cur = {
      fontSize: 15, theme: 'dark', cols: ['title', 'year'],
      sort: { key: 'year', dir: -1 }, recentSearches: ['fusion'], pdfDir: '/tmp/papers'
    }
    const grids: Record<string, unknown>[] = [
      { fontSize: 18 },
      { theme: 'light', fontSize: 16 },
      { cols: ['title', 'year'] },
      { sort: { key: 'year', dir: -1 } },
      { recentSearches: ['fusion', 'mamba'] },
      { pdfDir: '/tmp/other' },
      {},
      { syncOnStart: true },
      { cols: ['year', 'title'] }
    ]
    for (const patch of grids) {
      const keys = changedConfigKeys(cur, patch)
      const old = oldChangedKeys(patch)
      expect(keys.every((k) => old.includes(k)), JSON.stringify(patch)).toBe(true)
      expect(keys.length).toBeLessThanOrEqual(old.length)
      expect(keys.length > 0).toBe(old.length > 0 && keys.length > 0)
      // A key the new rule drops must be a value-identical replay.
      for (const key of old.filter((k) => !keys.includes(k))) {
        expect(JSON.stringify(cur[key as keyof typeof cur])).toBe(JSON.stringify(patch[key]))
      }
    }
    expect(changedConfigKeys(cur, { theme: 'light' })).toEqual(['theme'])
    expect(changedConfigKeys(cur, { theme: 'dark' })).toEqual([])
    // `undefined` means "this key should be absent"; safeConfigPatch drops
    // such keys before this door, but the rule itself is conservative.
    expect(changedConfigKeys(cur, { theme: undefined })).toEqual(['theme'])
    expect(changedConfigKeys({}, { theme: undefined })).toEqual([])
    expect(changedConfigKeys(cur, { sort: { key: 'year', dir: 1 } })).toEqual(['sort'])
  })

  it('the index-side and chrome-side effects follow a real change only', () => {
    const ipc = read('electron/main/ipc/library.ts')
    expect(ipc).toContain('const changed = changedConfigKeys(')
    expect(ipc).toContain("if (changed.includes('ftPages') && typeof patch.ftPages === 'number') {")
    expect(ipc).toContain("if (changed.includes('theme') && patch.theme) applyWindowChrome(patch.theme)")
    expect(ipc).not.toContain('if (patch.theme) applyWindowChrome(')
    expect(ipc).toContain('return next')
  })
})

describe('one font press is one font step', () => {
  it('agrees with the old clamp everywhere and says null when there is no step', () => {
    for (let cur = MIN_FONT_SIZE - 3; cur <= MAX_FONT_SIZE + 3; cur++) {
      for (const d of [-2, -1, 1, 2]) {
        const old = clampToRange(restoredFontSize(cur) + d, MIN_FONT_SIZE, MAX_FONT_SIZE)
        const next = nextFontSize(cur, d)
        expect(next === null ? restoredFontSize(cur) : next, `${cur}/${d}`).toBe(old)
        expect(next === null).toBe(old === restoredFontSize(cur))
      }
    }
    expect(nextFontSize(MAX_FONT_SIZE, 1)).toBeNull()
    expect(nextFontSize(MIN_FONT_SIZE, -1)).toBeNull()
    expect(nextFontSize(15, 1)).toBe(16)
    expect(nextFontSize(15, -1)).toBe(14)
    // A hand-edited config cannot make a press jump outside the usable range.
    expect(nextFontSize(500, 1)).toBeNull()
    expect(nextFontSize(Number.NaN, -1)).toBe(14)
  })

  it('the hook returns before touching state, the ref or the write door', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain("import { nextFontSize } from '../../../shared/fontStep'")
    expect(hook).toContain('const next = nextFontSize(fontRef.current, d)')
    expect(hook).toContain('if (next === null) return')
    expect(hook).not.toContain('clampToRange(fontRef.current + d')
  })
})

describe('the paste box has a ceiling and a keyboard path', () => {
  it('the ceiling holds fifty ordinary batches with room to spare', () => {
    const doi = '10.1109/CVPR.2016.90'
    const list = Array.from({ length: 200 * 50 }, () => doi).join('\n')
    expect(MAX_ID_PASTE_TEXT).toBe(256 * 1024)
    expect(list.length).toBeLessThan(MAX_ID_PASTE_TEXT)
    expect(MAX_IDENTIFIER_LENGTH).toBe(500)
    expect(doi.length).toBeLessThan(MAX_IDENTIFIER_LENGTH)
  })

  it('pasteAtCap is exactly the browser maxLength boundary', () => {
    expect(pasteAtCap('a'.repeat(MAX_ID_PASTE_TEXT - 1), MAX_ID_PASTE_TEXT)).toBe(false)
    expect(pasteAtCap('a'.repeat(MAX_ID_PASTE_TEXT), MAX_ID_PASTE_TEXT)).toBe(true)
    expect(pasteAtCap('a'.repeat(MAX_ID_PASTE_TEXT + 5), MAX_ID_PASTE_TEXT)).toBe(true)
    expect(pasteAtCap('', 0)).toBe(false)
    expect(pasteAtCap('abc', Number.NaN)).toBe(false)
    const over = Array.from({ length: 260 }, (_, i) => `10.1000/${i}`)
    expect(splitQueryBatch(over, 200).batch).toHaveLength(200)
    expect(splitQueryBatch(over, 200).rest).toHaveLength(60)
  })

  it('the pane says what happened, offers the shortcut and keeps the same lookup', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain('maxLength={MAX_ID_PASTE_TEXT}')
    expect(view).toContain('const atCap = pasteAtCap(text, MAX_ID_PASTE_TEXT)')
    expect(view).toContain("if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter' || e.repeat) return")
    expect(view).toContain('void resolve()')
    expect(view).toContain(": t('也可以按 Ctrl/⌘+Enter 查询')}")
    expect(view).toContain('aria-busy={busy || undefined}')
    expect(view).toContain("{t('粘贴的内容太长了，输入框只收下了前面一部分；分几次粘贴就行。')}")
    expect(view).toContain('candidateMetaLine(c)')
    const keys = new Set(translatedKeys())
    for (const label of [
      '也可以按 Ctrl/⌘+Enter 查询',
      '粘贴的内容太长了，输入框只收下了前面一部分；分几次粘贴就行。',
      '在按标识符添加里查询'
    ]) expect(keys.has(label), label).toBe(true)
    expect(makeTranslator('en')('粘贴的内容太长了，输入框只收下了前面一部分；分几次粘贴就行。'))
      .toBe('That paste was too long; the box kept only the first part. Paste it in a few batches.')
    expect(SHORTCUTS.find(([k]) => k === 'Ctrl / ⌘ + Enter')?.[1]).toBe('在按标识符添加里查询')
  })

  it('the secondary line is the same string in the row and its tooltip', () => {
    const c = { patch: { authors: [{ last_name: 'Shen' }], year: 2024, source: 'CVPR' } }
    const old = (x: Pick<MetaCandidate, 'patch'>) => (x.patch.authors?.[0]?.last_name ?? '')
      + (x.patch.year ? ` ${x.patch.year}` : '')
      + (x.patch.source ? ` · ${x.patch.source}` : '')
    expect(candidateMetaLine(c)).toBe('Shen 2024 · CVPR')
    for (const x of [c, { patch: {} }, { patch: { source: 'A very long journal name' } }, { patch: { year: 2020 } }]) {
      expect(candidateMetaLine(x)).toBe(old(x))
    }
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('.cand-row .n {'), css.indexOf('}', css.indexOf('.cand-row .n {')))
    for (const rule of ['flex: 0 1 auto', 'min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis']) {
      expect(block).toContain(rule)
    }
  })
})

const profile = vi.hoisted(() => ({ dir: '', sent: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => profile.dir },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { send: (ch: string) => profile.sent.push(ch) } }
    ]
  }
}))

let store: typeof import('../electron/main/store')

describe('a real config.json and a real annotation chain', () => {
  beforeEach(async () => {
    profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noop-writes-'))
    profile.sent = []
    vi.stubEnv('LOCALAPPDATA', profile.dir)
    vi.spyOn(os, 'homedir').mockReturnValue(profile.dir)
    vi.resetModules()
    store = await import('../electron/main/store')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    fs.rmSync(profile.dir, { recursive: true, force: true })
  })

  const cfgFile = () => path.join(store.dataDir(), 'config.json')
  const annFile = () => path.join(store.dataDir(), 'annotations.json')
  const writesTo = (spy: ReturnType<typeof vi.spyOn>, file: string) =>
    spy.mock.calls.filter((c) => c[0] === file)

  it('a same-value write leaves the bytes, the stamp and the parse cache alone', () => {
    const cfg = { pdfDir: path.join(profile.dir, 'papers'), fontSize: 15, theme: 'dark' }
    fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2), 'utf8')
    expect(store.loadConfig()).toMatchObject({ fontSize: 15, theme: 'dark' })
    const spy = vi.spyOn(fs, 'writeFileSync')
    const rename = vi.spyOn(fs, 'renameSync')
    store.saveConfig({ ...store.loadConfig() })
    expect(writesTo(spy, cfgFile() + '.tmp')).toHaveLength(0)
    expect(rename).not.toHaveBeenCalled()
    expect(fs.readFileSync(cfgFile(), 'utf8')).toBe(JSON.stringify(cfg, null, 2))
    expect(store.loadConfig()).toMatchObject({ fontSize: 15, theme: 'dark' })
    store.saveConfig({ ...store.loadConfig(), fontSize: 18 })
    expect(writesTo(spy, cfgFile() + '.tmp')).toHaveLength(1)
    expect(rename).toHaveBeenCalledTimes(1)
    expect(store.loadConfig().fontSize).toBe(18)
  })

  it('the first run still creates the settings file', () => {
    expect(fs.existsSync(cfgFile())).toBe(false)
    store.saveConfig({ ...store.loadConfig() })
    expect(fs.existsSync(cfgFile())).toBe(true)
    expect(JSON.parse(fs.readFileSync(cfgFile(), 'utf8')).fontSize).toBe(15)
  })

  it('a corrupt settings file still throws instead of being skipped', () => {
    fs.writeFileSync(cfgFile(), '"dark"', 'utf8')
    expect(() => store.saveConfig({ ...store.loadConfig() })).toThrow('config.json 格式不正确')
  })

  const pos = (page: number): PdfPos[] => [{ page, x: 1, y: 2, w: 3, h: 4 }]
  const mark = (id: string, docId: string): Annotation => ({
    id, docId, page: 1, type: 'highlight', color: '#ffd54f',
    rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
    created: '2026-12-10T00:00:00.000Z', pos: pos(1)
  })

  it('a whole-table snapshot leaves the next scoped write correct', async () => {
    const rows = ['d1', 'd2', 'd3'].flatMap((d) => [mark(d + '-a', d), mark(d + '-b', d)])
    fs.writeFileSync(annFile(), JSON.stringify(rows, null, 1), 'utf8')
    // The whole-table door does not need a by-document index.
    await store.saveAnnotationsAsync(rows.map((r) => ({ ...r })))
    expect(fs.readFileSync(annFile(), 'utf8')).toBe(JSON.stringify(rows, null, 1))
    const index = annotationRowIndex(rows)
    expect(index.get('d2')).toEqual([2, 3])
    // The next scoped mutator builds it on demand and still sees only d2.
    const seen: string[] = []
    await store.queueAnnotationsTransform((fresh) => {
      seen.push(...fresh.map((r) => r.id))
      return fresh
    }, 'd2')
    expect(seen.sort()).toEqual(['d2-a', 'd2-b'])
    expect(JSON.parse(fs.readFileSync(annFile(), 'utf8'))).toHaveLength(6)
  })

  it('the head index is lazy on both the parse path and the refill path', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('if (head.index === null) head.index = annotationRowIndex(head.rows)')
    expect(src).toContain('annHeadCache = { stamp, raw: rows, rows, index: null }')
    expect(src).toContain('cached = { stamp, raw, rows: annotationRowsFromRaw(raw), index: null }')
    expect(src).toContain('const rowIndex = index()')
    expect((src.match(/annotationRowIndex\(/g) ?? [])).toHaveLength(1)
    // One lazy build and no eager build in either cache fill.
    expect(src).not.toContain('const index = annotationRowIndex(rows)')
  })
})
