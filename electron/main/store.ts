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
  annotationRowIndex, annotationScopedRows, restoreScopedAnswer, scopedAnswerChanged,
  scopedFallbackChanged, scopedAnswerIsSame, scopedAnswerKeepsRows, type AnnotationRowIndex
} from '../../shared/annotationScope'
import {
  createLibraryWriteDraft, libraryWriteChanged, writeYieldPoints, type LibraryWriteDraft
} from '../../shared/libraryWriteDraft'
import { ANNOTATION_REFRESH_DEBOUNCE_MS } from '../../src/lib/timing'
import { normalizeReadingPage } from '../../shared/readingPage'
import { safeSend } from '../../shared/safeSend'
import {
  boundedUtf8, isWithinByteCap, MAX_CONFIG_BYTES, MAX_LOCAL_ANNOTATION_ROWS,
  MAX_LOCAL_NOTES_ROWS, MAX_LOCAL_READING_ROWS, MAX_LOCAL_TABLE_BYTES
} from '../../shared/readBudget'
import { isCloudIdAllowed, isWithinLength, MAX_NOTE_TEXT } from '../../shared/ipcInputCaps'

let dirCache: string | null = null
function dir() {
  if (dirCache) return dirCache
  const d = path.join(app.getPath('userData'), 'library')
  fs.mkdirSync(d, { recursive: true })
  dirCache = d
  return d
}

export const dataDir = dir
const libFile = () => path.join(dir(), 'library.json')
const annFile = () => path.join(dir(), 'annotations.json')
const cfgFile = () => path.join(dir(), 'config.json')
const notesFile = () => path.join(dir(), 'notes.json')
const readFile = () => path.join(dir(), 'reading.json')

// 只有确实不存在的目录项才是首次运行。悬空链接、非法字节和损坏的 JSON 不能被空表覆盖。
function decodeTable(bytes: Buffer, cap: number): unknown {
  const text = boundedUtf8(bytes, cap, true)
  if (text === null) throw new Error('local table is too large or not UTF-8')
  return JSON.parse(text)
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

function readTableJson(file: string, cap = MAX_LOCAL_TABLE_BYTES): unknown {
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(file)
  } catch (error) {
    if (!missing(error) || fs.lstatSync(file, { throwIfNoEntry: false })) throw error
    return undefined
  }
  return decodeTable(bytes, cap)
}

async function readTableJsonAsync(file: string): Promise<unknown> {
  let bytes: Buffer
  try {
    bytes = await fsp.readFile(file)
  } catch (error) {
    if (!missing(error)) throw error
    const stat = await fsp.lstat(file).catch((e) => {
      if (!missing(e)) throw error
      return null
    })
    if (stat) throw error
    return undefined
  }
  return decodeTable(bytes, MAX_LOCAL_TABLE_BYTES)
}

// 按最终序列化文本计费，包含缩进、转义和多字节正文。
function assertLocalTableBytes(text: string, label: string): void {
  if (isWithinByteCap(Buffer.byteLength(text, 'utf-8'), MAX_LOCAL_TABLE_BYTES)) return
  if (label === 'notes.json') throw new Error('notes.json 超出读取大小上限，原笔记未被替换。')
  throw new Error(`${label} 超出读取大小上限，原文件未被替换。`)
}
const assertNotesBytes = (text: string) => assertLocalTableBytes(text, 'notes.json')
const assertLibraryBytes = (text: string) => assertLocalTableBytes(text, 'library.json')
const assertAnnotationsBytes = (text: string) => assertLocalTableBytes(text, 'annotations.json')
const assertReadingBytes = (text: string) => assertLocalTableBytes(text, 'reading.json')

function stampOf(s: fs.BigIntStats): string {
  return `${s.mtimeNs}:${s.ctimeNs}:${s.size}`
}

function fileStamp(file: string): string | null {
  try {
    return stampOf(fs.statSync(file, { bigint: true }))
  } catch {
    return null
  }
}

async function fileStampAsync(file: string): Promise<string | null> {
  try {
    return stampOf(await fsp.stat(file, { bigint: true }))
  } catch {
    return null
  }
}

