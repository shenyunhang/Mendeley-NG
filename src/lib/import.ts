import { parseBibtex, parseRis, safeType } from './importText'
import { splitPersonName } from './splitPersonName'
import { MAX_IMPORT_TEXT_ENTRIES } from '../../shared/importFileRules'
import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'
import type { Entry } from './importText'
export type { Entry } from './importText'
export { parseBibtex, parseRis } from './importText'
export { isDuplicate } from './importDuplicateIndex'

/** The text formats are parsed in importText.ts, which has no DOM in it,
 *  so the main-process smoke run can check a BibTeX round trip without
 *  pulling DOMParser into its compilation. This file keeps the EndNote
 *  XML reader, which does need a document object, and the glue that picks
 *  a format. */
const ENDNOTE_TYPE: Record<string, string> = {
  'Journal Article': 'journal',
  'Conference Paper': 'conference_proceedings',
  'Conference Proceedings': 'conference_proceedings',
  Book: 'book',
  'Book Section': 'book_section',
  Thesis: 'thesis',
  Report: 'report',
  'Electronic Source': 'web_page',
  'Web Page': 'web_page',
  Patent: 'patent',
  'Magazine Article': 'magazine_article',
  'Newspaper Article': 'newspaper_article',
  'Computer Program': 'computer_program',
  // the two export.ts writes that had no reverse mapping, which made a
  // round trip through EndNote XML lose the type
  'Working Paper': 'working_paper',
  Generic: 'generic'
}

/** EndNote XML.  The schema is loose, so every field is optional and looked
 *  up by tag name rather than by path. */
function parseEndnoteXml(text: string): Entry[] {
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml')
  } catch {
    return []
  }
  if (doc.getElementsByTagName('parsererror').length) return []
  const out: Entry[] = []
  // Three `Array.from` calls per record used to materialise the whole XML
  // answer (records, then every author and keyword in each record) before
  // the first entry existed. Bounded indexed walks keep the parse on the
  // same ceilings as the BibTeX / RIS readers and the cloud patch gate.
  const records = doc.getElementsByTagName('record')
  for (let i = 0; i < records.length && out.length < MAX_IMPORT_TEXT_ENTRIES; i++) {
    const rec = records[i]!
    const text = (tag: string) =>
      rec.getElementsByTagName(tag)[0]?.textContent?.trim() || undefined
    const refType =
      rec.getElementsByTagName('ref-type')[0]?.getAttribute('name') ??
      text('ref-type') ??
      ''
    const authors: ReturnType<typeof splitPersonName>[] = []
    const authorNodes = rec.getElementsByTagName('author')
    for (let a = 0; a < authorNodes.length && authors.length < MAX_CLOUD_BODY_ARRAY; a++) {
      authors.push(splitPersonName((authorNodes[a]?.textContent ?? '').trim()))
    }
    const year = parseInt(
      rec.getElementsByTagName('year')[0]?.textContent?.match(/\d{4}/)?.[0] ?? '',
      10
    )
    const keywords: string[] = []
    const keywordNodes = rec.getElementsByTagName('keyword')
    for (let k = 0; k < keywordNodes.length && keywords.length < MAX_CLOUD_BODY_ARRAY; k++) {
      const word = (keywordNodes[k]?.textContent ?? '').trim()
      if (word) keywords.push(word)
    }
    const ern = text('electronic-resource-num')
    out.push({
      type: safeType(ENDNOTE_TYPE[refType] ?? 'generic'),
      citation_key: text('ref-id') ?? rec.getElementsByTagName('ref-number')[0]?.textContent?.trim(),
      title: text('title'),
      authors,
      year: Number.isFinite(year) ? year : undefined,
      source: text('secondary-title') ?? text('title-secondary'),
      doi: ern && /^10\./.test(ern) ? ern : undefined,
      isbn: ern && !/^10\./.test(ern) ? ern : undefined,
      publisher: text('publisher'),
      volume: text('volume'),
      issue: text('number'),
      pages: text('pages'),
      abstract: text('abstract'),
      keywords: keywords.length ? keywords : undefined,
      url: text('web-url') ?? text('url')
    })
  }
  return out
}

/** Sniff the format from the contents; file extensions are unreliable
 *  because EndNote exports .enw, .xml and .txt depending on the version. */
export function parseAny(name: string, text: string): Entry[] {
  if (/^\s*@\w+\s*\{/m.test(text)) return parseBibtex(text)
  if (/^\s*[A-Z][A-Z0-9]\s{0,2}-\s/m.test(text)) return parseRis(text)
  if (text.trimStart().startsWith('<')) return parseEndnoteXml(text)
  if (/\.xml$/i.test(name)) return parseEndnoteXml(text)
  return []
}

/** Turn a parsed entry into the body POST /documents expects. */
export function entryToBody(e: Entry): Record<string, unknown> {
  const body: Record<string, unknown> = {
    type: e.type,
    // The title is stored in the cloud and travels into exports, so a made-up
    // fallback must not be Chinese in an English interface (or in a BibTeX
    // file). The renderer's own missing-title label is '(无标题)' / '(Untitled)'.
    title: e.title ?? '(Untitled)'
  }
  if (e.authors.length) body.authors = e.authors
  if (e.year) body.year = e.year
  if (e.source) body.source = e.source
  if (e.publisher) body.publisher = e.publisher
  if (e.volume) body.volume = e.volume
  if (e.issue) body.issue = e.issue
  if (e.pages) body.pages = e.pages
  if (e.abstract) body.abstract = e.abstract
  if (e.keywords?.length) body.keywords = e.keywords
  if (e.url) body.url = e.url
  if (e.citation_key) body.citation_key = e.citation_key
  const identifiers: Record<string, string> = {}
  if (e.doi) identifiers.doi = e.doi
  if (e.isbn) identifiers.isbn = e.isbn
  if (Object.keys(identifiers).length) body.identifiers = identifiers
  return body
}

/** Duplicate detection lives in importDuplicateIndex.ts so the main-process
 *  smoke run can check it without pulling DOMParser into its compilation.
 *  The rule is unchanged: DOI first, then a folded title. */
