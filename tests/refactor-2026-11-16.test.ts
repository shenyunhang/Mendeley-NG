import { readAppSource } from './appSource'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  clampFullTextPages,
  FULL_TEXT_MAX_PAGES,
  FULL_TEXT_MIN_PAGES,
  isFullTextAllPages
} from '../shared/fullTextPages'
import { clampToRange } from '../shared/clamp'
import { DEFAULT_FT_PAGES, FULL_TEXT_ALL_PAGES } from '../shared/types'
import { normaliseQuery } from '../src/lib/searchScope'
import { markAll, matchDoc, snippet } from '../src/lib/match'
import type { Doc } from '../shared/types'

/**
 * Regression cover for the 2026-11-16 optimisation pass.
 *
 * HANDOFF §4 "测试纪律" is explicit: before a shared rule replaces an inline
 * one, copy the old expression into a test and compare the two value by value
 * over a large batch of inputs, and separately prove that any intended
 * divergence is real. This file is that comparison for the page budget and
 * for the query normalisation, plus the source-string guards that keep the
 * removed attack surface and the deduplicated scripts from coming back.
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

describe('page budget: the shared clamp matches the old expression where it could answer', () => {
  /** The default before whole-document indexing became the starting point.
   *  Pinned here because the control below is a copy of the old rule, not a
   *  second live definition of the default. */
  const LEGACY_DEFAULT_FT_PAGES = 3

  /** Copied verbatim from shared/fullTextPages.ts before the change, with the
   *  old default pinned. It is a control: the equivalence claim only holds
   *  over budgets the old rule could actually express. */
  const legacy = (n: unknown): number => {
    const whole = Math.floor(Number(n)) || LEGACY_DEFAULT_FT_PAGES
    return Math.max(FULL_TEXT_MIN_PAGES, Math.min(FULL_TEXT_MAX_PAGES, whole))
  }

  const inputs: unknown[] = [
    undefined, null, NaN, Infinity, -Infinity, 0, -0, 1, 2, 3, 3.9, 50, 50.9,
    51, 100, -1, -100, 1e12, -1e12,
    '', '3', '50', '50.9', 'not a number', '  ', '0', '-7',
    true, false, {}, [], ['7'], () => 3
  ]
  for (let i = -60; i <= 120; i++) inputs.push(i, i + 0.25, i + 0.75)

  /** Zero is a budget the old rule could not express: it clamped it to 1 or
   *  fell back to 3. The all-pages sentinel is the one intended break. */
  const oldDomain = inputs.filter((n) => !isFullTextAllPages(clampFullTextPages(n)))

  it('proves the all-pages budget really is a break from the old rule', () => {
    expect(isFullTextAllPages(clampFullTextPages(0))).toBe(true)
    expect(legacy(0)).toBe(LEGACY_DEFAULT_FT_PAGES)
    expect(legacy(0)).not.toBe(clampFullTextPages(0))
    expect(DEFAULT_FT_PAGES).toBe(FULL_TEXT_ALL_PAGES)
    expect(oldDomain.length).toBeLessThan(inputs.length)
  })

  it('matches the old expression over every budget it could express', () => {
    for (const n of oldDomain) {
      expect(clampFullTextPages(n), `input=${String(n)}`).toBe(legacy(n))
    }
  })

  it('is clampToRange after the floor/default, with the all-pages sentinel kept', () => {
    for (const n of inputs) {
      const whole = Math.floor(Number(n)) || DEFAULT_FT_PAGES
      expect(clampFullTextPages(n), `input=${String(n)}`).toBe(
        isFullTextAllPages(whole)
          ? FULL_TEXT_ALL_PAGES
          : clampToRange(whole, FULL_TEXT_MIN_PAGES, FULL_TEXT_MAX_PAGES)
      )
    }
  })

  it('keeps the boundary behaviour that the settings panel relies on', () => {
    expect(clampFullTextPages(0)).toBe(DEFAULT_FT_PAGES)
    expect(clampFullTextPages(NaN)).toBe(DEFAULT_FT_PAGES)
    expect(clampFullTextPages(Infinity)).toBe(FULL_TEXT_MAX_PAGES)
    expect(clampFullTextPages(-Infinity)).toBe(FULL_TEXT_MIN_PAGES)
    expect(clampFullTextPages(50.9)).toBe(50)
  })
})

