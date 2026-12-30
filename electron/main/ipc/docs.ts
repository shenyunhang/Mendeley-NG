import { ipcMain } from 'electron'
import fs from 'node:fs'

const fsp = fs.promises

import { ensureClient } from '../library'
import { recordCitationCounts } from '../citationCounts'
import { fetchAnonymousCitationCounts, isCitationLookupDoi } from '../citationCountSources'
import { lookup, resolveIdentifier } from '../lookup'
import { getWin } from '../window'
import { documentDoi } from '../../../src/lib/documentSourceLinks'
import { matchPdfFiles, parseName, readPdfNames } from '../pdfindex'
import { pdfNameFor } from '../pdfname'
import { indexAdded } from '../ftops'
import { DEFAULT_PDF_DIR, libraryDocById, loadConfig, queueLibraryWrite } from '../store'
import { writeUniquePdfAsync } from '../../../shared/uniquePdfPath'
import { patchedRow } from '../../../shared/patchedRow'
import { applyFolderAnswer } from '../../../shared/folderPatchAnswer'
import { addFolderId, removeFolderId } from '../../../shared/folderMembership'
import { safeSend } from '../../../shared/safeSend'
import { createLookupFlights, lookupAnswerKey } from '../../../shared/lookupFlights'
import { createResolveFlights, resolveAnswerKey } from '../../../shared/resolveFlights'
import { createLookupCountsAnswers } from '../../../shared/lookupCountsAnswer'
import { settledWork, takeSettled } from '../../../shared/settledWork'
import { ignoreFailure, FAILURE } from '../../../shared/failures'
import {
  assertCloudInput,
  CLOUD_INPUT_REFUSED,
  IMPORT_PDF_TOO_LARGE,
  isCloudAnswerAllowed,
  isCloudIdAllowed,
  isCloudPatchAllowed,
  isFolderPatchAllowed,
  isIdentifierPairAllowed,
  isImportPdfSizeAllowed,
  isWithinLength,
  MAX_EXPORT_PATH_LENGTH,
  MAX_SEARCH_QUERY
} from '../../../shared/ipcInputCaps'
import type { CitationCountEntry, Doc, MetaCandidate } from '../../../shared/types'

/** Opening the details pane repeatedly used to start a fresh five-request
 *  lookup for the same paper every time, and every answer re-ran the count
 *  write and its push. One key per (id, doi, title, year) coalesces the in-flight
 *  copies, bounds the concurrent ones and keeps a short LRU of candidates. */
const lookupFlights = createLookupFlights<MetaCandidate[]>()
/** Only in-flight copies of one identifier resolve share a promise; an empty
 *  answer is a network state the reader has to be able to retry. */
const resolveFlights = createResolveFlights<MetaCandidate[]>()
/** The count rows a lookup computed, kept out of the candidate answer. */
interface CountsAnswer {
  docId: string
  entries: CitationCountEntry[]
}
const lookupCounts = createLookupCountsAnswers<CountsAnswer>()

/** The local write is not part of the cached answer, but it has to stay on
 *  every path to that answer. A first lookup whose queued write failed, whose
 *  anonymous source returned a 429 or whose window closed during the push
 *  still cached its candidates; returning those early used to freeze the
 *  pane's "never queried" line with no way to retry. `changedCitationSlots`
 *  makes the ordinary repeat a no-op write, so this costs one cheap queue
 *  turn and no extra request. */
async function publishLookupCounts(answer: CountsAnswer | null): Promise<void> {
  if (!answer || !answer.entries.length) return
  try {
    // One queued write for every answer from this lookup, each under its own
    // source. A missing source is left alone, not cleared.
    const recorded = await recordCitationCounts(answer.docId, answer.entries)
    if (recorded.length) {
      // The table is already written. A window destroyed between getWin()
      // and send must not turn this successful write into the warning below,
      // which would send the reader looking at the wrong disk path.
      safeSend(() =>
        getWin()?.webContents.send('citationCounts:changed', { docId: answer.docId, entries: recorded })
      )
    }
  } catch (e) {
    // The candidate list is still an answer even if this disk write failed;
    // the name goes to the log, not to the reader's error line.
    console.warn('[mendeley-ng] could not record the citation counts:', String(e))
  }
}

/** The answer side of the PATCH door. A network reply is not an input the
 *  renderer chose, but it is merged into library.json and crosses IPC on its
 *  way back, so it answers to the same shape and text ceilings. The refusal
 *  text is the stable ASCII marker the renderer's failure classifier already
 *  knows; a truncated row would be a different document. */
