import { parsePersonNames, splitPersonName } from './splitPersonName'
import { splitList } from './listText'
import { MAX_IMPORT_RECORD_CHARS, MAX_IMPORT_TEXT_ENTRIES } from '../../shared/importFileRules'
import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'

/** What a BibTeX / RIS / EndNote record gives us, before it becomes a Doc. */
export interface Entry {
  type: string
  citation_key?: string
  title?: string
  authors: { first_name?: string; last_name?: string }[]
  year?: number
  source?: string
  doi?: string
  isbn?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  url?: string
}

/** Only these are accepted by POST /documents; anything else is rejected
 *  with "You must provide a valid document type". */
const VALID_TYPES = new Set([
  'journal',
  'conference_proceedings',
  'book',
  'book_section',
  'thesis',
  'report',
  'generic',
  'web_page',
  'working_paper',
  'patent',
  'magazine_article',
  'newspaper_article',
  'computer_program',
  'statute',
  'case',
  'bill',
  'hearing'
])

const BIBTEX_TYPE: Record<string, string> = {
  article: 'journal',
  inproceedings: 'conference_proceedings',
  conference: 'conference_proceedings',
  incollection: 'book_section',
  inbook: 'book_section',
  book: 'book',
  phdthesis: 'thesis',
  mastersthesis: 'thesis',
  techreport: 'report',
  misc: 'generic',
  online: 'web_page',
  unpublished: 'working_paper'
}

export const safeType = (t: string) => (VALID_TYPES.has(t) ? t : 'generic')

/** Strip the LaTeX that actually shows up in exported .bib files.  This is
 *  deliberately shallow: braces and a handful of accents, not a TeX engine. */
