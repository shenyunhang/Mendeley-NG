import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Doc } from '../../shared/types'
import { pdfNameFailure, pdfNames, type PdfNameListing } from '../../shared/pdfNameListing'
import type { ReattachMatchRow } from '../../shared/reattachPlan'
import { MAX_PDF_LISTING_ENTRIES } from '../../shared/readBudget'
import { isWithinLength, MAX_EXPORT_PATH_LENGTH } from '../../shared/ipcInputCaps'

/** Mendeley Desktop keeps every PDF flat in one folder, named
 *  "<authors> - <year> - [<something> - ]<title>.pdf".  Nothing in the file
 *  name references the document uuid, and the local database that would have
 *  the mapping is SQLCipher-encrypted, so the only way to attach a PDF to its
 *  record is to match on the title. */

/** Match key for a title. CJK letters are kept: a library of Chinese papers
 *  used to produce an empty key for every one of them, so no local PDF could
 *  ever be attached. Same character class as the citation key stem (175). */
const KEY = (s: string) =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
    .slice(0, 120)

interface ParsedName {
  file: string
  full: string
  title: string
  year?: number
  authors?: string
}

export function parseName(name: string): ParsedName {
  const base = name.replace(/\.pdf$/i, '')
  const parts = base.split(' - ')
  // title is always the last segment; year is the second when it looks like one
  const title = parts[parts.length - 1] ?? base
  let year: number | undefined
  if (parts.length >= 2 && /^\d{4}$/.test(parts[1].trim())) {
    year = Number(parts[1].trim())
  }
  return { file: name, full: name, title, year, authors: parts[0] }
}

export interface MatchResult {
  matched: number
  total: number
  unmatchedFiles: string[]
}

const NO_MATCH: MatchResult = { matched: 0, total: 0, unmatchedFiles: [] }

/**
 * The directory listing is the only disk work in a match, and a Mendeley
 * folder holds thousands of PDFs. `readdirSync` inside the sync path (or
 * inside the library write queue's synchronous mutator) stalled the main
 * process on every pull and every re-match. Read it once, asynchronously,
 * and hand the names to the pure rule below. A missing or unreadable folder
 * is still answered, but as a *verdict* rather than as a bare empty list: a
 * sync can finish with the metadata it pulled, while a pass that clears
 * `localPdf` on every row must know that the folder was not actually read.
 * See shared/pdfNameListing.ts.
 */
async function listPdfNames(pdfDir: string): Promise<PdfNameListing> {
  try {
    // `withFileTypes` is what keeps a directory called "something.pdf" out:
    // a bare name filter would offer it as a PDF to open.
    const entries = await fsp.readdir(pdfDir, { withFileTypes: true })
    const names = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
      .map((e) => e.name)
    // A truncated success answer would let `pdf:reattach` clear `localPdf`
    // for the papers whose names were dropped. An oversized folder is a read
    // failure, so the existing verdict keeps the destructive pass from running.
    if (names.length > MAX_PDF_LISTING_ENTRIES) {
      return pdfNameFailure(new Error('pdf folder listing exceeded its ceiling'))
    }
    return pdfNames(names)
  } catch (error) {
    return pdfNameFailure(error)
  }
}

/**
 * One directory listing per concurrent burst, never a cached answer.
 *
 * A pull, the trash list, a restore, the PDF re-attach and the import preview
 * can all ask for the same flat Mendeley folder in the same second. Each used
 * to start its own `readdir` of thousands of Dirents, even though the four
 * answers would be identical and would all be thrown away in the same tick.
 * Sharing only the *in-flight* promise removes the duplicate scan without a
 * time-based cache: a PDF written after one burst ended must be visible to
 * the next one, so there is deliberately nothing to invalidate.
 *
 * The factory is pure so the sharing rule can be tested with a controlled
 * reader; production wires it to `listPdfNames` below.
 */
export function createPdfNameFlights<T>(
  read: (dir: string) => Promise<T>,
  empty?: T
) {
  const inFlight = new Map<string, Promise<T>>()
  return {
    read(dir: string): Promise<T> {
      if (!dir) return Promise.resolve(empty !== undefined ? empty : ([] as unknown as T))
      const held = inFlight.get(dir)
      if (held) return held
      const answer = read(dir)
      inFlight.set(dir, answer)
      const release = () => {
        if (inFlight.get(dir) === answer) inFlight.delete(dir)
      }
      // `then` with both branches, not `finally`: a rejected reader must not
      // leave an unhandled rejection on a derived promise, and the entry has
      // to be dropped on failure as well so the next caller can retry.
      void answer.then(release, release)
      return answer
    },
    pending(): number {
      return inFlight.size
    }
  }
}

