import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { translate, translatedKeys } from '../src/lib/i18n'
import { rowMenuFacts } from '../src/lib/rowMenuFacts'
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

const doc = (id: string, localPdf?: string): Doc => ({ id, localPdf } as Doc)

describe('copy file path is one menu item for one paper or a whole selection', () => {
  it('the paths are ordered, one line each, and only for papers with a file', () => {
    const list = [doc('a', 'C:/p/a.pdf'), doc('b'), doc('c', 'C:/p/c.pdf')]
    expect(rowMenuFacts(list).localPdfs.join('\n')).toBe('C:/p/a.pdf\nC:/p/c.pdf')
  })

  it('the count describes what will be copied, not the size of the selection', () => {
    const app = read('src/lib/hooks/useDocumentMenu.ts')
    expect(app).toContain('localPdfs.length > 1')
    expect(app).toContain("translator('复制文件路径（{n} 条）', { n: localPdfs.length })")
    expect(app).toContain('disabled: !localPdfs.length')
    // Build the escaped newline outside toContain: the CRLF guard forbids a
    // literal \n inside a source-string assertion's argument.
    const joinLine = "localPdfs.join('" + '\\n' + "')"
    expect(app).toContain("title: localPdfs.length ? formatFileNames(localPdfs) : translator('这些没有本地 PDF')")
    // The clipboard still gets every path, one line each; only the tooltip
    // became a bounded diagnostic sample.
    expect(app).toContain('() => window.api.copyText(' + joinLine + ')')
  })

  it('the labels and the failure line are translated in both languages', () => {
    const keys = translatedKeys()
    for (const key of [
      '复制文件路径', '复制文件路径（{n} 条）', '这些没有本地 PDF', '复制文件路径失败'
    ]) expect(keys).toContain(key)
    expect(translate('en', '复制文件路径')).toBe('Copy file path')
    expect(translate('en', '复制文件路径（{n} 条）', { n: 3 })).toBe('Copy file paths (3)')
    expect(translate('zh', '复制文件路径')).toBe('复制文件路径')
  })

  it('right-clicking a selected row means the whole selection', () => {
    const app = readAppSource(read)
    expect(app).toContain('if (multi.length > 1 && multiSet.has(id))')
    expect(app).toContain('return selectedDocs')
    // The table, the search-result cards and both hit panes feed one menu.
    expect(app.match(/onContextMenu=\{openRowMenu\}/g)).toHaveLength(4)
    for (const file of [
      'src/components/SearchResults.tsx',
      'src/components/DocTable.tsx',
      'src/components/RefsView.tsx',
      'src/components/FullTextView.tsx'
    ]) expect(read(file)).toContain('onContextMenu')
  })

  it('a hit pane only opens the menu for a paper still in the library', () => {
    const line = 'onContextMenu={d && onContextMenu ? (e) => onContextMenu(d, e) : undefined}'
    expect(read('src/components/RefsView.tsx')).toContain(line)
    expect(read('src/components/FullTextView.tsx')).toContain(line)
  })
})
