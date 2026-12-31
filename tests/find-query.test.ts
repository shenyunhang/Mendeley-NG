import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { usePdfFind } from '../src/lib/hooks/usePdfFind'
import { findInPage } from '../src/lib/pdffind'
import { FIND_QUERY_DEBOUNCE_MS } from '../src/lib/timing'
import fs from 'node:fs'
import path from 'node:path'

import { MIN_FIND_QUERY_LENGTH, normaliseQuery } from '../src/lib/searchScope'

vi.mock('../src/lib/pdffind', () => ({ findInPage: vi.fn() }))

describe('PDF 查找词的来源', () => {
  let root: ReturnType<typeof createRoot>
  let find: ReturnType<typeof usePdfFind>

  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.mocked(findInPage).mockReset()
  })

  function mount(waitForPage?: Promise<void>) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    // 探针不渲染元素，只提供 React 根节点和 hook 监听事件所需的接口。
    const doc = Object.assign(new EventTarget(), { documentElement: { dataset: {} } })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }))
    root = createRoot(Object.assign(new EventTarget(), {
      nodeType: 1, tagName: 'DIV', ownerDocument: doc
    }) as unknown as HTMLDivElement)

    vi.mocked(findInPage).mockImplementation(async (_pdf, _cache, page) => {
      await waitForPage
      return [{ page, rects: [] }]
    })
    const options = {
      pdf: {} as NonNullable<Parameters<typeof usePdfFind>[0]['pdf']>,
      numPages: 2, docKey: 'paper', pageRef: { current: 2 }, paneRef: { current: null },
      onJump: vi.fn()
    }
    function Probe({ hitQuery }: { hitQuery: string }) {
      find = usePdfFind({ ...options, hitQuery })
      return null
    }
    const render = (hitQuery: string) => root.render(createElement(Probe, { hitQuery }))
    act(() => render('  Alpha  '))
    return { render, onJump: options.onJump }
  }

  async function scan() {
    await act(async () => { await vi.advanceTimersByTimeAsync(FIND_QUERY_DEBOUNCE_MS) })
  }

  it('自动带词只定位当前页；手动改词和外部清空同批提交时保留查找并跳到首个命中', async () => {
    const { render, onJump } = mount()
    await scan()
    expect(find.findQ).toBe('Alpha')
    expect(find.findOpen).toBe(true)
    expect(find.findAt).toBe(1)
    expect(onJump).not.toHaveBeenCalled()

    act(() => {
      find.setFindQ('Beta')
      render('')
    })
    expect(find.findQ).toBe('Beta')
    expect(find.findOpen).toBe(true)
    await scan()
    expect(find.findAt).toBe(0)
    expect(onJump.mock.calls).toEqual([[1]])
  })

  it('手动改词时旧扫描即刻失效，即使页面早于 effect 清理返回', async () => {
    let release!: () => void
    const { render, onJump } = mount(new Promise<void>((resolve) => { release = resolve }))
    act(() => find.setFindOpen(true))
    await scan()
    expect(find.findBusy).toBe(true)
    await act(async () => {
      find.setFindQ('Beta')
      release()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(onJump).not.toHaveBeenCalled()
    expect(find.findAt).toBe(0)
    await scan()
    expect(vi.mocked(findInPage).mock.calls.map((call) => call[3])).toEqual([
      'alpha', 'alpha', 'beta', 'beta'
    ])
    expect(onJump.mock.calls).toEqual([[1]])
    act(() => render(''))
    expect(find.findOpen).toBe(true)
    expect(find.findQ).toBe('Beta')
    expect(find.findHits).toHaveLength(2)
  })

  it('改词后即使旧防抖计时器先于 effect 清理到期，也不再开始旧扫描', async () => {
    const { onJump } = mount()
    act(() => find.setFindOpen(true))
    await act(async () => {
      find.setFindQ('Beta')
      await vi.advanceTimersByTimeAsync(FIND_QUERY_DEBOUNCE_MS)
    })
    expect(findInPage).not.toHaveBeenCalled()
    await scan()
    expect(onJump.mock.calls).toEqual([[1]])
  })

  it('重复输入相同值不打断自动扫描，也不接管外部查找', async () => {
    let release!: () => void
    const { render, onJump } = mount(new Promise<void>((resolve) => { release = resolve }))
    await scan()
    expect(find.findBusy).toBe(true)
    act(() => find.setFindQ('Alpha'))
    await act(async () => { release() })
    expect(find.findBusy).toBe(false)
    expect(find.findAt).toBe(1)
    expect(onJump).not.toHaveBeenCalled()
    act(() => render(''))
    expect(find.findOpen).toBe(false)
    expect(find.findQ).toBe('')
  })
})

