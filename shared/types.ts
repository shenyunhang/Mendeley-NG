import type { SavedSearchScope } from './savedSearchScope'

export interface Author {
  first_name?: string
  last_name?: string
}

/** A document as Mendeley returns it with `view=all`.  Without that view the
 *  API silently omits citation_key / file_attached / folder_uuids, which is
 *  exactly the trap the old Python scripts fell into. */
export interface Doc {
  id: string
  title?: string
  abstract?: string
  authors?: Author[]
  year?: number | null
  source?: string
  doi?: string
  arxiv?: string
  /** Where Mendeley actually keeps doi / arxiv / pmid; PATCHing them at the
   *  top level is accepted with a 200 and then silently dropped. */
  identifiers?: {
    doi?: string
    arxiv?: string
    pmid?: string
    isbn?: string
    issn?: string
    scopus?: string
    sgr?: string
    pui?: string
  }
  citation_key?: string
  file_attached?: boolean
  folder_uuids?: string[]
  created?: string
  last_modified?: string
  type?: string
  pages?: string
  volume?: string
  issue?: string
  publisher?: string
  /** The link the reader saved on purpose. */
  url?: string
  /** Where Mendeley keeps the links it collected when the paper was added
   *  (arXiv PDF pages, publisher pages). It is not `url`: a paper can have a
   *  full `websites` list and an empty `url`, which is why the details pane
   *  derives its source links separately. */
  websites?: string[]
  keywords?: string[]
  /** The three per-user flags.  All three are writable and come back with
   *  `view=all`, unlike `keywords`, which is publisher metadata. */
  tags?: string[]
  starred?: boolean
  read?: boolean
  /** Catalogue fields the editable form never drew. The details pane lists
   *  them read-only under 全部字段; they are not part of any PATCH body.
   *  `notes` here is a cloud field on one record, not the local note kept in
   *  notes.json. */
  accessed?: string
  month?: number
  day?: number
  city?: string
  genre?: string
  source_type?: string
  institution?: string
  series?: string
  medium?: string
  notes?: string
  editors?: Author[]
  profile_id?: string
  authored?: boolean
  confirmed?: boolean
  hidden?: boolean
  private_publication?: boolean
  /** filled in by us, not by Mendeley */
  localPdf?: string
}

export interface Folder {
  id: string
  name: string
  parent_id?: string | null
  document_count?: number
}

export interface Library {
  docs: Doc[]
  folders: Folder[]
  syncedAt: string
}

export interface Annotation {
  id: string
  docId: string
  page: number
  type: 'highlight' | 'note'
  color: string
  /** normalised rects in PDF coordinate space, 0..1 */
  rects: { x: number; y: number; w: number; h: number }[]
  text?: string
  note?: string
  created: string
  /** Mendeley's id, once this has been pushed to the cloud */
  remoteId?: string
  /** Positions in absolute PDF points, the unit Mendeley stores them in.
   *  Present for anything that came from (or went to) the cloud; used in
   *  preference to `rects` because it does not depend on the page being
   *  rendered at a particular size. */
  pos?: PdfPos[]
}

/** One rectangle on one page, in PDF points (72 per inch). */
export interface PdfPos {
  page: number
  x: number
  y: number
  w: number
  h: number
}

/** An annotation as Mendeley returns it. */
export interface CloudAnnotation {
  id: string
  document_id: string
  type: 'highlight' | 'sticky_note' | 'note'
  text?: string
  filehash?: string
  profile_id?: string
  privacy_level?: string
  created?: string
  last_modified?: string
  positions?: {
    top_left: { x: number; y: number }
    bottom_right: { x: number; y: number }
    page: number
  }[]
}

/** One result offered by a metadata lookup, ready to be patched onto a doc. */
export interface MetaCandidate {
  from: 'crossref-doi' | 'crossref' | 'arxiv' | 'catalog'
  /** 0..1 similarity against the document's current title */
  score: number
  title: string
  patch: Partial<Doc>
  /** Crossref's inbound citation count for this candidate. It deliberately
   *  stays OUT of `patch`: a candidate is applied with `doc:patch`, and
   *  Mendeley has no citation-count field, so the value is recorded in the
   *  local citation-count table instead of being sent to the cloud. */
  citationCount?: number
}

