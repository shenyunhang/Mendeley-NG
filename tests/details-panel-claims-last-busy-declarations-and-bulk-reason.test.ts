/**
 * A seventy-fifth pass: the synchronous press-claim rule reaches the last
 * four cloud/network entrances in the details pane, the document-switch
 * reset retires their claims instead of pinning the next paper, and the
 * remaining disabled buttons say both that they are busy and why. Pure
 * rules, source guards and dictionary keys: no browser, no Electron window,
 * no real library, no network.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPressClaim } from '../src/lib/pressClaim'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const panel = () => read('src/components/DetailsPanel.tsx')
const imp = () => read('src/components/ImportView.tsx')
const app = () => readAppSource(read)

const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  expect(a, `missing ${from}`).toBeGreaterThan(-1)
  expect(b, `missing ${to} after ${from}`).toBeGreaterThan(a)
  return src.slice(a, b)
}

describe('one claim owns one asynchronous run', () => {
  it('a second claim in the same frame is refused', () => {
    const gate = createPressClaim()
    expect(gate.claim()).toBe(true)
    expect(gate.claim()).toBe(false)
    expect(gate.claim()).toBe(false)
  })

  it('release is idempotent and reopens exactly one run', () => {
    const gate = createPressClaim()
    expect(gate.claim()).toBe(true)
    gate.release()
    gate.release()
    expect(gate.claim()).toBe(true)
    expect(gate.claim()).toBe(false)
    gate.release()
    expect(gate.claim()).toBe(true)
  })

  it('a fresh instance is independent of the one an old answer still owns', () => {
    const old = createPressClaim()
    expect(old.claim()).toBe(true)
    const fresh = createPressClaim()
    expect(fresh.claim()).toBe(true)
    expect(fresh.claim()).toBe(false)
    // The old answer settles after the document switch. Releasing the
    // instance it claimed must not reopen the new paper's run.
    old.release()
    expect(fresh.claim()).toBe(false)
    expect(old.claim()).toBe(true)
  })
})

describe('the details pane claims all four of its cloud entrances', () => {
  it('imports the shared rule on its own line', () => {
    expect(panel()).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(panel()).toContain("import { pressRefusal } from '../lib/busyRefusal'")
  })

  it('declares one claim per gate and one fresh instance per reset', () => {
    const src = panel()
    for (const name of ['saveClaim', 'flagsClaim', 'folderClaim', 'metaClaim']) {
      expect(src, name).toContain(`const ${name} = useRef(createPressClaim())`)
      expect(src, name).toContain(`${name}.current = createPressClaim()`)
    }
    expect((src.match(/useRef\(createPressClaim\(\)\)/g) ?? [])).toHaveLength(4)
    expect((src.match(/\.current = createPressClaim\(\)/g) ?? [])).toHaveLength(4)
  })

  it('the document-switch reset owns the four fresh instances', () => {
    const effect = between(panel(), 'const next = formFromDoc(doc)', 'setTags(nextTags)')
    expect(effect).toContain('setFolderBusy(false)')
    expect(effect).toContain('setFlagsBusy(false)')
    expect(effect).toContain('setSaving(false)')
    for (const name of ['saveClaim', 'flagsClaim', 'folderClaim', 'metaClaim']) {
      expect(effect, name).toContain(`${name}.current = createPressClaim()`)
    }
  })

  it('five entry arms claim and five finally arms release', () => {
    const src = panel()
    expect((src.match(/if \(!claim\.claim\(\)\) return/g) ?? [])).toHaveLength(5)
    expect((src.match(/claim\.release\(\)/g) ?? [])).toHaveLength(5)
  })

  it('each release sits in the finally of its own run, before the state gate', () => {
    const src = panel()
    const blocks: [string, string, string][] = [
      ['const save = async', 'const setFlags = async', 'setSaving(false)'],
      ['const applyCandidate = async', 'const applyLive = useRef', 'setSaving(false)'],
      ['const setFlags = async', 'const saveTags', 'setFlagsBusy(false)'],
      ['folderActionLive.current = async (fid, has)', 'const toggleFolder = useCallback', 'setFolderBusy(false)'],
      ['const findMeta = async', 'const applyCandidate = async', 'setLooking(false)']
    ]
    for (const [from, to, gate] of blocks) {
      const block = between(src, from, to)
      expect(block, from).toContain('const claim =')
      expect(block, from).toContain('if (!claim.claim()) return')
      expect(block, from).toContain('claim.release()')
      expect(block.indexOf('claim.release()'), from).toBeGreaterThan(-1)
      expect(block.indexOf('claim.release()'), from).toBeLessThan(block.indexOf(gate))
      expect(block.indexOf('if (!claim.claim()) return'), from).toBeLessThan(block.indexOf('claim.release()'))
    }
  })

  it('the save and the candidate row share the same claim', () => {
    const src = panel()
    expect(between(src, 'const save = async', 'const setFlags = async'))
      .toContain('const claim = saveClaim.current')
    expect(between(src, 'const applyCandidate = async', 'const applyLive = useRef'))
      .toContain('const claim = saveClaim.current')
  })

  it('the state guards, refusal lines and document scope keep their shape', () => {
    const src = panel()
    expect(src).toContain('if (flagsBusy) return')
    expect(src).toContain('setFlagsBusy(true)')
    expect(src).toContain('const refusal = pressRefusal(flagsBusy')
    expect(src).toContain('const refusal = pressRefusal(folderBusy')
    expect(src).toContain('if (refusal) setMsg(refusal)')
    expect(src).toContain('aria-busy={flagsBusy}')
    expect((src.match(/disabled=\{flagsBusy\}/g) ?? [])).toHaveLength(2)
    // The switch reset deliberately does not add a new document-scope read.
    expect((src.match(/scope\.current\.isCurrent\(/g) ?? [])).toHaveLength(15)
    expect((src.match(/const id = doc\.id/g) ?? [])).toHaveLength(4)
  })

  it('a folder chip announces its own busy state', () => {
    const chip = between(panel(), 'folderChoices.owned.map', 'const folderOptionNodes')
    expect(chip).toContain('disabled={folderBusy}')
    expect(chip).toContain('aria-busy={folderBusy || undefined}')
    expect(chip).toContain("title={t('点击移出')}")
  })
})

describe('the last silent disabled buttons say why', () => {
  it('select-all announces the busy state and swaps its tooltip for the reason', () => {
    const src = imp()
    const button = between(src, "title={busy ? t('导入中…') : t('全选不会勾选已判为重复的条目')}", "{t('取消选择')}")
    expect(button).toContain('aria-busy={busy || undefined}')
    expect(button).toContain('onClick={selectAll}')
    const sibling = between(src, 'disabled={busy || !picked.length}', "{t('取消选择')}")
    expect(sibling).toContain('aria-busy={busy || undefined}')
    expect(sibling).toContain("title={busy ? t('导入中…') : undefined}")
  })

  it('the primary import button gives the same reason as its siblings', () => {
    const src = imp()
    const button = between(src, 'className="primary pane-head-btn"', 'onClick={run}')
    expect(button).toContain('aria-busy={busy || undefined}')
    expect(button).toContain("title={busy ? t('导入中…') : undefined}")
    // 取消选择, the primary button and the failure banner's 重试.
    expect((src.match(/title=\{busy \? t\('导入中…'\) : undefined\}/g) ?? [])).toHaveLength(3)
  })

  it('the reason reuses a whole key translated in both languages', () => {
    const keys = new Set(translatedKeys())
    expect(keys.has('导入中…')).toBe(true)
    expect(makeTranslator('en')('导入中…')).toBe('Importing…')
    expect(keys.has('全选不会勾选已判为重复的条目')).toBe(true)
  })

  it('the bulk download button announces the run and stops describing a press that cannot happen', () => {
    const src = app()
    const button = between(src, 'disabled={!needPdfCount || !!dlRun}', "{translator('下载 PDF')}")
    expect(button).toContain('aria-busy={!!dlRun || undefined}')
    expect(button).toContain('dlRun')
    expect(button).toContain("translator('正在从云端下载…')")
    expect(button).toContain("translator('把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来', { n: needPdfCount })")
    expect(button).toContain("translator('选中的这些本地都已经有 PDF 了')")
    expect(button.indexOf("translator('正在从云端下载…')"))
      .toBeLessThan(button.indexOf("translator('把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来'"))
  })

  it('the download reason is a whole key with an English answer', () => {
    const keys = new Set(translatedKeys())
    expect(keys.has('正在从云端下载…')).toBe(true)
    expect(makeTranslator('en')('正在从云端下载…')).toBe('Downloading from the cloud…')
  })
})

describe('the stop channel keeps its documented semantics', () => {
  it('in-flight citation requests are still allowed to finish', () => {
    const src = read('electron/main/citationRefresh.ts')
    expect(src).toContain('In-flight requests are allowed to finish')
    expect(src).toContain('if (active.stopped) return')
    expect(read('electron/main/citationCountSources.ts'))
      .toContain('AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)')
  })
})
