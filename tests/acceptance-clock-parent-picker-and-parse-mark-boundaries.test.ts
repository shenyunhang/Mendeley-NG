/**
 * A seventy-sixth pass: the offline acceptance clock really claims its
 * timeout, the last unparented OS dialog follows its four siblings, BibTeX
 * body walks stop being quadratic and unbounded, and the remaining answer
 * shapes (refresh token, index offset, release asset list) get the same
 * domain as their callers. Pure rules, source guards and workflow text:
 * no browser, no Electron window, no real library, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { markSnippet } from '../src/lib/snippetMarks'
import { parseBibtex } from '../src/lib/importText'
import { MAX_IMPORT_RECORD_CHARS, MAX_IMPORT_TEXT_ENTRIES } from '../shared/importFileRules'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const smoke = () => read('scripts/smoke-update-schedule.mjs')
const importRules = () => read('shared/importFileRules.ts')
const importText = () => read('src/lib/importText.ts')
const system = () => read('electron/main/ipc/system.ts')
const windowSrc = () => read('electron/main/window.ts')
const entry = () => read('src/main.tsx')
const checkApi = () => read('scripts/check-api.mjs')
const marks = () => read('src/lib/snippetMarks.ts')
const assets = () => read('scripts/verify-release-assets.mjs')
const release = () => read('.github/workflows/release.yml')

const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  expect(a, `missing ${from}`).toBeGreaterThan(-1)
  expect(b, `missing ${to} after ${from}`).toBeGreaterThan(a)
  return src.slice(a, b)
}

describe('the offline acceptance clock owns its own verdict', () => {
  it('the timer sets the flag that close reads, and error no longer does', () => {
    const src = smoke()
    expect(src).toContain('const stop = () => { timedOut = true; child.kill() }')
    expect(src).toContain('resolve(signal || timedOut ? 1 : (c ?? 1))')
    const clock = between(src, 'const stop = () =>', 'const code = await new Promise')
    expect(clock).toContain('timed out after 180s')
    expect(clock).toContain('stop()')
    expect(clock).toContain('timer.unref()')
    expect(clock).not.toContain('child.on(')
    expect(src).not.toContain("child.on('error', onTimeout)")
    expect(src).toContain('clearTimeout(timer)')
    expect(src).toContain('forwardSignals(child)')
  })

  it('the flag is declared before the clock that writes it', () => {
    const src = smoke()
    expect(src.indexOf('let timedOut = false')).toBeLessThan(src.indexOf('const stop = () =>'))
    expect(src.indexOf('const stop = () =>')).toBeLessThan(src.indexOf('const timer = setTimeout'))
    expect(src).toContain('180000')
    expect(src).toContain('result file already exists')
  })
})

describe('BibTeX body walks are linear and local', () => {
  it('shares the parity rule with bibFields and the room with the shared constants', () => {
    const src = importText()
    expect(src).toContain('MAX_IMPORT_RECORD_CHARS, MAX_IMPORT_TEXT_ENTRIES')
    expect(src).not.toContain('function isEscaped')
    expect((src.match(/slashes % 2 === 1/g) ?? [])).toHaveLength(2)
    expect((src.match(/slashes = ch === '\\\\' \? slashes \+ 1 : 0/g) ?? [])).toHaveLength(2)
    expect(src).toContain('const bodyEnd = Math.min(text.length, start + MAX_IMPORT_RECORD_CHARS)')
    expect(src).toContain('while (i < bodyEnd && depth > 0)')
    expect(src).toContain('while (out.length < MAX_IMPORT_TEXT_ENTRIES && (m = re.exec(text)))')
    expect(src).toContain('re.lastIndex = i')
    expect(importRules()).toContain('export const MAX_IMPORT_RECORD_CHARS = 256 * 1024')
    expect(MAX_IMPORT_RECORD_CHARS).toBe(256 * 1024)
    expect(MAX_IMPORT_TEXT_ENTRIES).toBe(20_000)
  })

  it('a run of literal backslashes no longer hides the closing brace', () => {
    const slashes = '\\'.repeat(20_000)
    const entries = parseBibtex(`@misc{bad, title = {C:${slashes}}, year = {2001}}`)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.year).toBe(2001)
    // Even parity: the brace is a delimiter, so the record closes here.
    expect(entries[0]!.title).toBeTruthy()
  })

  it('an unclosed record does not swallow the next good one', () => {
    const broken = `@misc{bad, title = {${'x'.repeat(MAX_IMPORT_RECORD_CHARS + 64)}`
    const good = '@article{good, title={After}}'
    const entries = parseBibtex(`${broken} ${good}`)
    // The broken walk stops at its own room; the header search resumes after
    // it and still reads the good record that follows.
    expect(entries).toHaveLength(1)
    expect(entries[0]!.title).toBe('After')
    expect(parseBibtex('@misc{bad, title = {broken}')).toEqual([])
    expect(parseBibtex(good)[0]!.title).toBe('After')
  })

  it('the ordinary escaped-brace round trip is unchanged', () => {
    const entries = parseBibtex('@misc{bad, title = {C:\\\\}, year = {2001}}')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.title).toBe('C:\\')
    expect(entries[0]!.year).toBe(2001)
  })
})

describe('the last OS dialog is owned by the window', () => {
  it('binds the picker to the main window and keeps the no-window shape', () => {
    const src = system()
    const picker = between(src, "ipcMain.handle('dialog:openFiles'", "if (r.canceled")
    expect(picker).toContain('const options: Electron.OpenDialogOptions = {')
    expect(picker).toContain('const parent = getWin()')
    expect(picker).toContain('await dialog.showOpenDialog(parent, options)')
    expect(picker).toContain('await dialog.showOpenDialog(options)')
    expect(picker).toContain("dialogLabel(labels?.all, '参考文献与 PDF')")
    expect(picker).toContain("dialogLabel(labels?.pdf, 'PDF')")
    expect(picker).toContain("dialogLabel(labels?.references, '参考文献')")
    expect(picker.indexOf('const parent = getWin()')).toBeLessThan(picker.indexOf('const r = parent'))
  })

  it('restores geometry against the work area, not the whole display', () => {
    const src = windowSrc()
    expect(src).toContain('const a = d.workArea ?? d.bounds')
    expect(src).toContain('if (!b || !validWindow(b)) return null')
    expect(src).toContain('const enough = 64')
    const reach = between(src, 'screen.getAllDisplays().some', '? w')
    expect(reach.indexOf('d.workArea')).toBeLessThan(reach.indexOf('Math.min(w.x + w.width'))
  })
})

describe('preview stand-in and data-layer answer shapes', () => {
  it('the read-only proxy answers symbol probes before coercing them', () => {
    const src = entry()
    const trap = between(src, 'w.api = new Proxy(named,', 'installPreviewFallback()')
    expect(trap).toContain('get(target, key: string | symbol)')
    expect(trap).toContain("if (typeof key !== 'string') return undefined")
    expect(trap).toContain('if (/^on[A-Z]/.test(key))')
    expect(trap.indexOf("if (typeof key !== 'string') return undefined"))
      .toBeLessThan(trap.indexOf('if (/^on[A-Z]/.test(key))'))
    expect(src).toContain('<React.StrictMode>')
  })

  it('check-api refuses a missing token before sending Bearer undefined', () => {
    const src = checkApi()
    expect(src).toContain('function usableToken(value)')
    expect(src).toContain("console.error('check-api 失败: token 文件里没有可用的 access_token')")
    const refreshArm = between(src, "const fresh = await refresh()", "console.log('   refresh OK")
    expect(refreshArm).toContain('if (!usableToken(fresh?.access_token))')
    expect(refreshArm).toContain('process.exitCode = 1')
    expect(refreshArm.indexOf('if (!usableToken(fresh?.access_token))'))
      .toBeLessThan(refreshArm.indexOf('token = fresh.access_token'))
    expect(src.indexOf('if (!usableToken(token))'))
      .toBeLessThan(src.indexOf("let r = await get('/documents'"))
  })

  it('a non-finite index offset falls back to the honest indexOf mark', () => {
    const text = 'a short text about qwen agents'
    const fallback = markSnippet(text, 'qwen', Infinity, 3)
    expect(fallback.find((p) => p.hit)?.t).toBe('qwen')
    expect(markSnippet(text, 'qwen', 1.5, 3).find((p) => p.hit)?.t).toBe('qwen')
    expect(markSnippet(text, 'qwen', undefined, undefined).find((p) => p.hit)?.t).toBe('qwen')
    expect(markSnippet(text, 'qwen', text.indexOf('qwen'), 4).find((p) => p.hit)?.t).toBe('qwen')
    const src = marks()
    expect(src).toContain('Number.isSafeInteger(matchOffset)')
    expect(src).toContain('Number.isSafeInteger(matchLength)')
    expect(src).not.toContain('typeof matchOffset')
    expect(src).toContain('const q = normaliseQuery(query)')
  })
})

describe('the release asset list is a checked contract', () => {
  it('an empty list or a break in a name fails before stdout is polluted', () => {
    const src = assets()
    expect(src).toContain("if (!expectedFiles.length) fail('empty asset list')")
    expect(src).toContain('lines.some((line) => /[\\r\\n]/.test(line))')
    const tail = src.slice(src.indexOf('if (listMode) {'))
    expect(tail).toContain('console.log(lines.join(')
    expect(tail).toContain("fail('asset path contains a line break')")
    expect(tail.indexOf("if (!expectedFiles.length) fail('empty asset list')"))
      .toBeLessThan(tail.indexOf('console.log(lines.join('))
  })

  it('the publish job refuses an empty mapfile before hashing', () => {
    const src = release()
    const attach = between(src, 'file_list=$(node scripts/verify-release-assets.mjs all --list)',
      'printf ')
    expect(attach).toContain('mapfile -t files <<< "$file_list"')
    expect(attach).toContain('[ "${#files[@]}" -eq 0 ]')
    expect(attach).toContain('[ -z "${files[0]}" ]')
    expect(attach).toContain('exit 1')
    expect(attach.indexOf('mapfile -t files')).toBeLessThan(attach.indexOf('[ "${#files[@]}" -eq 0 ]'))
  })
})
