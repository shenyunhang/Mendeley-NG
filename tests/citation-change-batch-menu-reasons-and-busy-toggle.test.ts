/**
 * One refresh drain now has one push, and the surfaces that used to be grey
 * or silent while an answer was out now say why.
 *
 * Value-for-value answers first, then source-string guards at each wiring
 * point. No browser, no Electron window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  applyCitationCountChanges,
  citationCountChanges
} from '../shared/citationCountsChanged'
import { mergeCitationCountTable } from '../shared/citationCountsTable'
import { createCitationCountWriteBatch, CITATION_WRITE_BATCH_SIZE } from '../src/lib/citationCountBatch'
import { menuDisabledHint, menuItemTitle, MENU_DISABLED_HINT } from '../src/lib/menuDisabledHint'
import { fullTextToggleView, FULL_TEXT_TOGGLE_KEYS } from '../src/lib/fullTextToggle'
import { trashRestoreHoldHint, trashRowStaticLabels } from '../src/lib/trashRowLabels'
import { selectableMenuIndices } from '../src/lib/menuNav'
import { translate, translatedKeys } from '../src/lib/i18n'
import type {
  CitationCountChange,
  CitationCountEntry,
  CitationCountSource,
  CitationCountsChanged,
  CitationCountsTable
} from '../shared/types'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const entry = (
  source: CitationCountSource,
  count: number,
  fetchedAt = '2026-12-22T01:00:00.000Z'
): CitationCountEntry => ({ source, count, doi: '10.1038/nature14539', fetchedAt })

const change = (docId: string, ...entries: CitationCountEntry[]): CitationCountChange =>
  ({ docId, entries })

describe('one message carries a whole write batch', () => {
  it('normalises both shapes without changing their order', () => {
    const one = change('a', entry('crossref', 1))
    expect(citationCountChanges(one)).toEqual([one])
    const many = [one, change('b', entry('openalex', 2))]
    expect(citationCountChanges({ changes: many })).toEqual(many)
    expect(citationCountChanges({ changes: [] })).toEqual([])
  })

  it('matches the reference per-paper walk value by value', () => {
    const table: CitationCountsTable = {
      a: { crossref: entry('crossref', 7) },
      b: { openalex: entry('openalex', 3) }
    }
    const payloads: CitationCountsChanged[] = [
      change('a', entry('crossref', 7)),
      change('c', entry('semantic-scholar', 9)),
      { changes: [change('a', entry('openalex', 4)), change('b', entry('openalex', 3)), change('b', entry('crossref', 2))] },
      { changes: [] },
      { changes: [change('d', entry('crossref', 11)), change('d', entry('crossref', 12))] }
    ]
    for (const payload of payloads) {
      const reference = citationCountChanges(payload)
        .reduce((t, c) => mergeCitationCountTable(t, c.docId, c.entries), table)
      expect(applyCitationCountChanges(table, payload)).toEqual(reference)
    }
  })

  it('hands the same table back when a whole batch says nothing new', () => {
    const table: CitationCountsTable = { a: { crossref: entry('crossref', 7) } }
    const payload: CitationCountsChanged = {
      changes: [change('a', { ...entry('crossref', 7) }), change('b'), change('missing')]
    }
    expect(applyCitationCountChanges(table, payload)).toBe(table)
  })

  it('ignores a malformed row instead of adding a nameless key', () => {
    const table: CitationCountsTable = {}
    const bad = { changes: [null, { docId: 7, entries: [] }, { docId: 'x' }] } as unknown as CitationCountsChanged
    expect(applyCitationCountChanges(table, bad)).toBe(table)
  })

  it('lets later answers in one batch win, as separate pushes would', () => {
    const table: CitationCountsTable = {}
    const payload: CitationCountsChanged = {
      changes: [change('a', entry('crossref', 1)), change('a', entry('crossref', 2))]
    }
    expect(applyCitationCountChanges(table, payload)['a']?.crossref?.count).toBe(2)
  })

  it('turns six thousand papers into one push per drain', async () => {
    const drains: number[] = []
    let pushes = 0
    let papers = 0
    const batch = createCitationCountWriteBatch(async (rows) => {
      drains.push(rows.length)
      // The main process publishes once per accepted batch, not once per row.
      pushes += 1
      papers += rows.length
    })
    for (let i = 0; i < 6000; i += 1) await batch.add('doc-' + i, [entry('crossref', i)])
    await batch.flush()
    expect(papers).toBe(6000)
    expect(pushes).toBe(6000 / CITATION_WRITE_BATCH_SIZE)
    expect(batch.drains()).toBe(pushes)
    expect(drains.every((n) => n <= CITATION_WRITE_BATCH_SIZE)).toBe(true)
  })

  it('the channel, the preload and the window agree on the two shapes', () => {
    const ipc = read('electron/main/ipc/citationCounts.ts')
    expect(ipc).toContain("'citationCounts:changed', { changes }")
    expect(read('electron/main/ipc/docs.ts'))
      .toContain("'citationCounts:changed', { docId: answer.docId, entries: recorded }")
    expect(read('electron/preload/index.ts')).toContain('cb: (change: CitationCountsChanged) => void')
    expect(read('src/global.d.ts')).toContain('cb: (change: CitationCountsChanged) => void')
    const app = read('src/lib/hooks/useCitationRefresh.ts')
    expect(app).toContain('setCitationCounts((prev) => applyCitationCountChanges(prev, change))')
    expect(app).toContain("import { applyCitationCountChanges } from '../../../shared/citationCountsChanged'")
    const run = read('electron/main/citationRefresh.ts')
    expect(run).toContain('onChanges?: (changes: readonly CitationCountChange[]) => void')
    expect(run).toContain('push(() => sink.onChanges?.(changes))')
  })
})

describe('a disabled menu choice says why, in the interface language', () => {
  it('every reason is a whole dictionary key with an English answer', () => {
    const keys = new Set(translatedKeys())
    for (const [why, sentence] of Object.entries(MENU_DISABLED_HINT)) {
      expect(keys.has(sentence), why).toBe(true)
      expect(translate('zh', sentence)).toBe(sentence)
      expect(translate('en', sentence)).not.toBe(sentence)
      expect(menuDisabledHint(translate.bind(null, 'zh'), why as keyof typeof MENU_DISABLED_HINT))
        .toBe(sentence)
    }
  })

  it('the reason replaces the description only while the item is off', () => {
    expect(menuItemTitle('does X', 'because Y', false)).toBe('does X')
    expect(menuItemTitle('does X', 'because Y', true)).toBe('because Y')
    expect(menuItemTitle('does X', undefined, true)).toBe('does X')
    expect(menuItemTitle(undefined, undefined, false)).toBeUndefined()
  })

  it('the opener keeps its own title and disabled choices stay out of the key stops', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('title={menuItemTitle(it.title, it.disabledHint, !!it.disabled)}')
    expect(menu).toContain('<span className="sr-only"> · {reason}</span>')
    expect(selectableMenuIndices([
      { label: 'live' }, { label: 'off', disabled: true }, { label: 'note', note: true }, { sep: true }
    ])).toEqual([0])
    const toolbar = read('src/components/Toolbar.tsx')
    for (const why of ['noDocs', 'noSavedSearch', 'noRecentSearches', 'refreshBusy']) {
      expect(toolbar).toContain(`menuDisabledHint(t, '${why}')`)
    }
    expect(toolbar).toContain("menuDisabledHint(t, p.undoing ? 'undoBusy' : 'noUndo')")
  })
})

describe('the 全文 toggle and the held recycle-bin rows say what is happening', () => {
  it('a pending read swaps the promise for a status sentence and a busy dot', () => {
    expect(fullTextToggleView(false, false)).toEqual({ busy: false, titleKey: FULL_TEXT_TOGGLE_KEYS.enter })
    expect(fullTextToggleView(false, true)).toEqual({ busy: false, titleKey: FULL_TEXT_TOGGLE_KEYS.leave })
    expect(fullTextToggleView(true, false)).toEqual({ busy: true, titleKey: FULL_TEXT_TOGGLE_KEYS.reading })
    expect(fullTextToggleView(true, true)).toEqual({ busy: true, titleKey: FULL_TEXT_TOGGLE_KEYS.reading })
    const keys = new Set(translatedKeys())
    for (const key of Object.values(FULL_TEXT_TOGGLE_KEYS)) expect(keys.has(key), key).toBe(true)
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('const toggleView = fullTextToggleView(statusPending, p.view.kind === \'fulltext\')')
    expect(toolbar).toContain('title={t(toggleView.titleKey)}')
    expect(toolbar).toContain('{toggleView.busy && <span className="busy-dot" />}')
  })

  it('only the rows the restore gate is held for get the reason', () => {
    const labels = trashRowStaticLabels(translate.bind(null, 'zh'))
    expect(trashRestoreHoldHint(null, 'a', labels.restoreHoldHint)).toBeUndefined()
    expect(trashRestoreHoldHint('a', 'a', labels.restoreHoldHint)).toBeUndefined()
    expect(trashRestoreHoldHint('a', 'b', labels.restoreHoldHint)).toBe(labels.restoreHoldHint)
    expect(new Set(translatedKeys()).has('正在恢复另一篇，等它完成就可以继续。')).toBe(true)
    expect(translate('en', '正在恢复另一篇，等它完成就可以继续。'))
      .toBe('Another paper is being restored. Wait for it to finish to continue.')
    const trash = read('src/components/TrashView.tsx')
    expect(trash).toContain('trashRestoreHoldHint(restoringId, d.id, labels.restoreHoldHint)')
    expect(trash).toContain('<span className="sr-only"> · {labels.restoreHoldHint}</span>')
  })

  it('the new pure modules are in the node type-check whitelist', () => {
    const config = read('tsconfig.node.json')
    expect(config).toContain('"src/lib/menuDisabledHint.ts"')
    expect(config).toContain('"src/lib/fullTextToggle.ts"')
    expect(config).toContain('"shared/**/*.ts"')
  })
})
