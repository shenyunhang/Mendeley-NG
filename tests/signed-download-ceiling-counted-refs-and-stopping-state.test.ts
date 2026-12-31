import { readAppSource } from './appSource'
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Mendeley } from '../electron/main/mendeley'
import { CLOUD_DOWNLOAD_TIMEOUT_MS, CLOUD_REQUEST_TIMEOUT_MS } from '../src/lib/timing'

/** Reading a source file is how the repository pins wiring that no unit
 *  stub can observe: IPC handlers, CSS states and JSX props. Keep CRLF
 *  working copies comparable with the checked-in LF text. */
const read = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

const mendeley = read('electron/main/mendeley.ts')
const refs = read('electron/main/refsindex.ts')
const system = read('electron/main/ipc/system.ts')
const app = readAppSource(read)
const viewer = read('src/components/PdfViewer.tsx')
const base = read('src/styles/base.css')

const TOKEN = () => ({ access_token: 'a', refresh_token: 'r', _expires_at: Date.now() / 1000 + 3600 })
const UNWRITABLE = path.join(os.tmpdir(), 'mendeley-ng-no-such-dir-for-tests', 'token.json')

type Init = RequestInit & { signal?: AbortSignal | null }

function answer(status = 200, body = '[]', location: string | null = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => location },
    text: async () => body,
    json: async () => JSON.parse(body),
    arrayBuffer: async () => new ArrayBuffer(0)
  }
}

