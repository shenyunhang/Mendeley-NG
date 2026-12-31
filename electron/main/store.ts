import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Annotation, AppConfig, Doc, Folder, Library } from '../../shared/types'
import { atomicWriteJson } from '../../shared/atomicJson'
import { SKIP_JSON_WRITE, queueJsonTransform } from '../../shared/jsonWriteQueue'
import { annotationTableChanged } from '../../shared/annotationWriteDraft'
import { syncAnswerChanged } from '../../shared/syncWriteChanged'
import { tableEntryChanged } from '../../shared/tableEntryChanged'
import { configWriteNeeded } from '../../shared/configWriteGate'
import { librarySnapshotFromRaw, snapshotStampStillCurrent } from '../../shared/librarySnapshotRead'
import {
  annotationRowIndex,
  annotationScopedRows,
  restoreScopedAnswer,
  scopedAnswerChanged,
  scopedFallbackChanged,
  scopedAnswerIsSame,
  scopedAnswerKeepsRows,
  type AnnotationRowIndex
} from '../../shared/annotationScope'
import {
  createLibraryWriteDraft,
  libraryWriteChanged,
  writeYieldPoints,
  type LibraryWriteDraft
} from '../../shared/libraryWriteDraft'
import { ANNOTATION_REFRESH_DEBOUNCE_MS } from '../../src/lib/timing'
import { normalizeReadingPage } from '../../shared/readingPage'
import { safeSend } from '../../shared/safeSend'
import {
  boundedUtf8,
  isWithinByteCap,
  MAX_CONFIG_BYTES,
  MAX_LOCAL_ANNOTATION_ROWS,
  MAX_LOCAL_NOTES_ROWS,
  MAX_LOCAL_READING_ROWS,
  MAX_LOCAL_TABLE_BYTES
} from '../../shared/readBudget'
import { isCloudIdAllowed, isWithinLength, MAX_NOTE_TEXT } from '../../shared/ipcInputCaps'

/** `userData` does not change while the app runs, and every table read used
 *  to pay a `mkdirSync` syscall just to be told the folder is already there.
 *  Cache the derived path after the first successful call; a call that threw
 *  leaves the cache empty so the next one can try again. */
let dirCache: string | null = null
function dir() {
  if (dirCache) return dirCache
  const d = path.join(app.getPath('userData'), 'library')
  fs.mkdirSync(d, { recursive: true })
  dirCache = d
  return d
}

/** Where the library, the config and the full-text index live. */
export const dataDir = dir

const libFile = () => path.join(dir(), 'library.json')
const annFile = () => path.join(dir(), 'annotations.json')
const cfgFile = () => path.join(dir(), 'config.json')
const notesFile = () => path.join(dir(), 'notes.json')
const readFile = () => path.join(dir(), 'reading.json')

export type Config = AppConfig

function readStoreJson(file: string): unknown {
  // `loadConfig()` is called in the hot path of every PDF guard and handler.
  // The stamp cache makes the common case free, but a hand-edited or half-
  // renamed config must not be read in full on the main thread on a miss.
  const text = boundedUtf8(fs.readFileSync(file), MAX_CONFIG_BYTES)
  if (text === null) throw new Error('config.json is too large')
  // 只跳过文件开头的 UTF-8 BOM，不改变笔记正文里的 U+FEFF。
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
}

/**
 * 严格读取一份本地 JSON 表。文件不存在返回 undefined（JSON.parse 不会
 * 产生这个值）；只要目录项存在，读失败、非法 UTF-8 或语法错误一律抛错，
 * 调用方不能把它当成空表。fatal 解码避免把非法字节悄悄改写成替代字符；
 * TextDecoder 默认剥离文件开头的 BOM，正文里的 U+FEFF 保留。
 */
function readTableJson(file: string, cap = MAX_LOCAL_TABLE_BYTES): unknown {
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // 悬空链接也是已有的目录项，不能把它当作首次运行时的空文件替换。
    if (fs.lstatSync(file, { throwIfNoEntry: false })) throw error
    return undefined
  }
  const text = boundedUtf8(bytes, cap, true)
  // The comment above is a contract: anything that is not a readable table
  // throws, so the caller never mistakes it for a first-run empty file.
  if (text === null) throw new Error('local table is too large or not UTF-8')
  return JSON.parse(text)
}

/** The same trust rules as `readTableJson`, on libuv. A queued
 *  read-modify-write must not read the table synchronously at the chain head,
 *  or the write is off the main thread while the read that feeds it is not. */
async function readTableJsonAsync(file: string): Promise<unknown> {
  let bytes: Buffer
  try {
    bytes = await fsp.readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const stat = await fsp.lstat(file).catch((e: NodeJS.ErrnoException) => {
      if (e?.code !== 'ENOENT') throw error
      return null
    })
    // A dangling symlink is an existing directory entry, not a first run.
    if (stat) throw error
    return undefined
  }
  const text = boundedUtf8(bytes, MAX_LOCAL_TABLE_BYTES, true)
  if (text === null) throw new Error('local table is too large or not UTF-8')
  return JSON.parse(text)
}

/**
 * Mendeley Desktop's own download folder, derived rather than hard-coded so
 * the tree carries no machine-specific paths.
 *
 * Only the Windows layout is verified. On macOS and Linux the same vendor /
 * desktop pair sits under a different application-data root, so those
 * candidates are used only when they already exist on disk; the reader picks
 * the real folder in Settings once. When none exists the default becomes a
 * real, empty directory of our own rather than a path that does not exist:
 * `canServePdf`, the download handlers and `attachPdfs` all treat `pdfDir` as
 * a root, and a missing root makes every library PDF fail the 403 check.
 *
 * The macOS / Linux candidates below are unverified against real installs.
 * They are guesses from the Windows layout, never created and never written
 * to; see the cross-platform caveats in README.
 */
function defaultPdfDir(): string {
  if (process.platform === 'win32') {
    return path.join(
      process.env.LOCALAPPDATA ?? app.getPath('appData'),
      'Mendeley Ltd',
      'Mendeley Desktop',
      'Downloaded'
    )
  }
  // os.homedir(), not app.getPath('home'): this runs at module load, before
  // app.whenReady(), and the less Electron state the default path needs the
  // fewer ways there are for a first start to fail.
  const home = os.homedir()
  const appData = app.getPath('appData')
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(home, 'Library', 'Application Support', 'Mendeley Ltd', 'Mendeley Desktop', 'Downloaded'),
          path.join(home, 'Library', 'Application Support', 'Mendeley Desktop', 'Downloaded')
        ]
      : [
          path.join(home, '.local', 'share', 'data', 'Mendeley Ltd', 'Mendeley Desktop', 'Downloaded'),
          path.join(appData, 'Mendeley Ltd', 'Mendeley Desktop', 'Downloaded')
        ]
  const existing = candidates.find((c) => fs.existsSync(c))
  if (existing) return existing
  let own: string
  try {
    own = path.join(app.getPath('documents'), 'Mendeley NG', 'Downloaded')
  } catch {
    own = path.join(home, 'Mendeley NG', 'Downloaded')
  }
  try {
    fs.mkdirSync(own, { recursive: true })
  } catch {
    /* Documents can be read-only; Settings can still point somewhere writable */
  }
  return own
}

export const DEFAULT_PDF_DIR = defaultPdfDir()

const DEFAULT_FONT_SIZE = 15

/** config.json is small, but `loadConfig()` is called in the hot path of
 *  every PDF guard, dialog and handler. A nanosecond stamp check replaces the
 *  read + BOM check + JSON.parse on a hit, while a hand edit, an atomic
 *  rename or a first run (stamp null) still invalidates on the next call.
 *  Callers get a fresh shallow object so an in-place edit cannot poison the
 *  cache for the rest of the process. */
let configCache: { stamp: string | null; cfg: Config } | null = null

/** The two keys that cannot be absent. Shared with the read-side shape gate
 *  so a hand-edited value dropped there still gets the same default here. */
export function configFallback(): { pdfDir: string; fontSize: number } {
  return { pdfDir: DEFAULT_PDF_DIR, fontSize: DEFAULT_FONT_SIZE }
}