/** Sources that answer an inbound citation count without any account, API key
 *  or OAuth token. Google Scholar has no official API; Mendeley's
 *  `view=stats` needs a token and answers `reader_count`, a different
 *  quantity, so neither belongs here. */
export const CITATION_COUNT_SOURCES = ['crossref', 'openalex', 'semantic-scholar'] as const
export type CitationCountSource = (typeof CITATION_COUNT_SOURCES)[number]

/**
 * Which answer the column draws and sorts on when a paper has several.
 * Crossref stays first so a table written by the earlier single-source
 * version keeps showing exactly the number it showed before; the details
 * pane lists every source with its own number and moment.
 */
export const CITATION_COUNT_PRIORITY: readonly CitationCountSource[] = CITATION_COUNT_SOURCES

/**
 * One locally cached inbound citation count. Mendeley's `reader_count` (users
 * who saved the paper) is a different quantity; these are citation counts:
 * Crossref's `is-referenced-by-count`, OpenAlex's `cited_by_count`, and
 * Semantic Scholar's `citationCount`. The three are not comparable with each
 * other, so the source travels with the number.
 *
 * A changing, third-party number does not belong on `Doc`: a full sync
 * replaces every cached row with its cloud answer.
 */
export interface CitationCountEntry {
  count: number
  source: CitationCountSource
  doi: string
  /** ISO timestamp of the response that supplied the count. */
  fetchedAt: string
}

/** One paper's answers, keyed by source. A missing key means "no answer yet",
 *  which is not the same as zero citations. */
export type CitationCountsForDocument = Partial<Record<CitationCountSource, CitationCountEntry>>
export type CitationCountsTable = Record<string, CitationCountsForDocument>

/** One accepted lookup answer on the `citationCounts:changed` channel. */
export interface CitationCountChange {
  docId: string
  entries: CitationCountEntry[]
}

/** A single-paper lookup sends one change; a bounded refresh sends the whole
 *  write batch in one message, in the batch's arrival order. The single shape
 *  stays so `meta:lookup` and the renderer's small answer do not grow a
 *  one-element array for every details-pane lookup. */
export type CitationCountsChanged =
  | CitationCountChange
  | { changes: readonly CitationCountChange[] }

/** The one answer the list column and its sort key use. Pure so the renderer
 *  and the main process agree without duplicating the order. */
export function primaryCitationCount(
  counts: CitationCountsForDocument | undefined
): CitationCountEntry | undefined {
  if (!counts) return undefined
  for (const source of CITATION_COUNT_PRIORITY) {
    const entry = counts[source]
    if (entry) return entry
  }
  return undefined
}

/** One bounded beat of the full-library citation-count refresh. `recorded`
 *  counts source answers that actually landed in the local table, not the
 *  number of requests that were made. */
export interface CitationRefreshProgress {
  done: number
  total: number
  recorded: number
}

/** The answer to one refresh press or one command-line run. A stopped run
 *  reports the prefix that was already written and never claims the rest. */
export interface CitationRefreshResult extends CitationRefreshProgress {
  failed: number
  stopped: boolean
}

/**
 * The counts behind a finished pull, sent as data rather than a sentence.
 *
 * `message` is kept for the main-process smoke run and for logs, but the
 * renderer builds its line from `summary` through the interface dictionary:
 * a Chinese sentence pushed over IPC cannot be translated, and a reader in
 * English mode used to see the whole sync row stay Chinese.
 */
export interface SyncSummary {
  kind: 'incremental' | 'full' | 'demo'
  /** Rows the cloud said had changed; only meaningful for an incremental pull. */
  changed?: number
  docs: number
  folders: number
  pdfMatched?: number
  pdfTotal?: number
  trash: number
}

export interface SyncStatus {
  phase: 'idle' | 'folders' | 'documents' | 'files' | 'pdf' | 'done' | 'error'
  done: number
  total: number
  message?: string
  /** Only present on the final `done` push of a real or demo pull. */
  summary?: SyncSummary
}

/** Progress of the one export that takes the whole library somewhere else.
 *  Copying several thousand PDFs takes long enough that a bar with nothing
 *  behind it looks like a hang, so the count is reported as it goes. */
export interface LeaveProgress {
  phase: 'files' | 'pdf' | 'done'
  done: number
  total: number
  bytes: number
}

/** A named filter, Zotero's "saved search".  Mendeley has no equivalent on
 *  the server, so these live in the local config. */
