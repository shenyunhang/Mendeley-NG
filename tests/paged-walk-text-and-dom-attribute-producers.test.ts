/**
 * The sixty-ninth pass: a marker-paged cloud walk had a row ceiling and a
 * clock but no *cumulative* text room for its 200 pages, and the candidate /
 * import answers that crossed IPC under a 256 KiB PATCH-field cap were being
 * written whole into `title`, `aria-label` and sr-only descriptions on every
 * repaint. Both are producer-side rooms for external answers; the ordinary
 * shapes stay byte-for-byte unchanged.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring the existing behaviour suites already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MAX_PAGED_WALK_TEXT, PagedCollectOverflowError, collectPaged,
  pagedRowTextLength, pagedWalkTextAllowed
} from '../shared/paged'
import { MAX_LOCAL_TABLE_BYTES } from '../shared/readBudget'
import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import { candidateMetaLine, candidateTitleText } from '../src/lib/candidateLabels'
import { candidateRowLabel, candidateRowMeta } from '../src/lib/detailsRowFacts'
import {
  importEntryLabel, importEntryMetaLine, importRowLabels
} from '../src/lib/importRowLabels'
import { makeTranslator } from '../src/lib/i18n'
import type { Doc, MetaCandidate } from '../shared/types'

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

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const long = (n: number, c = 'x'): string => c.repeat(n)

function candidate(over: Partial<MetaCandidate> = {}): MetaCandidate {
  return { from: 'catalog', score: 1, title: 'Fusion-Mamba', patch: {}, ...over }
}

/* --------------------------- one text room for the whole paged walk --- */

