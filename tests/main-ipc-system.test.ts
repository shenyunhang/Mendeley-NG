import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MAX_PICKED_PDF_BYTES,
  MAX_PICKED_TEXT_BYTES,
  type PickedImportFiles
} from '../shared/importFileRules'
import { setWin } from '../electron/main/window'

/**
 * Behaviour cover for the main-process IPC boundary.
 *
 * Nothing here opens a window, starts Electron or touches the real library.
 * The stub sits on the input side: `electron` is replaced before any product
 * module is imported, and the handlers registered through `ipcMain.handle`
 * are captured so each channel can be called directly with fixed inputs.
 * A source-string assertion can only prove a line exists; these prove what a
 * channel actually answers, including the failure shapes the renderer has to
 * branch on.
 */
const stub = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const clipboardText = { value: '' }
  const calls = {
    openExternal: [] as string[],
    openPath: [] as string[],
    showItemInFolder: [] as string[]
  }
  const openExternalImpl: { fn: (url: string) => Promise<void> } = {
    fn: () => Promise.resolve()
  }
  // Drives the OS-refused branch of pdf:reveal, which answers void on success
  // and throws when the file manager cannot be reached.
  const revealImpl: { fn: (p: string) => void } = { fn: () => {} }
  // `dialog:openFiles` reads whatever paths the picker returned. Keeping the
  // answer in the stub lets the channel be exercised against real temporary
  // files instead of only against a cancelled dialog.
  const openDialogResult: { value: { canceled: boolean; filePaths: string[] } } = {
    value: { canceled: true, filePaths: [] }
  }
  /** The OS-side filter names and dialog titles are the words the renderer
   *  sent, not main's Chinese defaults. */
  const openDialogOptions: { value: Record<string, unknown> } = { value: {} }
  const saveDialogOptions: { value: Record<string, unknown> } = { value: {} }
  const saveDialogResult: { value: { canceled: boolean; filePath?: string } } = {
    value: { canceled: true, filePath: undefined }
  }
  const saveConfigThrows: { value: boolean } = { value: false }
  // The store is stubbed so export source validation can be driven from the
  // test: a normal export supplies doc.localPdf paths, so `knownPdfs` is the
  // set of registered attachments. pdfDir is deliberately empty so acceptance
  // has to come from those registrations rather than a permissive root.
  const store = {
    knownPdfs: [] as string[],
    pdfDir: ''
  }
  return {
    handlers, clipboardText, calls, openExternalImpl, revealImpl,
    openDialogResult, openDialogOptions, saveDialogOptions, saveDialogResult, saveConfigThrows, store
  }
})

vi.mock('electron', () => ({
  app: {
    // store.ts computes DEFAULT_PDF_DIR at module load; a fixed path keeps
    // that side effect away from the real userData directory.
    getPath: () => '/tmp/mendeley-ng-ipc-test',
    getVersion: () => '0.0.0'
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      stub.handlers.set(channel, fn)
    }
  },
  clipboard: {
    writeText: (t: string) => {
      stub.clipboardText.value = t
    },
    readText: () => stub.clipboardText.value
  },
  shell: {
    openExternal: (url: string) => {
      stub.calls.openExternal.push(url)
      return stub.openExternalImpl.fn(url)
    },
    openPath: (p: string) => {
      stub.calls.openPath.push(p)
      return ''
    },
    showItemInFolder: (p: string) => {
      stub.calls.showItemInFolder.push(p)
      stub.revealImpl.fn(p)
    }
  },
  dialog: {
    showOpenDialog: async (opts: Record<string, unknown>) => {
      stub.openDialogOptions.value = opts
      return stub.openDialogResult.value
    },
    showSaveDialog: async (opts: Record<string, unknown>) => {
      stub.saveDialogOptions.value = opts
      return stub.saveDialogResult.value
    }
  },
  BrowserWindow: class {},
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) }
}))

