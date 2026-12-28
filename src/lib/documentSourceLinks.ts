import type { Doc } from '../../shared/types'
import { isSafeExternalUrl } from '../../shared/externalUrl'
import { MAX_CLOUD_BODY_ARRAY, MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'

/** One row of library.json can carry a hand-edited `websites` array, and the
 *  details pane draws every entry as its own link. The array ceiling the cloud
 *  bodies already use is the same allocation bound here: a pane with a
 *  thousand source links is already past anything a reader can scan, and
 *  `documentDoi` walks this list just to find its first DOI. [推断] */
const MAX_SOURCE_LINKS = MAX_CLOUD_BODY_ARRAY
/** Leave room for `url`, the two DOI fields and the two arXiv fields, so a
 *  saturated `websites` array cannot hide the identifier `documentDoi` looks
 *  for at the end of the same list. */
const MAX_WEBSITE_LINKS = MAX_SOURCE_LINKS - 6

/**
 * Where a paper can actually be opened.
 *
 * Mendeley keeps the links it collected when the paper was imported in
 * `websites`. The editable `url` is a different field, and it is empty for
 * most papers imported from arXiv, so a details pane that draws only `url`
 * shows an empty link box on a paper whose source is one click away.
 *
 * Every field is drawn as its own link. Two fields that happen to resolve to
 * the same address are still two entries, each labelled with the field's own
 * name. Nothing is written back: typing into the editable field and pressing
 * save patches `url`, while this list keeps showing the saved record until
 * that save succeeds.
 */
export type DocumentSourceLinkOrigin = 'url' | 'websites' | 'doi' | 'arxiv'

interface DocumentSourceLink {
  url: string
  /** The field's own name, or its indexed path for an entry of `websites`. */
  label: string
  origin: DocumentSourceLinkOrigin
}

/** DOIs arrive as bare ids, `doi:` strings and full resolver URLs. */
const doiId = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '')
    .trim()

/** arXiv ids arrive bare, prefixed with `arXiv:`, or inside abs/pdf URLs. */
const arxivId = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)/i, '')
    .trim()

/**
 * One entry per field, in catalogue order: `url`, every `websites` entry, the
 * DOI in `identifiers`, a legacy top-level DOI, the arXiv id in `identifiers`,
 * and a legacy top-level arXiv id. The label is the name of the field that
 * produced it, so two entries with the same address remain distinguishable.
 * Same-address entries are kept rather than collapsed into one. Only the
 * scheme is checked: `file:`, `javascript:` and every other non-http(s)
 * address must never reach the OS shell.
 */
export function documentSourceLinks(doc: Doc): DocumentSourceLink[] {
  const out: DocumentSourceLink[] = []
  const add = (raw: unknown, origin: DocumentSourceLinkOrigin, label: string) => {
    if (out.length >= MAX_SOURCE_LINKS) return
    if (typeof raw !== 'string') return
    // Bound before the first copy, as the protocol handler does for its
    // pathname: `trim()` on an unbounded field allocates it again.
    if (raw.length > MAX_EXTERNAL_URL_LENGTH) return
    const url = raw.trim()
    if (!url || !isSafeExternalUrl(url)) return
    out.push({ url, label, origin })
  }

  add(doc.url, 'url', 'url')
  const websites = doc.websites ?? []
  const websiteRoom = Math.min(websites.length, MAX_WEBSITE_LINKS)
  for (let i = 0; i < websiteRoom; i++) {
    add(websites[i], 'websites', `websites[${i}]`)
  }

  const identifierDoi = doc.identifiers?.doi
  if (identifierDoi) {
    const id = doiId(identifierDoi)
    if (id) add('https://doi.org/' + id, 'doi', 'identifiers.doi')
  }
  if (doc.doi) {
    const id = doiId(doc.doi)
    if (id) add('https://doi.org/' + id, 'doi', 'doi')
  }

  const identifierArxiv = doc.identifiers?.arxiv
  if (identifierArxiv) {
    const id = arxivId(identifierArxiv)
    if (id) add('https://arxiv.org/abs/' + id, 'arxiv', 'identifiers.arxiv')
  }
  if (doc.arxiv) {
    const id = arxivId(doc.arxiv)
    if (id) add('https://arxiv.org/abs/' + id, 'arxiv', 'arxiv')
  }

  return out
}

/**
 * The one identifier worth putting on a right-click menu.
 *
 * Sending a DOI to a colleague, or opening the publisher's page, is a daily
 * action in a reference manager. The details pane already shows the resolver
 * link but only after a tab switch and a scroll to 链接; the row menu already
 * groups copy commands, so that is where the shortest path belongs. The bare
 * id is what people paste into a message or a citation box, and the URL is
 * what the OS shell is allowed to open.
 */
/**
 * What a link *means* to a reader, as a dictionary key.
 *
 * `label` is deliberately the JSON field path: two fields that resolve to
 * the same address must stay distinguishable. Showing `websites[0]` or
 * `identifiers.arxiv` as the visible tag was a developer's map of the file,
 * so the field path moves to the tooltip and the tag names the kind.
 */
export function sourceLinkKind(origin: DocumentSourceLinkOrigin): string {
  switch (origin) {
    case 'url': return '链接'
    case 'websites': return '网页'
    case 'doi': return 'DOI'
    default: return 'arXiv'
  }
}

export function documentDoi(doc: Doc): { id: string; url: string } | null {
  const link = documentSourceLinks(doc).find((l) => l.origin === 'doi')
  if (!link) return null
  const id = link.url.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
  return id ? { id, url: link.url } : null
}
