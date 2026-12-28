/**
 * The last unbounded shapes at the cloud boundary, the row menu's placement
 * as a pure rule, and the smoke run's dependence on a fixed sleep.
 *
 * Every new door is compared against the shape a reader can actually produce:
 * ordinary ids, metadata patches, identifier pairs and credentials keep their
 * answer, and only shapes no interface can emit are refused. The placement
 * rule is compared against the old inline formula on normal coordinates, then
 * asked about short and narrow windows the old formula could not fit.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  assertCloudInput,
  CLOUD_INPUT_REFUSED,
  isCloudCredentialAllowed,
  isCloudIdAllowed,
  isCloudPatchAllowed,
  isFileHashAllowed,
  isIdentifierPairAllowed,
  MAX_CLOUD_BODY_ARRAY,
  MAX_CLOUD_BODY_KEYS,
  MAX_CLOUD_BODY_STRING,
  MAX_CLOUD_CREDENTIAL_LENGTH,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXTERNAL_URL_LENGTH,
  MAX_FILE_HASH_LENGTH,
  MAX_IDENTIFIER_LENGTH,
  MAX_NOTE_DOC_ID_LENGTH,
  MAX_SEARCH_QUERY
} from '../shared/ipcInputCaps'
import {
  clampMenuSpot,
  ROW_MENU_ESTIMATED_HEIGHT,
  ROW_MENU_MARGIN,
  ROW_MENU_WIDTH,
  sameMenuSpot
} from '../src/lib/rowMenuSpot'
import { isSafeExternalUrl } from '../shared/externalUrl'
import { describeActionFailure } from '../src/lib/actionFailure'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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

describe('one id shape for configuration, local maps and cloud channels', () => {
  it('the cloud cap and the saved-id cap are one number', () => {
    expect(read('shared/pathPolicy.ts')).toContain('const MAX_PAPER_ID_LENGTH = MAX_CLOUD_ID_LENGTH')
    expect(MAX_CLOUD_ID_LENGTH).toBe(200)
    expect(MAX_CLOUD_ID_LENGTH).toBeLessThan(MAX_NOTE_DOC_ID_LENGTH)
  })

  it('ordinary cloud ids stay legal, and the three bad shapes do not', () => {
    for (const id of ['d1', 'new-1', 'a'.repeat(MAX_CLOUD_ID_LENGTH), '8f14e45f-ea9b-4b1f-a0e2-000000000001']) {
      expect(isCloudIdAllowed(id), id).toBe(true)
    }
    for (const bad of ['', 'a'.repeat(MAX_CLOUD_ID_LENGTH + 1), '__proto__', 'constructor', 'prototype', 42, null, undefined, {}, ['d1']]) {
      expect(isCloudIdAllowed(bad), String(bad)).toBe(false)
    }
  })

  it('a file hash may be absent but never unbounded', () => {
    expect(isFileHashAllowed(null)).toBe(true)
    expect(isFileHashAllowed(undefined)).toBe(true)
    expect(isFileHashAllowed('')).toBe(true)
    expect(isFileHashAllowed('a'.repeat(MAX_FILE_HASH_LENGTH))).toBe(true)
    expect(isFileHashAllowed('a'.repeat(MAX_FILE_HASH_LENGTH + 1))).toBe(false)
    expect(isFileHashAllowed({})).toBe(false)
  })
})

describe('the identifier pair and the credentials are bounded', () => {
  it('the ordinary import shapes keep their answer', () => {
    for (const ids of [undefined, null, {}, { doi: '10.1000/xyz' }, { arxiv: '2401.00001' }, { doi: '', arxiv: '' }]) {
      expect(isIdentifierPairAllowed(ids)).toBe(true)
    }
    expect(isIdentifierPairAllowed({ doi: 'a'.repeat(MAX_IDENTIFIER_LENGTH) })).toBe(true)
    expect(MAX_IDENTIFIER_LENGTH).toBe(MAX_SEARCH_QUERY)
  })

  it('only unbounded or wrongly typed identifiers are refused', () => {
    for (const ids of [
      { doi: 'a'.repeat(MAX_IDENTIFIER_LENGTH + 1) },
      { arxiv: 'a'.repeat(MAX_IDENTIFIER_LENGTH + 1) },
      { doi: 42 },
      { arxiv: {} },
      ['10.1000/xyz'],
      'doi'
    ]) expect(isIdentifierPairAllowed(ids)).toBe(false)
  })

  it('the two pasted credentials share the guide input cap', () => {
    expect(isCloudCredentialAllowed('1234', 'abcdef')).toBe(true)
    expect(isCloudCredentialAllowed('a'.repeat(MAX_CLOUD_CREDENTIAL_LENGTH), '')).toBe(true)
    expect(isCloudCredentialAllowed('a'.repeat(MAX_CLOUD_CREDENTIAL_LENGTH + 1), 's')).toBe(false)
    expect(isCloudCredentialAllowed('id', 'a'.repeat(MAX_CLOUD_CREDENTIAL_LENGTH + 1))).toBe(false)
    expect(isCloudCredentialAllowed(undefined, 's')).toBe(false)
  })
})

describe('a metadata patch is walked with a budget instead of stringified', () => {
  const ordinary = () => ({
    title: 'A paper about confocal microscopy',
    year: 2024,
    starred: true,
    tags: ['microscopy', 'review'],
    identifiers: { doi: '10.1000/xyz', arxiv: null },
    authors: [{ first_name: 'Ada', last_name: 'Lovelace' }],
    abstract: 'A short abstract.',
    pages: undefined
  })
  /** The old door accepted any shape and let `JSON.stringify` find out. */
  const oldRule = (_body: unknown) => true

  it('keeps the ordinary editor answer, including nested fields', () => {
    expect(isCloudPatchAllowed(ordinary())).toBe(true)
    expect(oldRule(ordinary())).toBe(true)
    expect(isCloudPatchAllowed({})).toBe(true)
    expect(isCloudPatchAllowed({ volume: '12', issue: null, url: '' })).toBe(true)
  })

  it('refuses the shapes that used to reach one whole-library stringify', () => {
    const bad: unknown[] = [
      null, 'title', 7, [],
      { abstract: 'x'.repeat(MAX_CLOUD_BODY_STRING + 1) },
      { tags: Array(MAX_CLOUD_BODY_ARRAY + 1).fill('tag') },
      Object.fromEntries(Array.from({ length: MAX_CLOUD_BODY_KEYS + 1 }, (_, i) => ['k' + i, 1])),
      { page: Number.POSITIVE_INFINITY },
      { value: () => 1 },
      JSON.parse('{"__proto__":{"x":1}}'),
      (() => {
        let node: Record<string, unknown> = { leaf: 1 }
        for (let i = 0; i < 12; i++) node = { child: node }
        return { identifiers: node }
      })()
    ]
    for (const body of bad) {
      expect(isCloudPatchAllowed(body), JSON.stringify(body)?.slice(0, 60)).toBe(false)
      expect(oldRule(body), 'old door accepted it').toBe(true)
    }
  })

  it('a deep but legal patch still answers at the depth ceiling', () => {
    expect(isCloudPatchAllowed({ identifiers: { doi: 'a'.repeat(MAX_CLOUD_BODY_STRING) } })).toBe(true)
    expect(isCloudPatchAllowed({ tags: Array(MAX_CLOUD_BODY_ARRAY).fill('t') })).toBe(true)
  })
})

