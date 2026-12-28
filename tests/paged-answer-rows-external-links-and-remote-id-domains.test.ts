/**
 * A fiftieth pass: the answer-side doors reach the last paged, file and
 * annotation exits. `collectPaged` drops rows outside the single-row answer
 * shape; the import's second PATCH answer, `fileMeta` and `annotations:push`
 * ask the same doors their siblings already ask; Crossref and catalogue
 * links use the renderer's own external-URL rule; the two sync-intent ids
 * use the delete channel's cloud-id shape.
 * Pure rules plus source-shape guards: no browser, no Electron, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { collectPaged } from '../shared/paged'
import { isSafeExternalUrl } from '../shared/externalUrl'
import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import {
  isCloudAnswerAllowed,
  MAX_CLOUD_ANSWER_TOTAL_TEXT,
  MAX_CLOUD_BODY_STRING,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXTERNAL_URL_LENGTH
} from '../shared/ipcInputCaps'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

function around(src: string, anchor: string, after = 900): string {
  const at = src.indexOf(anchor)
  expect(at).toBeGreaterThanOrEqual(0)
  return src.slice(at, at + after)
}

describe('a paged cloud answer keeps only rows the single-row door accepts', () => {
  it('ordinary document and folder rows survive the walk unchanged', async () => {
    const rows = await collectPaged<{ id: string; title?: string }>(async () => [
      { id: 'd1', title: 'A paper' },
      { id: 'd2', title: 'Another paper' }
    ], 2, 2)
    expect(rows).toEqual([
      { id: 'd1', title: 'A paper' },
      { id: 'd2', title: 'Another paper' }
    ])
  })

  it('drops one oversized row instead of returning a truncated catalogue', async () => {
    const big = 'x'.repeat(MAX_CLOUD_ANSWER_TOTAL_TEXT + 1)
    const rows = await collectPaged<{ id: string; abstract?: string }>(async () => [
      { id: 'a' }, { id: 'b', abstract: big }, { id: 'c' }
    ], 3, 2)
    expect(rows.map((r) => r.id)).toEqual(['a', 'c'])
    expect(isCloudAnswerAllowed({ id: 'b', abstract: big })).toBe(false)
  })

  it('drops prototype, non-finite and function-valued rows too', async () => {
    const rows = await collectPaged<Record<string, unknown>>(async () => [
      { id: 'a' },
      JSON.parse('{"id":"b","__proto__":{"polluted":true}}'),
      { id: 'c', n: Number.NaN },
      { id: 'd', f: () => undefined },
      { id: 'e' }
    ] as Record<string, unknown>[], 5, 2)
    expect(rows.map((r) => r.id)).toEqual(['a', 'e'])
  })

  it('keeps the id ceiling and the next page after a bad row was dropped', async () => {
    let page = 0
    const markers: (string | undefined)[] = []
    const rows = await collectPaged<{ id: string }>(async (marker) => {
      markers.push(marker)
      return ++page === 1
        ? [{ id: 'a' }, { id: 'm'.repeat(MAX_CLOUD_ID_LENGTH + 1) }, { id: 'b' }]
        : [{ id: 'c' }]
    }, 3, 3)
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c'])
    expect(markers).toEqual([undefined, 'b'])
  })

  it('the filter is the last line of the walk, after the marker gate', () => {
    const src = read('shared/paged.ts')
    expect(src).toContain('import { isCloudAnswerAllowed, MAX_CLOUD_ID_LENGTH, isWithinLength }')
    expect(src).toContain('return out.filter(isCloudAnswerAllowed)')
    expect(src.indexOf('if (!isWithinLength(next, MAX_CLOUD_ID_LENGTH)) break'))
      .toBeLessThan(src.indexOf('return out.filter(isCloudAnswerAllowed)'))
  })
})

describe('the remaining answer exits ask the same helpers as their siblings', () => {
  it('the import metadata patch answer is checked before it reaches the draft', () => {
    const src = read('electron/main/ipc/docs.ts')
    expect(src).toContain('doc = acceptCloudAnswer(await c.patchDocument(created.id, patch))')
    expect((src.match(/acceptCloudAnswer\(await /g) ?? [])).toHaveLength(7)
    expect((src.match(/assertCloudInput\(/g) ?? [])).toHaveLength(13)
    expect(src.indexOf('acceptCloudAnswer(await c.patchDocument(created.id, patch))'))
      .toBeLessThan(src.indexOf('draft.hasDoc(doc.id)'))
  })

  it('fileMeta answers null when the attachment row is outside the answer shape', () => {
    const src = read('electron/main/mendeley.ts')
    expect(src).toContain("import { isCloudAnswerAllowed } from '../../shared/ipcInputCaps'")
    const block = around(src, 'async fileMeta(', 900)
    expect(block).toContain('const row = r?.[0] ?? null')
    expect(block).toContain('return isCloudAnswerAllowed(row) ? (row as FileMeta) : null')
    expect(isCloudAnswerAllowed({ id: 'f1', file_name: 'paper.pdf', size: 1234 })).toBe(true)
    expect(isCloudAnswerAllowed({ id: 'f1', file_name: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) })).toBe(false)
  })

  it('the push channel checks each cloud POST answer and its id', () => {
    const src = read('electron/main/ipc/marks.ts')
    expect(src).toContain("import { CLOUD_INPUT_REFUSED, isCloudAnswerAllowed } from '../../../shared/ipcInputCaps'")
    const block = around(src, "ipcMain.handle(\n    'annotations:push'", 2400)
    expect(block).toContain('const answer = await c.createAnnotation({')
    expect(block).toContain('if (!isCloudAnswerAllowed(answer) || !isCloudIdAllowed(answer?.id))')
    expect(block).toContain('throw new Error(CLOUD_INPUT_REFUSED)')
    expect(block.indexOf('isCloudAnswerAllowed(answer)')).toBeLessThan(block.indexOf('return answer'))
    expect(block).toContain('parallelInOrder<HighlightToPush, CloudAnnotation>')
  })
})

describe('a link answer is a destination, not prose', () => {
  it('only http and https addresses below the external-url ceiling are kept', () => {
    expect(isSafeExternalUrl('https://doi.org/10.1000/abc')).toBe(true)
    expect(isSafeExternalUrl('http://example.com/paper')).toBe(true)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('file:///C:/papers/a.pdf')).toBe(false)
    expect(isSafeExternalUrl('https://' + 'a'.repeat(MAX_EXTERNAL_URL_LENGTH))).toBe(false)
    expect(MAX_EXTERNAL_URL_LENGTH).toBeLessThan(MAX_CLOUD_BODY_STRING)
  })

  it('both candidate entrances use the shared rule', () => {
    const src = read('electron/main/lookup.ts')
    expect(src).toContain("import { isSafeExternalUrl } from '../../shared/externalUrl'")
    expect(src).toContain('const text = cloudText(value)')
    expect(src).toContain('return text && isSafeExternalUrl(text) ? text : undefined')
    expect(src).toContain('const url = cloudUrl(it.URL)')
    expect(src).toContain('const url = cloudUrl(it.link)')
    expect((src.match(/\.\.\.\(url \? \{ url \} : \{\}\)/g) ?? [])).toHaveLength(2)
    expect(src.indexOf('function cloudUrl(')).toBeLessThan(src.indexOf('function fromCrossref('))
  })
})

describe('the two sync-intent ids answer to the delete channel domain', () => {
  const intent = (cloud: unknown[], uploaded: unknown[] = []) =>
    ({ docId: 'paper-1', cloud, uploaded })

  it('accepts a normal cloud row and an uploaded row', () => {
    const normal = { id: 'c1', type: 'highlight', text: 'a highlight', created: '2026-01-01' }
    expect(isAnnotationSyncIntentAllowed(intent([normal]))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(intent([], [
      { id: 'a1', remoteId: 'c1', pos: [{ x: 1, y: 2, w: 3, h: 4, page: 1 }] }
    ]))).toBe(true)
  })

  it('refuses a path-shaped cloud id that could never be deleted remotely', () => {
    const normal = { id: 'c1', type: 'highlight' }
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, id: '../annotations/x' }]))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent([{ ...normal, id: 'a'.repeat(MAX_CLOUD_ID_LENGTH + 1) }]))).toBe(false)
  })

  it('refuses a path-shaped uploaded remoteId before it is written', () => {
    const uploaded = { id: 'a1', remoteId: '../x', pos: [{ x: 1, y: 2, w: 3, h: 4, page: 1 }] }
    expect(isAnnotationSyncIntentAllowed(intent([], [uploaded]))).toBe(false)
    expect(isAnnotationSyncIntentAllowed(intent([], [{ ...uploaded, remoteId: 'c1?x=1' }]))).toBe(false)
  })

  it('both arms read the same predicate', () => {
    const src = read('shared/annotationSyncIntent.ts')
    expect(src).toContain('if (!isCloudIdAllowed(row.id)) return false')
    expect(src).toContain('if (!isCloudIdAllowed(row.remoteId)) return false')
    expect((src.match(/isCloudIdAllowed\(row\./g) ?? [])).toHaveLength(2)
  })
})
