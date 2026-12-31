import { clampToRange } from '../../shared/clamp'
import { ipcErrorText } from '../../shared/errorAnswer'
import { MAX_READING_PAGE } from '../../shared/readingPage'
import {
  boundedUtf8,
  MAX_CORPUS_BYTES,
  MAX_FULLTEXT_META_BYTES,
  MAX_FULLTEXT_META_ENTRIES,
  pdfTextRunsAllowed
} from '../../shared/readBudget'
import { isImportPdfSizeAllowed, isWithinLength, MAX_SEARCH_QUERY } from '../../shared/ipcInputCaps'
import { boundedSkipSampleName, makeSkipSample, recordSkipSample, resetSkipSample } from '../../shared/skipSample'
import {
  extendSortedEntryCache,
  makeSortedEntryCache,
  type SortedEntryCache
} from '../../shared/entryOrder'
import {
  corpusReadIsCurrent,
  invalidateCorpusGeneration,
  makeCorpusGeneration
} from '../../shared/corpusGeneration'
import { CORPUS_IDLE_MS, createCorpusIdle } from '../../shared/corpusIdle'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { app } from 'electron'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfFontOptions } from './pdfFonts'
import { DEFAULT_FT_PAGES, type Doc, type FtHit, type FtStatus } from '../../shared/types'
import { clampFullTextPages, isFullTextAllPages } from '../../shared/fullTextPages'
import {
  MAX_NEAR_WORDS,
  SHORT_WORD_LENGTH,
  fullTextQueryWords,
  spanBounds,
  wordBoundaryMatch
} from '../../src/lib/searchMatch'
import { nearSpansInWindows } from '../../src/lib/nearWindowRules'
import { docsWithAllWords, type WordOccurrence } from '../../shared/wordCoverage'
import { pageTextCharsAllowed, pageTextFromRuns } from '../../src/lib/pdfTextRuns'
import { parallelInOrder } from '../../src/lib/parallelInOrder'
import { atomicWriteJson } from '../../shared/atomicJson'
import { queueJsonWrite } from '../../shared/jsonWriteQueue'
import { queueAtCeiling } from '../../shared/workQueueCeiling'
import { progressAllowed, snippetAroundWithOffset } from '../../shared/indexedFileRules'
import { pickIndexBatch } from '../../shared/indexBatchRules'
import {
  docAt,
  endOf,
  isFullTextMetaShape,
  isReaderFailure,
  pageOf,
  type FullTextMeta as Meta
} from '../../shared/fulltextRules'
/** One lane is the floor; four is the ceiling even on a many-core box. */
const MIN_INDEX_LANES = 1
const MAX_INDEX_LANES = 4
/** Pages of one PDF asked for at once. pdf.js answers getPage over its worker,
 *  so a 78-page paper used to pay 78 serial round trips while the other lanes
 *  waited for their own documents. Four keeps the worker busy without holding
 *  a library's worth of page objects in memory. */
const EXTRACT_PAGE_LANES = 4

/**
 * pdf.js loads its worker with a runtime `import()` relative to the module that
 * asks for it.  Once everything is bundled into out/main/index.js that resolves
 * to `out/main/pdf.worker.mjs`, which does not exist unless the build puts it
 * there — `scripts/copy-worker.mjs` does.  Without this every document fails
 * with "Setting up fake worker failed", which looks like a library-wide
 * problem rather than a missing file.
 */