export interface SavedSearch {
  id: string
  name: string
  query: string
  folderId: string | null
  starred: boolean
  /** Every list filter that was on when the search was saved. `starred` is
   *  kept for configs written before this field existed. */
  filters?: string[]
  /** The scope the question was asked in. Older configs omit it and still
   *  restore to "all", which is what they always did. */
  scope?: SavedSearchScope
}

/** Local preferences.  Shared so the renderer never has to guess the shape. */
/** The language the interface is drawn in. Chinese is the default so an
 *  existing config with no language stays exactly as it was. */
export type Language = 'zh' | 'en'

export const DEFAULT_LANGUAGE: Language = 'zh'

/** 'system' follows the OS light/dark setting and its accent colour.  The
 *  two fixed values keep old configs exactly as their reader left them. */
export type Theme = 'dark' | 'light' | 'system'

export const DEFAULT_THEME: Theme = 'system'

export const SKY_MODES = ['animated', 'still', 'off'] as const
export type SkyMode = (typeof SKY_MODES)[number]
export const DEFAULT_SKY_MODE: SkyMode = 'animated'

export function isSkyMode(value: unknown): value is SkyMode {
  return SKY_MODES.some((mode) => mode === value)
}

export function restoredSkyMode(value: unknown): SkyMode {
  return isSkyMode(value) ? value : DEFAULT_SKY_MODE
}

/** What the OS looks like, as observed by the main process.  The renderer
 *  mirrors `dark` into the palette and `accent` into --accent. */
export interface SystemTheme {
  dark: boolean
  accent: string | null
}

export interface AppConfig {
  pdfDir: string
  lastSync?: string
  /** Base UI font size in CSS px; the OS scale factor is applied on top. */
  fontSize?: number
  /** Interface language; absent means Chinese, which is what older configs
   *  already showed. */
  language?: Language
  savedSearches?: SavedSearch[]
  /** Absent or 'system' follows the OS; the two fixed values pin a palette.
   *  Drives a data attribute on <html> and the title-bar overlay with it. */
  theme?: Theme
  skyMode?: SkyMode
  /** Scroll all pages in one column instead of one page at a time. */
  pdfContinuous?: boolean
  /** Which columns the document table shows, in order. */
  cols?: string[]
  /** Widths the reader has dragged the columns to, in CSS px, keyed by column.
   *  Only the columns that were dragged appear; the rest keep the width their
   *  definition gives them, which is what lets one column take the slack. */
  colWidths?: Record<string, number>
  /** How to name downloaded PDFs.  Placeholders: title, year, authors,
   *  journal, key, type, doi. */
  pdfNameTemplate?: string
  /** Named column layouts.  Unlike a saved search, a view does not filter:
   *  it only decides what the rows look like. */
  views?: SavedView[]
  /** Shape of the citation the copy button puts on the clipboard. */
  citeStyle?: string
  /** Width of the folder tree in CSS px, dragged by the left splitter. */
  paneLeft?: number
  /** Width of the reader as a percentage of the window, dragged by the right
   *  one.  A share rather than a fixed width, so it follows the window. */
  paneRight?: number
  /** How much of each PDF the full-text index reads: a positive number of
   *  leading pages, or `FULL_TEXT_ALL_PAGES` for the whole document. A smaller
   *  budget saves index size at the cost of recall. Changing it drops the
   *  index, because one built for a different budget describes a different
   *  corpus. An absent key means the default, all pages. */
  ftPages?: number
  /** Where the last export was written.  The save dialog starts here next
   *  time, so exporting is not a hunt through the tree every time. */
  exportDir?: string
  /** Sort the reader last asked for.  A key that is no longer a sort key is
   *  dropped on the way back in, so the arrow always lands on a real column. */
  sort?: { key: string; dir: 1 | -1 }
  /** Pull from the cloud once on start-up.  On unless switched off: a library
   *  only refreshed when somebody remembers to press the button is a library
   *  stale by whatever was done on the other machine.  Failures stay quiet —
   *  the cached library is on screen either way. */
  syncOnStart?: boolean
  /** After a pull the reader asked for, bring down the PDFs the cloud has
   *  and this disk does not. On by default: a sync that only refreshed the
   *  metadata was read as "it did not sync the PDFs". The quiet start-up pull
   *  is deliberately not one of those requests, so opening the app does not
   *  start a hundred downloads. */
  syncPdfsOnSync?: boolean
  /** Duplicate groups the reader has said are not duplicates, as the ids of
   *  the papers in each.  Groups are remembered by their papers rather than
   *  by the key the grouping used, because the key is derived: a DOI added
   *  later changes it, and "these two are different papers" stays true. */
  dupeIgnores?: string[][]
  /** Where the window was left.  Kept as a rectangle plus a flag rather than
   *  as the rectangle a maximised window reports, which is the whole screen
   *  and leaves nothing to come back to. */
  window?: {
    x: number
    y: number
    width: number
    height: number
    maximized?: boolean
  }
  /** Papers left open as tabs, in tab order. Only ids are stored: the
   *  records are looked up in the local library on the next start, so a
   *  paper edited, synced or trashed in between cannot come back stale. */
  openPaperIds?: string[]
  /** Which of those tabs was on screen. An id that is no longer in
   *  openPaperIds is ignored by the restore, which falls back to the first. */
  activePaperId?: string
  /** Search terms used recently, newest first. The input offers them as
   *  suggestions so a phrase that took some finding is one press away on the
   *  next start. Bounded and sanitised on the way in; see recentSearches.ts. */
  recentSearches?: string[]
}

