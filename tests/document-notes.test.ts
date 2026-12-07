import { describe, expect, it, vi } from 'vitest'
import { DocumentNotes } from '../src/lib/documentNotes'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('文献笔记的读取、失焦和切换', () => {
  it('初始读取只有一次；读失败或未返回时不能用空编辑框覆盖旧笔记', async () => {
    const first = deferred<Record<string, string>>()
    const loadNotes = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ a: '旧笔记' })
    const setNote = vi.fn().mockResolvedValue({ ok: true })
    const notes = new DocumentNotes({ loadNotes, setNote }, vi.fn())
    const pending = notes.load()
    void notes.load() // StrictMode 的第二次挂载
    notes.edit('a', '误输入')
    await notes.save('a')
    expect(notes.status).toBe('loading')
    expect(loadNotes).toHaveBeenCalledTimes(1)
    first.reject(Error('无法读取'))
    await expect(pending).rejects.toThrow('无法读取')
    expect(notes.status).toBe('error')
    notes.edit('a', '')
    await notes.save('a')
    expect(setNote).not.toHaveBeenCalled()
    await notes.load()
    expect(notes.text('a')).toBe('旧笔记')
    notes.edit('a', ' ')
    await notes.save('a')
    await notes.load() // 已确认的删除不能被第二次初始化复活
    expect(loadNotes).toHaveBeenCalledTimes(2)
    expect(notes.savedNotes()).toEqual({})
    expect(setNote).toHaveBeenCalledWith('a', '')
  })

  it('A→B→A：旧回执不丢新草稿，跨文献乱序确认也不覆盖搜索快照', async () => {
    const a1 = deferred<{ ok: boolean }>()
    const a2 = deferred<{ ok: boolean }>()
    const setNote = vi.fn((id: string, text: string) => id === 'b' ? Promise.resolve({ ok: true }) :
      text === '一稿' ? a1.promise : a2.promise)
    const notes = new DocumentNotes({ loadNotes: async () => ({ a: '旧', c: '保留' }), setNote }, vi.fn())
    await notes.load()
    const initial = notes.savedNotes()
    notes.edit('a', '一稿')
    const leavingA = notes.save('a')
    expect(notes.save('a')).toBe(leavingA) // blur 和退出面板同时请求保存
    expect(notes.savedNotes()).toBe(initial)
    expect(notes.text('b')).toBe('')
    notes.edit('b', '乙')
    await notes.save('b')
    expect(notes.text('a')).toBe('一稿')
    notes.edit('a', ' 二稿 ')
    const latest = notes.save('a')
    expect(setNote.mock.calls).toEqual([['a', '一稿'], ['b', '乙']])
    a1.resolve({ ok: true })
    await leavingA
    expect(notes.text('a')).toBe(' 二稿 ')
    expect(notes.savedNotes()).toEqual({ a: '一稿', b: '乙', c: '保留' })
    a2.resolve({ ok: true })
    await latest
    expect(setNote.mock.calls.at(-1)).toEqual(['a', '二稿'])
    expect(notes.savedNotes()).toEqual({ a: '二稿', b: '乙', c: '保留' })
    await notes.save('a')
    expect(setNote).toHaveBeenCalledTimes(3)
  })

  it.each(['抛错', '未确认'])('%s 后返回原文献可不改字重试，失败不会更新搜索快照', async (kind) => {
    const setNote = vi.fn().mockResolvedValue({ ok: true })
    if (kind === '抛错') setNote.mockRejectedValueOnce(Error('写入失败'))
    else setNote.mockResolvedValueOnce({ ok: false })
    const report = vi.fn()
    const notes = new DocumentNotes({ loadNotes: async () => ({ a: '旧', b: '乙' }), setNote }, report)
    await notes.load()
    notes.edit('a', '草稿')
    const write = notes.save('a')
    expect(notes.text('b')).toBe('乙')
    await write
    expect(report).toHaveBeenCalledWith('a', false)
    expect(notes.failed('b')).toBe(false)
    expect(notes.failed('a')).toBe(true)
    expect(notes.text('a')).toBe('草稿')
    expect(notes.savedNotes().a).toBe('旧')
    await notes.save('a')
    expect(notes.failed('a')).toBe(false)
    expect(notes.savedNotes().a).toBe('草稿')
    expect(report.mock.calls).toEqual([['a', false], ['a', true]])
    expect(setNote.mock.calls).toEqual([['a', '草稿'], ['a', '草稿']])
  })

  it('旧写入失败不会标错或阻塞较新的修改', async () => {
    const old = deferred<{ ok: boolean }>()
    const setNote = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ok: true })
    const report = vi.fn()
    const notes = new DocumentNotes({ loadNotes: async () => ({}), setNote }, report)
    await notes.load()
    notes.edit('a', '一稿')
    void notes.save('a')
    notes.edit('a', '二稿')
    const latest = notes.save('a')
    old.reject(Error('失败'))
    await latest
    expect(report.mock.calls).toEqual([['a', true]])
    expect(notes.savedNotes().a).toBe('二稿')
  })
})
