/**
 * A shortcut list that matches the handlers, a restored root font size that
 * cannot wreck the window, the shortest first action on an empty library,
 * and cold-start paths that warm their own large reads.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { SHORTCUTS, shortcutRows } from '../src/lib/shortcutHelp'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, restoredFontSize } from '../shared/fontSize'
import { safeConfigPatch } from '../shared/pathPolicy'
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
const keys = new Set(translatedKeys())

describe('the shortcut list is findable and honest', () => {
  it('every label is a dictionary key', () => {
    for (const [, label] of SHORTCUTS) expect(keys.has(label), label).toBe(true)
    expect(keys.has('双击一条文献')).toBe(true)
  })

  it('names the keys the window really answers, including reading mode', () => {
    const column = SHORTCUTS.map(([key]) => key)
    expect(column).toContain('Ctrl / ⌘ + F')
    expect(column).toContain('Delete')
    expect(column).toContain('F3 / Shift + F3')
    expect(column).toContain('PageUp / PageDown / Space')
    expect(SHORTCUTS.find(([key]) => key === 'Ctrl / ⌘ + F')?.[1])
      .toBe('聚焦搜索框；阅读时在 PDF 里查找')
    expect(read('src/lib/compositionKey.ts')).toContain("e.key === 'F3'")
    expect(read('src/lib/hooks/usePdfFind.ts')).toContain('findWalkDelta({')
    expect(read('src/lib/hooks/useWindowShortcuts.ts')).toContain("e.key === 'Delete'")
  })

  it('translates the gesture row but leaves hardware notation alone', () => {
    const en = shortcutRows(makeTranslator('en'))
    expect(en[0]).toEqual(['Ctrl / ⌘ + F', 'Focus the search box; find in the PDF while reading'])
    expect(en[en.length - 1]).toEqual(['Double-click a paper', 'Open the reading view'])
    expect(shortcutRows(makeTranslator('zh'))[en.length - 1])
      .toEqual(['双击一条文献', '打开阅读视图'])
  })

  it('the settings sheet uses the shared list', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain("from '../lib/shortcutHelp'")
    expect(settings).toContain('const shortcuts = useMemo(() => shortcutRows(t), [t])')
  })
})

describe('a broken config cannot paint an unreadable window', () => {
  it('clamps finite numbers and falls back for anything else', () => {
    expect(MIN_FONT_SIZE).toBe(11)
    expect(MAX_FONT_SIZE).toBe(24)
    for (const raw of [0, -20, 1, 500, NaN, Infinity, '15', null, undefined]) {
      const v = restoredFontSize(raw)
      expect(v).toBeGreaterThanOrEqual(MIN_FONT_SIZE)
      expect(v).toBeLessThanOrEqual(MAX_FONT_SIZE)
    }
    expect(restoredFontSize(15)).toBe(15)
    expect(restoredFontSize(500)).toBe(24)
    expect(restoredFontSize(-20)).toBe(11)
    expect(restoredFontSize(NaN)).toBe(15)
  })

  it('the write policy refuses out-of-range values too', () => {
    expect(safeConfigPatch({ fontSize: 16 })).toEqual({ fontSize: 16 })
    expect(safeConfigPatch({ fontSize: 500 })).toEqual({})
    expect(safeConfigPatch({ fontSize: -1 })).toEqual({})
    expect(safeConfigPatch({ fontSize: NaN })).toEqual({})
  })

  it('the hook restores through the same rule, and the tokens follow the root size', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain('restoredFontSize(c.fontSize)')
    expect(hook).toContain('fontRef.current = restored')
    const panel = read('src/components/DetailsPanel.tsx')
    // The quiet label took its small size from the shared token class, so a
    // font preference reaches it without a second inline copy of the token.
    expect(panel).toContain('className="dim-text small"')
    expect(read('src/styles/base.css')).toContain('font-size: var(--fs-sm);')
    expect(panel).toContain("className={'meta-note ' + msg.kind}")
    expect(read('src/styles/details.css')).toContain('font-size: var(--fs-md);')
    expect(panel).not.toContain('fontSize: 11')
  })
})

describe('the shortest first action and cold-start work', () => {
  it('offers add-by-identifier on the empty library', () => {
    const app = read('src/lib/hooks/useCatalog.tsx')
    expect(app).toContain("onClick={() => setView({ kind: 'add' })}")
    expect(app).toContain("translator('按标识符添加…')")
    expect(keys.has('没有 PDF 也能先建阅读清单：贴一个 DOI 或 arXiv id 就行。')).toBe(true)
  })

  it('stores a language-neutral title for an untitled entry', () => {
    // import.ts carries DOMParser and is deliberately outside the node
    // project whitelist, so this is a source guard rather than an import.
    const src = read('src/lib/import.ts')
    expect(src).toContain("title: e.title ?? '(Untitled)'")
    expect(src).not.toContain('(未命名)')
    expect(keys.has('(无标题)')).toBe(true)
  })

  it('no interface sentence still contains an internal field name', () => {
    expect(read('src/lib/hooks/usePdfAnnotations.ts')).not.toContain('云端无 filehash')
    expect(keys.has('云端 {n} 条 · 云端没认出这个文件，本地高亮暂未上传')).toBe(true)
  })

  it('the three full-text commands warm the offset table off the main thread', () => {
    expect(read('electron/main/fulltext.ts')).toContain('export function warmFullTextMeta()')
    const files = read('electron/main/ipc/files.ts')
    expect(files).toContain('warmFullTextMeta')
    expect((files.match(/await warmFullTextMeta\(\)/g) ?? [])).toHaveLength(3)
    expect(files).toContain("ipcMain.handle('ft:build', async (_e, rebuild?: boolean) => {")
    expect(files).toContain("ipcMain.handle('ft:cancel', async () => {")
    expect(files).toContain("ipcMain.handle('ft:clear', async () => {")
    expect(files).toContain("ipcMain.handle('ft:status', async () => ftStatusAnswerAsync())")
  })

  it('the start-up annotation pass pushes one paper on a bounded pool', () => {
    const marks = read('electron/main/ipc/marks.ts')
    const block = marks.slice(marks.indexOf("ipcMain.handle('annotations:syncAtStart'"))
    expect(block).toContain('parallelInOrder<')
    expect(block).toContain('PUSH_CONCURRENCY, async (item) =>')
    expect(block).toContain('const still = findAnnotation(item.id)')
    expect(block).toContain('const pushedNow = pushed.filter(')
    expect(block).toContain('queueAnnotationsTransform((fresh) => markPushedMany(fresh, pushedNow), docId)')
    // Two for the start-up pass, one for the reader's scoped edit channel
    // and one for the manual sync's scoped intent below the block's start.
    expect((block.match(/queueAnnotationsTransform\(/g) ?? [])).toHaveLength(4)
    expect(block).toContain('}, edit.docId)')
    expect(block).not.toContain('for (const item of candidates)')
  })

  it('the new pure modules are in the node project whitelist', () => {
    const ts = read('tsconfig.node.json')
    for (const f of [
      'src/lib/ipcTimeout.ts',
      'src/lib/stoppableBatch.ts',
      'src/lib/shortcutHelp.ts',
      'src/lib/ignoredGroups.ts',
      'src/lib/annotationSyncSkips.ts'
    ]) {
      expect(ts).toContain(f)
    }
  })
})
