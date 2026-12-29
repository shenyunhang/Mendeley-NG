import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeTranslator } from '../src/lib/i18n'
import { updateLine, updateSpokenLine } from '../src/lib/updateText'
import { syncLine, syncSpokenLine } from '../src/lib/syncLine'
import type { SyncStatus, UpdateState } from '../shared/types'

/**
 * The status row must announce a stage once, not one sentence per progress
 * push; a pane that unmounts during a long chain must not report into the
 * screen that took its place; press and selected washes must keep their small
 * text and status images above the WCAG floors; and the slowest full-text
 * query must not walk the whole corpus before the scan's first yield.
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

const upd = (phase: UpdateState['phase'], extra: Partial<UpdateState> = {}): UpdateState => ({
  phase,
  current: '1.0.0',
  version: '2.0.0',
  percent: 0,
  message: '',
  ...extra
}) as UpdateState

const sync = (phase: SyncStatus['phase'], extra: Partial<SyncStatus> = {}): SyncStatus => ({
  phase,
  done: 0,
  total: 0,
  message: '',
  ...extra
}) as SyncStatus

describe('one text-only status announcement', () => {
  it('the download stage is announced without a percent that changes on every push', () => {
    for (const percent of [0, 17, 42, 99]) {
      expect(updateSpokenLine(upd('downloading', { percent }), '1.0.0'))
        .toEqual({ key: '正在后台下载' })
    }
    expect(makeTranslator('en')('正在后台下载')).toBe('Downloading in the background')
    expect(makeTranslator('zh')('正在后台下载')).toBe('正在后台下载')
    // What the reader sees still counts the transfer.
    expect(updateLine(upd('downloading', { percent: 42 }), '1.0.0'))
      .toEqual({ key: '正在后台下载 {version} {percent}%', vars: { version: '2.0.0', percent: 42 } })
  })

  it('every other update phase keeps the visible wording', () => {
    for (const phase of ['idle', 'checking', 'available', 'not-available', 'downloaded', 'error', 'unsupported'] as const) {
      const state = upd(phase, { message: 'ENOTFOUND' })
      expect(updateSpokenLine(state, '1.0.0'), phase).toEqual(updateLine(state, '1.0.0'))
    }
    expect(updateSpokenLine(null, '1.0.0')).toBeNull()
    expect(updateSpokenLine(undefined, '1.0.0')).toBeNull()
  })

  it('the counted sync stage is announced as a stage, the summary as shown', () => {
    for (const done of [0, 1, 240, 5763]) {
      expect(syncSpokenLine(sync('documents', { done }))).toEqual({ key: '正在拉取文献…' })
    }
    expect(syncLine(sync('documents', { done: 240 })))
      .toEqual({ key: '已拉取 {n} 条文献…', vars: { n: 240 } })
    const done = sync('done', {
      summary: { kind: 'incremental', changed: 3, trash: 0, docs: 5763 }
    } as Partial<SyncStatus>)
    expect(syncSpokenLine(done)).toEqual(syncLine(done))
    expect(syncSpokenLine(sync('folders'))).toEqual({ key: '正在读取文件夹…' })
    expect(syncSpokenLine(null)).toBeNull()
  })

  it('the row owns one sr-only live region and no button or visible line inside it', () => {
    const bar = read('src/components/StatusBar.tsx')
    const span = bar.slice(bar.indexOf('<span'), bar.indexOf('{announcement}'))
    expect(span).toContain('className="sr-only"')
    expect(span).toContain('role="status"')
    expect(bar).toContain("aria-live={upd?.phase === 'error' ? 'assertive' : 'polite'}")
    expect(bar).not.toContain('className="status-bar" role="status"')
    expect(bar).not.toContain("aria-live={upd?.phase === 'error' ? 'assertive' : undefined}")
    expect(bar).toContain('{announcement}')
    expect(bar).toContain('updateSpokenLine(upd')
    expect(bar).toContain('syncSpokenLine(status)')
    // The memo's deps name the fields that change a sentence; percent and
    // done are deliberately absent so a push cannot re-announce it.
    const deps = bar.slice(bar.indexOf('const announcement = useMemo('))
    const list = deps.slice(deps.indexOf('}, ['), deps.indexOf('])', deps.indexOf('}, [')))
    expect(list).toContain('upd?.phase')
    expect(list).toContain('status?.phase')
    expect(list).not.toContain('upd?.percent')
    expect(list).not.toContain('status?.done')
    // Commands stay outside the region: the span closes before either button.
    const region = bar.slice(bar.indexOf('role="status"'), bar.indexOf('{announcement}'))
    expect(region).not.toContain('<button')
    expect(bar.indexOf('onClick={onRestartUpdate}')).toBeGreaterThan(bar.indexOf('{announcement}'))
  })

  it('the update card is announced as a dialog, not as a live subtree', () => {
    const prompt = read('src/components/UpdatePrompt.tsx')
    expect(prompt).toContain('role="dialog"')
    expect(prompt).toContain('aria-labelledby="update-prompt-title"')
    expect(prompt).toContain('useUpdatePromptFocus(card)')
    expect(prompt).not.toContain('aria-live=')
  })
})

describe('late answers after a pane unmounts', () => {
  it('the setup guide uses its own alive ref on the authorization run', () => {
    const guide = read('src/components/SetupGuide.tsx')
    const run = guide.slice(guide.indexOf('const run = async ()'), guide.indexOf('\n  }\n\n  return ('))
    expect(run).toContain('const msg = await onAuthorize(id, secret)')
    expect(run).toContain('if (aliveRef.current && msg) setErr(msg)')
    expect(run).toContain('if (aliveRef.current) setErr(describeActionFailure(e, t))')
    expect(run).toContain('if (aliveRef.current) setRunning(false)')
    // The re-entry ref is still reset even when the guide is gone.
    expect(run).toContain('runningRef.current = false')
  })

  it('a cloud sync reports through one guard and releases only a live busy flag', () => {
    const hook = read('src/lib/hooks/usePdfAnnotations.ts')
    const body = hook.slice(hook.indexOf('const syncCloud = async ()'), hook.indexOf('const remove = async'))
    expect(body).toContain('if (alive.current && docIdRef.current === docId && !settled) o.onMsg(line)')
    expect(body).toContain('if (alive.current && docIdRef.current === docId) o.onBusy(false)')
    expect(body).not.toContain('o.onMsg(o.describeFailure')
    // The progress step uses the same gate as the final lines.
    expect(body).toContain('say(statusLine(\'正在与云端同步… 已处理 {done}/{total} 条\'')
  })
})

/** sRGB relative luminance, as WCAG 2.1 defines it. */
const rgb = (hex: string): number[] =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string): number => {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const mix = (a: string, b: string, p: number): string => {
  const A = rgb(a), B = rgb(b)
  return '#' + A.map((v, i) => Math.round(v * p + B[i] * (1 - p)).toString(16).padStart(2, '0')).join('')
}
const token = (css: string, name: string): string => {
  const hit = css.match(new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})'))
  if (!hit) throw new Error('missing token ' + name)
  return hit[1]!
}
const mixPercent = (css: string, name: string): number => {
  const hit = css.match(new RegExp('--' + name + ':\\s*color-mix\\(in srgb, var\\(--accent\\) (\\d+)%'))
  if (!hit) throw new Error('missing mix ' + name)
  return Number(hit[1]) / 100
}
const rule = (css: string, marker: string): string =>
  css.slice(css.indexOf(marker), css.indexOf('}', css.indexOf(marker)) + 1)

