import type { Doc, MetaCandidate } from '../../shared/types'
import { acceptable, norm, ratio } from '../../shared/text'
import { UA, SERVICE_UA } from '../../shared/userAgent'
import { CLOUD_REQUEST_TIMEOUT_MS } from '../../src/lib/timing'
import { personNames, splitPersonName } from '../../src/lib/splitPersonName'
import { documentDoi } from '../../src/lib/documentSourceLinks'
import {
  MAX_ARXIV_ENTRIES,
  MAX_CATALOG_ITEMS,
  MAX_CROSSREF_ITEMS,
  readBoundedResponseJson,
  readBoundedResponseText
} from '../../shared/readBudget'
import { isCitationCount } from '../../shared/citationCountsRow'
import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'
import { isWithinLength, MAX_CLOUD_BODY_STRING } from '../../shared/ipcInputCaps'
import { MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'
import { MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { isSafeExternalUrl } from '../../shared/externalUrl'

/**
 * Metadata lookup, the replacement for Mendeley Desktop's "Update Details".
 * GET /metadata would have been the obvious route but is documented as not
 * implemented, so this goes to Crossref and arXiv directly.
 *
 * The matching threshold lives in shared/text.ts next to `ratio`, because
 * duplicate detection has to agree with it. Author names use the same
 * `splitPersonName` rule as the RIS and EndNote importers, so a feed that
 * writes "Doe, Jane" cannot disagree with a bibliography file about which
 * half is the surname.
 */

type Candidate = MetaCandidate

const CROSSREF_TYPE: Record<string, string> = {
  'journal-article': 'journal',
  'proceedings-article': 'conference_proceedings',
  'book': 'book',
  'book-chapter': 'book_section',
  'monograph': 'book',
  'report': 'report',
  'dissertation': 'thesis',
  'posted-content': 'working_paper'
}

interface CrItem {
  DOI?: string
  title?: string[]
  author?: { given?: string; family?: string; name?: string }[]
  issued?: { 'date-parts'?: number[][] }
  'container-title'?: string[]
  publisher?: string
  volume?: string
  issue?: string
  page?: string
  URL?: string
  type?: string
  abstract?: string
  /** Inbound citation count from Crossref's Cited-by service. Present on the
   *  single-work route without asking, and on /works only if `select` names
   *  it. Kept off `fromCrossref`'s patch: see MetaCandidate.citationCount. */
  'is-referenced-by-count'?: number
}

/** The network side reads the same rule as the disk side (`isCitationCount`).
 *  A finite-only door accepted fractions and 1e15 here and let the write door
 *  refuse them later, so one answer was both accepted and rejected. Anything
 *  else is "no answer", not zero: a paper with a broken field must not look
 *  like an uncited paper. */
function citationCountOf(it: CrItem): number | undefined {
  const n = it['is-referenced-by-count']
  return isCitationCount(n) ? n : undefined
}

/** The lookup answers are already bounded in rows, author arrays and years,
 *  but a free-text field was copied into `MetaCandidate` and `patch` whole.
 *  `isCloudPatchAllowed` refuses a field longer than MAX_CLOUD_BODY_STRING on
 *  the write side, so accepting it here only built a candidate that the
 *  "apply" click will reject -- after it crossed IPC and after `ratio()`
 *  walked the whole string. Use the same cap on the way in: an oversize field
 *  is absent, exactly like one the endpoint did not return. [推断] */
function cloudText(value: unknown): string | undefined {
  return isWithinLength(value, MAX_CLOUD_BODY_STRING) ? (value as string) : undefined
}

/** The `Array.isArray` doors say nothing about what is *inside* those arrays.
 *  `getJson` returns `unknown` from a bounded `JSON.parse`, so a legal 200 can
 *  answer `[null, "oops"]` or an `authors` array of numbers. `it.title` and
 *  `a.given` on such an element throw out of a `Promise.all` that has no
 *  catch, discarding every lane's answer. A non-record element is "no
 *  candidate", exactly like an empty record; a boolean keeps the typed shape
 *  of the surrounding loops unchanged. */
function isCloudRecord(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A link is a destination, not prose. `cloudText` deliberately accepts any
 *  string up to 256 KiB, but `patch.url` is later written back to the cloud
 *  and put in library.json, while the renderer's `documentSourceLinks` and
 *  `pdflinks` only open addresses that pass `isSafeExternalUrl` (http/https,
 *  MAX_EXTERNAL_URL_LENGTH). Asking that same rule here keeps a `javascript:`
 *  or multi-megabyte answer from being stored as a link that can never open. */
function cloudUrl(value: unknown): string | undefined {
  const text = cloudText(value)
  return text && isSafeExternalUrl(text) ? text : undefined
}

/** Identifiers are not free text. A DOI or arXiv id answers a different, much
 *  smaller domain than `--cloud-body-string`: `cleanIdentifiers`,
 *  `isCloudIdAllowed` and the citation-count DOI shape all use the id cap,
 *  and a longer identifier is refused by `isCloudPatchAllowed` anyway. Asking
 *  the same cap on the way in keeps an overlong answer out of the candidate
 *  instead of letting it cross IPC and then be rejected at the apply click. */
function cloudId(value: unknown): string | undefined {
  return typeof value === 'string' && isWithinLength(value, MAX_CLOUD_ID_LENGTH) && value
    ? value
    : undefined
}

/** A Crossref `author` and a catalogue `authors` are typed as optional arrays,
 *  but both answers are `JSON.parse` of a bounded body. An object or a string
 *  with a `length` passes `?.length` and then fails on `.slice(...).map`, so
 *  ask `Array.isArray` before the two array ceilings rather than letting a
 *  TypeError escape an IPC handler that has no catch. */
function fromCrossref(it: CrItem): Partial<Doc> {
  const title = cloudText(it.title?.[0])
  const source = cloudText(it['container-title']?.[0])
  const publisher = cloudText(it.publisher)
  const volume = cloudText(it.volume)
  const issue = cloudText(it.issue)
  const pages = cloudText(it.page)
  const url = cloudUrl(it.URL)
  const doi = cloudId(it.DOI)
  const year = answerYear(it.issued?.['date-parts']?.[0]?.[0])
  const authors = (Array.isArray(it.author) ? it.author : [])
    .slice(0, MAX_CLOUD_BODY_ARRAY)
    .filter(isCloudRecord)
    .map((a) => {
      // The array door counts 1024 authors, never one name. An oversize
      // name used to reach isCloudPatchAllowed as an oversize patch field,
      // so the whole candidate was refused after it had crossed IPC.
      const given = cloudText(a.given) ?? ''
      const family = cloudText(a.family) ?? ''
      if (family || given) return { first_name: given, last_name: family }
      // organisations come through as a single "name"
      return splitPersonName(cloudText(a.name) ?? '')
    })
    .filter((a) => a.last_name)
  // The Crossref answer names the type with an arbitrary string. A plain
  // object lookup would answer `Object.prototype` for `__proto__` and then
  // put a non-string `type` into the candidate patch; asking the own keys
  // keeps this entrance on the same whitelist as `CATALOG_TYPE`.
  const type = it.type && Object.hasOwn(CROSSREF_TYPE, it.type)
    ? CROSSREF_TYPE[it.type]
    : undefined
  return {
    ...(title ? { title } : {}),
    ...(authors.length ? { authors } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(source ? { source } : {}),
    ...(publisher ? { publisher } : {}),
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(pages ? { pages } : {}),
    ...(url ? { url } : {}),
    ...(doi ? { identifiers: { doi } } : {}),
    ...(type ? { type } : {})
  }
}

/** Crossref asks callers to identify themselves; without it we share the
 *  anonymous pool and get 429s during any burst of lookups. */
async function getJson(
  url: string,
  bearer?: string
): Promise<unknown | null> {
  try {
    const headers: Record<string, string> = {
      'User-Agent': SERVICE_UA,
      Accept: 'application/json'
    }
    if (bearer) headers.Authorization = 'Bearer ' + bearer
    // A hung catalogue or Crossref request used to leave meta:lookup and
    // meta:resolve pending forever: the details panel kept its spinner and
    // there was no error to show. Every attempt carries its own clock, the
    // same one the authenticated cloud client uses.
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS) })
    if (!r.ok) return null
    // The clock above bounds how long the answer may take, not how big it is.
    // `rows=5` is a request parameter, not a promise about the response.
    return await readBoundedResponseJson(r)
  } catch {
    return null
  }
}

async function crossrefByDoi(doi: string): Promise<Candidate | null> {
  // `meta:lookup` takes this DOI from library.json, not from the typed search
  // box: `documentDoi(doc)?.id ?? doc.identifiers?.doi ?? doc.doi` is an
  // external answer with no door of its own on the way into this URL. The
  // sibling identifier entrances (`arxivById`, `cleanIdentifiers`,
  // `isCitationLookupDoi`) all use the id shape, so a hand-edited row can no
  // longer build a megabyte Crossref path before any timeout applies.
  if (!cloudId(doi)) return null
  const j = (await getJson(
    `https://api.crossref.org/works/${encodeURIComponent(doi)}`
  )) as { message?: CrItem } | null
  if (!j?.message?.title?.[0]) return null
  const patch = fromCrossref(j.message)
  const citationCount = citationCountOf(j.message)
  return {
    from: 'crossref-doi',
    score: 1,
    title: patch.title ?? '',
    patch,
    ...(citationCount !== undefined ? { citationCount } : {})
  }
}

/** The same single-work Crossref answer `meta:lookup` records, for a batch
 *  that only needs the inbound count and not the metadata candidates. */
export async function crossrefCitationCount(doi: string): Promise<number | undefined> {
  const candidate = await crossrefByDoi(doi)
  return candidate?.citationCount
}

/** Publication years the Crossref date filter can express as a plain
 *  `YYYY-01-01,until-pub-date:YYYY-12-31` pair. */
function isCrossrefYear(year: unknown): year is number {
  return typeof year === 'number' && Number.isInteger(year) && year >= 1500 && year <= 2100
}

/** The answer side of the same domain. A Crossref date-part, an Atom
 *  `<published>` prefix or a catalogue `year` all travel into `patch.year`,
 *  then through `doc:patch` / `doc:create` into library.json; NaN there
 *  serialises as null, and 1e300 would ask the cloud for a nonsense year. */
function answerYear(year: unknown): number | undefined {
  return isCrossrefYear(year) ? year : undefined
}

async function crossrefByTitle(title: string, year?: number | null): Promise<Candidate[]> {
  const u =
    'https://api.crossref.org/works?rows=5&select=DOI,title,author,issued,container-title,publisher,volume,issue,page,URL,type,is-referenced-by-count&query.bibliographic=' +
    encodeURIComponent(title) +
    // Doc.year is a parsed field of the local library with no value gate; it
    // is concatenated into the URL unescaped. A hand-edited 1e300, -2020 or
    // 2020.5 built a malformed filter, `getJson` swallowed the failure as
    // null, and the whole Crossref lane silently answered no candidates.
    // An unusable year still asks the title-only question, which is the
    // query the reader would get without a year at all.
    (isCrossrefYear(year) ? '&filter=from-pub-date:' + year + '-01-01,until-pub-date:' + year + '-12-31' : '')
  const j = (await getJson(u)) as { message?: { items?: CrItem[] } } | null
  const out: Candidate[] = []
  // `/works` answers a `message.items` array. An object with numeric keys or
  // a string has no `.slice`; with no catch around `Promise.all` in
  // `resolveIdentifier` / `lookup`, that TypeError discards every lane's
  // answer. Shape is a no-candidates answer, not a failed lookup.
  if (j?.message && !Array.isArray(j.message.items)) return []
  for (const it of (j?.message?.items ?? []).slice(0, MAX_CROSSREF_ITEMS)) {
    if (!isCloudRecord(it)) continue
    // This title is not only the patch field fromCrossref() bounds: it also
    // feeds acceptable()/ratio() and becomes MetaCandidate.title across IPC.
    // One Crossref answer therefore needs the same free-text ceiling on both
    // the candidate and the patch, or an oversize string reaches the O(n·m)
    // comparison and the candidate row before the write door refuses it.
    const t = cloudText(it.title?.[0]) ?? ''
    if (!acceptable(title, t)) continue
    // a near-identical title from the wrong decade is a different paper: a
    // survey or a follow-up sharing the name.  Only trust the year when we
    // already have one and the candidate has one too.
    const y = answerYear(it.issued?.['date-parts']?.[0]?.[0])
    if (year && y !== undefined && Math.abs(y - year) > 1) continue
    const citationCount = citationCountOf(it)
    out.push({
      from: 'crossref',
      score: ratio(title, t),
      title: t,
      patch: fromCrossref(it),
      ...(citationCount !== undefined ? { citationCount } : {})
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

/** arXiv has no JSON API, so this parses the Atom feed with regexes.  It only
 *  ever needs title, authors, year and the id, which keeps that safe. */
async function arxivByTitle(title: string): Promise<Candidate[]> {
  const u =
    'https://export.arxiv.org/api/query?max_results=5&search_query=ti:' +
    encodeURIComponent('"' + title + '"')
  let xml: string
  try {
    const r = await fetch(u, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)
    })
    if (!r.ok) return []
    const body = await readBoundedResponseText(r)
    if (body === null) return []
    xml = body
  } catch {
    return []
  }
  // `max_results=5` asks for five; the split still has to be bounded, or a
  // malformed feed generates one string and one regex pass per entry. The
  // bound belongs on `split` itself: `.slice()` after an unlimited split still
  // allocates one array slot per `<entry>` in an 8 MiB answer.
  const entries = xml.split('<entry>', MAX_ARXIV_ENTRIES + 1).slice(1)
  const out: Candidate[] = []
  for (const e of entries) {
    // arxivById() answers the same Atom <title> through cloudText(); this
    // title additionally becomes patch.title and is walked by acceptable()
    // and ratio(), so a single multi-megabyte <title> in the bounded feed
    // needs the same door at this entrance.
    const t = cloudText(decodeXml((e.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim())) ?? ''
    if (!acceptable(title, t)) continue
    // The Atom feed still answers with an http id even when queried over
    // https, so both spellings must resolve to the same arXiv identifier.
    const id = e.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/)?.[1]
    const published = e.match(/<published>([^<]+)<\/published>/)?.[1]
    const authors = personNames(atomNames(e))
    out.push({
      from: 'arxiv',
      score: ratio(title, t),
      title: t,
      patch: {
        title: t,
        authors,
        year: answerYear(published ? Number(published.slice(0, 4)) : undefined),
        // The Atom <id> is an external string on the same path as the
        // cloud document ids: it is copied into patch.identifiers and later
        // into a request URL, so it needs the id shape's length bound too.
        ...(id && isWithinLength(id, MAX_CLOUD_ID_LENGTH)
          ? { identifiers: { arxiv: id.replace(/v\d+$/, '') } }
          : {})
      }
    })
  }
  return out.sort((a, b) => b.score - a.score)
}

/** `matchAll` is lazy, but spreading it materialises one match record per
 *  <name>. The Atom body has a byte ceiling and the entry list a count
 *  ceiling; neither bounds the authors inside one entry. Pull matches only
 *  up to the same array budget the Crossref and catalogue lanes use, so the
 *  candidate patch can never be refused later by `isCloudPatchAllowed`. */
function atomNames(entry: string): string[] {
  const out: string[] = []
  for (const m of entry.matchAll(/<name>([^<]+)<\/name>/g)) {
    if (out.length >= MAX_CLOUD_BODY_ARRAY) break
    // One <name> is still an unbounded string inside an 8 MiB feed. Skip it
    // rather than let isCloudPatchAllowed refuse the candidate's whole patch.
    const name = cloudText(m[1])
    if (name === undefined) continue
    out.push(name)
  }
  return out
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

const CATALOG_TYPE = new Set([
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
  'newspaper_article'
])

interface CatalogItem {
  title?: string
  type?: string
  authors?: { first_name?: string; last_name?: string }[]
  year?: number
  source?: string
  identifiers?: Record<string, string>
  link?: string
}

/** Mendeley's own catalogue, which has identifiers Crossref does not
 *  (scopus, pui) and a type already in Mendeley's vocabulary.  Only `doi` is
 *  trustworthy here: `?isbn=` and `?pmid=` happily return unrelated records.
 *  The endpoint refuses anonymous callers, so it needs a bearer token.
 *  `/catalog` answers an array, but `getJson` returns `unknown` from a
 *  bounded `JSON.parse`; a legal 200 with an object body has no `.slice`. */
async function catalogByDoi(
  doi: string,
  bearer?: string
): Promise<MetaCandidate[]> {
  // Same id door as the other identifier entrances.
  if (!bearer || !cloudId(doi)) return []
  const j = (await getJson(
    `https://api.mendeley.com/catalog?doi=${encodeURIComponent(doi)}&limit=3`,
    bearer
  )) as CatalogItem[] | null
  const out: MetaCandidate[] = []
  if (!Array.isArray(j)) return []
  // `resolveDoi` only reads cat[0], and `lookup()` caps the merged result at
  // 8, so anything past a small multiple of `limit` is pure main-process
  // allocation before being dropped. Refuse-by-window, not truncate-the-
  // answer: the first records are the endpoint's own ordering.
  for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS)) {
    if (!isCloudRecord(it)) continue
    const title = cloudText(it.title)
    if (!title) continue
    const source = cloudText(it.source)
    const url = cloudUrl(it.link)
    // `resolveDoi` already cleans the identifiers it merges; the catalogue's
    // own patch must use the same key whitelist rather than handing an
    // arbitrary object across IPC and into the create body.
    const identifiers = cleanIdentifiers(it.identifiers)
    out.push({
      from: 'catalog',
      score: 1,
      title,
      patch: {
        title,
        ...(Array.isArray(it.authors) && it.authors.length
          ? {
              // The same array ceiling `isCloudPatchAllowed` reads before
              // this patch is sent to the cloud; a catalogue answer with a
              // thousand authors is not a thousand-author paper. Each name
              // keeps that door's per-string ceiling too.
              authors: it.authors.slice(0, MAX_CLOUD_BODY_ARRAY).filter(isCloudRecord).map((a) => ({
                first_name: cloudText(a.first_name) ?? '',
                last_name: cloudText(a.last_name) ?? ''
              }))
            }
          : {}),
        ...(answerYear(it.year) !== undefined ? { year: it.year } : {}),
        ...(source ? { source } : {}),
        ...(it.type && CATALOG_TYPE.has(it.type) ? { type: it.type } : {}),
        ...(identifiers ? { identifiers } : {}),
        ...(url ? { url } : {})
      }
    })
  }
  return out
}

/** Fetch one arXiv record by id.  The Atom feed is per-entry, so the title
 *  match that `arxivByTitle` needs is not applied here. */
async function arxivById(id: string): Promise<MetaCandidate[]> {
  const clean = id.replace(/^arXiv:/i, '').replace(/v\d+$/, '')
  // `clean` is both the query value and the `identifiers.arxiv` field of the
  // candidate patch, so a pasted id is not just a URL argument here.
  if (!isWithinLength(clean, MAX_CLOUD_ID_LENGTH)) return []
  let xml: string
  try {
    const r = await fetch(
      `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(clean)}`,
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS) }
    )
    if (!r.ok) return []
    // `meta:resolve` reaches this branch from a pasted arXiv id, so the
    // answer is an IPC-sized payload even though the lookup itself is a
    // single record. Every other network read in this module goes through
    // readBudget: AbortSignal.timeout bounds the clock, not the bytes.
    const body = await readBoundedResponseText(r)
    if (body === null) return []
    xml = body
  } catch {
    return []
  }
  // One record is asked for; stop scanning the (bounded) feed as soon as the
  // first entry has been cut rather than materialising every segment.
  const entry = xml.split('<entry>', 2)[1]
  if (!entry) return []
  // The single-record feed has no `acceptable()` title comparison, so the
  // free-text cap used by the Crossref and catalogue lanes is the only door
  // between an 8 MiB Atom body and both `MetaCandidate.title` and `patch`.
  const title = cloudText(decodeXml((entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim()))
  if (!title || /Error/i.test(title)) return []
  const published = entry.match(/<published>([^<]+)<\/published>/)?.[1]
  const authors = personNames(atomNames(entry))
  return [
    {
      from: 'arxiv',
      score: 1,
      title,
      patch: {
        title,
        authors,
        year: answerYear(published ? Number(published.slice(0, 4)) : undefined),
        type: 'working_paper',
        identifiers: { arxiv: clean }
      }
    }
  ]
}

/** Identifiers Mendeley accepts in `identifiers`.  The catalogue also hands
 *  back pui / sgr / scopus, which are real Mendeley fields, but POST rejects
 *  a body it does not recognise, so anything unknown is dropped here rather
 *  than costing the whole create. */
const IDENT_KEYS = ['doi', 'arxiv', 'pmid', 'isbn', 'issn']

function cleanIdentifiers(raw?: Record<string, string>): Record<string, string> | undefined {
  if (!raw) return undefined
  const out: Record<string, string> = {}
  for (const k of IDENT_KEYS) {
    // These five values are identifiers, not free text. Keep the id length
    // shape on the answer side too: `isCloudPatchAllowed` only bounds them
    // later, after they have crossed IPC and been shown in a candidate.
    if (isWithinLength(raw[k], MAX_CLOUD_ID_LENGTH) && raw[k]) out[k] = raw[k]
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Both sources for one DOI, merged.  Crossref wins wherever they disagree
 * because the catalogue sentence-cases titles — it turns "Deep Residual
 * Learning" into "Deep residual learning" — while Crossref keeps what the
 * publisher deposited.  The catalogue still contributes the type, already in
 * Mendeley's vocabulary, and the extra identifiers.
 */
async function resolveDoi(
  doi: string,
  bearer?: string
): Promise<MetaCandidate[]> {
  // The paste box admits a whole `MAX_SEARCH_QUERY` phrase, and the DOI test
  // above only looks at its prefix. Both the catalogue and the Crossref
  // single-work route put the rest into a URL, while the identifiers they
  // answer with are bounded by the much smaller id ceiling. Ask that same
  // shape before the two requests are opened.
  if (!cloudId(doi)) return []
  const [cat, cr] = await Promise.all([catalogByDoi(doi, bearer), crossrefByDoi(doi)])
  if (!cat.length) return cr ? [cr] : []
  const merged: Partial<Doc> = { ...cat[0].patch, ...(cr?.patch ?? {}) }
  const ident = cleanIdentifiers({
    ...(cat[0].patch.identifiers ?? {}),
    ...(cr?.patch.identifiers ?? {})
  })
  if (ident) merged.identifiers = ident
  else delete merged.identifiers
  return [
    {
      from: cr ? 'crossref-doi' : 'catalog',
      score: 1,
      title: (merged.title ?? cat[0].title) as string,
      patch: merged,
      ...(cr?.citationCount !== undefined ? { citationCount: cr.citationCount } : {})
    }
  ]
}

/**
 * Resolve something the user pasted: a DOI, an arXiv id, or a title.
 * arXiv ids never go through /catalog, whose arxiv parameter returns
 * unrelated records; anything else is treated as a title.
 */
export async function resolveIdentifier(
  value: string,
  bearer?: string
): Promise<MetaCandidate[]> {
  const v = value.trim()
  // `meta:resolve` already applies this ceiling at the IPC door; the two
  // title requests below are the only URL exits in this file without a
  // length or id-shape gate of their own.
  if (!v || !isWithinLength(v, MAX_SEARCH_QUERY)) return []
  if (/^10\.\d{4,9}\//.test(v) || /^https?:\/\/(dx\.)?doi\.org\//i.test(v)) {
    const doi = v.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    return resolveDoi(doi, bearer)
  }
  if (/^(arXiv:)?\d{4}\.\d{4,5}(v\d+)?$/i.test(v)) return arxivById(v)
  // Two independent services, one round trip: a slow arXiv feed no longer
  // delays the Crossref answer that would have been shown first anyway.
  const [cr, ax] = await Promise.all([crossrefByTitle(v), arxivByTitle(v)])
  return [...cr, ...ax]
}

/** Everything worth trying for one document, best first. */
export async function lookup(doc: Doc): Promise<Candidate[]> {
  // The cached record can carry the DOI as a doi.org URL or a `doi: ` string,
  // and the single-work route wants a bare DOI. One rule with the details
  // pane's source links, so a paper whose identifier is a link still gets
  // its own Crossref answer instead of a 404 on the encoded URL.
  const doi = documentDoi(doc)?.id ?? doc.identifiers?.doi ?? doc.doi
  // `doc.title` comes from library.json and is the one field of this answer
  // that goes into two query URLs (`encodeURIComponent`) and into `norm()`.
  // The same title is already clamped to MAX_LOOKUP_KEY_FIELD when used as a
  // cache key, and every typed search query is bounded by MAX_SEARCH_QUERY.
  // A hand-edited row with a megabyte title would otherwise build a megabyte
  // Crossref URL and an unbounded arXiv Atom query on the main thread.
  const title = isWithinLength(doc.title, MAX_SEARCH_QUERY) ? doc.title : ''
  // The three sources do not depend on each other. They used to be awaited
  // one after another, so opening the details pane of a paper with a DOI
  // paid the sum of three network latencies before the first candidate
  // appeared. The order below is put back before dedupe and scoring, so the
  // answer for any given paper is byte for byte what it was.
  const [byDoi, fromCrossref, fromArxiv] = await Promise.all([
    doi ? crossrefByDoi(doi) : Promise.resolve(null),
    title ? crossrefByTitle(title, doc.year) : Promise.resolve([]),
    title ? arxivByTitle(title) : Promise.resolve([])
  ])
  const out: Candidate[] = []
  if (byDoi) out.push(byDoi)
  out.push(...fromCrossref, ...fromArxiv)
  // dedupe on the title we would end up writing
  const seen = new Set<string>()
  return out
    .filter((c) => {
      const k = norm(c.title)
      if (!k || seen.has(k)) return false
      seen.add(k)
      return true
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
}