vi.mock('../electron/main/store', () => ({
  DEFAULT_PDF_DIR: '/tmp/mendeley-ng-ipc-default-pdfs',
  loadConfig: () => ({ pdfDir: stub.store.pdfDir }),
  loadLibrary: () => ({
    docs: stub.store.knownPdfs.map((p, i) => ({ id: 'd' + i, localPdf: p })),
    folders: []
  }),
  // Read-only callers use the snapshot door; the harness has no cache to
  // protect, so both doors answer the same rows.
  loadLibrarySnapshot: () => ({
    docs: stub.store.knownPdfs.map((p, i) => ({ id: 'd' + i, localPdf: p })),
    folders: []
  }),
  loadLibrarySnapshotAsync: async () => ({
    docs: stub.store.knownPdfs.map((p, i) => ({ id: 'd' + i, localPdf: p })),
    folders: []
  }),
  configFallback: () => ({}),
  saveConfig: () => {
    if (stub.saveConfigThrows.value) throw new Error('disk full')
  },
  saveLibrary: () => {},
  saveLibraryFromSync: () => {},
  loadAnnotations: () => [],
  saveAnnotations: () => {},
  loadNotes: () => ({}),
  setNote: () => {},
  setNoteAsync: async () => {},
  loadReading: () => ({}),
  saveReading: () => {},
  setReadingAsync: async () => {},
  dataDir: () => '/tmp/mendeley-ng-ipc-test/library'
}))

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

type Handler = (...args: unknown[]) => unknown

/** Call a captured channel the way ipcRenderer.invoke would. */
function channel(name: string): Handler {
  const h = stub.handlers.get(name)
  if (!h) throw new Error('channel not registered: ' + name)
  return h
}

async function invoke(name: string, ...args: unknown[]): Promise<unknown> {
  return await channel(name)(null, ...args)
}

/** Await the body before removing the directory: an async test that returns a
 *  promise would otherwise have its files cleaned up while it is still
 *  asserting on them. */