export function loadConfig(): Config {
  const fallback = configFallback()
  const stamp = fileStamp(cfgFile())
  if (configCache?.stamp === stamp) return { ...configCache.cfg }
  try {
    const raw = readStoreJson(cfgFile()) as Record<string, unknown>
    // A hand-edited or half-written config used to overwrite the defaults
    // with `pdfDir: 123` and make path.join throw deep inside a handler.
    if (raw.pdfDir !== undefined && typeof raw.pdfDir !== 'string') delete raw.pdfDir
    if (raw.fontSize !== undefined && typeof raw.fontSize !== 'number') delete raw.fontSize
    const cfg = { ...fallback, ...raw } as Config
    configCache = { stamp, cfg }
    return { ...cfg }
  } catch {
    configCache = { stamp, cfg: fallback }
    return { ...fallback }
  }
}

/** Atomic, like every other write in this file: a process killed mid-write
 *  used to leave half a JSON behind and silently lose every setting.  Kept
 *  inline because the smoke run asserts this exact tmp-then-rename shape.
 *
 *  loadConfig stays deliberately tolerant — it is called all over the main
 *  process — so the write path is where a corrupt config is stopped. */
export function saveConfig(c: Config) {
  // `loadConfig()` reads this same file through MAX_CONFIG_BYTES; letting the
  // trust guard read it through the generic 64 MiB table ceiling would parse
  // and deep-compare a config the reader has already refused. A cap here only
  // rejects what the next read would reject anyway, with the same thrown
  // answer as any other unreadable table.
  const raw = readTableJson(cfgFile(), MAX_CONFIG_BYTES)
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
    throw new Error('config.json 格式不正确，原设置未被替换。')
  }
  // A replay of the setting already on disk is not a write. Skipping here,
  // after the trust guard and after the one read this door already needed,
  // also keeps `configCache`: the old path dropped it on every no-op write
  // and made the next reader parse the file it had just left untouched.
  if (!configWriteNeeded(raw, c)) return
  // `loadConfig` reads this same file through MAX_CONFIG_BYTES. A write that
  // passed that ceiling would make the next read throw and fall back to two
  // default keys, so the setting change would appear to succeed and then
  // quietly reset the whole window. Refuse the write at the source instead;
  // only this process can produce such a file (the patch door bounds its
  // contribution), so the error is a real failure the caller can report.
  const text = JSON.stringify(c, null, 2)
  if (Buffer.byteLength(text, 'utf-8') > MAX_CONFIG_BYTES) {
    throw new Error('config.json is too large')
  }
  const tmp = cfgFile() + '.tmp'
  fs.writeFileSync(tmp, text, 'utf-8')
  fs.renameSync(tmp, cfgFile())
  // A write from this process is the one change the stamp may not see: a
  // same-size config rewritten inside one filesystem timestamp tick keeps
  // mtimeNs, ctimeNs and size, so the cached answer would keep describing
  // the setting that was just replaced. Hand edits still go through the
  // stamp, as they always did.
  configCache = null
}

/**
 * The parsed library, reused only while disk still holds the exact file that
 * was parsed. `library.json` is over twelve megabytes and 35 call sites read
 * it, so a metadata edit used to parse the whole file twice in one handler.
 *
 * This is not the snapshot that made `reading:set` go stale (HANDOFF §4).
 * Every read checks the file's identity, every write drops the entry, and the
 * returned rows are copies: an edit a caller never saves cannot linger here
 * and be handed to the next channel. A second window or a hand edit changes
 * the stamp, so the next read reparses.
 */
let libCache: { stamp: string; lib: Library; byId: Map<string, Doc> } | null = null

function fileStamp(file: string): string | null {
  try {
    const s = fs.statSync(file, { bigint: true })
    // Nanosecond mtime, not the millisecond one: two atomic writes in the
    // same millisecond must not look like the same file.
    return `${s.mtimeNs}:${s.ctimeNs}:${s.size}`
  } catch {
    return null
  }
}

/** The same stamp on libuv, for the read doors that answer over IPC. The
 *  cache is shared with `annotationRows()`, so a highlight drawn in the
 *  renderer and the start-up pass still see one identity of the file. */
async function fileStampAsync(file: string): Promise<string | null> {
  try {
    const s = await fsp.stat(file, { bigint: true })
    return `${s.mtimeNs}:${s.ctimeNs}:${s.size}`
  } catch {
    return null
  }
}

function libStamp(): string | null {
  return fileStamp(libFile())
}

function cloneDoc(d: Doc): Doc {
  const out: Doc = { ...d }
  // The nested containers are copied too. Callers replace `folder_uuids`
  // wholesale today, but a shallow row copy would let an unsaved in-place
  // edit reach the cached object and be handed to the next channel.
  if (d.authors) out.authors = d.authors.map((a) => ({ ...a }))
  if (d.editors) out.editors = d.editors.map((a) => ({ ...a }))
  if (d.identifiers) out.identifiers = { ...d.identifiers }
  if (d.folder_uuids) out.folder_uuids = [...d.folder_uuids]
  if (d.websites) out.websites = [...d.websites]
  if (d.keywords) out.keywords = [...d.keywords]
  if (d.tags) out.tags = [...d.tags]
  return out
}

function libraryCopy(lib: Library): Library {
  return {
    docs: lib.docs.map(cloneDoc),
    folders: lib.folders.map((f) => ({ ...f })),
    syncedAt: lib.syncedAt
  }
}

/**
 * The cached library itself, for callers that only read it.
 *
 * `loadLibrary()` still hands out deep copies for callers that need to edit
 * rows. But a `library:load` reply is serialised by Electron anyway, and every
 * main-side reader here only maps or filters. Copying 5,700 rows first cost
 * 13–24 ms on each of six consecutive reads (`npm run perf`), all of it pure
 * work that is thrown away. Never mutate what this returns;
 * `queueLibraryWrite()` below is the door for edits.
 */
export function loadLibrarySnapshot(): Library | null {
  // The stamp is taken before the read. If the file changes in between, the
  // stamp stored with the answer describes the older file, so the next read
  // misses and reparses instead of serving stale rows as current ones.
  const stamp = libStamp()
  if (stamp === null) {
    libCache = null
    return null
  }
  if (libCache?.stamp === stamp) return libCache.lib
  try {
    // readTableJson decodes with fatal UTF-8: readStoreJson's non-fatal read
    // turned an invalid byte into U+FFFD, JSON.parse still succeeded, and the
    // next write replaced the whole library with the replaced-character text.
    // It also strips a leading BOM and answers undefined for a missing file.
    const raw = readTableJson(libFile())
    // The shape gate is shared with the libuv door below, so a bad table is
    // refused on exactly the same rule whichever channel reads it first.
    const lib = librarySnapshotFromRaw(raw)
    if (!lib) return null
    // The id index is built in the same pass that parses the table and is
    // dropped by exactly the same invalidation points as `lib` itself. A
    // single-document question after a cloud await (download, restore,
    // metadata lookup) used to walk all 5,700 rows on the main process each
    // time; with three download lanes that was one linear scan per paper.
    libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }
    return lib
  } catch {
    libCache = null
    return null
  }
}

/**
 * The same snapshot on libuv, for the two reads that answer over an async
 * boundary: the renderer's first `library:load` and the `mendeley://pdf`
 * guard in front of every pdf.js range request. On a cold start both used
 * to make the main process `readFileSync` + `JSON.parse` the whole table
 * before answering anything else, and a hand edit during a reading session
 * did it again on the very next page turn.
 *
 * One in-flight promise per cold miss keeps concurrent range requests from
 * parsing twelve megabytes each. The answer fills the same `libCache` as the
 * synchronous door, so `libraryDocById`, the write queue and the stamp rule
 * keep one identity of the file. A read that loses a race with a write is
 * still handed back to its caller but does not refill the cache.
 */
/** The snapshot identity a background chain started with, without doing IO.
 *  A queued write replaces `libCache` with a new object (or clears it), so
 *  `===` against this value answers whether an answer computed over an older
 *  snapshot may still fill a cache. Used by the refs candidate stat pool. */
export function currentLibrarySnapshot(): Library | null {
  return libCache?.lib ?? null
}

let libraryReadInFlight: { stamp: string; promise: Promise<Library | null> } | null = null

export async function loadLibrarySnapshotAsync(): Promise<Library | null> {
  const stamp = await fileStampAsync(libFile())
  if (stamp === null) {
    libCache = null
    return null
  }
  if (libCache?.stamp === stamp) return libCache.lib
  // The stamp is part of the flight's identity. A caller that arrives after a
  // queued write must not be handed the answer of a read started for the old
  // stamp: its stamp check above would otherwise have no effect at all.
  if (libraryReadInFlight?.stamp === stamp) return libraryReadInFlight.promise
  const flight: { stamp: string; promise: Promise<Library | null> } = {
    stamp,
    promise: Promise.resolve(null)
  }
  flight.promise = (async () => {
    try {
      const raw = await readTableJsonAsync(libFile())
      const lib = librarySnapshotFromRaw(raw)
      if (!lib) return null
      const after = await fileStampAsync(libFile())
      if (snapshotStampStillCurrent(stamp, after)) {
        libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }
      }
      return lib
    } catch {
      libCache = null
      return null
    } finally {
      if (libraryReadInFlight === flight) libraryReadInFlight = null
    }
  })()
  libraryReadInFlight = flight
  return flight.promise
}

