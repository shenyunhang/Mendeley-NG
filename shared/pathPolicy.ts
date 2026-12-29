import path from 'node:path'
import { isSavedSearchScope } from './savedSearchScope'
import { isSkyMode, MAX_SAVED_SEARCHES, MAX_SAVED_VIEWS, type AppConfig } from './types'
import { isAllowedColWidth } from './colWidthCaps'
import { isAllowedFontSize } from './fontSize'
import { isAllowedPageBudget } from './fullTextPages'
import { isAllowedPaneWidth } from './paneBounds'
import { MAX_CONFIG_BYTES } from './readBudget'
import {
  isWithinLength,
  MAX_CLOUD_ID_LENGTH,
  MAX_EXPORT_PATH_LENGTH,
  MAX_PDF_NAME_TEMPLATE,
  MAX_SEARCH_QUERY
} from './ipcInputCaps'

/**
 * The trust boundary between the renderer and the file system.
 *
 * The renderer is sandboxed with `contextIsolation`, but everything it sends
 * over IPC is still untrusted input: a compromised or merely buggy renderer
 * can name any path it likes.  Three places used to take those names at face
 * value -- the `mendeley://pdf` protocol handler would fetch any file on the
 * machine, `export:leave` would join an unchecked relative name onto the
 * export folder, and `shell:openExternal` would hand any scheme to the OS.
 *
 * The rules live here rather than in the handlers so they can be exercised
 * with fixed inputs.  `platform` is injected for the same reason: a Windows
 * path comparison is case-insensitive and uses `\`, and a test must be able
 * to prove that on any runner.
 */
type Platform = 'win32' | 'posix'

const host = (): Platform => (process.platform === 'win32' ? 'win32' : 'posix')
const api = (p: Platform) => (p === 'win32' ? path.win32 : path.posix)
const fold = (s: string, p: Platform) => (p === 'win32' ? s.toLowerCase() : s)

/** The key a library PDF path is compared under. Exported so a caller can
 *  build one Set for the whole library and let canServePdf answer membership
 *  in constant time instead of resolving every known file on each request. */
export function pdfPathKey(file: string, platform: Platform = host()): string {
  return fold(api(platform).resolve(file), platform)
}

/** True when `candidate` is `root` itself or lives underneath it.
 *  Both sides are resolved first, so `..` segments and mixed separators
 *  cannot be used to name a sibling of the root. */
export function isPathWithin(
  root: string,
  candidate: string,
  platform: Platform = host()
): boolean {
  if (typeof root !== 'string' || typeof candidate !== 'string') return false
  if (!root || !candidate) return false
  const p = api(platform)
  if (!p.isAbsolute(root) || !p.isAbsolute(candidate)) return false
  const r = fold(p.resolve(root), platform)
  const c = fold(p.resolve(candidate), platform)
  const prefix = r.endsWith(p.sep) ? r : r + p.sep
  return c === r || c.startsWith(prefix)
}

/** Resolve a renderer-supplied relative name inside `root`, or refuse it.
 *  Returns null for absolute paths, drive-relative names such as `C:foo`,
 *  UNC paths, NUL bytes, and anything that resolves outside the root. */
export function resolveInside(
  root: string,
  rel: string,
  platform: Platform = host()
): string | null {
  if (typeof root !== 'string' || typeof rel !== 'string') return null
  if (!root || !rel || rel.includes('\0')) return null
  const p = api(platform)
  if (p.isAbsolute(rel) || p.parse(rel).root) return null
  const joined = p.resolve(root, rel)
  return isPathWithin(root, joined, platform) ? joined : null
}

/** The external URL rule lives in its own module because the renderer needs
 *  it too, and this file's `node:path` import cannot go into the browser
 *  bundle. Re-exported so the main process keeps its one existing import. */
export { isSafeExternalUrl } from './externalUrl'

/**
 * May the custom protocol serve this file?
 *
 * A PDF is either inside one of the library's roots, most commonly `pdfDir`,
 * or is a file the library itself has recorded as an attachment (a paper
 * reattached from somewhere else on the disk).  Checking the roots first
 * keeps the common case free of a library.json read.  A request for
 * `token.json`, a browser profile or any other file is refused.
 */
