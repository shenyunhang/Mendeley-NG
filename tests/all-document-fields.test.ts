import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { allDocumentFields, documentFieldsToPatch, fieldEditsAfterSave } from '../src/lib/allDocumentFields'
import { fieldInitialValue, fieldRowValue } from '../src/lib/detailsRowFacts'
import type { Doc } from '../shared/types'

const paper = (patch: Record<string, unknown>): Doc => ({ id: 'paper-1', ...patch } as Doc)
const names = (d: Doc): string[] => allDocumentFields(d).map((f) => f.name)
const valueOf = (d: Doc, name: string): string | undefined =>
  allDocumentFields(d).find((f) => f.name === name)?.value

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
/** Source-string guards must survive a CRLF checkout on windows-latest. */
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('every cached field becomes a row', () => {
  it('keeps scalar fields in cache order, including booleans and numbers', () => {
    const d = paper({ title: 'A Paper', year: 2025, hidden: false, file_attached: true })
    expect(names(d)).toEqual(['id', 'title', 'year', 'hidden', 'file_attached'])
    expect(valueOf(d, 'year')).toBe('2025')
    expect(valueOf(d, 'hidden')).toBe('false')
    expect(valueOf(d, 'file_attached')).toBe('true')
  })

  it('expands identifiers into dotted names, including ones the type used to miss', () => {
    const d = paper({
      identifiers: {
        doi: '10.1000/a',
        arxiv: '2511.20347',
        pmid: '12345',
        isbn: '9781479951178',
        issn: '10636919',
        scopus: 'S1',
        sgr: 'G1',
        pui: 'P1'
      }
    })
    expect(names(d)).toEqual([
      'identifiers.arxiv',
      'identifiers.pmid',
      'identifiers.isbn',
      'identifiers.issn',
      'identifiers.scopus',
      'identifiers.sgr',
      'identifiers.pui',
      'id',
      'identifiers.doi'
    ])
    expect(valueOf(d, 'identifiers.scopus')).toBe('S1')
  })

  it('expands scalar arrays into indexed names and marks empty ones', () => {
    const d = paper({ websites: ['https://example.org/a', 'https://example.org/b'], tags: [] })
    expect(names(d)).toEqual(['websites[0]', 'websites[1]', 'id', 'tags'])
    expect(valueOf(d, 'websites[1]')).toBe('https://example.org/b')
    expect(valueOf(d, 'tags')).toBe('[]')
  })

  it('keeps arrays of people on one row but lists every member', () => {
    const d = paper({
      authors: [
        { first_name: 'Tiezheng', last_name: 'Ge' },
        { first_name: 'Kaiming', last_name: 'He' },
        { last_name: 'Anonymous' }
      ],
      editors: [{ first_name: 'Gang', last_name: 'Hua' }]
    })
    expect(names(d)).toEqual(['id', 'authors', 'editors'])
    expect(valueOf(d, 'authors')).toBe('Ge, Tiezheng; He, Kaiming; Anonymous')
    expect(valueOf(d, 'editors')).toBe('Hua, Gang')
  })

  it('puts editable rows first and keeps cache order inside each group', () => {
    const d = paper({
      title: 't',
      accessed: '2026-01-02',
      city: 'Columbus',
      hidden: false
    })
    expect(names(d)).toEqual(['accessed', 'city', 'id', 'title', 'hidden'])
  })

  it('marks missing, empty and object-shaped values instead of hiding them', () => {
    const d = paper({ abstract: '', year: null, identifiers: {}, medium: '\\url{x}' })
    expect(valueOf(d, 'abstract')).toBe('—')
    expect(valueOf(d, 'year')).toBe('—')
    expect(valueOf(d, 'identifiers')).toBe('{}')
    expect(valueOf(d, 'medium')).toBe('\\url{x}')
  })

  it('covers every field kind the real catalogue carries', () => {
    const d = paper({
      title: 't',
      type: 'journal',
      created: '2026-11-17T06:29:53.631Z',
      last_modified: '2026-11-17T06:29:58.458Z',
      file_attached: true,
      profile_id: 'profile-1',
      read: false,
      starred: false,
      authored: false,
      confirmed: true,
      hidden: false,
      private_publication: false,
      folder_uuids: ['folder-1'],
      year: 2025,
      source: 'arXiv',
      authors: [{ first_name: 'Chang', last_name: 'Gao' }],
      abstract: 'a',
      identifiers: { arxiv: '2511.20347', isbn: '2511.20347v2', pmid: '1', issn: '2', scopus: '3', sgr: '4', pui: '5' },
      websites: ['https://arxiv.org/pdf/2511.20347'],
      citation_key: 'Gao2025a',
      accessed: '2026-11-17',
      month: 11,
      day: 25,
      pages: '1-12',
      publisher: 'IEEE',
      keywords: ['cs.AI'],
      city: 'Columbus',
      volume: '381',
      issue: '23',
      genre: 'Computer Vision',
      source_type: 'article',
      institution: 'IEEE',
      series: 'Lecture Notes',
      editors: [{ first_name: 'Gang', last_name: 'Hua' }],
      notes: 'SI: Stereo Data',
      medium: '\\url{https://example.org}',
      localPdf: 'paper.pdf'
    })
    const got = new Set(names(d))
    const expected = [
      'id', 'title', 'type', 'created', 'last_modified', 'file_attached',
      'profile_id', 'read', 'starred', 'authored', 'confirmed', 'hidden',
      'private_publication', 'folder_uuids[0]', 'year', 'source', 'authors',
      'abstract', 'identifiers.arxiv', 'identifiers.isbn', 'identifiers.pmid',
      'identifiers.issn', 'identifiers.scopus', 'identifiers.sgr',
      'identifiers.pui', 'websites[0]', 'citation_key', 'accessed', 'month',
      'day', 'pages', 'publisher', 'keywords[0]', 'city', 'volume', 'issue',
      'genre', 'source_type', 'institution', 'series', 'editors', 'notes',
      'medium', 'localPdf'
    ]
    for (const name of expected) expect(got.has(name), name).toBe(true)
  })
})

