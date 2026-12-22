import { raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from './ipcTimeout'
import { IPC_LOCAL_WRITE_TIMEOUT_MS, IPC_STATUS_TIMEOUT_MS } from './timing'
import { createNotesAnswerEpoch, notesReadDecision, notesReadShouldStart } from './notesAnswer'
import { noteSaveIsNoChange } from './noteSaveDecision'
import { FAILURE, ignoreFailure } from '../../shared/failures'

type Notes = Record<string, string>
interface NoteApi {
  loadNotes(): Promise<Notes>
  setNote(id: string, text: string): Promise<{ ok: boolean }>
}

/**
 * The saved-notes object is the `getSnapshot` of a `useSyncExternalStore`.
 * React compares it by identity, and App builds one search haystack per
 * document from it. A window-focus reload that rebuilt the object even when
 * the disk had not changed therefore invalidated `haystack`, `foldedHay`,
 * `corpusWords`, `compactFoldedHay` and `computeLibrarySearch` on every
 * Alt-Tab back to the app: a full-library rebuild for no new information.
 * Same keys and same values mean the same snapshot, so keep the old object.
 */
export function sameNotes(a: Notes, b: Notes): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const k of keys) if (a[k] !== b[k]) return false
  return true
}

/** App 持有此实例：切换或卸载详情面板都不会丢弃待写入的草稿。 */
export class DocumentNotes {
  private saved: Notes = Object.create(null)
  private drafts = new Map<string, { text: string; pending?: boolean; failed?: boolean }>()
  private writes = new Map<string, Promise<void>>()
  private listeners = new Set<() => void>()
  private revision = 0
  /** A focus reload has no cancellation, and a local save publishes a newer
   *  snapshot while it is in the air. The epoch says which read may still
   *  write; `readInFlight` says whether another read is worth starting. */
  private readonly reads = createNotesAnswerEpoch()
  private readInFlight = false
  status: 'idle' | 'loading' | 'ready' | 'error' = 'idle'