async function withTmpDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-ipc-'))
  try {
    return await fn(dir)
  } finally {
    // A Windows CI runner can still hold a handle on one of the freshly
    // written files for a moment; let rmSync retry instead of failing the
    // test after its assertions already passed.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}

beforeAll(async () => {
  const { registerSystemIpc } = await import('../electron/main/ipc/system')
  registerSystemIpc()
})

beforeEach(() => {
  // No source is a library PDF unless a test registers it explicitly.
  stub.store.knownPdfs = []
  stub.store.pdfDir = ''
  stub.revealImpl.fn = () => {}
  stub.saveDialogResult.value = { canceled: true, filePath: undefined }
  stub.saveConfigThrows.value = false
})

describe('the harness', () => {
  it('captures the channels it is about to exercise', () => {
    // A "channel is missing" conclusion is worthless if the captor never
    // recorded anything, so prove it can see a registration first.
    expect(stub.handlers.size).toBeGreaterThan(10)
    for (const name of [
      'shell:openExternal',
      'export:pdfPlan',
      'export:leave',
      'clipboard:write',
      'clipboard:read',
      'pdf:reveal',
      'pdf:openExternal'
    ]) {
      expect(stub.handlers.has(name), name).toBe(true)
    }
  })
})

describe('shell:openExternal', () => {
  it('opens a web address and reports success only after the promise settles', async () => {
    stub.calls.openExternal.length = 0
    const settled: string[] = []
    stub.openExternalImpl.fn = async (url) => {
      settled.push(url)
    }
    const r = (await invoke('shell:openExternal', 'https://example.com/paper')) as {
      ok: boolean
      error?: string
    }
    expect(r).toEqual({ ok: true })
    expect(stub.calls.openExternal).toEqual(['https://example.com/paper'])
    expect(settled).toEqual(['https://example.com/paper'])
  })

  it('never hands a local or custom scheme to the OS shell', async () => {
    stub.calls.openExternal.length = 0
    for (const url of [
      'file:///C:/Windows/System32/calc.exe',
      'smb://host/share',
      'javascript:alert(1)',
      'mendeley://pdf/../token.json',
      'not a url'
    ]) {
      const r = (await invoke('shell:openExternal', url)) as { ok: boolean; error: string }
      expect(r.ok, url).toBe(false)
      expect(r.error).toBe('unsupported url scheme')
    }
    expect(stub.calls.openExternal).toEqual([])
  })

  it('turns a rejected open into an error result instead of a false success', async () => {
    stub.openExternalImpl.fn = () => Promise.reject(new Error('no handler for https'))
    const r = (await invoke('shell:openExternal', 'https://example.com')) as {
      ok: boolean
      error?: string
    }
    expect(r.ok).toBe(false)
    expect(String(r.error)).toContain('no handler for https')
    stub.openExternalImpl.fn = () => Promise.resolve()
  })
})

describe('export:pdfPlan', () => {
  it('skips missing files, adds up real bytes and never gives two papers one name', async () => {
    await withTmpDir(async (dir) => {
      const a = path.join(dir, 'one.pdf')
      const b = path.join(dir, 'two.pdf')
      const c = path.join(dir, 'three.pdf')
      fs.writeFileSync(a, '12345')
      fs.writeFileSync(b, '123')
      fs.writeFileSync(c, '1234567')
      // same basename in a different source directory
      const other = path.join(dir, 'nested')
      fs.mkdirSync(other)
      const dup = path.join(other, 'one.pdf')
      fs.writeFileSync(dup, '12')
      // Register every source as a library attachment, including the missing
      // one so it still reaches the statSync "skip missing files" branch.
      stub.store.knownPdfs = [a, b, c, dup, path.join(dir, 'gone.pdf')]

      const r = (await invoke('export:pdfPlan', [
        a,
        path.join(dir, 'gone.pdf'),
        b,
        dup,
        c
      ])) as { copies: { from: string; to: string }[]; bytes: number }

      expect(r.bytes).toBe(5 + 3 + 2 + 7)
      expect(r.copies.map((x) => x.to)).toEqual([
        'pdf/one.pdf',
        'pdf/two.pdf',
        'pdf/one-2.pdf',
        'pdf/three.pdf'
      ])
    })
  })

  it('claims generated names and folds case, not just source basenames', async () => {
    await withTmpDir(async (dir) => {
      const a = path.join(dir, 'a.pdf')
      const nested = path.join(dir, 'nested')
      fs.mkdirSync(nested)
      // A real paper whose name is the suffix the first duplicate will want,
      // and a second "a.pdf" whose case differs only on case-insensitive disks.
      const capital = path.join(nested, 'A.pdf')
      const realSuffix = path.join(dir, 'a-2.pdf')
      for (const p of [a, capital, realSuffix]) fs.writeFileSync(p, 'x')
      stub.store.knownPdfs = [a, capital, realSuffix]

      const r = (await invoke('export:pdfPlan', [a, capital, realSuffix])) as {
        copies: { from: string; to: string }[]
        bytes: number
      }
      const names = r.copies.map((x) => x.to)
      expect(names).toEqual(['pdf/a.pdf', 'pdf/A-2.pdf', 'pdf/a-2-2.pdf'])
      expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length)
      // The bytes line still describes every paper that made it into the plan.
      expect(r.bytes).toBe(3)
    })
  })

  it('an empty plan costs nothing', async () => {
    expect(await invoke('export:pdfPlan', [])).toEqual({ copies: [], bytes: 0, overflow: 0 })
  })

  it('filters out a source that is not a library PDF', async () => {
    await withTmpDir(async (dir) => {
      const pdf = path.join(dir, 'paper.pdf')
      const secret = path.join(dir, 'token.json')
      fs.writeFileSync(pdf, '12345')
      fs.writeFileSync(secret, 'do not copy me')
      // Only the real attachment is registered; token.json is not a library
      // PDF and must never appear in the plan.
      stub.store.knownPdfs = [pdf]
      const r = (await invoke('export:pdfPlan', [pdf, secret])) as {
        copies: { from: string; to: string }[]
        bytes: number
      }
      expect(r.copies.map((x) => x.from)).toEqual([pdf])
      expect(r.copies[0]?.to).toBe('pdf/paper.pdf')
      expect(r.bytes).toBe(5)
    })
  })
})

