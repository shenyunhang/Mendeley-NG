/**
 * A seventy-second pass: the one-line attribute room reaches the last
 * component-side exits (catalogue cells, result cards, the reader's link /
 * annotation / citation tooltips and four App badges), the smoke pre-run
 * instance check gets a clock and an honest failure arm, and the packaging
 * launcher gets a watchdog with a workflow-level second door. Pure rules,
 * source guards and one small on-disk asset fixture: no browser, no Electron
 * window, no real library file, no real network.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'

import { MAX_DIALOG_TEXT } from '../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../shared/skipSample'
import { version } from '../package.json'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const app = () => readAppSource(read)
const table = () => read('src/components/DocTable.tsx')
const results = () => read('src/components/SearchResults.tsx')
const viewer = () => read('src/components/PdfViewer.tsx')
const smoke = () => read('electron/main/smoke.ts')
const installer = () => read('scripts/package-installer.mjs')
const assets = () => read('scripts/verify-release-assets.mjs')
const release = () => read('.github/workflows/release.yml')

describe('the one-line room is the same rule at every exit', () => {
  it('is the dialog-sized room and a plain prefix, never a different text', () => {
    expect(MAX_DIALOG_TEXT).toBe(500)
    expect(boundedSkipSampleName('Deep learning for everyone')).toBe('Deep learning for everyone')
    expect(boundedSkipSampleName('x'.repeat(MAX_DIALOG_TEXT + 40)))
      .toBe('x'.repeat(MAX_DIALOG_TEXT))
    expect(boundedSkipSampleName(undefined)).toBe('')
    expect(boundedSkipSampleName(42)).toBe('')
  })

  it('the catalogue cell keeps its visible text and bounds both attributes', () => {
    const src = table()
    expect(src).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    expect(src).toContain('const text = c.text(d, t, citationCounts)')
    expect(src).toContain('const shownText = boundedSkipSampleName(text)')
    expect(src).toContain('aria-label={shownText}')
    expect(src).toContain('title={shownText}')
    expect(src).toContain('{text}')
    // The summary projection additionally bounds each author/venue fragment before joining.
    expect(src).toContain(".map(value => boundedSkipSampleName(value ?? ''))")
    expect(src).toContain('className="summary-byline" title={byline}')
    expect(src.match(/boundedSkipSampleName/g)).toHaveLength(3)
    expect(src).toContain('boundedVirtualCssPx(size, true)')
    expect(src).toContain('columnHeadLabelTable(defs, t)')
  })

  it('the result card bounds three hover strings but keeps every Runs child', () => {
    const src = results()
    expect(src).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    expect(src).toContain('const shownTitle = boundedSkipSampleName(partsToPlainText(m.title))')
    expect(src).toContain('const shownAuthors = boundedSkipSampleName(')
    expect(src).toContain('partsToPlainText(m.authors)')
    expect(src).toContain('title={shownTitle}')
    expect(src).toContain('title={shownAuthors}')
    expect(src).toContain('title={`${f.label} ${boundedSkipSampleName(partsToPlainText(f.parts))}`}')
    expect(src).toContain('<Runs parts={m.title} />')
    expect(src).toContain('<Runs parts={m.authors} />')
    expect(src).toContain('<span className="res-src"> · {m.source}</span>')
    expect(src).toContain('style={resultCardStyle(size, start)}')
    expect(src.match(/boundedSkipSampleName/g)).toHaveLength(4)
  })

  it('the reader bounds link, annotation and citation tooltips only', () => {
    const src = viewer()
    expect(src).toContain("import { boundedSkipSampleName } from '../../shared/skipSample'")
    expect(src).toContain("title: boundedSkipSampleName(own.title) })")
    expect(src).toContain("title={boundedSkipSampleName(a.note || a.text || t('高亮'))}")
    expect(src).toContain('title={boundedSkipSampleName(it.text)}')
    expect(src).toContain('title={boundedSkipSampleName(it.doc.title)}')
    expect(src).toContain('value={citeCardCopyText([it])}')
    expect(src).toContain('annotationDotColor(a.color)')
    expect(src).toContain("{a.note || a.text || t(a.type === 'note' ? '笔记' : '高亮')}")
    expect(src.match(/boundedSkipSampleName/g)).toHaveLength(5)
  })

  it('the deliberate full-value exits are left alone', () => {
    // A DOI and a PDF path are answers the reader copies or hovers to read in
    // full; a 500-character prefix would turn them into a different answer.
    expect(read('src/components/AddByIdView.tsx')).toContain('className="t" title={f.query}')
    expect(read('src/components/Settings.tsx')).toContain('title={pdfDir || t(\'未设置\')}')
    expect(read('src/components/RowMenu.tsx')).toContain('className="row-menu-head" title={head}')
    expect(read('src/lib/columns.ts')).toContain("text: (d, t) => d.title || t('(无标题)')")
    expect(read('src/lib/columns.ts')).toContain("text: (d) => (d.tags ?? []).join(', ')")
  })

  it('the App badges and folder tooltip keep the full-value copy buttons', () => {
    const src = app()
    expect(src).toContain("import { boundedSkipSampleName } from '../shared/skipSample'")
    expect(src).toContain('className="badge" title={boundedSkipSampleName(selected.title)}')
    expect(src).toContain('title={boundedSkipSampleName(p.doc.title)}')
    expect(src).toContain('className="badge" title={boundedSkipSampleName(selected.citation_key)}')
    expect(src).toContain('name: boundedSkipSampleName(currentFolder.name)')
    expect(src).toContain("translator('移出「{name}」', { name: currentFolder.name })")
    expect(src).toContain('{clampText(selected.citation_key, 60)}')
    expect(src).toContain('{clampText(selected.title ?? translator(\'无标题\'), 60)}')
    expect(src).toContain('value={selected.citation_key}')
    expect(src.match(/import \{ boundedSkipSampleName \} from/g)).toHaveLength(3)
    expect(src.match(/boundedSkipSampleName\(/g)).toHaveLength(4)
  })
})

describe('the smoke instance check refuses instead of guessing', () => {
  it('bounds the one OS call the check owns', () => {
    const src = smoke()
    expect(src).toContain('const SMOKE_TASKLIST_TIMEOUT_MS = 30_000')
    expect(src).toContain('const SMOKE_TASKLIST_MAX_BUFFER = 8 * 1024 * 1024')
    expect(src).toContain('timeout: SMOKE_TASKLIST_TIMEOUT_MS')
    expect(src).toContain('maxBuffer: SMOKE_TASKLIST_MAX_BUFFER')
    expect(src).toContain('windowsHide: true')
    const check = src.slice(src.indexOf('function otherInstanceRunning()'), src.indexOf('export async function runSmoke()'))
    expect(check.match(/execSync\(/g)).toHaveLength(1)
  })

  it('a string error code or a killed child is a refusal, not a "no instance"', () => {
    const src = smoke()
    const check = src.slice(src.indexOf('function otherInstanceRunning()'), src.indexOf('export async function runSmoke()'))
    expect(check).toContain('const err = e as NodeJS.ErrnoException & { killed?: boolean }')
    expect(check).toContain("if (err?.killed || typeof err?.code === 'string')")
    expect(check).toContain("throw new Error('无法确认是否有另一份 Mendeley NG 在运行：' + String(e))")
    expect(check).toContain('return null')
    expect(check.indexOf("typeof err?.code === 'string'")).toBeLessThan(check.lastIndexOf('return null'))
    expect(check).toContain("if (process.platform !== 'win32') return null")
  })

  it('the caller still refuses before touching the real data directory', () => {
    const src = smoke()
    expect(src).toContain('const other = otherInstanceRunning()')
    expect(src).toContain('SMOKE_ALLOW_OTHER_INSTANCE')
    expect(src.indexOf('const other = otherInstanceRunning()'))
      .toBeLessThan(src.indexOf('cfgSnapshot = loadConfig()'))
  })
})

describe('the packaging launcher has an answer for a stalled build', () => {
  it('the watchdog is unref-ed and cleared on both exit arms', () => {
    const src = installer()
    expect(src).toContain('const PACKAGE_TIMEOUT_MS = 45 * 60 * 1000')
    expect(src).toContain('const watchdog = setTimeout(() => {')
    expect(src).toContain('child.kill()')
    expect(src).toContain('watchdog.unref?.()')
    expect(src.match(/clearTimeout\(watchdog\)/g)).toHaveLength(2)
    expect(src).toContain('forwardSignals(child)')
    expect(src).toContain("args.push('--publish', 'never')")
    expect(src.indexOf('const watchdog = setTimeout')).toBeLessThan(src.indexOf('child.on(\'close\''))
  })

  it('every release job and the CI matrix have a second door', () => {
    const src = release()
    const gate = src.slice(src.indexOf('\n  gate:'), src.indexOf('\n  package:'))
    const job = src.slice(src.indexOf('\n  package:'), src.indexOf('\n  publish:'))
    const publish = src.slice(src.indexOf('\n  publish:'))
    expect(gate).toContain('timeout-minutes: 30')
    expect(job).toContain('timeout-minutes: 60')
    expect(publish).toContain('timeout-minutes: 30')
    expect(job).toContain('node scripts/package-installer.mjs ${{ matrix.platform }}')
    expect(src.match(/timeout-minutes:/g)).toHaveLength(3)
    expect(read('.github/workflows/ci.yml')).toContain('timeout-minutes: 45')
    // The workflow door must outlast the script door, or it would cut a
    // packaging run that is still inside its declared budget.
    expect(60).toBeGreaterThan(45)
  })
})

describe('the asset gate asks the filesystem once per name', () => {
  it('exists() and the stray-installer pass share one stat cache', () => {
    const src = assets()
    expect(src).toContain('const statCache = new Map()')
    expect(src).toContain('const statOf = (name) => {')
    expect(src).toContain('if (statCache.has(name)) return statCache.get(name)')
    expect(src).toContain('statCache.set(name, stat)')
    expect(src).toContain('const stat = statOf(name)')
    expect(src).toContain('statOf(name)?.isFile()')
    expect(src).not.toContain('fs.existsSync')
    expect(src.match(/fs\.statSync\(/g)).toHaveLength(1)
    expect(src).toContain('const dirNames = fs.readdirSync(directory)')
    expect(src).toContain("const found = dirNames.filter((name) => name.endsWith('.blockmap'))")
  })

  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })
  const fixture = () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'asset-stat-room-'))
    dirs.push(dir)
    const name = `Mendeley-NG-${version}-Setup.exe`
    fs.writeFileSync(path.join(dir, 'latest.yml'), [
      'version: ' + version,
      'files:',
      '  - url: ' + name,
      '    sha512: x',
      '    size: 4',
      'path: ' + name,
      'sha512: x',
      ''
    ].join(String.fromCharCode(10)))
    fs.writeFileSync(path.join(dir, name), 'abcd')
    fs.writeFileSync(path.join(dir, name + '.blockmap'), 'abcd')
    return { dir, name }
  }
  const check = (dir: string) => spawnSync(process.execPath,
    ['scripts/verify-release-assets.mjs', 'windows', dir],
    { cwd: ROOT, encoding: 'utf8' })

  it('a complete asset set still passes', () => {
    const { dir } = fixture()
    const r = check(dir)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('OK')
  })

  it('a missing installer is still named as missing', () => {
    const { dir, name } = fixture()
    fs.unlinkSync(path.join(dir, name))
    const r = check(dir)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('missing or empty')
  })

  it('a stray installer is still refused after the expected ones were stat-ed', () => {
    const { dir } = fixture()
    fs.writeFileSync(path.join(dir, 'Mendeley-NG-0.0.0-Setup.exe'), 'abcd')
    const r = check(dir)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('unexpected installer')
  })

  it('--list still prints nothing but the exact expected paths', () => {
    const { dir, name } = fixture()
    const r = spawnSync(process.execPath,
      ['scripts/verify-release-assets.mjs', 'windows', '--list', dir],
      { cwd: ROOT, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = r.stdout.trim().split(/\r?\n/)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('latest.yml')
    expect(lines[1]).toContain(name)
    expect(lines[2]).toContain(name + '.blockmap')
  })
})
