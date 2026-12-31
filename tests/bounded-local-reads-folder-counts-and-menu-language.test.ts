/**
 * The surfaces this pass closed.
 *
 * - Three local waits had no clock: the one-shot start-up reads, the bytes of
 *   a dropped PDF, and the cancel sent after a run was already abandoned.
 * - `folderCount` rebuilt a Map with identical numbers on every single-row
 *   edit, breaking `memo(FolderTree)` and repainting the whole sidebar.
 * - The hidden native application menu never followed the interface
 *   language, so Alt revealed Chinese labels on an English window.
 * - Two empty states and two keyboard states lacked the same answer the
 *   pointer or the neighbouring pane already had.
 *
 * The read rules and the counter are pure. The rest are source-level guards
 * for wiring, CSS, the dictionary, the tsconfig whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  boundedLocalRead,
  readImportBytes,
  runBoundCancel
} from '../src/lib/boundedLocalRead'
import {
  createFolderCountCounter,
  folderCountReference
} from '../src/lib/folderCounts'
import { translate, translatedKeys } from '../src/lib/i18n'
import {
  IMPORT_READ_BYTES_TIMEOUT_MS,
  IPC_LOCAL_WRITE_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS
} from '../src/lib/timing'
import type { TimeoutClock } from '../shared/clocks'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

/** A clock whose timers only fire when the test says so. */
const fakeClock = () => {
  type Job = { at: number; fn: () => void }
  let now = 0
  let id = 0
  const jobs = new Map<number, Job>()
  const clock: TimeoutClock = {
    set: (fn, ms) => {
      const key = ++id
      jobs.set(key, { at: now + ms, fn })
      return key
    },
    clear: (h) => jobs.delete(h as number),
    now: () => now
  }
  return {
    clock,
    advance: (ms: number) => {
      now += ms
      for (const [key, job] of [...jobs]) {
        if (job.at > now) continue
        jobs.delete(key)
        job.fn()
      }
    },
    pending: () => jobs.size
  }
}

const deferred = <T>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

interface Row { id: string; folder_uuids?: string[] }
const row = (id: string, ids?: string[]): Row => ({ id, folder_uuids: ids })
const FOLDERS = [{ id: 'a' }, { id: 'b' }, { id: 'orphan' }]
const SUBTREE = new Map<string, string[]>([
  ['a', ['a', 'b', 'b']],
  ['b', ['b']],
  ['orphan', ['orphan']]
])

describe('the three last local waits answer or fail by a named clock', () => {
  it('a one-shot read passes its answer through and clears the timer', async () => {
    const c = fakeClock()
    const onFailure = (e: unknown) => { throw e }
    const answer = await boundedLocalRead(Promise.resolve('dark'), 'light', onFailure, c.clock)
    expect(answer).toBe('dark')
    expect(c.pending()).toBe(0)
  })

  it('a rejection returns the fallback and names the failure once', async () => {
    const c = fakeClock()
    const seen: unknown[] = []
    const answer = await boundedLocalRead(
      Promise.reject(new Error('channel lost')), '',
      (e) => seen.push(e), c.clock
    )
    expect(answer).toBe('')
    expect(seen.length).toBe(1)
    expect(c.pending()).toBe(0)
  })

  it('a channel that never answers becomes a neutral fallback at the ceiling', async () => {
    const c = fakeClock()
    const seen: unknown[] = []
    const never = deferred<string>()
    const answer = boundedLocalRead(
      never.promise, 'unset', (e) => seen.push(e), c.clock
    )
    c.advance(IPC_STATUS_TIMEOUT_MS - 1)
    expect(seen.length).toBe(0)
    c.advance(1)
    expect(await answer).toBe('unset')
    expect(seen.length).toBe(1)
    expect(String(seen[0])).toContain(`IPC 未在 ${IPC_STATUS_TIMEOUT_MS} ms 内答复`)
    // A local read must not be described as a network timeout.
    expect(String(seen[0])).not.toContain('timeout')
    // The loser keeps a handler, so the late answer is not unhandled.
    never.resolve('late')
    await never.promise
    expect(c.pending()).toBe(0)
  })

  it('the import read gets the local-write ceiling, not a status read', () => {
    expect(IMPORT_READ_BYTES_TIMEOUT_MS).toBe(IPC_LOCAL_WRITE_TIMEOUT_MS)
    expect(IPC_LOCAL_WRITE_TIMEOUT_MS).toBeGreaterThan(IPC_STATUS_TIMEOUT_MS)
  })

  it('import bytes pass through, and a stalled read rejects at its own ceiling', async () => {
    const c = fakeClock()
    const bytes = new ArrayBuffer(8)
    expect(await readImportBytes(() => Promise.resolve(bytes), c.clock)).toBe(bytes)
    const never = deferred<ArrayBuffer>()
    const answer = readImportBytes(() => never.promise, c.clock)
    const failure = answer.catch((e) => e)
    c.advance(IMPORT_READ_BYTES_TIMEOUT_MS - 1)
    c.advance(1)
    expect(String(await failure)).toContain(`IPC 未在 ${IMPORT_READ_BYTES_TIMEOUT_MS} ms 内答复`)
    never.resolve(new ArrayBuffer(1))
    await never.promise
    expect(c.pending()).toBe(0)
  })

  it('a cancel after giving up reports success, rejection and silence once each', async () => {
    const c = fakeClock()
    const ok: unknown[] = []
    await runBoundCancel(() => Promise.resolve({ ok: true }), (e) => ok.push(e), c.clock)
    expect(ok.length).toBe(0)

    const bad: unknown[] = []
    await runBoundCancel(() => Promise.reject(new Error('stop lost')), (e) => bad.push(e), c.clock)
    expect(bad.length).toBe(1)

    const late: unknown[] = []
    const never = deferred<unknown>()
    const done = runBoundCancel(() => never.promise, (e) => late.push(e), c.clock)
    c.advance(IPC_STATUS_TIMEOUT_MS)
    await done
    expect(late.length).toBe(1)
    expect(String(late[0])).not.toContain('timeout')
    never.resolve(null)
    await never.promise
  })
})

