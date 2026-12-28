/**
 * The thirty-fifth polish pass: a placed card that no longer re-renders on
 * every scroll frame, two read doors that stop repeating syscalls, a batch
 * that cannot be dismissed while it is still applying, and the visual 26px
 * baseline reaching the last compact controls. Source guards for the DOM the
 * smoke run drives; the pure rules and the config cache are exercised for
 * real with an injected profile directory.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sameSpot } from '../src/lib/cardSpot'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

const m = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => m.dir } }))

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const keys = new Set(translatedKeys())
const en = makeTranslator('en')

describe('a fixed card is re-rendered only when its coordinates change', () => {
  it('compares the numbers, not the identity of a freshly allocated spot', () => {
    expect(sameSpot(null, { top: 10, left: 20 })).toBe(false)
    expect(sameSpot({ top: 10, left: 20 }, { top: 10, left: 20 })).toBe(true)
    expect(sameSpot({ top: 10, left: 20 }, { top: 11, left: 20 })).toBe(false)
    expect(sameSpot({ top: 10, left: 20 }, { top: 10, left: 21 })).toBe(false)
  })

  it('measures before paint, then coalesces every scroll to one frame', () => {
    const src = read('src/lib/popspot.ts')
    expect(src).toContain('sameSpot(prev, next)')
    expect(src).toContain('const next = spotFor(a, c)')
    expect(src).toContain('frame = requestAnimationFrame(')
    expect(src).toContain('cancelAnimationFrame(frame)')
    expect(src).toContain("window.addEventListener('scroll', schedule, true)")
    expect(src).toContain("window.removeEventListener('scroll', schedule, true)")
    // The first placement has to be synchronous: a layout effect that only
    // schedules a frame would paint the card at its CSS static position.
    expect(src.indexOf('const schedule = () =>')).toBeLessThan(src.indexOf('    place()'))
    expect(src.indexOf('    place()')).toBeLessThan(src.indexOf("window.addEventListener('resize'"))
  })
})

describe('the config and library read doors stop repeating filesystem work', () => {
  it('derives the data directory once and caches the parsed config by stamp', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('let dirCache: string | null = null')
    expect(src).toContain('if (dirCache) return dirCache')
    expect(src).toContain('dirCache = d')
    expect(src).toContain('let configCache: { stamp: string | null; cfg: Config } | null = null')
    expect(src).toContain('const stamp = fileStamp(cfgFile())')
    expect(src).toContain('return { ...configCache.cfg }')
    expect(src).toContain('configCache = { stamp, cfg }')
  })

  it('the start-up annotation pass reads cached rows instead of cloning the table', () => {
    const src = read('electron/main/ipc/marks.ts')
    // The by-document index replaced that one full-table filter per paper;
    // the stamp check moved into store.annotationRowsByDoc. The pass now
    // takes that read through localRows() so an unreadable table stops the
    // whole claiming loop instead of producing one cloud error per paper.
    expect(src).toContain('return annotationRowsByDoc(docId)')
    expect(src).toContain('const current = localRows(docId)')
    expect(src).toContain('budget.stop()')
    expect(src).not.toContain('const current = annotationRowsByDoc(docId)')
    expect(src).not.toContain('const current = loadAnnotations()')
    expect(src).toContain('await queueAnnotationsTransform(')
    // one indexed pass feeds both the merge and the upload list
    expect(src).toContain('for (const a of current) {')
    expect(src).not.toContain('current.filter((a) => a.docId === docId)')
    expect(src).not.toContain('const candidates = current')
  })

  it('the references builder pools its page reads and keeps page order', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('const EXTRACT_PAGE_LANES = 4')
    expect(src).toContain('parallelInOrder<number, string[]>(')
    expect(src).toContain('page = pages[i]!')
    expect(src).toContain('if (shouldStop()) return empty')
  })

  it('a refreshed token is written on libuv and a late authorization code is dropped', () => {
    const client = read('electron/main/mendeley.ts')
    expect(client).toContain('private async save(): Promise<void>')
    expect(client).toContain('await fsp.writeFile(')
    expect(client).toContain('await this.save()')
    expect(client).toContain('[mendeley-ng] could not persist refreshed token:')
    const auth = read('electron/main/auth.ts')
    expect((auth.match(/if \(settled\) return \{ ok: false, error: AUTH_CANCELLED_MESSAGE \}/g) ?? []))
      .toHaveLength(2)
    expect(auth.indexOf('const tok = await exchangeCode')).toBeLessThan(auth.indexOf('resetClient(saveToken(tok)'))
  })
})

describe('a config cache answers a copy, sees a hand edit, and does not poison the next call', () => {
  let cfgFile = ''
  let store!: typeof import('../electron/main/store')

  beforeEach(async () => {
    vi.resetModules()
    m.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-cache-'))
    cfgFile = path.join(m.dir, 'library', 'config.json')
    store = await import('../electron/main/store')
  })

  afterEach(() => {
    fs.rmSync(m.dir, { recursive: true, force: true })
  })

  it('a caller edit cannot reach the cached answer, and a real write is picked up', () => {
    const first = store.loadConfig()
    expect(typeof first.pdfDir).toBe('string')
    first.pdfDir = '/a/path/that/was/never/written'
    expect(store.loadConfig().pdfDir).not.toBe('/a/path/that/was/never/written')

    fs.writeFileSync(cfgFile, JSON.stringify({ ...first, pdfDir: '/real/chosen/root' }, null, 2))
    expect(store.loadConfig().pdfDir).toBe('/real/chosen/root')

    const before = store.loadConfig()
    expect(store.saveConfig({ ...before, fontSize: 18 })).toBeUndefined()
    expect(store.loadConfig().fontSize).toBe(18)
  })
})

describe('an apply in flight cannot lose its own failure surface', () => {
  it('the busy gate covers Escape, the veil, the cancel button and late setState', () => {
    const src = read('src/components/BatchEdit.tsx')
    expect(src).toContain('const alive = useRef(true)')
    expect(src).toContain('const busyRef = useRef(false)')
    expect(src).toContain('if (busyRef.current) return')
    expect(src).toContain('if (!ready || busyRef.current) return')
    expect(src).toContain('if (canDismiss() && !busyRef.current && e.target === e.currentTarget) onClose()')
    expect(src).toContain('<button disabled={busy} onClick={onClose}>')
    expect(src).toContain('if (alive.current) setError(')
    expect(src).toContain('if (alive.current) setBusy(false)')
    expect(src).toContain('aria-busy={busy || undefined}')
  })

  it('a status read that never answers is bounded and named in the banner', () => {
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain("import { raceWithTimeout, unresponsiveIpcError } from '../lib/ipcTimeout'")
    expect(bar).toContain('window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,')
    expect(bar).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(bar).toContain("p.onErr(friendlyError(e, t('索引状态读取失败'), t))")
    expect(bar).toContain("console.warn('[ft] status unavailable', failureDetail(e))")
    expect(keys.has('索引状态读取失败')).toBe(true)
    expect(en('索引状态读取失败')).toBe('Could not read the full-text index status')
  })

  it('the manual download press owns the transfer answer', () => {
    const src = read('electron/main/updater.ts')
    expect(src).toContain('function startDownload(): Promise<void> | null')
    expect(src).toContain('void startDownload()?.catch(')
    expect(src).toContain('const work = startDownload()')
    expect(src).toContain('return { ok: false, error: updateErrorText(e) }')
    expect(src).toContain('const MAX_UPDATE_ERROR_TEXT = 300')
    expect(src).toContain('function updateErrorText(e: unknown): string')
  })
})

describe('the last compact controls share the 26px baseline and a press receipt', () => {
  it('the sort rows and both toolbar selects reach 26px', () => {
    const overlays = read('src/styles/overlays.css')
    const sort = overlays.slice(overlays.indexOf('.sort-pick {')).split('}')[0]!
    expect(sort).toContain('min-height: 26px')
    expect(overlays).toContain('.sort-pick:active {')
    expect(read('src/styles/layout.css')).toContain('min-height: 26px')
    const select = read('src/styles/settings.css')
    expect(select.slice(select.indexOf('.cite-box select {')).split('}')[0]!).toContain('min-height: 26px')
    expect(select.slice(select.indexOf('.cite-box select {')).split('}')[0]!).toContain('text-overflow: ellipsis')
    expect(select).toContain('.row-menu-item:active:not(:disabled) {')
    expect(select).toContain('.row-menu-item.danger:active:not(:disabled) {')
  })

  it('the dim text token clears AA on the raised input surface', () => {
    const css = read('src/styles/base.css')
    const light = css.slice(css.indexOf(":root[data-theme='light']"))
    const token = (name: string): string => {
      const hit = light.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
      if (!hit) throw new Error('missing ' + name)
      return hit[1]!
    }
    const luminance = (hex: string): number => {
      const h = hex.replace('#', '')
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const [hi, lo] = [luminance(token('fg-dim')), luminance(token('bg-3'))].sort((a, b) => b - a)
    expect((hi! + 0.05) / (lo! + 0.05)).toBeGreaterThanOrEqual(4.5)
  })
})
