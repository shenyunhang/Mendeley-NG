/**
 * The open right-click menu was the last render-time walk over a Ctrl+A
 * selection: six passes and a source-link build per paper for every flash,
 * status push or keystroke. The facts now come from one pure pass, memoised
 * on the identity of the target list. The same round closes four async reads
 * that could land after unmount and brings the last copied literals into the
 * shared design tokens.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { rowMenuFacts, type DoiLink } from '../src/lib/rowMenuFacts'
import { documentDoi } from '../src/lib/documentSourceLinks'
import { DEFAULT_HIGHLIGHT_COLOR, PALETTE } from '../src/lib/pdfgeom'
import type { Doc } from '../shared/types'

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

const doc = (id: string, extra: Partial<Doc> = {}): Doc => ({ id, title: id, ...extra } as Doc)

/** The six traversals the menu used to run, kept here as the value oracle. */
function legacyFacts(list: Doc[], folderId?: string) {
  const starred = list.length > 0 && list.every((d) => !!d.starred)
  const unread = list.some((d) => d.read === false)
  const dois = list
    .map((d) => documentDoi(d))
    .filter((x): x is DoiLink => x !== null)
  const inFolder = !!folderId && list.some((d) => (d.folder_uuids ?? []).includes(folderId))
  const localPdf = list.length === 1 ? list[0]?.localPdf : undefined
  const localPdfs = list.map((d) => d.localPdf).filter((p): p is string => !!p)
  return { starred, unread, dois, inFolder, localPdf, localPdfs }
}

