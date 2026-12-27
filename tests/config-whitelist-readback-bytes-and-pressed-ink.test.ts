/**
 * A nineteenth pass: the config patch walks the whitelist instead of the
 * caller, the picked-file budget is settled against the bytes that were
 * actually read, the arXiv-by-id answer joins the read budget, the last
 * unbounded waiting FIFO has a ceiling, and the two remaining pressed-state
 * contrast gaps get the same ink the other surfaces already use. Pure rules,
 * source-shape guards and colour arithmetic: no browser, no Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { safeConfigPatch } from '../shared/pathPolicy'
import {
  MAX_PICKED_TEXT_BYTES,
  MAX_PICKED_TOTAL_BYTES,
  pickedSizeVerdict
} from '../shared/importFileRules'
import { MAX_CLOUD_RESPONSE_BYTES, readBoundedResponseText } from '../shared/readBudget'
import { DEFAULT_WORK_QUEUE_LIMIT, queueAtCeiling } from '../shared/workQueueCeiling'
import { columnPickerLabels } from '../src/lib/pickerLabels'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const cssRule = (css: string, marker: string): string =>
  css.slice(css.indexOf(marker), css.indexOf('}', css.indexOf(marker)) + 1)

const hex = (s: string): [number, number, number] => {
  const v = s.replace('#', '')
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number]
}
const luminance = (c: [number, number, number]): number => {
  const f = (x: number): number => {
    const n = x / 255
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
}
const contrast = (a: string, b: [number, number, number] | string): number => {
  const x = luminance(hex(a))
  const y = luminance(typeof b === 'string' ? hex(b) : b)
  const [hi, lo] = [x, y].sort((p, q) => q - p)
  return (hi + 0.05) / (lo + 0.05)
}
const wash = (accent: string, bg: string, alpha: number): [number, number, number] => {
  const a = hex(accent)
  const b = hex(bg)
  return [0, 1, 2].map((i) => Math.round(a[i] * alpha + b[i] * (1 - alpha))) as [number, number, number]
}

describe('the config patch walks a fixed whitelist', () => {
  it('iterates CONFIG_KEYS, not the caller-owned object', () => {
    const pathPolicy = read('shared/pathPolicy.ts')
    const fn = pathPolicy.slice(pathPolicy.indexOf('export function safeConfigPatch'))
    expect(fn).toContain('for (const key of Object.keys(CONFIG_KEYS))')
    expect(fn).not.toContain('Object.keys(raw)')
    expect(fn).toContain("if (FORBIDDEN.has(key) || !(key in CONFIG_KEYS)) continue")
    expect(fn).toContain('return out as Partial<AppConfig>')
  })

  it('keeps every legal field and drops an arbitrary number of extra keys', () => {
    const hostile: Record<string, unknown> = {}
    for (let i = 0; i < 5000; i++) hostile[`junk${i}`] = 'x'.repeat(8)
    hostile.fontSize = 16
    hostile.theme = 'dark'
    expect(safeConfigPatch(hostile)).toEqual({ fontSize: 16, theme: 'dark' })
    expect(safeConfigPatch({ ...hostile, fontSize: 900 })).toEqual({ theme: 'dark' })
    expect(safeConfigPatch({ junk1: 1, junk2: 2 })).toEqual({})
  })

  it('the IPC writer still hands its patch to the same rule', () => {
    expect(read('electron/main/ipc/library.ts')).toContain('safeConfigPatch(')
    expect(read('shared/pathPolicy.ts')).toContain('satisfies Record<keyof AppConfig, true>')
  })
})

describe('the picked-file budget is settled against the real bytes', () => {
  it('the dialog keeps its three shared lanes and the pre-read verdict', () => {
    const src = read('electron/main/ipc/system.ts')
    expect(src).toContain('pickedSizeVerdict(size, pickedBudget.used, pickedFileByteCap(name))')
    expect(src).toContain('pickedBudget.used += size')
    expect(src.indexOf('pickedSizeVerdict(')).toBeLessThan(src.indexOf('await fsp.readFile(p)'))
    expect(src).toContain('PICKED_FILE_LANES,')
    expect(src).toContain('MAX_PICKED_TOTAL_BYTES,')
  })

  it('charges only the delta after both read shapes and refunds a dropped answer', () => {
    const src = read('electron/main/ipc/system.ts')
    const lane = src.slice(src.indexOf('const pickedBudget'), src.indexOf('const files: PickedImportFile[]'))
    expect(lane).toContain('const cap = pickedFileByteCap(name)')
    expect(lane).toContain('const chargeActualBytes = (actual: number): boolean =>')
    expect(lane).toContain('if (actual > cap) return false')
    expect(lane).toContain('if (pickedBudget.used + delta > MAX_PICKED_TOTAL_BYTES) return false')
    expect(lane).toContain('pickedBudget.used += delta')
    expect(lane).toContain('pickedBudget.used -= reserved')
    expect(lane).toContain('if (!chargeActualBytes(raw.byteLength)) return skipOversized()')
    expect(lane).toContain("const text = await fsp.readFile(p, 'utf-8')")
    expect(lane).toContain("if (!chargeActualBytes(Buffer.byteLength(text, 'utf8'))) return skipOversized()")
    expect(lane).toContain('return { name, text }')
    expect(lane).toContain('return { skipped: name }')
  })

  it('does not change the answer shape or the skipped path', () => {
    const src = read('electron/main/ipc/system.ts')
    expect(src).toContain('const files: PickedImportFile[] = []')
    expect(src).toContain('const skipped: string[] = []')
    expect(src).toContain('PickedImportFile | { skipped: string }')
    expect(pickedSizeVerdict(undefined, 0)).toBe('unknown-size')
    expect(pickedSizeVerdict(MAX_PICKED_TEXT_BYTES + 1, 0, MAX_PICKED_TEXT_BYTES)).toBe('too-large')
    expect(pickedSizeVerdict(1, MAX_PICKED_TOTAL_BYTES)).toBe('over-budget')
  })
})

describe('arXiv by id joins the same read budget as arXiv by title', () => {
  it('no unbounded text() survives in the lookup module', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('  readBoundedResponseText')
    expect(src.match(/readBoundedResponseText\(r\)/g) ?? []).toHaveLength(2)
    expect(src).not.toContain('await r.text()')
  })

  it('both arXiv functions gate the body before they split the feed', () => {
    const src = read('electron/main/lookup.ts')
    for (const fn of ['arxivByTitle', 'arxivById']) {
      const body = src.slice(src.indexOf(`async function ${fn}`))
      const gate = body.indexOf('readBoundedResponseText(r)')
      expect(gate).toBeGreaterThan(-1)
      expect(gate).toBeLessThan(body.indexOf("split('<entry>'"))
      expect(body.slice(gate, gate + 120)).toContain('if (body === null) return []')
    }
  })

  it('the ceiling still admits a real single-record Atom answer', async () => {
    const feed = '<feed><entry><title>One paper</title></entry></feed>'
    const res = { text: async () => feed }
    expect(await readBoundedResponseText(res)).toBe(feed)
    expect(await readBoundedResponseText({ text: async () => 'x'.repeat(64) }, 8)).toBeNull()
    expect(MAX_CLOUD_RESPONSE_BYTES).toBeGreaterThan(feed.length * 1000)
  })
})

describe('the last unbounded waiting FIFO has a ceiling', () => {
  it('names a ceiling and applies it at the append site', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('import { queueAtCeiling }')
    expect(src).toContain('const MAX_FT_PENDING = 512')
    const append = src.slice(src.indexOf('if (busy) {', src.indexOf('export async function ftAdd')))
    expect(append.slice(0, 300)).toContain('if (pendingIds.has(d.id)) continue')
    expect(append.slice(0, 300)).toContain('queueAtCeiling(pending.length, MAX_FT_PENDING)')
    expect(append.slice(0, 300)).toContain('pendingIds.add(d.id)')
    expect(append.slice(0, 300)).toContain('pending.push(d)')
    expect(append.slice(0, 300)).toContain('break')
  })

  it('keeps the drain and the honest pending count', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('export function ftPending(): number')
    expect((src.match(/pendingIds\.clear\(\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('const pendingIds = new Set<string>()')
  })

  it('the shared queue ceiling is the same pure rule', () => {
    expect(queueAtCeiling(511, 512)).toBe(false)
    expect(queueAtCeiling(512, 512)).toBe(true)
    expect(queueAtCeiling(DEFAULT_WORK_QUEUE_LIMIT - 1, DEFAULT_WORK_QUEUE_LIMIT)).toBe(false)
    expect(queueAtCeiling(DEFAULT_WORK_QUEUE_LIMIT, DEFAULT_WORK_QUEUE_LIMIT)).toBe(true)
  })
})

describe('the column card names what each repeated control belongs to', () => {
  it('up, down and delete-view names carry the row identity', () => {
    const src = read('src/components/ColumnPicker.tsx')
    expect(src.match(/labels\.columns\.get\(c\.key\)/g) ?? []).toHaveLength(3)
    expect(src).toContain('${labels.up} ${labels.columns.get(c.key)')
    expect(src).toContain('${labels.down} ${labels.columns.get(c.key)')
    expect(src).toContain('${labels.deleteView} ${v.name}')
    expect(src).not.toContain('aria-label={labels.up}')
    expect(src).not.toContain('aria-label={labels.down}')
    expect(src).not.toContain('aria-label={labels.deleteView}')
  })

  it('the labels themselves stay language-level static words', () => {
    const t = (k: string): string => k
    const labels = columnPickerLabels(t)
    expect(labels.up).toBe('上移')
    expect(labels.down).toBe('下移')
    expect(labels.deleteView).toBe('删除这个视图')
    expect(labels.columns.size).toBeGreaterThan(5)
  })

  it('composed names are unique across the card', () => {
    const t = (k: string): string => k
    const labels = columnPickerLabels(t)
    const names = [...labels.columns.values()].flatMap((name) => [
      `${labels.up} ${name}`,
      `${labels.down} ${name}`
    ])
    names.push(`${labels.deleteView} 视图一`, `${labels.deleteView} 视图二`)
    expect(new Set(names).size).toBe(names.length)
  })
})

describe('the wheel burst cannot close a card that is not there', () => {
  it('the handler is mounted only while a card exists', () => {
    const src = read('src/components/PdfViewer.tsx')
    expect(src).toContain('onWheel={cite || citePinned ? closeCite : undefined}')
    expect(src).not.toContain('onWheel={closeCite}')
  })

  it('closeCite exits before the timer cancel and both state setters', () => {
    const src = read('src/components/PdfViewer.tsx')
    const body = src.slice(src.indexOf('const closeCite = () => {'), src.indexOf('const dropCite'))
    expect(body).toContain('if (!cite && !citePinned && citeTap.pinned() === null) return')
    expect(body.indexOf('return')).toBeLessThan(body.indexOf('citeTap.clear()'))
    expect(body).toContain('setCitePinned(false)')
    expect(body).toContain('clearCard()')
  })
})

describe('the two pressed-state ink gaps are closed', () => {
  it('the duplicate row pressed wash uses full-strength ink for the badge', () => {
    const css = read('src/styles/tree-actions.css')
    const rule = cssRule(css, '.dupe-group .trash-row:active,')
    expect(rule).toContain('background: var(--btn-hover)')
    expect(rule).toContain('--fg-dim: var(--fg);')
    expect(rule).toContain('--accent-text: var(--fg);')
    const darkWash = wash('#7cc7f5', '#2a3d51', 0.16)
    const lightWash = wash('#1d6fb8', '#d5e6f8', 0.10)
    expect(contrast('#7cc7f5', darkWash)).toBeLessThan(4.5)
    expect(contrast('#e8e8e8', darkWash)).toBeGreaterThan(4.5)
    expect(contrast('#175f9e', lightWash)).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#1c1e21', lightWash)).toBeGreaterThan(4.5)
  })

  it('the pressed preview-tab buttons take --fg instead of --fg-dim', () => {
    const css = read('src/styles/panes.css')
    const rule = cssRule(css, '.paper-tab-pin:active:not(:disabled),')
    expect(rule).toContain('.paper-tab-close:active:not(:disabled)')
    expect(rule).toContain('color: var(--fg);')
    expect(contrast('#9cb1c6', '#324a60')).toBeLessThan(4.5)
    expect(contrast('#586c83', '#c5dcf2')).toBeLessThan(4.5)
    expect(contrast('#e8e8e8', '#324a60')).toBeGreaterThan(4.5)
    expect(contrast('#1c1e21', '#c5dcf2')).toBeGreaterThan(4.5)
  })
})