export function canServePdf(
  input: {
    candidate: string
    roots: readonly (string | undefined | null)[]
    knownFiles?: readonly (string | undefined | null)[]
    knownSet?: ReadonlySet<string>
  },
  platform: Platform = host()
): boolean {
  const { candidate } = input
  if (typeof candidate !== 'string' || !candidate ||
      !isWithinLength(candidate, MAX_EXPORT_PATH_LENGTH) || candidate.includes('\0')) return false
  const p = api(platform)
  if (!p.isAbsolute(candidate)) return false
  const wanted = fold(p.resolve(candidate), platform)
  // The candidate now shares the path domain its two siblings below use, so
  // `p.resolve`/`fold` cannot be handed a megabyte string by a new caller.
  // `roots` comes from the
  // deliberately tolerant config read and `knownFiles` from library.json.
  // `isPathWithin` resolves both sides on every call: one pdf.js range
  // request (or one row of a 20,000-file export plan) used to pay a
  // `p.resolve` over a megabyte-long root. Both sides now read the same
  // path domain the OS dialog answers and config:set writes already use.
  for (const root of input.roots) {
    if (isWithinLength(root, MAX_EXPORT_PATH_LENGTH) && root &&
        isPathWithin(root, candidate, platform)) return true
  }
  if (input.knownSet?.has(wanted)) return true
  for (const file of input.knownFiles ?? []) {
    if (isWithinLength(file, MAX_EXPORT_PATH_LENGTH) && file &&
        pdfPathKey(file, platform) === wanted) return true
  }
  return false
}

/**
 * `satisfies Record<keyof AppConfig, true>` is the point: adding a config
 * field without deciding whether the renderer may write it is a type error,
 * not a silently ignored key.  Unknown keys are dropped rather than merged
 * into the file, so an old or hostile client cannot persist arbitrary data.
 */
const CONFIG_KEYS = {
  pdfDir: true,
  lastSync: true,
  fontSize: true,
  language: true,
  savedSearches: true,
  theme: true,
  skyMode: true,
  pdfContinuous: true,
  cols: true,
  colWidths: true,
  pdfNameTemplate: true,
  views: true,
  citeStyle: true,
  paneLeft: true,
  paneRight: true,
  ftPages: true,
  exportDir: true,
  sort: true,
  syncOnStart: true,
  syncPdfsOnSync: true,
  dupeIgnores: true,
  window: true,
  openPaperIds: true,
  activePaperId: true,
  recentSearches: true
} satisfies Record<keyof AppConfig, true>

const NUMERIC = new Set<string>(['fontSize', 'paneLeft', 'paneRight', 'ftPages'])
const TEXT = new Set<string>([
  'pdfDir',
  'lastSync',
  'theme',
  'skyMode',
  'language',
  'pdfNameTemplate',
  'citeStyle',
  'exportDir'
])
const FLAGS = new Set<string>(['pdfContinuous', 'syncOnStart', 'syncPdfsOnSync'])
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * The array and object keys used to be accepted on their outermost type only:
 * `Array.isArray(value)` said nothing about the elements, and
 * `typeof value === 'object'` said nothing about the fields. A config write
 * has to persist shapes the rest of the app can read, so the nested values are
 * checked here too. These are deliberately value-shape checks, not type
 * assertions: `unknown` stays `unknown` until it has passed.
 */
function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}
function isString(v: unknown): v is string {
  return typeof v === 'string'
}
/** Lists in config are small and their members are short labels: column keys,
 *  saved filters, document ids in one ignored-duplicate group. The list caps
 *  were already here; the member caps stop one hand-edited config from making
 *  the synchronous `config:set` write a multi-megabyte string on the main
 *  thread and from turning every later `cols.includes` into a long scan. */
