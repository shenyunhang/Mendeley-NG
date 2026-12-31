/**
 * The forty-second pass closes the remaining invoke ceilings, releases the
 * gates a rejected answer used to leave behind, and gives the update card a
 * keyboard entry point.
 *
 * The rules that can be exercised directly are exercised directly: failure
 * classification, focus ownership, the bounded pool and the build gate. The
 * React and IPC wiring is checked as source guards because driving the UI
 * belongs to the smoke run.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { classifyActionFailure, describeActionFailure } from '../src/lib/actionFailure'
import { IpcTimeoutError, raceWithTimeout, unresponsiveIpcError, type TimeoutClock } from '../src/lib/ipcTimeout'
import { shouldRestorePromptFocus, shouldTakePromptFocus } from '../src/lib/updatePromptFocus'
import { parallelInOrder } from '../src/lib/parallelInOrder'
import { createViewGeneration } from '../src/lib/viewGeneration'
import {
  IPC_CLOUD_ACTION_TIMEOUT_MS,
  IPC_STATUS_TIMEOUT_MS,
  MANUAL_SYNC_TIMEOUT_MS,
  STARTUP_SYNC_TIMEOUT_MS
} from '../src/lib/timing'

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

const app = () => readAppSource(read)
const library = () => read('src/lib/hooks/useLibrary.ts')
const details = () => read('src/components/DetailsPanel.tsx')
const addById = () => read('src/components/AddByIdView.tsx')

describe('a lost channel gets a ceiling without being called a network failure', () => {
  it('the local ceiling says try again, the cloud ceiling says check the connection', () => {
    expect(classifyActionFailure(unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS))).toBe('other')
    expect(describeActionFailure(unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)))
      .toBe('操作没能完成，请稍后重试。')
    expect(classifyActionFailure(new IpcTimeoutError(IPC_CLOUD_ACTION_TIMEOUT_MS))).toBe('network')
    // The detail is still there for the console; only the marker is gone.
    expect(unresponsiveIpcError(8000).message).toBe('IPC 未在 8000 ms 内答复')
  })

  it('the named ceilings leave room for the work they bound', () => {
    expect(MANUAL_SYNC_TIMEOUT_MS).toBe(180000)
    expect(MANUAL_SYNC_TIMEOUT_MS).toBeGreaterThan(STARTUP_SYNC_TIMEOUT_MS)
    expect(IPC_CLOUD_ACTION_TIMEOUT_MS).toBe(60000)
    expect(IPC_CLOUD_ACTION_TIMEOUT_MS).toBeGreaterThan(IPC_STATUS_TIMEOUT_MS)
  })

  it('the ceiling turns never into a rejection and clears its own clock', async () => {
    let cleared = false
    const holder: { fire: (() => void) | null } = { fire: null }
    const clock: TimeoutClock = {
      set: (fn) => { holder.fire = fn; return 1 },
      clear: () => { cleared = true }
    }
    const pending = raceWithTimeout(
      new Promise<never>(() => {}), 8000,
      () => unresponsiveIpcError(8000), clock
    )
    holder.fire?.()
    await expect(pending).rejects.toThrow('IPC 未在 8000 ms 内答复')
    expect(cleared).toBe(true)
  })
})

describe('every press that owns a busy flag is bounded', () => {
  it('the manual sync, the bin and the two local readers carry a named ceiling', () => {
    expect(library()).toContain('raceWithTimeout(window.api.sync(full), MANUAL_SYNC_TIMEOUT_MS)')
    const source = app()
    expect(source).toContain('raceWithTimeout(window.api.listTrash(), IPC_CLOUD_ACTION_TIMEOUT_MS)')
    // The three remaining annotation-table reads go through one bounded door;
    // the notes pane's delete sends an intent instead of reading the table.
    expect((source.match(/readAnnotationTable\(\)/g) ?? []).length).toBe(4)
    expect(source).not.toContain('window.api.loadAnnotations(),')
    expect(source).toContain('window.api.cancelRefsIndex(),')
    expect(source).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
  })

  it('the details pane does not leave a save or a lookup spinning', () => {
    const source = details()
    expect(source).toContain('window.api.patchDoc(id, body), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(source).toContain('window.api.patchDoc(id, patch), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(source).toContain('window.api.patchDoc(ownerId, c.patch), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(source).toContain('window.api.lookupMeta(id), IPC_CLOUD_ACTION_TIMEOUT_MS')
  })

  it('every step of the identifier batch can be stopped or retried', () => {
    const source = addById()
    // Both identifier runs use the same small lane pool.
    expect((source.match(/runCatalogLanes\(/g) ?? []).length).toBe(2)
    expect(source).toContain('window.api.resolveIdentifier(q), IPC_CLOUD_ACTION_TIMEOUT_MS')
    expect(source).toContain('window.api.createDoc(body), IPC_CLOUD_ACTION_TIMEOUT_MS')
  })
})

describe('a late failure belongs to the view that asked', () => {
  it('the generation refuses an answer from a view that was left', () => {
    const gen = createViewGeneration<string>('library')
    const from = gen.read()
    gen.set('reader')
    gen.set('library')
    expect(gen.view()).toBe('library')
    expect(gen.still(from)).toBe(false)
  })

  it('successes, failures and the skipped-file note all check the generation', () => {
    const source = app()
    expect(source.match(/const from = viewRef\.current\.read\(\)/g) ?? []).toHaveLength(9)
    expect(source.match(/!viewRef\.current\.still\(from\)/g) ?? []).toHaveLength(13)
    expect(read('electron/main/smoke.ts')).toContain('.length === 7')
  })
})

describe('the update card has a keyboard entry point without stealing the caret', () => {
  it('focus is taken only from nobody or a detached node', () => {
    expect(shouldTakePromptFocus(null)).toBe(true)
    expect(shouldTakePromptFocus({ tagName: 'BODY', isConnected: true })).toBe(true)
    expect(shouldTakePromptFocus({ isConnected: false })).toBe(true)
    expect(shouldTakePromptFocus({ tagName: 'INPUT', isConnected: true })).toBe(false)
    expect(shouldTakePromptFocus({ tagName: 'BUTTON', isConnected: true })).toBe(false)
  })

  it('focus goes back only when the card still holds it or nobody does', () => {
    expect(shouldRestorePromptFocus(null, false)).toBe(true)
    expect(shouldRestorePromptFocus({ tagName: 'BODY', isConnected: true }, false)).toBe(true)
    expect(shouldRestorePromptFocus({ tagName: 'BUTTON', isConnected: true }, true)).toBe(true)
    expect(shouldRestorePromptFocus({ tagName: 'INPUT', isConnected: true }, false)).toBe(false)
  })

  it('the card is a named, focusable, non-trapping dialog', () => {
    const view = read('src/components/UpdatePrompt.tsx')
    expect(view).toContain('useUpdatePromptFocus(card)')
    expect(view).toContain('tabIndex={-1}')
    expect(view).toContain('aria-modal="false"')
    expect(view).toContain('aria-labelledby="update-prompt-title"')
    expect(view).toContain('aria-keyshortcuts="Escape"')
    const hook = read('src/lib/hooks/useUpdatePromptFocus.ts')
    expect(hook).toContain('shouldTakePromptFocus(active)')
    expect(hook).toContain('shouldRestorePromptFocus(now, holds)')
    expect(read('tsconfig.node.json')).toContain('"src/lib/updatePromptFocus.ts"')
  })
})

describe('a rejected batch does not keep working behind the caller', () => {
  it('no new call starts after the first rejection, and rejection waits for in-flight work', async () => {
    const calls: number[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    let settled = false
    const run = parallelInOrder([1, 2, 3, 4, 5, 6], 3, async (x) => {
      calls.push(x)
      if (x === 2) throw new Error('bad highlight')
      await gate
      settled = true
      return x
    })
    // Let the last in-flight call finish, then check that the batch waited
    // for it before rejecting rather than leaving a POST behind the retry.
    release()
    await expect(run).rejects.toThrow('bad highlight')
    expect(calls).toEqual([1, 2, 3])
    expect(settled).toBe(true)
  })

  it('a successful batch still runs at the requested width and in order', async () => {
    const out = await parallelInOrder([1, 2, 3, 4], 2, async (x) => x * 2)
    expect(out).toEqual([2, 4, 6, 8])
  })
})

describe('a rejected build or write leaves no gate behind', () => {
  it('the build gate is released before the first paper is read', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('building = true')
    // The two gate reads now start together; the old serial
    // `list = await candidatesAsync()` no longer appears, but the same
    // catch still releases `building` when either one is rejected.
    expect(src).toContain('Promise.all([loadCacheAsync(), candidatesAsync()])')
    expect(src).toContain('building = false')
    expect(src).toContain('activeCandidates = null')
    expect(src).toContain('throw e')
  })

  it('the annotation write validates the answer before replacing the file', () => {
    const store = read('electron/main/store.ts')
    const block = store.slice(store.indexOf('export async function saveAnnotationsAsync'))
    expect(block.slice(0, 1400)).toContain('assertAnnotationRaw(list)')
    // 整表与局部写入共用一个提交函数。
    expect(block.slice(0, 1400)).toContain('await queueAnnotationWrite(({ raw }) => {')
    expect(block.indexOf('assertAnnotationRaw(list)')).toBeLessThan(block.indexOf('await queueAnnotationWrite('))
    const commit = store.slice(store.indexOf('async function queueAnnotationWrite('))
    expect(commit.slice(0, 1400)).toContain('await queueJsonTransform(annFile(), async () => {')
  })

  it('a destroyed window does not turn a progress push into a sync failure', () => {
    const src = read('electron/main/window.ts')
    const block = src.slice(src.indexOf('export function status('))
    expect(block.slice(0, 900)).toContain("safeSend(() => win?.webContents.send('sync:status', s)")
    expect(block.slice(0, 1200)).toContain('console.warn(')
  })
})