function workerSrc(): string {
  const candidates = [
    path.join(__dirname, 'pdf.worker.mjs'),
    path.join(app.getAppPath(), 'out', 'main', 'pdf.worker.mjs'),
    path.join(app.getAppPath(), 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs')
  ]
  for (const c of candidates) {
    let found = ''
    try {
      if (fs.existsSync(c)) found = c
    } catch {
      /* app.getAppPath throws before the app is ready */
    }
    if (!found) continue
    // In the packaged app the worker sits inside app.asar, and a runtime
    // import() out of an archive is not something to rely on.  A real file
    // next to it is, so copy it once into the temp directory.
    if (!found.includes('.asar')) return pathToFileURL(found).href
    try {
      const out = path.join(app.getPath('temp'), 'mendeley-ng-pdf.worker.mjs')
      fs.copyFileSync(found, out)
      return pathToFileURL(out).href
    } catch {
      return pathToFileURL(found).href
    }
  }
  return ''
}

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc()

/**
 * Full-text search over the local PDFs.
 *
 * The shape of this is dictated by one measurement: the library has 5245
 * local PDFs, and pulling every page of every one of them yields about
 * 293 MB of text. A scan of that with `indexOf` is still tens of milliseconds,
 * so the text is kept in one flat file and the index is only an offset table;
 * an inverted index over this corpus would be larger than the text it
 * describes. Reading a whole PDF costs about 130 ms against 39 ms for its
 * first three pages, so a build takes minutes either way.
 *
 * Whole documents are the default. A budget of leading pages -- 3 of them
 * take about 60 MB -- is an opt-in way to keep the index small, but it makes
 * a search miss the body of a paper, which is the one thing a full-text
 * search must not do silently. A limited budget is stated in the UI; the
 * all-pages default is not a limit and needs no such caveat.
 */

/**
 * How much of each PDF to index. It used to be a constant of three pages,
 * which quietly decided for the user how much of each paper is searchable.
 * It is a setting now: a positive number of leading pages, or the shared
 * all-pages sentinel. Changing it drops the index, because one built with a
 * different budget does not describe the same thing as the one about to be
 * searched.
 *
 * The starting value and the clamp both come from `shared/`, so this half
 * cannot quietly answer a config value differently from the Settings panel.
 */
let pages = DEFAULT_FT_PAGES

export const fullTextPages = () => pages

export function setFullTextPages(n: number): boolean {
  const next = clampFullTextPages(n)
  if (next === pages) return false
  pages = next
  invalidateCorpus()
  // A build owns the offset table it started with.  Setting the module-level
  // `meta` to null here would detach that object: the build would keep
  // appending text to the file and to its own table while every saveMeta()
  // looked at null, so a six-minute run ended with megabytes on disk and an
  // index that said it had never been built.  Remember the change instead and
  // apply it once the run has written its last table.
  if (busy) {
    deferred.budget = true
    return true
  }
  replaceMeta(null)
  return true
}

/** How much context to show either side of a hit. */
const SNIPPET_BEFORE = 60
const SNIPPET_AFTER = 140
/** A build tells the window about progress about three times a second. */
const FULL_TEXT_PROGRESS_MIN_MS = 300
/**
 * The offset table is a couple of megabytes. It used to be rewritten every
 * 32 papers, so a full build over 5,472 PDFs paid 171 synchronous
 * stringify + write + rename rounds — and a fast re-run over cached papers
 * paid all of them in a few milliseconds. The table still reaches disk
 * regularly, but by elapsed time like the reference index does, and once
 * more in the run's finally.
 */
const FULL_TEXT_CHECKPOINT_MIN_MS = 2000

/** Stop after this many hits; nobody scrolls past it. */
const MAX_HITS = 300
/** A MAX_SEARCH_QUERY-character query splits into hundreds of coverage
 *  words. Each long word walks the whole corpus and each short word walks
 *  every candidate document, so the coverage pass gets the same word
 *  ceiling the near pass already has and a bounded occurrence table.
 *  The exact phrase answer above is untouched by either ceiling. */
const MAX_COVERAGE_WORDS = MAX_NEAR_WORDS
const MAX_COVERAGE_OCCURRENCES = 20_000
/** The short-word pass copies one candidate paper's hay before scanning it.
 *  `MAX_CORPUS_BYTES` bounds the whole corpus, not one slice, and an absent
 *  short word never enters the inner loop that yields on `wordProbes`: with
 *  only the `candidatesSeen` beat, one generator step could copy and scan
 *  twenty-four whole papers (up to the corpus ceiling) before yielding.
 *  Bound the UTF-16 units a step may slice and yield *before* the slice that
 *  would cross the room, so a step cannot start one unbounded copy. [推断] */
const MAX_SEARCH_SLICE_UNITS_PER_STEP = 1 << 20


let dir: string = ''
let meta: Meta | null = null
/**
 * Bumped whenever the in-memory table is deliberately replaced or voided.
 * An asynchronous read of fulltext.json that started for an older state must
 * not land after a budget change, a rebuild or a clear: its answer describes
 * an index that no longer exists.
 */
let metaGeneration = 0
let blob: string | null = null
/** Bumped every time the cached corpus is deliberately voided. A libuv read
 *  of `fulltext.dat` that started before a build finished appending must not
 *  put its old answer back into `blob` after the invalidation. */
const corpusGeneration = makeCorpusGeneration()

/**
 * The corpus is one string with no byte budget: on the measured library it
 * holds 728 MB of V8 heap from the first query until a build or a budget
 * change voids it, which may never happen in an idle window. One idle clock
 * and one timer give the heap back after a named period of no use. The next
 * query reads the file off the event loop exactly as the first one did.
 */
const corpusIdle = createCorpusIdle(() => Date.now(), CORPUS_IDLE_MS)
let corpusIdleTimer: ReturnType<typeof setTimeout> | null = null

/** A hit, a fill and a re-arm all go through here, so there is only ever one
 *  timer and no stale deadline can void a corpus a reader is still using. */
function keepCorpusAlive(): void {
  if (corpusIdleTimer !== null) clearTimeout(corpusIdleTimer)
  corpusIdleTimer = setTimeout(onCorpusIdle, corpusIdle.touch())
  corpusIdleTimer.unref?.()
}

/** The timer's only job is to ask the idle rule and then use the one
 *  invalidation door. A build or a read in flight owns the generation the
 *  reader captured, so it re-arms instead of voiding that answer. */
function onCorpusIdle(): void {
  corpusIdleTimer = null
  if (!corpusIdle.expired(busy, reading !== null)) {
    keepCorpusAlive()
    return
  }
  invalidateCorpus()
}

/** The one door for dropping the cached corpus. */
function invalidateCorpus() {
  invalidateCorpusGeneration(corpusGeneration)
  if (corpusIdleTimer !== null) {
    clearTimeout(corpusIdleTimer)
    corpusIdleTimer = null
  }
  corpusIdle.retire()
  blob = null
}
let building = false
/** Either a build or an append is writing the text file.  They must not
 *  overlap: both compute the offset they start writing at from the entry
 *  table, so two of them at once would put two papers on the same offset
 *  and every hit in one of them would be reported under the other. */
let busy = false
/** A page-budget change or a clear that arrived while a run owned the offset
 *  table.  Both used to rewrite the module-level `meta` right away, which
 *  detached the in-flight run from the object it was writing.  They are
 *  applied after that run has saved its own table, never in the middle of it. */
/** Both requests can arrive during the same run; a single slot let a page-
 *  budget change overwrite a clear, so `applyDeferred()` rebuilt the empty
 *  table but lost `wasClear` and indexed the papers queued during the run
 *  into the index the reader had just emptied. Flags keep clear dominant. */
let deferred = { clear: false, budget: false }
/** Set by `ftCancel` and by a deferred clear. Both batch loops check it
 *  between batches, which is often enough: a batch is one PDF per lane,
 *  not the whole library. */
let cancelled = false
/** The generation of the last explicit index command. `metaGeneration`
 *  retires an in-flight *read* of the offset table; this one retires an
 *  in-flight background *add chain* in `ftops.ts`. A clear or a stop that
 *  lands while `ftAdd` is appending is applied by that run's own `finally`,
 *  but the chain's "was the index empty" answer was taken before the add and
 *  still asks `startBuildAsync()` to rebuild the index the reader just
 *  cleared. Every explicit command bumps the epoch; a background chain only
 *  publishes its answer while the epoch it started in is still current. */
let commandEpoch = 0
export function ftCommandEpoch(): number {
  return commandEpoch
}
let progress: { done: number; total: number; current: string } = {
  done: 0,
  total: 0,
  current: ''
}
/**
 * Papers the last run could not index, and why.
 *
 * A scan with no text layer, a PDF that will not open and a file that took
 * longer than its budget all end the same way from the outside: the paper is
 * simply absent from the index, and every search for something that is only
 * in it comes back empty.  The counter on its own cannot tell the reader
 * whether that is normal — a 1994 scan — or whether pdf.js is broken across
 * the whole library, which is why the reason travels with the name.
 */
const skips = makeSkipSample<{ name: string; why: string }>()
/** Nobody reads a hundred names; the UI says how many more there were. */
const MAX_SKIPPED = 30
/** The waiting list holds whole Doc objects for the length of a build, which
 *  can be minutes on a large library. Every other waiting FIFO in the app has
 *  a ceiling; this one was the last without one. 512 is well above an import
 *  batch, and a paper beyond it is not lost: the next full build takes its
 *  list from the library snapshot, so it is picked up then. */
const MAX_FT_PENDING = 512

/**
 * What pdf.js said when it could not start at all, or null when the last run
 * read at least one paper.
 *
 * This is kept apart from `skipped` on purpose.  A reader that will not start
 * fails on every document with the same message, so it lands in `skipped` as
 * five thousand rows that all say "PDF 打不开" — which is not a fact about
 * five thousand PDFs, it is one fact about the install, and it is the one
 * fact the reader has to be told.  Reporting it per paper also hides it: the
 * list is capped, so what reaches the screen is thirty identical lines and a
 * count, and the obvious conclusion — that the files are broken — is wrong.
 */
let reader: string | null = null

/**
 * Papers that arrived while the index was busy, waiting for their turn.
 *
 * An import that lands in the middle of a build used to be dropped: `ftAdd`
 * refuses to run while something else holds the text file, and the build had
 * already taken the list of papers it is going to read, so the new one was in
 * neither.  It then stayed invisible to search until the library was indexed
 * again — exactly what `ftAdd` exists to prevent, and the one moment it was
 * most likely to happen, because a build is when people are tidying up.
 * They wait here instead, and whichever run finishes takes them.
 */
let pending: Doc[] = []
/** The same ids, kept as a set so an append during a long build is O(1) per
 *  document instead of rebuilding a Set of the whole queue on every call.
 *  Both splice sites clear it in the same turn they drain `pending`. */
const pendingIds = new Set<string>()

/** How many papers are waiting.  The smoke run reads it straight off. */
export function ftPending(): number {
  return pending.length
}

/**
 * How many PDFs to read at once.
 *
 * One at a time was the obvious choice and it is the reason building felt
 * like a hang: 5245 documents at ~90 ms each is eight minutes of watching a
 * bar that only moves every couple of seconds.  Reading a few in parallel
 * cuts that by the number of lanes.
 *
 * It is deliberately not "as many as there are cores".  The point of the
 * whole exercise is a text index, and a build that maximises throughput at
 * the cost of the app becoming unresponsive has solved the wrong problem.
 */
const lanes = () => clampToRange((os.cpus()?.length ?? 4) - 1, MIN_INDEX_LANES, MAX_INDEX_LANES)

export function initFullText(baseDir: string) {
  dir = baseDir
  // `metaFile()` and `dataFile()` are derived from `dir`, so pointing the
  // module at another data directory must not leave the previous directory's
  // offset table and corpus in memory: reads would answer with those while
  // checkpoints quietly wrote to the new files.
  replaceMeta(null)
  invalidateCorpus()
  fs.mkdirSync(dir, { recursive: true })
}

/** The one door for replacing the table a run or a reader owns. */
function replaceMeta(next: Meta | null) {
  metaGeneration++
  resetEntryCaches()
  meta = next
}

const metaFile = () => path.join(dir, 'fulltext.json')
const dataFile = () => path.join(dir, 'fulltext.dat')

/**
 * An index was found on disk but thrown away because a different version of
 * the app wrote it.
 *
 * Worth saying out loud rather than leaving the panel on "还没有索引":
 * from the outside an upgrade that quietly voids a six-minute build looks
 * like the build was lost, and the reader has no way to tell that from
 * never having done it.
 */
let legacy = false
/**
 * Which of them it was.
 *
 * Both leave an unreadable index on disk, and for a long time they were the
 * same boolean — so a reader who had just changed the page budget was told
 * an update had changed how the index is stored.  That is the wrong culprit
 * in the one case where the reader could have done something about it, and
 * the right culprit in the one where they could not.
 */
let voided: 'format' | 'budget' | null = null
/** What the unreadable index was built with, when the budget is the reason. */
let voidedPages = 0


/**
 * One rule for trusting a table read off disk, shared by the synchronous and
 * the asynchronous door. The offset table is a couple of megabytes; the first
 * status poll or the first search after start-up used to parse it with
 * readFileSync inside an IPC handler, stalling the main process while the
 * window was asking it questions.
 */
function adoptMeta(raw: unknown): Meta {
  if (meta) return meta
  legacy = false
  voided = null
  voidedPages = 0
  const m = raw as Meta | null
  try {
    const sameFormat = m?.version === 2 && m?.pages === pages
    // an index built with a different page budget does not describe the same
    // thing as the one the user is about to search, so it is discarded; so is
    // one written before the byte anchor existed, because there is no way to
    // tell where its text file can safely be appended to
    if (sameFormat && isFullTextMetaShape(m)) {
      meta = m
      return meta
    }
    // A malformed table in the current format is a broken file, not an old
    // build: fall through to a fresh empty one instead of blaming a version
    // change.  A genuinely older (or different-budget) table still says so.
    if (m?.version && !sameFormat) {
      legacy = true
      // Same storage, different budget: the reader did this, and the sentence
      // has to be about a number they can put back.  Anything else is an
      // older app having written it, which is not theirs to answer for.
      voided = m.version === 2 && m.pages !== pages ? 'budget' : 'format'
      voidedPages = m.version === 2 ? (m.pages ?? 0) : 0
    }
  } catch {
    /* an unreadable table is a fresh, empty one */
  }
  meta = { version: 2, pages: pages, bytes: 0, entries: {} }
  return meta
}

function loadMeta(): Meta {
  if (meta) return meta
  let raw: unknown = null
  try {
    const body = boundedUtf8(fs.readFileSync(metaFile()), MAX_FULLTEXT_META_BYTES)
    // An over-large offset table is a broken index, not a partial one: giving
    // `adoptMeta` a prefix would attribute hits to the wrong papers.
    if (body !== null) raw = JSON.parse(body)
  } catch {
    /* no index yet */
  }
  return adoptMeta(raw)
}

/**
 * The same table, read through libuv. Concurrent callers share one in-flight
 * read, and a budget change, rebuild or clear that happened while it was in
 * the thread pool cannot have its older answer adopted. The synchronous door
 * above stays for the smoke run and the pure tests, which drive the index
 * without an event loop of their own.
 */
let metaLoading: { generation: number; promise: Promise<void> } | null = null
function loadMetaAsync(): Promise<void> {
  if (meta) return Promise.resolve()
  // A read retired by `replaceMeta` still resolves, but adopts nothing. A
  // caller arriving before it settles used to join that dead flight and then
  // fall through to `loadMeta()`'s synchronous parse of a few megabytes.
  // The generation belongs to the merge decision, not only to the adoption.
  if (metaLoading?.generation === metaGeneration) return metaLoading.promise
  const flight: { generation: number; promise: Promise<void> } = {
    generation: metaGeneration,
    promise: Promise.resolve()
  }
  const generation = flight.generation
  flight.promise = fsp.readFile(metaFile())
    .then((bytes) => {
      const body = boundedUtf8(bytes, MAX_FULLTEXT_META_BYTES)
      if (!meta && metaGeneration === generation) adoptMeta(body === null ? null : JSON.parse(body))
    })
    .catch(() => {
      if (!meta && metaGeneration === generation) adoptMeta(null)
    })
    .finally(() => {
      if (metaLoading === flight) metaLoading = null
    })
  metaLoading = flight
  return flight.promise
}

/**
 * The status door for IPC commands that read the table synchronously right
 * after being pressed. `ft:status` and `ft:search` already warmed it; a cold
 * start followed by 建索引 / 取消 / 清空 used to parse a multi-megabyte
 * offset table inside the handler. Callers await this before anything that
 * reaches `ftStatus` or `ftVoid`.
 */
export function warmFullTextMeta(): Promise<void> {
  return loadMetaAsync()
}


/** A build owns the meta object it started with. Writing the module-level
 *  variable instead meant that changing the page budget or clearing the
 *  index mid-build quietly discarded the whole run: the build kept writing
 *  to its detached object while every saveMeta() saw `null` (or an empty
 *  table). Pass the owner explicitly.
 *
 *  A checkpoint used to stringify the whole table, write it and rename it
 *  synchronously every two seconds of a six-minute build, stopping the main
 *  process for the length of that IO. The per-file queue keeps the fixed
 *  `.tmp` name from being shared by two overlapping writes, and puts the
 *  final write behind every checkpoint still in flight. A full disk must not
 *  throw away the whole run, so a failed checkpoint is named in the log and
 *  the in-memory table keeps answering searches for this session. */
async function saveMeta(owned: Meta | null = meta): Promise<void> {
  if (!owned || !dir) return
  try {
    await queueJsonWrite(metaFile(), owned)
  } catch (e) {
    console.error('[fulltext] cannot save the offset table:', String(e))
  }
}

/** `ftClear` is a synchronous command answered by a synchronous status read.
 *  It can only run when no build holds the file, so no queued checkpoint is
 *  in flight and there is no `.tmp` name to share. */
function saveMetaSync(owned: Meta | null = meta) {
  if (!owned || !dir) return
  atomicWriteJson(metaFile(), owned)
}

/** Entries sorted by their start offset, which is what docAt's binary search
 *  needs. The order has nothing to do with the query: re-sorting thousands of
 *  entries on every debounced keystroke was pure overhead. The owning meta
 *  object and the entry count are both part of the key, because a build can
 *  append to (or replace in) the table it owns while a query is running. */
let sortedCache: SortedEntryCache<Meta['entries'][string]> | null = null

/** The entry table `appendEntry` last counted, keyed by the table object
 *  itself. Both build chains replace `m.entries` when they rewind the corpus,
 *  so identity is the cheapest correct invalidation; recounting the keys on
 *  every paper would turn a whole-library build into a quadratic walk. */
let entryCountOwner: Meta['entries'] | null = null
let entryCount = 0

function countEntries(m: Meta): number {
  if (entryCountOwner !== m.entries) {
    entryCountOwner = m.entries
    entryCount = Object.keys(m.entries).length
  }
  return entryCount
}

function resetEntryCaches(): void {
  sortedCache = null
  entryCountOwner = null
  entryCount = 0
}

function sortedEntries(m: Meta): [string, Meta['entries'][string]][] {
  const count = countEntries(m)
  if (sortedCache && sortedCache.owner === m && sortedCache.count === count) {
    return sortedCache.list
  }
  const list = Object.entries(m.entries).sort((a, b) => a[1].start - b[1].start)
  sortedCache = makeSortedEntryCache(m, list)
  return list
}

/**
 * Apply a budget change or a clear that was deferred because a run was busy.
 *
 * Called only from a run's `finally`, after that run has written the table it
 * owns.  Writing an empty table here is not the same as dropping the run's
 * work by accident: it is what the user asked for, and the text file is cut
 * back in the same step so the two never disagree.  Returns whether the
 * request was a clear, so the caller can also drop papers queued during the
 * run instead of immediately indexing them into a just-cleared index.
 */
async function applyDeferred(): Promise<boolean> {
  if (!deferred.clear && !deferred.budget) return false
  const wasClear = deferred.clear
  deferred = { clear: false, budget: false }
  replaceMeta({ version: 2, pages: pages, bytes: 0, entries: {} })
  resetSkipSample(skips)
  reader = null
  legacy = false
  voided = null
  voidedPages = 0
  invalidateCorpus()
  try {
    await fsp.writeFile(dataFile(), '')
  } catch {
    /* nothing to truncate */
  }
  await saveMeta()
  return wasClear
}

/** The whole corpus, lower-cased, loaded once and kept until the idle clock
 *  says the window has stopped searching. */
function text(): string {
  if (blob != null) {
    keepCorpusAlive()
    return blob
  }
  try {
    blob = boundedUtf8(fs.readFileSync(dataFile()), MAX_CORPUS_BYTES) ?? ''
  } catch {
    blob = ''
  }
  keepCorpusAlive()
  return blob
}

/** The same corpus, read off the event loop on the first async query.
 *  Concurrent callers share one in-flight read. A build or a page-budget
 *  change clears `blob`, so the next caller reads the file it just wrote.
 *  The generation is captured before the read starts: a read that was in the
 *  thread pool while a build appended to the file answers only its own caller,
 *  never the shared cache. */
let reading: { generation: number; promise: Promise<string> } | null = null
async function textAsync(): Promise<string> {
  if (blob != null) {
    keepCorpusAlive()
    return blob
  }
  // `invalidateCorpus` bumps the generation while the read is in libuv. Its
  // answer is then only its own caller's, never the shared cache: joining it
  // would hand a new query `''` and make `text()` read a 300 MB corpus with
  // `readFileSync` on the main thread. Compare generations before merging.
  if (reading?.generation === corpusGeneration.value) return reading.promise
  const flight: { generation: number; promise: Promise<string> } = {
    generation: corpusGeneration.value,
    promise: Promise.resolve('')
  }
  const startedAt = flight.generation
  const current = () => corpusReadIsCurrent(corpusGeneration, startedAt)
  flight.promise = fsp.readFile(dataFile())
    .then((bytes) => {
      const s = boundedUtf8(bytes, MAX_CORPUS_BYTES) ?? ''
      // A stale read answers with whatever newer corpus is cached now, and
      // with nothing at all if there is none: pairing old bytes with the
      // new offset table would attribute hits to the wrong papers.
      if (!current()) return blob ?? ''
      if (blob == null) blob = s
      keepCorpusAlive()
      return blob ?? s
    })
    .catch(() => {
      if (!current()) return ''
      if (blob == null) blob = ''
      keepCorpusAlive()
      return blob ?? ''
    })
    .finally(() => {
      if (reading === flight) reading = null
    })
  reading = flight
  return flight.promise
}


/**
 * The renderer polls status while an index build runs, and a build pushes it
 * too. Each answer used to walk the whole library again just to count rows
 * with a local PDF, even though the read-only snapshot behind `ftDocs()` is
 * the same array until a write replaces it. Array identity is the cache key:
 * a queued edit, a hand edit or another window's write produces a new array,
 * so a stale total cannot survive one. A caller that hands in a fresh list
 * pays the reduce once and is then cached for the life of that list.
 */
const localPdfTotals = new WeakMap<Doc[], number>()

export function localPdfTotal(docs: Doc[]): number {
  const cached = localPdfTotals.get(docs)
  if (cached !== undefined) return cached
  const total = docs.reduce((n, d) => d.localPdf ? n + 1 : n, 0)
  localPdfTotals.set(docs, total)
  return total
}

export function ftStatus(docs: Doc[]): FtStatus {
  return statusWithTotal(localPdfTotal(docs))
}

/** The status door for the renderer. Warming the table through the async
 *  read means the first poll after start-up cannot stall the main process on
 *  a synchronous parse of a multi-megabyte offset table. */
export async function ftStatusAsync(docs: Doc[]): Promise<FtStatus> {
  await loadMetaAsync()
  return ftStatus(docs)
}

function statusWithTotal(total: number): FtStatus {
  const m = loadMeta()
  // The meta's own byte anchor is the size of the text the entry table can
  // account for, which is the number the settings panel means. Stat'ing a
  // 367 MB corpus three times a second to answer a question the in-memory
  // table already knows was pure syscall overhead; the entry count comes
  // from the same owner-checked cache the search side uses.
  return {
    indexed: countEntries(m),
    total,
    building,
    done: progress.done,
    pages: pages,
    bytes: m.bytes,
    current: progress.current,
    skipped: skips.rows.slice(),
    skippedTotal: skips.total,
    reader,
    legacy,
    voided: legacy ? voided : null,
    voidedPages: legacy ? voidedPages : 0
  }
}

/**
 * Whether the index describes nothing that could be searched: it has never
 * been built, or a different version of the app wrote it and it has been
 * voided.
 *
 * Adding one paper to an index like that is not the job.  The paper becomes
 * findable and everything else in the library does not, which is a worse
 * answer than an empty one: a search that finds only the paper imported a
 * minute ago looks like a working search.
 */
export function ftVoid(): boolean {
  const m = loadMeta()
  return legacy || countEntries(m) === 0
}

type PdfDoc = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>

/** Destroying a pdf.js document is what actually stops its worker. One door
 *  for both the normal exit and an abandoned document, so a run that times
 *  out cannot leave a worker behind just because it took a different path. */
function cleanupDoc(doc: PdfDoc | null): Promise<void> | undefined {
  return doc?.destroy().catch((e) => ignoreFailure(FAILURE.workerCleanup, e))
}

/**
 * How long one document is allowed to take before it is abandoned.
 *
 * pdf.js will spend unbounded time on a malformed file — a broken xref
 * table, a stream that never terminates.  With the queue read one document
 * at a time, a single such file stops the whole build: everything behind it
 * waits forever and the progress bar never moves again, which is exactly
 * what "creating the index hangs" looks like from the outside.  A finite
 * budget turns an infinite wait into one skipped paper.
 */
const DOC_TIMEOUT_MS = 20_000

let failures = 0


/**
 * What came out of one PDF.  `why` is empty only when there is text.
 *
 * `err` is what the reader actually said, which is not the same as `why`:
 * `why` is what the panel shows for one paper, and a message about a missing
 * worker thread is not a fact about a paper at all.  It travels separately so
 * a run in which every document failed with the same message can be reported
 * as one broken reader rather than as five thousand broken PDFs.
 */
type Got = { text: string; bounds: number[]; why: string; err?: string }

/** Where the next piece of text goes. The entry table counts UTF-16 code
 *  units, while the file on disk counts UTF-8 bytes; the two are not
 *  convertible without reading the whole corpus. */
interface Anchor {
  at: number
  byteAt: number
}

/** Write one paper's text and the entry that describes it.
 *
 *  ftBuild and ftAdd each used to keep a copy of these lines. They have to
 *  move both numbers from the same anchor and update `m.bytes` in the same
 *  step, otherwise a meta written midway through a run describes bytes that
 *  are not on disk and every hit behind that point points into another paper.
 *  One writer makes that invariant impossible to break in one call site only. */
async function appendEntry(
  out: fsp.FileHandle,
  m: Meta,
  d: Doc,
  st: fs.Stats,
  g: Got,
  anchor: Anchor
): Promise<Anchor> {
  const isNewEntry = !(d.id in m.entries)
  countEntries(m)
  // `isFullTextMetaShape` refuses a table past MAX_FULLTEXT_META_ENTRIES, and
  // `adoptMeta` treats such a table as an empty index. One more key at that
  // ceiling used to write a meta the next launch discarded, together with the
  // whole corpus behind it. Stop before the corpus write so no orphan bytes
  // are appended; the run's anchors, progress and bytes stay in step.
  if (isNewEntry && entryCount >= MAX_FULLTEXT_META_ENTRIES) return anchor
  const buf = Buffer.from(g.text, 'utf8')
  // The read side (`boundedUtf8`) and the shape side (`isFullTextMetaShape`)
  // both refuse a corpus past MAX_CORPUS_BYTES, but this one writer did not.
  // A legal build could therefore write a meta the next launch's `adoptMeta`
  // treats as an empty index, discarding everything already indexed. Stop at
  // the same ceiling as the entry count, leaving anchors and bytes in step.
  if (anchor.byteAt + buf.length > MAX_CORPUS_BYTES) return anchor
  // written at an explicit position rather than appended: append always goes
  // to the end of the file, and the byte anchor has just been brought back to
  // the end of the recorded text, which are not the same thing after an
  // interrupted run.  A paper's text can be tens of megabytes; a synchronous
  // write put that whole syscall on the main thread for every paper in the
  // queue, so the handle is opened once and each write goes through libuv.
  await out.write(buf, 0, buf.length, anchor.byteAt)
  const entry = {
    start: anchor.at,
    len: g.text.length,
    bounds: g.bounds.map((b) => anchor.at + b),
    mtime: Math.floor(st.mtimeMs),
    size: st.size,
    file: d.localPdf
  }
  // A replaced entry keeps the count the same, so relying on the cache key
  // alone is not enough. Appends are the common case though: extending the
  // cached array in place keeps every progress ping and keystroke during a
  // build off the O(N log N) sort. Anything else drops the cache.
  if (
    !sortedCache ||
    !extendSortedEntryCache(sortedCache, m, d.id, entry)
  ) {
    sortedCache = null
  }
  m.entries[d.id] = entry
  if (isNewEntry) entryCount++
  const next = {
    at: anchor.at + g.text.length,
    byteAt: anchor.byteAt + buf.length
  }
  // kept in step with the entries, so a meta written at any moment describes
  // exactly the bytes that are on disk for those papers
  m.bytes = next.byteAt
  return next
}

/** Pull the first `n` pages, or every page when `n` is the all-pages budget,
 *  and say why if there is no text. `size` comes from the stat the two build
 *  loops already did; deciding here keeps their progress and offset accounting
 *  exactly as it was, because an oversized PDF answers with the same empty
 *  `Got` as a scan with no text layer. */
async function extract(file: string, n: number, size: number): Promise<Got> {
  // The last local read without a byte ceiling. A build runs up to four of
  // these in parallel, so four gigabyte-sized PDFs put four Buffers, four
  // Uint8Arrays and four pdf.js documents in the main process at once before
  // anything can be refused. The import dialog and the signed download both
  // use this same bound, so a PDF that cannot be imported cannot silently
  // become a whole-corpus read either.
  if (!isImportPdfSizeAllowed(size)) return { text: '', bounds: [], why: '文件过大' }
  // held in a box rather than a plain `let`, because the only assignment is
  // inside `parse` and TypeScript would otherwise narrow it to null in the
  // timer callback, where it is the whole point
  const box: { doc: PdfDoc | null } = { doc: null }
  let stopped = false
  let timer: NodeJS.Timeout | undefined

  const parse = async (): Promise<{ text: string; bounds: number[] }> => {
    // asynchronous read: a synchronous one blocks the main process for as
    // long as the file takes, and the largest PDFs here are 35 MB
    const raw = await fsp.readFile(file)
    // `size` came from a stat the build loops did before this run. Between
    // that stat and this read the file can grow, and a stat that reports zero
    // for a file that is not empty is still a legal answer. Re-check the
    // bytes that pdf.js is actually about to see, or the whole Buffer plus
    // its Uint8Array copy lands in the main process before any ceiling can
    // refuse it. The same 「文件过大」 answer reaches the existing skip arm.
    if (!isImportPdfSizeAllowed(raw.byteLength)) throw new Error('文件过大')
    const data = new Uint8Array(raw)
    const d = await pdfjs
      .getDocument({ data, useSystemFonts: false, ...pdfFontOptions() })
      .promise
    // The timer may have fired while getDocument was still resolving. By then
    // the race has already settled and finally has run with an empty box, so
    // nobody else can destroy this document. It has to happen here, before
    // the throw, or every PDF that times out during open leaks a worker.
    if (stopped) {
      await cleanupDoc(d)
      throw new Error('timed out')
    }
    box.doc = d
    // `/Pages /Count` is parsed out of the PDF, not supplied by the app. A
    // tiny but damaged file could declare a billion pages and have
    // `Array.from` allocate that many slots synchronously, before the twenty
    // second clock below could ever fire. The shared reading-page ceiling is
    // the same bound the saved position and the reader's wrapper list use;
    // refusing the file takes the existing 「PDF 打不开」 skip path.
    if (!Number.isInteger(d.numPages) || d.numPages < 0 || d.numPages > MAX_READING_PAGE) {
      throw new Error('页数异常')
    }
    // The all-pages budget is a sentinel, not a number to hand to Math.min:
    // min(0, numPages) would silently index nothing at all.
    const count = isFullTextAllPages(n) ? d.numPages : Math.min(n, d.numPages)
    const pages = await parallelInOrder(
      Array.from({ length: count }, (_, i) => i + 1),
      EXTRACT_PAGE_LANES,
      async (n) => {
        const p = await d.getPage(n)
        const tc = await p.getTextContent()
        // The page count is not the only number pdf.js parses out of the
        // file. Joining the runs is a synchronous loop on this process, so
        // the twenty-second parse clock cannot interrupt it; refusing the
        // page takes the existing 「PDF 打不开」 skip path with the worker
        // cleanup in finally, rather than writing a truncated corpus.
        if (
          !pdfTextRunsAllowed(tc.items?.length) ||
          !pageTextCharsAllowed(tc.items as { str?: string }[])
        ) throw new Error('文本层过大')
        const text = pageTextFromRuns(tc.items as { str?: string }[])
        p.cleanup()
        return text
      }
    )
    // Assembly stays in page order: the bounds table is a running offset into
    // the text that is written, so a result in completion order would describe
    // a different corpus from the one on disk.
    let out = ''
    const bounds: number[] = []
    for (const page of pages) {
      // Lower-cased here, not at write time.  The entry table counts offsets
      // in code units of the text as stored, and a handful of characters are
      // longer once they have been lower-cased — U+0130 becomes i plus a
      // combining dot.  Measuring one text and writing another is how a whole
      // index ends up describing text that is not quite there.
      out += page.toLowerCase()
      bounds.push(out.length)
    }
    return { text: out, bounds }
  }

  try {
    const got = await Promise.race([
      parse(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          stopped = true
          // destroying the document is what actually stops the worker thread.
          // Only resolving the race would abandon the promise and leave the
          // parse burning a core for as long as it liked.
          void box.doc?.destroy().catch((e) => ignoreFailure(FAILURE.workerCleanupTimedOut, e))
          // the normal exit must not destroy the same document a second time
          box.doc = null
          if (failures++ < 3) console.warn('[fulltext] timed out', file)
          resolve(null)
        }, DOC_TIMEOUT_MS)
        // A quit during an in-flight parse must not be held open by this
        // twenty-second clock, and its callback must not call destroy() on a
        // worker the process is tearing down. The finally below still clears
        // it on the normal path; every other long timer in the main process
        // is unref'd for the same reason.
        timer.unref?.()
      })
    ])
    if (!got) return { text: '', bounds: [], why: '读超时' }
    // A PDF of scanned pages opens, reports its page count and yields no text
    // at all.  It is not a failure of the reader and it is not worth retrying,
    // but it has to be said: from the outside it looks exactly like a paper
    // that was indexed and then could not be found.
    if (!got.text.trim()) return { text: '', bounds: [], why: '没有文本层（扫描件）' }
    return { ...got, why: '' }
  } catch (e) {
    // `err` travels in FtStatus.reader over ft:status and ft:progress, and
    // lands in the visible failure line. pdf.js puts stack fragments and
    // worker paths in that string; the shared cap is the same one every
    // other { error } answer uses. Keep the message-only shape so
    // `isReaderFailure` and the console lines stay exactly as they were.
    const err = ipcErrorText((e as { message?: unknown })?.message ?? e)
    // the first few failures are worth seeing: a library-wide problem, such as
    // a worker that will not start, shows up as every document failing.  A
    // timeout already reported itself.
    //
    // A reader that cannot start at all is said once and loudly.  Everything
    // else is a fact about one paper and only the first few are worth a line
    // in the log; "Setting up fake worker failed" is a fact about the install,
    // and it was being logged three times and then buried under five thousand
    // identical rows in the panel.
    if (isReaderFailure(err)) console.error('[fulltext] pdf.js cannot start:', err)
    else if (!stopped && failures++ < 3) console.warn('[fulltext] cannot read', file, err)
    return { text: '', bounds: [], why: 'PDF 打不开', err }
  } finally {
    if (timer) clearTimeout(timer)
    await cleanupDoc(box.doc)
  }
}

