/**
 * The surfaces this pass closed.
 *
 * - `docsById` and `filteredIndex` handed every pane a new Map whenever the
 *   input array changed identity, even when the answer had not changed.
 *   `onRowSelect` rebuilt with every filter answer for the same reason.
 * - The two terminal "no indexable PDF" states told the reader to go to
 *   settings and offered no button and no live announcement.
 * - The update status row put the main process's raw exception into
 *   `aria-describedby`, so a screen reader read untranslated diagnostics.
 * - The annotation hit rectangle was the last touch control whose size came
 *   from the printed page, often under 12px tall.
 *
 * The index cache and the update detail rule are pure. The rest are
 * source-level guards for wiring, CSS, the dictionary, the tsconfig
 * whitelist and the handoff.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  createDocumentIndexCache,
  docsByIdReference,
  rowNumbersReference,
  sameAnswerMap
} from '../src/lib/documentIndexes'
import { translatedKeys, translate } from '../src/lib/i18n'
import { updateDetailKey, updateLine } from '../src/lib/updateText'
import type { UpdateState } from '../shared/types'

const ROOT = (() => {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
})()
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

interface Row { id: string; title?: string }
const row = (id: string, title = id): Row => ({ id, title })

describe('the two index answers are a cache, not a fresh derivation', () => {
  it('the reference walks are the old memo bodies', () => {
    const rows = [row('a'), row('b'), row('a', 'later'), row('c')]
    expect(docsByIdReference(rows)).toEqual(new Map(rows.map((d) => [d.id, d])))
    expect(rowNumbersReference(rows)).toEqual(new Map(rows.map((d, i) => [d.id, i])))
    expect(docsByIdReference(rows).get('a')).toBe(rows[2])
    expect(rowNumbersReference(rows).get('a')).toBe(2)
    expect(docsByIdReference([]).size).toBe(0)
    expect(rowNumbersReference([]).size).toBe(0)
  })

  it('the same answer map keeps insertion order and values', () => {
    const a = new Map<string, number>([['a', 1], ['b', 2]])
    expect(sameAnswerMap(a, a)).toBe(true)
    expect(sameAnswerMap(a, new Map([['a', 1], ['b', 2]]))).toBe(true)
    expect(sameAnswerMap(a, new Map([['b', 2], ['a', 1]]))).toBe(false)
    expect(sameAnswerMap(a, new Map([['a', 1], ['b', 3]]))).toBe(false)
    expect(sameAnswerMap(a, new Map([['a', 1]]))).toBe(false)
  })

  it('a new array with the same rows hands back the same id map', () => {
    const cache = createDocumentIndexCache()
    const rows = [row('a'), row('b'), row('c')]
    const first = cache.docsById(rows)
    expect(first).toEqual(docsByIdReference(rows))
    expect(cache.docsById(rows)).toBe(first)
    expect(cache.docsById([...rows])).toBe(first)
    expect(cache.docsById(rows.slice().reverse()).get('b')).toBe(rows[1])
  })

  it('a replaced row builds a fresh answer instead of a stale Doc', () => {
    const cache = createDocumentIndexCache()
    const rows = [row('a'), row('b'), row('c')]
    const first = cache.docsById(rows)
    const changed = [rows[0]!, row('b', 'edited'), rows[2]!]
    const next = cache.docsById(changed)
    expect(next).not.toBe(first)
    expect(next.get('b')).toBe(changed[1])
    expect(next).toEqual(docsByIdReference(changed))
    expect(cache.docsById([...changed])).toBe(next)
  })

  it('row numbers survive a copied list but not a reordered one', () => {
    const cache = createDocumentIndexCache()
    const rows = [row('a'), row('b'), row('c')]
    const first = cache.rowNumbers(rows)
    expect(cache.rowNumbers([...rows])).toBe(first)
    const reordered = [rows[1]!, rows[0]!, rows[2]!]
    expect(cache.rowNumbers(reordered)).toEqual(rowNumbersReference(reordered))
    expect(cache.rowNumbers(reordered)).not.toBe(first)
    expect(cache.rowNumbers([...reordered])).toBe(cache.rowNumbers([...reordered]))
  })

  it('the two answers keep their own baselines', () => {
    const cache = createDocumentIndexCache()
    const rows = [row('a'), row('b')]
    const byId = cache.docsById(rows)
    const numbers = cache.rowNumbers(rows)
    expect(byId).not.toBe(numbers)
    expect(cache.docsById([...rows])).toBe(byId)
    expect(cache.rowNumbers([...rows])).toBe(numbers)
  })

  it('the old model threw away an identical map on every new array', () => {
    const rows = [row('a'), row('b')]
    const cache = createDocumentIndexCache()
    cache.docsById(rows)
    expect(docsByIdReference([...rows])).not.toBe(docsByIdReference([...rows]))
    expect(cache.docsById([...rows])).toBe(cache.docsById([...rows]))
  })
})

describe('the update row speaks the interface language', () => {
  it('a raw updater exception never becomes a description', () => {
    const error: UpdateState = { phase: 'error', message: 'getaddrinfo ENOTFOUND update.example' }
    expect(updateDetailKey(error)).toBeNull()
    expect(updateLine(error, '0.1.146')?.key).toBe('更新失败：连不上网络，请检查连接后重试。')
    expect(updateDetailKey({ phase: 'error' })).toBeNull()
    expect(updateDetailKey(null)).toBeNull()
  })

  it('the unsupported phase gets one dictionary sentence', () => {
    const key = updateDetailKey({ phase: 'unsupported', message: '演示模式不支持更新' })
    expect(key).toBe('自动更新只在打包安装后的版本可用，开发模式与演示模式不支持。')
    expect(new Set(translatedKeys()).has(key!)).toBe(true)
    expect(translate('en', key!)).toBe(
      'Automatic updates are available in installed builds only, not in development or demo mode.'
    )
    expect(translate('zh', key!)).toBe(key)
  })

  it('the status row wires the spoken line separately from the tooltip', () => {
    const bar = read('src/components/StatusBar.tsx')
    expect(bar).toContain('import { updateDetailKey, updateLine, updateSpokenLine }')
    expect(bar).toContain('syncSpokenLine(status)')
    expect(bar).toContain('const updateDetail = useMemo(() => (detail ? updateDetailKey(upd) : null), [detail, upd])')
    expect(bar).toContain('const updateSpoken = updateDetail ? t(updateDetail) : null')
    expect(bar).toContain("aria-describedby={updateSpoken ? 'status-update-detail' : undefined}")
    expect(bar).toContain('{updateSpoken && <span className="sr-only" id="status-update-detail">{updateSpoken}</span>}')
    expect(bar).toContain('title={detail ?? undefined}')
  })
})

describe('the empty exits, the stable delegate and the coarse answer area', () => {
  it('both terminal index empty states are live regions with a press', () => {
    for (const file of ['src/components/FullTextView.tsx', 'src/components/RefsView.tsx']) {
      const view = read(file)
      expect(view).toContain('<div className="empty" role="status">')
      expect(view).toContain('<button className="ft-empty-action" onClick={onOpenSettings}>')
      expect(view).toContain("t('打开设置')")
    }
    expect(new Set(translatedKeys()).has('打开设置')).toBe(true)
    expect(readAppSource(read)).toContain('onOpenSettings={toggleSettings}')
    expect(read('src/components/RefsView.tsx')).toContain('onOpenSettings: () => void')
  })

  it('the row delegate reads the live list instead of depending on it', () => {
    const app = read('src/lib/hooks/useRowNavigation.ts')
    expect(app).toContain('const rows = filteredRef.current')
    expect(app).toContain('anchor < rows.length')
    expect(app).toContain('setMulti(rows.slice(a, b + 1).map((x) => x.id))')
    expect(app).toContain('}, [openPaper])')
    expect(app).toContain('const onRowSelect = useCallback((')
  })

  it('the app hands both indexes to the pure cache', () => {
    const app = readAppSource(read)
    expect(app).toContain("import { createDocumentIndexCache } from '../documentIndexes'")
    expect(app).toContain('const documentIndexes = useMemo(() => createDocumentIndexCache(), [])')
    expect(app).toContain('const docsById = useMemo(() => documentIndexes.docsById(docs), [docs, documentIndexes])')
    expect(app).toContain('() => documentIndexes.rowNumbers(filtered)')
    expect(app).toContain('const docsByIdRef = useRef(docsById)')
    expect((app.match(/docById=\{docsById\}/g) ?? []).length).toBe(3)
    expect((app.match(/indexById=\{filteredIndex\}/g) ?? []).length).toBe(2)
    expect(read('tsconfig.node.json')).toContain('"src/lib/documentIndexes.ts"')
  })

  it('the twenty-seventh coarse pass grows only the answer area', () => {
    const css = read('src/styles/first-run.css')
    const block = css.slice(css.indexOf('@media (pointer: coarse)'))
    expect(block).toContain('.cite-hot::after')
    expect(block).toContain('.ann-hit::after')
    expect(block).toContain('inset: -16px -8px')
    expect(block.indexOf('.ann-hit::after')).toBeGreaterThan(block.indexOf('.ft-empty-action'))
    expect(read('src/components/PdfViewer.tsx')).toContain('className="ann-hit"')
    expect(read('src/components/PdfViewer.tsx')).toContain('role="button"')
  })

  it('the four window commands share the local ceiling', () => {
    const title = read('src/components/TitleBar.tsx')
    expect(title).toContain('import { localAckAnswer }')
    expect(title).toContain('void localAckAnswer(run()).catch((e: unknown) =>')
    expect((title.match(/windowCommand\(/g) ?? []).length).toBe(5)
    expect(read('HANDOFF.md')).toContain('窗口控制命令也有一道本地上限')
  })

  it('the handoff records these conventions', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('两份 id 答案也交回同一个 Map 引用')
    expect(handoff).toContain('两处「没有可索引的 PDF」终态有出口且会播报')
    expect(handoff).toContain('更新行不再把原始异常读给屏幕阅读器')
    expect(handoff).toContain('第二十七批 coarse 触控')
  })
})