describe('export:leave', () => {
  it('writes the text files and copies the PDFs, reporting what landed', async () => {
    await withTmpDir(async (dir) => {
      const out = path.join(dir, 'out')
      const src = path.join(dir, 'paper.pdf')
      fs.writeFileSync(src, 'pdf bytes')
      stub.store.knownPdfs = [src]

      const r = (await invoke(
        'export:leave',
        out,
        [{ name: 'library.bib', text: '@article{a}' }],
        [{ from: src, to: 'pdf/paper.pdf' }]
      )) as { dir: string; files: string[]; copied: number; failed: unknown[]; bytes: number }

      expect(r.files).toEqual(['library.bib'])
      expect(r.copied).toBe(1)
      expect(r.failed).toEqual([])
      expect(r.bytes).toBe(Buffer.byteLength('pdf bytes'))
      expect(fs.readFileSync(path.join(out, 'library.bib'), 'utf8')).toBe('@article{a}')
      expect(fs.readFileSync(path.join(out, 'pdf', 'paper.pdf'), 'utf8')).toBe('pdf bytes')
    })
  })

  it('refuses the whole batch when any renderer-supplied name escapes the folder', async () => {
    await withTmpDir(async (dir) => {
      const out = path.join(dir, 'out')
      const escaped = path.join(dir, 'escaped.txt')
      const r = (await invoke(
        'export:leave',
        out,
        [
          { name: 'fine.bib', text: 'ok' },
          { name: '../escaped.txt', text: 'no' }
        ],
        []
      )) as { error?: string; files?: string[] }

      expect(String(r.error)).toContain('不安全的导出文件名')
      expect(r.files).toBeUndefined()
      expect(fs.existsSync(escaped)).toBe(false)
      expect(fs.existsSync(path.join(out, 'fine.bib'))).toBe(false)
    })
  })

  it('refuses an escaping PDF destination as well', async () => {
    await withTmpDir(async (dir) => {
      const out = path.join(dir, 'out')
      const src = path.join(dir, 'paper.pdf')
      fs.writeFileSync(src, 'x')
      stub.store.knownPdfs = [src]
      const r = (await invoke('export:leave', out, [], [
        { from: src, to: '../stolen.pdf' }
      ])) as { error?: string }
      expect(String(r.error)).toContain('不安全的 PDF 目标名')
      expect(fs.existsSync(path.join(dir, 'stolen.pdf'))).toBe(false)
    })
  })

  it('a second export to the same folder takes a free suffix instead of overwriting', async () => {
    await withTmpDir(async (dir) => {
      const out = path.join(dir, 'out')
      const a = path.join(dir, 'a.pdf')
      const b = path.join(dir, 'b.pdf')
      fs.writeFileSync(a, 'first')
      fs.writeFileSync(b, 'second')
      stub.store.knownPdfs = [a, b]
      await invoke('export:leave', out, [], [{ from: a, to: 'pdf/paper.pdf' }])
      await invoke('export:leave', out, [], [{ from: b, to: 'pdf/paper.pdf' }])
      expect(fs.readFileSync(path.join(out, 'pdf', 'paper.pdf'), 'utf8')).toBe('first')
      expect(fs.readFileSync(path.join(out, 'pdf', 'paper-2.pdf'), 'utf8')).toBe('second')
    })
  })

  it('refuses to copy a source that is not a library PDF', async () => {
    await withTmpDir(async (dir) => {
      const out = path.join(dir, 'out')
      const secret = path.join(dir, 'token.json')
      fs.writeFileSync(secret, 'do not copy me')
      // Nothing is registered, so the renderer-supplied source is refused
      // before any copy happens.
      stub.store.knownPdfs = []
      const r = (await invoke('export:leave', out, [], [
        { from: secret, to: 'pdf/stolen.json' }
      ])) as { error?: string; files?: string[] }
      expect(String(r.error)).toContain('不安全的 PDF 源')
      expect(r.files).toBeUndefined()
      expect(fs.existsSync(path.join(out, 'pdf', 'stolen.json'))).toBe(false)
    })
  })
})