const MAX_CONFIG_TEXT = 500
const MAX_CONFIG_LIST_ITEMS = 64
const MAX_CONFIG_IGNORE_GROUPS = 1000
/** A single patch may not carry more UTF-8 bytes than `loadConfig` can read
 *  back. The read side caps config.json at MAX_CONFIG_BYTES; `dupeIgnores`
 *  alone allowed ~12 MB of legal shape, so one `config:set` could write a
 *  file that the next `loadConfig` refused and quietly replaced with the
 *  fallback (theme, language, column widths and window bounds all lost).
 *  Keep the patch well under the read cap, leaving room for the rest of a
 *  config that was already large. `[推断]` No config-size telemetry exists;
 *  256 KiB is several times the largest legitimate patch in this repository. */
const MAX_CONFIG_PATCH_BYTES = Math.min(256 * 1024, MAX_CONFIG_BYTES)
function configValueBytes(value: unknown): number {
  const text = JSON.stringify(value)
  return text === undefined ? 0 : new TextEncoder().encode(text).byteLength
}
const MAX_WINDOW_COORDINATE = 100_000
/** The saved tab bar and the cloud id cap are one number. Exporting it lets
 *  the renderer refuse to build a tab bar that config validation would later
 *  reject whole, instead of silently dropping every tab on the next launch. */
export const MAX_OPEN_PAPERS = 50
/** The saved-id cap and the cloud-id cap are one number, so a paper a view
 *  can name is a paper the cloud channels can act on. */
const MAX_PAPER_ID_LENGTH = MAX_CLOUD_ID_LENGTH

function isConfigText(v: unknown, cap: number): boolean {
  return isString(v) && v.length <= cap
}
function isShortStringArray(v: unknown, maxItems: number, maxLength: number): boolean {
  return (
    Array.isArray(v) &&
    v.length <= maxItems &&
    v.every((s) => isConfigText(s, maxLength))
  )
}
function isDupeIgnoreGroups(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    v.length <= MAX_CONFIG_IGNORE_GROUPS &&
    v.every((group) => isShortStringArray(group, MAX_CONFIG_LIST_ITEMS, MAX_PAPER_ID_LENGTH))
  )
}
/** A saved window rectangle is compared with the display's work area. A
 *  finite but astronomical number has no useful meaning there, and persisting
 *  one makes every later restore do pointless arithmetic. A left-hand monitor
 *  legitimately has negative x/y, so only the two sizes must be positive. */
function isAllowedWindowNumber(v: unknown): boolean {
  return isFiniteNumber(v) && Math.abs(v) <= MAX_WINDOW_COORDINATE
}
function isAllowedWindowSize(v: unknown): boolean {
  return isFiniteNumber(v) && v > 0 && v <= MAX_WINDOW_COORDINATE
}

/** A tab id is a document id from the local library, not a path or a blob.
 *  Both caps keep a hand-edited config from growing without bound; a config
 *  from an older version has neither key at all. */
function isOpenPaperIds(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_OPEN_PAPERS &&
    v.every((id) => isString(id) && id.length > 0 && id.length <= MAX_PAPER_ID_LENGTH)
  )
}
function isPaperId(v: unknown): v is string {
  return isString(v) && v.length <= MAX_PAPER_ID_LENGTH
}
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** The four nested object values are written verbatim by `saveConfig` and
 *  walked by `configWriteNeeded`'s deep comparison on every preference write.
 *  Checking only their named fields left every extra key free: one edited
 *  `window` or saved search could carry an unbounded blob (and its own
 *  `__proto__` own key from JSON.parse), which the top-level CONFIG_KEYS
 *  whitelist cannot see. The whitelist itself bounds the key count. */
function hasOnlyKeys(v: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(v)
  return own.length <= keys.length &&
    own.every((k) => !FORBIDDEN.has(k) && keys.includes(k))
}
const WINDOW_KEYS = ['x', 'y', 'width', 'height', 'maximized'] as const
const SORT_KEYS = ['key', 'dir'] as const
const SAVED_SEARCH_KEYS = ['id', 'name', 'query', 'folderId', 'starred', 'filters', 'scope'] as const
const SAVED_VIEW_KEYS = ['id', 'name', 'cols'] as const

/** window: x/y inside a plausible desktop range, width/height positive and
 *  bounded, maximized a boolean when present. */
