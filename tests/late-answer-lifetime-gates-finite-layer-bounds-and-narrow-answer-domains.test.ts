import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createExportRunLife } from '../src/lib/exportRunLife'
import { overlayHitBounds } from '../src/lib/annotationOverlay'
import { linksOf } from '../src/lib/pdflinks'
import { lookupAnswerKey, MAX_LOOKUP_KEY_FIELD } from '../shared/lookupFlights'
import { MAX_EXPORT_PATH_LENGTH } from '../shared/ipcInputCaps'
import { reattachAnswerRows, reattachAnswerRowsFor } from '../shared/reattachAnswerPlan'
import { summariseIpcTimings, type IpcTimingRecord } from '../electron/main/ipc/timing'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

const row = (channel: string, syncMs: number): IpcTimingRecord => ({
  channel,
  syncMs,
  totalMs: syncMs,
  settled: 'sync'
})

describe('a write queue answer belongs to the pane that asked for it', () => {
  it('both selection answers ask the lifetime gate before the paper gate', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(hook).toContain('if (alive.current && docIdRef.current === docId) setSel(a.id)')
    expect(hook).toContain('if (alive.current && docIdRef.current === docId) {')
    expect((hook.match(/if \(alive\.current && docIdRef\.current === docId\)/g) ?? [])).toHaveLength(5)
    expect(hook.indexOf('if (!saved) return null'))
      .toBeLessThan(hook.indexOf('if (alive.current && docIdRef.current === docId) setSel(a.id)'))
  })

  it('the status read cleanup cannot unlock a newer generation', () => {
    const bar = read('src/components/Toolbar.tsx')
    expect(bar).toContain('if (belongsHere()) setStatusPending(false)')
    expect(bar.indexOf('const belongsHere ='))
      .toBeLessThan(bar.indexOf('if (belongsHere()) setStatusPending(false)'))
    expect(bar).toContain('if (!belongsHere()) return')
    expect(bar).toContain('if (belongsHere()) p.onErr(friendlyError(e, t(\'索引状态读取失败\'), t))')
  })

  it('the lifetime controller still answers dispose, revive and double retire', () => {
    const life = createExportRunLife()
    expect(life.mayReport()).toBe(true)
    life.dispose()
    expect(life.mayReport()).toBe(false)
    life.revive()
    expect(life.mayReport()).toBe(true)
    let offs = 0
    const off = () => { offs++ }
    expect(life.install(off)).toBe(true)
    life.retire(off)
    life.retire(off)
    expect(offs).toBe(1)
  })
})