describe('folder badges keep their Map identity when the numbers do not change', () => {
  it('agrees with the old walk on duplicates, missing memberships and orphans', () => {
    const docs = [
      row('1', ['a', 'a']), row('2'), row('3', ['b']), row('4', ['gone'])
    ]
    const input = { docs, folders: FOLDERS, subtree: SUBTREE }
    expect(createFolderCountCounter().counts(input)).toEqual(folderCountReference(input))
  })

  it('a single replaced row with the same membership array keeps the Map', () => {
    const counter = createFolderCountCounter()
    const shared = ['a']
    const docs = [row('1', shared), row('2', ['b']), row('3')]
    const first = counter.counts({ docs, folders: FOLDERS, subtree: SUBTREE })
    const next = [{ ...docs[0] }, docs[1], docs[2]]
    const second = counter.counts({ docs: next, folders: FOLDERS, subtree: SUBTREE })
    expect(second).toBe(first)
    expect(second).toEqual(folderCountReference({ docs: next, folders: FOLDERS, subtree: SUBTREE }))
  })

  it('one changed membership changes only the numbers the old walk would change', () => {
    const counter = createFolderCountCounter()
    const docs = [row('1', ['a']), row('2', ['b']), row('3')]
    const first = counter.counts({ docs, folders: FOLDERS, subtree: SUBTREE })
    const next = [docs[0], docs[1], row('3', ['b'])]
    const input = { docs: next, folders: FOLDERS, subtree: SUBTREE }
    const second = counter.counts(input)
    expect(second).not.toBe(first)
    expect(second).toEqual(folderCountReference(input))
    // `a`'s subtree deliberately lists `b` twice, so the rollup counts one
    // new `b` row twice; the reference walk above already says the same.
    expect(second.get('a')).toBe((first.get('a') ?? 0) + 2)
    expect(second.get('b')).toBe((first.get('b') ?? 0) + 1)
  })

  it('a new folder identity with the same ids and order keeps the Map', () => {
    const counter = createFolderCountCounter()
    const docs = [row('1', ['a'])]
    const input = { docs, folders: FOLDERS, subtree: SUBTREE }
    const first = counter.counts(input)
    const second = counter.counts({
      docs: [...docs], folders: FOLDERS.map((f) => ({ ...f })), subtree: SUBTREE
    })
    expect(second).toBe(first)
  })

  it('a subtree change, an added row and a removed row all match the old walk', () => {
    const counter = createFolderCountCounter()
    const docs = [row('1', ['a']), row('2', ['b'])]
    const shapes = [
      { docs, folders: FOLDERS, subtree: new Map([['a', ['a', 'b']], ['b', ['b']]]) },
      { docs: [...docs, row('3', ['orphan'])], folders: FOLDERS, subtree: SUBTREE },
      { docs: [docs[0]!], folders: FOLDERS, subtree: SUBTREE },
      { docs: [], folders: FOLDERS, subtree: SUBTREE }
    ]
    for (const input of shapes) {
      expect(counter.counts(input)).toEqual(folderCountReference(input))
    }
  })

  it('a large library with one edited row still hands back the same object', () => {
    const counter = createFolderCountCounter()
    const docs: Row[] = Array.from({ length: 5000 }, (_, i) =>
      row(String(i), i % 7 === 0 ? ['a', 'b'] : ['b'])
    )
    const input = { docs, folders: FOLDERS, subtree: SUBTREE }
    const first = counter.counts(input)
    const next = docs.slice()
    next[2500] = { ...next[2500], folder_uuids: next[2500]!.folder_uuids }
    const second = counter.counts({ docs: next, folders: FOLDERS, subtree: SUBTREE })
    expect(second).toBe(first)
    expect(first.get('a')).toBe(Math.ceil(5000 / 7) + 2 * 5000)
  })
})