describe('a paged walk counts text across its pages, not only rows', () => {
  it('uses the local library-table ceiling as its named maximum', () => {
    expect(MAX_PAGED_WALK_TEXT).toBe(MAX_LOCAL_TABLE_BYTES)
    expect(pagedWalkTextAllowed(MAX_PAGED_WALK_TEXT)).toBe(true)
    expect(pagedWalkTextAllowed(MAX_PAGED_WALK_TEXT + 1)).toBe(false)
  })

  it('sums nested strings without stringifying or following non-values', () => {
    expect(pagedRowTextLength({ id: 'a', title: 'Paper', tags: ['one', 'two'] }))
      .toBe('a'.length + 'Paper'.length + 'one'.length + 'two'.length)
    expect(pagedRowTextLength({ year: 2024, n: null, f: () => undefined })).toBe(0)
    expect(pagedRowTextLength('plain')).toBe(5)
  })

  it('clamps an injected absurd room like every other injected room', () => {
    expect(pagedWalkTextAllowed(10, 10)).toBe(true)
    expect(pagedWalkTextAllowed(11, 10)).toBe(false)
    expect(pagedWalkTextAllowed(10, 0)).toBe(true)
    expect(pagedWalkTextAllowed(10, Number.NaN)).toBe(true)
    expect(pagedWalkTextAllowed(MAX_PAGED_WALK_TEXT + 1, Infinity)).toBe(false)
    expect(pagedWalkTextAllowed(MAX_PAGED_WALK_TEXT + 1, 1e12)).toBe(false)
    expect(pagedWalkTextAllowed(-1, 10)).toBe(false)
    expect(pagedWalkTextAllowed(Number.POSITIVE_INFINITY, 10)).toBe(false)
  })

  it('names text overflow without changing the row overflow messages', () => {
    const text = new PagedCollectOverflowError('text', 7)
    expect(text.name).toBe('PagedCollectOverflowError')
    expect(text.scope).toBe('text')
    expect(text.rows).toBe(7)
    expect(text.message).toContain('walk text ceiling')
    expect(text.message).toContain('7 rows')
    expect(new PagedCollectOverflowError('walk', 12).message).toContain('walk row ceiling')
    expect(new PagedCollectOverflowError('page', 300).message).toContain('page row ceiling')
  })

  it('an ordinary walk keeps the same rows and markers', async () => {
    const pages = [[{ id: 'a', title: 'One' }, { id: 'b' }], [{ id: 'c', title: 'Three' }]]
    const markers: (string | undefined)[] = []
    const rows = await collectPaged<{ id: string; title?: string }>(async (marker) => {
      markers.push(marker)
      return pages.shift() ?? []
    }, 2, 5)
    expect(rows).toEqual([
      { id: 'a', title: 'One' }, { id: 'b' }, { id: 'c', title: 'Three' }
    ])
    expect(markers).toEqual([undefined, 'b'])
  })

  it('a second page that exhausts the injected room is a named failure', async () => {
    let page = 0
    await expect(collectPaged<{ id: string; title: string }>(
      async () => {
        page++
        return page === 1
          ? [{ id: 'a', title: '12345' }]
          : [{ id: 'b', title: '1234567' }]
      },
      1, 3, undefined, { textCap: 11 }
    )).rejects.toMatchObject({ name: 'PagedCollectOverflowError', scope: 'text' })
    expect(page).toBe(2)
  })

  it('a walk that exactly reaches the room is not truncated', async () => {
    let page = 0
    const rows = await collectPaged<{ id: string; title: string }>(
      async () => {
        page++
        return page === 1 ? [{ id: 'a', title: '12345' }] : []
      },
      1, 3, undefined, { textCap: 6 }
    )
    expect(rows).toEqual([{ id: 'a', title: '12345' }])
  })

  it('rows the answer door will drop do not spend the text room', async () => {
    const rows = await collectPaged<{ id: string; n?: number }>(
      async () => [{ id: 'a' }, { id: 'b', n: Number.NaN }, { id: 'c' }],
      3, 2, undefined, { textCap: 4 }
    )
    expect(rows.map((r) => r.id)).toEqual(['a', 'c'])
  })

  it('the no-id one-page arm goes through the same door', async () => {
    await expect(collectPaged<{ id?: string; title: string }>(
      async () => [{ title: '1234567890' }], 1, 3, undefined, { textCap: 4 }
    )).rejects.toMatchObject({ scope: 'text' })
  })

  it('the door sits before both push arms and the answer filter stays last', () => {
    const src = read('shared/paged.ts')
    expect(src).toContain('const collectText = (batch: T[]): void => {')
    expect(src).toContain('collectText(rows)')
    expect(src).toContain('collectText(fresh)')
    expect(src).toContain('return out.filter(isCloudAnswerAllowed)')
    expect(src.indexOf('const collectText')).toBeLessThan(src.indexOf('for (let page = 0'))
    const loop = src.slice(src.indexOf('for (let page = 0'))
    expect(loop.indexOf('collectText(rows)')).toBeLessThan(loop.indexOf('out.push(...rows)'))
    expect(loop.indexOf('collectText(fresh)')).toBeLessThan(loop.indexOf('out.push(...fresh)'))
    expect(src.indexOf('if (!isCloudIdAllowed(next)) break'))
      .toBeLessThan(src.indexOf('return out.filter(isCloudAnswerAllowed)'))
  })
})

/* ------------------ candidate answers in DOM attributes --------------- */