/**
 * One row after an await, without walking the library to find it.
 *
 * The stamp check stays in `loadLibrarySnapshot()`, so a hand edit, another
 * window's write or a queued local write during the await is still seen
 * before the answer is used. This is the read-only counterpart of
 * `queueLibraryWrite`: never mutate the row it returns.
 */
export function libraryDocById(id: string): Doc | null {
  loadLibrarySnapshot()
  return libCache?.byId.get(id) ?? null
}

/** Missing is a valid first run. An existing but unreadable snapshot is not
 * an empty library we can replace. Keep the tolerant reader for config
 * lookups, but distinguish those states at the UI and write boundary. */
export function readLibraryForUpdate(): Library | null {
  const snapshot = loadLibrarySnapshot()
  if (snapshot) return snapshot
  try {
    fs.lstatSync(libFile())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  throw new Error('本地文献库无法读取。请检查 library.json 是否完整或从备份恢复，再重新读取。原文件未被替换。')
}

/** The same "missing is a first run, unreadable is an error" distinction on
 *  the libuv path. `library:load` is the renderer's first invoke; answering
 *  it from the async snapshot keeps the twelve-megabyte cold parse off the
 *  main thread while the error shape stays byte-for-byte what it was. */
export async function readLibraryForUpdateAsync(): Promise<Library | null> {
  const snapshot = await loadLibrarySnapshotAsync()
  if (snapshot) return snapshot
  try {
    await fsp.lstat(libFile())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  throw new Error('本地文献库无法读取。请检查 library.json 是否完整或从备份恢复，再重新读取。原文件未被替换。')
}

/** The deep copy for callers that edit rows (the smoke run and the store's
 *  own tests). IPC write handlers use `queueLibraryWrite()`; read-only
 *  callers use `loadLibrarySnapshot()` and leave the 12 MB copy to the IPC
 *  boundary. */
export function loadLibrary(): Library | null {
  const snapshot = loadLibrarySnapshot()
  return snapshot ? libraryCopy(snapshot) : null
}

/**
 * The deep-copy answer for the few places that still edit rows freely (the
 * store's tests and one-off callers). IPC handlers use the queue instead.
 *
 * `loadLibrary()` deliberately answers null when `library.json` does not exist
 * yet (first start, no token, a cache that was deleted), so a read and the
 * sync watermark keep their meaning. A write is different: a cloud document
 * that has just been created, or a PDF that has just landed on disk, must be
 * persisted even when there is no file to merge into, or the local library
 * would stay empty for ever and the next read would still answer null.
 *
 * This gives those callers an empty library to edit, with the epoch watermark
 * the next pull reads as "do a full sync". The cache/stamp logic above is left
 * untouched: the answer is the same copy `loadLibrary()` hands out, so an
 * edit a caller never saves cannot linger in the cache.
 */
export function ensureLibrary(): Library {
  const snapshot = readLibraryForUpdate()
  return snapshot ? libraryCopy(snapshot) : { docs: [], folders: [], syncedAt: new Date(0).toISOString() }
}

/**
 * The rows just written are the rows on disk, so keep them instead of making
 * the next read parse the same twelve megabytes back again.
 *
 * The stamp is read *after* the rename, from the file this process just
 * named. Dropping the entry unconditionally used to be justified by coarse
 * filesystem clocks, but with the nanosecond stamp a dropped cache is strictly
 * worse: the next `library:load` or `libraryDocById()` synchronously read and
 * parsed the file we had only just serialised, blocking the main process
 * right after every star, flag or field edit. Refilling with the current
 * stamp also makes our own write visible even when the clock is coarse; an
 * external writer still changes the stamp and misses the cache as before.
 */
function rememberLibraryWrite(lib: Library): void {
  const stamp = fileStamp(libFile())
  if (stamp === null) {
    libCache = null
    return
  }
  libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }
}

function writeLibrary(docs: Doc[], folders: Folder[], syncedAt: string) {
  const lib: Library = { docs, folders, syncedAt }
  atomicWriteJson(libFile(), lib, undefined, assertLibraryBytes)
  rememberLibraryWrite(lib)
}

/**
 * A local edit, not a sync.
 *
 * `syncedAt` is the watermark the next incremental pull starts from. Every
 * local write used to stamp it with "now", so trashing a paper, editing a
 * field or dropping a PDF silently told the next pull "everything before
 * this moment is already known" — the 60 s overlap was the only thing left
 * covering changes made on another machine. A cache with no real sync yet
 * gets the epoch, which `sync()` reads as "do a full pull".
 *
 * The synchronous shape is kept for the store's tests and small one-off
 * callers; IPC handlers go through the async queue below.
 */
export function saveLibrary(docs: Doc[], folders: Folder[]) {
  // Only the watermark is needed here. loadLibrary() would deep-copy the
  // whole cached library to read one string.
  const prev = readLibraryForUpdate()
  writeLibrary(docs, folders, prev?.syncedAt ?? new Date(0).toISOString())
}

/**
 * The main-process write queue.
 *
 * `library.json` is over twelve megabytes. Every star, tag, folder move and
 * PDF rename used to serialise it and write it synchronously inside its IPC
 * handler, so the main process stopped answering progress events, config
 * writes and reading positions for the length of the whole write. Doing those
 * writes with `fs.promises` moves the disk wait off the event loop — but a
 * fixed `library.json.tmp` and a "read, edit, write" handler are only safe
 * when writes cannot overlap: two writers would share the temp name, and two
 * captures taken before an await would overwrite each other's edit.
 *
 * So there is exactly one chain. A job runs only after the previous one has
 * renamed its file in place, and a failed job never poisons the chain. The
 * `library:load` reply still goes through the stamp-checked cache, which is
 * refilled from the rows this process just renamed, so a read during a write
 * sees one complete file rather than a half-written one and does not reparse
 * the rows it has just serialised.
 */
let libraryWrites: Promise<void> = Promise.resolve()

function enqueueLibraryWrite<T>(job: () => Promise<T>, openNewBatch = true): Promise<T> {
  // Anything that takes its own place in the chain closes the current edit
  // batch first. Otherwise an edit queued *after* a pull would be merged into
  // the batch *before* it and the pull would overwrite it, silently reversing
  // the order the callers asked for. The batch already scheduled keeps its
  // own captured array, so closing here only stops later edits joining it.
  if (openNewBatch) pendingEdits = null
  const run = libraryWrites.then(job)
  // Keep the chain itself untyped-void so a job's answer cannot leak into the
  // next one's captured state, but still hand that answer back to the caller.
  libraryWrites = run.then(() => {}, () => {})
  return run
}

async function atomicWriteLibraryAsync(lib: Library): Promise<void> {
  const file = libFile()
  const tmp = file + '.tmp'
  // The write phase is the batch's other synchronous block. One turn before
  // the stringify lets the IPC and progress events queued during the mutators
  // settle, and one after the rename hands the next job a fresh turn. These
  // are the two extra points in `writeYieldPoints`, not a gap between edits.
  await new Promise<void>((r) => setImmediate(r))
  // Stringifying stays in this process — a worker thread would cost more than
  // the ten or so milliseconds it takes — but the two disk operations do not.
  const text = JSON.stringify(lib)
  // The library's own read door uses MAX_LOCAL_TABLE_BYTES. The synchronous
  // writer above asks at `atomicWriteJson`; this queued writer has to ask on
  // the same text or a legal large batch leaves an unreadable library.json.
  assertLibraryBytes(text)
  try {
    await fsp.writeFile(tmp, text, 'utf-8')
    await fsp.rename(tmp, file)
  } catch (e) {
    // The shared queue already owns this arm for its destinations. This
    // writer has its own chain and its own `.tmp`, so a busy destination or
    // a full disk must not leave a whole half-written library beside it.
    await fsp.unlink(tmp).catch(() => undefined)
    throw e
  }
  rememberLibraryWrite(lib)
  await new Promise<void>((r) => setImmediate(r))
}

/**
 * Fresh arrays over the cached rows, taken at the head of the queue.
 *
 * This is deliberately not `loadLibrary()`: cloning all 5,700 rows costs
 * 13–24 ms of pure work that the next line throws away again. Rows are shared
 * with the read cache, so a mutator must *replace* the rows it changes rather
 * than edit one in place; every caller below does. Read, mutate and stringify
 * are one synchronous block inside the job, so no other write can slip in
 * between seeing a row and persisting it.
 */
function libraryForWrite(): Library {
  const snapshot = readLibraryForUpdate()
  return snapshot
    ? { docs: [...snapshot.docs], folders: [...snapshot.folders], syncedAt: snapshot.syncedAt }
    // Same first-write answer as ensureLibrary(): a cloud edit that has just
    // succeeded must be persisted even when no cache file exists yet.
    : { docs: [], folders: [], syncedAt: new Date(0).toISOString() }
}

/** One caller's edit, waiting for the next turn of the write chain. */
interface QueuedEdit {
  mutate: (lib: Library, draft: LibraryWriteDraft<Doc>) => void
  resolve: () => void
  reject: (error: unknown) => void
}

/**
 * Edits that arrived before the chain reached its next turn.
 *
 * A batch of stars or field edits used to pay one full 12 MB
 * `JSON.stringify` + `fsp.writeFile` + `fsp.rename` per row, even though all
 * of them are queued in the same tick. The batch still reserves its place in
 * the single chain at the moment of the *first* call, so a pull queued after
 * it keeps the same ordering as before; only the disk work is shared.
 */
let pendingEdits: QueuedEdit[] | null = null

/**
 * The one door for IPC handlers that edit the cached library.
 *
 * The mutator runs at the queue head with a fresh snapshot, not with a copy
 * captured before the cloud request. That is what lets the handler await the
 * network *and* the disk without a lost update: two folder moves queued at
 * once each see the other's result when their turn comes. Callers queued in
 * the same turn share one snapshot read and one atomic write, and each still
 * gets its own answer: a mutator that throws rejects only its own promise and
 * cannot discard the edits around it.
 *
 * The whole batch shares one indexed draft instead of giving every mutator a
 * fresh copy of 5,700 rows to walk. A star, a PATCH or a download asks the
 * draft for its row by id in O(1); only an edit that reorders or reshapes the
 * array invalidates the index. `begin`/`rollback` keep the old failure
 * isolation with O(1) undo entries. `writeYieldPoints` describes every
 * `setImmediate` the batch takes: one every eight mutators, plus the two that
 * bracket the stringify and the rename, so progress events, config writes and
 * reading positions get through instead of waiting for the whole batch.
 */
export function queueLibraryWrite(
  mutate: (lib: Library, draft: LibraryWriteDraft<Doc>) => void
): Promise<void> {
  if (!pendingEdits) {
    const batch: QueuedEdit[] = []
    pendingEdits = batch
    void enqueueLibraryWrite(async () => {
      // Close only this batch. Edits that arrived while the chain was busy
      // already opened their own batch further down the chain; the `if`
      // keeps them open and the `false` below keeps this job from closing
      // them either.
      if (pendingEdits === batch) pendingEdits = null
      const failed = new Map<number, unknown>()
      try {
        const lib = libraryForWrite()
        const draft = createLibraryWriteDraft(lib)
        // One pure description of every turn this batch will take: the gaps
        // between mutators and the two that bracket the write in
        // `atomicWriteLibraryAsync`. Read, edit and decide are still one
        // atomic step at the head of the single write chain.
        const mutatorYields = new Set(
          writeYieldPoints(batch.length)
            .filter((p) => p.at === 'mutator')
            .map((p) => p.index)
        )
        let changed = false
        for (let i = 0; i < batch.length; i++) {
          // A hundred stars used to be one synchronous block. Yield between
          // groups, never inside a mutator.
          if (mutatorYields.has(i)) {
            await new Promise<void>((r) => setImmediate(r))
          }
          const before = { docs: lib.docs, folders: lib.folders }
          const writesBefore = draft.writes()
          draft.begin()
          try {
            batch[i]!.mutate(lib, draft)
            draft.commit()
            // A `folder:add` for a paper already in that folder, or a PATCH
            // for a missing local row, used to set `changed` just for running
            // the mutator. That one flag stringified and renamed the entire
            // twelve-megabyte file for an edit that touched nothing.
            if (libraryWriteChanged(before, lib, writesBefore, draft.writes())) changed = true
          } catch (error) {
            // Only this caller's edit is undone. Cell writes are restored in
            // reverse, array replacements by their saved references, and the
            // index is rebuilt for the next mutator that needs it.
            draft.rollback()
            lib.docs = before.docs
            lib.folders = before.folders
            failed.set(i, error)
          }
        }
        // A local edit is not a completed pull, so the incremental watermark
        // must not move; the fresh snapshot already carries the one on disk.
        if (changed) await atomicWriteLibraryAsync(lib)
      } catch (error) {
        // A bad snapshot or a failed disk write is every caller's failure,
        // and this promise must never reject: the chain swallowing it would
        // otherwise leave a whole batch of IPC handlers waiting forever.
        for (const job of batch) job.reject(error)
        return
      }
      batch.forEach((job, i) => (failed.has(i) ? job.reject(failed.get(i)) : job.resolve()))
    }, false)
  }
  return new Promise<void>((resolve, reject) => {
    pendingEdits?.push({ mutate, resolve, reject })
  })
}

export interface SyncWriteAnswer {
  docs: Doc[]
  folders: Folder[]
  trashedIds: string[]
  syncedAt: string
}

/**
 * Only a completed pull is allowed to advance the incremental watermark, and
 * only a reconcile run at the head of this queue is allowed to decide what the
 * pull writes.
 *
 * The pull used to compute its three-way answer after a final read, then enqueue
 * a write of that fixed answer. A local edit that landed in the one disk-IO
 * window between the read and the queue head was overwritten by the answer
 * computed before it existed. Running `reconcile` inside the job, against the
 * fresh `libraryForWrite()` snapshot, makes read, decide and write one atomic
 * step on the same chain as every local edit. The answer that was actually
 * written goes back to the caller so the status line and the renderer cannot
 * claim a different library than the one on disk.
 */
export async function saveLibraryFromSync(
  reconcile: (current: Library) => SyncWriteAnswer
): Promise<Omit<SyncWriteAnswer, 'syncedAt'>> {
  return enqueueLibraryWrite(async () => {
    const current = libraryForWrite()
    const answer = reconcile(current)
    // The default start-up pull is incremental and usually finds nothing.
    // The reconcile still has to run against this head's fresh snapshot so a
    // local edit made during the network calls survives, but its answer is a
    // fresh array over the very rows already on disk. Skipping the write in
    // that case keeps a quiet launch from paying a twelve-megabyte
    // stringify, rename, cache refill and IPC answer for no change at all.
    if (!syncAnswerChanged(current, answer)) {
      // 正常前进的水位可以不写，但异常水位必须回退落盘：未来水位会让每次
      // 同步退化成全量，不可解析或缺失的水位同样让 since 永远算不出来。
      // `librarySnapshotFromRaw` 只要求 syncedAt 是字符串（或干脆缺席），
      // 所以手改过的文件能带进 NaN；`n < NaN` 恒为 false，裸比较修不了它。
      const previousMs = Date.parse(current.syncedAt)
      const repairsWatermark = !Number.isFinite(previousMs) ||
        Date.parse(answer.syncedAt) < previousMs
      if (!repairsWatermark) {
        return { docs: current.docs, folders: current.folders, trashedIds: answer.trashedIds }
      }
    }
    await atomicWriteLibraryAsync({
      docs: answer.docs,
      folders: answer.folders,
      syncedAt: answer.syncedAt
    })
    return { docs: answer.docs, folders: answer.folders, trashedIds: answer.trashedIds }
  })
}

/**
 * A start-up annotation pass reads this table once per paper and once per
 * mark it uploads. Parsing the whole file every time made that pass quadratic
 * in the number of highlights: ten thousand marks meant ten thousand reads of
 * a ten-thousand-row JSON file. A nanosecond-checked cache keeps the reads
 * honest — a hand edit or another process's write changes the stamp — while
 * turning the common case into one stat.
 *
 * Only successful parses are cached, so a corrupt file keeps throwing on
 * every read. Every write drops the entry explicitly, and rows are returned
 * as copies so an edit a caller never saves cannot reach the next reader.
 */
let annCache: {
  stamp: string | null
  rows: Annotation[]
  byId: Map<string, Annotation>
  byDocId: Map<string, Annotation[]>
} | null = null

function cloneAnnotation(a: Annotation): Annotation {
  const out: Annotation = { ...a }
  if (a.rects) out.rects = a.rects.map((r) => ({ ...r }))
  if (a.pos) out.pos = a.pos.map((p) => ({ ...p }))
  return out
}

/** Both the sync and the libuv read door must apply the same trust rules:
 *  a malformed table is an error, a non-object row is tolerated on read but
 *  never on write. Sharing the rule keeps the two doors interchangeable.
 *  The write gate already refuses tables over MAX_ANNOTATION_ROWS; a hand edit
 *  or a half-written file used to bypass it on the way in, and the row count
 *  was then multiplied across `rows`, `byId`, `byDocId` and the cloned answer.
 *  Refusing the shape (the same answer as any other bad table) bounds all
 *  four without changing what a legitimate table reads as. */
function annotationRowsFromRaw(raw: unknown): Annotation[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('annotations.json 格式不正确，原标注未被替换。')
  if (raw.length > MAX_LOCAL_ANNOTATION_ROWS) {
    throw new Error('annotations.json 格式不正确，原标注未被替换。')
  }
  return raw.filter((a) => !!a && typeof a === 'object') as Annotation[]
}

function rememberAnnotationRows(stamp: string | null, rows: Annotation[]): Annotation[] {
  const byId = new Map<string, Annotation>()
  const byDocId = new Map<string, Annotation[]>()
  for (const a of rows) {
    byId.set(a.id, a)
    if (typeof a.docId !== 'string' || !a.docId) continue
    const mine = byDocId.get(a.docId)
    if (mine) mine.push(a)
    else byDocId.set(a.docId, [a])
  }
  annCache = { stamp, rows, byId, byDocId }
  return rows
}

/** The stamp-checked rows, shared with the read cache. Callers must not edit
 *  them; `loadAnnotations` hands out copies, and `findAnnotation` copies the
 *  one row it answers with. */
function annotationRows(): Annotation[] {
  const stamp = fileStamp(annFile())
  if (annCache?.stamp === stamp) return annCache.rows
  return rememberAnnotationRows(stamp, annotationRowsFromRaw(readTableJson(annFile())))
}

/** The IPC read door used to call `annotationRows()` synchronously. Every
 *  queued annotation write drops `annCache`, so the first refresh after a
 *  highlight parsed a multi-megabyte table on the main process while the
 *  window was being repainted. The stat, the read and the trust rules now
 *  run on libuv, and the very same stamp cache is filled once the answer
 *  arrives, so a second read in the same quiet window still costs nothing.
 *  One in-flight promise per cold miss keeps concurrent readers from each
 *  parsing the same table, the same shape as `libraryReadInFlight`. */
let annotationReadInFlight: { stamp: string | null; promise: Promise<Annotation[]> } | null = null

async function annotationRowsAsync(): Promise<Annotation[]> {
  const stamp = await fileStampAsync(annFile())
  if (annCache?.stamp === stamp) return annCache.rows
  // A highlight write drops `annCache`, so the sync refresh, the by-document
  // read and the startup annotation pull can all arrive at the same cold miss.
  // The flight carries its stamp for the same reason the library flight does:
  // a caller arriving after that write needs its own read, not the old one.
  if (annotationReadInFlight?.stamp === stamp) return annotationReadInFlight.promise
  const flight: { stamp: string | null; promise: Promise<Annotation[]> } = {
    stamp,
    promise: Promise.resolve([])
  }
  flight.promise = (async () => {
    try {
      const rows = annotationRowsFromRaw(await readTableJsonAsync(annFile()))
      // A queued write or a hand edit during the await wins the cache. The
      // caller still gets the rows it actually read, exactly as the
      // synchronous door answers its own rows; only the shared cache stays
      // clean. A missing file has no stamp to race and caches its empty rows.
      const after = await fileStampAsync(annFile())
      if (stamp === null || snapshotStampStillCurrent(stamp, after)) {
        return rememberAnnotationRows(stamp, rows)
      }
      return rows
    } finally {
      if (annotationReadInFlight === flight) annotationReadInFlight = null
    }
  })()
  annotationReadInFlight = flight
  return flight.promise
}

export function loadAnnotations(): Annotation[] {
  return annotationRows().map(cloneAnnotation)
}

/** The cached rows for the IPC boundary. `ipcRenderer.invoke` already takes a
 *  structured clone on its way to the renderer, so cloning every row in the
 *  main process first only doubles the allocation for a table that can hold
 *  thousands of highlights. */
export function readAnnotationRows(): Annotation[] {
  return annotationRows()
}

/**
 * The cached rows of one paper, in file order, without walking the table.
 *
 * The start-up cloud pass asks this once per annotated paper right after a
 * network await. Filtering the whole table there was O(papers × highlights):
 * ten thousand marks over two thousand papers meant twenty million string
 * comparisons on the main thread, in a synchronous block between requests.
 * The index is built in the same pass as `byId`, shares its nanosecond stamp
 * check and is dropped by every write, so the freshness rule does not change.
 */
export function annotationRowsByDoc(docId: string): Annotation[] {
  annotationRows()
  return annCache?.byDocId.get(docId) ?? []
}

/** The libuv counterpart of `readAnnotationRows`, for the renderer's read
 *  channels. The start-up cloud pass keeps the synchronous door: its reads
 *  are deliberately paired with the awaits of the network calls, and it
 *  already shares the same cache. */
export async function readAnnotationRowsAsync(): Promise<Annotation[]> {
  return annotationRowsAsync()
}

/** One paper's rows over IPC, off the same index the start-up pass uses.
 *
 *  The manual sync asks for exactly one paper before its cloud calls. Its
 *  handler used to read the cached whole table and `filter` it, which walked
 *  every highlight of every paper on the main process each time the reader
 *  pressed the button. The stamp-checked read still happens on libuv; only
 *  the lookup after it changes, from a full-table pass to one Map lookup. */
export async function readAnnotationRowsByDocAsync(docId: string): Promise<Annotation[]> {
  await annotationRowsAsync()
  return annCache?.byDocId.get(docId) ?? []
}

/** Which papers have local marks, without cloning the table to answer.
 *  The start-up pass asks this once before it fans out to the cloud; the old
 *  `loadAnnotations().map(a => a.docId)` cloned the whole table on the main
 *  process and then cloned it again across the IPC wall for the same answer. */
export function annotationDocIds(): string[] {
  annotationRows()
  // `byDocId` was built by the same pass that built `byId`, with the same
  // "non-empty string docId" rule and the same file order of first
  // appearance. Walking every highlight again to collect distinct ids was
  // one full-table pass plus a Set of as many strings as there are papers.
  return [...(annCache?.byDocId.keys() ?? [])]
}

export interface AnnotationStartSnapshot {
  /** Distinct papers with local marks, in file order. */
  docIds: string[]
  /** Papers with at least one local-only mark that carries PDF positions:
   *  the only papers that need a filehash before they can upload. */
  pushCandidateIds: string[]
}

/**
 * Both questions the start-up pass asks before it fans out, off one read.
 *
 * Deciding which papers need a filehash used to happen inside each paper's
 * own fresh read, after its annotation list came back. That made the two
 * independent cloud GETs serial. A second read before the network would
 * have doubled the per-paper freshness checks; the same stamp-checked
 * by-document index answers both for the whole pass in one walk.
 */
export function annotationStartSnapshot(): AnnotationStartSnapshot {
  annotationRows()
  const index = annCache?.byDocId
  if (!index) return { docIds: [], pushCandidateIds: [] }
  const pushCandidateIds: string[] = []
  for (const [docId, rows] of index) {
    for (const a of rows) {
      if (!a.remoteId && !!a.pos?.length) {
        pushCandidateIds.push(docId)
        break
      }
    }
  }
  // These ids are the start-up pass's cloud request keys: they are spliced
  // into `/documents/{id}` and `/files/{id}` paths and prefixed onto the
  // `skipped` lines that cross IPC. The write side refuses ids outside
  // isCloudIdAllowed; a hand-edited annotations.json must not be able to
  // bypass that same door just because it was already on disk.
  const docIds = [...index.keys()].filter(isCloudIdAllowed)
  return { docIds, pushCandidateIds: pushCandidateIds.filter(isCloudIdAllowed) }
}

/**
 * One row after an await, without cloning the whole table to find it.
 *
 * The start-up annotation pass asks this once per highlight before every
 * upload: `loadAnnotations()` + `find()` made that pass allocate and compare
 * one full table per mark, synchronously on the main process, even though the
 * cache had already removed the JSON parse. The stamp check stays in
 * `annotationRows()`, so a hand edit or another process's write during the
 * await is still seen before the upload.
 */
export function findAnnotation(id: string): Annotation | undefined {
  annotationRows()
  const hit = annCache?.byId.get(id)
  return hit ? cloneAnnotation(hit) : undefined
}

/** Document-level notes.  Mendeley has no /notes endpoint — it answers 404
 *  "No service found" — so these can only ever live here, and the UI says so. */
function notesFromRaw(raw: unknown): Record<string, string> {
  if (raw === undefined) return Object.create(null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('notes.json 格式不正确，原笔记未被替换。')
  }
  // One counted walk instead of Object.values(...).some + Object.assign: both
  // of those materialise the whole 64 MiB table on the main thread, and one
  // note save re-reads it. The row ceiling is the same as reading.json and
  // annotationRowsFromRaw, and over it we refuse the table rather than
  // returning a prefix of somebody's notes.
  const notes: Record<string, string> = Object.create(null)
  let seen = 0
  for (const k of Object.keys(raw)) {
    if (++seen > MAX_LOCAL_NOTES_ROWS) {
      throw new Error('notes.json 格式不正确，原笔记未被替换。')
    }
    const value = (raw as Record<string, unknown>)[k]
    // The row count is capped and so is the file, but a single 60 MiB note
    // still passes both. `setNoteAsync` reads and stringifies this whole table
    // on every save, and `notes:get` ships the values across IPC; the write
    // side already refuses a note above MAX_NOTE_TEXT, so the read side must
    // not accept what it can never write back.
    if (typeof value !== 'string' || !isWithinLength(value, MAX_NOTE_TEXT)) {
      throw new Error('notes.json 格式不正确，原笔记未被替换。')
    }
    notes[k] = value
  }
  return notes
}

export function loadNotes(): Record<string, string> {
  return notesFromRaw(readTableJson(notesFile()))
}

/** Notes have no process-local cache on purpose: the file is the answer,
 *  and a second writer may have edited it between two reads. Only the read
 *  itself moves to libuv, so refocusing the window no longer parses years of
 *  long text on the main process. */
export async function loadNotesAsync(): Promise<Record<string, string>> {
  return notesFromRaw(await readTableJsonAsync(notesFile()))
}

// 缩进、转义和多字节正文都计入下一次读取的预算，只检查实际要落盘的文本。
function assertNotesBytes(text: string): void {
  if (!isWithinByteCap(Buffer.byteLength(text, 'utf-8'), MAX_LOCAL_TABLE_BYTES)) {
    throw new Error('notes.json 超出读取大小上限，原笔记未被替换。')
  }
}

/** One write-side door for every other table `readTableJson` can refuse.
 *  Notes got `checkText` first; annotations, reading position and the library
 *  are read through the same 64 MiB ceiling, but their writers could still
 *  rename a file that the next read would reject — turning one legal large
 *  write into a permanently unreadable table. `checkText` sees the exact
 *  indented/escaped text at the chain head, before any IO. [推断] The label
 *  only names the file in the failure the caller already reports. */
function assertLocalTableBytes(text: string, label: string): void {
  if (!isWithinByteCap(Buffer.byteLength(text, 'utf-8'), MAX_LOCAL_TABLE_BYTES)) {
    throw new Error(`${label} 超出读取大小上限，原文件未被替换。`)
  }
}
const assertLibraryBytes = (text: string) => assertLocalTableBytes(text, 'library.json')
const assertAnnotationsBytes = (text: string) => assertLocalTableBytes(text, 'annotations.json')
const assertReadingBytes = (text: string) => assertLocalTableBytes(text, 'reading.json')

function noteValue(docId: string, text: string): string {
  if (typeof docId !== 'string' || !docId.trim() || typeof text !== 'string') {
    throw new Error('笔记需要有效的文献 ID 和文本。')
  }
  const value = text.trim()
  if (!isWithinLength(value, MAX_NOTE_TEXT)) throw new Error('笔记内容超出上限，原文件未被替换。')
  return value
}

function updateNote(notes: Record<string, string>, docId: string, value: string) {
  if (!tableEntryChanged(notes, docId, value || undefined)) return SKIP_JSON_WRITE
  // Only a genuine no-op can report success without writing. A rejected new
  // row must not make the renderer mark an unsaved draft as persisted.
  if (value && !(docId in notes) && Object.keys(notes).length >= MAX_LOCAL_NOTES_ROWS) {
    throw new Error('笔记条数超出上限，原文件未被替换。')
  }
  if (value) notes[docId] = value
  else delete notes[docId]
  return notes
}

export function setNote(docId: string, text: string) {
  const value = noteValue(docId, text)
  const notes = updateNote(loadNotes(), docId, value)
  if (notes !== SKIP_JSON_WRITE) atomicWriteJson(notesFile(), notes, 1, assertNotesBytes)
}

/** The IPC door for one note. Notes are saved per document on blur, so two
 *  papers can queue writes at once. Reading the table inside the destination's
 *  write chain keeps every note the other paper saved while this one waited:
 *  capturing a snapshot before the await would let the last rename erase it,
 *  and doing the whole read-modify-write synchronously would block the main
 *  process over a notes file that can hold years of long text. */
export async function setNoteAsync(docId: string, text: string): Promise<void> {
  const value = noteValue(docId, text)
  await queueJsonTransform(notesFile(), async () => {
    const notes = await loadNotesAsync()
    return updateNote(notes, docId, value)
  }, 1, undefined, assertNotesBytes)
}

/**
 * Where in each document the reader was last left: document id to page.
 *
 * There is no endpoint for this either — Mendeley Reference Manager does not
 * sync reading position across devices — so it lives here like the notes.
 * Values are validated on the way in because the page a document was closed
 * at says nothing about the page count of the file that is there now, and a
 * stale one would open a document on a page that does not exist.
 */
function readingFromRaw(raw: unknown): Record<string, number> {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('reading.json 格式不正确，原阅读位置未被替换。')
  }
  const out: Record<string, number> = {}
  // Counted traversal, the same shape as annotationRowsFromRaw and the
  // citationCounts cache: Object.entries would allocate the whole [k, v]
  // array before the first value was checked. An over-large table is refused
  // rather than truncated, so a prefix can never be written back as if it
  // were the whole set of reading positions.
  let seen = 0
  for (const k of Object.keys(raw)) {
    if (++seen > MAX_LOCAL_READING_ROWS) {
      throw new Error('reading.json 格式不正确，原阅读位置未被替换。')
    }
    const n = Number((raw as Record<string, unknown>)[k])
    // The write door already answers the whole page domain through
    // normalizeReadingPage; reading a hand-edited table with a finite but
    // astronomical page used to answer it raw, so `reading:load` disagreed
    // with what the next `reading:set` would have written. Bad rows are
    // still dropped, positive ones are clamped by the shared rule.
    if (Number.isFinite(n) && n >= 1) out[k] = normalizeReadingPage(n)
  }
  return out
}