describe('the hidden menu follows the interface language', () => {
  const labels: Record<string, string> = {
    '编辑': 'Edit', '窗口': 'Window', '退出': 'Quit', '服务': 'Services',
    '隐藏': 'Hide', '隐藏其他': 'Hide Others', '显示全部': 'Show All',
    '重做': 'Redo', '剪切': 'Cut', '粘贴': 'Paste', '全选': 'Select All',
    '重新加载': 'Reload', '强制重新加载': 'Force Reload',
    '开发者工具': 'Developer Tools', '全屏': 'Full Screen',
    '前置全部窗口': 'Bring All to Front'
  }

  it('every menu label is in the dictionary and unchanged in Chinese', () => {
    const keys = new Set(translatedKeys())
    for (const [zh, en] of Object.entries(labels)) {
      expect(keys.has(zh), zh).toBe(true)
      expect(translate('en', zh)).toBe(en)
      expect(translate('zh', zh)).toBe(zh)
    }
    // The four top-level names were already translated for the panes.
    for (const zh of ['文件', '视图', '关于', '复制', '关闭', '最小化', '撤销']) {
      expect(keys.has(zh), zh).toBe(true)
      expect(translate('en', zh)).not.toBe(zh)
    }
  })

  it('one install entry, one rebuild on a real language change', () => {
    const menu = read('electron/main/menu.ts')
    expect(menu).toContain('installAppMenu(language: Language = DEFAULT_LANGUAGE)')
    expect(menu).toContain("label: label('编辑')")
    expect(menu).toContain('role: \'toggleDevTools\'')
    expect(read('electron/main/index.ts')).toContain('installAppMenu(loadConfig().language)')
    expect(read('electron/main/ipc/library.ts'))
      .toContain("if (changed.includes('language') && patch.language) installAppMenu(patch.language)")
  })
})

describe('the last keyboard and empty-state answers are wired', () => {
  it('the candidate source badge does not show an internal enum', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain('const source = candidateSourceLabel(c.from, t)')
    expect(view).toContain('<span className="badge" title={source}>{source}</span>')
    expect(view).toContain('const onBackToInput = useCallback(() => pasteRef.current?.focus(), [])')
    expect(view).toContain('onBackToInput={onBackToInput}')
    const groups = view.match(/t\('回到输入框'\)/g) ?? []
    expect(groups.length).toBe(2)
  })

  it('a reference miss can widen the index from the same empty state', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain('status && status.indexed < status.total')
    expect(refs).toContain("t('继续索引')")
    expect(new Set(translatedKeys()).has('继续索引')).toBe(true)
  })

  it('focus and press carry the same contrast and link answer as hover', () => {
    const first = read('src/styles/first-run.css')
    expect(first).toContain('.cand-row:focus-visible .n,')
    expect(first).toContain(".cand-row:active:not([aria-disabled='true']) .n {")
    const links = read('src/styles/tree-actions.css')
    expect(links).toContain('.pdf-link.ext:not(.own):focus-visible::after')
    expect(links).toContain('.pdf-link.own:focus-visible::after')
    expect(links).toContain('content: var(--own-label, "")')
  })

  it('the three start-up reads and the three renderer waits are wired', () => {
    expect(read('src/lib/hooks/useLibrary.ts'))
      .toContain('window.api.appVersion(), ')
    expect(read('src/lib/hooks/useConfig.ts'))
      .toContain('void boundedLocalRead<SystemTheme | null>(')
    expect(read('src/components/TitleBar.tsx'))
      .toContain('window.api.windowMaximized(), false,')
    const app = readAppSource(read)
    expect(app).toContain('createFolderCountCounter()')
    expect(app).toContain('readImportBytes(f.readBytes)')
    expect((app.match(/runBoundCancel\(/g) ?? []).length).toBe(3)
    expect(app).toContain('ignoreFailure(FAILURE.renameStopAfterTimeout, e)')
    expect(app).toContain('runBoundCancel(() => window.api.stopCitationRefresh()')
    expect(app).toContain('ignoreFailure(FAILURE.citationRefreshStopAfterTimeout, cancelError)')
    const tsconfig = read('tsconfig.node.json')
    expect(tsconfig).toContain('"src/lib/boundedLocalRead.ts"')
    expect(tsconfig).toContain('"src/lib/folderCounts.ts"')
    expect(read('HANDOFF.md')).toContain('文件夹徽标与保存搜索徽标共用行级身份缓存')
  })
})
