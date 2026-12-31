/**
 * Source-level guards for the chrome that is otherwise only seen in the
 * smoke run: narrow-window reachability, readable primary answers, named
 * form fields, and the frame-coalesced reader scroll.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { makeTranslator } from '../src/lib/i18n'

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

describe('a narrow window keeps every action reachable', () => {
  it('the pane head and the batch bar wrap instead of being clipped', () => {
    const panes = read('src/styles/panes.css')
    expect(panes.slice(panes.indexOf('.pane-head {')).slice(0, 900)).toContain('flex-wrap: wrap')
    expect(read('src/styles/results.css').slice(
      read('src/styles/results.css').indexOf('.batch-bar {')
    ).slice(0, 400)).toContain('flex-wrap: wrap')
    expect(read('src/styles/results.css'))
      .toMatch(/\.batch-bar select \{[^}]*max-width: 220px;[^}]*min-width: 0;/)
  })

  it('the update prompt darkens the gradient ends enough for white text', () => {
    const css = read('src/styles/update-prompt.css')
    const rule = css.slice(css.indexOf('.update-prompt-acts .primary,'))
    expect(rule.slice(0, 600)).toContain('color-mix(in srgb, var(--brand-to) 45%, #08131f)')
    expect(rule.slice(0, 600)).toContain('color-mix(in srgb, var(--brand-from) 62%, #08131f)')
    expect(rule.slice(0, 600)).not.toContain('linear-gradient(135deg, var(--brand-from), var(--brand-to))')
  })

  it('a long reference title cannot push the year or the near badge away', () => {
    expect(read('src/components/RefsView.tsx')).toContain('className="ft-name"')
    expect(read('src/styles/overlays.css')).toContain('.ft-name {')
  })

  it('the star is a named toggle with a 26px hit area, not a bare span', () => {
    const table = read('src/components/DocTable.tsx')
    expect(table).toContain('type="button"')
    expect(table).toContain('className="star"')
    expect(table).toContain('aria-pressed={!!d.starred}')
    expect(table).toContain('aria-label={label}')
    expect(table).toContain('title={label}')
    const css = read('src/styles/overlays.css')
    expect(css.slice(css.indexOf('button.star {')).slice(0, 500)).toContain('min-height: 26px')
    expect(css).toContain('button.star:hover:not(:disabled)')
  })

  it('星标使用内描边，悬浮或按下时清除阴影不会抹掉键盘焦点', () => {
    const css = read('src/styles/overlays.css')
    const focus = css.match(/button\.star:focus-visible\s*\{([^}]*)\}/)?.[1]
    expect(focus).toContain('outline: 2px solid var(--focus-ring);')
    expect(focus).toContain('outline-offset: -2px;')
    expect(focus).not.toContain('!important')
    expect(css).not.toMatch(/button\.star:(?:hover|active)[^{]*\{[^}]*outline:\s*none/)
  })
})

describe('the details form is usable without a mouse or a screen', () => {
  const panel = () => read('src/components/DetailsPanel.tsx')

  it('every field has an accessible name', () => {
    const src = panel()
    expect((src.match(/aria-label=/g) ?? []).length).toBeGreaterThanOrEqual(18)
    for (const label of ['标题', '作者（姓, 名，分号分隔）', '摘要', '页码', '标签（逗号分隔）']) {
      expect(src).toContain(`aria-label={t('${label}')}`)
    }
    expect(src).toContain('aria-label="DOI"')
    expect(src).toContain("aria-label={t('引用键')}")
  })

  it('a candidate row can be applied from the keyboard', () => {
    const row = panel().slice(panel().indexOf('className="cand-row"')).slice(0, 800)
    expect(row).toContain('role="button"')
    expect(row).toContain('tabIndex={0}')
    expect(row).toContain('isActivationKey(e)')
    expect(row).toContain('aria-disabled={saving}')
    expect(panel()).toContain('<div className="cand-box" aria-busy={saving}>')
    expect(panel()).toContain('candidateRowLabel(saving, t, c.title)')
    expect(panel()).toContain("from '../lib/keyboardScope'")
    expect(makeTranslator('en')('用候选元数据补全：{title}', { title: 'A Paper' }))
      .toBe('Fill in metadata from: A Paper')
  })

  it('the folder filter has a name and a one-press clear, including its empty state', () => {
    const src = read('src/components/FolderTree.tsx')
    expect(src).toContain('className="pane-search"')
    expect(src).toContain("aria-label={t('筛选文件夹')}")
    expect(src).toContain('className="search-clear"')
    expect(src).toContain('onClick={() => setFilter(\'\')}')
    expect(src).not.toContain("style={{ padding: '6px 8px'")
    expect(readAppSource(read)).toContain("aria-label={translator('新建文件夹')}")
  })
})

describe('shared tokens replace their inline copies', () => {
  it('no inline spacer or empty-state margin is left in the renderer', () => {
    const dir = path.join(ROOT, 'src')
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(d, e.name)
        if (e.isDirectory()) return e.name === '.workbuddy' ? [] : walk(p)
        return e.name.endsWith('.tsx') ? [p] : []
      })
    for (const file of walk(dir)) {
      const src = fs.readFileSync(file, 'utf-8')
      expect(src, file).not.toContain('<span style={{ flex: 1 }} />')
      expect(src, file).not.toContain('style={{ marginTop: 10 }}')
      expect(src, file).not.toContain("style={{ position: 'relative', display: 'inline-flex' }}")
    }
    expect(read('src/styles/base.css')).toContain('.grow {')
    expect(read('src/styles/overlays.css')).toContain('.ft-empty-action {')
  })
})

describe('the reader scroll and the main-process guards stay cheap', () => {
  it('one frame of scrolling answers the page box once', () => {
    const hook = read('src/lib/hooks/useContinuousPages.ts')
    expect(hook).toContain('if (scrollFrame.current) return')
    expect(hook).toContain('cancelAnimationFrame(scrollFrame.current)')
    expect(hook).toContain('onPageRef.current(n)')
    expect(hook).not.toContain('if (n !== pageRef.current) o.onPage(n)')
  })

  it('the reference index reads a snapshot and checkpoints by time', () => {
    const src = read('electron/main/refsindex.ts')
    expect(src).toContain('snapshot?.docs ?? []')
    expect(src).toContain('CANDIDATE_MAX_AGE_MS')
    expect(src).toContain('candidateCache.snapshot === snapshot')
    expect(src).toContain('CHECKPOINT_MIN_MS')
    expect(src).not.toContain('CHECKPOINT_EVERY')
    expect(src).toContain('activeCandidates')
    expect(src).not.toContain('loadLibrary()?.docs ?? []')
  })

  it('the full-text table checkpoints by time and survives a closed window', () => {
    const src = read('electron/main/fulltext.ts')
    expect(src).toContain('FULL_TEXT_CHECKPOINT_MIN_MS')
    expect(src).toContain('progressAllowed(lastSave, Date.now(), FULL_TEXT_CHECKPOINT_MIN_MS)')
    expect(src).not.toContain('i % (width * 8)')
    expect(src).toContain('bytes: m.bytes')
    expect(src).toContain('publish(statusWithTotal(progress.total))')
  })

  it('annotation reads reuse a stamp-checked table without weakening the write guard', () => {
    const src = read('electron/main/store.ts')
    expect(src).toContain('fileStamp(annFile())')
    expect(src).toContain('annCache = null')
    expect(src).toContain('return annotationRows().map(cloneAnnotation)')
    expect(src).toContain('const hit = annCache?.byId.get(id)')
    expect(src).toContain('assertAnnotationTable()')
    // The per-upload fresh read is one row, not another full-table clone.
    expect(read('electron/main/ipc/marks.ts')).toContain('const still = findAnnotation(item.id)')
    expect(read('electron/main/ipc/marks.ts')).not.toContain('const fresh = loadAnnotations()')
  })

  it('the protocol handler caches a key set and the configured root', () => {
    const src = read('electron/main/index.ts')
    expect(src).toContain('knownSet: await knownLocalPdfsAsync()')
    expect(src).toContain('const lib = await loadLibrarySnapshotAsync()')
    expect(src).toContain('roots: [knownPdfRoot()]')
    expect(src).toContain('pdfPathKey(p)')
    expect(read('electron/main/ipc/system.ts')).toContain('knownSet')
    expect(read('electron/main/window.ts')).toContain('[window] the page could not be loaded')
  })

  it('a template rename does not reopen the index once per moved PDF', () => {
    const files = read('electron/main/ipc/files.ts')
    // Only the rows that actually moved are visited: the old map + filter
    // walked the whole cached library twice for one template rename.
    expect(files).toContain('draft.replaceDoc(id, (d) => ({ ...d, localPdf: to }))')
    expect(files).toContain('if (row) moved.push(row)')
    expect(files).not.toContain('moved = lib.docs.filter')
    expect(files).toContain('indexAddedMany(moved)')
    expect(files).toContain('RENAME_YIELD_EVERY')
    expect(files).not.toContain('fs.renameSync(')
    expect(read('electron/main/ftops.ts')).toContain('void ftAdd(docs, docs.map((d) => d.id))')
  })
})