describe('query normalisation: one rule, and the divergence is intentional', () => {
  /** The expression four components and SearchResults used to write inline. */
  const legacy = (s: string): string => s.trim().toLowerCase()

  it('agrees with the old rule on inputs without repeated or exotic whitespace', () => {
    const plain = [
      '', ' ', 'Deep Learning', '  Deep Learning  ', 'DEEP LEARNING',
      'object detection', '中文检索', 'a1 b2 c3', '10.1000/xyz',
      'arXiv:2401.00001', 'Alpha', '  mixed Case words  '
    ]
    for (const s of plain) {
      expect(normaliseQuery(s), `input=${JSON.stringify(s)}`).toBe(legacy(s))
    }
  })

  it('proves the old rule really did diverge on folded whitespace', () => {
    expect(legacy('deep  learning')).toBe('deep  learning')
    expect(normaliseQuery('deep  learning')).toBe('deep learning')
    expect(normaliseQuery('deep\tlearning')).toBe('deep learning')
    expect(normaliseQuery('deep\nlearning')).toBe('deep learning')
    expect(normaliseQuery('deep  learning')).not.toBe(legacy('deep  learning'))
  })

  it('marks a hit that the old query.trim() left unmarked', () => {
    const title = 'Deep Learning'
    const fixed = normaliseQuery('deep  learning')
    const old = 'deep  learning'.trim()
    // The defect, captured before the fix: the list matched but no card did.
    expect(markAll(title, old).some((p) => p.hit)).toBe(false)
    expect(markAll(title, fixed).some((p) => p.hit)).toBe(true)
    expect(snippet('We study Deep Learning here', fixed)).not.toBeNull()
    const doc: Doc = { id: 'd1', title, abstract: 'Deep Learning is here' }
    const m = matchDoc(doc, fixed)
    expect(m.title.some((p) => p.hit)).toBe(true)
    expect(m.fields.some((f) => f.label === '摘要')).toBe(true)
  })
})