describe('the plain export chains ask the same lifetime rule as the long run', () => {
  it('the dialog cleanup releases only the ref unconditionally', () => {
    const exp = read('src/lib/hooks/useExport.ts')
    const at = exp.indexOf('savingRef.current = false')
    expect(at).toBeGreaterThan(0)
    expect(exp.slice(at, at + 160)).toContain('if (runLife.current.mayReport()) setSaving(false)')
    expect(exp).toContain('if (!runLife.current.mayReport()) return')
  })

  it('three dialog answers and three failure arms are gated', () => {
    const exp = read('src/lib/hooks/useExport.ts')
    expect((exp.match(/if \(!runLife\.current\.mayReport\(\) \|\| !r\) return/g) ?? []))
      .toHaveLength(3)
    // cancelLeave already had the same failure arm; the three plain exports
    // bring the count from one to four.
    expect((exp.match(/if \(runLife\.current\.mayReport\(\)\) setErr\(friendlyError/g) ?? []))
      .toHaveLength(4)
    for (const label of ['导出失败', '导出笔记失败', '导出标注失败']) {
      expect(exp).toContain(`if (runLife.current.mayReport()) setErr(friendlyError(e, t('${label}'), t))`)
    }
    expect(exp).toContain('if (!runLife.current.mayReport()) return\n      const pickedIds')
    expect((exp.match(/mayReport\(\)/g) ?? []).length).toBeGreaterThanOrEqual(8)
  })
})

describe('a PDF annotation rectangle cannot become Infinity% of the page', () => {
  it('linksOf keeps only the finite external link boxes', async () => {
    const pdf = {
      getPage: async () => ({
        getViewport: () => ({ width: 600, height: 800 }),
        getAnnotations: async () => [
          { subtype: 'Link', rect: [10, 20, 30, 40], url: 'https://example.org/good' },
          // Both corners are finite; only the derived difference overflows.
          { subtype: 'Link', rect: [-1e308, 20, 1e308, 40], url: 'https://example.org/wide' },
          { subtype: 'Link', rect: [Number.NaN, 20, 30, 40], url: 'https://example.org/nan' },
          { subtype: 'Link', rect: [10, 20, 30, 40], url: 'mailto:nobody@example.org' }
        ]
      }),
      getDestination: async () => null,
      getPageIndex: async () => 0
    }
    const boxes = await linksOf(pdf as never, 1)
    expect(boxes).toHaveLength(1)
    expect(boxes[0]!.url).toBe('https://example.org/good')
    for (const v of [boxes[0]!.x, boxes[0]!.y, boxes[0]!.w, boxes[0]!.h]) {
      expect(Number.isFinite(v)).toBe(true)
    }
  })

  it('the link box owns the finite rule on corners, derived sizes and offsets', () => {
    const links = read('src/lib/pdflinks.ts')
    expect(links).toContain('for (const corner of [rect[0], rect[1], rect[2], rect[3]])')
    expect(links).toContain('if (!Number.isFinite(w) || !Number.isFinite(h)) return null')
    expect(links).toContain('if (!Number.isFinite(x) || !Number.isFinite(y)) return null')
    expect(links.indexOf('if (!Number.isFinite(w) || !Number.isFinite(h)) return null'))
      .toBeLessThan(links.indexOf('return { x, y, w, h }'))
  })

  it('overlayHitBounds answers zero for a non-finite rect', () => {
    expect(overlayHitBounds({ x: Number.POSITIVE_INFINITY, y: 0, w: 0.2, h: 0.1 }))
      .toEqual({ left: '0%', top: '0%', width: '0%', height: '0%' })
    expect(overlayHitBounds({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }))
      .toEqual({ left: '10%', top: '20%', width: '30%', height: '40%' })
  })

  it('the four handwritten percentage layers now read the shared rule', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect((viewer.match(/\.\.\.overlayHitBounds\(/g) ?? [])).toHaveLength(4)
    expect(viewer).toContain('overlayHitBounds(d)')
    expect(viewer).toContain('overlayHitBounds(l)')
    expect(viewer).not.toContain('left: `${l.x * 100}%`')
    expect(viewer).not.toContain('left: `${d.x * 100}%`')
    expect(viewer).toContain('style={overlayHitStyle(rect, color, selected)}')
  })

  it('the two identity-cache loops refuse a non-page key', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect((viewer.match(/if \(!Number\.isInteger\(n\) \|\| n < 1\) continue/g) ?? []))
      .toHaveLength(2)
    expect(viewer.indexOf('if (!Number.isInteger(n) || n < 1) continue'))
      .toBeLessThan(viewer.indexOf('if (!links[n].length) continue'))
    expect(viewer).toContain('const key = citeHotspotKey(n, i, j)')
  })
})

describe('an injected measurement cannot poison the diagnostic answer', () => {
  it('non-finite syncMs contributes zero but still counts as a call', () => {
    const s = summariseIpcTimings([
      row('a', 10),
      row('a', Number.NaN),
      row('b', Number.POSITIVE_INFINITY),
      row('c', 1e308)
    ])
    expect(s.calls).toBe(4)
    expect(Number.isFinite(s.blockedMs)).toBe(true)
    expect(Number.isFinite(s.worstBlockMs)).toBe(true)
    expect(s.blockedMs).toBeGreaterThanOrEqual(10)
    expect(s.byChannel['a']).toEqual({ calls: 2, blockedMs: 10, worstBlockMs: 10 })
    expect(s.byChannel['b']).toEqual({ calls: 1, blockedMs: 0, worstBlockMs: 0 })
    for (const b of Object.values(s.byChannel)) {
      expect(Number.isFinite(b.blockedMs)).toBe(true)
      expect(Number.isFinite(b.worstBlockMs)).toBe(true)
    }
  })

  it('the summary normalises the measurement before every accumulator', () => {
    const timing = read('electron/main/ipc/timing.ts')
    expect(timing).toContain('const ms = Number.isFinite(r.syncMs) && r.syncMs >= 0 && r.syncMs <= MAX_TIMING_SYNC_MS')
    expect(timing).toContain('blockedMs += ms')
    expect(timing).toContain('b.blockedMs += ms')
    expect(timing.indexOf('const ms = Number.isFinite(r.syncMs)'))
      .toBeLessThan(timing.indexOf('blockedMs += ms'))
  })
})

