import type { Doc, MetaCandidate } from '../../shared/types'
import { acceptable, norm, ratio } from '../../shared/text'
import { UA } from '../../shared/userAgent'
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

/** A finite, non-negative count. Anything else is "no answer", not zero: a
 *  paper with a broken field must not look like an uncited paper. */
function citationCountOf(it: CrItem): number | undefined {
  const n = it['is-referenced-by-count']
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined
}

function fromCrossref(it: CrItem): Partial<Doc> {
  const year = it.issued?.['date-parts']?.[0]?.[0]
  const authors = (it.author ?? [])
    .map((a) => {
      if (a.family || a.given) return { first_name: a.given ?? '', last_name: a.family ?? '' }
      // organisations come through as a single "name"
      return splitPersonName(a.name ?? '')
    })
    .filter((a) => a.last_name)
  const type = it.type ? CROSSREF_TYPE[it.type] : undefined
  return {
    ...(it.title?.[0] ? { title: it.title[0] } : {}),
    ...(authors.length ? { authors } : {}),
    ...(year ? { year } : {}),
    ...(it['container-title']?.[0] ? { source: it['container-title'][0] } : {}),
    ...(it.publisher ? { publisher: it.publisher } : {}),
    ...(it.volume ? { volume: it.volume } : {}),
    ...(it.issue ? { issue: it.issue } : {}),
    ...(it.page ? { pages: it.page } : {}),
    ...(it.URL ? { url: it.URL } : {}),
    ...(it.DOI ? { identifiers: { doi: it.DOI } } : {}),
    ...(type ? { type } : {})
  }
}

/** Crossref asks callers to identify themselves; without it we share the
 *  anonymous pool and get 429s during any burst of lookups. */
const CR_UA = 'Mendeley-NG/0.1 (https://github.com/shenyunhang/Mendeley-NG)'

async function getJson(
  url: string,
  bearer?: string
): Promise<unknown | null> {
  try {
    const headers: Record<string, string> = {
      'User-Agent': CR_UA,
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
  for (const it of (j?.message?.items ?? []).slice(0, MAX_CROSSREF_ITEMS)) {
    const t = it.title?.[0] ?? ''
    if (!acceptable(title, t)) continue
    // a near-identical title from the wrong decade is a different paper: a
    // survey or a follow-up sharing the name.  Only trust the year when we
    // already have one and the candidate has one too.
    const y = it.issued?.['date-parts']?.[0]?.[0]
    if (year && y && Math.abs(y - year) > 1) continue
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
    const t = decodeXml((e.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim())
    if (!acceptable(title, t)) continue
    // The Atom feed still answers with an http id even when queried over
    // https, so both spellings must resolve to the same arXiv identifier.
    const id = e.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/)?.[1]
    const published = e.match(/<published>([^<]+)<\/published>/)?.[1]
    const authors = personNames(
      [...e.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1])
    )
    out.push({
      from: 'arxiv',
      score: ratio(title, t),
      title: t,
      patch: {
        title: t,
        authors,
        year: published ? Number(published.slice(0, 4)) : undefined,
        ...(id ? { identifiers: { arxiv: id.replace(/v\d+$/, '') } } : {})
      }
    })
  }
  return out.sort((a, b) => b.score - a.score)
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
 *  The endpoint refuses anonymous callers, so it needs a bearer token. */
async function catalogByDoi(
  doi: string,
  bearer?: string
): Promise<MetaCandidate[]> {
  if (!bearer) return []
  const j = (await getJson(
    `https://api.mendeley.com/catalog?doi=${encodeURIComponent(doi)}&limit=3`,
    bearer
  )) as CatalogItem[] | null
  const out: MetaCandidate[] = []
  // `resolveDoi` only reads cat[0], and `lookup()` caps the merged result at
  // 8, so anything past a small multiple of `limit` is pure main-process
  // allocation before being dropped. Refuse-by-window, not truncate-the-
  // answer: the first records are the endpoint's own ordering.
  for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS)) {
    if (!it.title) continue
    out.push({
      from: 'catalog',
      score: 1,
      title: it.title,
      patch: {
        title: it.title,
        ...(it.authors?.length
          ? {
              authors: it.authors.map((a) => ({
                first_name: a.first_name ?? '',
                last_name: a.last_name ?? ''
              }))
            }
          : {}),
        ...(it.year ? { year: it.year } : {}),
        ...(it.source ? { source: it.source } : {}),
        ...(it.type && CATALOG_TYPE.has(it.type) ? { type: it.type } : {}),
        ...(it.identifiers ? { identifiers: it.identifiers } : {}),
        ...(it.link ? { url: it.link } : {})
      }
    })
  }
  return out
}

/** Fetch one arXiv record by id.  The Atom feed is per-entry, so the title
 *  match that `arxivByTitle` needs is not applied here. */
async function arxivById(id: string): Promise<MetaCandidate[]> {
  const clean = id.replace(/^arXiv:/i, '').replace(/v\d+$/, '')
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
  const title = decodeXml((entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim())
  if (!title || /Error/i.test(title)) return []
  const published = entry.match(/<published>([^<]+)<\/published>/)?.[1]
  const authors = personNames(
    [...entry.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1])
  )
  return [
    {
      from: 'arxiv',
      score: 1,
      title,
      patch: {
        title,
        authors,
        year: published ? Number(published.slice(0, 4)) : undefined,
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
  for (const k of IDENT_KEYS) if (raw[k]) out[k] = raw[k]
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
  if (!v) return []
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
  // The three sources do not depend on each other. They used to be awaited
  // one after another, so opening the details pane of a paper with a DOI
  // paid the sum of three network latencies before the first candidate
  // appeared. The order below is put back before dedupe and scoring, so the
  // answer for any given paper is byte for byte what it was.
  const [byDoi, fromCrossref, fromArxiv] = await Promise.all([
    doi ? crossrefByDoi(doi) : Promise.resolve(null),
    doc.title ? crossrefByTitle(doc.title, doc.year) : Promise.resolve([]),
    doc.title ? arxivByTitle(doc.title) : Promise.resolve([])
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