describe('wash and press surfaces keep their small text and status images', () => {
  const base = read('src/styles/base.css')
  const split = base.indexOf(":root[data-theme='light']")
  const themes = [
    { name: 'dark', css: base.slice(0, split) },
    { name: 'light', css: base.slice(split) }
  ]

  it('the no-PDF dot is lifted on selected, multi-selected and pressed rows', () => {
    const table = read('src/styles/table.css')
    const block = table.slice(table.indexOf('.row.sel .pdf-dot.no-pdf'))
    expect(block).toContain('.row.multi .pdf-dot.no-pdf')
    expect(block).toContain('.row:active .pdf-dot.no-pdf')
    expect(rule(block, '.row:active .pdf-dot.no-pdf')).toContain('background: var(--fg-dim)')
    for (const theme of themes) {
      const t = theme.css
      // On these rows --fg-dim is re-pointed to --fg, so the effective dot
      // colour is --fg; the old --star-off fell to 2.79:1 on dark presses.
      if (theme.name === 'dark') {
        expect(ratio(token(t, 'star-off'), token(t, 'btn-hover'))).toBeLessThan(3)
      }
      for (const surface of [
        mix(token(t, 'accent'), token(t, 'surface-2'), mixPercent(t, 'accent-soft')),
        mix(token(t, 'accent'), token(t, 'surface'), mixPercent(t, 'multi')),
        token(t, 'btn-hover')
      ]) {
        expect(ratio(token(t, 'fg'), surface)).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('folder counts and note page numbers use --fg on a press', () => {
    const tree = read('src/styles/tree.css')
    const overlays = read('src/styles/overlays.css')
    expect(rule(tree, '.folder-row.sel')).toContain('--fg-dim: var(--fg)')
    expect(rule(tree, '.folder-row:active')).toContain('--fg-dim: var(--fg)')
    expect(rule(overlays, '.notes-row:active')).toContain('--fg-dim: var(--fg)')
    const light = themes[1]!.css
    // The small text on --btn-hover used to sit at 4.245:1, below 1.4.3.
    expect(ratio(token(light, 'fg-dim'), token(light, 'btn-hover'))).toBeLessThan(4.5)
    expect(ratio(token(light, 'fg'), token(light, 'btn-hover'))).toBeGreaterThanOrEqual(4.5)
  })
})

const m = vi.hoisted(() => ({ dataDir: vi.fn(), loadLibrary: vi.fn() }))
vi.mock('electron', () => ({
  app: { getAppPath: () => '', getPath: () => '' }
}))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn()
}))
vi.mock('../electron/main/store', () => ({
  dataDir: m.dataDir,
  loadLibrary: m.loadLibrary,
  loadLibrarySnapshot: m.loadLibrary,
  loadLibrarySnapshotAsync: m.loadLibrary
}))

let dir = ''
let ft!: typeof import('../electron/main/fulltext')
let corpus = ''

function manyDocumentIndex(count = 240) {
  const chunks: string[] = []
  const entries: Record<string, unknown> = {}
  let at = 0
  for (let i = 0; i < count; i++) {
    const text =
      `paper ${i} alpha beta network model qwen-cua retrieval words. `
      + `a second sentence for the coverage pass and the near fallback. `
    entries['d' + i] = {
      start: at,
      len: text.length,
      bounds: [at + 23, at + text.length],
      mtime: 1,
      size: 1,
      file: `d${i}.pdf`
    }
    at += text.length
    chunks.push(text)
  }
  corpus = chunks.join('')
  fs.writeFileSync(path.join(dir, 'fulltext.dat'), corpus, 'utf8')
  fs.writeFileSync(
    path.join(dir, 'fulltext.json'),
    JSON.stringify({
      version: 2,
      pages: ft.fullTextPages(),
      bytes: Buffer.byteLength(corpus, 'utf8'),
      entries
    }),
    'utf8'
  )
}

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bounded-near-anchor-'))
  m.dataDir.mockReturnValue(dir)
  m.loadLibrary.mockReturnValue({ docs: [], folders: [], syncedAt: '' })
  ft = await import('../electron/main/fulltext')
  ft.initFullText(dir)
  manyDocumentIndex()
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the near-anchor test is bounded and resumable', () => {
  it('never walks the whole corpus in one includes call and still yields', () => {
    const original = String.prototype.includes
    let wholeCorpusIncludes = 0
    String.prototype.includes = function (this: string, ...args: [string, number?]) {
      if (this === corpus) wholeCorpusIncludes++
      return original.apply(this, args)
    }
    let yields = 0
    let hits: ReturnType<typeof ft.ftSearch> = []
    try {
      const it = ft.ftSearchSteps('qwen cud')
      let r = it.next()
      while (!r.done) {
        yields++
        r = it.next()
      }
      hits = r.value
    } finally {
      String.prototype.includes = original
    }
    expect(wholeCorpusIncludes).toBe(0)
    expect(yields).toBeGreaterThan(1)
    // The near answers are still the same ones the synchronous driver finds.
    expect(hits).toEqual(ft.ftSearch('qwen cud'))
    expect(hits.some((h) => h.near)).toBe(true)
  })

  it('the two drivers still answer the same hits for near and exact queries', async () => {
    for (const q of ['qwen cud', 'alpha beta', 'network', 'zzzzqqq']) {
      expect(await ft.ftSearchAsync(q), q).toEqual(ft.ftSearch(q))
    }
  })
})