export function validWindow(v: unknown): boolean {
  if (!isPlainObject(v) || !hasOnlyKeys(v, WINDOW_KEYS)) return false
  if (
    !isAllowedWindowNumber(v.x) ||
    !isAllowedWindowNumber(v.y) ||
    !isAllowedWindowSize(v.width) ||
    !isAllowedWindowSize(v.height)
  ) return false
  return v.maximized === undefined || typeof v.maximized === 'boolean'
}

/** colWidths: each column width is inside the range the renderer clamps to.
 *  The keys are column ids, so the set cannot outgrow `cols` (64). Without
 *  that gate this was the only collection key with no item count: one
 *  hand-edited object made the synchronous `config:set` stringify and the
 *  `configWriteNeeded` deep comparison walk an unbounded number of keys. */
function validColWidths(v: unknown): boolean {
  if (!isPlainObject(v)) return false
  const keys = Object.keys(v)
  return keys.length <= MAX_CONFIG_LIST_ITEMS &&
    keys.every((k) => !FORBIDDEN.has(k) && isAllowedColWidth(v[k]))
}

/** sort: exactly { key: short string, dir: 1 | -1 }. */
function validSort(v: unknown): boolean {
  return isPlainObject(v) && hasOnlyKeys(v, SORT_KEYS) &&
    isConfigText(v.key, MAX_PAPER_ID_LENGTH) &&
    (v.dir === 1 || v.dir === -1)
}

/** One saved search: id/name/query strings, a nullable folder, a boolean
 *  starred, an optional list of string filters and an optional scope. Older
 *  configs may omit starred/folderId/scope, so those are allowed to be absent;
 *  a present scope must name one of the scopes the selector can hold. */
function validSavedSearch(v: unknown): boolean {
  if (!isPlainObject(v) || !hasOnlyKeys(v, SAVED_SEARCH_KEYS)) return false
  if (!isConfigText(v.id, MAX_PAPER_ID_LENGTH) ||
      !isConfigText(v.name, MAX_CONFIG_TEXT) ||
      !isConfigText(v.query, MAX_SEARCH_QUERY)) return false
  if (v.folderId !== undefined && v.folderId !== null &&
      !isConfigText(v.folderId, MAX_PAPER_ID_LENGTH)) return false
  if (v.starred !== undefined && typeof v.starred !== 'boolean') return false
  if (v.filters !== undefined &&
      !isShortStringArray(v.filters, MAX_CONFIG_LIST_ITEMS, MAX_CONFIG_TEXT)) return false
  if (v.scope !== undefined && !isSavedSearchScope(v.scope)) return false
  return true
}

/** One view: id, name and an ordered list of column keys. */
function validSavedView(v: unknown): boolean {
  return isPlainObject(v) && hasOnlyKeys(v, SAVED_VIEW_KEYS) &&
    isConfigText(v.id, MAX_PAPER_ID_LENGTH) &&
    isConfigText(v.name, MAX_CONFIG_TEXT) &&
    isShortStringArray(v.cols, MAX_CONFIG_LIST_ITEMS, MAX_PAPER_ID_LENGTH)
}

/** An oversized list is dropped rather than truncated here, exactly like
 *  `isRecentSearches`: the writer owns the ordering rule, and quietly
 *  cutting someone's saved searches would lose data without saying so. */
function isSavedSearchArray(v: unknown): boolean {
  return Array.isArray(v) && v.length <= MAX_SAVED_SEARCHES && v.every(validSavedSearch)
}
function isSavedViewArray(v: unknown): boolean {
  return Array.isArray(v) && v.length <= MAX_SAVED_VIEWS && v.every(validSavedView)
}

/** Recent terms are short non-empty strings, and the list cannot grow past
 *  the same cap the renderer uses. An oversized hand-edited config is dropped
 *  rather than truncated here: the writer owns the ordering rule. */
function isRecentSearches(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    v.length <= 12 &&
    v.every((s) => isString(s) && s.trim().length >= 2 && s.length <= 120)
  )
}

/** Keep only the keys and value shapes a config file can actually hold.
 *  `undefined` is skipped rather than written, because callers that restore
 *  a snapshot legitimately pass it for a key that was never set. */