export function loadReading(): Record<string, number> {
  return readingFromRaw(readTableJson(readFile()))
}

/** Same answer as `loadReading`, with the file read on libuv. Reading
 *  position still comes from disk every time rather than a snapshot: an
 *  old page must never resurrect after another writer saved a new one. */
export async function loadReadingAsync(): Promise<Record<string, number>> {
  return readingFromRaw(await readTableJsonAsync(readFile()))
}

/**
 * 写路径守卫，而不是让 loadAnnotations()/loadReading() 抛错：读取器必须保持
 * 宽容（过滤非对象标注行、归一化页码），否则一处畸形行会让整篇文献的标注
 * 和阅读位置都读不出来，reading:set 也拿不到可合并的旧表。但整表覆盖时
 * 只看它们的返回值，就会把被丢掉的行从磁盘上悄悄删掉。所以写入前用同一份
 * fatal 解码读原始表检查一遍，发现畸形行就抛错，绝不覆盖原文件。
 * setNote 不需要这层守卫：loadNotes() 遇到非字符串值本来就会抛错。
 */
/** Shared by the synchronous write guard and the queued transform: a whole
 *  table overwrite must never turn a file it cannot fully decode into []. */
function assertAnnotationRaw(raw: unknown): void {
  if (raw === undefined) return
  if (!Array.isArray(raw)) throw new Error('annotations.json 格式不正确，原标注未被替换。')
  // The sibling `annotationRowsFromRaw` already refuses tables over
  // MAX_LOCAL_ANNOTATION_ROWS. Count while walking rather than paying an
  // unbounded `.some()` over a legal-but-huge 64 MiB array before the read
  // door gets its turn; the answer for an oversized table is the same bad
  // shape the other write guards give.
  let seen = 0
  for (const a of raw) {
    if (++seen > MAX_LOCAL_ANNOTATION_ROWS) {
      throw new Error('annotations.json 格式不正确，原标注未被替换。')
    }
    if (!a || typeof a !== 'object' || Array.isArray(a)) {
      throw new Error('annotations.json 含无效标注行，原标注未被替换。')
    }
  }
}

