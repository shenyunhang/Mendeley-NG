import fsp from 'node:fs/promises'
import path from 'node:path'
import { SKIP_JSON_WRITE, queueJsonTransform } from '../../shared/jsonWriteQueue'
import { mergeCitationCountRow } from '../../shared/citationCountsRow'
import { isCloudIdAllowed, MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'
import {
  CITATION_COUNT_SOURCES,
  type CitationCountEntry,
  type CitationCountSource,
  type CitationCountsForDocument,
  type CitationCountsTable
} from '../../shared/types'
import { dataDir } from './store'

/**
 * The local table of inbound citation counts, keyed by document id and then
 * by source. The three anonymous answers measure different things, so they
 * are never merged into one number: Crossref counts deposited references,
 * OpenAlex counts its own citation graph, and Semantic Scholar counts its
 * own corpus. A missing source means "not answered", not zero citations.
 *
 * A changing number supplied by a third party cannot live on `Doc`: a full
 * sync replaces every cached row with Mendeley's answer, and a metadata
 * candidate is applied through `doc:patch`, whose body goes to the cloud.
 * So the counts sit in their own JSON table next to library.json, carrying
 * the DOI and the moment they were read. Nothing here is ever sent to
 * Mendeley, and nothing here needs the network to display.
 */

interface CitationCountsCache {
  version: 2
  entries: CitationCountsTable
}

const cacheFile = () => path.join(dataDir(), 'citationCounts.json')
const emptyCache = (): CitationCountsCache => ({ version: 2, entries: {} })

/** Each slot has to agree with the source named inside the entry; a row that
 *  says `openalex` under the `crossref` key would mislabel the number. */
function isEntryFor(x: unknown, source: CitationCountSource): x is CitationCountEntry {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const e = x as Partial<CitationCountEntry>
  return (
    typeof e.count === 'number' && Number.isFinite(e.count) && e.count >= 0 &&
    e.source === source &&
    typeof e.doi === 'string' && e.doi.length > 0 && e.doi.length <= MAX_CLOUD_ID_LENGTH &&
    typeof e.fetchedAt === 'string' && !Number.isNaN(Date.parse(e.fetchedAt))
  )
}

function sourceEntries(x: unknown): CitationCountsForDocument {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {}
  const out: CitationCountsForDocument = {}
  for (const source of CITATION_COUNT_SOURCES) {
    const e = (x as Record<string, unknown>)[source]
    if (isEntryFor(e, source)) out[source] = e
  }
  return out
}

/** A broken, half-written or unknown-version cache is treated as empty, never
 *  partly trusted: one bad entry must not poison the whole table. Version 1
 *  held one Crossref entry per document; it becomes that document's
 *  `crossref` slot so an existing table keeps showing the same number. */
function parseCache(raw: string): CitationCountsCache {
  try {
    const x = JSON.parse(raw) as unknown
    if (!x || typeof x !== 'object' || Array.isArray(x)) return emptyCache()
    const c = x as { version?: unknown; entries?: unknown }
    if ((c.version !== 1 && c.version !== 2) ||
        !c.entries || typeof c.entries !== 'object' || Array.isArray(c.entries)) {
      return emptyCache()
    }
    const entries: CitationCountsTable = {}
    for (const [id, row] of Object.entries(c.entries)) {
      if (!isCloudIdAllowed(id)) continue
      const group = c.version === 1 ? { crossref: row } : row
      const sources = sourceEntries(group)
      if (Object.keys(sources).length) entries[id] = sources
    }
    return { version: 2, entries }
  } catch {
    return emptyCache()
  }
}

async function readCache(): Promise<CitationCountsCache> {
  try {
    return parseCache(await fsp.readFile(cacheFile(), 'utf-8'))
  } catch {
    return emptyCache()
  }
}

/** What the renderer draws the column and the details pane from. */
export async function loadCitationCounts(): Promise<CitationCountsTable> {
  return (await readCache()).entries
}

/**
 * Record every answer one lookup produced, in one queued write. The
 * read-modify-write runs at the head of the destination's write queue, so
 * concurrent lookups cannot erase each other's rows, and a failed write
 * rejects for the caller without stranding later writes. Returning the
 * accepted entries lets the caller push exactly those to the renderer.
 */
export async function recordCitationCounts(
  docId: string,
  entries: readonly CitationCountEntry[]
): Promise<CitationCountEntry[]> {
  if (!isCloudIdAllowed(docId)) return []
  const accepted = new Map<CitationCountSource, CitationCountEntry>()
  for (const e of entries) {
    if (CITATION_COUNT_SOURCES.includes(e?.source) && isEntryFor(e, e.source)) {
      accepted.set(e.source, e)
    }
  }
  if (!accepted.size) return []
  await queueJsonTransform(cacheFile(), async () => {
    const c = await readCache()
    const row = c.entries[docId] ?? {}
    // A repeated lookup of the same DOI during a refresh must not rewrite
    // the whole table for an answer that was already on disk.
    const changed = mergeCitationCountRow(row, accepted)
    c.entries[docId] = row
    return changed ? c : SKIP_JSON_WRITE
  })
  return [...accepted.values()]
}
