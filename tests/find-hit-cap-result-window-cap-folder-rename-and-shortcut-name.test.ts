/**
 * Four answers that were still unbounded or dishonest about their bounds.
 *
 * The paper-wide find held every hit, ten panes could grow their window to
 * the whole answer, F2 renaming had no ceiling while its sibling dialogs
 * did, and the machine-readable shortcut list lacked the one key the
 * identifier pane actually handles. Each now has one pure rule and a small
 * number of wiring points; these cases hold the rules value for value and
 * keep the wiring from drifting back.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  MAX_FIND_HITS,
  appendFindHits,
  findCountLine,
  findHitsAtCap
} from '../src/lib/findHitCap'
import {
  RESULT_MAX_SHOWN,
  capShownLimit,
  resultCapLine,
  resultCapReached
} from '../src/lib/resultCap'
import {
  firstPage,
  nextPage,
  remainingCount,
  shownLimit
} from '../src/lib/resultPaging'
import {
  FOLDER_NAME_CAP,
  FOLDER_RENAME_CAP_HINT_ID,
  clipFolderName,
  folderNameAtCap,
  folderNameCapMessage
} from '../src/lib/folderNameCap'
import { SHORTCUT_ACCESSIBLE_KEYS } from '../src/lib/shortcutHelp'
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

const zh = makeTranslator('zh')
const en = makeTranslator('en')

describe('the paper-wide find stops accumulating at one ceiling', () => {
  it('the ceiling is named and the append is a loop, not a spread', () => {
    expect(MAX_FIND_HITS).toBe(2000)
    const target: number[] = []
    expect(appendFindHits(target, [1, 2, 3])).toBe(3)
    expect(target).toEqual([1, 2, 3])
    appendFindHits(target, new Array(MAX_FIND_HITS + 50).fill(9))
    expect(target).toHaveLength(MAX_FIND_HITS)
    expect(appendFindHits(target, [7])).toBe(0)
    // A page answer with a million hits is never spread into the call stack.
    const big = Array.from({ length: MAX_FIND_HITS * 2 }, (_, i) => i)
    const fresh: number[] = []
    expect(appendFindHits(fresh, big)).toBe(MAX_FIND_HITS)
    expect(fresh[0]).toBe(0)
    expect(fresh.at(-1)).toBe(MAX_FIND_HITS - 1)
    expect(big).toHaveLength(MAX_FIND_HITS * 2)
  })

  it('only a capped answer is reported as capped', () => {
    expect(findHitsAtCap(0)).toBe(false)
    expect(findHitsAtCap(MAX_FIND_HITS - 1)).toBe(false)
    expect(findHitsAtCap(MAX_FIND_HITS)).toBe(true)
    expect(findHitsAtCap(NaN)).toBe(false)
    expect(findHitsAtCap(Infinity)).toBe(false)
  })

  it('the count line says the whole answer or the honest prefix', () => {
    expect(findCountLine(zh, 2, 9)).toBe('第 2 个匹配 · 共 9 个')
    expect(findCountLine(en, 2, 9)).toBe('Match 2 of 9')
    const capped = findCountLine(zh, 4, MAX_FIND_HITS)
    expect(capped).toBe('第 4 个匹配 · 只显示前 2000 个')
    expect(findCountLine(en, 4, MAX_FIND_HITS))
      .toBe('Match 4 · showing the first 2000 matches')
    expect(new Set(translatedKeys()).has('第 {at} 个匹配 · 只显示前 {n} 个')).toBe(true)
  })

  it('the walk, the publish beat and finish keep their shapes', () => {
    const find = read('src/lib/hooks/usePdfFind.ts')
    expect(find).toContain("import { appendFindHits } from '../findHitCap'")
    expect(find).toContain('appendFindHits(all, hits)')
    expect(find).not.toContain('all.push(...hits)')
    expect(find).toContain('beat.note(hits.length)')
    expect(find).toContain('if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])')
    expect(find).toContain('s.finish(all)')
    const viewer = read('src/components/PdfViewer.tsx')
    expect(viewer).toContain("import { findCountLine as answerFindCountLine } from '../lib/findHitCap'")
    expect(viewer).toContain('answerFindCountLine(t, findAt + 1, findHits.length)')
    expect(viewer).toContain('const findCountLine = findBusy || findPending')
    expect(viewer).toContain('<span className="find-count" aria-live="off" title={findCountLine}>')
  })
})

describe('ten panes share one hard result ceiling', () => {
  it('the cap is applied after the answer and fails open on a bad ceiling', () => {
    expect(RESULT_MAX_SHOWN).toBe(512)
    expect(capShownLimit(1000, 900)).toBe(512)
    expect(capShownLimit(80, 900)).toBe(80)
    expect(capShownLimit(80, 9)).toBe(9)
    expect(capShownLimit(-5, 900)).toBe(0)
    expect(capShownLimit(NaN, 900)).toBe(0)
    expect(capShownLimit(1000, 900, 0)).toBe(900)
    expect(capShownLimit(1000, 900, NaN)).toBe(900)
  })

  it('a capped window has a real end and no misleading remainder', () => {
    let page = firstPage('the')
    let presses = 0
    while (nextPage(page, 'the', 5000) && presses < 50) {
      page = nextPage(page, 'the', 5000)!
      presses += 1
    }
    expect(shownLimit(page, 'the', 5000)).toBe(RESULT_MAX_SHOWN)
    expect(nextPage(page, 'the', 5000)).toBeNull()
    expect(remainingCount(page, 'the', 5000)).toBe(0)
    expect(remainingCount(firstPage('the'), 'the', 5000)).toBe(RESULT_MAX_SHOWN - 40)
    expect(resultCapReached(5000, RESULT_MAX_SHOWN)).toBe(true)
    expect(resultCapReached(500, 500)).toBe(false)
    expect(resultCapReached(5000, 500, 0)).toBe(false)
    // The folder tree's own first window is still 256 rows.
    const key = 'folders'
    expect(shownLimit(firstPage(key, 256), key, 1000, 256)).toBe(256)
    expect(nextPage(firstPage(key, 256), key, 1000, 256)?.limit).toBe(512)
  })

  it('the ceiling sentence is one dictionary key in both languages', () => {
    expect(resultCapLine(zh)).toBe('一次最多显示 512 条，收窄条件能看得更全')
    expect(resultCapLine(en))
      .toBe('Showing up to 512 entries at once; narrow the search to see more')
    expect(new Set(translatedKeys()).has('一次最多显示 {n} 条，收窄条件能看得更全')).toBe(true)
  })

  it('the paging rule uses the cap in all three answers', () => {
    const src = read('src/lib/resultPaging.ts')
    expect(src).toContain("import { RESULT_MAX_SHOWN, capShownLimit } from './resultCap'")
    expect(src).toContain('return capShownLimit(limit, total)')
    expect(src).toContain('if (shown >= total || shown >= RESULT_MAX_SHOWN) return null')
    expect(src).toContain('Math.min(total, shown + size, RESULT_MAX_SHOWN)')
    expect(src).toContain('Math.min(total, RESULT_MAX_SHOWN) - shownLimit(page, key, total, size)')
  })

  it('all ten paging sites render the same hint without touching their buttons', () => {
    const sites: [string, string, string][] = [
      ['src/components/FullTextView.tsx', 'groups.length', 'setPage(more)'],
      ['src/components/RefsView.tsx', 'groups.length', 'setPage(more)'],
      ['src/components/NotesView.tsx', 'groups.length', 'setPage(more)'],
      ['src/components/TrashView.tsx', 'rows.length', 'setPage(more)'],
      ['src/components/DupesView.tsx', 'listedGroups.length', 'setPage(more)'],
      ['src/components/AddByIdView.tsx', 'found.length', 'setPage(more)'],
      ['src/components/ImportView.tsx', 'entries.length', 'setPage(more)'],
      ['src/components/FolderTree.tsx', 'rows.length', 'setPage(more)'],
      ['src/components/PdfViewer.tsx', 'sideCount', 'setSidePage(more)']
    ]
    for (const [file, total, click] of sites) {
      const src = read(file)
      expect(src, file).toContain("import ResultCapHint from './ResultCapHint'")
      expect(src, file).toContain(`<ResultCapHint total={${total}} shown={limit} t={`)
      expect(src, file).toContain('className="ft-more-pager"')
      expect(src, file).toContain(`onClick={() => ${click}}`)
    }
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('<ResultCapHint total={visibleSaved.length} shown={savedLimit} t={t} />')
    expect((tree.match(/className="ft-more-pager"/g) ?? [])).toHaveLength(2)
    const hint = read('src/components/ResultCapHint.tsx')
    expect(hint).toContain('resultCapReached(total, shown)')
    expect(hint).toContain('resultCapLine(t)')
    expect(hint).toContain('<span className="cap-hint ft-cap-hint" role="status">')
    expect(read('src/styles/overlays.css')).toContain('.ft-cap-hint {')
  })
})

describe('F2 renaming knows the ceiling its sibling dialogs use', () => {
  it('the cap, the clip and the at-cap answer agree', () => {
    expect(FOLDER_NAME_CAP).toBe(500)
    expect(FOLDER_RENAME_CAP_HINT_ID).toBe('folder-rename-cap-hint')
    expect(clipFolderName('x'.repeat(600)).text).toHaveLength(500)
    expect(clipFolderName('x'.repeat(600)).clipped).toBe(true)
    expect(clipFolderName('Reading').clipped).toBe(false)
    expect(clipFolderName(42)).toEqual({ text: '', clipped: false })
    expect(folderNameAtCap('x'.repeat(499))).toBe(false)
    expect(folderNameAtCap('x'.repeat(500))).toBe(true)
    expect(folderNameCapMessage(en)).toBe('Folder name is limited to 500 characters; the rest was left out')
    expect(en('文件夹名')).toBe('Folder name')
  })

  it('the inline box stops the value and announces the ceiling', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain("from '../lib/folderNameCap'")
    expect(tree).toContain('const renameAtCap = folderNameAtCap(draft)')
    expect(tree).toContain('maxLength={FOLDER_NAME_CAP}')
    expect(tree).toContain('aria-describedby={renameAtCap ? FOLDER_RENAME_CAP_HINT_ID : undefined}')
    expect(tree).toContain('setDraft(clipFolderName(e.target.value).text)')
    expect(tree).toContain('id={FOLDER_RENAME_CAP_HINT_ID} className="cap-hint sr-only" aria-live="off"')
    expect(tree).toContain('<span className="sr-only">{renameCapMessage}</span>')
    expect(tree).toContain('aria-label={rowLabels.renameLabel}')
    expect(tree).toContain('const capMessage =')
  })
})

describe('the machine-readable shortcut list owns the identifier key', () => {
  it('the key names the row in the human-readable sheet', () => {
    expect(SHORTCUT_ACCESSIBLE_KEYS.runIdentifier).toBe('Control+Enter')
    expect(SHORTCUT_ACCESSIBLE_KEYS.find).toBe('Control+F')
    expect(read('src/lib/shortcutHelp.ts')).toContain("['Ctrl / ⌘ + Enter', '在按标识符添加里查询']")
    const byId = read('src/components/AddByIdView.tsx')
    expect(byId).toContain("import { SHORTCUT_ACCESSIBLE_KEYS } from '../lib/shortcutHelp'")
    expect(byId).toContain('aria-keyshortcuts={SHORTCUT_ACCESSIBLE_KEYS.runIdentifier}')
    expect(byId).toContain("title={t('也可以按 Ctrl/⌘+Enter 查询')}")
    expect(byId).toContain('if (!(e.ctrlKey || e.metaKey) || e.key !== \'Enter\' || e.repeat) return')
  })
})

describe('the pure modules are whitelisted and the conventions are recorded', () => {
  it('three new rules and one component are in the tree', () => {
    const whitelist = read('tsconfig.node.json')
    for (const file of [
      'src/lib/findHitCap.ts',
      'src/lib/resultCap.ts',
      'src/lib/folderNameCap.ts'
    ]) expect(whitelist).toContain('"' + file + '"')
    const handoff = read('HANDOFF.md')
    for (const phrase of [
      'MAX_FIND_HITS',
      'RESULT_MAX_SHOWN',
      'ResultCapHint',
      'FOLDER_NAME_CAP',
      'runIdentifier'
    ]) expect(handoff).toContain(phrase)
    expect(handoff).toContain('~~「显示更多」加硬上限~~ 已落地')
    expect(handoff).toContain('~~篇内查找命中数组封顶~~ 已落地')
  })

  it('the real-machine smoke checks both ceilings as pure answers', () => {
    const smoke = read('electron/main/smoke.ts')
    expect(smoke).toContain("from '../../src/lib/findHitCap'")
    expect(smoke).toContain("from '../../src/lib/resultCap'")
    expect(smoke).toContain("from '../../src/lib/resultPaging'")
    expect(smoke).toContain('a dense find holds the first ceiling hits and no more')
    expect(smoke).toContain('a wide answer window ends at the shared ceiling with an honest remainder')
  })
})