/** Stop the run in progress.  Whatever has been indexed stays indexed.
 *  An append is a run too: `busy` covers it even though the progress bar
 *  only calls a build "building". */
export function ftCancel() {
  commandEpoch++
  if (building || busy) cancelled = true
}

/**
 * Index everything that is not indexed yet.  Documents whose file has not
 * changed since the last run are skipped, so a second run after adding a few
 * papers is a matter of seconds; text for documents that disappeared stays
 * in the file until a rebuild, which is wasted space but never a wrong
 * answer.
 */
export async function ftBuild(
  docs: Doc[],
  onProgress: (s: FtStatus) => void,
  rebuild = false
): Promise<FtStatus> {
  commandEpoch++
  if (busy) return ftStatus(docs)
  busy = true
  building = true
  cancelled = false
  resetSkipSample(skips)
  reader = null
  // whatever was on disk is being replaced from here on, so the note about
  // it being out of date has served its turn
  legacy = false
  voided = null
  voidedPages = 0
  loadMeta()
  if (rebuild) {
    replaceMeta({ version: 2, pages: pages, bytes: 0, entries: {} })
  }
  const fresh = meta!
  // One budget for the whole run.  Reading the module-level `pages` at each
  // batch would let a mid-build setting change mix three-page text with
  // five-page text in one table; the change is applied after the run instead.
  const budget = pages
  const queue = docs.filter((d) => d.localPdf)
  progress = { done: 0, total: queue.length, current: '' }
  let out: fsp.FileHandle | null = null
  /** First message that said the reader itself would not start. */
  let readerErr: string | null = null
  /** Papers this run actually got text out of. */
  let wrote = 0
  // Offsets are counted in UTF-16 code units, because that is what the search
  // side indexes with once the file has been read back as a string.  Taking
  // the byte size here instead looks right and is not: one Chinese character
  // is three bytes but one code unit, so every offset after the first
  // non-ASCII document would be short and the hits would point into the
  // wrong paper.
  let at = 0
  let byteAt = 0
  let lastPing = 0
  let lastSave = 0
  /** Whether a clear arrived during the run and was applied in `finally`. */
  let clearedWhileBuilding = false
  /** A window closed mid-build must not abort the remaining papers. The
   *  reference index already says this; closing the reader during a
   *  six-minute full-text build used to discard everything not yet read. */
  const publish = (s: FtStatus) => {
    try {
      onProgress(s)
    } catch {
      /* the window is gone; the index is still worth finishing */
    }
  }
  const ping = (cur: string) => {
    const now = Date.now()
    // throttled by time, not by count: a batch of slow PDFs and a batch of
    // fast ones should both move the bar about three times a second.  Only
    // count mattered before, which meant a re-run over cached documents —
    // every batch finishing in microseconds — sent hundreds of progress
    // messages a second, and that is its own kind of freeze.
    if (!progressAllowed(lastPing, now, FULL_TEXT_PROGRESS_MIN_MS)) return
    lastPing = now
    // `cur` is `path.basename()` of a cached localPdf: the only status field
    // still unbounded after the skip samples, reader and error line were
    // capped. It is cloned on every status poll and every progress push,
    // then held in React state and a tooltip.
    progress.current = boundedSkipSampleName(cur)
    publish(statusWithTotal(progress.total))
  }
  try {
    // Opening the file used to happen before this `try`, which meant one
    // failure — a locked file, a directory that went away — left `busy` and
    // `building` set for the rest of the session.  Every later press of
    // "建索引" then returned immediately and did nothing, with the bar stuck
    // on "索引中", and the reader had no way to tell that from a long run.
    const stat = await fsp.stat(dataFile()).catch(() => null)
    const had = stat !== null
    const size = stat?.size ?? 0
    // Cutting the file back to what the entry table can account for is what
    // makes a run that was interrupted survivable.  `saveMeta` runs every few
    // batches, so quitting during a six-minute build leaves text written past
    // the last recorded paper; appending after that records the new papers at
    // the offsets the table ended at while their text goes to the end of the
    // file, so the table is no longer sorted by offset and the binary search
    // that maps every hit back to its paper goes astray — an index that
    // reports itself complete and then finds nothing.  Truncating costs one
    // re-read of a handful of papers and removes the whole class of failure.
    if (!rebuild && had && fresh.bytes <= size) {
      out = await fsp.open(dataFile(), 'r+')
      await out.truncate(fresh.bytes)
      at = endOf(fresh)
    } else {
      // no file, or one whose table cannot be trusted: start again
      resetEntryCaches()
      fresh.entries = {}
      fresh.bytes = 0
      out = await fsp.open(dataFile(), 'w')
    }
    /** Narrowed once: the handle cannot change for the rest of the run. */
    const handle = out
    byteAt = fresh.bytes

    const width = lanes()
    for (let i = 0; i < queue.length; i += width) {
      if (cancelled) break
      const batch = queue.slice(i, i + width)
      // The cheap checks still come before the expensive reads, and still
      // leave the lane below filled only with PDFs that need reading. Asking
      // the filesystem once per PDF with a synchronous syscall put a disk
      // round trip on the main process for every paper in the queue; one
      // Promise.all keeps the same order without that stall.
      const stats = await Promise.all(
        batch.map(async (d) => ({
          d,
          st: await fsp.stat(d.localPdf as string).catch(() => null)
        }))
      )
      // The build and the append share the cheap checks; only their
      // bookkeeping differs. Keeping the rule out of both loops means a new
      // kind of "already indexed" cannot make the two indexes disagree.
      const { todo, missing, unchanged } = pickIndexBatch(stats, fresh.entries, false)
      progress.done += missing.length + unchanged.length
      for (const d of missing) {
        // A file that is not there counts as unread, and has to be said:
        // if every path in the library is stale the run finishes having
        // read nothing, and "还没有索引" is the last thing that should
        // greet somebody who just watched it finish.
        recordSkipSample(skips, { name: boundedSkipSampleName(path.basename(d.localPdf ?? '')), why: '文件不在原处' }, MAX_SKIPPED)
      }
      ping(path.basename(todo[0]?.d.localPdf ?? ''))
      const got = await Promise.all(
        todo.map((t) => extract(t.d.localPdf as string, budget, t.st.size))
      )
      // written in queue order even though it was read in parallel, so the
      // offsets stay contiguous and the entry table stays monotonic
      for (let k = 0; k < todo.length; k++) {
        const { d, st } = todo[k]!
        const g = got[k]!
        progress.done++
        if (!g.text.trim()) {
          // A reader that never started is not one paper's problem.  It is
          // recorded once, and only believed if the run went on to read
          // nothing at all — one paper failing this way while four thousand
          // others are read is a different thing and is reported per paper.
          if (g.err && isReaderFailure(g.err) && !readerErr) readerErr = g.err
          recordSkipSample(skips, { name: boundedSkipSampleName(path.basename(d.localPdf ?? '')), why: g.why }, MAX_SKIPPED)
          continue
        }
        const next = await appendEntry(handle, fresh, d, st, g, { at, byteAt })
        at = next.at
        byteAt = next.byteAt
        wrote++
      }
      // the offset table is written as we go, so a run that is cancelled or
      // crashes is not wasted. Time, not a paper count: a batch of cached
      // papers costs microseconds, and rewriting the whole table after
      // every 32 of those blocked the main process for no new information.
      if (progressAllowed(lastSave, Date.now(), FULL_TEXT_CHECKPOINT_MIN_MS)) {
        lastSave = Date.now()
        await saveMeta(fresh)
      }
      // give the event loop a turn between batches: this is the only chance
      // a queued IPC, including a cancel, has to be delivered
      await new Promise((r) => setImmediate(r))
    }
  } finally {
    if (out) {
      try {
        await out.close()
      } catch {
        /* already gone */
      }
      out = null
    }
    building = false
    cancelled = false
    progress.current = ''
    invalidateCorpus()
    // Only called a broken reader if the run read nothing whatsoever.  A build
    // that got four thousand papers out of five thousand is working, whatever
    // one of them said, and blaming the install would send somebody off to
    // reinstall over a single corrupt file.
    reader = readerErr && wrote === 0 && queue.length > 0 ? readerErr : null
    // The run keeps ownership of the text file until its last table is on
    // disk and any deferred clear has been applied. A clear arriving during
    // this await sees `busy` and is queued rather than racing the checkpoint
    // for the same `.tmp` name.
    try {
      await saveMeta(fresh)
      clearedWhileBuilding = await applyDeferred()
    } finally {
      // The run owns `busy` until its last table is on disk (see above), but a
      // throw from the checkpoint or the deferred clear must still release it.
      // Otherwise `ftBuild` answers an old status and `ftClear` only defers.
      busy = false
    }
  }
  // Papers that arrived while the run was going.  A build takes its list of
  // what to read before it starts reading, so without this they would wait
  // for the next build — the wait this whole module exists to avoid.  They
  // are indexed after a cancelled run too: cancelling stops the run, it does
  // not stop the paper from having been imported.  A clear is the one
  // exception: indexing into an index the user just emptied would put back
  // exactly what they asked to be gone.
  const queued = pending.splice(0)
  pendingIds.clear()
  if (clearedWhileBuilding) {
    const s = ftStatus(docs)
    publish(s)
    return s
  }
  if (queued.length) await ftAdd(queued, queued.map((d) => d.id))
  const s = ftStatus(docs)
  publish(s)
  return s
}

