import fsp from 'node:fs/promises'
import path from 'node:path'
import { SKIP_JSON_WRITE, queueJsonTransform } from '../../shared/jsonWriteQueue'
import { changedCitationSlots } from '../../shared/citationCountsRow'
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

/** Validate and fold one paper's answers into a per-document map. A source
 *  that answers twice in the same batch keeps the later answer, as two
 *  separate `recordCitationCounts` calls on the same document would. */
function acceptedRows(
  rows: readonly { docId: string; entries: readonly CitationCountEntry[] }[]
): Map<string, Map<CitationCountSource, CitationCountEntry>> {
  const accepted = new Map<string, Map<CitationCountSource, CitationCountEntry>>()
  for (const row of rows) {
    if (!isCloudIdAllowed(row.docId)) continue
    let slots = accepted.get(row.docId)
    if (!slots) {
      slots = new Map()
      accepted.set(row.docId, slots)
    }
    for (const e of row.entries) {
      if (CITATION_COUNT_SOURCES.includes(e?.source) && isEntryFor(e, e.source)) {
        slots.set(e.source, e)
      }
    }
    if (!slots.size) accepted.delete(row.docId)
  }
  return accepted
}

/**
 * Record a whole batch of lookups in one queued write. The read-modify-write
 * runs at the head of the destination's write queue, so a details-pane
 * lookup cannot erase a refresh's rows, and a failed write rejects for the
 * caller without stranding later writes. One `readCache`, one `stringify` and
 * one rename serve every row in the batch; a batch whose answers were all
 * already on disk answers `SKIP_JSON_WRITE`.
 *
 * The returned map holds only the slots the queue head actually changed, in
 * the arrival order of the rows. A repeated lookup of the same DOI during a
 * refresh is no longer counted as freshly recorded, pushed across the process
 * boundary or merged again in the renderer; the single-paper channel keeps
 * its shape for the answers that really are new.
 */
export async function recordCitationCountsBatch(
  rows: readonly { docId: string; entries: readonly CitationCountEntry[] }[]
): Promise<Map<string, CitationCountEntry[]>> {
  const accepted = acceptedRows(rows)
  if (!accepted.size) return new Map()
  // Filled at the head of the queue, where the on-disk answer is known. A
  // caller outside the queue has no business guessing which slots were news.
  const recorded = new Map<string, CitationCountEntry[]>()
  await queueJsonTransform(cacheFile(), async () => {
    const c = await readCache()
    let changed = false
    for (const [docId, slots] of accepted) {
      const row = c.entries[docId] ?? {}
      // One per-slot comparison decides the write, the push and the count.
      const news = changedCitationSlots(row, slots)
      if (news.length) {
        recorded.set(docId, news)
        changed = true
      }
      c.entries[docId] = row
    }
    return changed ? c : SKIP_JSON_WRITE
  })
  return recorded
}

/** One lookup, one queued write. The shape and answer of the single-paper
 *  channel stay the same; it now shares the batch's merge and validation. */
export async function recordCitationCounts(
  docId: string,
  entries: readonly CitationCountEntry[]
): Promise<CitationCountEntry[]> {
  const accepted = await recordCitationCountsBatch([{ docId, entries }])
  return accepted.get(docId) ?? []
}
