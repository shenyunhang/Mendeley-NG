/**
 * Three render- and data-level surfaces that changed together:
 *  - the toolbar's four menu arrays are memoised, so a keystroke no longer
 *    rebuilds forty closures and forces four menus through a render;
 *  - the metadata lookup shares the importers' author-name rule instead of
 *    keeping three copies of "everything before the last space";
 *  - the annotation write door no longer deep-clones the whole table before
 *    a mutator that is pure by contract.
 *
 * The source checks are deliberately structural: a `useMemo` with a missing
 * dependency is worse than no `useMemo`, because it serves a stale `run`
 * closure long after the library has changed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Annotation, PdfPos } from '../shared/types'
import { personNames, splitPersonName } from '../src/lib/splitPersonName'
import { applyMergedAnnotations, markPushedMany } from '../src/lib/annotationMerge'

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

/** The rule lookup.ts used to inline in three places. Kept here so the
 *  parity cases prove the detector can still see the shape it replaced. */
function legacySpaceSplit(raw: string): { first_name: string; last_name: string } {
  const parts = raw.trim().split(/\s+/)
  return { first_name: parts.slice(0, -1).join(' '), last_name: parts[parts.length - 1] }
}

describe('one author-name rule for the catalogue, the feed and the importers', () => {
  it('agrees with the old inline rule on every name without a comma', () => {
    const names = [
      'Jane Doe', 'J. R. R. Tolkien', 'Plato', 'Alpha Beta Gamma',
      '  Ada   Lovelace  ', 'The X Collaboration', 'Li', '', '   '
    ]
    for (const name of names) {
      expect(splitPersonName(name.trim())).toEqual(legacySpaceSplit(name))
    }
  })

  it('reads a comma as surname-first, as the bibliography importers do', () => {
    expect(personNames(['Doe, Jane', 'Smith, John, Q'])).toEqual([
      { last_name: 'Doe', first_name: 'Jane' },
      { last_name: 'Smith', first_name: 'John, Q' }
    ])
    // The old rule put the given name in the surname field and kept the
    // stray comma in the given-name field.
    expect(legacySpaceSplit('Doe, Jane')).toEqual({
      first_name: 'Doe,', last_name: 'Jane'
    })
  })

  it('drops blank names but keeps order and duplicates', () => {
    const names = ['', '  ', 'Jane Doe', 'Jane Doe', 'Group, The', '\t']
    expect(personNames(names)).toEqual([
      { last_name: 'Doe', first_name: 'Jane' },
      { last_name: 'Doe', first_name: 'Jane' },
      { last_name: 'Group', first_name: 'The' }
    ])
  })

  it('is a lazy iterable rule, not one tied to arrays', () => {
    function* feed() {
      yield ' Jane Doe '
      yield ''
      yield 'Doe, Jane'
    }
    expect(personNames(feed())).toHaveLength(2)
    expect(personNames(new Set(['Jane Doe', 'Jane Doe']))).toHaveLength(1)
  })

  it('the lookup uses the shared rule in all three author sites', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain("import { personNames, splitPersonName } from '../../src/lib/splitPersonName'")
    expect(lookup).toContain("return splitPersonName(cloudText(a.name) ?? '')")
    expect(lookup).toContain('const given = cloudText(a.given) ?? \'\'')
    expect(lookup).toContain('first_name: cloudText(a.first_name) ?? \'\'')
    expect((lookup.match(/personNames\(/g) ?? [])).toHaveLength(2)
    expect((lookup.match(/splitPersonName\(/g) ?? [])).toHaveLength(1)
    expect(lookup).not.toContain("parts.slice(0, -1).join(' ')")
    expect(lookup).toContain('.filter((a) => a.last_name)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/splitPersonName.ts"')
  })
})

interface MenuBlock {
  name: string
  body: string
  deps: Set<string>
}

/** Slice the four `useMemo(() => [...], [deps])` blocks out of the toolbar. */
function menuBlocks(): MenuBlock[] {
  const src = read('src/components/Toolbar.tsx')
  const re = /const (more|imports|setup|exports): MenuItem\[\] = useMemo\(\(\) => \[/g
  const out: MenuBlock[] = []
  let hit: RegExpExecArray | null
  while ((hit = re.exec(src))) {
    const start = hit.index
    const depsAt = src.indexOf('  ], [', start)
    const depsEnd = src.indexOf('])', depsAt)
    expect(depsAt, hit[1]).toBeGreaterThan(start)
    expect(depsEnd, hit[1]).toBeGreaterThan(depsAt)
    out.push({
      name: hit[1]!,
      body: src.slice(start, depsAt),
      deps: new Set(
        src.slice(depsAt + '  ], ['.length, depsEnd)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    })
  }
  return out
}

describe('memoised toolbar menus cannot serve a stale command', () => {
  it('all four menus are built by useMemo and passed by name', () => {
    const blocks = menuBlocks()
    expect(blocks.map((b) => b.name)).toEqual(['more', 'imports', 'setup', 'exports'])
    const toolbar = read('src/components/Toolbar.tsx')
    expect(toolbar).toContain('items={exports}')
    expect(toolbar).toContain('items={imports}')
    expect(toolbar).toContain('items={setup}')
    expect(toolbar).toContain('items={more}')
    expect(toolbar).not.toContain('items={[')
    expect((toolbar.match(/useMemo\(\(\) => \[/g) ?? [])).toHaveLength(4)
  })

  it('every prop read inside a memo is in that memo deps', () => {
    for (const block of menuBlocks()) {
      expect(block.deps.has('t'), block.name).toBe(true)
      const used = new Set(
        [...block.body.matchAll(/p\.[A-Za-z]+(?:\.[A-Za-z]+)?/g)].map((m) => m[0])
      )
      expect(used.size, block.name).toBeGreaterThan(1)
      for (const field of used) {
        const base = field.split('.').slice(0, 2).join('.')
        expect(
          block.deps.has(field) || block.deps.has(base),
          `${block.name} is missing ${field}`
        ).toBe(true)
      }
    }
  })

  it('the count inside 更多 and the export label follow the library', () => {
    const blocks = menuBlocks()
    const more = blocks.find((b) => b.name === 'more')!
    expect(more.body).toContain('total: p.docs.length')
    expect(more.deps.has('p.filtered.length')).toBe(true)
    expect(more.deps.has('p.docs.length')).toBe(true)
    expect(more.deps.has('p.docs')).toBe(true)
    const exports = blocks.find((b) => b.name === 'exports')!
    expect(exports.body).toContain("t('带走这 {n} 篇…'")
    expect(exports.deps.has('p.target.length')).toBe(true)
    expect(exports.deps.has('exportBusy')).toBe(false)
    expect(exports.deps.has('p.exportBusy')).toBe(true)
  })

  it('a skipped MenuButton render does not reopen its effect or lose focus state', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('export default memo(function MenuButton(')
    expect(menu.trimEnd().endsWith('})')).toBe(true)
    expect(menu).toContain('}, [open])')
    expect(menu).toContain('window.removeEventListener')
  })
})

const pos = (page: number): PdfPos[] => [{ page, x: 1, y: 2, w: 3, h: 4 }]
const mark = (id: string, over: Partial<Annotation> = {}): Annotation => ({
  id,
  docId: 'paper',
  page: 1,
  type: 'highlight',
  color: '#ffd54f',
  rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
  created: '2026-12-10T00:00:00.000Z',
  ...over
})

/** The rows a fresh `JSON.parse` hands back, made immutable so any write
 *  inside a mutator throws instead of quietly changing the comparison. */
function frozenRows(rows: Annotation[]): readonly Annotation[] {
  const deep = (value: unknown): unknown => {
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) deep((value as Record<string, unknown>)[key])
      Object.freeze(value)
    }
    return value
  }
  deep(rows)
  return rows
}

describe('the annotation write door no longer buys purity with a deep copy', () => {
  const rows = () => frozenRows([
    mark('L1', { remoteId: 'R1', pos: pos(1) }),
    mark('L2', { docId: 'other' }),
    mark('L3')
  ])

  it('both production mutators leave every row they read untouched', () => {
    const current = rows()
    const merged = applyMergedAnnotations(current as Annotation[], 'paper', [
      mark('L1', { remoteId: 'R1', pos: pos(9) })
    ])
    expect(merged[0]!.pos![0]!.page).toBe(9)
    expect(current[0]!.pos![0]!.page).toBe(1)
    const pushed = markPushedMany(current as Annotation[], [
      { id: 'L3', remoteId: 'R9', pos: pos(4) }
    ])
    expect(pushed[2]!.remoteId).toBe('R9')
    expect(current[2]!.remoteId).toBeUndefined()
    expect(current).toHaveLength(3)
  })

  it('the chain head hands the mutator the private fresh rows', () => {
    const store = read('electron/main/store.ts')
    expect(store).toContain('next = await mutator(current)')
    expect(store).not.toContain('mutator(current.map(cloneAnnotation))')
    expect(store).toContain('annotationTableChanged(current, next)')
    expect(store).toContain('const raw = await readTableJsonAsync(annFile())')
    // A scoped mutator sees the private fresh rows of its own paper only;
    // an answer with a different shape falls back to the whole-table call.
    expect(store).toContain('const rowIndex = index()')
    expect(store).toContain('const before = annotationScopedRows(current, rowIndex, scopeDocId)')
    expect(store).toContain('restoreScopedAnswer(current, rowIndex, scopeDocId, scoped)')
    // A surprising answer still gets the whole-table call, but the narrow
    // write guard now answers "changed" from the same row positions.
    expect(store).toContain('} else {')
    expect(store).toContain('next = await mutator(current)')
    expect(store).toContain('scopedFallbackChanged(current, next, rowIndex, scopeDocId)')
    // `cloneAnnotation` stays for the synchronous read door: those rows
    // really are the shared cache's rows.
    expect(store).toContain('function cloneAnnotation(a: Annotation): Annotation')
    expect(store).toContain('return annotationRows().map(cloneAnnotation)')
    expect(store.indexOf('next = await mutator(current)'))
      .toBeGreaterThan(store.indexOf('const raw = await readTableJsonAsync(annFile())'))
  })
})