describe('source-string guards for the optimisation pass', () => {
  it('does not register the unguarded pdf:read channel anywhere', () => {
    const files = [
      'electron/main/ipc/files.ts',
      'electron/preload/index.ts',
      'src/global.d.ts'
    ]
    for (const f of files) expect(read(f), f).not.toContain('pdf:read')
  })

  it('deleted the unused PDF_NAME_FIELDS constant', () => {
    expect(read('electron/main/pdfname.ts')).not.toContain('PDF_NAME_FIELDS')
  })

  it('the four search UIs and the result cards now use normaliseQuery', () => {
    const files = [
      'src/components/SearchResults.tsx',
      // TrashView's hay moved with its filter rule into the pure row module
      // so a deferred key no longer rebuilds a string for every deleted doc.
      'src/lib/trashHay.ts',
      // NotesView's haystack moved with its filter rule into the pure row
      // module so sorting no longer runs on the typed word.
      'src/lib/notesRows.ts',
      'src/components/FolderTree.tsx',
      'src/lib/hooks/usePdfFind.ts',
      // AddByIdView now asks a pre-built index, whose normalisation rule is
      // held here so the lookup and the search UIs cannot drift apart.
      'src/lib/candidateDuplicates.ts'
    ]
    for (const f of files) {
      const src = read(f)
      expect(src, f).toContain('normaliseQuery')
      expect(src, f).not.toContain('.trim().toLowerCase()')
    }
    expect(read('src/components/AddByIdView.tsx')).toContain('buildCandidateIndex')
    expect(read('src/components/SearchResults.tsx')).not.toContain('query.trim()')
  })

  it('refs query and status rejections reach the one friendly reporter', () => {
    const app = readAppSource(read)
    expect(app).toContain("reportRefsFailure(e, '参考文献查询失败')")
    expect(app).toContain("reportRefsFailure(e, '参考文献索引状态读取失败')")
    expect(app).toContain('setRefsError(describeLookupFailure(e, tr(whatKey), tr))')
    // A hung local lookup is not a network failure: the shared reporter
    // answers with the retry/rebuild sentence in the interface language.
    expect(app).toContain('lookupWithTimeout(window.api.searchRefs(q))')
    expect(read('src/lib/localLookupTimeout.ts')).toContain('error instanceof IpcTimeoutError')
    // The raw exception is a tooltip, not the visible sentence.
    expect(app).not.toContain("setRefsError('参考文献查询失败：'")
    expect(app).not.toContain("setRefsError('参考文献索引状态读取失败：'")
    expect(read('src/components/RefsView.tsx')).toContain('title={errorDetail || undefined}')
  })

  it('the UA literal is one string across the TypeScript and script halves', () => {
    const literal = (src: string): string => {
      const m = src.match(
        /export const UA\s*=\s*\n?\s*'([^']*)'\s*\+\s*\n?\s*'([^']*)'/
      )
      if (!m) throw new Error('UA literal is missing or has an unexpected shape')
      return m[1]! + m[2]!
    }
    const ts = literal(read('shared/userAgent.ts'))
    const mjs = literal(read('scripts/_shared.mjs'))
    expect(ts).toContain('Chrome/124.0.0.0')
    expect(mjs).toBe(ts)
    expect(read('scripts/get-token.mjs')).not.toContain('Mozilla/5.0')
    expect(read('scripts/check-api.mjs')).not.toContain('Mozilla/5.0')
  })

  it('both workflows call the one artifact verifier', () => {
    for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const src = read(f)
      expect(src, f).toContain('node scripts/verify-build.mjs')
      // The 39-line inline artifact check used to be duplicated in both
      // workflows. The tag-only gate is now scripts/verify-release-tag.mjs.
      expect(src, f).not.toContain('build artifact check FAILED')
    }
    expect(read('package.json')).toContain('"verify:build"')
  })

  it('Linux CI still wires CHROMIUM_BIN to a checked Chrome executable', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci).toContain('Enable offline browser interaction tests on Linux')
    expect(ci).toContain('command -v google-chrome')
    // The step must assert the resolved path before exporting it, so a runner
    // image without google-chrome fails instead of disabling the browser tests.
    expect(ci).toContain('[ -z "$chrome" ]')
    expect(ci).toContain('[ ! -f "$chrome" ]')
    expect(ci).toContain('[ ! -x "$chrome" ]')
    expect(ci).toContain('echo "CHROMIUM_BIN=$chrome" >> "$GITHUB_ENV"')
    expect(ci.indexOf('CHROMIUM_BIN=')).toBeLessThan(ci.indexOf('- name: Run tests'))
  })

  it('both workflows use node24 action majors and a current node-version', () => {
    for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const src = read(f)
      expect(src, f).not.toMatch(/actions\/(checkout|setup-node|upload-artifact|download-artifact)@v[0-5]\b/)
      expect(src, f).not.toContain('node-version: 20')
      expect(src, f).toContain('node-version: 22')
    }
    const release = read('.github/workflows/release.yml')
    for (const action of ['actions/checkout@v6', 'actions/setup-node@v6',
      'actions/upload-artifact@v7', 'actions/download-artifact@v8']) {
      expect(release).toContain(action)
    }
  })

  it('packaging has one --publish never entry point', () => {
    const pkg = read('package.json')
    const release = read('.github/workflows/release.yml')
    const wrapper = read('scripts/package-installer.mjs')
    expect(release).toContain('node scripts/package-installer.mjs ${{ matrix.platform }}')
    expect(release).not.toContain('npx --no-install electron-builder')
    expect(wrapper).toContain("args.push('--publish', 'never')")
    for (const name of ['dist', 'dist:windows', 'dist:macos', 'dist:linux']) {
      expect(pkg).toContain(`"${name}": "npm run build && node scripts/package-installer.mjs`)
    }
    expect(release).toContain('node scripts/verify-release-assets.mjs all')
    expect(release).toContain('node scripts/smoke-update-schedule.mjs windows')
    expect(pkg).toContain('"notarize": true')
    expect(pkg).toContain('https://timestamp.digicert.com')
    expect(pkg).not.toContain('http://timestamp.digicert.com')
  })

  it('the launchers and the tooling scripts share the helpers', () => {
    const users = [
      'scripts/start.mjs',
      'scripts/demo.mjs',
      'scripts/copy-worker.mjs',
      'scripts/make-icon.mjs',
      'scripts/get-token.mjs',
      'scripts/check-api.mjs',
      'scripts/signcheck.mjs'
    ]
    for (const f of users) expect(read(f), f).toContain("from './_shared.mjs'")
    expect(read('scripts/signcheck.mjs')).not.toContain("path.resolve('dist')")
  })
})

describe('the trash has a one-press empty action', () => {
  it('asks with the count and keeps what the cloud refused to purge', () => {
    const app = readAppSource(read)
    const view = read('src/components/TrashView.tsx')
    expect(app).toContain('const purgeAllTrashed = async () => {')
    // The count is a placeholder now, so English can put it in its own word
    // order; the question is still asked with the whole list's count.
    expect(app).toContain("title: '清空回收站里的 {n} 条文献？'")
    expect(app).toContain('vars: { n: list.length }')
    expect(app).toContain('gone.add(d.id)')
    // A fixed pane delegate, so the bin can keep its memo boundary on a
    // progress tick instead of receiving a new arrow every render.
    expect(app).toContain('onPurgeAll={panes.onTrashPurgeAll}')
    expect(app).toContain('onTrashPurgeAll: () => void paneLive.current.purgeAllTrashed()')
    expect(view).toContain('onPurgeAll?: () => void')
    expect(view).toContain("t('清空回收站')")
    expect(view).toContain('disabled={!docs.length}')
    expect(read('src/lib/i18n.ts')).toContain("'清空回收站': 'Empty trash'")
  })
})
