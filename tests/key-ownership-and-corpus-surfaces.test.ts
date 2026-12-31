import { readAppSource } from './appSource'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isClaimedFocus, isTreeRowFocus } from '../src/lib/keyboardScope'
import { libraryKeysActive, listKeysHaveOwner, type ViewKind } from '../src/lib/viewKeys'
import { SEARCH_SCOPES, type SearchScope } from '../src/lib/searchScope'
import {
  corpusReadIsCurrent,
  invalidateCorpusGeneration,
  makeCorpusGeneration
} from '../shared/corpusGeneration'
import {
  makeSkipSample,
  recordSkipSample,
  resetSkipSample,
  shownSkipCount
} from '../shared/skipSample'
import { DEFAULT_FT_PAGES, type Doc } from '../shared/types'

/**
 * The input-side stub for one interleaving: hold the first corpus read in the
 * thread pool while the page budget voids the cache, then let its old bytes
 * settle. Everything else stays the real node:fs/promises, so the other
 * behaviour cases in this file still drive real files.
 */
const corpusGate = vi.hoisted(() => ({
  hold: false,
  release: null as null | ((body: string) => void),
  reads: [] as string[]
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const wrapped = {
    ...actual,
    readFile: (target: unknown, options?: unknown) => {
      const name = String(target)
      corpusGate.reads.push(name)
      if (corpusGate.hold && name.endsWith('fulltext.dat')) {
        corpusGate.hold = false
        return new Promise<string>((resolve) => { corpusGate.release = resolve })
      }
      return (actual.readFile as (a: unknown, b?: unknown) => Promise<unknown>)(target, options)
    }
  }
  return { ...wrapped, default: wrapped }
})

vi.mock('electron', () => ({ app: { getAppPath: () => '' } }))
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({ numPages: 1 }) })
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
const ROOT = repoRoot()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

/** Structural stand-in for a focusable element: the pure rules must not need
 *  a DOM lib, so `closest` is given the same comma-separated selector string
 *  the real Element.closest receives. */
function focus(role: string | null, tagName: string = 'DIV', editable = false) {
  const node: { role: string | null; tagName: string; isContentEditable: boolean; closest: (s: string) => unknown } = {
    role,
    tagName,
    isContentEditable: editable,
    closest(selector: string) {
      return role && selector.split(', ').includes(`[role="${role}"]`) ? node : null
    }
  }
  return node as unknown as EventTarget
}

const KINDS: ViewKind[] = [
  'library', 'reauthorize', 'reader', 'fulltext', 'import', 'add', 'dupes', 'trash', 'annotations'
]

describe('a role that answers the key claims it from the window', () => {
  it('keeps the old tagName answer for every tag it used to know', () => {
    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'input', 'button']) {
      expect(isClaimedFocus(focus(null, tag))).toBe(true)
    }
    expect(isClaimedFocus(focus(null, 'SPAN', true))).toBe(true)
    expect(isClaimedFocus(null)).toBe(false)
    expect(isClaimedFocus({} as EventTarget)).toBe(false)
    expect(isClaimedFocus(focus(null))).toBe(false)
  })

  it('claims the ARIA roles that handle Enter and Space themselves', () => {
    for (const role of ['button', 'columnheader', 'menuitem', 'option', 'tab']) {
      expect(isClaimedFocus(focus(role))).toBe(true)
    }
  })

  it('does not take F2 away from a focused folder row', () => {
    expect(isTreeRowFocus(focus('treeitem'))).toBe(true)
    expect(isClaimedFocus(focus('treeitem'))).toBe(false)
  })

  it('App asks the pure rule instead of only reading tagName', () => {
    const app = readAppSource(read)
    expect(app).toContain('const claimed = isClaimedFocus(e.target)')
    expect(app).not.toContain("['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(t.tagName)")
  })

  it('a selected highlight keeps the reader pane from also turning the page', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    const block = viewer.slice(viewer.indexOf('className="ann-hit"'), viewer.indexOf('className="ann-hit"') + 700)
    expect(block).toContain('e.stopPropagation()')
    expect(block).toContain('onSelect(id)')
  })
})