describe('the refusal is a stable verdict that reads as a sentence', () => {
  it('assertCloudInput answers one ASCII marker', () => {
    expect(() => assertCloudInput(true)).not.toThrow()
    expect(() => assertCloudInput(false)).toThrow(CLOUD_INPUT_REFUSED)
    // Not a network or a file string: the generic, actionable sentence is
    // the right advice for a shape no reader can produce by hand.
    expect(describeActionFailure(new Error(CLOUD_INPUT_REFUSED))).toBe('操作没能完成，请稍后重试。')
    expect(describeActionFailure(new Error(CLOUD_INPUT_REFUSED), makeTranslator('en')))
      .toBe(makeTranslator('en')('操作没能完成，请稍后重试。'))
    expect(translatedKeys()).toContain('操作没能完成，请稍后重试。')
  })

  it('an address handed to the OS shell has a length bound too', () => {
    expect(isSafeExternalUrl('https://example.com/paper')).toBe(true)
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeExternalUrl('https://example.com/' + 'x'.repeat(MAX_EXTERNAL_URL_LENGTH))).toBe(false)
    expect(read('shared/externalUrl.ts')).toContain('MAX_EXTERNAL_URL_LENGTH')
  })
})

describe('the row menu is inside the window on its first commit', () => {
  const oldRule = (x: number, y: number, h = 240) => ({
    left: x + ROW_MENU_WIDTH + ROW_MENU_MARGIN > 900 ? Math.max(ROW_MENU_MARGIN, x - ROW_MENU_WIDTH) : x,
    top: y + h + ROW_MENU_MARGIN > 700 ? Math.max(ROW_MENU_MARGIN, y - h) : y
  })

  it('agrees with the inline formula on coordinates with room to spare', () => {
    const view = { width: 900, height: 700 }
    for (const [x, y] of [[40, 20], [300, 300], [600, 400], [8, 8]]) {
      const got = clampMenuSpot(x, y, ROW_MENU_WIDTH, ROW_MENU_ESTIMATED_HEIGHT, view)
      expect(got, `${x},${y}`).toEqual(oldRule(x, y))
    }
    // A pointer exactly in the corner now keeps the same margin as the rest.
    const corner = clampMenuSpot(0, 0, ROW_MENU_WIDTH, ROW_MENU_ESTIMATED_HEIGHT, view)
    expect(corner).toEqual({ left: ROW_MENU_MARGIN, top: ROW_MENU_MARGIN })
  })

  it('fits short and narrow windows where the inline formula could not', () => {
    for (const view of [{ width: 320, height: 240 }, { width: 240, height: 180 }, { width: 900, height: 120 }]) {
      for (const [x, y] of [[0, 0], [view.width - 1, view.height - 1], [view.width / 2, view.height / 2]]) {
        const h = Math.min(ROW_MENU_ESTIMATED_HEIGHT, view.height - 2 * ROW_MENU_MARGIN)
        const got = clampMenuSpot(x, y, ROW_MENU_WIDTH, h, view)
        expect(got.left).toBeGreaterThanOrEqual(0)
        expect(got.top).toBeGreaterThanOrEqual(0)
        expect(got.left + ROW_MENU_WIDTH).toBeLessThanOrEqual(view.width)
        expect(got.top + h).toBeLessThanOrEqual(view.height)
      }
    }
  })

  it('a fresh reading of the same spot does not re-render the card', () => {
    const a = clampMenuSpot(40, 20, ROW_MENU_WIDTH, 240, { width: 900, height: 700 })
    expect(sameMenuSpot(a, clampMenuSpot(40, 20, ROW_MENU_WIDTH, 240, { width: 900, height: 700 }))).toBe(true)
    expect(sameMenuSpot(null, a)).toBe(false)
    expect(sameMenuSpot(a, { left: a.left + 1, top: a.top })).toBe(false)
  })
})

