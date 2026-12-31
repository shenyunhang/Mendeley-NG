/**
 * The reader's per-page answers get a named window, the row menu keeps its
 * whole title in the tooltip, and the last two input ceilings are described
 * by the fields they limit.
 *
 * Pure rules plus source-string wiring guards, the same shape as the other
 * renderer hardening cases: no Electron, no DOM, no pdf.js.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  LAZY_PAGE_VALUE_SPAN,
  lazyPageWindow,
  pruneLazyPageValues,
  setLazyPageValue
} from '../src/lib/lazyPageValues'
import { FOLDER_PRESS_EPOCH_KEYS, createFolderPressEpoch } from '../src/lib/folderAnswer'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

function rootUp(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}
const read = (p: string): string =>
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

describe('the lazy page window has a named span', () => {
  it('is centred on the visible page and spans both directions', () => {
    expect(LAZY_PAGE_VALUE_SPAN).toBe(24)
    expect(lazyPageWindow(1)).toEqual({ lo: -23, hi: 25 })
    expect(lazyPageWindow(100)).toEqual({ lo: 76, hi: 124 })
    expect(lazyPageWindow(300, 3)).toEqual({ lo: 297, hi: 303 })
  })

  it('a broken ceiling or page falls back to the named span', () => {
    expect(lazyPageWindow(10, 0)).toEqual(lazyPageWindow(10, LAZY_PAGE_VALUE_SPAN))
    expect(lazyPageWindow(10, Number.NaN)).toEqual(lazyPageWindow(10, LAZY_PAGE_VALUE_SPAN))
    expect(lazyPageWindow(10, Number.POSITIVE_INFINITY)).toEqual(lazyPageWindow(10, LAZY_PAGE_VALUE_SPAN))
    expect(lazyPageWindow(0)).toEqual({ lo: -23, hi: 25 })
    expect(lazyPageWindow(Number.NaN)).toEqual({ lo: -23, hi: 25 })
    expect(lazyPageWindow(7.9, 2.9)).toEqual({ lo: 5, hi: 9 })
  })
})

describe('publishing a batch only keeps the window', () => {
  it('drops pages that fell outside and overlays the ones inside', () => {
    const one = ['one']
    const prev: Record<number, string[]> = { 1: one, 2: [], 200: [] }
    const batch: Record<number, string[]> = { 2: ['two'], 3: [] }
    const next = pruneLazyPageValues(prev, batch, 2, 1)
    expect(next).toEqual({ 1: one, 2: ['two'], 3: [] })
    expect(next[1]).toBe(one)
    expect(prev[2]).toEqual([])
    expect(prev[200]).toEqual([])
  })

  it('returns the same object when nothing changed, including a far-away batch', () => {
    const prev: Record<number, string[]> = { 1: [], 2: [] }
    expect(pruneLazyPageValues(prev, {}, 2, 4)).toBe(prev)
    expect(pruneLazyPageValues(prev, { 900: ['x'] }, 2, 4)).toBe(prev)
    const same = prev[2]
    expect(pruneLazyPageValues(prev, { 2: same }, 2, 4)).toBe(prev)
  })

  it('an answer outside the window is not made permanent state', () => {
    const prev: Record<number, string[]> = {}
    const next = pruneLazyPageValues(prev, { 400: ['x'], 401: [] }, 3, 2)
    expect(next).toBe(prev)
  })

  it('setLazyPageValue is the same rule with one entry', () => {
    const prev: Record<number, string[]> = { 10: ['kept'], 90: ['gone'] }
    const value = ['fresh']
    expect(setLazyPageValue(prev, 11, value, 10, 2)).toEqual(
      pruneLazyPageValues(prev, { 11: value }, 10, 2)
    )
    expect(setLazyPageValue(prev, 11, value, 10, 2)[11]).toBe(value)
  })

  it('a whole continuous walk never grows state past the window', () => {
    let values: Record<number, string[]> = {}
    let peak = 0
    const focus = 8
    for (let start = 1; start <= 500; start += 8) {
      const batch: Record<number, string[]> = {}
      for (let n = start; n < start + 8; n++) batch[n] = [`p${n}`]
      values = pruneLazyPageValues(values, batch, focus, LAZY_PAGE_VALUE_SPAN)
      peak = Math.max(peak, Object.keys(values).length)
    }
    expect(peak).toBeLessThanOrEqual(2 * LAZY_PAGE_VALUE_SPAN + 1)
    expect(values[8]).toEqual(['p8'])
    expect(values[32]).toEqual(['p32'])
    expect(values[100]).toBeUndefined()
  })

  it('moving the window keeps only the pages around the new focus', () => {
    let values: Record<number, string[]> = { 1: [], 2: [], 3: [] }
    values = pruneLazyPageValues(values, { 30: [] }, 30, 2)
    expect(Object.keys(values).sort((a, b) => Number(a) - Number(b))).toEqual(['30'])
    expect(values[1]).toBeUndefined()
    expect(values[30]).toEqual([])
  })
})

describe('the folder press epoch has a named budget', () => {
  it('exposes a positive integer ceiling', () => {
    expect(FOLDER_PRESS_EPOCH_KEYS).toBe(256)
  })

  it('keeps only the latest press on one pair current', () => {
    const epoch = createFolderPressEpoch()
    const first = epoch.claim('d1', 'f1')
    const other = epoch.claim('d2', 'f1')
    const second = epoch.claim('d1', 'f1')
    expect(epoch.isCurrent('d1', 'f1', first)).toBe(false)
    expect(epoch.isCurrent('d1', 'f1', second)).toBe(true)
    expect(epoch.isCurrent('d2', 'f1', other)).toBe(true)
    expect(epoch.isCurrent('d3', 'f1', second)).toBe(false)
  })

  it('evicts the least recently claimed pair and rejects its late answer', () => {
    const epoch = createFolderPressEpoch(2)
    const oldest = epoch.claim('d1', 'f1')
    const second = epoch.claim('d2', 'f1')
    epoch.claim('d3', 'f1')
    expect(epoch.isCurrent('d1', 'f1', oldest)).toBe(false)
    expect(epoch.isCurrent('d2', 'f1', second)).toBe(true)
    const again = epoch.claim('d2', 'f1')
    expect(epoch.isCurrent('d2', 'f1', second)).toBe(false)
    expect(epoch.isCurrent('d2', 'f1', again)).toBe(true)
  })

  it('re-claiming a pair moves it to the end of the eviction order', () => {
    const epoch = createFolderPressEpoch(2)
    epoch.claim('d1', 'f1')
    epoch.claim('d2', 'f1')
    const again = epoch.claim('d1', 'f1')
    epoch.claim('d3', 'f1')
    expect(epoch.isCurrent('d1', 'f1', again)).toBe(true)
  })

  it('a bad ceiling fails open rather than forgetting every claim', () => {
    const epoch = createFolderPressEpoch(0)
    const at = epoch.claim('d1', 'f1')
    expect(epoch.isCurrent('d1', 'f1', at)).toBe(true)
  })
})

describe('the window rule is wired into the two write paths', () => {
  it('the lazy hook imports both rules and reads the page from a ref', () => {
    const hook = read('src/lib/hooks/useLazyPdfPages.ts')
    expect(hook).toContain("import { pruneLazyPageValues, setLazyPageValue } from '../lazyPageValues'")
    expect(hook).toContain('const pageRef = useRef(o.page)')
    expect(hook).toContain('pageRef.current = o.page')
    expect(hook).toContain('setValues((prev) => setLazyPageValue(prev, a.page, a.value, pageRef.current))')
    expect(hook).toContain('setValues((prev) => pruneLazyPageValues(prev, batch, pageRef.current))')
    expect(hook).toContain('useEffect(() => () => lazy.current?.invalidate(), [])')
  })

  it('a pruned page can be read again in continuous mode', () => {
    const hook = read('src/lib/hooks/useLazyPdfPages.ts')
    expect(hook).toContain('if (!pdf || !lastPage) return')
    expect(hook).toContain('void ensure(page)')
    expect(hook).toContain('if (continuous) return')
    expect(hook).toContain('}, [pdf, continuous, page, lastPage, ensure])')
    expect(hook).toContain('lazy.current?.read(docId, n, (p) => loadRef.current(pdf, p))')
    expect(hook).not.toContain('setValues((prev) => ({ ...prev, ...batch }))')
  })

  it('the module is in the Node whitelist and the inventory says it is capped', () => {
    expect(read('tsconfig.node.json')).toContain('"src/lib/lazyPageValues.ts"')
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('连续模式的逐页答案有一道命名窗口')
    expect(handoff).toContain('文件夹按压代际的 Map 也有预算')
    expect(handoff).toContain('当前页 ±24 页窗口')
  })
})

describe('the row menu title stays whole where it can be read', () => {
  it('App hands the full title and a separate clipped label', () => {
    const app = readAppSource(read)
    expect(app).toContain("clampText(docsById.get(menu.docId)?.title ?? '', 40)")
    expect(app).toContain("const headLabel = menu ? clampText(docsById.get(menu.docId)?.title ?? '', 40) : ''")
    expect(app).toContain("? translator('{n} 条选中', { n: targets.length })")
    expect(app).toContain("      : docsById.get(menu.docId)?.title ?? ''")
    expect(app).toContain('head={menuHead}')
    expect(app).toContain('headLabel={menuList.length > 1 ? undefined : headLabel}')
  })

  it('RowMenu keeps the whole head in the title and clips only the text', () => {
    const menu = read('src/components/RowMenu.tsx')
    expect(menu).toContain('headLabel?: string')
    expect(menu).toContain('className="row-menu-head" title={head} role="presentation"')
    expect(menu).toContain('{headLabel ?? head}')
    expect(menu).toContain('aria-label={t(\'行操作菜单\')}')
  })

  it('the paper ID reads the same in both panes and both languages', () => {
    const keys = new Set(translatedKeys())
    expect(keys.has('文献编号：{id}')).toBe(true)
    expect(makeTranslator('en')('文献编号：{id}', { id: 'abc' })).toBe('Paper ID: abc')
    expect(makeTranslator('zh')('文献编号：{id}', { id: 'abc' })).toBe('文献编号：abc')
    expect(read('src/components/DetailsPanel.tsx')).toContain("{t('文献编号：{id}', { id: doc.id })}")
    expect(read('src/components/TrashedDocPanel.tsx')).toContain("{t('文献编号：{id}', { id: doc.id })}")
    expect(read('src/lib/i18n.ts')).not.toContain("'文献 id：{id}'")
  })
})

describe('every failure banner has an actionable next step', () => {
  it('the string branch offers a bounded copy of the whole reason', () => {
    const app = read('src/components/AppHeader.tsx')
    expect(app).toContain('{typeof err === \'string\' && err === reattachErrLine && (')
    expect(app).toContain("const failureCopyLine = failureCopyValue(err, syncFailure?.text)")
    expect(app).toContain('{failureCopyLine !== null && (')
    expect(app).toContain('value={failureCopyLine}')
    expect(app).toContain('failure="复制失败"')
    expect(app).toContain('label="复制这条提示"')
    expect(app).toContain('onErr={setErr}')
  })

  it('the copy button keeps its width without squeezing the reason', () => {
    expect(read('src/styles/results.css')).toContain('.err .copy-value {')
    expect(read('src/styles/results.css')).toContain('flex: 0 0 auto;')
    expect(read('src/styles/first-run.css')).toContain('.err > button:not(.err-close) {')
    const keys = new Set(translatedKeys())
    expect(keys.has('复制这条提示')).toBe(true)
    expect(makeTranslator('en')('复制这条提示')).toBe('Copy this message')
  })
})

describe('the last two ceilings describe their own inputs', () => {
  it('the two credential fields point at the visible cap line', () => {
    const guide = read('src/components/SetupGuide.tsx')
    expect(guide).toContain("import { clipInputText, inputCapMessage } from '../lib/inputCeiling'")
    expect((guide.match(/aria-describedby=\{atCap \? 'setup-cred-cap-hint' : undefined\}/g) ?? []).length).toBe(2)
    expect(guide).toContain('id="setup-cred-cap-hint"')
    expect(guide).toContain('inputCapMessage(t, t(\'这段内容\'), MAX_CLOUD_CREDENTIAL_LENGTH)')
    expect(guide).toContain('clipInputText(e.target.value, MAX_CLOUD_CREDENTIAL_LENGTH).text')
    expect(guide).toContain("t('输入框只收这两个值本身。如果粘贴了整页内容，请只保留对应的那一串字符。')")
    expect(guide.match(/maxLength=\{MAX_CLOUD_CREDENTIAL_LENGTH\}/g) ?? []).toHaveLength(2)
    expect(guide).toContain('role="status"')
  })

  it('the identifier paste box points at its cap line too', () => {
    const view = read('src/components/AddByIdView.tsx')
    expect(view).toContain("import { inputCapMessage } from '../lib/inputCeiling'")
    expect(view).toContain("aria-describedby={atCap ? 'paste-cap-hint' : undefined}")
    expect(view).toContain('id="paste-cap-hint" className="cand-hint" aria-live="off"')
    expect(view).toContain("inputCapMessage(t, t('这段内容'), MAX_ID_PASTE_TEXT)")
    expect(view).toContain('maxLength={MAX_ID_PASTE_TEXT}')
    expect(view).toContain("const atCap = pasteAtCap(text, MAX_ID_PASTE_TEXT)")
  })

  it('the conventions record the full title and the described caps', () => {
    const handoff = read('HANDOFF.md')
    expect(handoff).toContain('行菜单标题的全值终于到了提示里')
    expect(handoff).toContain('每一条失败横幅都有一个可操作的下一步')
    expect(handoff).toContain('最后两处上限说明与输入框接上了')
  })
})