// 每张表只共享同戳冷读。写入即退役，即使文件戳未变，新请求也不能复用旧读。
function stampedReads<T>() {
  type Flight = { stamp: string | null; promise: Promise<T> }
  let active: Flight | null = null
  return {
    read(stamp: string | null, load: (current: () => boolean) => Promise<T>): Promise<T> {
      if (active?.stamp === stamp) return active.promise
      const flight: Flight = {
        stamp,
        promise: load(() => active === flight).finally(() => {
          if (active === flight) active = null
        })
      }
      active = flight
      return flight.promise
    },
    retire() { active = null }
  }
}

// 配置：只有读取偏好允许回退默认值，写之前仍须严格验证原文件。
export type Config = AppConfig

function defaultPdfDir(): string {
  const desktop = path.join('Mendeley Desktop', 'Downloaded')
  const vendor = path.join('Mendeley Ltd', desktop)
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? app.getPath('appData'), vendor)
  }
  const home = os.homedir()
  const support = path.join(home, 'Library', 'Application Support')
  const candidates = process.platform === 'darwin'
    ? [path.join(support, vendor), path.join(support, desktop)]
    : [path.join(home, '.local', 'share', 'data', vendor), path.join(app.getPath('appData'), vendor)]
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
    // 文档目录可能只读，仍允许从设置选择可写位置。
  }
  return own
}

export const DEFAULT_PDF_DIR = defaultPdfDir()
let configCache: { stamp: string | null; cfg: Config } | null = null

export function configFallback(): { pdfDir: string; fontSize: number } {
  return { pdfDir: DEFAULT_PDF_DIR, fontSize: 15 }
}

function readConfig(file: string): Config {
  const fallback = configFallback()
  try {
    const text = boundedUtf8(fs.readFileSync(file), MAX_CONFIG_BYTES)
    if (text === null) return fallback
    const raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as Record<string, unknown>
    if (typeof raw.pdfDir !== 'string') delete raw.pdfDir
    if (typeof raw.fontSize !== 'number') delete raw.fontSize
    return { ...fallback, ...raw } as Config
  } catch {
    return fallback
  }
}

export function loadConfig(): Config {
  const stamp = fileStamp(cfgFile())
  if (configCache?.stamp !== stamp) {
    const cfg = readConfig(cfgFile())
    configCache = { stamp, cfg }
  }
  return { ...configCache.cfg }
}

export function saveConfig(c: Config) {
  const raw = readTableJson(cfgFile(), MAX_CONFIG_BYTES)
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
    throw new Error('config.json 格式不正确，原设置未被替换。')
  }
  if (!configWriteNeeded(raw, c)) return
  const text = JSON.stringify(c, null, 2)
  if (Buffer.byteLength(text, 'utf-8') > MAX_CONFIG_BYTES) throw new Error('config.json is too large')
  const tmp = cfgFile() + '.tmp'
  fs.writeFileSync(tmp, text, 'utf-8')
  fs.renameSync(tmp, cfgFile())
  configCache = null
}

// 库快照和索引同生同灭。只读调用方共享行，编辑者用深副本或队列草稿。
let libCache: { stamp: string; lib: Library; byId: Map<string, Doc> } | null = null
const libraryReads = stampedReads<Library | null>()

function cacheLibrary(stamp: string, lib: Library) {
  libCache = { stamp, lib, byId: new Map(lib.docs.map((d) => [d.id, d])) }
}

export function currentLibrarySnapshot(): Library | null {
  return libCache?.lib ?? null
}

export function loadLibrarySnapshot(): Library | null {
  const stamp = fileStamp(libFile())
  if (stamp === null) {
    libCache = null
    return null
  }
  if (libCache?.stamp === stamp) return libCache.lib
  try {
    const raw = readTableJson(libFile())
    const lib = librarySnapshotFromRaw(raw)
    if (lib) {
      cacheLibrary(stamp, lib)
      return lib
    }
  } catch {
    // 快照读允许失败；覆盖前由 readLibraryForUpdate 区分损坏与缺失。
  }
  libCache = null
  return null
}

