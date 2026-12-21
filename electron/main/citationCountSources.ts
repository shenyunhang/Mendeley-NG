import { CLOUD_REQUEST_TIMEOUT_MS } from '../../src/lib/timing'
import { MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'
import type { CitationCountEntry, CitationCountSource } from '../../shared/types'

/**
 * The two inbound-citation-count services that answer an anonymous request.
 *
 * Crossref already answers during `meta:lookup`, so its count arrives with
 * the DOI-matched candidate and never costs a second request. OpenAlex and
 * Semantic Scholar both expose a DOI singleton that needs no account, API
 * key or OAuth token; neither is a Crossref mirror, so their numbers are
 * stored and shown under their own names.
 *
 * Google Scholar is deliberately absent: it has no official API and its
 * robots.txt disallows /scholar. Third-party SERP proxies need registration
 * and payment, which is not an anonymous method.
 *
 * Semantic Scholar asks callers to identify their application and to credit
 * the source; OpenAlex asks for the same courtesy in its "polite pool". A
 * stable User-Agent with the project URL does that without an account.
 */
const SOURCE_UA = 'Mendeley-NG/0.1 (https://github.com/shenyunhang/Mendeley-NG)'

/** A DOI is a path segment in both URLs, not a query string. Refusing odd
 *  characters keeps a malformed cached identifier from turning into a
 *  different request, and the length cap keeps it out of an unbounded URL. */
export function isCitationLookupDoi(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 && value.length <= MAX_CLOUD_ID_LENGTH &&
    /^10\.\d{4,9}\/[^\s?#"'\\]+$/i.test(value)
  )
}

/** A finite, non-negative count. Anything else is "no answer", not zero:
 *  a broken field must not look like an uncited paper. */
function countOf(x: unknown): number | undefined {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined
}

async function getJson(url: string): Promise<unknown | null> {
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': SOURCE_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)
    })
    // 404 (DOI not in this corpus), 429 (anonymous shared limit) and any
    // other refusal are all "this source did not answer", never a zero.
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

async function openAlexCount(
  doi: string,
  fetchedAt: string
): Promise<CitationCountEntry | null> {
  const j = (await getJson(
    `https://api.openalex.org/works/doi:${doi}?select=doi,cited_by_count`
  )) as { cited_by_count?: unknown } | null
  const count = countOf(j?.cited_by_count)
  return count === undefined
    ? null
    : { count, source: 'openalex', doi, fetchedAt }
}

async function semanticScholarCount(
  doi: string,
  fetchedAt: string
): Promise<CitationCountEntry | null> {
  const j = (await getJson(
    `https://api.semanticscholar.org/graph/v1/paper/DOI:${doi}?fields=citationCount`
  )) as { citationCount?: unknown } | null
  const count = countOf(j?.citationCount)
  return count === undefined
    ? null
    : { count, source: 'semantic-scholar', doi, fetchedAt }
}

/**
 * Ask the anonymous services at once. A slow or rate-limited one only costs
 * its own timeout, and a missing answer simply leaves that slot untouched in
 * the local table. `fetchedAt` comes from the caller so every answer from one
 * lookup shares a single moment. A full-library refresh passes only the
 * slots that have not answered yet; one paper's lookup asks for both.
 */
export async function fetchAnonymousCitationCounts(
  doi: string,
  fetchedAt: string,
  sources: readonly CitationCountSource[] = ['openalex', 'semantic-scholar']
): Promise<CitationCountEntry[]> {
  if (!isCitationLookupDoi(doi)) return []
  const requests: Promise<CitationCountEntry | null>[] = []
  if (sources.includes('openalex')) requests.push(openAlexCount(doi, fetchedAt))
  if (sources.includes('semantic-scholar')) requests.push(semanticScholarCount(doi, fetchedAt))
  const answers = await Promise.all(requests)
  return answers.filter((e): e is CitationCountEntry => e !== null)
}