describe('a library-sized export stays answerable', () => {
  it('the file IPC has no synchronous read, copy or write loop left', () => {
    const src = fs.readFileSync(path.join(repoRoot(), 'electron/main/ipc/system.ts'), 'utf-8')
    expect(src).not.toContain('fs.readFileSync(')
    expect(src).not.toContain('fs.copyFileSync(')
    expect(src).not.toContain('fs.statSync(')
    expect(src).not.toContain('fs.writeFileSync(')
    expect(src).toContain('LEAVE_YIELD_EVERY')
    expect(src).toContain('LEAVE_COPY_LANES')
    expect(src).toContain('Promise.all(batch.map(copyOne))')
    expect(src).toContain('setImmediate(r)')
    // A stop press has a channel on both sides of the IPC boundary.
    expect(src).toContain("ipcMain.handle('export:leaveCancel'")
    expect(fs.readFileSync(path.join(repoRoot(), 'electron/preload/index.ts'), 'utf-8'))
      .toContain("ipcRenderer.invoke('export:leaveCancel')")
  })

  /** A batch bigger than one yield interval, all registered as attachments. */
  async function manyCopies(dir: string, count: number) {
    fs.mkdirSync(dir, { recursive: true })
    const out = path.join(dir, 'out')
    const known: string[] = []
    const copies: { from: string; to: string }[] = []
    for (let i = 0; i < count; i++) {
      const from = path.join(dir, `p${i}.pdf`)
      fs.writeFileSync(from, 'x')
      known.push(from)
      copies.push({ from, to: `pdf/p${i}.pdf` })
    }
    stub.store.knownPdfs = known
    return { out, copies, known }
  }

  it('gives the event loop a turn instead of resolving in one synchronous block', async () => {
    await withTmpDir(async (dir) => {
      const { out, copies } = await manyCopies(dir, 64)
      const order: string[] = []
      const run = (invoke('export:leave', out, [], copies) as Promise<unknown>).then(() =>
        order.push('export')
      )
      await new Promise<void>((r) => setImmediate(() => {
        order.push('tick')
        r()
      }))
      await run
      // A synchronous copy loop resolves in a microtask, ahead of this tick.
      expect(order[0]).toBe('tick')
      expect(fs.readdirSync(path.join(out, 'pdf'))).toHaveLength(copies.length)
    })
  })

  it('copies a bounded batch at once but reports the results in plan order', async () => {
    await withTmpDir(async (dir) => {
      const { out, copies } = await manyCopies(dir, 24)
      const original = fs.promises.copyFile.bind(fs.promises)
      let active = 0
      let peak = 0
      const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementation(
        async (...args: Parameters<typeof fs.promises.copyFile>) => {
          active++
          peak = Math.max(peak, active)
          // Hold every lane open long enough that a serial loop could never
          // reach four in flight.
          await new Promise((r) => setTimeout(r, 5))
          try {
            return await original(...args)
          } finally {
            active--
          }
        }
      )
      try {
        const r = (await invoke('export:leave', out, [], copies)) as {
          copied: number
          failed: unknown[]
          bytes: number
        }
        expect(peak).toBe(4)
        expect(r.copied).toBe(copies.length)
        expect(r.failed).toEqual([])
        expect(r.bytes).toBe(copies.length)
        expect(fs.readdirSync(path.join(out, 'pdf')).sort())
          .toEqual(copies.map((c) => path.basename(c.to)).sort())
      } finally {
        copy.mockRestore()
      }
    })
  })

  it('a stop press ends the run and keeps the PDFs that already landed', async () => {
    await withTmpDir(async (dir) => {
      const { out, copies } = await manyCopies(dir, 200)
      const run = invoke('export:leave', out, [], copies)
      // The handler has started by the first event-loop turn. A cancel before
      // that would be reset when the run begins and would stop nothing.
      await new Promise<void>((r) => setImmediate(r))
      await invoke('export:leaveCancel')
      const r = (await run) as { cancelled?: boolean; copied?: number; error?: string }
      expect(r.error).toBeUndefined()
      expect(r.cancelled).toBe(true)
      expect(r.copied ?? 0).toBeLessThan(copies.length)
      expect(fs.readdirSync(path.join(out, 'pdf'))).toHaveLength(r.copied ?? 0)
    })
  })

  it('one stop press belongs to exactly one run', async () => {
    const src = fs.readFileSync(path.join(repoRoot(), 'electron/main/ipc/system.ts'), 'utf-8')
    expect(src).toContain('const activeLeaveRuns = new Set<{ stopped: boolean }>()')
    expect(src).toContain('activeLeaveRuns.delete(run)')
    expect(src).toContain('activeLeaveRuns.add(run)')
    expect(src).toContain('for (const run of activeLeaveRuns) run.stopped = true')
    expect(src).toContain('MAX_COPY_SUFFIX')
    expect(src).not.toContain('leaveStopped')

    await withTmpDir(async (dir) => {
      // `ra.copied === a.copies.length` only asks the first run to finish
      // everything *it* was given, so a few yield intervals are enough to
      // keep that meaning without paying for 200 more real copies. The
      // second run stays library-sized: it owns the cancel target and stops
      // after a batch, so its remaining copies cost no filesystem IO.
      const a = await manyCopies(dir, 32)
      const b = await manyCopies(path.join(dir, 'second'), 200)
      // The stub library is shared by both handlers, so both sets of source
      // paths have to be registered before either plan is checked.
      stub.store.knownPdfs = [...a.known, ...b.known]
      const first = invoke('export:leave', a.out, [], a.copies)
      const second = invoke('export:leave', b.out, [], b.copies)
      await new Promise<void>((r) => setImmediate(r))
      await invoke('export:leaveCancel')
      const [ra, rb] = (await Promise.all([first, second])) as {
        cancelled?: boolean
        copied?: number
      }[]
      // Every in-flight run owns a stop target now, so the press reaches the
      // first one too. If it had already finished its 32 copies before the
      // press landed, `cancelled` is false and `copied` is the whole plan;
      // there is no third outcome where copies were left over yet the run
      // claims it was not stopped.
      expect(rb.cancelled).toBe(true)
      if (ra.cancelled === false) expect(ra.copied).toBe(a.copies.length)
      else expect(ra.cancelled).toBe(true)
    })
  }, 30000)

  it('the next run after a stop is not stopped with the old one', async () => {
    await withTmpDir(async (dir) => {
      const { out, copies } = await manyCopies(dir, 200)
      const first = invoke('export:leave', out, [], copies)
      await new Promise<void>((r) => setImmediate(r))
      await invoke('export:leaveCancel')
      await first
      const r = (await invoke('export:leave', out, [], copies.slice(0, 2))) as {
        cancelled?: boolean
        copied?: number
      }
      expect(r.cancelled).toBe(false)
      expect(r.copied).toBe(2)
    })
  })

  it('a plan over many files keeps their input order and their sizes', async () => {
    await withTmpDir(async (dir) => {
      const { copies } = await manyCopies(dir, 40)
      const r = (await invoke('export:pdfPlan', copies.map((c) => c.from))) as {
        copies: { from: string; to: string }[]
        bytes: number
      }
      expect(r.copies.map((c) => c.from)).toEqual(copies.map((c) => c.from))
      expect(r.bytes).toBe(40)
    })
  })
})