/**
 * Index just the documents that were added, appending their text after
 * everything already there.  Nothing has to be rewritten: the offsets of the
 * indexed papers stay where they were, so this costs one PDF of work rather
 * than a run over the library.
 *
 * It exists because importing a paper used to leave it invisible to
 * full-text search until the whole library was indexed again.  Rebuilding
 * takes minutes, so the newest paper — the one somebody is most likely to
 * look for — was reliably the one that could not be found.
 *
 * A paper that is already in the index with the same file behind it is left
 * alone.  Appending a second copy of text that is already there is not
 * harmless: the old copy stays in the file for ever, reachable from no
 * entry, and the file grows by a paper every time anything asks about one.
 */
export async function ftAdd(docs: Doc[], ids: string[]): Promise<number> {
  if (!dir) return 0
  // Every production caller hands the ids of the whole library, so a linear
  // `includes` per document made one append cost N² string comparisons before
  // a single PDF was opened. A set answers the same question in one pass.
  const wanted = new Set(ids)
  const want = docs.filter((d) => d.localPdf && wanted.has(d.id))
  if (!want.length) return 0
  // Queued rather than dropped.  Both a build and an append hold the text
  // file, and both drain this list when they are done, so a paper that
  // arrived in the middle of either is indexed a moment later instead of
  // never.
  if (busy) {
    for (const d of want) {
      if (pendingIds.has(d.id)) continue
      if (queueAtCeiling(pending.length, MAX_FT_PENDING)) break
      pendingIds.add(d.id)
      pending.push(d)
    }
    return 0
  }
  busy = true
  // The three IPC commands warm the offset table before they answer, but an
  // append also starts in the background after an import or a template
  // rename, with no IPC door in front of it. On a cold main process that path
  // parsed a multi-megabyte table with readFileSync inside the append, so the
  // window went deaf right after the reader imported a paper. The async door
  // shares one in-flight read and refuses an answer from an older generation.
  try {
    await loadMetaAsync()
  } catch {
    // The door swallows a bad read itself, but an unexpected rejection must
    // not leave `busy` set for the rest of the session: no build or append
    // would ever start again.
    busy = false
    return 0
  }
  const m = loadMeta()
  const budget = pages
  let at = endOf(m)
  let byteAt = m.bytes
  let out: fsp.FileHandle | null = null
  let added = 0
  /** Whether a deferred clear was applied at the end of this append. */
  let clearedWhileAdding = false
  try {
    // The byte anchor decides both where the text goes and whether the file has
    // to be cut back first, for the same reason `ftBuild` does it: everything
    // after it is text that was written but never recorded.  An entry table with
    // no anchor behind it cannot be appended to at all.  The open and stat used
    // to sit before this `try`; one failure there left `busy` set for the rest
    // of the session, so they live inside the run now and `finally` clears it.
    const stat = await fsp.stat(dataFile()).catch(() => null)
    const had = stat !== null
    const size = stat?.size ?? 0
    out = await fsp.open(dataFile(), had && m.bytes <= size ? 'r+' : 'w')
    if (had && m.bytes <= size) await out.truncate(m.bytes)
    else {
      resetEntryCaches()
      m.entries = {}
      m.bytes = 0
      at = 0
      byteAt = 0
    }
    /** Narrowed once: the handle cannot change for the rest of the append. */
    const handle = out
    // An import can hand this a whole folder of new papers.  Reading them one
    // at a time made the newest paper wait for every PDF before it, which is
    // exactly the delay ftAdd was written to remove.  The same bounded batch
    // ftBuild uses keeps the answers in queue order, so appendEntry still
    // writes contiguous offsets and the entry table stays monotonic.
    const width = lanes()
    for (let i = 0; i < want.length; i += width) {
      // A clear or a stop that arrived while a large import was appending
      // used to be ignored until every remaining PDF had been stat'd,
      // opened by pdf.js and written into a corpus that `applyDeferred()`
      // then truncated. The button looked dead and the disk burned for
      // minutes; the loop now yields its answer at the next batch boundary.
      if (cancelled) break
      const stats = await Promise.all(
        want.slice(i, i + width).map(async (d) => ({
          d,
          st: await fsp.stat(d.localPdf as string).catch(() => null)
        }))
      )
      // An append needs the stricter rule: a renamed or re-attached paper is
      // a different file even when its moment and size happen to agree.
      const { todo } = pickIndexBatch(stats, m.entries, true)
      const got = await Promise.all(
        todo.map((t) => extract(t.d.localPdf as string, budget, t.st.size))
      )
      for (let k = 0; k < todo.length; k++) {
        const { d, st } = todo[k]!
        const g = got[k]!
        if (!g.text.trim()) continue
        const next = await appendEntry(handle, m, d, st, g, { at, byteAt })
        at = next.at
        byteAt = next.byteAt
        added++
      }
      // The event loop's turn is what delivers a cancel or a status poll
      // during a large import.
      await new Promise((r) => setImmediate(r))
    }
  } finally {
    if (out) {
      try {
        await out.close()
      } catch {
        /* already gone */
      }
      out = null
    }
    // The corpus is held in memory as one string.  Appending invalidates it,
    // and without this a search straight after an import would read the text
    // as it was before the paper arrived.
    if (added) invalidateCorpus()
    await saveMeta(m)
    // `deferred`, not `cancelled`, is what applyDeferred reads. Reset the
    // stop flag after the run's last write so an append that was interrupted
    // cannot leave the next build thinking it was cancelled before it began.
    try {
      clearedWhileAdding = await applyDeferred()
      cancelled = false
    } finally {
      // Same release rule as ftBuild: a throw while draining a deferred clear
      // cannot leave the index permanently busy.
      busy = false
    }
  }
  // Whatever turned up while this run held the file gets its turn now.  It is
  // drained before the recursive call, so a run that keeps being handed
  // papers still terminates.
  const queued = pending.splice(0)
  pendingIds.clear()
  if (clearedWhileAdding) return added
  if (queued.length) added += await ftAdd(queued, queued.map((d) => d.id))
  return added
}