function acceptCloudAnswer<T>(answer: T): T {
  if (!isCloudAnswerAllowed(answer)) throw new Error(CLOUD_INPUT_REFUSED)
  // The walk above bounds keys, strings and numbers but not the character
  // domain of the answer's own id. `folder:patch`, `folder:delete` and the
  // sync's `uploaded` rows all ask `isCloudIdAllowed` before acting on one;
  // a PATCH/create answer with `id: '../x'` would otherwise be appended to
  // `lib.folders` and written to library.json by a door its own input side
  // refuses. Absent ids stay absent for the channels that do not use them.
  const id = (answer as { id?: unknown } | null)?.id
  if (id !== undefined && !isCloudIdAllowed(id)) throw new Error(CLOUD_INPUT_REFUSED)
  return answer
}

export function registerDocsIpc() {
  ipcMain.handle('doc:patch', async (_e, id: string, body: Record<string, unknown>) => {
    // Both shapes become one cloud request body and then one merged row in the
    // whole-library write. Refusing them here keeps an unbounded field edit
    // from turning into an unbounded stringify on the main thread.
    assertCloudInput(isCloudIdAllowed(id) && isCloudPatchAllowed(body))
    const c = ensureClient()
    const updated = acceptCloudAnswer(await c.patchDocument(id, body))
    // The queued write gives an empty base when library.json does not exist
    // yet: the cloud PATCH has already succeeded, so its result must be
    // persisted even on a machine that has never synced or whose cache was
    // deleted. `replaceDoc` cannot add a missing row, so append the reply
    // itself in that case. Rows are replaced, never edited in place.
    await queueLibraryWrite((_lib, draft) => {
      // One row by id, not a scan of the whole cached library per PATCH.
      const found = draft.docById(id)
      const row = patchedRow(found, updated)
      if (found) draft.replaceDoc(id, () => row)
      else draft.addDoc(row)
    })
    return updated
  })

  // Mendeley has no hard delete for documents: they go to the trash and can be
  // restored.  Probed against the live API to confirm the route is
  // POST /trash/{id}/restore; POST /documents/{id}/restore returns
  // "No service found for your request".
  ipcMain.handle('doc:trash', async (_e, id: string) => {
    assertCloudInput(isCloudIdAllowed(id))
    const c = ensureClient()
    await c.trashDocument(id)
    // The last single-row write that still filtered the whole table. The
    // draft's id index finds the row without walking 5,700 records and its
    // `writes` counter tells `libraryWriteChanged` the table changed without
    // comparing every other row again. A miss answers `false` and counts no
    // write, exactly as a filter that matched nothing did.
    await queueLibraryWrite((_lib, draft) => {
      draft.removeDoc(id)
    })
    return { ok: true }
  })

  ipcMain.handle('trash:list', async () => {
    // Trashing a document does not delete its local PDF.  The bin returns
    // bare cloud records with no localPdf, so the same title-based pass the
    // library uses runs here: without it "open this paper" in the bin would
    // always land on the details, even for a file sitting on this disk.
    const cfg = loadConfig()
    // The directory listing does not depend on the cloud answer. Start it
    // before the network round trip so opening the bin on a weak connection
    // pays the larger of the two waits rather than their sum; the shared
    // in-flight readdir still means a concurrent pull does not scan twice.
    // `settledWork` holds a refused readdir as a value: a failed cloud call
    // used to abandon the promise, which then arrived as a global
    // "the library did not change" banner on top of the real failure.
    const namesReady = cfg.pdfDir ? settledWork(readPdfNames(cfg.pdfDir)) : null
    const c = ensureClient()
    const docs = await c.listTrash()
    if (cfg.pdfDir && namesReady) matchPdfFiles(docs, cfg.pdfDir, takeSettled(await namesReady))
    return docs
  })

  ipcMain.handle('trash:restore', async (_e, id: string) => {
    assertCloudInput(isCloudIdAllowed(id))
    const c = ensureClient()
    // The queued mutator is a synchronous block, so the folder listing is
    // read outside it. Restoring a paper whose row already names a PDF is
    // the common case (trashing never deletes the file), and enumerating
    // thousands of filenames for a match that cannot run was pure waste.
    // The listing also does not depend on the cloud answer: start it before
    // the network round trip, so a slow restore pays the larger of the two
    // waits. `settledWork` holds a refused readdir as a value, otherwise a
    // failed cloud call would leave the abandoned promise as an unhandled
    // rejection. The queued write still decides the row from its own fresh
    // snapshot; a race that changes the row can only leave `names` empty,
    // which the match treats as no answer, never as a wrong answer.
    const pdfDir = loadConfig().pdfDir
    const existing = libraryDocById(id)
    const namesReady = pdfDir && !existing?.localPdf
      ? settledWork(readPdfNames(pdfDir))
      : null
    const restored = acceptCloudAnswer(await c.restoreDocument(id))
    // The cloud answer alone leaves the disk behind. A restore that only
    // changes React state makes the next incremental pull disagree with the
    // screen: the main process treats library.json as the truth, so the row
    // the renderer still holds is mistaken for a local addition while the
    // disk keeps saying it was never put back.
    // The queued write reads the fresh snapshot and keeps its syncedAt: a
    // restore is a local edit, not a completed pull, so the incremental
    // watermark must not move.
    let doc: Doc = { ...restored }
    const needsMatch = !restored.localPdf && !existing?.localPdf
    const names = needsMatch && namesReady ? takeSettled(await namesReady) : []
    await queueLibraryWrite((_lib, draft) => {
      // The queued write decides the row from its own fresh snapshot: a star
      // or tag edited while the restore was in flight lives in that row.
      const found = draft.docById(id)
      // The cloud reply carries the whole row and usually echoes exactly the
      // values the fresh snapshot already holds. An unconditional spread made
      // `replaceDoc` count a write, and `libraryWriteChanged` then stringified
      // and atomically renamed the entire twelve-megabyte library for a
      // restore that changed nothing. `patchedRow` hands back the same row in
      // that case; a real difference still merges into the fresh snapshot.
      doc = patchedRow(found, restored)
      // Trashing never removes the local PDF, but a bare cloud record has no
      // localPdf. Match it by title the same way the bin list does, so the
      // restored paper opens offline on the first click again.
      if (!doc.localPdf && pdfDir) {
        const row = { ...doc }
        matchPdfFiles([row], pdfDir, names)
        doc = row
      }
      // One indexed cell write, or one append; no full-table map per restore.
      if (found) draft.replaceDoc(id, () => doc)
      else draft.addDoc(doc)
    })
    return doc
  })

  ipcMain.handle('trash:purge', async (_e, id: string) => {
    assertCloudInput(isCloudIdAllowed(id))
    const c = ensureClient()
    await c.purgeDocument(id)
    return { ok: true }
  })

  ipcMain.handle(
    'folder:add',
    async (_e, folderId: string, docId: string) => {
      assertCloudInput(isCloudIdAllowed(folderId) && isCloudIdAllowed(docId))
      const c = ensureClient()
      await c.addToFolder(folderId, docId)
      await queueLibraryWrite((_lib, draft) => {
        // A folder move touches exactly one row; walking all 5,700 to find it
        // made a batch of moves quadratically expensive on the main process.
        draft.replaceDoc(docId, (d) => addFolderId(d, folderId))
      })
      return { ok: true }
    }
  )

  ipcMain.handle(
    'folder:remove',
    async (_e, folderId: string, docId: string) => {
      assertCloudInput(isCloudIdAllowed(folderId) && isCloudIdAllowed(docId))
      const c = ensureClient()
      await c.removeFromFolder(folderId, docId)
      await queueLibraryWrite((_lib, draft) => {
        // Symmetry with folder:add: a row that is already out of the folder
        // is a no-op answer, and keeping its identity lets the draft skip the
        // whole-library write instead of paying it once per row in a batch.
        draft.replaceDoc(docId, (d) => removeFolderId(d, folderId))
      })
      return { ok: true }
    }
  )

  ipcMain.handle(
    'folder:patch',
    async (_e, id: string, body: { name?: string; parent_id?: string | null }) => {
      assertCloudInput(isCloudIdAllowed(id) && isFolderPatchAllowed(body))
      const c = ensureClient()
      const f = acceptCloudAnswer(await c.patchFolder(id, body))
      await queueLibraryWrite((lib) => {
        // A no-op answer must not replace the folders array: the write queue
        // compares row identity and would stringify the whole library for a
        // rename the cloud merely echoed. See shared/folderPatchAnswer.ts.
        lib.folders = applyFolderAnswer(lib.folders, f)
      })
      return f
    }
  )

  ipcMain.handle('folder:delete', async (_e, id: string) => {
    assertCloudInput(isCloudIdAllowed(id))
    const c = ensureClient()
    await c.deleteFolder(id)
    await queueLibraryWrite((lib) => {
      lib.folders = lib.folders.filter((x) => x.id !== id && x.parent_id !== id)
    })
    return { ok: true }
  })

  ipcMain.handle('folder:create', async (_e, name: string) => {
    assertCloudInput(isWithinLength(name, MAX_SEARCH_QUERY))
    const c = ensureClient()
    const f = acceptCloudAnswer(await c.createFolder(name))
    await queueLibraryWrite((lib) => {
      lib.folders = [...lib.folders, f]
    })
    return f
  })

  ipcMain.handle('doc:create', async (_e, body: Record<string, unknown>) => {
    assertCloudInput(isCloudPatchAllowed(body))
    const c = ensureClient()
    const doc = acceptCloudAnswer(await c.createDocument(body))
    await queueLibraryWrite((_lib, draft) => {
      draft.addDoc(doc)
    })
    return doc
  })

  ipcMain.handle('meta:lookup', async (_e, docId: string) => {
    assertCloudInput(isCloudIdAllowed(docId))
    // A read-only question. The old editable copy deep-cloned every row
    // before this find, so opening the details pane paid 13–24 ms cloning a
    // 12 MB cache to locate one document. Never mutate what the snapshot
    // returns.
    const doc = libraryDocById(docId)
    if (!doc) return []
    // Only the candidate list is cached. The timestamp, the anonymous counts,
    // the queued write and the push stay on the path *to* that answer, because
    // `fetchedAt` takes part in the citation-count equality rule and the pane
    // says when the number was read. The key carries the DOI, title and year,
    // so editing any of them through `doc:patch` naturally misses; Crossref's
    // title query filters candidates by publication year too.
    const key = lookupAnswerKey(docId, documentDoi(doc)?.id, doc.title, doc.year)
    const candidates = await lookupFlights.answer(key, async () => {
      // The cached DOI is enough to ask OpenAlex and Semantic Scholar; neither
      // depends on the Crossref answer, so all requests run at once and a slow
      // source costs its own timeout instead of adding to the pane's wait.
      const cachedDoi = documentDoi(doc)?.id
      const fetchedAt = new Date().toISOString()
      const [candidates, anonymousCounts] = await Promise.all([
        lookup(doc),
        isCitationLookupDoi(cachedDoi)
          ? fetchAnonymousCitationCounts(cachedDoi, fetchedAt)
          : Promise.resolve<CitationCountEntry[]>([])
      ])
      // Only the DOI-matched candidate describes THIS document. The title
      // candidates are other people's works, so their counts must never be
      // written under docId. Crossref's own DOI is the exact identifier its
      // count belongs to; the cached one is a fallback for a response that
      // omitted it.
      const own = candidates.find((c) => c.from === 'crossref-doi')
      const doi = own?.patch.identifiers?.doi ?? cachedDoi
      const answers: CitationCountEntry[] = [...anonymousCounts]
      if (isCitationLookupDoi(doi) && own?.citationCount !== undefined) {
        answers.push({ count: own.citationCount, source: 'crossref', doi, fetchedAt })
      }
      lookupCounts.remember(key, { docId, entries: answers })
      return candidates
    })
    // A coalesced in-flight answer and a hit on the candidate LRU both pass
    // through here, so the retry button can repair a write that never landed.
    await publishLookupCounts(lookupCounts.for(key))
    return candidates
  })

  /** Add a paper by pasting a DOI, an arXiv id or a title.  Mendeley's catalogue
   *  needs a token, but the whole thing is still useful without one: the DOI
   *  then falls back to Crossref, which is anonymous. */
  ipcMain.handle('meta:resolve', async (_e, value: string) => {
    // The value goes into two catalogue URLs, and the renderer's ceiling
    // only bounds the wait, not the payload. The two search channels use
    // the same bound and the same "empty answer means refused" convention.
    if (!isWithinLength(value, MAX_SEARCH_QUERY)) return []
    let bearer: string | undefined
    try {
      bearer = await ensureClient().bearer()
    } catch (e) {
      // No token, a failed refresh or a network error all degrade to the
      // anonymous Crossref path. Name the swallowed failure so "not logged
      // in" and "refresh did not land" stay distinguishable in the counts.
      ignoreFailure(FAILURE.catalogueBearerOptional, e)
    }
    const key = resolveAnswerKey(value, !!bearer)
    return resolveFlights.answer(key, () => resolveIdentifier(value, bearer))
  })

  ipcMain.handle(
    'doc:importPdf',
    async (_e, name: string, bytes: ArrayBuffer, ids: { doi?: string; arxiv?: string }) => {
      // The renderer skips an oversized file before reading it, but the bytes
      // still cross this boundary on their own: a `File` whose size changed
      // between the drop and the read, or any caller of the channel, has to
      // be refused before `Buffer.from` copies it and the cloud upload runs.
      // The verdict is a stable ASCII string the import pool classifies into
      // a sentence in the reader's language.
      if (!isWithinLength(name, MAX_EXPORT_PATH_LENGTH)) throw new Error('file name too long')
      if (!isImportPdfSizeAllowed(bytes?.byteLength)) throw new Error(IMPORT_PDF_TOO_LARGE)
      // A byteLength property alone says nothing about the value's shape:
      // `Buffer.from` would throw a native TypeError that the import pool's
      // isImportPdfTooLargeError cannot classify into the reader's sentence.
      if (!(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes))) throw new Error(IMPORT_PDF_TOO_LARGE)
      // The guessed identifiers are the only unbounded text left in this
      // channel; they land in a cloud PATCH and then in library.json.
      assertCloudInput(isIdentifierPairAllowed(ids))
      const c = ensureClient()
      const buf = Buffer.from(bytes)
      // The local directory does not depend on the cloud answer. Its mkdir
      // overlaps the upload instead of adding one more disk wait after it;
      // the held answer is only unwrapped at the point the old code waited,
      // so a rejected upload cannot leave an unhandled rejection behind.
      const cfg = loadConfig()
      const dir = cfg.pdfDir || DEFAULT_PDF_DIR
      // The other consumers of pdfDir ask this domain before any fs or path
      // call. Here the upload creates a cloud record first, and the held mkdir
      // is only unwrapped much later: an out-of-domain folder would leave an
      // orphan record behind and the reader would retry into a second one.
      if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) throw new Error('pdf folder path exceeded its ceiling')
      const dirReady = settledWork(fsp.mkdir(dir, { recursive: true }))
      const created = acceptCloudAnswer(await c.createDocumentFromFile(name, buf))
      // The server reads metadata out of the PDF itself — title, authors, year
      // and identifiers all come back filled in for a real paper, and that is
      // far better than anything the file name can tell us.  Only fall back to
      // the "author - year - title.pdf" shape when extraction found nothing,
      // otherwise the patch would overwrite a correct title with a worse one.
      const base = name.replace(/\.pdf$/i, '')
      const p = parseName(name)
      const patch: Record<string, unknown> = {}
      if (!created.title || created.title === base) {
        if (p.title && p.title !== base) patch.title = p.title
        if (p.year) patch.year = p.year
      }
      // doi/arxiv are ignored at the top level; they live under identifiers
      const ident: Record<string, string> = { ...(created.identifiers ?? {}) }
      if (ids?.doi && !ident.doi) ident.doi = ids.doi
      if (ids?.arxiv && !ident.arxiv) ident.arxiv = ids.arxiv
      if (
        ident.doi !== created.identifiers?.doi ||
        ident.arxiv !== created.identifiers?.arxiv
      ) {
        patch.identifiers = ident
      }
      let doc = created
      if (Object.keys(patch).length) {
        try {
          // `patch.identifiers` was spread from the POST /documents answer,
          // not from the renderer: only the guessed `ids` pair crossed the
          // IPC door. Ask the same PATCH body rule as doc:patch and
          // doc:create before the server answer's keys and strings reach a
          // cloud request and then library.json. A refusal is folded into
          // the existing named warning below, because the PDF is local and
          // the record already exists.
          assertCloudInput(isCloudPatchAllowed(patch))
          doc = acceptCloudAnswer(await c.patchDocument(created.id, patch))
        } catch (e) {
          // A rejected guess is not worth failing the import over: the PDF is
          // local and the record exists. It is worth a named line in the main
          // process, though — otherwise the paper keeps a weaker title and a
          // worse local file name with no trace of why the guess was dropped.
          console.warn('[mendeley-ng] doc:importPdf metadata patch was refused:', e)
        }
      }
      // keep a local copy next to the rest of the library so it opens without
      // another round trip to the cloud
      takeSettled(await dirReady)
      const wanted = pdfNameFor(doc, name, cfg.pdfNameTemplate)
      // Two papers can legitimately want the same file name. Overwriting the
      // first PDF with the second used to leave one paper pointing at the
      // other's bytes; when every candidate is taken we skip the local copy
      // rather than clobber one. The claim is atomic, so two concurrent
      // imports cannot both be handed the same free name.
      if (buf.length) {
        const dest = await writeUniquePdfAsync(dir, wanted, buf)
        if (dest) {
          doc.localPdf = dest
          doc.file_attached = true
        }
      }
      await queueLibraryWrite((_lib, draft) => {
        if (!draft.hasDoc(doc.id)) draft.addDoc(doc)
      })
      void indexAdded(doc)
      return doc
    }
  )
}