function assertAnnotationTable(): void {
  assertAnnotationRaw(readTableJson(annFile()))
}

function assertReadingRaw(raw: unknown): void {
  if (raw === undefined) return
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('reading.json 格式不正确，原阅读位置未被替换。')
  }
  let seen = 0
  for (const k of Object.keys(raw)) {
    if (++seen > MAX_LOCAL_READING_ROWS) {
      throw new Error('reading.json 格式不正确，原阅读位置未被替换。')
    }
    const n = Number((raw as Record<string, unknown>)[k])
    if (!Number.isFinite(n) || n < 1) {
      throw new Error('reading.json 含无效阅读位置，原阅读位置未被替换。')
    }
  }
}

function assertReadingTable(): void {
  assertReadingRaw(readTableJson(readFile()))
}

export function saveReading(m: Record<string, number>) {
  // 整表覆盖：已有但读不动、或含畸形行的文件不能被当成空表写回。
  assertReadingTable()
  atomicWriteJson(readFile(), m, undefined, assertReadingBytes)
}

/** One debounced page write, off the main thread and off the stale-snapshot
 *  path. A document switch and a closing window can both flush while another
 *  paper's write is in flight; the read and the write-guard share one fresh
 *  decode at the chain head, so neither flush can put an older page back. */
export async function setReadingAsync(docId: string, page: number): Promise<void> {
  await queueJsonTransform(readFile(), async () => {
    const raw = await readTableJsonAsync(readFile())
    assertReadingRaw(raw)
    const reading = readingFromRaw(raw)
    // The key is checked in the handler; the value is checked here, at the
    // one door every caller of `setReadingAsync` has to pass. An infinite or
    // astronomical page used to serialize as `null` and lock the read guard
    // of the next write forever.
    const next = normalizeReadingPage(page)
    // A second debounced flush for the page already on disk is a no-op; the
    // chain has a skip answer for exactly this, and the annotations table
    // already uses it.
    if (!tableEntryChanged(reading, docId, next)) return SKIP_JSON_WRITE
    // Both read guards (`assertReadingRaw` and `readingFromRaw`) refuse more
    // than MAX_LOCAL_READING_ROWS keys. A debounced page flush for a paper
    // never opened before used to write the one key that made the whole
    // file unreadable, so the next flush failed at the chain head and
    // reading positions stopped being saved at all.
    if (!(docId in reading) && Object.keys(reading).length >= MAX_LOCAL_READING_ROWS) {
      return SKIP_JSON_WRITE
    }
    reading[docId] = next
    return reading
  }, undefined, undefined, assertReadingBytes)
}