describe('edited rows become a patch body', () => {
  it('marks only the fields this block owns as editable', () => {
    const d = paper({
      title: 't',
      created: '2026-01-01',
      profile_id: 'p',
      localPdf: 'paper.pdf',
      authors: [{ last_name: 'Ge' }],
      identifiers: { doi: '10.1/a', arxiv: '2511.20347', isbn: '123' },
      websites: ['https://a', 'https://b'],
      keywords: ['x'],
      tags: ['t'],
      folder_uuids: ['f'],
      accessed: '2026-01-02',
      month: 11,
      city: 'Columbus',
      hidden: false
    })
    const byName = new Map(allDocumentFields(d).map((f) => [f.name, f.editable]))
    for (const name of [
      'accessed', 'month', 'city', 'identifiers.isbn', 'identifiers.arxiv', 'websites[0]'
    ]) {
      expect(byName.get(name), name).toBe(true)
    }
    for (const name of [
      'id', 'title', 'created', 'profile_id', 'localPdf', 'authors', 'hidden',
      'identifiers.doi', 'keywords[0]', 'tags[0]', 'folder_uuids[0]'
    ]) {
      expect(byName.get(name), name).toBe(false)
    }
  })

  it('keeps the cached type of numbers and booleans', () => {
    const d = paper({ month: 11, day: 25, hidden: false })
    const fields = allDocumentFields(d)
    expect(
      documentFieldsToPatch({ month: '12', day: '', hidden: 'true' }, fields, d)
    ).toEqual({ month: 12, day: '', hidden: true })
  })

  it('merges identifier edits without dropping the other identifiers', () => {
    const d = paper({ identifiers: { doi: '10.1/a', arxiv: '2511.20347' } })
    const fields = allDocumentFields(d)
    expect(documentFieldsToPatch({ 'identifiers.arxiv': '2601.00001' }, fields, d)).toEqual({
      identifiers: { doi: '10.1/a', arxiv: '2601.00001' }
    })
  })

  it('rebuilds an array from indexed edits and keeps untouched entries', () => {
    const d = paper({ websites: ['https://a', 'https://b', 'https://c'] })
    const fields = allDocumentFields(d)
    expect(documentFieldsToPatch({ 'websites[1]': 'https://changed' }, fields, d)).toEqual({
      websites: ['https://a', 'https://changed', 'https://c']
    })
  })

  it('returns an empty body when nothing changed', () => {
    const d = paper({ city: 'Columbus' })
    expect(documentFieldsToPatch({}, allDocumentFields(d), d)).toEqual({})
  })
})

