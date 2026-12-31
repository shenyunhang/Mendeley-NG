/**
 * A sixty-fourth pass: the cloud-id *shape* reaches the paging producers, the
 * diagnostic samples and the stop button stop being unbounded, and every OS
 * call in the release toolchain gets the same clock. Pure rules plus source
 * guards and injected page doubles: no browser, no Electron window, no real
 * network, no real git/gh/spctl/unzip call.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { collectFileDocumentIds, type FilePageRow } from '../shared/filePages'
import { isCloudAnswerAllowed, isCloudIdAllowed, MAX_CLOUD_ID_LENGTH } from '../shared/ipcInputCaps'
import { collectPaged } from '../shared/paged'
import { formatFileNames, IMPORT_NAMES_SHOWN } from '../src/lib/importPdfBatch'
import { overlayHitStyle } from '../src/lib/annotationOverlay'
import { createPressClaim } from '../src/lib/pressClaim'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const CLOCK_OFF = { timeoutMs: Infinity }

describe('a paged row id is a cloud id, not just a short string', () => {
  it('drops a row whose id would address a different endpoint but keeps its sibling', async () => {
    const rows = await collectPaged<{ id?: string }>(
      async () => [{ id: 'good-1' }, { id: '../documents' }, { id: 'good-2' }],
      3, 1, undefined, CLOCK_OFF
    )
    expect(rows.map((r) => r.id)).toEqual(['good-1', 'good-2'])
  })

  it('refuses query, fragment and leading-dot shapes at the same door', async () => {
    const bad = ['a?limit=200', 'a#x', '.hidden', 'a/b']
    expect(bad.every((id) => !isCloudIdAllowed(id))).toBe(true)
    expect(isCloudIdAllowed('')).toBe(false)
    const rows = await collectPaged<{ id?: string }>(
      async () => bad.map((id) => ({ id })).concat({ id: 'ok_1' }),
      8, 1, undefined, CLOCK_OFF
    )
    expect(rows.map((r) => r.id)).toEqual(['ok_1'])
  })

  it('stops the walk on a short but out-of-shape marker, keeping honest rows', async () => {
    const markers: (string | undefined)[] = []
    const pages: { id?: string }[][] = [
      [{ id: 'a-1' }, { id: '../next' }],
      [{ id: 'should-not-arrive' }]
    ]
    let n = 0
    const rows = await collectPaged<{ id?: string }>(
      async (marker) => {
        markers.push(marker)
        return pages[n++]
      },
      2, 5, undefined, CLOCK_OFF
    )
    expect(rows.map((r) => r.id)).toEqual(['a-1'])
    expect(markers).toEqual([undefined])
  })

  it('still walks a real UUID-shaped marker for as many pages as the server has', async () => {
    const markers: (string | undefined)[] = []
    let n = 0
    const rows = await collectPaged<{ id?: string }>(
      async (marker) => {
        markers.push(marker)
        n += 1
        return n === 1 ? [{ id: '0f8fad5b-d9cb-469f-a165-70867728950e' }] : [{ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }]
      },
      1, 2, undefined, CLOCK_OFF
    )
    expect(rows).toHaveLength(2)
    expect(markers).toEqual([undefined, '0f8fad5b-d9cb-469f-a165-70867728950e'])
  })

  it('asks the shared predicate in the shared walker, not a private copy', () => {
    const paged = read('shared/paged.ts')
    expect(paged).toContain('import { isCloudAnswerAllowed, isCloudIdAllowed }')
    expect(paged).toContain('const rowIdAllowed = (r: T): boolean => !r.id || isCloudIdAllowed(r.id)')
    expect(paged).toContain('if (!isCloudIdAllowed(next)) break')
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH))).toBe(true)
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH + 1))).toBe(false)
  })
})

describe('the /files observer uses the same domain for document ids', () => {
  it('skips an out-of-shape document_id without losing the valid ones', async () => {
    const page: FilePageRow[] = [
      { id: 'f-1', document_id: 'doc-1' },
      { id: 'f-2', document_id: '../documents/other' },
      { id: 'f-3', document_id: 'doc-3' }
    ]
    const ids = await collectFileDocumentIds(async () => page, 3, 1, CLOCK_OFF)
    expect([...ids]).toEqual(['doc-1', 'doc-3'])
  })

  it('keeps the observer gate ahead of the Set insertion', () => {
    const files = read('shared/filePages.ts')
    expect(files).toContain('import { isCloudIdAllowed }')
    expect(files).toContain('if (!isCloudIdAllowed(row.document_id)) continue')
    expect(files.indexOf('if (!isCloudIdAllowed(row.document_id)) continue'))
      .toBeLessThan(files.indexOf('ids.add(row.document_id)'))
  })
})

describe('the remaining answer exits and diagnostic samples stay bounded', () => {
  it('fileHash asks the same shape door fileMeta asks', () => {
    const src = read('electron/main/mendeley.ts')
    expect(src.indexOf('if (!isCloudAnswerAllowed(files?.[0] ?? null)) return null'))
      .toBeLessThan(src.indexOf('const hash = files?.[0]?.filehash ?? null'))
    expect(src).toContain('return isFileHashAllowed(hash) ? hash : null')
    expect(isCloudAnswerAllowed({ filehash: 'a'.repeat(300 * 1024) })).toBe(false)
    expect(isCloudAnswerAllowed({ filehash: 'abc' })).toBe(true)
  })

  it('formatFileNames turns a whole-library failure list into a readable sample', () => {
    const failed = Array.from({ length: 5000 }, (_, i) => `paper-${i}.pdf`)
    expect(formatFileNames(failed)).toBe('paper-0.pdf、paper-1.pdf、paper-2.pdf… +4997')
    expect(formatFileNames(failed).length).toBeLessThan(80)
    expect(IMPORT_NAMES_SHOWN).toBe(3)
  })

  it('both stale failure banners use that sample and never join the whole list', () => {
    const app = readAppSource(read)
    // Build the escaped newline instead of writing it in a toContain arg:
    // tests/title-bar-theme.test.ts scans every test source for a literal
    // backslash-n inside a guard string (Windows CRLF checkout).
    const escapedNL = String.fromCharCode(92) + 'n'
    expect(app).toContain("' + formatFileNames(failed)")
    expect(app).toContain('setErr(lines.concat(formatFileNames(failed)).join(')
    // The third is the PDF-import batch banner this rule already used.
    expect((app.match(/formatFileNames\(failed\)/g) ?? [])).toHaveLength(3)
    expect(app.includes("failed.join('" + escapedNL + "')")).toBe(false)
    expect(app.includes('lines.concat(failed)')).toBe(false)
  })
})

describe('the fifth stop channel and the paper-facing selected ring', () => {
  it('a press claim is synchronous and released exactly once', () => {
    const claim = createPressClaim()
    expect(claim.claim()).toBe(true)
    expect(claim.claim()).toBe(false)
    claim.release()
    expect(claim.claim()).toBe(true)
    claim.release()
    claim.release()
  })

  it('the full-text stop button claims before sending and releases in the same finally', () => {
    const hook = read('src/lib/hooks/useFullText.ts')
    const arm = hook.slice(hook.indexOf('const cancel = useCallback('), hook.indexOf('/** The index goes,'))
    expect(arm.indexOf('if (canceling) return')).toBeLessThan(arm.indexOf('if (!cancelClaim.current.claim()) return'))
    expect(arm.indexOf('if (!cancelClaim.current.claim()) return'))
      .toBeLessThan(arm.indexOf('commandEpoch.current.send()'))
    expect(arm).toContain('.finally(() => {')
    expect(arm.indexOf('cancelClaim.current.release()'))
      .toBeGreaterThan(arm.indexOf('.finally(() => {'))
    expect(arm.indexOf('setCanceling(false)'))
      .toBeGreaterThan(arm.indexOf('cancelClaim.current.release()'))
    expect(hook).toContain("import { createPressClaim } from '../pressClaim'")
  })

  it('the selected ring uses the calibrated paper token in both themes', () => {
    const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.04 }
    expect(overlayHitStyle(rect, '#8ed6f5', true).boxShadow).toBe('0 0 0 1px var(--paper-ring)')
    expect(overlayHitStyle(rect, '#8ed6f5', false).boxShadow).toBeUndefined()
    const base = read('src/styles/base.css')
    expect((base.match(/--paper-ring: #175f9e;/g) ?? [])).toHaveLength(2)
  })

  it('the folder drag payload is checked before either onMove call', () => {
    const tree = read('src/components/FolderTree.tsx')
    expect(tree).toContain('function draggedFolder(dt: DataTransfer): string | null')
    expect(tree).toContain('return isCloudIdAllowed(id) ? id : null')
    expect((tree.match(/draggedFolder\(e\.dataTransfer\)/g) ?? [])).toHaveLength(2)
    expect(tree).not.toContain("const folderId = e.dataTransfer.getData('text/folder-id')")
  })
})

describe('every OS call in the release toolchain has a clock or a ceiling', () => {
  it('the tag gate clocks git fetch and every other git call through its helper', () => {
    const src = read('scripts/verify-release-tag.mjs')
    const helper = src.slice(src.indexOf('const git = ('), src.indexOf('// The checkout already fetches'))
    expect(helper).toContain('timeout: 30000')
    expect(src).toContain('timeout: 30000')
    expect(src.indexOf("git('fetch'")).toBeGreaterThan(src.indexOf('const git = ('))
  })

  it('verify-build clocks both node --check children', () => {
    const src = read('scripts/verify-build.mjs')
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
    expect(src.indexOf("execFileSync(process.execPath, ['--check', file], { stdio: 'pipe', timeout: 30000 })"))
      .toBeGreaterThan(-1)
  })

  it('the demo launcher kills a stalled packaged app and clears its clock', () => {
    const src = read('scripts/demo.mjs')
    expect(src).toContain("console.error('[demo] timed out after 180s')")
    expect(src).toContain('}, 180000)')
    expect(src).toContain('timer.unref()')
    expect(src.indexOf('clearTimeout(timer)')).toBeGreaterThan(src.indexOf('const code = await new Promise'))
  })

  it('the signing gate bounds its unzip walk and keeps its three OS clocks', () => {
    const src = read('scripts/signcheck.mjs')
    expect(src).toContain('const MAX_SIGNCHECK_DIRS = 512')
    expect(src).toContain('const MAX_SIGNCHECK_APPS = 8')
    expect(src).toContain('while (pending.length > 0 && visited < MAX_SIGNCHECK_DIRS)')
    expect(src).not.toContain('apps.push(...findApps(full))')
    expect((src.match(/timeout: OS_CALL_TIMEOUT_MS/g) ?? [])).toHaveLength(3)
  })
})