/** Synchronous whole-table write, kept for the write-guard self-checks. Every
 *  production writer now goes through the per-file chain; see
 *  `queueAnnotationsTransform` and `saveAnnotationsAsync`. */
export function saveAnnotations(list: Annotation[]) {
  // 整表覆盖：已有但读不动、或含畸形行的文件不能被当成空表写回。
  // 守卫必须读真实文件，不能走 loadAnnotations 的缓存。
  assertAnnotationTable()
  if (!Array.isArray(list)) throw new Error('标注列表格式不正确，原文件未被替换。')
  atomicWriteJson(annFile(), list, 1, assertAnnotationsBytes)
  annCache = null
  annHeadCache = null
}

/**
 * Tell the window that the table it last read is no longer the answer.
 *
 * The app holds a copy of the annotations only to say whether the Markdown
 * export has anything to carry, and the reader writes new highlights without
 * handing that copy back. So drawing a box in a PDF used to leave the menu
 * disabled with a tooltip claiming the paper had no marks, while the export
 * itself re-read the store and found them. A signal is cheaper and more
 * honest than making every writer thread a new array through the renderer.
 *
 * Store is also imported by pure-Node tests whose electron mock has only
 * `app`; there are no windows to tell in that case. The signal carries no
 * data on purpose — the receiver coalesces and reads the fresh table itself.
 */