export function ftClear() {
  commandEpoch++
  // Clearing while a build is appending is not a matter of swapping one
  // object: the build still holds the file open and will write its table in
  // `finally`.  Stop the run and let it apply the clear once its own last
  // write is on disk, so the text file and the empty table land together.
  if (busy) {
    cancelled = true
    deferred.clear = true
    return
  }
  replaceMeta({ version: 2, pages: pages, bytes: 0, entries: {} })
  resetSkipSample(skips)
  reader = null
  legacy = false
  voided = null
  voidedPages = 0
  invalidateCorpus()
  try {
    fs.writeFileSync(dataFile(), '')
  } catch {
    /* nothing to truncate */
  }
  saveMetaSync()
}

/** How much scanning one uninterrupted slice of the event loop may do.
 *  A slice is a handful of papers or a few hundred offsets, not a whole
 *  66 MB corpus: the async driver yields between slices so every other IPC
 *  channel can be answered while a slow phrase is being looked for. */
const CHUNK_DOCS = 24
const CHUNK_OFFSETS = 512

/** Documents matching `q`, as a resumable scan.
 *
 *  The synchronous wrapper below drives this to completion in one go, which
 *  is what the smoke suite and the differential tests call. The IPC handler
 *  drives the same generator across event-loop turns. There is only one
 *  algorithm here, so the two answers cannot drift apart. */
