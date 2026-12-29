/**
 * A twenty-first pass: the nested endpoint fields that escaped the whole-write
 * text budget, the authorization invoke with no main-process in-flight gate,
 * the one catalogue source without an item ceiling, and the row action buttons
 * whose accessible names were the same on every row. Pure rules plus
 * source-shape guards; no browser, no Electron.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MAX_ANNOTATION_SYNC_CLOUD,
  MAX_ANNOTATION_SYNC_TOTAL_TEXT,
  isAnnotationSyncIntentAllowed
} from '../shared/annotationSyncIntent'
import {
  MAX_CLOUD_BODY_ARRAY,
  MAX_CLOUD_BODY_KEYS,
  MAX_CLOUD_BODY_STRING
} from '../shared/ipcInputCaps'
import { MAX_ARXIV_ENTRIES, MAX_CATALOG_ITEMS, MAX_CROSSREF_ITEMS } from '../shared/readBudget'
import { folderRowLabels } from '../src/lib/folderRowLabels'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const normal = { id: 'c1', type: 'highlight', text: 'a highlight', created: '2026-01-01' }
const position = () => ({ top_left: { x: 0, y: 0 }, bottom_right: { x: 1, y: 1 }, page: 1 })
const intent = (cloud: unknown[], uploaded: unknown[] = []) => ({ docId: 'paper-1', cloud, uploaded })
const cloudWith = (positions: unknown[]) => intent([{ ...normal, positions }])
const uploadWith = (extra: Record<string, unknown>) =>
  intent([normal], [{ id: 'l', remoteId: 'r', pos: [], ...extra }])

describe('the sync intent charges nested endpoint fields into one whole-write budget', () => {
  it('a small unknown field on a cloud position is still accepted', () => {
    expect(isAnnotationSyncIntentAllowed(cloudWith([{ ...position(), last_modified: '2026-02-01' }]))).toBe(true)
  })

  it('a small unknown field on an uploaded row is still accepted', () => {
    expect(isAnnotationSyncIntentAllowed(uploadWith({ revision: 'r2' }))).toBe(true)
  })

  it('a corner pair extra key cannot carry an unbounded string', () => {
    expect(isAnnotationSyncIntentAllowed(cloudWith([
      { ...position(), blob: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) }
    ]))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(cloudWith([
      { ...position(), blob: 'x'.repeat(MAX_CLOUD_BODY_STRING) }
    ]))).toBe(true)
  })

  it('an uploaded row extra key cannot carry an unbounded string', () => {
    expect(isAnnotationSyncIntentAllowed(uploadWith({
      blob: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1)
    }))).toBe(false)
  })

  it('strings inside a nested extra object are charged too', () => {
    expect(isAnnotationSyncIntentAllowed(cloudWith([
      { ...position(), extra: { profile: { blob: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) } } }
    ]))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(cloudWith([
      { ...position(), extra: { profile: { blob: 'ok' } } }
    ]))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(uploadWith({
      extra: { profile: { blob: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) } }
    }))).toBe(false)
  })

  it('a deep or fan-out nested value is refused by the bounded walk', () => {
    let deep: Record<string, unknown> = { blob: 'ok' }
    for (let i = 0; i < 8; i++) deep = { nested: deep }
    expect(isAnnotationSyncIntentAllowed(uploadWith({ extra: deep }))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(uploadWith({
      extra: new Array(MAX_CLOUD_BODY_ARRAY + 1).fill('ok')
    }))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(cloudWith([
      { ...position(), extra: Object.fromEntries(
        Array.from({ length: MAX_CLOUD_BODY_KEYS + 1 }, (_, i) => ['k' + i, 'v'])
      ) }
    ]))).toBe(false)
  })

  it('the two arms share one budget and keep the old per-field accounting', () => {
    const src = read('shared/annotationSyncIntent.ts')
    expect(src).toContain('const budget: SyncTextBudget = { used: 0 }')
    expect(src).toContain('cloudAllowed(intent.cloud, budget) && uploadedAllowed(intent.uploaded, budget)')
    expect((src.match(/let totalText = budget\.used/g) ?? [])).toHaveLength(2)
    expect((src.match(/budget\.used = totalText/g) ?? [])).toHaveLength(2)
    expect((src.match(/const nested = nestedTextBytes\(value\)/g) ?? [])).toHaveLength(2)
    expect(src).toContain('if (typeof value === \'string\') totalText += value.length')
    expect(src).toContain('totalText += 2 * row.text.length')
    expect(src).toContain('if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false')
    expect(src.indexOf('if (totalText > MAX_ANNOTATION_SYNC_TOTAL_TEXT) return false'))
      .toBeGreaterThan(src.indexOf('if (typeof value === \'string\') totalText += value.length'))
  })

  it('the existing shape ceilings are unchanged', () => {
    expect(MAX_ANNOTATION_SYNC_TOTAL_TEXT).toBeGreaterThan(MAX_CLOUD_BODY_STRING)
    expect(isAnnotationSyncIntentAllowed(intent(new Array(MAX_ANNOTATION_SYNC_CLOUD + 1).fill(normal)))).toBe(false)
    expect(isAnnotationSyncIntentAllowed({ ...intent([normal]), uploaded: 'nope' })).toBe(false)
  })
})

describe('one authorization attempt owns its window and its popups', () => {
  const auth = () => read('electron/main/auth.ts')

  it('the invoke has a credential-stamped main-process in-flight gate', () => {
    const src = auth()
    expect(src).toContain('export async function authorize(')
    expect(src).toContain('let activeAuth: { key: string; promise: Promise<AuthResult> } | null = null')
    expect(src).toContain("const key = id + '\\u0000' + secret")
    // A different credential pair must not be handed the first attempt's
    // answer: `swap` closes over the first window's id and secret.
    expect(src).toContain('if (held.key !== key)')
    expect(src).toContain('return held.promise')
    expect(src).toContain('const run = openAuthorizationWindow(id, secret)')
    expect(src).toContain('activeAuth = slot')
    expect(src.indexOf('if (held.key !== key)'))
      .toBeLessThan(src.indexOf('const run = openAuthorizationWindow'))
    expect(src.indexOf('activeAuth = slot'))
      .toBeLessThan(src.indexOf('return await run'))
  })

  it('the slot is released in a finally, and only by its own run', () => {
    const src = auth()
    expect(src).toContain('if (activeAuth === slot) activeAuth = null')
    expect(src.indexOf('return await run')).toBeLessThan(src.indexOf('if (activeAuth === slot)'))
    expect(src.indexOf('if (activeAuth === slot)'))
      .toBeGreaterThan(src.indexOf('} finally {'))
  })

  it('the popup ceiling is enforced before and after the window exists', () => {
    const src = auth()
    expect(src).toContain('const MAX_AUTH_POPUPS = 8')
    expect((src.match(/popups\.size >= MAX_AUTH_POPUPS/g) ?? [])).toHaveLength(2)
    expect(src.indexOf('popups.size >= MAX_AUTH_POPUPS'))
      .toBeLessThan(src.indexOf('win.webContents.on(\'did-create-window\''))
    expect(src).toContain("if (!child.isDestroyed()) child.close()")
    expect(src).toContain('popups.add(child)')
    expect(src).toContain("child.once('closed', () => popups.delete(child))")
  })

  it('the four ways out and their cleanup are unchanged', () => {
    const src = auth()
    expect(src).toContain('AUTH_TIMEOUT_MESSAGE, AUTH_TIMEOUT_MS')
    expect(src).toContain('const timer = setTimeout(')
    expect(src).toContain('clearTimeout(timer)')
    expect(src).toContain('timer.unref?.()')
    expect(src).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))")
    expect(src).toContain('void swap(code).then(finish).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect(src).toContain('win.loadURL(authorizeUrl(id)).catch((e) => finish({ ok: false, error: ipcErrorText(e) }))')
    expect((src.match(/if \(settled\) return \{ ok: false, error: AUTH_CANCELLED_MESSAGE \}/g) ?? [])).toHaveLength(2)
  })
})

describe('the catalogue answer has the same item ceiling as the other sources', () => {
  it('the ceiling lives with the other read ceilings', () => {
    expect(MAX_CATALOG_ITEMS).toBe(64)
    expect(MAX_CATALOG_ITEMS).toBe(MAX_CROSSREF_ITEMS)
    expect(MAX_ARXIV_ENTRIES).toBe(64)
    expect(read('shared/readBudget.ts')).toContain('export const MAX_CATALOG_ITEMS = 64')
  })

  it('catalogByDoi is the only remaining source with a request-only limit', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain('MAX_CATALOG_ITEMS,')
    expect(src).toContain('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')
    const at = src.indexOf('async function catalogByDoi(')
    const next = src.indexOf('async function arxivById(')
    expect(at).toBeGreaterThan(0)
    expect(src.indexOf('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')).toBeGreaterThan(at)
    expect(src.indexOf('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')).toBeLessThan(next)
    expect(src).toContain('MAX_CROSSREF_ITEMS')
    expect(src).toContain('MAX_ARXIV_ENTRIES')
  })
})

describe('a tree arrow only claims the rows that can fold', () => {
  it('the early return is before the two swallowed event calls', () => {
    const src = read('src/components/FolderTree.tsx')
    const at = src.indexOf("if (e.key === 'ArrowRight' || e.key === 'ArrowLeft')")
    const block = src.slice(at, at + 600)
    expect(block).toContain('if (!folderId || !hasChildren) return')
    expect(block.indexOf('if (!folderId || !hasChildren) return')).toBeLessThan(block.indexOf('e.preventDefault()'))
    expect(block.indexOf('e.preventDefault()')).toBeLessThan(block.indexOf('setFolderCollapsed(folderId'))
    expect(src).toContain('onKeyDown={(e) => onTreeKey(e, f.id, kids.length > 0)}')
  })

  it('each row action names the row it belongs to', () => {
    const src = read('src/components/FolderTree.tsx')
    expect(src).toContain('aria-label={`${rowLabels.renameTitle} ${shownName}`}')
    expect(src).toContain('aria-label={`${rowLabels.deleteTitle} ${shownName}`}')
    expect(src).toContain("aria-label={`${t('删除这个保存的搜索')} ${savedNames.get(s.id) ?? ''}`}")
    expect(src).toContain('title={rowLabels.renameTitle}')
    expect(src).toContain('title={rowLabels.deleteTitle}')
    expect(src).toContain('aria-label={rowLabels.renameLabel}')
  })

  it('no new dictionary key was needed for the disambiguation', () => {
    const labels = folderRowLabels({ id: 'f', name: 'Methods', parentId: null } as never, makeTranslator('zh'))
    expect(Object.keys(labels).sort()).toEqual(['deleteTitle', 'dropHint', 'renameLabel', 'renameTitle'])
    expect(labels.renameLabel).toContain('Methods')
  })
})

describe('row actions in the notes pane and the bin are distinguishable', () => {
  it('a notes row identity names the paper and clamps the quoted text', () => {
    const src = read('src/components/NotesView.tsx')
    expect(src).toContain('const rowIdentity = `${labels.openHint} · ${labels.text.slice(0, 80)}`')
    expect(src).toContain('aria-label={`${labels.copyHint} · ${rowIdentity}`}')
    expect(src).toContain('aria-label={`${staticLabels.deleteHint} · ${rowIdentity}`}')
    expect(src).toContain('aria-label={labels.openHint}')
    expect(src).toContain('aria-describedby={textHintId}')
  })

  it('the destructive bin button keeps its visible word as the name prefix', () => {
    const src = read('src/components/TrashView.tsx')
    expect(src).toContain('aria-label={`${labels.purge} ${boundedSkipSampleName(d.title || labels.untitled)}`}')
    expect(src).toContain('title={labels.purgeHint}')
    expect(src).toContain('{labels.purge}')
    expect(src.indexOf('aria-label={`${labels.purge}')).toBeLessThan(src.indexOf('onPurge(d.id)'))
  })
})