/**
 * Finding a word inside one PDF walks every page through pdf.js. Its word,
 * the key an answer is filed under, and the needle handed to findInPage must
 * be the same normalisation: a mismatch means an answer can never match the
 * word it belongs to. The key and the needle used to be two private copies
 * of `trim().toLowerCase()`, outside the source-string guard that covers the
 * search UIs.
 */

function repoRoot(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** Copied verbatim from usePdfFind.ts before the change. */
const legacyKey = (s: string): string => s.trim().toLowerCase()

describe('the find word is the one shared normalisation', () => {
  const plain = [
    '', ' ', 'Deep Learning', '  Deep Learning  ', 'DEEP LEARNING',
    '中文检索', 'a1 b2 c3', 'arXiv:2401.00001', 'Alpha',
    '  mixed Case words  ', 'Back propagation'
  ]

  it('agrees with the old key on ordinary input', () => {
    for (const s of plain) {
      expect(normaliseQuery(s), JSON.stringify(s)).toBe(legacyKey(s))
    }
  })

  it('proves the old key really diverged on folded whitespace', () => {
    expect(legacyKey('deep  learning')).toBe('deep  learning')
    expect(normaliseQuery('deep  learning')).toBe('deep learning')
    expect(normaliseQuery('deep\tlearning')).toBe('deep learning')
    expect(normaliseQuery('deep\nlearning')).toBe('deep learning')
  })

  it('folding the needle finds a hit the old needle missed', () => {
    // findInPage searches `hay.toLowerCase().indexOf(needle)`. Feeding the
    // folded needle is a real widening, not a cosmetic rewrite.
    const hay = 'We study Deep Learning here'
    const typed = 'DEEP  LEARNING'
    expect(hay.toLowerCase().indexOf(legacyKey(typed))).toBe(-1)
    expect(hay.toLowerCase().indexOf(normaliseQuery(typed))).toBeGreaterThanOrEqual(0)
    // rectsForRange uses needle.length for the marked range, which is still
    // exactly the length of the substring that was found.
    const needle = normaliseQuery(typed)
    const at = hay.toLowerCase().indexOf(needle)
    expect(hay.toLowerCase().slice(at, at + needle.length)).toBe(needle)
  })

  it('names the two-character floor instead of a literal', () => {
    expect(MIN_FIND_QUERY_LENGTH).toBe(2)
    expect(normaliseQuery('中').length).toBeLessThan(MIN_FIND_QUERY_LENGTH)
    expect(normaliseQuery('中文').length).toBeGreaterThanOrEqual(MIN_FIND_QUERY_LENGTH)
  })
})

describe('the hook no longer keeps a private normalisation', () => {
  const oldKey = '.trim().toLowerCase()'
  it('the detector can see the old shape', () => {
    expect('const key = findQ' + oldKey).toContain(oldKey)
  })

  it('key, needle and the length check all use the shared rule', () => {
    const src = read('src/lib/hooks/usePdfFind.ts')
    expect(src).not.toContain(oldKey)
    expect(src).toContain('const key = normaliseQuery(findQ)')
    expect(src).toContain('const needle = normaliseQuery(q)')
    expect(src).toContain('const q = normaliseQuery(raw)')
    expect(src).toContain('q.length < MIN_FIND_QUERY_LENGTH')
    expect(src).toContain('needle.length < MIN_FIND_QUERY_LENGTH')
    // Smoke (164) asserts that the named delay replaced the old literal:
    // the constant must be wired and the bare 250 must be gone.
    expect(src).toContain('FIND_QUERY_DEBOUNCE_MS')
    expect(src).not.toContain('runFind(findQ), 250)')
    // The box still shows the word the reader searched for.
    expect(src).toContain('setFindQ(raw)')
  })

  it('the references index keeps its own one-character floor on purpose', () => {
    expect(read('electron/main/refsindex.ts')).toContain('const MIN_QUERY = 1')
  })
})