describe('one pass answers everything the row menu describes', () => {
  const cases: Array<{ name: string; list: Doc[]; folderId?: string }> = [
    { name: 'empty', list: [] },
    { name: 'one plain row', list: [doc('a')] },
    {
      name: 'one row with a DOI, a PDF and a folder',
      list: [doc('a', {
        identifiers: { doi: '10.1000/one' },
        localPdf: 'C:/papers/a.pdf',
        folder_uuids: ['f1']
      })],
      folderId: 'f1'
    },
    {
      name: 'partly starred batch',
      list: [
        doc('a', { starred: true, read: false, identifiers: { doi: '10.1000/a' } }),
        doc('b', { starred: false, read: true, doi: 'https://doi.org/10.1000/b' }),
        doc('c', { starred: true, folder_uuids: ['f2'] }),
        doc('d', { read: false, folder_uuids: ['f1', 'f2'] })
      ],
      folderId: 'f1'
    },
    {
      name: 'a saved url is not a DOI',
      list: [doc('a', { url: 'https://example.org/paper', websites: ['https://example.org'] })],
      folderId: 'f2'
    },
    {
      name: 'every row starred in a different folder',
      list: [doc('a', { starred: true, folder_uuids: ['f2'] }), doc('b', { starred: true })],
      folderId: 'f1'
    }
  ]

  it.each(cases)('matches the old multi-pass answer for $name', ({ list, folderId }) => {
    expect(rowMenuFacts(list, folderId)).toEqual(legacyFacts(list, folderId))
  })

  it('asks for the DOI exactly once per row and keeps input order', () => {
    const list = cases[3]!.list
    let calls = 0
    const out = rowMenuFacts(list, 'f1', (d) => {
      calls++
      return { id: d.id, url: 'https://doi.org/' + d.id }
    })
    expect(calls).toBe(list.length)
    expect(out.dois.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('a batch never offers a single local PDF', () => {
    expect(rowMenuFacts([doc('a', { localPdf: 'a.pdf' }), doc('b', { localPdf: 'b.pdf' })], undefined).localPdf)
      .toBeUndefined()
  })

  it('the batch copy keeps paths in order and skips papers without a file', () => {
    const list = [
      doc('a', { localPdf: 'C:/papers/a.pdf' }),
      doc('b'),
      doc('c', { localPdf: 'C:/papers/c.pdf' })
    ]
    expect(rowMenuFacts(list).localPdfs).toEqual(['C:/papers/a.pdf', 'C:/papers/c.pdf'])
    expect(rowMenuFacts(list).localPdf).toBeUndefined()
  })

  it('the App holds the list and its facts on stable identities', () => {
    const app = readAppSource(read)
    expect(app).toContain('const menuList = useMemo(')
    expect(app).toContain('[menu, multi.length, multiSet, docsById, selectedDocs]')
    expect(app).toContain('rowMenuFacts(menuList, currentFolder?.id, documentDoi)')
    expect(app).toContain('[menuList, currentFolder?.id]')
    expect(app).toContain('items={rowMenuItems}')
    expect(app).toContain('const rowMenuItems = useMemo<RowMenuItem[]>(() =>')
    expect(app).toContain('}, [menuList, menuFacts, currentFolder, translator])')
    expect(app).toContain('const targets = menuList')
    expect(app).not.toContain('list.every((d) => !!d.starred)')
    expect(app).not.toContain('list.some((d) => (d.folder_uuids ?? [])')
  })
})

describe('the last four startup promises cannot write after unmount', () => {
  const tracked = [
    'src/components/PdfViewer.tsx',
    'src/lib/hooks/useConfig.ts',
    'src/lib/hooks/useLibrary.ts',
    'src/components/TitleBar.tsx'
  ]

  it.each(tracked)('%s owns a dead flag', (file) => {
    const src = read(file)
    expect(src).toContain('let dead = false')
    expect(src).toContain('dead = true')
    expect(src).toMatch(/if \(!dead\)/)
  })

  it.each(tracked)('%s returns a cleanup', (file) => {
    const src = read(file)
    expect(src).toMatch(/return \(\) => \{[^}]*dead = true/s)
  })

  it('the hydration gate is itself behind the flag', () => {
    expect(read('src/lib/hooks/useConfig.ts')).toContain('if (!dead) setConfigHydrated(true)')
  })
})

describe('one colour, one type scale, one set of static toolbar sizes', () => {
  it('the default highlight is the first swatch, not a fifth literal', () => {
    expect(DEFAULT_HIGHLIGHT_COLOR).toBe(PALETTE[0])
    expect(DEFAULT_HIGHLIGHT_COLOR).toBe('#8ed6f5')
    for (const file of [
      'src/lib/hooks/usePdfAnnotations.ts',
      'src/lib/annotationMerge.ts',
      'src/components/PdfViewer.tsx'
    ]) {
      expect(read(file)).toContain('DEFAULT_HIGHLIGHT_COLOR')
      expect(read(file)).not.toContain("'#8ed6f5'")
    }
  })

  it('failure banners are assertive like their sibling', () => {
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      expect(read(file)).toContain('className="refs-error" role="alert"')
    }
  })

  it('the copy press has a name and cannot double fire', () => {
    const notes = read('src/components/NotesView.tsx')
    expect(notes).toContain('aria-label={`${labels.copyHint} · ${rowIdentity}`}')
    expect(notes).toContain('const rowIdentity = `${labels.openHint} · ${labels.text.slice(0, 80)}`')
    expect(notes).toContain('disabled={copying}')
    expect(notes).toContain('aria-busy={copying}')
    expect(notes).toContain('if (copying) return')
    expect(notes).toContain('if (!aliveRef.current) return')
  })

  it('language names come from the one label table', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('{LANGUAGE_LABEL.zh}')
    expect(settings).toContain('{LANGUAGE_LABEL.en}')
  })

  it('the virtual row keeps only runtime values inline', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain("'row doc-row'")
    expect(table).not.toContain("fontSize: '0.867rem'")
    expect(table).toContain('gridTemplateColumns: COLS')
    const css = read('src/styles/table.css')
    const block = css.slice(css.indexOf('.doc-row {')).slice(0, 340)
    expect(block).toContain('font-size: var(--fs-base)')
    expect(block).toContain('display: grid')
  })

  it('search clearance and reader toolbar sizes are classes', () => {
    expect(read('src/components/Toolbar.tsx')).toContain("'search' + (showClear ? ' has-clear' : '')")
    expect(read('src/styles/layout.css')).toContain('.search-wrap > .search.has-clear {')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('className="pdf-page-input"')
    expect(viewer).toContain('className="pdf-bar-gap"')
    expect(viewer).toContain('className="pdf-zoom-val"')
    expect(viewer).toContain('className="pdf-note-input"')
    expect(viewer).not.toContain('style={{ width: 58 }}')
    expect(viewer).not.toContain('style={{ flex: 2, minWidth: 120 }}')
    const pdf = read('src/styles/pdf.css')
    for (const rule of ['.pdf-page-input {', '.pdf-bar-gap {', '.pdf-zoom-val {']) {
      expect(pdf).toContain(rule)
    }
    expect(read('src/styles/first-run.css')).toContain('.ann-box > .pdf-note-input {')
  })
})