export function* ftSearchSteps(q: string): Generator<void, FtHit[], void> {
  const needle = q.trim().toLowerCase().replace(/\s+/g, ' ')
  if (needle.length < 2) return []
  // Hand control back before the first file read and the first sort.
  yield
  const m = loadMeta()
  const body = text()
  if (!body) return []
  const sorted = sortedEntries(m)
  const { coverageWords, nearWords } = fullTextQueryWords(needle)
  const hits: FtHit[] = []
  /** Every document already listed, so the broader answers can be appended
   *  after the exact ones without showing a paper twice. */
  const already = new Set<string>()

  /** Offsets only mean anything on the original corpus; the shared rule
   *  slices there and folds whitespace afterwards. Keeping the offset of the
   *  match through that fold lets both result panels mark the word the index
   *  actually found, instead of guessing the first occurrence in the string. */
  const makeHit = (
    docId: string,
    page: number,
    off: number,
    len: number,
    extra?: Pick<FtHit, 'near' | 'terms'>
  ): FtHit => {
    const cut = snippetAroundWithOffset(body, off, len, SNIPPET_BEFORE, SNIPPET_AFTER)
    return {
      docId,
      page,
      snippet: cut.text,
      ...(cut.offset >= 0 ? { matchOffset: cut.offset, matchLength: cut.length } : {}),
      ...extra
    }
  }


  /**
   * Words that are adjacent in the corpus but differ from the query by a
   * separator or one edit. Their offsets come from the words that really
   * occur, so nothing in `body`, `m.entries` or the byte/code-unit anchors
   * is rewritten: docAt, pageOf and makeHit still describe the same text.
   * A folded copy would break that -- offset 100 in a copy is not offset 100
   * in fulltext.dat.
   *
   * `limit` is the room left in MAX_HITS and `skip` holds documents already
   * listed as exact hits, so appending these never crowds out or repeats an
   * exact answer. At least one query word must occur exactly somewhere in
   * the corpus; that is both the anchor the shared rule requires and a cheap
   * way to skip a word-salad query without scanning every paper.
   */
  function* nearHits(limit = MAX_HITS, skip?: Set<string>): Generator<void, FtHit[], void> {
    if (limit <= 0) return []
    const wanted = nearWords
    if (!wanted.length || wanted.length > MAX_NEAR_WORDS) return []
    // A two-letter anchor starts a word in nearly every paper. Walking a
    // window around "te" for all of them kept this synchronous handler busy
    // for over a second on a single keystroke, so anchor only on the words
    // that narrow the search. A query made entirely of short words has no
    // anchor and gets no near answers.
    const candidates = wanted.filter((w) => w.length >= SHORT_WORD_LENGTH)
    // The presence test used to be `body.includes(w)` for every word: up to
    // eight uninterruptible walks of the whole corpus, all before this
    // generator's first yield, on the slowest query path (no exact hit).
    // Slice it the way the rest of the scan slices its work, and stop as
    // soon as every candidate has been seen. Only text inside a document can
    // produce a hit, and nearSpansInWindows searches the same pieces for the
    // anchors, so an occurrence outside every piece could never have added
    // one: the answer stays the same, one slice at a time.
    const seen = new Set<string>()
    let anchorScanned = 0
    for (const [, e] of sorted) {
      if (++anchorScanned % CHUNK_DOCS === 0) yield
      if (seen.size === candidates.length) break
      const piece = body.slice(e.start, e.start + e.len)
      for (const w of candidates) {
        if (!seen.has(w) && piece.includes(w)) seen.add(w)
      }
    }
    const anchors = candidates.filter((w) => seen.has(w))
    if (!anchors.length) return []
    const out: FtHit[] = []
    // The shared rule keeps every hit word within a handful of tokens of an
    // exact anchor word. Tokenising whole papers to find a phrase that can
    // only live next to an anchor costs hundreds of milliseconds on a large
    // corpus, so look at a neighbourhood of each occurrence instead. More
    // than one occurrence matters: a model name like "qwen" can appear in a
    // table on page one and again in the title phrase on page two.
    const nearIn = (piece: string) => nearSpansInWindows(piece, anchors, needle)
    let scanned = 0
    for (const [id, e] of sorted) {
      if (++scanned % CHUNK_DOCS === 0) yield
      if (skip?.has(id)) continue
      const piece = body.slice(e.start, e.start + e.len)
      if (!anchors.some((a) => piece.includes(a))) continue
      const near = nearIn(piece)
      if (!near) continue
      // Spans are relative to this document's slice. Add its start so pageOf
      // and makeHit still read the original corpus, and use the whole
      // matching range so no hit word falls outside the snippet.
      const bounds = spanBounds(near)
      const at = e.start + bounds.at
      out.push(makeHit(id, pageOf(e, at), at, bounds.len, {
        near: true,
        terms: [...new Set(near.map((s) => s.word))]
      }))
      if (out.length >= limit) break
    }
    return out
  }

  // one word: walk the whole corpus with indexOf and map each hit back to its
  // document.  This never slices, so it is one pass over the text. A single
  // word keeps its punctuation: "qwen3.5" is one name, not "qwen3" plus "5".
  if (coverageWords.length === 1) {
    let probes = 0
    for (let at = body.indexOf(needle); at !== -1; at = body.indexOf(needle, at + 1)) {
      if (++probes % CHUNK_OFFSETS === 0) yield
      const found = docAt(sorted, at)
      if (!found) continue
      hits.push(makeHit(found[0], pageOf(found[1], at), at, needle.length))
      if (hits.length >= MAX_HITS) break
      // skip the rest of this document's text
      at = found[1].start + found[1].len
    }
    if (hits.length) return hits
    return yield* nearHits()
  }

  // Several words. The literal phrase is the best answer, but it no longer
  // owns the whole list: a phrase that happens to occur twice in somebody's
  // bibliography used to hide every paper that mentioned the words apart.
  // Exact phrase hits come first, then the coverage answers, then the near
  // ones; every paper is listed at most once.
  //
  // Long terms scan the corpus once per word, using docAt to identify each
  // hit. Short terms then search bounded slices of candidate papers only;
  // the reported offsets and boundary checks always use the original text.
  let phraseProbes = 0
  for (let at = body.indexOf(needle); at !== -1; at = body.indexOf(needle, at + 1)) {
    if (++phraseProbes % CHUNK_OFFSETS === 0) yield
    const found = docAt(sorted, at)
    if (!found) continue
    hits.push(makeHit(found[0], pageOf(found[1], at), at, needle.length))
    already.add(found[0])
    if (hits.length >= MAX_HITS) return hits
    // the rest of this document cannot hold another hit worth listing
    at = found[1].start + found[1].len
  }

  // A bitmask of hit words used to be a 32-bit int: `(1 << 32) - 1 === 0`,
  // so a query with 32 or more words matched nothing at all. The rule is a
  // pure function now, checked with 32 and 33 words on every run.
  //
  // Each word has to begin a word in the corpus. A two-letter token used to
  // be an unqualified substring, so "te" matched the middle of "attention"
  // in nearly every paper and the answer was decided by the other word alone.
  //
  // Long words are sparse, so they are scanned over the whole corpus once.
  // A short word occurs hundreds of thousands of times; walking all of them
  // kept this synchronous handler busy for half a second. Instead it is only
  // looked for inside the documents the long words already selected.
  const occurrences: WordOccurrence[] = []
  const longWords: string[] = []
  const shortWords: string[] = []
  const coverage = coverageWords.slice(0, MAX_COVERAGE_WORDS)
  for (const t of coverage) {
    (t.length >= SHORT_WORD_LENGTH ? longWords : shortWords).push(t)
  }
  let wordProbes = 0
  for (let w = 0; w < longWords.length; w++) {
    if (occurrences.length >= MAX_COVERAGE_OCCURRENCES) break
    const t = longWords[w]!
    for (let at = body.indexOf(t); at !== -1; ) {
      if (occurrences.length >= MAX_COVERAGE_OCCURRENCES) break
      if (++wordProbes % CHUNK_OFFSETS === 0) yield
      if (!wordBoundaryMatch(body, at, t)) {
        at = body.indexOf(t, at + 1)
        continue
      }
      const found = docAt(sorted, at)
      if (!found) {
        at = body.indexOf(t, at + 1)
        continue
      }
      occurrences.push({ docId: found[0], word: w, at })
      at = body.indexOf(t, found[1].start + found[1].len)
    }
  }
  const candidates = longWords.length
    ? docsWithAllWords(occurrences, longWords.length)
    : new Map(sorted.map(([id, e]) => [id, e.start]))
  for (let s = 0; s < shortWords.length; s++) {
    if (occurrences.length >= MAX_COVERAGE_OCCURRENCES) break
    const t = shortWords[s]!
    const word = longWords.length + s
    let candidatesSeen = 0
    let sliceUnits = 0
    for (const [id] of candidates) {
      if (occurrences.length >= MAX_COVERAGE_OCCURRENCES) break
      if (++candidatesSeen % CHUNK_DOCS === 0) yield
      const e = m.entries[id]!
      const end = e.start + e.len
      // `want` is an upper bound on the slice: the last entry cannot take the
      // tail past the end of the corpus. Ask for a turn before the copy, not
      // after it, so the long synchronous block is never the copy itself.
      const want = e.len + t.length - 1
      if (sliceUnits + want > MAX_SEARCH_SLICE_UNITS_PER_STEP) {
        sliceUnits = 0
        yield
      }
      sliceUnits += want
      // An absent token must not rescan the rest of the corpus once per
      // candidate. Keep the old start < end rule, including the tiny tail
      // needed for a match starting at the last code unit of this entry.
      const piece = body.slice(e.start, end + t.length - 1)
      for (let local = piece.indexOf(t); local !== -1; local = piece.indexOf(t, local + 1)) {
        if (++wordProbes % CHUNK_OFFSETS === 0) yield
        const at = e.start + local
        if (!wordBoundaryMatch(body, at, t)) continue
        occurrences.push({ docId: id, word, at })
        break
      }
    }
  }
  for (const [id, at] of docsWithAllWords(occurrences, coverage.length)) {
    if (already.has(id)) continue
    const e = m.entries[id]!
    hits.push(makeHit(id, pageOf(e, at), at, coverage[0]!.length))
    already.add(id)
    if (hits.length >= MAX_HITS) break
  }
  // The words may be scattered across a page, while the paper the reader
  // actually wanted has them adjacent with a hyphen and one typo. Append
  // those near hits after the exact ones: both answers stay visible, and the
  // near ones say so on the card. Nothing is replaced, and an exact hit is
  // never shown twice under two labels. A list that already hit the cap has
  // no room left, so the window scan is not worth starting at all.
  if (hits.length >= MAX_HITS) return hits
  const extra = yield* nearHits(MAX_HITS - hits.length, already)
  hits.push(...extra)
  return hits
}