  constructor(
    private api: NoteApi,
    private onSaveResult: (id: string, saved: boolean) => void,
    /** Injected so a write that never answers can be tested without a clock. */
    private clock?: TimeoutClock
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  // 搜索和导出只订阅已落盘的快照，不因草稿的每个按键重算。
  savedNotes = () => this.saved
  editorRevision = () => this.revision
  private notify() {
    this.revision++
    this.listeners.forEach((listener) => listener())
  }

  /** `showLoading` belongs to the first read only. A window-focus reload
   * replaces the saved snapshot while `status` stays `ready`, so `edit()`
   * keeps accepting keystrokes; drafts, pending and failed state are never
   * touched. A failed read still reports `error` and throws. */
  private async fetchSaved(showLoading: boolean) {
    if (!notesReadShouldStart(this.readInFlight, this.status, showLoading)) return
    this.readInFlight = true
    const mine = this.reads.claim()
    if (showLoading) {
      this.status = 'loading'
      this.notify()
    }
    try {
      // `status === 'loading'` disables the textarea and makes `edit()` drop
      // every keystroke. Only `error` shows the retry button, and only a
      // rejection reaches that branch: an invoke that never answered left
      // the panel at 「正在读取本地笔记…」 accepting nothing forever. The
      // local ceiling goes through the same `catch`, so the existing retry
      // button is the one way out. No network is involved in this read.
      const next: Notes = Object.assign(Object.create(null), await raceWithTimeout(
        this.api.loadNotes(), IPC_STATUS_TIMEOUT_MS,
        () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
      ))
      // Notify only when a subscriber could learn something: a changed
      // snapshot or a changed status. A read whose generation has been
      // overtaken by a save or a newer read does neither, so the whole
      // search memo chain is not rebuilt for an answer nobody asked for.
      const decision = notesReadDecision(
        this.reads.isCurrent(mine), 'answer', !sameNotes(this.saved, next), this.status === 'ready'
      )
      if (decision.applySnapshot) this.saved = next
      if (decision.status) this.status = decision.status
      if (decision.notify) this.notify()
    } catch (e) {
      // A stale failure is not the reader's problem: no error banner, no
      // retry button over a table a newer answer has already repaired.
      const decision = notesReadDecision(this.reads.isCurrent(mine), 'failure', false, false)
      if (decision.status) this.status = decision.status
      if (decision.notify) this.notify()
      if (decision.reportFailure) throw e
    } finally {
      this.readInFlight = false
    }
  }

  /** 一次性初始化：ready 之后不再重读磁盘。 */
  async load() {
    await this.fetchSaved(true)
  }

  /**
   * 外部写入磁盘后显式失效（窗口聚焦也会调用）：只替换已落盘快照，drafts
   * 一律不动，且 status 保持 ready，否则 reload 期间 edit() 会丢按键。
   * 因此正在编辑、待写或上一次写失败的草稿都不被覆盖；没有草稿的
   * 文献通过 text() 自然读到新快照。失败则 status 变 error 并抛出。
   */
  async reload() {
    await this.fetchSaved(false)
  }

  text(id: string) { return this.drafts.get(id)?.text ?? this.saved[id] ?? '' }
  failed(id: string) { return this.drafts.get(id)?.failed === true }
  edit(id: string, text: string) {
    if (this.status !== 'ready') return
    this.drafts.set(id, { text })
    this.notify()
  }

  save(id: string): Promise<void> {
    const draft = this.drafts.get(id)
    const previous = this.writes.get(id) ?? Promise.resolve()
    if (!draft || draft.pending) return previous
    const text = draft.text.trim()
    // A keystroke that was undone leaves a draft equal to the saved snapshot.
    // There is nothing to write, no timer to start and no notes file to load
    // in the main process; clearing the draft also clears any stale failure
    // line. A previously failed draft still goes through so its retry button
    // can ask the disk again.
    if (noteSaveIsNoChange(this.saved[id] ?? '', text, draft.failed === true)) {
      this.drafts.delete(id)
      this.onSaveResult(id, true)
      this.notify()
      return previous
    }
    draft.pending = true
    // 同篇按失焦顺序写入；另一篇不必等。旧回执只确认自己的草稿。
    const write = previous.then(async () => {
      try {
        // `fetchSaved` has a ceiling on the read door; this is the write
        // door. A lost `notes:set` used to hold `draft.pending` forever, so
        // the next save returned the same pending promise, 「笔记未保存，重试」
        // never appeared and every later note from this paper stayed queued
        // behind a write that had no answer. The existing catch and finally
        // turn the timeout into a failed draft and free the chain.
        const answer = await raceWithTimeout(
          this.api.setNote(id, text),
          IPC_LOCAL_WRITE_TIMEOUT_MS,
          () => unresponsiveIpcError(IPC_LOCAL_WRITE_TIMEOUT_MS),
          this.clock
        )
        if (!answer.ok) throw new Error('笔记写入未确认')
        const next: Notes = Object.assign(Object.create(null), this.saved)
        if (text) next[id] = text
        else delete next[id]
        this.saved = next
        // A confirmed local write is a newer publication than any read that
        // is still in the air. Without this, a slow focus reload started a
        // moment earlier answers with the pre-write table and drops the note
        // from search, export and the cross-document notes pane.
        this.reads.observe()
        if (this.drafts.get(id) === draft) {
          this.drafts.delete(id)
          this.onSaveResult(id, true)
        }
      } catch (e) {
        // The banner and its retry button already answer the reader; naming
        // the swallowed failure keeps the diagnostic tally able to tell a
        // lost channel from a refused write without putting either on screen.
        ignoreFailure(FAILURE.noteSaveFailed, e)
        const current = this.drafts.get(id)
        if (current === draft) {
          draft.failed = true
          this.onSaveResult(id, false)
        } else if (current) {
          // 旧写失败时新草稿已替换：不能删掉或标错它，但错误必须报告，
          // 否则错误横幅和重试按钮都不出现。新草稿已有自己的写在排队时
          // 由那个写带来回执；否则由新草稿承接 failed 并报告这次失败。
          if (!current.pending) {
            current.failed = true
            this.onSaveResult(id, false)
          }
        } else {
          this.onSaveResult(id, false)
        }
      } finally {
        draft.pending = false
        if (this.writes.get(id) === write) this.writes.delete(id)
        this.notify()
      }
    })
    this.writes.set(id, write)
    return write
  }
}