describe('the references panel owns the list keys while the table is away', () => {
  it('agrees with libraryKeysActive for every other scope and every other view', () => {
    for (const kind of KINDS) {
      for (const scope of SEARCH_SCOPES) {
        expect(listKeysHaveOwner(kind, scope)).toBe(
          libraryKeysActive(kind) && scope !== 'references'
        )
      }
    }
    expect(KINDS.filter((k) => listKeysHaveOwner(k, 'all'))).toEqual(['library'])
  })

  it('only the references scope takes the keys from the library view', () => {
    const active = SEARCH_SCOPES.filter((s) => listKeysHaveOwner('library', s))
    expect(active).toEqual(['all', 'title', 'abstract', 'body'])
  })

  it('App reads the scope from a ref so the listener keeps its dependencies', () => {
    const app = readAppSource(read)
    expect(app).toContain('const scopeRef = useRef(scope)')
    expect(app).toContain('scopeRef.current = scope')
    expect(app).toContain('if (!listKeysHaveOwner(view.kind, scopeRef.current)) return')
    expect(app).toContain('isTreeRowFocus(e.target) || !listKeysHaveOwner(view.kind, scopeRef.current)')
    expect(app).toContain('folderId, leaveView, showUpdatePrompt, view.kind])')
  })

  it('the shortcut sheet still promises these keys for the table', () => {
    expect(read('src/lib/shortcutHelp.ts')).toContain("['↑ / ↓', '在文献间移动']")
  })
})

describe('a bounded diagnostic sample keeps its honest count', () => {
  it('caps the rows but counts every failure', () => {
    const s = makeSkipSample<string>()
    for (let i = 0; i < 5000; i++) recordSkipSample(s, 'paper-' + i, 30)
    expect(s.rows).toHaveLength(30)
    expect(s.rows[0]).toBe('paper-0')
    expect(s.rows[29]).toBe('paper-29')
    expect(s.total).toBe(5000)
    expect(shownSkipCount(s.total, s.rows.length)).toBe(5000)
    resetSkipSample(s)
    expect(s.rows).toEqual([])
    expect(s.total).toBe(0)
  })

  it('an old status without a total falls back to the sample length', () => {
    expect(shownSkipCount(undefined, 30)).toBe(30)
    expect(shownSkipCount(null, 6)).toBe(6)
    expect(shownSkipCount(Number.NaN, 6)).toBe(6)
    expect(shownSkipCount(-1, 6)).toBe(6)
    expect(shownSkipCount(0, 6)).toBe(0)
  })

  it('the full-text status ships the count behind the capped sample', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('recordSkipSample(skips,')
    expect(src).toContain('skipped: skips.rows.slice(),')
    expect(src).toContain('skippedTotal: skips.total,')
    expect((src.match(/resetSkipSample\(skips\)/g) ?? [])).toHaveLength(3)
    expect(read('shared/types.ts')).toContain('skippedTotal?: number')
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('shownSkipCount(status?.skippedTotal, status?.skipped.length ?? 0)')
    expect(view).toContain("{ n: skipTotal }")
    expect(view).toContain("{ n: skipTotal - SKIP_CHIPS_SHOWN }")
    expect(view).toContain('const SKIP_CHIPS_SHOWN = 6')
  })
})

describe('a corpus read belongs to the generation it started in', () => {
  it('an invalidation while a read is in flight rejects its answer', () => {
    const g = makeCorpusGeneration()
    const startedAt = g.value
    expect(corpusReadIsCurrent(g, startedAt)).toBe(true)
    expect(invalidateCorpusGeneration(g)).toBe(1)
    expect(corpusReadIsCurrent(g, startedAt)).toBe(false)
    const later = g.value
    expect(corpusReadIsCurrent(g, later)).toBe(true)
    invalidateCorpusGeneration(g)
    expect(corpusReadIsCurrent(g, later)).toBe(false)
  })

  it('fulltext.ts uses the same generation at the async read and every invalidation', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('const startedAt = flight.generation')
    expect(src).toContain('const current = () => corpusReadIsCurrent(corpusGeneration, startedAt)')
    expect(src).toContain('if (!current()) return blob ?? \'\'')
    expect(src).toContain('invalidateCorpusGeneration(corpusGeneration)')
    expect((src.match(/invalidateCorpus\(\)/g) ?? [])).toHaveLength(8)
    expect(src).toContain('await Promise.all([textAsync(), loadMetaAsync()])')
  })

  it('repointing the data directory drops both the table and the corpus', () => {
    const src = read('electron/main/fulltext.ts')
    const init = src.slice(src.indexOf('export function initFullText'), src.indexOf('/** The one door for replacing the table'))
    expect(init).toContain('replaceMeta(null)')
    expect(init).toContain('invalidateCorpus()')
  })
})

