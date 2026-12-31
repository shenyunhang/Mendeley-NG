/**
 * A seventy-first pass: the last component-side exits of the one-line
 * attribute room, the two purge success arms of the bin's answer scope, the
 * full-text status channel's identity flight, and the release gate's
 * duplicate OS reads and unbounded walk. Pure rules and source guards: no
 * browser, no Electron window, no real library file, no real network.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { MAX_DIALOG_TEXT, MAX_SEARCH_QUERY } from '../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../shared/skipSample'
import type { SavedSearch } from '../shared/types'
import { createAnswerSurface } from '../src/lib/answerScope'
import { savedViewTitles } from '../src/lib/columnPickerFacts'
import { FILTER_LABEL, type ListFilter } from '../src/lib/filters'
import { makeTranslator, type Translator } from '../src/lib/i18n'
import { savedSearchTip, savedSearchTips } from '../src/lib/savedSearchTip'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const app = () => readAppSource(read)
const files = () => read('electron/main/ipc/files.ts')
const long = (ch: string) => ch.repeat(MAX_DIALOG_TEXT + 120)

describe('the bin owns both purge success arms', () => {
  it('the single purge writes the view only for the generation it read', () => {
    const src = app()
    const arm = src.slice(src.indexOf('const purgeTrashed ='), src.indexOf('const purgeAllTrashed ='))
    expect(arm).toContain('const from = trashAnswerScope.current.read()')
    expect(arm).toContain('if (!trashAnswerScope.current.mayReport(from)) return')
    expect(arm.indexOf('if (!trashAnswerScope.current.mayReport(from)) return'))
      .toBeLessThan(arm.indexOf('v.kind === \'trash\' ? { ...v, docs: v.docs.filter((x) => x.id !== id) } : v'))
    expect(arm).toContain('setPinned((p) => (p?.id === id ? null : p))')
  })

  it('the batch purge gates its two view writes and then reports the batch', () => {
    const src = app()
    const arm = src.slice(src.indexOf('const purgeAllTrashed ='), src.indexOf('const batchTrash ='))
    const gate = 'if (!trashAnswerScope.current.mayReport(from)) return'
    expect(arm).toContain(gate)
    expect(arm.indexOf(gate)).toBeLessThan(arm.indexOf('!gone.has(d.id)'))
    expect(arm.indexOf(gate)).toBeLessThan(arm.indexOf('reportBatch(\'已彻底删除\', n, failed)'))
    expect(arm).toContain('if (trashAnswerScope.current.mayReport(from)) reportBatch')
    const bin = src.slice(src.indexOf('const restoreTrashed ='), src.indexOf('const batchTrash ='))
    expect(bin.match(/trashAnswerScope\.current\.mayReport\(from\)/g)).toHaveLength(7)
  })

  it('the same door still belongs to the restore and both failure arms', () => {
    const src = app()
    const bin = src.slice(src.indexOf('const restoreTrashed ='), src.indexOf('const batchTrash ='))
    expect(bin.match(/const from = trashAnswerScope\.current\.read\(\)/g)).toHaveLength(3)
    expect(src).toContain('trashAnswerScope.current.observe(view.kind, view.kind === \'trash\')')
  })

  it('leaving and re-entering the bin retires an answer from the old visit', () => {
    const surface = createAnswerSurface('library')
    surface.observe('trash', true)
    const from = surface.read()
    expect(surface.mayReport(from)).toBe(true)
    surface.observe('library', false)
    expect(surface.mayReport(from)).toBe(false)
    surface.observe('trash', true)
    // The view word is the same; the generation is not.
    expect(surface.value()).toBe('trash')
    expect(surface.mayReport(from)).toBe(false)
    expect(surface.mayReport(surface.read())).toBe(true)
  })
})

describe('ft:status joins the identity flight its siblings already use', () => {
  it('the channel answers through ftStatusAnswerAsync, not a private status build', () => {
    const src = files()
    expect(src).toContain("ipcMain.handle('ft:status', async () => ftStatusAnswerAsync())")
    expect(src).not.toContain('ftStatusAsync(await ftDocsAsync())')
    expect(src).not.toContain('ftStatusAsync,')
    expect(src).toContain("import { ftStatusAnswerAsync, indexAdded, indexAddedMany, startBuildAsync } from '../ftops'")
  })

  it('the three command channels keep their own answer door', () => {
    const src = files()
    expect(src.match(/return ftStatusAnswerAsync\(\)/g)).toHaveLength(2)
    expect(src).toContain("ipcMain.handle('ft:build', async (_e, rebuild?: boolean) => {")
    expect(src).toContain("ipcMain.handle('ft:cancel', async () => {")
  })

  it('the shared flight is still identity-owned in ftops', () => {
    const ftops = read('electron/main/ftops.ts')
    expect(ftops).toContain('const ftStatusFlights = createIdentityAnswerFlights<FtStatus>()')
    expect(ftops).toContain('function statusAnswerAsync(docs: Doc[]): Promise<FtStatus> {')
    expect(ftops).toContain('return statusAnswerAsync(await ftDocsAsync())')
  })
})

describe('the one-line attribute room reaches the last component exits', () => {
  const t: Translator = makeTranslator('zh')

  const view = (name: string) => ({ id: 'v1', name, cols: ['title'] })

  it('a long saved view name is 500 characters at every exit', () => {
    const name = long('V')
    expect(boundedSkipSampleName(name)).toHaveLength(MAX_DIALOG_TEXT)
    expect(savedViewTitles([view(name)], t).get('v1')?.startsWith(name.slice(0, MAX_DIALOG_TEXT))).toBe(true)
    const picker = read('src/components/ColumnPicker.tsx')
    expect(picker).toContain('() => views.map((v) => ({ ...v, name: boundedSkipSampleName(v.name) }))')
    expect(picker).toContain('{shownViews.map((v) => (')
    expect(picker).toContain('{!shownViews.length && (')
    expect(picker).toContain('{!!shownViews.length && (')
    expect(picker).toContain('className="name" title={v.name}')
    expect(picker).toContain('${labels.deleteView} ${v.name}')
    expect(picker).toContain('title={viewTitles.get(v.id)}')
  })

  it('the saved search tooltip bounds each reader-supplied part', () => {
    const s: SavedSearch = { id: 's1', name: long('N'), query: long('q'), folderId: null, starred: false, filters: ['star'] }
    const tip = savedSearchTip(s, t)
    expect(tip.startsWith(long('N').slice(0, MAX_DIALOG_TEXT))).toBe(true)
    expect(tip).toContain(long('q').slice(0, MAX_DIALOG_TEXT))
    expect(tip.length).toBeLessThan(3 * MAX_DIALOG_TEXT)
    expect(tip.endsWith(t(FILTER_LABEL.star))).toBe(true)
  })

  it('ordinary saved searches keep the old byte-for-byte sentence', () => {
    const s: SavedSearch = { id: 's2', name: 'Methods', query: 'fusion', folderId: null, starred: false, filters: ['nopdf'] }
    const expected = ['Methods', 'fusion', t(FILTER_LABEL.nopdf as ListFilter)].join(' · ')
    expect(savedSearchTip(s, t)).toBe(expected)
    expect(savedSearchTips([s], t).get('s2')).toBe(expected)
  })

  it('the tree reads one bounded name table for the label and the delete button', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('() => new Map(shownSaved.map((s) => [s.id, boundedSkipSampleName(s.name)]))')
    expect(tree).toContain('{savedNames.get(s.id) ?? \'\'}')
    expect(tree.match(/savedNames\.get\(s\.id\)/g)).toHaveLength(2)
    expect(tree).toContain('savedSearchTips(shownSaved, t), [shownSaved, t]')
    expect(tree).toContain('title={savedTips.get(s.id) ?? \'\'}')
  })

  it('the bin, notes, details and read-only panel name their rows with the room', () => {
    expect(read('src/components/TrashView.tsx'))
      .toContain('aria-label={`${labels.purge} ${boundedSkipSampleName(d.title || labels.untitled)}`}')
    expect(read('src/components/NotesView.tsx'))
      .toContain('className="notes-doc" title={boundedSkipSampleName(g.doc?.title ?? staticLabels.missing)}')
    expect(read('src/components/DetailsPanel.tsx'))
      .toContain("title={boundedSkipSampleName(doc.created ?? '')}")
    const panel = read('src/components/TrashedDocPanel.tsx')
    for (const shown of ['shownAuthors', 'shownBitsLine', 'shownDoi', 'shownArxiv', 'shownLocalPdf']) {
      expect(panel).toContain('const ' + shown + ' = boundedSkipSampleName(')
      expect(panel).toContain('title={' + shown + '}')
    }
    // The copy buttons still own the whole value; only hover changed.
    expect(panel).toContain('value={authors}')
    expect(panel).toContain('value={bitsLine}')
    expect(panel).toContain('value={doc.localPdf}')
    expect(panel).toContain('title={shownAuthors}')
    expect(panel).toContain('title={shownBitsLine}')
  })

  it('a non-string field answers with the same empty sample', () => {
    expect(boundedSkipSampleName(undefined)).toBe('')
    expect(boundedSkipSampleName(42)).toBe('')
    expect(boundedSkipSampleName('short')).toBe('short')
  })

  it('the room covers the saved search name and query domains in one rule', () => {
    expect(MAX_SEARCH_QUERY).toBe(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(long('q'))).toBe(long('q').slice(0, MAX_SEARCH_QUERY))
    expect(boundedSkipSampleName(long('N'))).toBe(long('N').slice(0, MAX_DIALOG_TEXT))
  })
})

describe('the release gate reads each fact once and walks a bounded stack', () => {
  it('verify-build uses an explicit stack with two honest ceilings', () => {
    const src = read('scripts/verify-build.mjs')
    expect(src).toContain('const MAX_VERIFY_BUILD_DIRS = 512')
    expect(src).toContain('const MAX_VERIFY_BUILD_SOURCES = 1024')
    expect(src).toContain('while (pending.length > 0) {')
    expect(src).toContain("if (++visited > MAX_VERIFY_BUILD_DIRS) fail('main source tree is too deep to verify')")
    expect(src).toContain("if (mainSources.length >= MAX_VERIFY_BUILD_SOURCES) fail('too many main source files')")
    expect(src).not.toContain('if (entry.isDirectory()) walkMain(full)')
    expect(src).toContain('const mainSrc = mainSources.join(')
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
  })

  it('the three-way IPC contract still reads the walked sources', () => {
    const src = read('scripts/verify-build.mjs')
    expect(src).toContain("const handles = collectChannels(mainSrc, /ipcMain\\.handle\\(\\s*['\"]([^'\"]+)['\"]/g)")
    expect(src).toContain("const sendsToMain = collectChannels(preloadSrc, /ipcRenderer\\.send\\(\\s*['\"]([^'\"]+)['\"]/g)")
    expect(src.indexOf('const mainSrc = mainSources.join(')).toBeLessThan(src.indexOf('const handles = collectChannels('))
  })

  it('verify-release-tag parses package.json once', () => {
    const src = read('scripts/verify-release-tag.mjs')
    expect(src.match(/JSON\.parse\(fs\.readFileSync\(path\.join\(root, 'package\.json'\), 'utf8'\)\)/g)).toHaveLength(1)
    expect(src).toContain('const pkg = packageJson.version')
    expect(src).toContain('const publish = packageJson.build?.publish ?? {}')
    expect(src).toContain('timeout: 30000')
  })

  it('verify-release-assets stats once and lists the directory once', () => {
    const src = read('scripts/verify-release-assets.mjs')
    expect(src).toContain('const stat = statOf(name)')
    expect(src).toContain('const statCache = new Map()')
    expect(src).toContain('statOf(name)?.isFile()')
    expect(src).toContain('if (!stat || !stat.isFile() || stat.size <= 0)')
    expect(src).toContain('const dirNames = fs.readdirSync(directory)')
    expect(src).toContain('for (const name of dirNames) {')
    expect(src).toContain("const found = dirNames.filter((name) => name.endsWith('.blockmap'))")
    expect(src).not.toContain('fs.statSync(file).size')
  })
})