/**
 * The page budget that means every page of the PDF, not a leading slice.
 *
 * Zero is not a number of pages, so it cannot collide with the 1..50 range a
 * reader can type. It also survives JSON unchanged, and a config file with no
 * `ftPages` key at all falls back to the same answer. An old on-disk index
 * records its budget as a positive number, so switching to or from this value
 * is detected by the usual budget mismatch and that index is voided.
 */
export const FULL_TEXT_ALL_PAGES = 0

/** The index reads whole PDFs unless the reader asks it not to. Keeping only
 *  the leading pages is an opt-in way to save space, not the starting point. */
export const DEFAULT_FT_PAGES = FULL_TEXT_ALL_PAGES

/**
 * Where Mendeley sends the browser back after authorising.
 *
 * It has to match, character for character, what is typed into the registration
 * form at dev.mendeley.com, which is why it lives here: the guide has to show
 * the reader the exact string to paste, and the in-app flow has to send the
 * exact same one.
 *
 * Nothing needs to listen on this port.  The in-app flow cancels the
 * navigation before it is made, and the CLI script only needs the code out of
 * the address bar.
 */
export const OAUTH_REDIRECT = 'http://localhost:8080/'

/** The one authorization failure that is a wait, not a network or account
 *  problem. Main and the setup sheet must agree on the exact string: the
 *  sheet turns it into its own actionable line instead of a generic one. */
export const AUTH_TIMEOUT_MESSAGE = 'authorization timed out'
export const AUTH_TIMEOUT_MS = 600_000

/** Closing the authorization window is a choice, not a failure. Main and the
 *  setup sheet compare this exact sentinel so the sheet can stay quiet
 *  instead of putting an error under fields the reader closed on purpose. */
export const AUTH_CANCELLED_MESSAGE = 'authorization cancelled'

/** Native file dialogs are drawn by the OS, outside the renderer's translator.
 *  The renderer sends the words it already translated; main keeps its Chinese
 *  defaults for callers that do not pass any (self-checks, older wiring). */
export interface DialogFilterLabels {
  all: string
  pdf: string
  references: string
}

/** Where the project lives.  The menu, the settings panel and the smoke run
 *  all name it, and three copies of an address is three chances for one of
 *  them to be the old one. */
export const PROJECT_URL = 'https://github.com/shenyunhang/Mendeley-NG'

/** How local PDFs are named unless the user says otherwise.  Shared so the
 *  dialog can offer it as the starting point and main can fall back to it. */
export const DEFAULT_PDF_TEMPLATE = '{authors} - {year} - {title}'

/** The two user-grown config lists have a ceiling. Saved searches are matched
 *  against every paper once per sync or edit, and views are drawn into a
 *  floating card, so an unbounded hand-edited config is both a rendering cost
 *  and a silent way to lose the app's responsiveness. Generous enough that
 *  nobody reaches them by using the app; small enough that a corrupt config
 *  cannot put thousands of rows on screen. Shared so the validation rule and
 *  the "cannot save another" message quote the same number. */
export const MAX_SAVED_SEARCHES = 100
export const MAX_SAVED_VIEWS = 50
/** The saved tab bar and the renderer share a limit without importing Node's path module. */
export const MAX_OPEN_PAPERS = 50