/** Drive the same scan to completion without yielding. The smoke suite and
 *  the differential tests call `ftSearch` synchronously, so this signature
 *  stays a plain array rather than becoming a promise. */
export function ftSearch(q: string): FtHit[] {
  const it = ftSearchSteps(q)
  let r = it.next()
  while (!r.done) r = it.next()
  return r.done ? r.value : []
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
let searchGeneration = 0

/** Drive the same scan across event-loop turns. `textAsync` moves the first
 *  66 MB read off the event loop and `loadMetaAsync` moves the first parse of
 *  the offset table with it; by the time the generator starts, `text()` and
 *  `loadMeta()` both answer from the cache and no slice owns the process for
 *  long. A newer query abandons the old one at the next slice: the renderer
 *  already drops stale answers, so stopping the work early changes no answer. */
export async function ftSearchAsync(q: string): Promise<FtHit[]> {
  // Check the raw length before the normalising regex: a phrase that is
  // longer than any readable query is also a huge pattern for every
  // `indexOf` over the corpus.
  if (!isWithinLength(q, MAX_SEARCH_QUERY)) return []
  const needle = q.trim().toLowerCase().replace(/\s+/g, ' ')
  if (needle.length < 2) return []
  const mine = ++searchGeneration
  const corpusAt = corpusGeneration.value
  await Promise.all([textAsync(), loadMetaAsync()])
  if (mine !== searchGeneration) return []
  // A budget change, clear or finished build may void the corpus during those
  // two reads. `blob` is then null, and `ftSearchSteps` would reach `text()`'s
  // synchronous door for the whole corpus. Read again through the same libuv
  // flight, which now carries the current generation.
  if (corpusGeneration.value !== corpusAt) await textAsync()
  const it = ftSearchSteps(q)
  let r = it.next()
  while (!r.done) {
    if (mine !== searchGeneration) return []
    await nextTurn()
    // A newer query can land while this slice is yielding the event loop.
    // Recheck before running another synchronous CHUNK_DOCS-sized step:
    // the loop-top check would only stop it one slice later.
    if (mine !== searchGeneration) return []
    r = it.next()
  }
  return r.done ? r.value : []
}