function untex(s: string): string {
  return s
    // An escaped brace in a value is a literal character, not a grouping
    // delimiter. Hide it behind sentinels before the grouping braces are
    // stripped, then put the character back. An escaped backslash gets its
    // own sentinel and is restored last, so none of the LaTeX rules below
    // can mistake it for the start of an accent command.
    .replace(/\\([{}\\])/g, (_, c: string) =>
      c === '{' ? '\u0001' : c === '}' ? '\u0002' : '\u0003'
    )
    .replace(/\{|\}/g, '')
    .replace(/\u0001/g, '{')
    .replace(/\u0002/g, '}')
    .replace(/\\&/g, '&')
    .replace(/\\[cC]\b/g, '')
    .replace(/\\(?:'|`|\^|"|~|=|\.)\{?([a-zA-Z])\}?/g, (_, c: string) => {
      const map: Record<string, string> = {
        a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù',
        A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù'
      }
      return map[c] ?? c
    })
    .replace(/\\o\b/g, 'ø')
    .replace(/\\ss\b/g, 'ß')
    .replace(/--/g, '–')
    .replace(/\\%/g, '%')
    .replace(/\\\$/g, '$')
    .replace(/\\_/g, '_')
    .replace(/\u0003/g, '\\')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "Doe, Jane and Smith, Alan" -> authors.  BibTeX also allows the
 *  "Jane Doe" order, so a single word means it was written surname-last. */
function bibAuthors(s: string): Entry['authors'] {
  // The one comma-or-space rule lives with the RIS / Atom importers. Keeping
  // a destructured copy here used to drop everything after the second comma
  // of "Doe, Jane, Q", so the same author came out differently depending on
  // which file format brought them in.
  return parsePersonNames(s, /\s+and\s+/i, untex)
}

/** Split one @entry{...} body into fields, honouring nested braces so that
 *  titles containing commas survive. */
function bibFields(body: string): Record<string, string> {
  const out: Record<string, string> = {}
  let depth = 0
  let key = ''
  let val = ''
  let inKey = true
  const flush = () => {
    if (key) out[key.trim().toLowerCase()] = untex(val)
    key = ''
    val = ''
    inKey = true
  }
  let slashes = 0
  for (const ch of body) {
    const escaped = slashes % 2 === 1
    if (inKey) {
      if (ch === '=') inKey = false
      else key += ch
    } else {
      if (ch === '{' && !escaped) depth++
      if (ch === '}' && !escaped) depth--
      if (ch === ',' && depth === 0) flush()
      else val += ch
    }
    slashes = ch === '\\' ? slashes + 1 : 0
  }
  flush()
  return out
}

export function parseBibtex(text: string): Entry[] {
  const out: Entry[] = []
  const re = /@(\w+)\s*\{/g
  let m: RegExpExecArray | null
  while (out.length < MAX_IMPORT_TEXT_ENTRIES && (m = re.exec(text))) {
    const kind = m[1].toLowerCase()
    let i = re.lastIndex
    let depth = 1
    const start = i
    // A brace is escaped only when an odd number of backslashes precede it;
    // `bibFields` uses the same incremental parity. Walking backwards for
    // every character turned a run of backslashes into a quadratic scan.
    // The record ceiling also stops an unclosed `@entry{` from swallowing
    // the rest of a 16 MiB file once per header.
    let slashes = 0
    const bodyEnd = Math.min(text.length, start + MAX_IMPORT_RECORD_CHARS)
    while (i < bodyEnd && depth > 0) {
      const ch = text[i]!
      const escaped = slashes % 2 === 1
      if (ch === '{' && !escaped) depth++
      else if (ch === '}' && !escaped) depth--
      slashes = ch === '\\' ? slashes + 1 : 0
      i++
    }
    if (depth > 0) {
      // No closing brace inside the room: skip the broken record instead of
      // parsing a truncated prefix, and resume the header search after it.
      re.lastIndex = i
      continue
    }
    const body = text.slice(start, i - 1)
    const comma = body.indexOf(',')
    const key = comma >= 0 ? body.slice(0, comma).trim() : ''
    const f = bibFields(comma >= 0 ? body.slice(comma + 1) : body)
    const year = parseInt((f.year ?? '').match(/\d{4}/)?.[0] ?? '', 10)
    out.push({
      type: safeType(BIBTEX_TYPE[kind] ?? 'generic'),
      citation_key: key || undefined,
      title: f.title,
      // RIS and the EndNote XML reader already stop a single record at the
      // array ceiling the cloud patch gate enforces; BibTeX hands the same
      // parsed arrays to that gate, so its authors and keywords need the
      // same prefix rather than letting one long field refuse the whole row.
      authors: bibAuthors(f.author ?? '').slice(0, MAX_CLOUD_BODY_ARRAY),
      year: Number.isFinite(year) ? year : undefined,
      source: f.journal || f.booktitle || f.series,
      doi: f.doi,
      isbn: f.isbn,
      publisher: f.publisher || f.organization || f.institution || f.school,
      volume: f.volume,
      issue: f.number,
      pages: f.pages,
      abstract: f.abstract,
      keywords: f.keywords ? splitList(f.keywords, /[,;]/).slice(0, MAX_CLOUD_BODY_ARRAY) : undefined,
      url: f.url || f.link
    })
  }
  return out
}

const RIS_TYPE: Record<string, string> = {
  JOUR: 'journal',
  ELEC: 'web_page',
  CONF: 'conference_proceedings',
  CPAPER: 'conference_proceedings',
  BOOK: 'book',
  CHAP: 'book_section',
  THES: 'thesis',
  RPRT: 'report',
  GEN: 'generic',
  MISC: 'generic',
  COMP: 'computer_program',
  PAT: 'patent',
  MGZN: 'magazine_article',
  NEWS: 'newspaper_article',
  WP: 'working_paper'
}

export function parseRis(text: string): Entry[] {
  const out: Entry[] = []
  let cur: Entry | null = null
  const push = () => {
    if (cur && (cur.title || cur.authors.length || cur.doi)) out.push(cur)
    cur = null
  }
  // Splitting the whole string on the line regex materialised every line
  // of a legal 16 MiB file
  // before the first tag was matched. Walk one line at a time and stop at
  // the entry ceiling, so this reader is bounded by the same rule as the
  // BibTeX and EndNote readers instead of only by the byte ceiling of the
  // picker that handed the text over.
  let at = 0
  for (let line = 0; line < MAX_IMPORT_TEXT_ENTRIES && at < text.length; line++) {
    const end = text.indexOf('\n', at)
    const raw = (end < 0 ? text.slice(at) : text.slice(at, end)).replace(/\r$/, '')
    at = end < 0 ? text.length : end + 1
    const m = raw.match(/^([A-Z][A-Z0-9])\s{0,2}-\s?(.*)$/)
    if (!m) continue
    const tag = m[1]
    const v = m[2].trim()
    if (tag === 'TY') {
      push()
      cur = {
        type: safeType(RIS_TYPE[v.replace(/^\[|\]$/g, '').toUpperCase()] ?? 'generic'),
        authors: []
      }
      continue
    }
    if (tag === 'ER') {
      push()
      continue
    }
    if (!cur) continue
    switch (tag) {
      case 'TI':
      case 'T1':
        cur.title = cur.title ? cur.title + ' ' + v : v
        break
      case 'AU':
      case 'A1':
        // One record cannot hand POST /documents more authors than the cloud
        // patch gate accepts; the same ceiling belonged on the parse side.
        if (cur.authors.length < MAX_CLOUD_BODY_ARRAY) cur.authors.push(splitPersonName(v))
        break
      case 'PY':
      case 'Y1': {
        const y = parseInt(v.match(/\d{4}/)?.[0] ?? '', 10)
        if (Number.isFinite(y)) cur.year = y
        break
      }
      case 'JO':
      case 'JF':
      case 'T2':
        cur.source = v
        break
      case 'DO':
        cur.doi = v
        break
      case 'SN':
        cur.isbn = v
        break
      case 'PB':
        cur.publisher = v
        break
      case 'VL':
        cur.volume = v
        break
      case 'IS':
        cur.issue = v
        break
      case 'SP':
        cur.pages = cur.pages ? cur.pages + '–' + v : v
        break
      case 'EP':
        cur.pages = cur.pages ? cur.pages + '–' + v : v
        break
      case 'AB':
      case 'N2':
        cur.abstract = cur.abstract ? cur.abstract + ' ' + v : v
        break
      case 'KW':
        if ((cur.keywords?.length ?? 0) < MAX_CLOUD_BODY_ARRAY) {
          cur.keywords = [...(cur.keywords ?? []), v]
        }
        break
      case 'UR':
        cur.url = v
        break
      case 'ID':
        cur.citation_key = v
        break
    }
  }
  push()
  return out
}