let annNotifyTimer: ReturnType<typeof setTimeout> | null = null
function notifyAnnotationsChanged() {
  // The start-up cloud pass writes once per paper. One signal per quiet
  // window is enough, and the receiver takes its own quiet window on top.
  if (annNotifyTimer !== null) return
  annNotifyTimer = setTimeout(() => {
    annNotifyTimer = null
    try {
      const windows = BrowserWindow?.getAllWindows?.() ?? []
      for (const w of windows) {
        if (w.isDestroyed?.() || !w.webContents) continue
        // This is a timer callback with no outer try: a window destroyed
        // between the check and the send used to raise an uncaught exception
        // in the main process. The signal is a notification, so losing one
        // window's copy is answered by the receiver's own quiet window.
        safeSend(() => w.webContents.send('annotations:changed'), (e) => {
          console.warn('[mendeley-ng] could not signal an annotation change:', String(e))
        })
      }
    } catch (e) {
      console.warn('[mendeley-ng] could not list windows for an annotation change:', String(e))
    }
  }, ANNOTATION_REFRESH_DEBOUNCE_MS)
  // The last write of a quiet start-up sync can land inside the debounce
  // window on the way out. A debounce that fires after quit must not hold the
  // event loop open by itself; the signal is a notification, not a save.
  annNotifyTimer?.unref?.()
}

/**
 * `unref` only keeps the debounce from holding the event loop open; its
 * callback can still fire after `will-quit` and walk `getAllWindows()` to
 * send a signal nobody is listening for. The will-quit door in `index.ts`
 * retires the timer instead, just as it retires the two theme listeners.
 */
export function disposeAnnotationNotify() {
  if (annNotifyTimer === null) return
  clearTimeout(annNotifyTimer)
  annNotifyTimer = null
}

/**
 * The private, stamp-checked rows for the head of the annotation write chain.
 *
 * A quiet start-up sync asks the cloud about one paper at a time. Each answer
 * used to run its own `fsp.readFile` + `JSON.parse` of the entire annotation
 * table at the chain head: a few megabytes parsed thousands of times for
 * answers that changed nothing. The freshness rule is the same nanosecond
 * stamp the read doors already use, so a hand edit or another process's write
 * still forces a real read before the next mutator runs.
 *
 * The rows are deliberately *not* `annCache.rows`. A mutator that broke the
 * purity contract and edited a row in place must not be able to reach the
 * shared read cache; keeping one private snapshot for the chain preserves
 * that boundary while removing the repeated parse. A real write refills it
 * from the rows just renamed into place; a failed parse or a hand edit still
 * forces a fresh read.
 */
let annHeadCache: {
  stamp: string | null
  raw: unknown
  rows: Annotation[]
  /** Built on the first scoped write for this head, not on every parse.
   *  A whole-table transform (`annotations:save` and any writer without a
   *  docId) never asks for it, so a renderer snapshot or a hand edit no
   *  longer allocates a map of every mark in the library just to throw it
   *  away at the end of the transform. */
  index: AnnotationRowIndex | null
} | null = null

interface AnnotationChainHead {
  raw: unknown
  rows: Annotation[]
  /** The index of these exact rows, built once and reused by the rest of
   *  this write. Bound to the head object so a cache refill in another
   *  queued job cannot hand back positions from a different parse. */
  index: () => AnnotationRowIndex
}

async function annotationChainHead(): Promise<AnnotationChainHead> {
  const stamp = await fileStampAsync(annFile())
  let cached = annHeadCache
  if (cached?.stamp !== stamp) {
    const raw = await readTableJsonAsync(annFile())
    assertAnnotationRaw(raw)
    cached = { stamp, raw, rows: annotationRowsFromRaw(raw), index: null }
    annHeadCache = cached
  } else assertAnnotationRaw(cached.raw)
  const head = cached
  return {
    raw: head.raw,
    rows: head.rows,
    index: () => {
      if (head.index === null) head.index = annotationRowIndex(head.rows)
      return head.index
    }
  }
}