describe('全部字段的保存回包', () => {
  it('只清除提交后没再变的输入，保留同字段新值、新增字段和清空操作', () => {
    const submitted = Object.freeze({ city: '甲', month: '03', 'websites[0]': '旧' })
    const current = Object.freeze({ ...submitted, city: '乙', 'websites[0]': '', 'identifiers.pmid': '42' })
    expect(fieldEditsAfterSave(submitted, current)).toEqual({
      city: '乙', 'websites[0]': '', 'identifiers.pmid': '42'
    })
    expect(fieldEditsAfterSave({}, { city: '' })).toEqual({ city: '' })
  })

  it('提交后改回旧值，回包改变基线后仍能按原类型再次提交', () => {
    const before = paper({ month: 1 })
    const submitted = { month: '2' }
    const current = { month: '1' }
    expect(current.month).toBe(fieldInitialValue(allDocumentFields(before)[0]!))
    const saved = paper(documentFieldsToPatch(submitted, allDocumentFields(before), before))
    const fields = allDocumentFields(saved)
    const remaining = fieldEditsAfterSave(submitted, current)
    const row = fields[0]!
    expect(fieldInitialValue(row)).toBe('2')
    expect(fieldRowValue(row, remaining, 'month')).toBe('1')
    expect(documentFieldsToPatch(remaining, fields, saved)).toEqual({ month: 1 })
  })

  it('未继续编辑的字段显示云端归一化或拒绝后的实际值', () => {
    const submitted = { month: '03', city: '请求值' }
    const remaining = fieldEditsAfterSave(submitted, { ...submitted })
    expect(remaining).toEqual({})
    for (const row of allDocumentFields(paper({ month: 3, city: '原值' }))) {
      expect(fieldRowValue(row, remaining, row.name)).toBe(fieldInitialValue(row))
    }
  })
})

describe('the details pane edits the full record', () => {
  const panel = () => read('src/components/DetailsPanel.tsx')

  it('draws inputs and saves the edits with the form', () => {
    expect(panel()).toContain('allDocumentFields(doc)')
    expect(panel()).toContain('documentFieldsToPatch(dirtyFieldEdits, allFields, doc)')
    expect(panel()).toContain('className="all-fields"')
    expect(panel()).toContain('className="all-fields-input"')
    expect(panel()).toContain('className="all-fields-name" title={f.name}')
    const reset = panel().split('const next = formFromDoc(doc)')[1]!.split('}, [doc])')[0]!
    expect(reset).toContain('Object.keys(fieldEditsRef.current).length > 0')
    expect(reset).toContain('if (hasLocalEdits) return')
    expect(reset).toContain('if (owner?.id !== doc.id) setMsg(null)')
    expect(reset).toContain('setFieldEdits({})')
    const save = panel().split('const save = async')[1]!.split('const setFlags = async')[0]!
    expect(save).toContain(`if (!scope.current.isCurrent(id, at)) return
      onSaved(updated)
      setFieldEdits((current) => fieldEditsAfterSave(fieldEdits, current))
      setMsg({ text: t('已保存到云端'), kind: 'ok' })`)
    expect(save).not.toContain('setFieldEdits({})')
    expect(panel()).toContain('fieldDirty')
    expect(panel()).toContain("t('{n} 项 · 可编辑 {m} 项', { n: allFields.length, m: editableCount })")
  })

  it('keeps the DOI the form owns when another identifier is edited', () => {
    expect(panel()).toContain('doi: form.doi.trim()')
  })

  it('sits at the tail of the one scrolling form with no fold to open', () => {
    const src = panel()
    // Guard the rendered structure, not the JSX comment that describes it.
    const form = src.indexOf('className="details"')
    const block = src.indexOf('className="all-fields"')
    const actions = src.indexOf('className="meta-actions"')
    expect(form).toBeGreaterThan(-1)
    expect(block).toBeGreaterThan(form)
    expect(block).toBeLessThan(actions)
    expect(src).not.toContain('setFieldsOpen')
    expect(src).not.toContain('all-fields-toggle')
    const css = read('src/styles/details.css')
    expect(css).toContain('position: sticky')
    expect(css.slice(css.indexOf('.all-fields-head {')).split('}')[0])
      .toContain('top: 0')
  })

  it('shows every row at its natural height with no second scroll box', () => {
    const css = read('src/styles/details.css')
    const list = css.slice(
      css.indexOf('.all-fields-list {'),
      css.indexOf('.all-fields-row {')
    )
    expect(list).not.toContain('resize: vertical')
    expect(list).not.toContain('height: 9rem')
    expect(list).not.toContain('min-height: 3.5rem')
    expect(list).not.toContain('max-height: 60vh')
    expect(list).not.toContain('overflow: auto')
    expect(css).not.toContain('.all-fields-list::-webkit-resizer')
    expect(read('src/lib/i18n.ts')).not.toContain("'展开全部字段'")
  })

  it('keeps every row outside the editable form', () => {
    const src = panel()
    const block = src.slice(src.indexOf('className="all-fields"'))
    expect(block).toContain('className="all-fields-row"')
    expect(block).not.toContain('className="field"')
    expect(read('src/styles/details.css')).toContain('.all-fields-row')
  })

  it('the type declares the fields that used to be invisible', () => {
    const types = read('shared/types.ts')
    expect(types).toContain('accessed?: string')
    expect(types).toContain('editors?: Author[]')
    expect(types).toContain('scopus?: string')
    expect(types).toContain('private_publication?: boolean')
  })

  it('the pure rule is listed in the node project whitelist', () => {
    expect(read('tsconfig.node.json')).toContain('src/lib/allDocumentFields.ts')
  })
})