/** Progress and size of the full-text index. */
export interface FtStatus {
  indexed: number
  total: number
  building: boolean
  done: number
  /** The budget the index was built with: a positive number of leading pages,
   *  or `FULL_TEXT_ALL_PAGES` when every page was read. */
  pages: number
  bytes: number
  /** Name of the file being read, so a long run shows it is doing something
   *  rather than just that it is not finished. */
  current?: string
  /**
   * Papers the last run could not index, with the reason.  They are the
   * difference between "the word is not in the library" and "the word is in
   * this one paper, which has no text layer", and only the second one is
   * something the reader can act on.
   *
   * Not optional, because a status is never produced without it: a run that
   * read everything has an empty list, and a library that was never indexed
   * has an empty list too.  Leaving it optional let a branch treat "no
   * reasons recorded" and "no reasons shown" as the same question, which is
   * how a finished run came to be described as one that never happened.
   */
  skipped: { name: string; why: string }[]
  /** The real number of papers the last run could not index. `skipped` is a
   *  bounded sample of them, so quoting `skipped.length` as the count made a
   *  library-wide failure look like thirty bad files. Optional for statuses
   *  produced before the count travelled with the sample. */
  skippedTotal?: number
  /**
   * What pdf.js said when it could not start at all, or null.
   *
   * Set only when a run finished having read nothing: one message about the
   * install, rather than five thousand rows in `skipped` that all say the
   * same thing.  A reader that will not start fails on every document
   * identically, so without this the panel lists thirty identical lines and
   * the reader concludes their PDFs are broken.
   */
  reader?: string | null
  /**
   * True when an index exists on disk but was written by a different version
   * of the app and cannot be read.  Without it an update looks like it threw
   * away a build the reader already paid for.
   */
  legacy?: boolean
  /**
   * Which of the two things that void an index actually voided it.
   *
   * One boolean used to cover both, and the panel told a reader who had just
   * changed the page budget that "this update changed how the index is
   * stored" — blaming an upgrade that never happened for their own action,
   * which is worse than saying nothing: it sends them looking for a version
   * to roll back instead of a number to set back.  Only one of the two is
   * something they did, and only that one is something they can undo.
   */
  voided?: 'format' | 'budget' | null
  /** The budget the unreadable index was built with, when the budget is what
   *  changed.  The sentence is only checkable with both answers in it: "the
   *  range changed" is an assertion, "3 pages → all pages" is something to
   *  look at. Zero here means the old index was built for whole documents. */
  voidedPages?: number
}

/** Where the word that found a snippet sits inside it, after whitespace
 *  folding. Optional because cached indexes written before the field existed
 *  still load: the viewer falls back to locating the term in the string. */
export interface HitMark {
  matchOffset?: number
  matchLength?: number
}

/** One place where the query appears in one document. */
export interface FtHit extends HitMark {
  docId: string
  page: number
  snippet: string
  /** True when this came from the near-match fallback, not an exact hit. */
  near?: boolean
  /** Words that actually occur, for marking a near hit in the viewer. */
  terms?: string[]
}

/** One hit inside a document's cached References section. */
export interface RefHit extends HitMark {
  docId: string
  page: number
  snippet: string
  /** True when this came from the near-match fallback, not an exact hit. */
  near?: boolean
  /** Words that actually occur, for marking a near hit in the viewer. */
  terms?: string[]
}

/** A named column layout for the document table. */
export interface SavedView {
  id: string
  name: string
  cols: string[]
}

/** Progress of an auto-update, pushed from main to the renderer. */
export interface UpdateState {
  phase: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'unsupported'
  /** version being offered, when known */
  version?: string
  /**
   * The version that is running right now.
   *
   * Every phase carries it, including the ones with nothing to report.  A
   * check that comes back "已是最新版本" and does not say which version is
   * being called latest answers a question nobody asked: what the reader
   * wanted to know is whether the thing they are running is the thing that
   * was fixed, and that needs both numbers side by side.
   */
  current?: string
  percent?: number
  message?: string
  /**
   * True on a `downloaded` replay when the restart question for this very
   * version was already answered with 稍后.  The main process owns the answer
   * because on macOS the window can close while the app and its staged
   * installer stay alive; a new window otherwise asks the same question
   * again.  Absent means the question is still open.
   */
  deferred?: boolean
}