/**
 * The rows this process just renamed into place are the rows on disk, so keep
 * them as the private chain head instead of parsing the same table back.
 *
 * Dropping the head after a real write used to be free when every write was
 * the last one of its run. A start-up pass that really merged several papers,
 * or a reader drawing a few highlights in a row, is a chain of writes: each
 * of them re-read and re-parsed the multi-megabyte table the previous one had
 * only just serialised, and rebuilt the by-document index from scratch. The
 * library cache has refilled itself from the written rows for exactly this
 * reason; the annotation chain now follows the same rule.
 *
 * The stamp is read *after* the rename, on libuv, with the same nanosecond
 * identity as every read door, so a hand edit or another process's write
 * still misses the cache. Only the private head is refilled: the shared read
 * cache keeps its own parse and its own row objects, so a mutator that broke
 * purity could never hand an edited row to a reader.
 */
async function rememberAnnotationChainWrite(rows: Annotation[]): Promise<void> {
  // A malformed answer must not become a cached raw: the next chain head
  // asserts its raw, and a bad file should keep failing on read instead of
  // looking like a valid head.
  try {
    assertAnnotationRaw(rows)
  } catch {
    return
  }
  const stamp = await fileStampAsync(annFile())
  if (stamp === null) return
  annHeadCache = { stamp, raw: rows, rows, index: null }
}

/**
 * The single read-modify-write door for the annotation table.
 *
 * Every writer for `annotations.json` now goes through the same per-file
 * chain in `shared/jsonWriteQueue.ts`. The start-up pass used to write the
 * table synchronously to `<file>.tmp` while the renderer wrote it
 * asynchronously to `<file>.queue.tmp`; two atomic renames decided the
 * winner, and a snapshot taken before one of them landed erased whichever
 * rows the other had just added. Running the mutator at the chain head means
 * it sees the fresh file on libuv, after every earlier write has landed, and
 * its own answer is what the next queued write reads. The full-table guard
 * and the pretty-printed format are unchanged; the shared read cache is
 * dropped once the rename is done, while the private chain head is refilled
 * from the rows just written.
 */
export async function queueAnnotationsTransform(
  mutator: (current: Annotation[]) => Annotation[] | Promise<Annotation[]>,
  /** One paper's marks are the only rows this mutator can change. Leaving it
   *  out keeps the whole-table door for writers that genuinely span papers. */
  scopeDocId?: string
): Promise<void> {
  // The start-up pass calls this once per annotated paper with a merge that
  // usually has nothing to add. Answering the chain with SKIP_JSON_WRITE at
  // its head keeps the fresh-read guard and the ordering, but avoids the
  // stringify, the atomic rename, the cache drop and the renderer refresh
  // broadcast for an answer that is already on disk. `changed` is written at
  // the chain head, so the caller cannot mistake an earlier job's write for
  // its own; a failed write still rejects before either side effect.
  //
  // The rows handed to the mutator come from a private parse at the chain
  // head, never from `annCache`. Deep-cloning them again used to defend that
  // shared read cache, but the cache is already a different array of
  // different objects, so a quiet start-up pass allocated a row, a rect
  // array, a pos array and every box in both arrays for every mark of every
  // paper — thousands of allocations per paper, multiplied by the number of
  // papers, for a merge that usually has nothing to add. The production
  // mutators (`applyMergedAnnotations` and `markPushedMany`) are pure: they
  // return a new array and never write into a row. Purity is now the contract
  // of this door instead of being bought with a deep copy; a mutator that
  // edits rows in place would make the comparison below blind to its own
  // edit, so it must not do that.
  let changed = false
  let written: Annotation[] = []
  await queueJsonTransform(annFile(), async () => {
    const { rows: current, index } = await annotationChainHead()
    let next: Annotation[]
    /** The scoped branch knows exactly which positions its answer touched,
     *  so it can answer "changed" without walking every other paper's
     *  highlights. The whole-table fallback can use the same positions;
     *  `null` from either door still means the old guard decides. */
    let scopedChanged: boolean | null = null
    if (scopeDocId === undefined) {
      next = await mutator(current)
    } else {
      // The start-up pass merges one paper at a time and the reader's edits
      // name one paper. The chain head already knows where that paper's rows
      // are, so the mutator sees a handful of rows instead of the whole table
      // and its answer goes back at exactly those positions; a removal is
      // just a missing position. A mutator whose answer reorders, renames or
      // duplicates ids is answered with the old whole-table call instead of
      // splicing a guess into the file.
      const rowIndex = index()
      const before = annotationScopedRows(current, rowIndex, scopeDocId)
      const scoped = await mutator(before)
      if (!Array.isArray(scoped)) throw new Error('标注列表格式不正确，原文件未被替换。')
      if (scopedAnswerIsSame(before, scoped)) {
        next = current
        scopedChanged = false
      } else if (scopedAnswerKeepsRows(before, scoped)) {
        next = restoreScopedAnswer(current, rowIndex, scopeDocId, scoped)
        scopedChanged = scopedAnswerChanged(before, scoped)
      } else {
        // The mutator's whole-table answer is pure: rows outside this paper
        // are spread by reference. Ask the narrow rule first so a one-paper
        // surprise does not value-compare every highlight in the library a
        // second time. `null` keeps the whole-table guard below.
        next = await mutator(current)
        if (Array.isArray(next)) {
          scopedChanged = scopedFallbackChanged(current, next, rowIndex, scopeDocId)
        }
      }
    }
    if (!Array.isArray(next)) throw new Error('标注列表格式不正确，原文件未被替换。')
    // `saveAnnotationsAsync` applies `assertAnnotationRaw` before its whole-
    // table overwrite. This queued transform is the other writer of the same
    // file (start-up merge, scoped edit, sync, markPushedMany), and its
    // mutators append to a table the read door already allowed to reach
    // MAX_LOCAL_ANNOTATION_ROWS. One unbounded or non-object answer made
    // the next `annotationChainHead` reject forever.
    assertAnnotationRaw(next)
    changed = scopedChanged === null
      ? annotationTableChanged(current, next)
      : scopedChanged
    if (changed) written = next
    return changed ? next : SKIP_JSON_WRITE
  }, 1, '.queue.tmp', assertAnnotationsBytes)
  if (!changed) return
  annCache = null
  annHeadCache = null
  await rememberAnnotationChainWrite(written)
  notifyAnnotationsChanged()
}

/**
 * The renderer's highlight edits go through here. A table with thousands of
 * marks is several megabytes of pretty-printed JSON: stringify, write and
 * rename all ran synchronously on the main process for every new highlight,
 * so drawing a box could freeze the whole window. The shared JSON queue keeps
 * writes for this destination in order and off libuv's blocking path while
 * leaving the format and the `assertAnnotationTable` guard untouched. This is
 * a whole-table overwrite of a renderer snapshot, so it shares the chain with
 * `queueAnnotationsTransform` and cannot land in the middle of one of those
 * fresh-read merges.
 *
 * The synchronous `saveAnnotations` remains for the sync write-guard tests;
 * no production path calls it any more, so `.tmp` and `.queue.tmp` no longer
 * race for the same destination.
 */
export async function saveAnnotationsAsync(list: Annotation[]): Promise<void> {
  if (!Array.isArray(list)) throw new Error('标注列表格式不正确，原文件未被替换。')
  // Apply the same trust rules to the answer we are about to write as to the
  // file we are about to replace. A list containing a string or a number used
  // to be stringified happily: those rows were invisible on the next read,
  // and the *next* write then hit `assertAnnotationRaw` on the now-invalid
  // file and refused forever. One malformed IPC payload could lock the
  // annotation table until somebody edited the JSON by hand.
  assertAnnotationRaw(list)
  // The guard reads the whole table, so it belongs at the chain head on libuv
  // too: doing it before the await was a multi-megabyte synchronous read on
  // the main process for every new highlight, and it checked a file that a
  // queued write could still replace before this one landed.
  // The renderer sends a whole-table snapshot after each highlight edit.
  // A refocus or a replay of an unchanged snapshot is not a new answer, so
  // it must not rewrite the file and wake every reader. A missing file is
  // still created: that is how `annotations.json` first comes to exist.
  let changed = true
  await queueJsonTransform(annFile(), async () => {
    const { raw } = await annotationChainHead()
    changed = raw === undefined || annotationTableChanged(raw as unknown[], list)
    return changed ? list : SKIP_JSON_WRITE
  }, 1, '.queue.tmp', assertAnnotationsBytes)
  if (!changed) return
  annCache = null
  annHeadCache = null
  await rememberAnnotationChainWrite(list)
  notifyAnnotationsChanged()
}
