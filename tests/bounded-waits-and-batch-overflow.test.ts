/**
 * The fortieth pass closes the waits that still had no ceiling and the
 * answers that could arrive in a context that had already gone, then turns
 * one conversion dead end into a bounded batch with the rest left in the box.
 *
 * Behaviour is checked where the rule is pure: the timeout reader, the batch
 * split and the action gate. The React wiring is checked as source guards
 * because the UI driving lives in the smoke run.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { splitQueryBatch } from '../src/lib/queryBatches'
import { createLocalLibraryReader, libraryStartView, type LocalLibraryRead } from '../src/lib/offline'
import { createActionGuard } from '../src/lib/actionGuard'
import { raceWithTimeout, type TimeoutClock } from '../src/lib/ipcTimeout'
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

const app = () => readAppSource(read)
const toolbar = () => read('src/components/Toolbar.tsx')
const fulltext = () => read('src/components/FullTextView.tsx')
const refs = () => read('src/components/RefsView.tsx')
const add = () => read('src/components/AddByIdView.tsx')

describe('a pasted list longer than one batch is split, not refused', () => {
  it('keeps the first batch, the exact remainder and the input untouched', () => {
    const queries = Array.from({ length: 7 }, (_, i) => `10.1000/${i}`)
    const copy = queries.slice()
    expect(splitQueryBatch(queries, 3)).toEqual({
      batch: ['10.1000/0', '10.1000/1', '10.1000/2'],
      rest: ['10.1000/3', '10.1000/4', '10.1000/5', '10.1000/6']
    })
    expect(queries).toEqual(copy)
  })

  it('a short paste is one batch with nothing left over', () => {
    expect(splitQueryBatch(['a', 'b'], 200)).toEqual({ batch: ['a', 'b'], rest: [] })
    expect(splitQueryBatch([], 200)).toEqual({ batch: [], rest: [] })
  })

  it('a nonsensical cap refuses no work and starts no unbounded loop', () => {
    const queries = ['a', 'b']
    expect(splitQueryBatch(queries, 0)).toEqual({ batch: [], rest: ['a', 'b'] })
    expect(splitQueryBatch(queries, Number.NaN)).toEqual({ batch: [], rest: ['a', 'b'] })
  })

  it('the view puts the remainder back in the box and says how much is left', () => {
    const view = add()
    expect(view).toContain('splitQueryBatch(all, MAX_QUERIES)')
    expect(view).toContain("if (rest.length) setText(rest.join('\\n'))")
    expect(view).toContain('setRemaining(rest.length)')
    expect(view).toContain("t('还剩 {n} 条没查', { n: remaining })")
    expect(view).toContain('setRemaining(0)')
    expect(view).not.toContain("setMsg(t('一次最多查 {n} 条，请分批粘贴'")
  })

  it('both new sentences are whole dictionary keys with English answers', () => {
    const keys = translatedKeys()
    expect(keys).toContain('这批查完了，还剩 {n} 条留在输入框里。先添加选中项，再点「查询」继续。')
    expect(keys).toContain('还剩 {n} 条没查')
    expect(makeTranslator('en')('还剩 {n} 条没查', { n: 42 })).toBe('42 left to look up')
  })
})

describe('a local read that never answers becomes a retryable failure', () => {
  it('the ceiling turns "never" into the failed phase', async () => {
    const holder: { fire: (() => void) | null } = { fire: null }
    const clock: TimeoutClock = {
      set: (fn) => { holder.fire = fn; return 1 },
      clear: () => {}
    }
    const phases: LocalLibraryRead['phase'][] = []
    const reader = createLocalLibraryReader(
      () => raceWithTimeout(new Promise<never>(() => {}), 8000, () => new Error('timeout'), clock),
      (r) => phases.push(r.phase)
    )
    const pending = reader.read()
    holder.fire?.()
    await pending
    expect(phases).toEqual(['loading', 'failed'])
  })

  it('the start view offers no retry while loading, and does once failed', () => {
    // "loading" is deliberately excluded from canRetry in the app; the
    // timeout only helps if the ceiling lands on the phase that has a button.
    expect(libraryStartView('loading', 0, true, false)).toBe('loading')
    expect(libraryStartView('failed', 0, true, false)).toBe('failed')
    expect(libraryStartView('ready', 0, true, null)).toBe('sync')
  })

  it('the startup reader carries the same named ceiling', () => {
    const hook = read('src/lib/hooks/useLibrary.ts')
    expect(hook).toContain('raceWithTimeout(window.api.loadLibrary(), IPC_STATUS_TIMEOUT_MS)')
    expect(hook).toContain('IPC_STATUS_TIMEOUT_MS, STARTUP_SYNC_TIMEOUT_MS')
    expect(read('src/lib/hooks/useCatalog.tsx')).toContain('重新读取本地库')
  })
})

describe('every full-text status entry shares one bounded reader', () => {
  it('the three call sites go through readFtStatus', () => {
    const source = app()
    expect(source).toContain('const readFtStatus = useCallback(')
    expect(source).toContain('window.api.ftStatus(), IPC_STATUS_TIMEOUT_MS,')
    expect(source.slice(source.indexOf('const readFtStatus'), source.indexOf('const leaveView = useCallback(')))
      .toContain('() => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)')
    // The scope picker, the empty state's "search PDFs" action and restoring
    // a saved search that was made in the body scope all use the one reader.
    expect(source.match(/await readFtStatus\(\)|void readFtStatus\(\)/g) ?? []).toHaveLength(3)
    // The Settings refresh opts out of the view gate: it is another door
    // into the same bounded reader, not a second unbounded read.
    expect(source).toContain('const stat = await readFtStatus({ outsideView: true })')
    expect(source).toContain('const mine = statusReadEpoch.claim()')
    expect(source).toContain('ftStatusReadMayPublish(')
    expect(source).toContain('ftStatusReadMayReportFailure(')
    // The panel's status retry now goes through the fixed delegate set, so
    // its read is still bounded without a new closure on every keystroke.
    expect(source).toContain('void paneLive.current.readFtStatus().then(')
    expect(source).toContain("setErr(friendlyError(e, tr('索引状态读取失败'), tr))")
  })

  it('a missing status is described as unread, not as an empty index', () => {
    const view = fulltext()
    expect(view).toContain('fullTextStatusLines(status, t)')
    expect(read('src/lib/fullTextStatusLines.ts')).toContain("t('索引状态还没读到')")
    expect(view).toContain('!status && !building')
    expect(view).toContain("t('还没读到索引状态。')")
    expect(view).toContain('disabled={building || !status}')
    expect(view).toContain('onRetryStatus')
    expect(view).toContain('role="status"')
  })

  it('the toolbar does not start a second read or report into a view left behind', () => {
    const bar = toolbar()
    expect(bar).toContain('const [statusPending, setStatusPending] = useState(false)')
    expect(bar).toContain('disabled={statusPending}')
    expect(bar).toContain('toggleGeneration.current === mine')
    expect(bar).toContain('if (!belongsHere()) return')
    expect(bar).toContain('if (belongsHere()) p.onErr(')
  })

  it('the status failure and retry sentences have English answers', () => {
    const en = makeTranslator('en')
    expect(en('索引状态还没读到')).toBe('Index status not read yet')
    expect(en('重试读取状态')).toBe('Retry reading status')
    expect(translatedKeys()).toContain('还没读到索引状态，先点「重试读取状态」')
  })
})

describe('late answers stay with the context that asked', () => {
  it('an import preview no longer drags the reader back from another view', () => {
    const block = app().slice(app().indexOf('const openImportFiles = async () =>'))
    expect(block).toContain('const from = viewRef.current.read()')
    expect(block).toContain('if (!viewRef.current.still(from)) return')
  })

  it('every annotation read claims a generation that unmount invalidates', () => {
    const source = app()
    expect(source).toContain('const annEpoch = useRef(createAnnotationAnswerEpoch())')
    expect((source.match(/const mine = annEpoch\.current\.claim\(\)/g) ?? [])).toHaveLength(4)
    expect((source.match(/annEpoch\.current\.isCurrent\(mine\)/g) ?? [])).toHaveLength(4)
    expect(source).toContain('annEpoch.current.invalidate()')
    expect(source).not.toContain('annGeneration')
  })

  it('the index commands and the annotation write queue stop repainting on unmount', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    expect(ft).toContain('alive.current = false')
    // The unmount guard and the progress subscription are bare now. A
    // command answer also has to be the newest generation: progress can
    // have spoken dozens of times while the invoke was in flight.
    expect(ft.match(/if \(!alive\.current\) return/g) ?? []).toHaveLength(2)
    expect(ft.match(/if \(!alive\.current \|\| !commandEpoch\.current\.isCurrent\(mine\)\) return/g) ?? []).toHaveLength(5)
    expect(ft).toContain('commandEpoch.current.observe()')
    expect(ft).toContain('const mine = commandEpoch.current.send()')
    const anns = read('src/lib/hooks/usePdfAnnotations.ts')
    expect(anns).toContain('if (alive.current && docIdRef.current === docId)')
    expect(anns).toContain('const alive = useRef(true)')
  })

  it('the startup pull hands its own rows to the quiet download path', () => {
    expect(read('src/lib/hooks/useLibrary.ts')).toContain('startupPullCallback.current?.(r.docs)')
    expect(app()).toContain('fetchMissingPdfsAfterSync(true, docs)')
    expect(app()).toContain('fetchMissingPdfsAfterSync(false, r.docs)')
    expect(read('electron/main/smoke.ts')).toContain("startupLibSrc.includes('startupPullCallback.current?.(r.docs)')")
  })
})

describe('a restore has one gate and a visible busy answer', () => {
  it('the same gate refuses a second press while the first is out', async () => {
    const reported: string[] = []
    const guard = createActionGuard<string>({
      report: (m) => reported.push(m),
      describe: (e, what) => `${what}: ${String(e)}`,
      busy: (what) => `${what} still running`
    })
    let release: () => void = () => {}
    const first = guard.run('restore', () => new Promise<void>((r) => { release = r }))
    const second = await guard.run('restore', async () => {})
    expect(second).toBe(false)
    expect(reported).toEqual(['restore still running'])
    release()
    expect(await first).toBe(true)
  })

  it('both entrances receive the busy state', () => {
    expect(app()).toContain("actionGuard.run('恢复文献'")
    expect(app()).toContain('const [restoringId, setRestoringId] = useState<string | null>(null)')
    expect(app()).toContain('restoringId={restoringId}')
    expect(app()).toContain('restoring={restoringId === selected.id}')
    expect(read('src/components/TrashView.tsx')).toContain('disabled={restoringId != null}')
    expect(read('src/components/TrashedDocPanel.tsx')).toContain('aria-busy={restoring || undefined}')
    expect(makeTranslator('en')('恢复中…')).toBe('Restoring…')
  })
})

describe('stale index hits and narrow action rows tell the truth', () => {
  it('a hit for a paper no longer in the library is not an interactive row', () => {
    for (const source of [fulltext(), refs()]) {
      expect(source).toContain("className={'ft-title' + (d ? '' : ' is-gone')}")
      expect(source).toContain("className={'ft-hit' + (d ? '' : ' is-gone')}")
      expect(source).toContain("role={d ? 'button' : undefined}")
      expect(source).toContain("aria-disabled={d ? undefined : true}")
      expect(source).toContain('title={d ? labels.openPage : labels.gone}')
    }
    expect(fulltext()).toContain('onClick={() => onBuild(true)}')
    expect(refs()).toContain('onClick={onBuild}')
    const css = read('src/styles/overlays.css')
    expect(css).toContain('.ft-title.is-gone,')
    expect(css).toContain('.ft-gone {')
  })

  it('the narrow right pane wraps its actions and truncates the long sentence', () => {
    const css = read('src/styles/details.css')
    expect(css).toContain('flex-wrap: wrap;')
    expect(css).toContain('.meta-note {')
    expect(css).toContain('text-overflow: ellipsis;')
    expect(read('src/components/DetailsPanel.tsx')).toContain("className={'meta-note ' + msg.kind}")
    expect(read('src/components/DetailsPanel.tsx')).toContain('title={msg.text}')
  })
})
