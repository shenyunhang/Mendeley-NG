/**
 * The thirty-sixth pass: answers that the write side accepted but the read
 * side refused (token files, References sections), external answer fields
 * with no domain (manifest version, Crossref year/count, catalogue authors),
 * two unbounded updater status strings, two OS dialog answers that bypassed
 * their own config gate, one publish step that disagreed with its lane plan,
 * and the last counted lines that still spoke twenty times per run.
 *
 * Pure rules are exercised for real; the rest are source guards on the exact
 * wiring the smoke run and the existing behaviour suites already drive.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { FIND_PUBLISH_EVERY, findStep, shouldPublishFindHits } from '../src/lib/findPublish'
import { findWalkBatches } from '../src/lib/findLanes'
import { isCitationCount, MAX_CITATION_COUNT } from '../shared/citationCountsRow'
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
const between = (src: string, start: string, end: string): string => {
  const at = src.indexOf(start)
  expect(at).toBeGreaterThan(-1)
  return src.slice(at, src.indexOf(end, at))
}

describe('one publish step for the beat, the walk and the lane plan', () => {
  it('a non-finite or zero step falls back to the shared batch size', () => {
    expect(findStep()).toBe(FIND_PUBLISH_EVERY)
    for (const bad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(findStep(bad)).toBe(FIND_PUBLISH_EVERY)
    }
    expect(findStep(3.9)).toBe(3)
  })

  it('the publish boundary and the batch plan answer the same Infinity', () => {
    expect(shouldPublishFindHits(FIND_PUBLISH_EVERY, 21)).toBe(true)
    expect(shouldPublishFindHits(FIND_PUBLISH_EVERY, 21, Number.POSITIVE_INFINITY)).toBe(true)
    expect(shouldPublishFindHits(FIND_PUBLISH_EVERY, 21, Number.NaN)).toBe(true)
    expect(shouldPublishFindHits(21, 21, Number.POSITIVE_INFINITY)).toBe(false)
    expect(findWalkBatches(21, Number.POSITIVE_INFINITY)).toEqual(findWalkBatches(21))
  })

  it('the lane planner imports the canonical rule instead of copying it', () => {
    const lanes = read('src/lib/findLanes.ts')
    expect(lanes).toContain("import { FIND_PUBLISH_EVERY, findStep } from './findPublish'")
    expect(lanes).toContain('export { findStep }')
    expect(lanes).not.toContain('export function findStep(')
    expect(lanes).toContain('const step = findStep(every)')
    const publish = read('src/lib/findPublish.ts')
    expect(publish).toContain('export function findStep(')
    expect(publish).toContain('const step = findStep(every)')
    expect(publish).toContain('Number.isFinite(every) && every > 0')
  })
})

describe('the network and the disk read the same answer domains', () => {
  it('the inbound citation count is a whole number below the table ceiling', () => {
    expect(isCitationCount(MAX_CITATION_COUNT)).toBe(true)
    for (const bad of [0.5, -1, Number.NaN, Infinity, MAX_CITATION_COUNT + 1]) {
      expect(isCitationCount(bad)).toBe(false)
    }
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain("import { isCitationCount } from '../../shared/citationCountsRow'")
    expect(lookup).toContain('citationCountOf(it: CrItem)')
    expect(lookup).toContain('return isCitationCount(n) ? n : undefined')
  })

  it('every answer year uses the four-digit domain the request side uses', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain('function isCrossrefYear(year: unknown): year is number')
    expect(lookup).toContain('function answerYear(year: unknown): number | undefined')
    expect(lookup).toContain('return isCrossrefYear(year) ? year : undefined')
    expect(lookup).toContain('const year = answerYear(it.issued')
    expect((lookup.match(/answerYear\(/g) ?? [])).toHaveLength(6)
    expect(lookup).toContain("const y = answerYear(it.issued?.['date-parts']?.[0]?.[0])")
    expect(lookup).toContain('...(year !== undefined ? { year } : {})')
    expect(lookup).toContain('year: answerYear(published ? Number(published.slice(0, 4)) : undefined)')
    expect(lookup).toContain('...(answerYear(it.year) !== undefined ? { year: it.year } : {})')
  })

  it('catalogue and Crossref author arrays are bounded before they become a patch', () => {
    const lookup = read('electron/main/lookup.ts')
    expect(lookup).toContain("import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'")
    expect((lookup.match(/\.slice\(0, MAX_CLOUD_BODY_ARRAY\)/g) ?? [])).toHaveLength(2)
    const catalog = between(lookup, 'async function catalogByDoi(', 'return out')
    expect(catalog).toContain('const identifiers = cleanIdentifiers(it.identifiers)')
    expect(catalog).toContain('...(identifiers ? { identifiers } : {})')
    expect(catalog).toContain('for (const it of (j ?? []).slice(0, MAX_CATALOG_ITEMS))')
  })

  it('a token answer is refused before the in-memory credential and both writes', () => {
    const client = read('electron/main/mendeley.ts')
    expect(client).toContain('function tokenTextAllowed(tok: Token): boolean')
    expect(client).toContain("Buffer.byteLength(JSON.stringify(tok, null, 2), 'utf-8') <= MAX_TOKEN_BYTES")
    expect(client).toContain('if (!tokenTextAllowed(this.tok)) {')
    expect(client).toContain('if (!tokenTextAllowed(merged))')
    expect(client).toContain('if (!tokenTextAllowed(tok)) throw new Error(')
    expect(client).toContain('await fsp.writeFile(')
    const writeToken = between(client, 'function writeToken(', 'export function saveToken(')
    expect(writeToken.indexOf('if (!tokenTextAllowed(tok)) throw new Error('))
      .toBeLessThan(writeToken.indexOf('fs.mkdirSync(path.dirname(dest)'))
    expect(client).toContain("token refresh failed: ${res.status} ${errorDetail(detail)}")
    expect(client).toContain('const MAX_CLOUD_ERROR_TEXT = 200')
    expect((client.match(/errorDetail\(/g) ?? [])).toHaveLength(5)
    const refresh = between(client, 'private async doRefresh()', 'private async ensureFresh()')
    expect(refresh).toContain('const merged: Token = { ...this.tok, ...tok }')
    expect(refresh).toContain('merged._expires_at = expiryFromNow(tok)')
    expect(refresh.indexOf('if (!tokenTextAllowed(merged))')).toBeLessThan(refresh.indexOf('this.tok = merged'))
  })

  it('a References section that the read door refuses is not cached', () => {
    const refs = read('electron/main/refsindex.ts')
    expect(refs).toContain('} else if (!isWithinLength(got.text, MAX_REF_ENTRY_TEXT)) {')
    expect(refs).toContain('reason = `${d.id}: References 文本过大`')
    const arm = refs.slice(refs.indexOf('const got = await extract(file, () => cancelled)'))
    expect(arm.indexOf('} else if (!got.found || !got.text) {'))
      .toBeLessThan(arm.indexOf('} else if (!isWithinLength(got.text, MAX_REF_ENTRY_TEXT)) {'))
    expect(arm.indexOf('} else if (!isWithinLength(got.text, MAX_REF_ENTRY_TEXT)) {'))
      .toBeLessThan(arm.indexOf('text: got.text,'))
  })

  it('the two OS folder answers obey the same config cap as config:set', () => {
    const system = read('electron/main/ipc/system.ts')
    expect((system.match(/isWithinLength\((?:pdfDir|dir), MAX_EXPORT_PATH_LENGTH\)/g) ?? [])).toHaveLength(2)
    const pickPdfDir = between(system, "ipcMain.handle('dialog:pickPdfDir'", "ipcMain.handle('dialog:pickDir'")
    expect(pickPdfDir.indexOf('if (!isWithinLength(pdfDir, MAX_EXPORT_PATH_LENGTH)) return null'))
      .toBeLessThan(pickPdfDir.indexOf('saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), pdfDir })'))
    const pickDir = between(system, "ipcMain.handle('dialog:pickDir'", '/**\n   * What copying')
    expect(pickDir.indexOf('if (!isWithinLength(dir, MAX_EXPORT_PATH_LENGTH)) return null'))
      .toBeLessThan(pickDir.indexOf('saveConfig({ ...restoreConfigAnswer(loadConfig(), configFallback()), exportDir: dir })'))
  })

  it('the synchronous listing answers no match at the same ceiling', () => {
    const pdfindex = read('electron/main/pdfindex.ts')
    const sync = pdfindex.slice(pdfindex.indexOf('export function attachPdfs('))
    expect(sync).toContain('if (names.length > MAX_PDF_LISTING_ENTRIES) return NO_MATCH')
    expect(sync.indexOf('if (names.length > MAX_PDF_LISTING_ENTRIES)'))
      .toBeLessThan(sync.indexOf('return matchPdfFiles(docs, pdfDir, names)'))
  })
})

describe('the updater closes the last unbounded status strings', () => {
  it('both version events check the manifest answer before naming an installer', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater).toContain('function isAllowedUpdateVersion(version: unknown): version is string')
    expect(updater).toContain('return !!version && isWithinLength(version, MAX_CLOUD_ID_LENGTH)')
    expect((updater.match(/if \(!isAllowedUpdateVersion\(info\.version\)\) return/g) ?? [])).toHaveLength(2)
    const available = between(updater, "autoUpdater.on('update-available'", "autoUpdater.on('update-not-available'")
    expect(available.indexOf('if (!isAllowedUpdateVersion(info.version)) return'))
      .toBeLessThan(available.indexOf('offered = info.version'))
    const downloaded = between(updater, "autoUpdater.on('update-downloaded'", "autoUpdater.on('error'")
    expect(downloaded.indexOf('if (!isAllowedUpdateVersion(info.version)) return'))
      .toBeLessThan(downloaded.indexOf('stagedVersion = info.version'))
  })

  it('error text is capped at the same door that reports and returns it', () => {
    const updater = read('electron/main/updater.ts')
    expect(updater).toContain('const MAX_UPDATE_ERROR_TEXT = 300')
    expect(updater).toContain('function updateErrorText(e: unknown): string')
    expect(updater).toContain('.slice(0, MAX_UPDATE_ERROR_TEXT)')
    expect(updater).toContain("reportTerminal({ phase: 'error', message: updateErrorText(e) })")
    expect(updater).toContain('return { ok: false, error: updateErrorText(e) }')
    expect(updater).toContain('.slice(0, MAX_RELEASE_NOTES_TEXT)')
  })
})

describe('the last shared rule copies and global writes are closed', () => {
  it('the annotation edit door imports the shared length rule and its own cap', () => {
    const edit = read('shared/annotationEdit.ts')
    expect(edit).toContain('isWithinLength,')
    expect(edit).not.toContain('function withinLength(')
    expect((edit.match(/isWithinLength\(/g) ?? [])).toHaveLength(8)
    expect(edit).toContain('a.type.length > MAX_ANNOTATION_EDIT_COLOR')
    expect(edit).toContain('export const MAX_ANNOTATION_EDIT_COLOR = MAX_ANNOTATION_ROW_COLOR')
  })

  it('the three global <html> writes clean up with the theme effect', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain('return () => { root.style.removeProperty(\'--ui-fs\') }')
    expect(hook).toContain('return () => { delete document.documentElement.dataset.skyMode }')
    expect(hook).toContain("return () => { document.documentElement.lang = 'zh-CN' }")
    expect(hook).toContain("document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'")
    expect(hook).toContain('document.documentElement.dataset.skyMode = skyMode')
    const font = between(hook, '// one knob scales the whole UI', 'useEffect(() => {\n    // Do not flash')
    expect(font.indexOf("root.style.setProperty('--ui-fs'")).toBeLessThan(font.indexOf("root.style.removeProperty('--ui-fs')"))
  })

  it('an outside press returns focus only when the menu card held it', () => {
    const menu = read('src/components/MenuButton.tsx')
    expect(menu).toContain('popoverPressCloses(insideCard, insideAnchor)')
    expect(menu).toContain('const wasHere = !!pop.current?.contains(document.activeElement)')
    expect(menu).toContain('if (wasHere) btn.current?.focus()')
    const outside = between(menu, 'const outside = (e: PointerEvent) => {', '// Esc is taken')
    expect(outside).not.toMatch(/^\s+close\(\)$/m)
    expect(outside.indexOf('const wasHere')).toBeLessThan(outside.indexOf('setOpen(false)'))
    expect(outside.indexOf('setOpen(false)')).toBeLessThan(outside.indexOf('if (wasHere) btn.current?.focus()'))
  })

  it('the identifier progress line is silent and one stable sentence speaks', () => {
    const view = read('src/components/AddByIdView.tsx')
    const head = between(view, '<div className="pane-head">', '<div className="cand-box">')
    expect(head).toMatch(/role="status"\s+aria-live="off"/)
    expect(head).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(head).toContain("progress.phase === 'add' ? t('添加中…') : t('查询中…')")
    const keys = new Set(translatedKeys())
    expect(keys.has('添加中…')).toBe(true)
    expect(keys.has('查询中…')).toBe(true)
    expect(makeTranslator('en')('查询中…')).toContain('Looking up')
  })

  it('the full-text head stat is silent while the build bar already speaks', () => {
    const view = read('src/components/FullTextView.tsx')
    expect(view).toContain('className="pane-head-stat" title={indexStat} role="status" aria-live="off"')
    expect(view).toContain('<span className="sr-only" role="status" aria-live="polite">')
    expect(view.indexOf('className="pane-head-stat" title={indexStat} role="status" aria-live="off"'))
      .toBeLessThan(view.indexOf('<span className="sr-only" role="status" aria-live="polite">'))
  })
})