describe('the wiring stays at the boundary, in the guide and in the smoke run', () => {
  it('every cloud channel reads the shared door', () => {
    const docs = read('electron/main/ipc/docs.ts')
    expect(docs.match(/assertCloudInput\(/g) ?? []).toHaveLength(13)
    expect(docs).toContain('isCloudIdAllowed(id) && isCloudPatchAllowed(body)')
    expect(docs).toContain('assertCloudInput(isIdentifierPairAllowed(ids))')
    // The identifiers spread from the POST /documents answer cross the same
    // PATCH door as the renderer's own metadata patch.
    expect(docs).toContain('assertCloudInput(isCloudPatchAllowed(patch))')
    const marks = read('electron/main/ipc/marks.ts')
    expect(marks).toContain('isCloudIdAllowed(docId) && isFileHashAllowed(filehash)')
    expect(marks.match(/assertCloudInput\(/g) ?? []).toHaveLength(4)
    expect(read('electron/main/ipc/files.ts')).toContain('if (!isCloudIdAllowed(docId)) return { ok: false, error: CLOUD_INPUT_REFUSED }')
    expect(read('electron/main/ipc/system.ts')).toContain('if (!isCloudCredentialAllowed(clientId, clientSecret))')
    expect(read('shared/ipcInputCaps.ts')).toContain('export function assertCloudInput(')
    expect(read('tsconfig.node.json')).toContain('src/lib/rowMenuSpot.ts')
  })

  it('the first-run guide refuses a whole pasted page where the reader can see it', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide.match(/maxLength=\{MAX_CLOUD_CREDENTIAL_LENGTH\}/g) ?? []).toHaveLength(2)
    expect(guide).toContain('const atCap =')
    expect(guide).toContain('atCap || !id.trim()')
    expect(guide).toContain('role="status"')
    expect(read('src/lib/i18n.ts')).toContain('These fields take just the two values')
  })

  it('the row menu uses the same rule for the estimate and the measurement', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('useState(() =>')
    expect(menu).toContain('clampMenuSpot(x, y, W, ROW_MENU_ESTIMATED_HEIGHT')
    expect(menu).toContain('clampMenuSpot(x, y, el.offsetWidth || W, el.offsetHeight')
    expect(menu).toContain('sameMenuSpot(prev, next)')
    expect(menu).toContain('style={{ left: pos.left, top: pos.top, width: W }}')
  })

  it('the smoke run asks until the menu is placed instead of sleeping 300ms', () => {
    const smoke = read('electron/main/smoke.ts')
    const block = smoke.slice(smoke.indexOf('// Asked until the box is inside the window'))
    expect(block.slice(0, 1200)).toContain('await until(')
    expect(block.slice(0, 1200)).toContain('(v) => v === \'yes\'')
    expect(smoke).toContain('const menuAfterChoice = await menuRead()')
    expect(smoke).toContain("expect('the menu closes after an item is chosen', menuAfterChoice.open === 0, menuAfterChoice)")
    // The no-file menu is re-asked while it is absent, rather than read once
    // after a waitFor that can be answered by the previous card.
    expect(smoke).toContain('const NO_PDF_MENU =')
    expect(smoke).toContain('await until(NO_PDF_MENU')
    expect(smoke).not.toContain("await waitFor('(()=>document.querySelectorAll(\".row-menu-item\").length?\"yes\":\"no\")()', 4000)")
  })
})