describe('the small system channels', () => {
  it('copies through Electron clipboard rather than the DOM one', async () => {
    expect(await invoke('clipboard:write', 'hello')).toBe(true)
    expect(await invoke('clipboard:read')).toBe('hello')
    expect(await invoke('clipboard:write', undefined)).toBe(true)
    expect(await invoke('clipboard:read')).toBe('')
  })

  it('refuses an empty path before touching the shell', async () => {
    stub.calls.showItemInFolder.length = 0
    stub.calls.openPath.length = 0
    expect(await invoke('pdf:reveal', '')).toEqual({ ok: false, error: 'no path' })
    expect(await invoke('pdf:openExternal', '')).toEqual({ ok: false, error: 'no path' })
    expect(stub.calls.showItemInFolder).toEqual([])
    expect(stub.calls.openPath).toEqual([])
  })

  it('reveals a registered library PDF but refuses an arbitrary path', async () => {
    await withTmpDir(async (dir) => {
      const pdf = path.join(dir, 'paper.pdf')
      const other = path.join(dir, 'token.json')
      fs.writeFileSync(pdf, 'x')
      fs.writeFileSync(other, 'secret')
      stub.calls.showItemInFolder.length = 0
      stub.store.knownPdfs = [pdf]

      expect(await invoke('pdf:reveal', pdf)).toEqual({ ok: true })
      expect(stub.calls.showItemInFolder).toEqual([pdf])

      const r = (await invoke('pdf:reveal', other)) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('library PDF')
      // The refused path must not have been handed to the shell.
      expect(stub.calls.showItemInFolder).toEqual([pdf])
    })
  })

  it('reports a PDF that has moved instead of answering ok', async () => {
    await withTmpDir(async (dir) => {
      const moved = path.join(dir, 'moved-away.pdf')
      stub.store.knownPdfs = [moved]
      stub.calls.showItemInFolder.length = 0
      const r = (await invoke('pdf:reveal', moved)) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('ENOENT')
      // showItemInFolder answers void and does nothing on a missing path, so
      // the pre-check is the only thing that can tell the reader why.
      expect(stub.calls.showItemInFolder).toEqual([])
    })
  })

  it('turns an OS refusal into a verdict the renderer can report', async () => {
    await withTmpDir(async (dir) => {
      const pdf = path.join(dir, 'paper.pdf')
      fs.writeFileSync(pdf, 'x')
      stub.store.knownPdfs = [pdf]
      stub.revealImpl.fn = () => { throw new Error('file manager refused') }
      const r = (await invoke('pdf:reveal', pdf)) as { ok: boolean; error: string }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('file manager refused')
    })
  })
})

