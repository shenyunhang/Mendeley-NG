import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { paperEntry } from '../src/lib/openPapers'
import type { Doc } from '../shared/types'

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

const doc = (id: string, localPdf?: string): Doc => ({ id, localPdf })

describe('choosing another reference keeps the pane it was reading', () => {
  it('an explicit tab wins over whether the new paper has a file', () => {
    expect(paperEntry(doc('a', 'a.pdf'), 3, true, 'details').tab).toBe('details')
    expect(paperEntry(doc('b'), null, true, 'pdf').tab).toBe('pdf')
  })

  it('restoring the tab bar still follows the file when no pane is carried over', () => {
    expect(paperEntry(doc('a', 'a.pdf'), null, false).tab).toBe('pdf')
    expect(paperEntry(doc('b'), null, false).tab).toBe('details')
  })

  it('App hands the last pane to the entry it opens', () => {
    const app = read('src/lib/hooks/usePaperTabs.ts')
    expect(app).toContain('paperEntry(d, page, true, rightTabRef.current)')
    expect(app).toContain('rightTabRef.current = rightTab')
  })
})

describe('the selected paper marks its folders in the tree', () => {
  it('the membership travels to the tree as its own prop', () => {
    expect(read('src/components/LibrarySidebar.tsx')).toContain('related={selected?.folder_uuids ?? NO_FOLDER_IDS}')
  })

  it('the tree highlights membership without claiming it filters the list', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("relatedIds.has(f.id) ? ' related' : ''")
    expect(tree).toContain("aria-selected={selected === f.id && !activeSearch}")
  })

  it('the mark is weaker than the selected folder and survives forced colours', () => {
    expect(read('src/styles/tree.css')).toContain('.folder-row.related:not(.sel)')
    expect(read('src/styles/base.css')).toContain('.folder-row.related:not(.sel)')
  })
})