export async function loadLibrarySnapshotAsync(): Promise<Library | null> {
  const previous = libCache
  const stamp = await fileStampAsync(libFile())
  if (stamp === null) {
    if (libCache === previous) libCache = null
    return null
  }
  if (libCache?.stamp === stamp) return libCache.lib
  return libraryReads.read(stamp, async (current) => {
    try {
      const raw = await readTableJsonAsync(libFile())
      const lib = librarySnapshotFromRaw(raw)
      if (lib) {
        const after = await fileStampAsync(libFile())
        if (snapshotStampStillCurrent(stamp, after)) {
          if (current() && libCache === previous) cacheLibrary(stamp, lib)
        }
        return lib
      }
    } catch {
      // 延迟失败不应清掉另一读口或刚提交的写入所建立的新索引。
    }
    if (current() && libCache === previous) libCache = null
    return null
  })
}

export function libraryDocById(id: string): Doc | null {
  loadLibrarySnapshot()
  return libCache?.byId.get(id) ?? null
}

/** Missing is a valid first run; existing unreadable data must not be overwritten. */
const LIBRARY_UNREADABLE = '本地文献库无法读取。请检查 library.json 是否完整或从备份恢复，再重新读取。原文件未被替换。'

export function readLibraryForUpdate(): Library | null {
  const snapshot = loadLibrarySnapshot()
  if (snapshot) return snapshot
  try {
    fs.lstatSync(libFile())
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
  throw new Error(LIBRARY_UNREADABLE)
}

export async function readLibraryForUpdateAsync(): Promise<Library | null> {
  const snapshot = await loadLibrarySnapshotAsync()
  if (snapshot) return snapshot
  try {
    await fsp.lstat(libFile())
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
  throw new Error(LIBRARY_UNREADABLE)
}

function libraryCopy({ docs, folders, syncedAt }: Library): Library {
  return structuredClone({ docs, folders, syncedAt })
}

function emptyLibrary(): Library {
  return { docs: [], folders: [], syncedAt: new Date(0).toISOString() }
}

export function loadLibrary(): Library | null {
  const snapshot = loadLibrarySnapshot()
  return snapshot ? libraryCopy(snapshot) : null
}

export function ensureLibrary(): Library {
  const snapshot = readLibraryForUpdate()
  return snapshot ? libraryCopy(snapshot) : emptyLibrary()
}

function rememberLibraryWrite(lib: Library): void {
  libraryReads.retire()
  const stamp = fileStamp(libFile())
  if (stamp === null) libCache = null
  else cacheLibrary(stamp, lib)
}

export function saveLibrary(docs: Doc[], folders: Folder[]) {
  const prev = readLibraryForUpdate()
  const lib = { docs, folders, syncedAt: prev?.syncedAt ?? new Date(0).toISOString() }
  atomicWriteJson(libFile(), lib, undefined, assertLibraryBytes)
  rememberLibraryWrite(lib)
}

async function atomicWriteLibraryAsync(lib: Library): Promise<void> {
  const file = libFile()
  const tmp = file + '.tmp'
  await new Promise<void>((r) => setImmediate(r))
  const text = JSON.stringify(lib)
  assertLibraryBytes(text)
  try {
    await fsp.writeFile(tmp, text, 'utf-8')
    await fsp.rename(tmp, file)
  } catch (error) {
    await fsp.unlink(tmp).catch(() => undefined)
    throw error
  }
  rememberLibraryWrite(lib)
  await new Promise<void>((r) => setImmediate(r))
}

function libraryForWrite(): Library {
  const snapshot = readLibraryForUpdate()
  if (!snapshot) return emptyLibrary()
  return { docs: [...snapshot.docs], folders: [...snapshot.folders], syncedAt: snapshot.syncedAt }
}

type LibraryEdit = (lib: Library, draft: LibraryWriteDraft<Doc>) => void
interface EditBatch {
  edits: LibraryEdit[]
  done: Promise<Map<number, unknown>>
}

// 首个编辑占好队列位置；同步任务入队或该批开始执行时封批，后来的编辑不能跨越同步。
let libraryWrites: Promise<void> = Promise.resolve()
let pendingEdits: EditBatch | null = null

function enqueueLibraryWrite<T>(job: () => Promise<T>): Promise<T> {
  const run = libraryWrites.then(job)
  libraryWrites = run.then(() => {}, () => {})
  return run
}

async function flushLibraryEdits(batch: LibraryEdit[]): Promise<Map<number, unknown>> {
  if (pendingEdits?.edits === batch) pendingEdits = null
  const lib = libraryForWrite()
  const syncedAt = lib.syncedAt
  const draft = createLibraryWriteDraft(lib)
  const failed = new Map<number, unknown>()
  const mutatorYields = new Set<number>()
  for (const point of writeYieldPoints(batch.length)) {
    if (point.at === 'mutator') mutatorYields.add(point.index)
  }
  let changed = false
  for (let i = 0; i < batch.length; i++) {
    if (mutatorYields.has(i)) await new Promise<void>((r) => setImmediate(r))
    const before = { docs: lib.docs, folders: lib.folders }
    const writesBefore = draft.writes()
    draft.begin()
    try {
      batch[i]!(lib, draft)
      if (libraryWriteChanged(before, lib, writesBefore, draft.writes())) changed = true
      draft.commit()
    } catch (error) {
      draft.rollback()
      lib.folders = before.folders
      failed.set(i, error)
    } finally {
      lib.syncedAt = syncedAt
    }
  }
  if (changed) await atomicWriteLibraryAsync(lib)
  return failed
}

// 草稿只替换行，不原地改共享对象。编辑错误只拒绝对应调用，读盘或提交失败则整批拒绝。
export function queueLibraryWrite(mutate: LibraryEdit): Promise<void> {
  if (!pendingEdits) {
    const edits: LibraryEdit[] = []
    pendingEdits = { edits, done: enqueueLibraryWrite(() => flushLibraryEdits(edits)) }
  }
  const { edits, done } = pendingEdits
  const index = edits.push(mutate) - 1
  return done.then((failed) => {
    if (failed.has(index)) throw failed.get(index)
  })
}

export interface SyncWriteAnswer extends Library {
  trashedIds: string[]
}

export async function saveLibraryFromSync(
  reconcile: (current: Library) => SyncWriteAnswer
): Promise<Omit<SyncWriteAnswer, 'syncedAt'>> {
  pendingEdits = null
  return enqueueLibraryWrite(async () => {
    const current = libraryForWrite()
    const answer = reconcile(current)
    if (!syncAnswerChanged(current, answer)) {
      // 安静的增量无需仅为推进水位重写整库，但非法或未来水位必须修复。
      const previousMs = Date.parse(current.syncedAt)
      const repairsWatermark = !Number.isFinite(previousMs) || Date.parse(answer.syncedAt) < previousMs
      if (!repairsWatermark) {
        return { docs: current.docs, folders: current.folders, trashedIds: answer.trashedIds }
      }
    }
    const { docs, folders, syncedAt, trashedIds } = answer
    await atomicWriteLibraryAsync({ docs, folders, syncedAt })
    return { docs, folders, trashedIds }
  })
}

// 笔记和页码不缓存。每次排队的更新在自己的文件链头读取、校验并合并。
function notesFromRaw(raw: unknown): Record<string, string> {
  const notes: Record<string, string> = Object.create(null)
  if (raw === undefined) return notes
  const invalid = 'notes.json 格式不正确，原笔记未被替换。'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(invalid)
  let seen = 0
  for (const k of Object.keys(raw)) {
    if (++seen > MAX_LOCAL_NOTES_ROWS) throw new Error(invalid)
    const value = (raw as Record<string, unknown>)[k]
    if (typeof value !== 'string' || !isWithinLength(value, MAX_NOTE_TEXT)) throw new Error(invalid)
    notes[k] = value
  }
  return notes
}

export function loadNotes(): Record<string, string> {
  return notesFromRaw(readTableJson(notesFile()))
}

export async function loadNotesAsync(): Promise<Record<string, string>> {
  return notesFromRaw(await readTableJsonAsync(notesFile()))
}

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

export async function setNoteAsync(docId: string, text: string): Promise<void> {
  const value = noteValue(docId, text)
  await queueJsonTransform(notesFile(), async () => {
    const notes = await loadNotesAsync()
    return updateNote(notes, docId, value)
  }, 1, undefined, assertNotesBytes)
}

// 查看时忽略无效页，覆盖时拒绝丢行。链头只遍历一次，校验和归一化共用同一个数值。
function readingFromRaw(raw: unknown, strict = false): Record<string, number> {
  const out: Record<string, number> = {}
  if (raw === undefined) return out
  const invalid = 'reading.json 格式不正确，原阅读位置未被替换。'
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(invalid)
  let seen = 0
  for (const k of Object.keys(raw)) {
    if (++seen > MAX_LOCAL_READING_ROWS) throw new Error(invalid)
    const n = Number((raw as Record<string, unknown>)[k])
    if (Number.isFinite(n) && n >= 1) out[k] = normalizeReadingPage(n)
    else if (strict) throw new Error('reading.json 含无效阅读位置，原阅读位置未被替换。')
  }
  return out
}

export function loadReading(): Record<string, number> {
  return readingFromRaw(readTableJson(readFile()))
}

export async function loadReadingAsync(): Promise<Record<string, number>> {
  return readingFromRaw(await readTableJsonAsync(readFile()))
}

export function saveReading(m: Record<string, number>) {
  readingFromRaw(readTableJson(readFile()), true)
  atomicWriteJson(readFile(), m, undefined, assertReadingBytes)
}

export async function setReadingAsync(docId: string, page: number): Promise<void> {
  await queueJsonTransform(readFile(), async () => {
    const raw = await readTableJsonAsync(readFile())
    const reading = readingFromRaw(raw, true)
    const next = normalizeReadingPage(page)
    if (!tableEntryChanged(reading, docId, next)) return SKIP_JSON_WRITE
    if (!(docId in reading) && Object.keys(reading).length >= MAX_LOCAL_READING_ROWS) return SKIP_JSON_WRITE
    reading[docId] = next
    return reading
  }, undefined, undefined, assertReadingBytes)
}

// 标注读缓存与写链头必须独立；前者宽容过滤，后者不能用过滤后的行覆盖原文件。
function annotationRowsFromRaw(raw: unknown): Annotation[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('annotations.json 格式不正确，原标注未被替换。')
  if (raw.length > MAX_LOCAL_ANNOTATION_ROWS) {
    throw new Error('annotations.json 格式不正确，原标注未被替换。')
  }
  return raw.filter((a) => !!a && typeof a === 'object') as Annotation[]
}

function assertAnnotationRaw(raw: unknown): void {
  if (raw === undefined) return
  if (!Array.isArray(raw)) throw new Error('annotations.json 格式不正确，原标注未被替换。')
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

function cloneAnnotation(a: Annotation): Annotation {
  const out: Annotation = { ...a }
  if (a.rects) out.rects = a.rects.map((r) => ({ ...r }))
  if (a.pos) out.pos = a.pos.map((p) => ({ ...p }))
  return out
}

function indexAnnotations(stamp: string | null, rows: Annotation[]) {
  const byId = new Map<string, Annotation>()
  const byDocId = new Map<string, Annotation[]>()
  for (const a of rows) {
    byId.set(a.id, a)
    if (typeof a.docId !== 'string' || !a.docId) continue
    const mine = byDocId.get(a.docId)
    if (mine) mine.push(a)
    else byDocId.set(a.docId, [a])
  }
  return { stamp, rows, byId, byDocId }
}

type AnnotationSnapshot = ReturnType<typeof indexAnnotations>
let annCache: AnnotationSnapshot | null = null
const annotationReads = stampedReads<AnnotationSnapshot>()

function annotationRows(): Annotation[] {
  const stamp = fileStamp(annFile())
  if (annCache?.stamp !== stamp) {
    annCache = indexAnnotations(stamp, annotationRowsFromRaw(readTableJson(annFile())))
  }
  return annCache.rows
}

const MAX_ANNOTATION_READ_ATTEMPTS = 3

async function annotationRowsAsync(): Promise<AnnotationSnapshot> {
  for (let attempt = 0; attempt < MAX_ANNOTATION_READ_ATTEMPTS; attempt++) {
    const revision = annotationRevision
    const previous = annCache
    const stamp = await fileStampAsync(annFile())
    if (revision !== annotationRevision) continue
    if (annCache?.stamp === stamp) return annCache
    if (annCache !== previous) continue

    // 在共享读取结束后重试，避免同戳重读等待自身。只交付通过校验且尚未失效的快照。
    const snapshot = await readAnnotationCandidate(stamp)
    if (snapshot === annCache) return snapshot
  }
  throw new Error('annotations.json 在读取期间持续变化，请稍后重试。')
}

function readAnnotationCandidate(stamp: string | null): Promise<AnnotationSnapshot> {
  const previous = annCache
  return annotationReads.read(stamp, async (current) => {
    const rows = annotationRowsFromRaw(await readTableJsonAsync(annFile()))
    const snapshot = indexAnnotations(stamp, rows)
    const after = await fileStampAsync(annFile())
    const unchanged = stamp === null ? after === null : snapshotStampStillCurrent(stamp, after)
    if (unchanged && current() && annCache === previous) annCache = snapshot
    return snapshot
  })
}

export function loadAnnotations(): Annotation[] {
  return annotationRows().map(cloneAnnotation)
}

export function readAnnotationRows(): Annotation[] {
  return annotationRows()
}

export function annotationRowsByDoc(docId: string): Annotation[] {
  annotationRows()
  return annCache?.byDocId.get(docId) ?? []
}

export async function readAnnotationRowsAsync(): Promise<Annotation[]> {
  return (await annotationRowsAsync()).rows
}

export async function readAnnotationRowsByDocAsync(docId: string): Promise<Annotation[]> {
  const snapshot = await annotationRowsAsync()
  return snapshot.byDocId.get(docId) ?? []
}

export function annotationDocIds(): string[] {
  annotationRows()
  return [...(annCache?.byDocId.keys() ?? [])]
}

export interface AnnotationStartSnapshot {
  docIds: string[]
  pushCandidateIds: string[]
}

export function annotationStartSnapshot(): AnnotationStartSnapshot {
  annotationRows()
  const index = annCache?.byDocId
  if (!index) return { docIds: [], pushCandidateIds: [] }
  const pushCandidateIds: string[] = []
  for (const [docId, rows] of index) {
    if (rows.some((a) => !a.remoteId && a.pos?.length)) pushCandidateIds.push(docId)
  }
  const docIds = [...index.keys()].filter(isCloudIdAllowed)
  return { docIds, pushCandidateIds: pushCandidateIds.filter(isCloudIdAllowed) }
}

/**
 * One row after an await, without cloning the whole table to find it.
 */
export function findAnnotation(id: string): Annotation | undefined {
  annotationRows()
  const hit = annCache?.byId.get(id)
  return hit ? cloneAnnotation(hit) : undefined
}

let annNotifyTimer: ReturnType<typeof setTimeout> | null = null
function notifyAnnotationsChanged() {
  if (annNotifyTimer !== null) return
  annNotifyTimer = setTimeout(() => {
    annNotifyTimer = null
    try {
      const windows = BrowserWindow?.getAllWindows?.() ?? []
      for (const w of windows) {
        if (w.isDestroyed?.() || !w.webContents) continue
        safeSend(() => w.webContents.send('annotations:changed'), (e) => {
          console.warn('[mendeley-ng] could not signal an annotation change:', String(e))
        })
      }
    } catch (e) {
      console.warn('[mendeley-ng] could not list windows for an annotation change:', String(e))
    }
  }, ANNOTATION_REFRESH_DEBOUNCE_MS)
  annNotifyTimer?.unref?.()
}

export function disposeAnnotationNotify() {
  if (annNotifyTimer === null) return
  clearTimeout(annNotifyTimer)
  annNotifyTimer = null
}

let annHeadCache: {
  stamp: string | null
  raw: unknown
  rows: Annotation[]
  index: AnnotationRowIndex | null
} | null = null

async function annotationChainHead() {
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

function assertAnnotationTable(): void {
  assertAnnotationRaw(readTableJson(annFile()))
}

// 同步自检绕过私有链头，直接校验磁盘上的原文件。
export function saveAnnotations(list: Annotation[]) {
  assertAnnotationTable()
  if (!Array.isArray(list)) throw new Error('标注列表格式不正确，原文件未被替换。')
  atomicWriteJson(annFile(), list, 1, assertAnnotationsBytes)
  invalidateAnnotations()
}

let annotationRevision = 0
function invalidateAnnotations() {
  annotationRevision++
  annotationReads.retire()
  annCache = null
  annHeadCache = null
}

async function rememberAnnotationChainWrite(rows: Annotation[]): Promise<void> {
  const revision = annotationRevision
  const stamp = await fileStampAsync(annFile())
  if (stamp === null || revision !== annotationRevision) return
  annHeadCache = { stamp, raw: rows, rows, index: null }
}

type AnnotationHead = Awaited<ReturnType<typeof annotationChainHead>>
type AnnotationDecision = Annotation[] | typeof SKIP_JSON_WRITE

// 整表覆盖和局部变换共用一次读取和一次提交。失败或跳写时不碰缓存、不发通知。
async function queueAnnotationWrite(decide: (head: AnnotationHead) => AnnotationDecision | Promise<AnnotationDecision>) {
  let written: Annotation[] | undefined
  await queueJsonTransform(annFile(), async () => {
    const answer = await decide(await annotationChainHead())
    if (answer !== SKIP_JSON_WRITE) written = answer
    return answer
  }, 1, '.queue.tmp', assertAnnotationsBytes)
  if (!written) return
  invalidateAnnotations()
  await rememberAnnotationChainWrite(written)
  notifyAnnotationsChanged()
}

// 变换只替换行。按篇结果不能无歧义地还原时，才退回整表变换。
export async function queueAnnotationsTransform(
  mutator: (current: Annotation[]) => Annotation[] | Promise<Annotation[]>,
  scopeDocId?: string
): Promise<void> {
  await queueAnnotationWrite(async ({ rows: current, index }) => {
    let next: Annotation[]
    let scopedChanged: boolean | null = null
    if (scopeDocId === undefined) {
      next = await mutator(current)
    } else {
      const rowIndex = index()
      const before = annotationScopedRows(current, rowIndex, scopeDocId)
      const scoped = await mutator(before)
      if (!Array.isArray(scoped)) throw new Error('标注列表格式不正确，原文件未被替换。')
      if (scopedAnswerIsSame(before, scoped)) return SKIP_JSON_WRITE
      if (scopedAnswerKeepsRows(before, scoped)) {
        next = restoreScopedAnswer(current, rowIndex, scopeDocId, scoped)
        scopedChanged = scopedAnswerChanged(before, scoped)
      } else {
        next = await mutator(current)
        if (Array.isArray(next)) {
          scopedChanged = scopedFallbackChanged(current, next, rowIndex, scopeDocId)
        }
      }
    }
    if (!Array.isArray(next)) throw new Error('标注列表格式不正确，原文件未被替换。')
    assertAnnotationRaw(next)
    const changed = scopedChanged === null ? annotationTableChanged(current, next) : scopedChanged
    return changed ? next : SKIP_JSON_WRITE
  })
}

export async function saveAnnotationsAsync(list: Annotation[]): Promise<void> {
  if (!Array.isArray(list)) throw new Error('标注列表格式不正确，原文件未被替换。')
  assertAnnotationRaw(list)
  await queueAnnotationWrite(({ raw }) => {
    const changed = raw === undefined || annotationTableChanged(raw as unknown[], list)
    return changed ? list : SKIP_JSON_WRITE
  })
}