describe('dialog:openFiles', () => {
  afterEach(() => {
    // Other channels ask the picker too; leave it cancelled again.
    stub.openDialogResult.value = { canceled: true, filePaths: [] }
  })

  it('stays silent when the picker is cancelled', async () => {
    expect(await invoke('dialog:openFiles')).toEqual({ files: [], skipped: [], overflow: 0 })
  })

  it('draws the OS filter names in the interface language', async () => {
    await invoke('dialog:openFiles', {
      all: 'References and PDFs', pdf: 'PDF', references: 'References'
    })
    expect(stub.openDialogOptions.value.filters).toEqual([
      { name: 'References and PDFs', extensions: ['bib', 'bibtex', 'ris', 'xml', 'enw', 'txt', 'pdf'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'References', extensions: ['bib', 'bibtex', 'ris', 'xml', 'enw', 'txt'] }
    ])
  })

  it('falls back to the sane defaults for missing or oversized labels', async () => {
    await invoke('dialog:openFiles', { all: 'x'.repeat(500), pdf: '', references: 'References' })
    const filters = stub.openDialogOptions.value.filters as { name: string }[]
    expect(filters.map((f) => f.name)).toEqual(['参考文献与 PDF', 'PDF', 'References'])
  })

  it('returns text for bibliographies and untouched bytes for PDFs', async () => {
    await withTmpDir(async (dir) => {
      const bib = path.join(dir, 'refs.bib')
      const pdf = path.join(dir, 'Paper.PDF')
      const raw = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff])
      fs.writeFileSync(bib, '@article{a, title={One}}', 'utf-8')
      fs.writeFileSync(pdf, raw)
      stub.openDialogResult.value = { canceled: false, filePaths: [bib, pdf] }

      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.skipped).toEqual([])
      expect(answer.files).toHaveLength(2)
      expect(answer.files[0]).toEqual({
        name: 'refs.bib',
        text: '@article{a, title={One}}'
      })
      expect(answer.files[0]?.bytes).toBeUndefined()
      expect(answer.files[1]?.name).toBe('Paper.PDF')
      expect(answer.files[1]?.text).toBeUndefined()
      expect(answer.files[1]?.bytes?.byteLength).toBe(raw.length)
      // A PDF read as UTF-8 would have turned 0xff into a replacement
      // character. The exact bytes are what create-from-file has to receive.
      expect(Buffer.from(answer.files[1]!.bytes!)).toEqual(raw)
    })
  })

  it('keeps a zero-byte PDF as a PDF', async () => {
    await withTmpDir(async (dir) => {
      const pdf = path.join(dir, 'empty.pdf')
      fs.writeFileSync(pdf, Buffer.alloc(0))
      stub.openDialogResult.value = { canceled: false, filePaths: [pdf] }
      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.skipped).toEqual([])
      expect(answer.files).toHaveLength(1)
      expect(answer.files[0]?.bytes?.byteLength).toBe(0)
      expect(answer.files[0]?.text).toBeUndefined()
    })
  })

  it('reads a name that only mentions PDF as text', async () => {
    await withTmpDir(async (dir) => {
      const text = path.join(dir, 'paper.pdf.txt')
      fs.writeFileSync(text, 'notes about a pdf', 'utf-8')
      stub.openDialogResult.value = { canceled: false, filePaths: [text] }
      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.skipped).toEqual([])
      expect(answer.files).toEqual([{ name: 'paper.pdf.txt', text: 'notes about a pdf' }])
    })
  })

  it('skips an oversized PDF before reading its bytes', async () => {
    await withTmpDir(async (dir) => {
      const big = path.join(dir, 'huge.pdf')
      // A sparse file: only its reported size matters, the bytes are never
      // read because the stat decides before the read lane starts.
      fs.writeFileSync(big, '')
      fs.truncateSync(big, MAX_PICKED_PDF_BYTES + 1)
      stub.openDialogResult.value = { canceled: false, filePaths: [big] }
      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.files).toEqual([])
      expect(answer.skipped).toEqual(['huge.pdf'])
    })
  })

  it('skips an oversized bibliography but still imports the small one', async () => {
    await withTmpDir(async (dir) => {
      const big = path.join(dir, 'huge.bib')
      const small = path.join(dir, 'refs.bib')
      fs.writeFileSync(big, '')
      fs.truncateSync(big, MAX_PICKED_TEXT_BYTES + 1)
      fs.writeFileSync(small, '@article{a}', 'utf-8')
      stub.openDialogResult.value = { canceled: false, filePaths: [big, small] }
      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.skipped).toEqual(['huge.bib'])
      expect(answer.files).toEqual([{ name: 'refs.bib', text: '@article{a}' }])
    })
  })

  it('skips a file that disappeared instead of rejecting the handler', async () => {
    await withTmpDir(async (dir) => {
      const good = path.join(dir, 'refs.bib')
      fs.writeFileSync(good, '@article{a}', 'utf-8')
      const vanished = path.join(dir, 'gone.bib')
      stub.openDialogResult.value = { canceled: false, filePaths: [vanished, good] }
      const answer = (await invoke('dialog:openFiles')) as PickedImportFiles
      expect(answer.files).toEqual([{ name: 'refs.bib', text: '@article{a}' }])
      expect(answer.skipped).toEqual(['gone.bib'])
    })
  })
})

