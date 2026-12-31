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

  it.each(['原文', ''])('上次保存未返回时改回「%s」，以最后一次失焦为准', async (original) => {
    const first = deferred<{ ok: boolean }>()
    const setNote = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ ok: true })
    const report = vi.fn()
    const initial: Record<string, string> = original ? { a: original } : {}
    const notes = new DocumentNotes({ loadNotes: async () => initial, setNote }, report)
    await notes.load()
    notes.edit('a', '中间稿')
    const saving = notes.save('a')
    await Promise.resolve()
    notes.edit('a', original)
    const reverted = notes.save('a')
    expect(notes.save('a')).toBe(reverted)
    expect(setNote.mock.calls).toEqual([['a', '中间稿']])
    const earlyReports = report.mock.calls.length
    first.resolve({ ok: true })
    await Promise.all([saving, reverted])
    expect(setNote.mock.calls).toEqual([['a', '中间稿'], ['a', original]])
    expect(earlyReports).toBe(0)
    expect(report.mock.calls).toEqual([['a', true]])
    expect(notes.savedNotes()).toEqual(initial)
    expect(notes.text('a')).toBe(original)
    notes.edit('a', original)
    await notes.save('a')
    expect(setNote).toHaveBeenCalledTimes(2)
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

  it('旧写失败而新草稿已存在时报告失败并保留新草稿，重试写的是新草稿', async () => {
    const old = deferred<{ ok: boolean }>()
    const setNote = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue({ ok: true })
    const report = vi.fn()
    const notes = new DocumentNotes({ loadNotes: async () => ({ a: '旧' }), setNote }, report)
    await notes.load()
    notes.edit('a', '一稿')
    const leaving = notes.save('a')
    notes.edit('a', '二稿') // 正在编辑，还没排队新的写入
    old.reject(Error('写入失败'))
    await leaving
    expect(report).toHaveBeenCalledWith('a', false)
    expect(notes.failed('a')).toBe(true)
    expect(notes.text('a')).toBe('二稿')
    expect(notes.savedNotes().a).toBe('旧')
    await notes.save('a') // 错误横幅旁的重试按钮
    expect(notes.failed('a')).toBe(false)
    expect(notes.savedNotes().a).toBe('二稿')
    expect(setNote.mock.calls).toEqual([['a', '一稿'], ['a', '二稿']])
    expect(report.mock.calls).toEqual([['a', false], ['a', true]])
  })
})

describe('外部写入后的显式失效', () => {
  it('reload 期间 status 保持 ready，编辑不会丢按键', async () => {
    const gate = deferred<Record<string, string>>()
    const loadNotes = vi.fn()
      .mockResolvedValueOnce({ a: '旧' })
      .mockReturnValueOnce(gate.promise)
    const setNote = vi.fn().mockResolvedValue({ ok: true })
    const notes = new DocumentNotes({ loadNotes, setNote }, vi.fn())
    await notes.load()
    expect(notes.status).toBe('ready')

    const reloading = notes.reload()
    expect(notes.status).toBe('ready')
    notes.edit('a', '正在')
    notes.edit('a', '正在输入')
    expect(notes.text('a')).toBe('正在输入')

    gate.resolve({ a: '外部写入', b: '另一篇' })
    await reloading
    expect(notes.status).toBe('ready')
    expect(notes.savedNotes()).toEqual({ a: '外部写入', b: '另一篇' })
    expect(notes.text('a')).toBe('正在输入')
    expect(notes.text('b')).toBe('另一篇')
    await notes.save('a')
    expect(setNote).toHaveBeenCalledWith('a', '正在输入')
  })

  it('ready 后外部换新笔记，reload 只换已落盘快照，不覆盖正在编辑的草稿', async () => {
    let disk: Record<string, string> = { a: '甲的旧笔记', b: '乙的旧笔记' }
    const setNote = vi.fn().mockResolvedValue({ ok: true })
    const notes = new DocumentNotes({ loadNotes: async () => disk, setNote }, vi.fn())
    await notes.load()
    expect(notes.text('b')).toBe('乙的旧笔记')
    notes.edit('a', '正在编辑')
    disk = { a: '外部写入', b: '乙的新笔记', c: '新增' }
    // load() 本身仍然是一次性初始化
    await notes.load()
    expect(notes.savedNotes().b).toBe('乙的旧笔记')
    await notes.reload()
    expect(notes.status).toBe('ready')
    expect(notes.savedNotes()).toEqual(disk)
    expect(notes.text('a')).toBe('正在编辑')
    expect(notes.text('b')).toBe('乙的新笔记')
    expect(notes.text('c')).toBe('新增')
    await notes.save('a')
    expect(setNote).toHaveBeenCalledWith('a', '正在编辑')
    expect(notes.savedNotes()).toEqual({ ...disk, a: '正在编辑' })
  })

  it('reload 不动失败草稿，也不干扰正在进行的写入', async () => {
    let disk: Record<string, string> = { a: '旧' }
    const write = deferred<{ ok: boolean }>()
    const setNote = vi.fn().mockReturnValueOnce(write.promise).mockResolvedValue({ ok: true })
    const report = vi.fn()
    const notes = new DocumentNotes({ loadNotes: async () => disk, setNote }, report)
    await notes.load()
    notes.edit('a', '一稿')
    const pending = notes.save('a')
    disk = { a: '外部写入', b: '另一篇' }
    await notes.reload()
    expect(notes.savedNotes()).toEqual(disk)
    write.resolve({ ok: true })
    await pending
    // 成功回执以新快照为基准合并，另一篇的外部笔记不丢
    expect(notes.savedNotes()).toEqual({ a: '一稿', b: '另一篇' })
    expect(report.mock.calls).toEqual([['a', true]])

    notes.edit('c', '失败的草稿')
    const fail = deferred<{ ok: boolean }>()
    setNote.mockReturnValueOnce(fail.promise)
    const retryable = notes.save('c')
    disk = { a: '一稿', b: '另一篇', c: '外部写入' }
    await notes.reload()
    fail.reject(Error('写入失败'))
    await retryable
    expect(notes.failed('c')).toBe(true)
    expect(notes.text('c')).toBe('失败的草稿')
    expect(notes.savedNotes()).toEqual(disk)
  })

  it('reload 读失败进入 error 且保留草稿与旧快照，恢复后可重试', async () => {
    let disk: Record<string, string> = { a: '旧' }
    const loadNotes = vi.fn(async () => {
      if (disk.a === '坏') throw Error('无法读取')
      return disk
    })
    const notes = new DocumentNotes({ loadNotes, setNote: async () => ({ ok: true }) }, vi.fn())
    await notes.load()
    notes.edit('a', '草稿')
    disk = { a: '坏' }
    await expect(notes.reload()).rejects.toThrow('无法读取')
    expect(notes.status).toBe('error')
    expect(notes.text('a')).toBe('草稿')
    expect(notes.savedNotes()).toEqual({ a: '旧' })
    disk = { a: '新' }
    await notes.reload()
    expect(notes.status).toBe('ready')
    expect(notes.text('a')).toBe('草稿')
    expect(notes.text('b')).toBe('')
    expect(notes.savedNotes()).toEqual({ a: '新' })
    expect(loadNotes).toHaveBeenCalledTimes(3)
  })
})
