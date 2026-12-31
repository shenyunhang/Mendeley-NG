import fsp from 'node:fs/promises'
import path from 'node:path'
import { SKIP_JSON_WRITE, queueJsonTransform } from '../../shared/jsonWriteQueue'
import { changedCitationSlots, isCitationCount } from '../../shared/citationCountsRow'
import { isCloudIdAllowed, isWithinLength, MAX_CLOUD_ID_LENGTH } from '../../shared/ipcInputCaps'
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

/** A real table is a few thousand documents with three short slots each.
 *  Both numbers bound the read before `JSON.parse`: a broken or hostile file
 *  must not turn a queued write into an unbounded main-thread parse and
 *  stringify. 16 MiB leaves an order of magnitude over a full 20,000-row
 *  table; the row ceiling matches the annotation table's own cap. */
export const MAX_CITATION_COUNTS_BYTES = 16 * 1024 * 1024
export const MAX_CITATION_COUNTS_DOCS = 20_000
/** The refresh drains 24 rows at a time; 1024 is well above any real batch
 *  and 32 entries per row well above the three sources that exist. */
export const MAX_CITATION_COUNTS_BATCH = 1024
export const MAX_CITATION_COUNTS_ENTRIES = 32

/** `readCacheForUpdate` refuses a file above the ceiling and answers null,
 *  which makes every later write fail at the chain head ("暂时读不出来").
 *  Writing past that same ceiling used to be permanent: one legal large
 *  batch renamed a cache the next read could no longer trust. `checkText`
 *  sees the exact text about to be renamed, at the chain head, before IO. */
function assertCitationCountsBytes(text: string): void {
  if (Buffer.byteLength(text, 'utf-8') > MAX_CITATION_COUNTS_BYTES) {
    throw new Error('citationCounts.json 超出读取大小上限，本次被引次数未写入。')
  }
}

/** Each slot has to agree with the source named inside the entry; a row that
 *  says `openalex` under the `crossref` key would mislabel the number. */
function isEntryFor(x: unknown, source: CitationCountSource): x is CitationCountEntry {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false
  const e = x as Partial<CitationCountEntry>
  return (
    isCitationCount(e.count) &&
    e.source === source &&
    typeof e.doi === 'string' && e.doi.length > 0 && e.doi.length <= MAX_CLOUD_ID_LENGTH &&
    // The DOI beside it already has a length domain. An ISO timestamp is 24
    // characters; without the same door the 16 MiB cache can hold one string
    // as large as the whole file, which is then written back and shipped in
    // the citationCounts IPC answer.
    typeof e.fetchedAt === 'string' && isWithinLength(e.fetchedAt, MAX_CLOUD_ID_LENGTH) &&
    !Number.isNaN(Date.parse(e.fetchedAt))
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
    // Walk keys with a counter instead of `Object.entries(...).slice(...)`:
    // a legal 16 MB file can hold hundreds of thousands of tiny keys, and
    // materialising every [id, row] pair first allocated the whole array on
    // the main thread just to throw most of it away.
    let seen = 0
    for (const id of Object.keys(c.entries)) {
      if (++seen > MAX_CITATION_COUNTS_DOCS) break
      if (!isCloudIdAllowed(id)) continue
      const row = (c.entries as Record<string, unknown>)[id]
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
    const buf = await fsp.readFile(cacheFile())
    if (buf.byteLength > MAX_CITATION_COUNTS_BYTES) return emptyCache()
    return parseCache(buf.toString('utf-8'))
  } catch {
    return emptyCache()
  }
}

/** `loadCitationCounts` may show an empty column while the file is locked by
 *  a backup or the antivirus; the read-modify-write below may not use that
 *  answer as its baseline. One EBUSY or one file over the size ceiling used
 *  to make the next single-paper lookup rename a whole table down to the one
 *  row that happened to arrive, with no recovery path. Only ENOENT is a
 *  genuinely empty table to create; a broken *parse* stays the existing
 *  recovery, since that file is already unusable. */
function missingFile(e: unknown): boolean {
  return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

async function readCacheForUpdate(): Promise<CitationCountsCache | null> {
  let buf: Buffer
  try {
    buf = await fsp.readFile(cacheFile())
  } catch (e) {
    return missingFile(e) ? emptyCache() : null
  }
  if (buf.byteLength > MAX_CITATION_COUNTS_BYTES) return null
  return parseCache(buf.toString('utf-8'))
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
  // `rows` crosses the module boundary from the refresh's write batch and from
  // the `recordCitationCounts` IPC handler. Both are typed but neither parses
  // the value, and `.slice` on an object answers a TypeError *outside* the
  // queued transform's rejection arm. An unusable batch is empty, not failed.
  if (!Array.isArray(rows)) return accepted
  for (const row of rows.slice(0, MAX_CITATION_COUNTS_BATCH)) {
    if (!row || !isCloudIdAllowed(row.docId)) continue
    if (!Array.isArray(row.entries)) continue
    let slots = accepted.get(row.docId)
    if (!slots) {
      slots = new Map()
      accepted.set(row.docId, slots)
    }
    for (const e of row.entries.slice(0, MAX_CITATION_COUNTS_ENTRIES)) {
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
    const c = await readCacheForUpdate()
    // Rejecting here leaves the on-disk table untouched and lets the caller's
    // own answer handling name the failure; the queue still frees its slot.
    if (!c) throw new Error('citationCounts.json 暂时读不出来，本次被引次数未写入。')
    let changed = false
    // The read door admits at most MAX_CITATION_COUNTS_DOCS rows, and an
    // over-budget file makes readCacheForUpdate refuse every later write.
    // Writing past that same ceiling used to be permanent: the next parse
    // silently dropped the newest rows and then all lookups failed to save.
    // Count once here rather than asking Object.keys on every accepted id.
    let docs = Object.keys(c.entries).length
    for (const [docId, slots] of accepted) {
      const known = Object.hasOwn(c.entries, docId)
      if (!known && docs >= MAX_CITATION_COUNTS_DOCS) continue
      const row = c.entries[docId] ?? {}
      // One per-slot comparison decides the write, the push and the count.
      const news = changedCitationSlots(row, slots)
      if (news.length) {
        recorded.set(docId, news)
        changed = true
      }
      c.entries[docId] = row
      if (!known) docs++
    }
    return changed ? c : SKIP_JSON_WRITE
  }, undefined, undefined, assertCitationCountsBytes)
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