const pdfNameFlights = createPdfNameFlights(listPdfNames)

/** Tolerant reader for pulls, trash lists and import previews: an unreadable
 *  folder behaves like an empty one, so the rest of the answer still lands. */
export function readPdfNames(pdfDir: string): Promise<string[]> {
  if (!pdfDir) return Promise.resolve([])
  // `pdfDir` comes from the tolerant config read, which only checks the
  // type. The OS dialogs and config:set bound the very same key before
  // it reaches the filesystem; do the same here so the directory string
  // never becomes an in-flight Map key, a readdir argument or a path.join
  // operand. The tolerant caller keeps its ordinary empty answer.
  if (!isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH)) return Promise.resolve([])
  return pdfNameFlights.read(pdfDir).then((listing) => listing.names)
}

/** Destructive passes ask for the verdict instead. It shares the very same
 *  in-flight readdir, so checking it costs no second directory scan. */
export function readPdfNamesStrict(pdfDir: string): Promise<PdfNameListing> {
  if (!pdfDir) return Promise.resolve(pdfNames([]))
  // An empty name list would let `pdf:reattach` clear every localPdf path.
  // Answer with the existing failure verdict so the destructive pass stops
  // at reattachListingError, exactly like a dropped network share does.
  if (!isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH)) {
    return Promise.resolve(pdfNameFailure(new Error('pdf folder path exceeded its ceiling')))
  }
  return pdfNameFlights.read(pdfDir)
}

/**
 * Attach localPdf paths onto docs in place. Two passes: exact (normalised
 * title + year), then title-only for whatever is left, which rescues records
 * whose year is missing or off by one. No IO: the caller supplies the list
 * of names, so a queued write can match without touching the disk again.
 */
export function matchPdfFiles(docs: ReattachMatchRow[], pdfDir: string, files: string[]): MatchResult {
  // One path.join per matched paper. The other writers of this key already
  // refuse an over-long config value; matchPdfFiles is a pure rule with no
  // caller that can clean it, so the same domain lives at the join itself.
  if (!pdfDir || !isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH) || !files.length) return NO_MATCH
  const parsed = files.map(parseName)

  const byTitleYear = new Map<string, string>()
  const byTitle = new Map<string, string>()
  for (const p of parsed) {
    const k = KEY(p.title)
    if (!k) continue
    if (p.year) {
      const key = k + '|' + p.year
      if (!byTitleYear.has(key)) byTitleYear.set(key, p.file)
    }
    if (!byTitle.has(k)) byTitle.set(k, p.file)
  }

  const used = new Set<string>()
  for (const d of docs) {
    const k = KEY(d.title ?? '')
    if (!k) continue
    let hit = d.year ? byTitleYear.get(k + '|' + d.year) : undefined
    if (!hit) hit = byTitle.get(k)
    if (hit) {
      d.localPdf = path.join(pdfDir, hit)
      used.add(hit)
    }
  }
  // Count distinct files actually attached, not documents: several records
  // can share one title and land on the same PDF, and counting documents made
  // the panel say things like "6000 / 5245".
  return {
    matched: used.size,
    total: files.length,
    unmatchedFiles: files.filter((f) => !used.has(f)).slice(0, 200)
  }
}

/** The async form for callers that are not inside a queued write. */
export async function attachPdfsAsync(docs: Doc[], pdfDir: string): Promise<MatchResult> {
  return matchPdfFiles(docs, pdfDir, await readPdfNames(pdfDir))
}

/**
 * The synchronous form is kept for the smoke run's pure checks and tests.
 * Production IPC handlers use `readPdfNames()` + `matchPdfFiles()` instead.
 */
export function attachPdfs(docs: Doc[], pdfDir: string): MatchResult {
  if (!pdfDir || !fs.existsSync(pdfDir)) return NO_MATCH
  try {
    const names = fs
      .readdirSync(pdfDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf'))
      .map((e) => e.name)
    // The async production listing calls `pdfNameFailure` above this ceiling
    // because a truncated success would clear `localPdf` for the dropped
    // names. The synchronous smoke/test form must answer "no match" for the
    // same folder rather than materialising the entire listing.
    if (names.length > MAX_PDF_LISTING_ENTRIES) return NO_MATCH
    return matchPdfFiles(docs, pdfDir, names)
  } catch {
    return NO_MATCH
  }
}
