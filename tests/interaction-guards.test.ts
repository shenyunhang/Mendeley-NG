import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Source-string guards for the shortcuts that must not cross a focus or
 *  a phase boundary.  The behaviour itself lives in an Electron window, so
 *  these pin the wiring the smoke run cannot reach without a free instance. */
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

describe('text fields keep their own shortcuts', () => {
  it('library undo and citation-copy stop at a claimed target', () => {
    const app = read('src/App.tsx')
    expect(app).toMatch(
      /if \(claimed\) return\s+if \(\(e\.ctrlKey \|\| e\.metaKey\) && e\.key === 'z'/
    )
    expect(app).toContain("e.shiftKey && (e.key === 'C' || e.key === 'c')")
  })

  it('find-in-pdf leaves the window alone when the pane is not mounted', () => {
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain('if (!paneRef.current) return')
    expect(find).toContain('if (!mine && !findOpen) return')
  })

  it('every index-changing command ends the search wait', () => {
    const ft = read('src/lib/hooks/useFullText.ts')
    const bumps = ft.match(/setFtEpoch\(\(e\) => e \+ 1\)/g) ?? []
    expect(bumps.length).toBeGreaterThanOrEqual(4)
  })

  it('the document language follows the in-app language', () => {
    expect(read('src/lib/hooks/useConfig.ts')).toContain(
      "document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'"
    )
  })
})