let dir: string
afterEach(() => {
  vi.restoreAllMocks()
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

/** A real index in a real directory, with one paper's text at a known offset. */
function writeIndex(base: string, id: string, corpus: string, pages: number = DEFAULT_FT_PAGES) {
  fs.mkdirSync(base, { recursive: true })
  fs.writeFileSync(path.join(base, 'fulltext.dat'), corpus)
  fs.writeFileSync(path.join(base, 'fulltext.json'), JSON.stringify({
    version: 2,
    pages,
    bytes: Buffer.byteLength(corpus),
    entries: {
      [id]: { start: 0, len: corpus.length, bounds: [corpus.length], mtime: 1, size: 1 }
    }
  }))
}

describe('the full-text index answers from the directory it was pointed at', () => {
  it('a second initFullText does not leave the first directory in memory', async () => {
    const ft = await import('../electron/main/fulltext')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-generations-'))
    dir = root
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    writeIndex(first, 'd1', 'alpha beta ')
    writeIndex(second, 'd2', 'gamma delta ')

    ft.initFullText(first)
    expect((await ft.ftSearchAsync('alpha')).map((h) => h.docId)).toEqual(['d1'])
    ft.initFullText(second)
    expect((await ft.ftSearchAsync('gamma')).map((h) => h.docId)).toEqual(['d2'])
    expect((await ft.ftSearchAsync('alpha'))).toEqual([])
    expect(ft.ftStatus([]).indexed).toBe(1)
  })

  it('a corpus read in flight cannot reinstall itself after an invalidation', async () => {
    const ft = await import('../electron/main/fulltext')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-late-read-'))
    // The table on disk is the one the new budget will adopt, and its corpus
    // differs from the bytes the held read is about to hand back.
    writeIndex(dir, 'd2', 'gamma delta ', 3)
    ft.initFullText(dir)
    corpusGate.reads.length = 0
    corpusGate.release = null
    corpusGate.hold = true
    try {
      // textAsync() is the first half of Promise.all, so the held read is the
      // corpus; loadMetaAsync keeps reading the real offset table.
      const search = ft.ftSearchAsync('alpha')
      await new Promise((r) => setImmediate(r))
      expect(corpusGate.reads.filter((n) => n.endsWith('fulltext.dat'))).toHaveLength(1)
      // A budget change voids the corpus while the old bytes are still in
      // the thread pool. Its answer must not become the shared cache.
      expect(ft.setFullTextPages(3)).toBe(true)
      ;(corpusGate.release as null | ((body: string) => void))?.('stale old corpus ')
      await search
      // On the old door the stale bytes became the shared corpus, so the
      // paper that is really on disk stayed invisible for the session.
      expect((await ft.ftSearchAsync('gamma')).map((h) => h.docId)).toEqual(['d2'])
      // The invalidated first query re-reads through the libuv door instead
      // of falling into text()'s synchronous readFileSync, so the stub sees
      // exactly one more asynchronous corpus read.
      expect(corpusGate.reads.filter((n) => n.endsWith('fulltext.dat'))).toHaveLength(2)
    } finally {
      corpusGate.hold = false
      corpusGate.release = null
      ft.setFullTextPages(DEFAULT_FT_PAGES)
    }
  })

  it('a whole-library failure reports every paper, not just the sample', async () => {
    const ft = await import('../electron/main/fulltext')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-skip-total-'))
    ft.initFullText(dir)
    const docs: Doc[] = Array.from({ length: 37 }, (_, i) => ({
      id: `d${i}`,
      localPdf: path.join(dir, `missing-${i}.pdf`)
    }))
    const status = await ft.ftBuild(docs, () => {})
    expect(status.skipped).toHaveLength(30)
    expect(status.skippedTotal).toBe(37)
    expect(ft.ftStatus(docs).skippedTotal).toBe(37)
  })
})