describe('the narrow answer and the answer-cache key share the field domains', () => {
  it('a long document id cannot size an answer-cache key', () => {
    expect(lookupAnswerKey('a')).toBe('["a","","",""]')
    expect(lookupAnswerKey('a', '10.1/x', 'Paper A', 2024))
      .toBe('["a","10.1/x","Paper A",2024]')
    const long = 'x'.repeat(256 * 1024)
    const key = lookupAnswerKey(long, long, long, 2024)
    expect(key.length).toBeLessThan(4 * MAX_LOOKUP_KEY_FIELD)
    expect(JSON.parse(key)[0]).toHaveLength(MAX_LOOKUP_KEY_FIELD)
  })

  it('a non-finite year is absent from the key, not a null or a long string', () => {
    expect(JSON.parse(lookupAnswerKey('a', undefined, undefined, Number.NaN))[3]).toBe('')
    expect(JSON.parse(lookupAnswerKey('a', undefined, undefined, Number.POSITIVE_INFINITY))[3]).toBe('')
    expect(lookupAnswerKey('a', undefined, undefined, 2024))
      .not.toBe(lookupAnswerKey('a', undefined, undefined, 2025))
  })

  it('the cap stays one shared slice and the year gets its own rule', () => {
    const flights = read('shared/lookupFlights.ts')
    expect((flights.match(/slice\(0, MAX_LOOKUP_KEY_FIELD\)/g) ?? [])).toHaveLength(1)
    expect(flights).toContain('const keyYear = typeof year === \'number\' && Number.isFinite(year) ? year : \'\'')
    expect(flights).toContain('JSON.stringify([keyField(docId), keyField(doi), keyField(title), keyYear])')
  })

  it('reattachAnswerRows drops an id or a path outside its domain', () => {
    const changes = new Map<string, string | undefined>([
      ['a', 'a.pdf'],
      ['b', undefined],
      ['__proto__', 'proto.pdf'],
      ['c', 'x'.repeat(MAX_EXPORT_PATH_LENGTH + 1)]
    ])
    const rows = reattachAnswerRows(changes)
    expect(rows).toEqual([{ id: 'a', localPdf: 'a.pdf' }, { id: 'b', localPdf: undefined }])
    expect('localPdf' in rows[1]!).toBe(true)
  })

  it('the narrow answer still matches rows by id with the doors installed', () => {
    const docs = [{ id: 'a', title: 'Paper A' }, { id: 'b', title: 'Paper B' }]
    const matched = [{ id: 'a', localPdf: 'a.pdf' }, { id: 'b', localPdf: undefined }]
    expect(reattachAnswerRowsFor(docs, matched))
      .toEqual(reattachAnswerRows(new Map([['a', 'a.pdf']])))
    expect(reattachAnswerRowsFor(docs, docs)).toEqual([])
  })

  it('the narrow answer names both shared domains', () => {
    const plan = read('shared/reattachAnswerPlan.ts')
    expect(plan).toContain('if (!isDocIdAllowed(id)) continue')
    expect(plan).toContain('if (localPdf !== undefined && !isWithinLength(localPdf, MAX_EXPORT_PATH_LENGTH)) continue')
    expect(plan.indexOf('if (!isDocIdAllowed(id)) continue'))
      .toBeLessThan(plan.indexOf('rows.push({ id, localPdf })'))
  })

  it('the single-row cloud answer door asks the cloud-id domain too', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs).toContain('function acceptCloudAnswer<T>(answer: T): T')
    expect(docs).toContain('if (!isCloudAnswerAllowed(answer)) throw new Error(CLOUD_INPUT_REFUSED)')
    expect(docs).toContain('if (id !== undefined && !isCloudIdAllowed(id)) throw new Error(CLOUD_INPUT_REFUSED)')
    expect((docs.match(/acceptCloudAnswer\(await /g) ?? [])).toHaveLength(7)
    expect(docs.indexOf('if (!isCloudAnswerAllowed(answer)) throw new Error(CLOUD_INPUT_REFUSED)'))
      .toBeLessThan(docs.indexOf('if (id !== undefined && !isCloudIdAllowed(id))'))
  })
})
