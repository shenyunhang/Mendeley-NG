type Notes = Record<string, string>
interface NoteApi {
  loadNotes(): Promise<Notes>
  setNote(id: string, text: string): Promise<{ ok: boolean }>
}

/** App 持有此实例：切换或卸载详情面板都不会丢弃待写入的草稿。 */
export class DocumentNotes {
  private saved: Notes = Object.create(null)
  private drafts = new Map<string, { text: string; pending?: boolean; failed?: boolean }>()
  private writes = new Map<string, Promise<void>>()
  private listeners = new Set<() => void>()
  private revision = 0
  status: 'idle' | 'loading' | 'ready' | 'error' = 'idle'

  constructor(private api: NoteApi, private onSaveResult: (id: string, saved: boolean) => void) {}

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

  async load() {
    if (this.status === 'loading' || this.status === 'ready') return
    this.status = 'loading'
    this.notify()
    try {
      this.saved = Object.assign(Object.create(null), await this.api.loadNotes())
      this.status = 'ready'
    } catch (e) {
      this.status = 'error'
      throw e
    } finally {
      this.notify()
    }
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
    draft.pending = true
    const text = draft.text.trim()
    // 同篇按失焦顺序写入；另一篇不必等。旧回执只确认自己的草稿。
    const write = previous.then(async () => {
      try {
        if (!(await this.api.setNote(id, text)).ok) throw new Error('笔记写入未确认')
        const next: Notes = Object.assign(Object.create(null), this.saved)
        if (text) next[id] = text
        else delete next[id]
        this.saved = next
        if (this.drafts.get(id) === draft) {
          this.drafts.delete(id)
          this.onSaveResult(id, true)
        }
      } catch {
        if (this.drafts.get(id) === draft) {
          draft.failed = true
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