describe('one ceiling covers both halves of a signed download', () => {
  it('the ceiling is the one the renderer allows for the channel', () => {
    const ceiling = Math.min(CLOUD_DOWNLOAD_TIMEOUT_MS * 2,
      CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS)
    expect(ceiling).toBe(CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS)
    expect(ceiling).toBeLessThan(CLOUD_DOWNLOAD_TIMEOUT_MS * 2)
  })

  it('the outer race wraps the transfer method, not just the first fetch', () => {
    const download = mendeley.slice(mendeley.indexOf('async downloadFile('),
      mendeley.indexOf('async createDocument('))
    expect(download).toContain('if (!isCloudIdAllowed(fileId))')
    expect(download).toContain('wholeRequestCeiling(CLOUD_DOWNLOAD_TIMEOUT_MS)')
    expect(download).toContain('this.downloadFileWithinCeiling(fileId)')
    expect(download.indexOf('if (!isCloudIdAllowed(fileId))'))
      .toBeLessThan(download.indexOf('this.downloadFileWithinCeiling(fileId)'))
    expect(download).toContain('let res = await this.send(')
    expect(download).toContain('signal: AbortSignal.timeout(CLOUD_DOWNLOAD_TIMEOUT_MS)')
  })

  it('a stalled redirect does not outlive the whole-call ceiling', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      vi.stubGlobal('fetch', async (url: string) => {
        calls.push(url)
        if (calls.length === 1) return answer(303, '', 'https://signed.example/file.pdf')
        return new Promise(() => {})
      })
      const work = new Mendeley(UNWRITABLE, TOKEN()).downloadFile('f1')
      const refused = expect(work).rejects.toThrow('timeout')
      // The inner `send()` ceiling and the outer ceiling are the same value.
      // Advancing past it must retire the outer work, not leave a second
      // 300-second clock attached to the redirect fetch.
      await vi.advanceTimersByTimeAsync(
        CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS + 1
      )
      await refused
      expect(calls).toHaveLength(2)
      expect(calls[1]).toContain('signed.example')
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('the references cache is counted, not materialised', () => {
  it('parseCache walks keys with a counter', () => {
    const parse = refs.slice(refs.indexOf('function parseCache('), refs.indexOf('function loadCache('))
    expect(parse).not.toContain('Object.entries(c.entries)')
    expect(parse).toContain('for (const id of Object.keys(source))')
    expect(parse).toContain('if (++seen > MAX_REFS_CACHE_ENTRIES) break')
    expect(parse).toContain('if (isEntry(e)) entries[id] = e')
  })

  it('the byte ceiling is still read before the JSON is parsed', () => {
    expect(refs).toContain('boundedUtf8(fs.readFileSync(cacheFile()), MAX_REFS_CACHE_BYTES)')
    expect(refs).toContain('boundedUtf8(bytes, MAX_REFS_CACHE_BYTES)')
  })
})

describe('export byte totals stay representable', () => {
  it('one safe-integer rule is shared by the plan and the copy loop', () => {
    expect(system).toContain('function exportStatSizeAllowed(size: unknown): size is number')
    expect(system).toContain('Number.isSafeInteger(size) && size >= 0')
    expect((system.match(/exportStatSizeAllowed\(/g) ?? [])).toHaveLength(3)
    expect(system).toContain('bytes > Number.MAX_SAFE_INTEGER - size')
    expect(system).toContain('if (Number.MAX_SAFE_INTEGER - bytes >= a.size) bytes += a.size')
  })

  it('the plan still reports the overflow and keeps its input order', () => {
    const body = system.slice(system.indexOf("ipcMain.handle('export:pdfPlan'"),
      system.indexOf("ipcMain.handle('export:leaveCancel'"))
    const plan = body.slice(0, body.indexOf('return { copies, bytes, overflow: plan.overflow }'))
    expect(plan).toContain('const sizes = await parallelInOrder(')
    expect(plan.indexOf('if (!exportStatSizeAllowed(size)')).toBeGreaterThan(plan.indexOf('const sizes'))
    expect(body).toContain('return { copies, bytes, overflow: plan.overflow }')
  })
})

describe('the four batch bars say when their stop is in progress', () => {
  const pairs: [string, string][] = [
    ['importRun.stopping', '停下这次导入，已经导入的文献会留着'],
    ['renameStopping', '停下。这次只是检查，不会改动文件'],
    ['citationRefreshStopping', '停下。已经记录的数字会保留'],
    ['leaveStopping', '停下。已经复制的 PDF 会留着']
  ]

  it.each(pairs)('%s drives both disabled and aria-busy', (flag, title) => {
    const at = app.indexOf(`disabled={${flag}}`)
    expect(at).toBeGreaterThan(0)
    const arm = app.slice(at, at + 220)
    expect(arm).toContain(`aria-busy={${flag} || undefined}`)
    expect(arm).toContain(title)
  })

  it('the download bar keeps the sibling shape', () => {
    expect(app).toContain('aria-busy={dlStopping || undefined}')
  })

  it('the bars stay out of the live region', () => {
    expect((app.match(/<div className="batch-bar" aria-live="off">/g) ?? []).length)
      .toBeGreaterThanOrEqual(5)
  })
})

describe('dismissing the focusable status line by mouse keeps the caret', () => {
  it('the click arm uses the same handoff as the keyboard arm', () => {
    const marked = viewer.indexOf('aria-label={msg}')
    const at = viewer.indexOf('onClick={(e) => {', marked)
    const click = viewer.slice(at, at + 700)
    expect(marked).toBeGreaterThan(0)
    expect(at).toBeGreaterThan(marked)
    expect(click).toContain('document.activeElement === box')
    expect(click).toContain('paneRef.current?.focus()')
    expect(click).toContain('setMsg(null)')
    expect(viewer).not.toContain('onClick={() => setMsg(null)}')
  })

  it('the keyboard arm still stops at that layer', () => {
    const start = viewer.indexOf('const activation = isActivationKey(e)', viewer.indexOf('aria-label={msg}'))
    const keyboard = viewer.slice(start, start + 900)
    expect(start).toBeGreaterThan(0)
    expect(keyboard).toContain('e.stopPropagation()')
    expect(keyboard).toContain('paneRef.current?.focus()')
  })
})

describe('forced colours keep every aria-pressed primary visible', () => {
  it('the four sibling toolbars get the same Highlight edge', () => {
    const block = base.slice(base.indexOf('@media (forced-colors: active)'))
    expect(block).toContain('.pane-head button.primary,')
    for (const selector of ['.pdf-bar button.primary,', '.set-row button.primary,',
      '.toolbar button.reading-button.primary,', '.toolbar button.primary {']) {
      expect(block, selector).toContain(selector)
    }
    expect((block.match(/border-bottom: 2px solid Highlight/g) ?? [])).toHaveLength(2)
  })

  it('the normal-theme primary wash is unchanged', () => {
    const rule = base.slice(base.indexOf('button.primary {'), base.indexOf('button.primary:disabled {'))
    expect(rule).toContain('background: var(--accent-soft)')
    expect(rule).toContain('color: var(--accent-text)')
  })
})
