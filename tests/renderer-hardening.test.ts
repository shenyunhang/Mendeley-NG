/**
 * Source-level guards for the seventh product review pass. The rules they
 * protect are small but easy to undo: one render-time traversal that can
 * freeze the window, two result lists that can put thousands of nodes in one
 * commit, three async controllers that outlive their component, and a handful
 * of press targets and feedback lines that used to fail silently.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('a malformed folder tree cannot freeze the window', () => {
  it('the render traversal has the same cycle guard as the tree builder', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('const seen = new Set<string>()')
    expect(tree).toContain('if (seen.has(f.id)) return')
    expect(tree).toContain('seen.add(f.id)')
    expect(tree).toContain('visit(c, depth + 1)')
    expect(read('src/lib/tree.ts')).toContain('// cycle guard: a bad parent_id must not hang the UI')
  })
})

describe('both hit lists draw a window, and the expander is a real press', () => {
  it('the references panel reuses the full-text window rule', () => {
    const refs = read('src/components/RefsView.tsx')
    expect(refs).toContain("from '../lib/resultPaging'")
    expect(refs).toContain('groups.slice(0, limit)')
    expect(refs).toContain('shownLimit(page, key, groups.length)')
    expect(refs).toContain('labels.morePapers(remainingCount(page, key, groups.length))')
    expect(refs).toContain('setPage(more)')
    expect(refs).not.toContain('groups.map(')
  })

  it('the remaining-hits affordance is a button in both panels', () => {
    for (const file of ['src/components/RefsView.tsx', 'src/components/FullTextView.tsx']) {
      const src = read(file)
      expect(src, file).toContain('className="ft-more"')
      expect(src, file).toContain('aria-expanded={isOpen}')
      expect(src, file).not.toMatch(/<div className="ft-more">/)
    }
    expect(read('src/styles/overlays.css')).toContain('.ft-more:hover:not(:disabled)')
  })

  it('both panels use the shared pane-head press and count styles', () => {
    for (const file of ['src/components/RefsView.tsx', 'src/components/FullTextView.tsx',
      'src/components/ImportView.tsx']) {
      const src = read(file)
      expect(src, file).toContain('className="pane-head-btn"')
      expect(src, file).not.toContain("padding: '2px 6px'")
    }
  })
})

describe('async work is invalidated when its component goes away', () => {
  it('the continuous painter and the lazy page reads have unmount cleanups', () => {
    const continuous = read('src/lib/hooks/useContinuousPages.ts')
    expect(continuous).toContain('useEffect(() => () => forgetPaints(), [])')
    const lazy = read('src/lib/hooks/useLazyPdfPages.ts')
    expect(lazy).toContain('useEffect(() => () => lazy.current?.invalidate(), [])')
  })

  it('the full-text hook hands out one stable empty list', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    expect(hook).toContain('const NO_HITS: FtHit[] = []')
    expect(hook).toContain('matching ?? NO_HITS')
    expect(hook).not.toContain('matching ?? []')
  })
})

describe('presses answer honestly', () => {
  it('a column drop reads the last target instead of a stale effect closure', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('const dropAtRef = useRef<number | null>(null)')
    expect(table).toContain('const at = dropAtRef.current')
    expect(table).toContain('}, [moving, moveKey, onColMove])')
    expect(table).not.toContain('}, [moving, moveKey])')
  })

  it('a partly failed field revert only puts back what the cloud accepted', () => {
    const app = readAppSource(read)
    const start = app.indexOf('const revertFields =')
    const block = app.slice(start, start + 1800)
    expect(start).toBeGreaterThan(0)
    expect(block).toContain('restored[k] = v')
    expect(block).toContain('{ ...d, ...restored }')
    expect(block).toContain('friendlyError(failure')
    expect(block).not.toContain('{ ...d, ...prev }')
  })

  it('the setup guide does not claim a copy that failed', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain('window.api.copyText(OAUTH_REDIRECT)')
    expect(guide).toContain('runBoundAcknowledgedAction(')
    expect(guide).toContain('.then((ok) => {')
    expect(guide).toContain('if (aliveRef.current && ok) setCopied(true)')
    expect(guide).toContain("'复制失败', t,")
    expect(guide).not.toMatch(/void window\.api\.copyText\(OAUTH_REDIRECT\)\s*\n\s*setCopied\(true\)/)
  })

  it('the page budget field follows a late config read and a language change', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('const [pagesDirty, setPagesDirty] = useState(false)')
    expect(settings).toContain("formatFullTextPageBudget(ftPages, t('全部'))")
    expect(settings).toContain('[ftPages, t, pagesDirty]')
    expect(settings).toContain('setPagesDirty(false)')
    expect(settings).toContain('setPagesDirty(true)')
  })

  it('the import-token picker and the undo press cannot be fired twice into silence', () => {
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain('const [importingToken, setImportingToken] = useState(false)')
    expect(viewer).toContain('disabled={importingToken}')
    expect(viewer).toContain('setImportingToken(false)')
    expect(viewer).toContain('undoHighlight(justMade)')
    expect(viewer).toContain('ignoreFailure(FAILURE.annotationEditTail, e)')
  })

  it('the ask dialog input has an accessible name', () => {
    expect(read('src/components/AskDialog.tsx')).toContain('aria-label={t(title)}')
  })
})

describe('small presses and radii stay on the shared scale', () => {
  it('one shared mini button replaced the 1px inline paddings', () => {
    expect(read('src/styles/base.css')).toContain('button.mini-btn {')
    expect(read('src/styles/base.css')).toContain('min-height: 26px')
    for (const file of ['src/components/DetailsPanel.tsx', 'src/components/PdfViewer.tsx']) {
      expect(read(file), file).not.toContain("padding: '1px")
    }
    expect(read('src/components/DetailsPanel.tsx')).toContain('className="mini-btn"')
    expect(read('src/components/PdfViewer.tsx')).toContain('className="mini-btn"')
  })

  it('no stylesheet hard-codes a pixel radius outside the token scale', () => {
    expect(read('src/styles/first-run.css')).toContain('border-radius: 0 var(--radius) var(--radius) 0;')
    expect(read('src/styles/first-run.css')).not.toContain('border-radius: 0 4px 4px 0;')
  })
})