export function safeConfigPatch(raw: unknown): Partial<AppConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, unknown> = {}
  let patchBytes = 0
  // Walk the whitelist, not the caller's object. `config:set` hands the
  // renderer's patch straight to this function and `saveConfig` then writes
  // synchronously on the main thread; a hand-edited config.json (bounded by
  // MAX_CONFIG_BYTES) reaches `restoreConfigAnswer` the same way. Only the
  // 25 CONFIG_KEYS can survive, so enumerating the caller's key list first
  // allocated a string array proportional to its key count and then dropped
  // every extra key. The whitelist is a fixed shape, so the work is bounded
  // without a second cap or a new rejection path.
  for (const key of Object.keys(CONFIG_KEYS)) {
    if (FORBIDDEN.has(key) || !(key in CONFIG_KEYS)) continue
    const value = (raw as Record<string, unknown>)[key]
    if (value === undefined) continue
    if (value === null || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') continue
    if (NUMERIC.has(key)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      // fontSize scales the root size of every rem in the window, so a
      // finite but absurd number is not a safe patch either. The other three
      // numeric keys have their own shared ranges: writing a value the
      // renderer or the index builder would immediately clamp leaves the
      // config file and the running app describing the same entry with two
      // different numbers.
      if (key === 'fontSize' && !isAllowedFontSize(value)) continue
      if (key === 'ftPages' && !isAllowedPageBudget(value)) continue
      if (key === 'paneLeft' && !isAllowedPaneWidth(value, 'left')) continue
      if (key === 'paneRight' && !isAllowedPaneWidth(value, 'right')) continue
    } else if (TEXT.has(key)) {
      if (typeof value !== 'string') continue
      // `config:set` writes synchronously on the main thread, and a rename
      // template is expanded once per local PDF. Drop an oversized one rather
      // than persisting a string that would cost that on every later rename.
      if (key === 'pdfNameTemplate' && !isWithinLength(value, MAX_PDF_NAME_TEMPLATE)) continue
      if ((key === 'pdfDir' || key === 'exportDir') && !isWithinLength(value, MAX_EXPORT_PATH_LENGTH)) continue
      // The citation style and the last-sync marker are short labels, but
      // they were the only TEXT keys with no bound at all: `saveConfig`
      // writes them synchronously and `restoreConfigAnswer` copies them to
      // the renderer on every launch. Use the same 500-character shape the
      // saved-view and saved-search names already use.
      if ((key === 'citeStyle' || key === 'lastSync') && !isWithinLength(value, MAX_CONFIG_TEXT)) continue
      if (key === 'theme' && value !== 'dark' && value !== 'light' && value !== 'system') continue
      if (key === 'skyMode' && !isSkyMode(value)) continue
      if (key === 'language' && value !== 'zh' && value !== 'en') continue
    } else if (FLAGS.has(key)) {
      if (typeof value !== 'boolean') continue
    } else if (key === 'cols') {
      if (!isShortStringArray(value, MAX_CONFIG_LIST_ITEMS, MAX_PAPER_ID_LENGTH)) continue
    } else if (key === 'dupeIgnores') {
      if (!isDupeIgnoreGroups(value)) continue
    } else if (key === 'savedSearches') {
      if (!isSavedSearchArray(value)) continue
    } else if (key === 'views') {
      if (!isSavedViewArray(value)) continue
    } else if (key === 'recentSearches') {
      if (!isRecentSearches(value)) continue
    } else if (key === 'colWidths') {
      if (!validColWidths(value)) continue
    } else if (key === 'sort') {
      if (!validSort(value)) continue
    } else if (key === 'window') {
      if (!validWindow(value)) continue
    } else if (key === 'openPaperIds') {
      if (!isOpenPaperIds(value)) continue
    } else if (key === 'activePaperId') {
      if (!isPaperId(value)) continue
    } else {
      continue
    }
    // The shape rules bound each key individually; this one bounds their sum
    // against the byte ceiling the read side will enforce on the next launch.
    // Drop the oversized key rather than truncating it, exactly as every
    // other shape rule here does.
    const bytes = configValueBytes(value)
    if (patchBytes + bytes > MAX_CONFIG_PATCH_BYTES) continue
    patchBytes += bytes
    out[key] = value
  }
  return out as Partial<AppConfig>
}