describe('a successful text export keeps its success when remembering the folder fails', () => {
  it('answers the path the dialog chose even when saveConfig throws', async () => {
    await withTmpDir(async (dir) => {
      const dest = path.join(dir, 'library.bib')
      stub.saveDialogResult.value = { canceled: false, filePath: dest }
      stub.saveConfigThrows.value = true
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
      setWin({} as never)
      try {
        const answer = await invoke('dialog:saveText', 'library.bib', '@article{a}', 'BibTeX', 'bib')
        expect(answer).toEqual({ path: dest })
        expect(fs.readFileSync(dest, 'utf8')).toBe('@article{a}')
        expect(warned.mock.calls[0]?.[0]).toContain('could not remember the export folder')
      } finally {
        warned.mockRestore()
        setWin(null)
      }
    })
  })

  it('still answers the path on the ordinary arm', async () => {
    await withTmpDir(async (dir) => {
      const dest = path.join(dir, 'library.bib')
      stub.saveDialogResult.value = { canceled: false, filePath: dest }
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
      setWin({} as never)
      try {
        expect(await invoke('dialog:saveText', 'library.bib', '@article{b}', 'BibTeX', 'bib'))
          .toEqual({ path: dest })
        expect(warned).not.toHaveBeenCalled()
      } finally {
        warned.mockRestore()
        setWin(null)
      }
    })
  })
})
