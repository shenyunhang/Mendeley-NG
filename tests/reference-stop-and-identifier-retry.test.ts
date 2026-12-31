/**
 * Three short paths the reader can now finish in one press: stopping the
 * reference index that entering the pane started, continuing it, and retrying
 * the one identifier a weak network dropped. The main-process behaviour of the
 * stop is checked in refs-index.test.ts; here the rules are the pure pickup
 * key replacement plus the wiring and wording of the two panes.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { replacePickedForQuery } from '../src/lib/retryPicks'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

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
const keys = new Set(translatedKeys())

describe('retrying one identifier keeps every other pick', () => {
  it('only clears the keys of the replaced line', () => {
    const picked = ['0:1', '1:0', '1:3', '10:2', '2:0']
    expect(replacePickedForQuery(picked, 1, 2)).toEqual([
      '0:1', '10:2', '2:0', '1:2'
    ])
    // "10:2" starts with "1" but not "1:", so the prefix has to be exact.
    expect(replacePickedForQuery(picked, 0, -1)).toEqual(['1:0', '1:3', '10:2', '2:0'])
  })

  it('an empty answer clears that line and leaves the rest selected', () => {
    expect(replacePickedForQuery(['0:0', '3:1'], 3, -1)).toEqual(['0:0'])
    expect(replacePickedForQuery([], 0, 0)).toEqual(['0:0'])
    expect(replacePickedForQuery([], 0, -1)).toEqual([])
  })

  it('does not mutate what the caller holds', () => {
    const picked = ['0:1', '1:0']
    const next = replacePickedForQuery(picked, 1, 1)
    expect(picked).toEqual(['0:1', '1:0'])
    expect(next).not.toBe(picked)
  })

  it('the pane uses the rule and keeps the row position', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain("from '../lib/retryPicks'")
    expect(view).toContain('setPicked((prev) => replacePickedForQuery(prev, qi, first))')
    expect(view).toContain("prev.map((f, i) => (i === qi ? { query: q, cands } : f))")
    expect(view).toContain('if (!q || busy || retrying !== null) return')
    expect(view).toContain('className="err-text"')
    expect(view).toContain('onClick={() => void retryOne(qi)}')
    // A retry must not silently turn into a fresh full paste.
    expect(view).toContain('const q = found[qi]?.query')
    // Membership is asked once per row on every render; a linear scan inside
    // that loop is what made a single checkbox press cost hundreds of
    // thousands of comparisons.
    expect(view).toContain('const pickedSet = useMemo(() => new Set(picked), [picked])')
    expect(view).toContain('const picked = pickedSet.has(k)')
    expect(view).toContain('checked={picked}')
    expect(view).not.toContain('checked={picked.includes(k)}')
  })
})

describe('the reference-index build is stoppable and resumable', () => {
  it('the main process and the preload agree on the new channel', () => {
    expect(read('electron/main/ipc/refs.ts')).toContain("ipcMain.handle('refs:cancel'")
    expect(read('electron/preload/index.ts')).toContain("ipcRenderer.invoke('refs:cancel')")
    expect(read('src/global.d.ts')).toContain('cancelRefsIndex: () => Promise')
    expect(read('electron/main/refsindex.ts')).toContain('skipped: string[]; cancelled: boolean')
  })

  it('the panel offers a stop while building and a way back afterwards', () => {
    const view = read('src/components/RefsView.tsx')
    expect(view).toContain('stopping: boolean')
    expect(view).toContain('onCancel: () => void')
    expect(view).toContain('className="danger mini-btn"')
    expect(view).toContain("title={t('停下这次索引，已经读过的会留着')}")
    expect(view).toContain('className="refs-stopped" role="status"')
    expect(view).toContain("onClick={onCancel}")
    expect(view).toContain("{t('继续建索引')}")
    // The head button stays disabled during the run: there is exactly one
    // stop control, on the same bar as the progress.
    expect(view).toContain('disabled={building}')
    expect(read('src/styles/results.css')).toContain('.refs-stopped {')
  })

  it('App keeps the stopped state separate from a failure', () => {
    const app = readAppSource(read)
    expect(app).toContain('if (r.cancelled) setRefsStopped(true)')
    // The stop channel only raises a flag. Its ceiling is local, so a lost
    // channel must not be described as a network failure.
    expect(app).toContain('raceWithTimeout(')
    expect(app).toContain('window.api.cancelRefsIndex(),')
    expect(app).toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    expect(app).toContain('onCancel={panes.onRefsCancel}')
    expect(app).toContain('void paneLive.current.cancelRefsBuild()')
    expect(app).toContain('stopped={refsStopped}')
    expect(app).toContain('stopping={refsStopping}')
    // A stopped run must not be reported through the red failure banner.
    expect(app).toContain("reportRefsFailure(s.error, '停止索引失败')")
    expect(app).toContain('setRefsStopped(false)')
  })

  it('every new sentence has an English reading', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    for (const key of [
      '停下这次索引，已经读过的会留着',
      '已停止，读过的都留着；下次建索引会接着读。',
      '继续建索引', '停止索引失败',
      '重试这一条', '重试中…',
      '只重新查这一个标识符，其它结果和勾选都会保留'
    ]) {
      expect(keys.has(key), key).toBe(true)
      expect(en(key)).not.toBe(key)
      expect(zh(key)).toBe(key)
    }
    expect(en('继续建索引')).toBe('Continue building')
    expect(en('重试这一条')).toBe('Retry this one')
  })
})

describe('importing the credential finishes the download it was for', () => {
  it('resumes from the success branch of the token import', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const branch = viewer.slice(
      viewer.indexOf('if (r?.ok) {'),
      viewer.indexOf("} else {", viewer.indexOf('if (r?.ok) {'))
    )
    expect(branch).toContain('setDownloadNeedsToken(false)')
    expect(branch).toContain('void download()')
    // The original failure path still answers the rejection and the {error}.
    expect(viewer).toContain("setMsg(friendlyError(r?.error, t('导入授权文件失败'), t))")
    expect(viewer).toContain('} finally {')
  })
})