describe('one candidate answer has one one-line attribute room', () => {
  it('ordinary titles and meta lines are byte-for-byte unchanged', () => {
    const c = candidate({ patch: { authors: [{ last_name: 'Shen' }], year: 2024, source: 'CVPR' } as Partial<Doc> })
    expect(candidateTitleText(c)).toBe('Fusion-Mamba')
    expect(candidateMetaLine(c)).toBe('Shen 2024 · CVPR')
    expect(candidateMetaLine({ patch: {} })).toBe('')
    expect(candidateMetaLine({ patch: { year: 2020 } })).toBe(' 2020')
  })

  it('an oversized title, author and source take a bounded prefix', () => {
    const huge = long(MAX_DIALOG_TEXT * 3)
    const c = candidate({ title: huge, patch: { authors: [{ last_name: huge }], source: huge } as Partial<Doc> })
    expect(candidateTitleText(c)).toBe(long(MAX_DIALOG_TEXT))
    expect(candidateMetaLine(c)).toBe(`${long(MAX_DIALOG_TEXT)} · ${long(MAX_DIALOG_TEXT)}`)
  })

  it('the details pane row keeps its old answers for ordinary patches', () => {
    expect(candidateRowMeta({ year: 2024, source: 'CVPR' })).toBe('2024 · CVPR')
    expect(candidateRowMeta({})).toBe('—')
    expect(candidateRowMeta({ year: 0 })).toBe('0')
    expect(candidateRowLabel(true, en, 'Fusion-Mamba')).toBe('Saving…')
    expect(candidateRowLabel(false, en, 'Fusion-Mamba'))
      .toBe('Fill in metadata from: Fusion-Mamba')
    expect(candidateRowLabel(false, zh, 'Fusion-Mamba'))
      .toBe(zh('用候选元数据补全：{title}', { title: 'Fusion-Mamba' }))
  })

  it('the aria-label and the year-source sentence are bounded too', () => {
    const huge = long(MAX_DIALOG_TEXT * 3)
    expect(candidateRowMeta({ year: 2024, source: huge }))
      .toBe(`2024 · ${long(MAX_DIALOG_TEXT)}`)
    expect(candidateRowLabel(false, en, huge))
      .toBe(`Fill in metadata from: ${long(MAX_DIALOG_TEXT)}`)
  })

  it('all four attribute exits ask the shared producers', () => {
    const byId = read('src/components/AddByIdView.tsx')
    const panel = read('src/components/DetailsPanel.tsx')
    expect(byId).toContain('title={`${candidateTitleText(c)} · ${meta}`}')
    expect(byId).toContain('className="t" title={candidateTitleText(c)}')
    expect(panel).toContain('const whole = `${candidateTitleText(c)} · ${meta}`')
    expect(panel).toContain('className="t" title={candidateTitleText(c)}')
    expect(read('src/lib/candidateLabels.ts')).toContain('boundedSkipSampleName(c.title)')
    expect(read('src/lib/detailsRowFacts.ts')).toContain('boundedSkipSampleName(patch.source)')
  })
})

/* --------------------- import preview attribute exits ----------------- */

describe('an imported entry cannot put a parsed field into a huge attribute', () => {
  const labels = importRowLabels(zh)

  it('ordinary labels and meta lines are byte-for-byte unchanged', () => {
    const oldLabel = (title: string) => zh('导入「{title}」', { title })
    expect(importEntryLabel({ type: 'journal', authors: [], title: 'A Paper' }, zh, labels.untitled))
      .toBe(oldLabel('A Paper'))
    expect(importEntryLabel({ type: 'journal', authors: [] }, zh, labels.untitled))
      .toBe(oldLabel(labels.untitled))
    expect(importEntryMetaLine({
      type: 'journal', authors: [{ last_name: 'Doe' }], year: 2019, source: 'CVPR'
    })).toBe('Doe 2019 · CVPR')
    expect(importEntryMetaLine({ type: 'journal', authors: [] })).toBe('')
  })

  it('an oversized title, surname and source take the same prefix', () => {
    const huge = long(MAX_DIALOG_TEXT * 3)
    expect(importEntryLabel({ type: 'journal', authors: [], title: huge }, zh, labels.untitled))
      .toBe(zh('导入「{title}」', { title: long(MAX_DIALOG_TEXT) }))
    expect(importEntryMetaLine({
      type: 'journal', authors: [{ last_name: huge }], year: 2020, source: huge
    })).toBe(`${long(MAX_DIALOG_TEXT)} 2020 · ${long(MAX_DIALOG_TEXT)}`)
  })

  it('the row title and the three producers ask the shared rule', () => {
    const view = read('src/components/ImportView.tsx')
    expect(view).toContain('title={boundedSkipSampleName(e.title)}')
    expect(view).toContain('const meta = importEntryMetaLine(e)')
    const lib = read('src/lib/importRowLabels.ts')
    expect(lib).toContain('boundedSkipSampleName(e.title || untitled)')
    expect(lib).toContain('boundedSkipSampleName(e.authors?.[0]?.last_name)')
    expect(lib).toContain('boundedSkipSampleName(e.source)')
  })
})
