/**
 * A thirteenth pass: the three numeric config keys the write policy left
 * unbounded now quote the ranges their consumers clamp to; colWidths has an
 * item cap like every other collection; the clipboard read has the same
 * budget as the write; the PDF scheme's deadline is a timer that is released
 * in `finally`; and the last unbounded text boxes (the details metadata
 * fields, the page budget and the page number) know their ceilings. Pure
 * rules plus source-shape guards: no browser, no Electron window, no library.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { isAllowedPageBudget, FULL_TEXT_MAX_PAGES } from '../shared/fullTextPages'
import { FULL_TEXT_ALL_PAGES } from '../shared/types'
import { isAllowedPaneWidth, LEFT_MAX, LEFT_MIN, RIGHT_MAX, RIGHT_MIN } from '../shared/paneBounds'
import { safeConfigPatch } from '../shared/pathPolicy'
import { MAX_CLOUD_BODY_STRING, MAX_CLIPBOARD_TEXT } from '../shared/ipcInputCaps'
import {
  METADATA_CAP_HINT_ID,
  METADATA_FIELD_CAP,
  clipMetadataField,
  metadataFieldAtCap,
  metadataFieldsAtCap
} from '../src/lib/metadataFieldCap'
import { PAGE_BUDGET_FIELD_CAP, pendingBudgetChange } from '../src/lib/pageBudgetCommit'
import { clampLeft, clampRight, LEFT_MIN as UI_LEFT_MIN, RIGHT_MAX as UI_RIGHT_MAX } from '../src/lib/panes'
import { clipInputText } from '../src/lib/inputCeiling'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('a config number is one number on both sides of the IPC boundary', () => {
  it('the page budget accepts the sentinel and the whole range only', () => {
    expect(isAllowedPageBudget(FULL_TEXT_ALL_PAGES)).toBe(true)
    expect(isAllowedPageBudget(1)).toBe(true)
    expect(isAllowedPageBudget(FULL_TEXT_MAX_PAGES)).toBe(true)
    for (const bad of [FULL_TEXT_MAX_PAGES + 1, 1e9, -1, 1.5, NaN, Infinity, '3', null]) {
      expect(isAllowedPageBudget(bad)).toBe(false)
    }
  })

  it('refuses a numeric patch the renderer or the index would immediately clamp', () => {
    expect(safeConfigPatch({ ftPages: 3 })).toEqual({ ftPages: 3 })
    expect(safeConfigPatch({ ftPages: 1e9 }).ftPages).toBeUndefined()
    expect(safeConfigPatch({ paneLeft: 240, paneRight: 46 })).toEqual({ paneLeft: 240, paneRight: 46 })
    expect(safeConfigPatch({ paneLeft: 1e9, paneRight: -3 })).toEqual({})
    // Neighbouring numeric and text keys keep their own rules.
    expect(safeConfigPatch({ fontSize: 15, theme: 'dark', language: 'en' }))
      .toEqual({ fontSize: 15, theme: 'dark', language: 'en' })
    expect(safeConfigPatch({ fontSize: 900 }).fontSize).toBeUndefined()
  })

  it('the pane range is the one range the layout hook clamps to', () => {
    expect(UI_LEFT_MIN).toBe(LEFT_MIN)
    expect(UI_RIGHT_MAX).toBe(RIGHT_MAX)
    expect(LEFT_MAX).toBe(520)
    expect(RIGHT_MIN).toBe(22)
    expect(clampLeft(1e9)).toBe(LEFT_MAX)
    expect(clampRight(1e9)).toBe(RIGHT_MAX)
    expect(isAllowedPaneWidth(LEFT_MAX, 'left')).toBe(true)
    expect(isAllowedPaneWidth(RIGHT_MAX, 'right')).toBe(true)
    expect(isAllowedPaneWidth(LEFT_MAX + 1, 'left')).toBe(false)
    expect(isAllowedPaneWidth(RIGHT_MIN - 0.1, 'right')).toBe(false)
    expect(isAllowedPaneWidth(240, 'right')).toBe(false)
    expect(isAllowedPaneWidth('240', 'left')).toBe(false)
    expect(read('src/lib/panes.ts')).toContain("} from '../../shared/paneBounds'")
  })

  it('colWidths has an item cap and still accepts legal widths', () => {
    const legal = { title: 240, year: 48 }
    expect(safeConfigPatch({ colWidths: legal }).colWidths).toEqual(legal)
    expect(safeConfigPatch({ colWidths: { title: 1e9 } }).colWidths).toBeUndefined()
    const many: Record<string, number> = {}
    for (let i = 0; i <= 64; i++) many[`col${i}`] = 100
    expect(safeConfigPatch({ colWidths: many }).colWidths).toBeUndefined()
    delete many.col64
    expect(safeConfigPatch({ colWidths: many }).colWidths).toEqual(many)
    expect(read('shared/pathPolicy.ts')).toContain('keys.length <= MAX_CONFIG_LIST_ITEMS')
    expect(read('shared/pathPolicy.ts')).toContain("if (key === 'ftPages' && !isAllowedPageBudget(value)) continue")
  })
})

describe('the clipboard read is bounded like the clipboard write', () => {
  it('quotes the same shared constant at both ends of the channel', () => {
    const system = read('electron/main/ipc/system.ts')
    expect(system).toContain('if (!isWithinLength(value, MAX_CLIPBOARD_TEXT)) return false')
    expect(system).toContain('return isWithinLength(value, MAX_CLIPBOARD_TEXT) ? value : \'\'')
    expect(MAX_CLIPBOARD_TEXT).toBe(64 * 1024 * 1024)
  })
})

describe('the PDF scheme releases its deadline on every exit', () => {
  it('one controller owns both arms and the finally clears both', () => {
    const index = read('electron/main/index.ts')
    expect(index).toContain('const ctl = new AbortController()')
    expect(index).toContain('const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)')
    expect(index).toContain('deadline.unref?.()')
    expect(index).toContain("req.signal.addEventListener('abort', cancel, { once: true })")
    expect(index).toContain('if (req.signal.aborted) cancel()')
    expect(index).toContain('signal: ctl.signal')
    expect(index).not.toContain('signal: AbortSignal.any')
    const tail = index.slice(index.indexOf('const ctl = new AbortController()'))
    expect(tail.indexOf('clearTimeout(deadline)')).toBeGreaterThan(tail.indexOf('catch (e)'))
    expect(tail).toContain("req.signal.removeEventListener('abort', cancel)")
  })
})

describe('the last unbounded text boxes know their doors', () => {
  it('the metadata ceiling is the cloud PATCH string ceiling', () => {
    expect(METADATA_FIELD_CAP).toBe(MAX_CLOUD_BODY_STRING)
    expect(METADATA_CAP_HINT_ID).toBe('metadata-cap-hint')
    expect(clipMetadataField('x'.repeat(METADATA_FIELD_CAP + 10)).text).toHaveLength(METADATA_FIELD_CAP)
    expect(clipMetadataField('x'.repeat(METADATA_FIELD_CAP + 10)).clipped).toBe(true)
    expect(metadataFieldAtCap('x'.repeat(METADATA_FIELD_CAP))).toBe(true)
    expect(metadataFieldAtCap('short')).toBe(false)
    expect(metadataFieldsAtCap({ title: 'short', url: '' }, 'x'.repeat(METADATA_FIELD_CAP))).toBe(true)
    expect(metadataFieldsAtCap({ title: 'short' }, 'tags')).toBe(false)
  })

  it('every editable metadata input goes through the one capped shape', () => {
    const panel = read('src/components/DetailsPanel.tsx')
    for (const key of [
      'title', 'authors', 'year', 'source', 'citation_key', 'doi', 'volume',
      'issue', 'pages', 'publisher', 'keywords', 'url'
    ]) expect(panel).toContain(`{...cappedField('${key}', form.${key})}`)
    expect(panel).toContain('{...cappedTags}')
    expect(panel).toContain('maxLength: METADATA_FIELD_CAP')
    expect(panel).toContain('clipMetadataField(e.target.value).text')
    expect(panel).toContain("'aria-describedby': metadataFieldAtCap(value) ? METADATA_CAP_HINT_ID : undefined")
    expect(panel).toContain('{metadataAtCap && (')
    expect(panel).toContain('aria-live="off"')
    // Tags keep their own state: they are patched on blur, not by 保存.
    expect(panel).toContain('setTags(clipMetadataField(e.target.value).text)')
  })

  it('the page-budget field bounds the render-time parse', () => {
    expect(PAGE_BUDGET_FIELD_CAP).toBe(32)
    expect(clipInputText('5'.repeat(100), PAGE_BUDGET_FIELD_CAP).text).toHaveLength(32)
    expect(pendingBudgetChange('50', 0).applied).toBe(50)
    expect(pendingBudgetChange('全部', 0).changed).toBe(false)
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('maxLength={PAGE_BUDGET_FIELD_CAP}')
    expect(settings).toContain('clipInputText(e.target.value, PAGE_BUDGET_FIELD_CAP).text')
    expect(settings).toContain("? 'settings-ft-pages-note settings-ft-pages-cap-hint'")
    expect(settings).toContain('id="settings-ft-pages-cap-hint"')
    expect(read('src/lib/pageBudgetCommit.ts')).toContain('export const PAGE_BUDGET_FIELD_CAP = 32')
  })

  it('the page-number box has a ceiling as well as an inputMode', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const PAGE_DRAFT_CAP = 10')
    expect(viewer).toContain('maxLength={PAGE_DRAFT_CAP}')
    expect(viewer).toContain('clipInputText(e.target.value, PAGE_DRAFT_CAP).text')
    expect(viewer).toContain('inputMode="numeric"')
  })
})
