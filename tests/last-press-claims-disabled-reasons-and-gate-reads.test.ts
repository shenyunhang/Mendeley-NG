/**
 * A seventy-fourth pass: the synchronous press-claim rule reaches the last
 * two async entrances (a duplicate merge and the two no-PDF download
 * actions), one disabled bulk button finally says why, and the two release
 * gates that still read the same bytes twice share one answer. Pure rules,
 * source guards and script text: no browser, no Electron window, no real
 * library, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPressClaim } from '../src/lib/pressClaim'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')
const dupes = () => read('src/components/DupesView.tsx')
const viewer = () => read('src/components/PdfViewer.tsx')
const imp = () => read('src/components/ImportView.tsx')
const verifyBuild = () => read('scripts/verify-build.mjs')
const verifyManifest = () => read('scripts/verify-update-manifest.mjs')

const between = (src: string, from: string, to: string): string => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  expect(a, `missing ${from}`).toBeGreaterThan(-1)
  expect(b, `missing ${to} after ${from}`).toBeGreaterThan(a)
  return src.slice(a, b)
}

describe('the shared claim owns one asynchronous run', () => {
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

  it('two claims over the same entry point are independent', () => {
    const a = createPressClaim()
    const b = createPressClaim()
    expect(a.claim()).toBe(true)
    expect(b.claim()).toBe(true)
    a.release()
    expect(a.claim()).toBe(true)
    expect(b.claim()).toBe(false)
  })
})

describe('a duplicate merge writes to the cloud once per press', () => {
  it('the group button and the fault retry share one ref claim', () => {
    const src = dupes()
    expect(src).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(src).toContain('const mergeClaim = useRef(createPressClaim())')
    expect((src.match(/if \(!mergeClaim\.current\.claim\(\)\) return/g) ?? [])).toHaveLength(1)
    expect((src.match(/mergeClaim\.current\.release\(\)/g) ?? [])).toHaveLength(1)
  })

  it('the claim sits behind the state guard and ahead of the busy write', () => {
    const merge = between(dupes(),
      'const attemptMerge = async (g: DupeGroup, keeper: Doc) => {',
      '/** The list actually on screen')
    expect(merge.indexOf('if (busy !== null) return')).toBeLessThan(
      merge.indexOf('if (!mergeClaim.current.claim()) return')
    )
    expect(merge.indexOf('if (!mergeClaim.current.claim()) return')).toBeLessThan(
      merge.indexOf('setBusy(g.key)')
    )
    expect(merge.indexOf('mergeClaim.current.release()')).toBeGreaterThan(
      merge.indexOf('} finally {')
    )
    // The pane-unmount gate still owns only the React state, not the ref.
    expect(merge.indexOf('mergeClaim.current.release()')).toBeLessThan(
      merge.indexOf('if (alive.current) setBusy(null)')
    )
  })

  it('the retry path, the tail gate and the busy button stay intact', () => {
    const src = dupes()
    expect(src).toContain('const attemptMerge = async (g: DupeGroup, keeper: Doc) =>')
    expect(src).toContain('retry: () => { void attemptMerge(g, keeper).catch((err) => ignoreFailure(FAILURE.mergeAnswerTail, err)) }')
    expect(src).toContain('onClick={() => { void attemptMerge(g, keeper).catch((e) => ignoreFailure(FAILURE.mergeAnswerTail, e)) }}')
    expect(src).toContain('if (!alive.current) return')
    expect(src).toContain('disabled={busy !== null}')
    expect(src).toContain('aria-busy={busy === g.key || undefined}')
  })

  it('the retry button says it is busy and cannot start a third batch', () => {
    const banner = between(dupes(), '<div className="refs-error"', '<button className="mini-btn" onClick={() => setMergeError(null)}>')
    expect(banner).toContain('onClick={mergeError.retry}')
    expect(banner).toContain('disabled={busy !== null}')
    expect(banner).toContain('aria-busy={busy !== null || undefined}')
  })
})

describe('the two no-PDF actions claim before they await', () => {
  it('the download has a claim behind its state guard', () => {
    const src = viewer()
    expect(src).toContain("import { createPressClaim } from '../lib/pressClaim'")
    expect(src).toContain('const downloadClaim = useRef(createPressClaim())')
    const download = between(src, 'const download = async () => {', 'if (!doc.localPdf) {')
    expect(download.indexOf('if (busy) return')).toBeLessThan(
      download.indexOf('if (!downloadClaim.current.claim()) return')
    )
    expect(download.indexOf('if (!downloadClaim.current.claim()) return')).toBeLessThan(
      download.indexOf('setBusy(true)')
    )
    expect(download).toContain('try {')
    expect(download).toContain('catch (e)')
    expect(download).toContain('finally')
    expect(download.indexOf('downloadClaim.current.release()')).toBeGreaterThan(
      download.indexOf('} finally {')
    )
    expect(download.indexOf('downloadClaim.current.release()')).toBeLessThan(
      download.indexOf('if (current()) setBusy(false)')
    )
    expect(download).toContain('window.api.downloadPdf(id), IPC_PDF_DOWNLOAD_TIMEOUT_MS')
  })

  it('the credential import has its own claim and keeps the epoch gates', () => {
    const src = viewer()
    expect(src).toContain('const tokenClaim = useRef(createPressClaim())')
    const onClick = between(src, 'onClick={async () => {', "t(importingToken ? '导入中…'")
    expect(onClick.indexOf('if (!tokenClaim.current.claim()) return')).toBeLessThan(
      onClick.indexOf('setImportingToken(true)')
    )
    expect(onClick.indexOf('tokenClaim.current.release()')).toBeGreaterThan(
      onClick.indexOf('} finally {')
    )
    expect(onClick.indexOf('tokenClaim.current.release()')).toBeLessThan(
      onClick.indexOf('if (current()) setImportingToken(false)')
    )
    expect(onClick).toContain('void download()')
    expect(onClick).toContain('const r = await userDialogAnswer(window.api.importToken())')
    // The epoch rule is unchanged: exactly four late-answer early exits.
    expect((src.match(/if \(!current\(\)\) return/g) ?? [])).toHaveLength(4)
    expect(src).toContain('if (current()) setBusy(false)')
    expect(src).toContain('if (current()) setImportingToken(false)')
  })

  it('the copy card and the busy attributes still read their own gates', () => {
    const src = viewer()
    expect(src).toContain('citeCopyGate.current.claim()')
    expect(src).toContain('citeCopyGate.current.release()')
    expect(src).toContain('aria-busy={busy}')
    expect(src).toContain('aria-busy={importingToken}')
  })
})

describe('the last silent disabled bulk button', () => {
  it('取消选择 announces the busy state and gives the same reason', () => {
    const src = imp()
    const button = between(src, "title={busy ? t('导入中…') : t('全选不会勾选已判为重复的条目')}", "{t('取消选择')}")
    expect(button).toContain('onClick={selectNone}')
    expect(button).toContain('aria-busy={busy || undefined}')
    expect(button).toContain("title={busy ? t('导入中…') : undefined}")
  })

  it('the pane-head sibling buttons keep their own busy declarations', () => {
    const src = imp()
    expect(src).toContain('aria-busy={stopping || undefined}')
    expect(src).toContain('aria-busy={busy || undefined}')
    expect(src).toContain("title={busy ? t('停止导入并关闭') : undefined}")
  })

  it('the reason reuses a key that is translated in both languages', () => {
    const i18n = read('src/lib/i18n.ts')
    expect(i18n).toContain("'导入中…'")
    expect(i18n).toContain('Importing')
    const src = imp()
    expect(src).toContain('const selectNone = useCallback(')
    expect(src).toContain("title={busy ? t('导入中…') : t('全选不会勾选已判为重复的条目')}")
  })
})

describe('the two release gates read each answer once', () => {
  it('verify-build feeds the same bytes to the size check and the ESM check', () => {
    const src = verifyBuild()
    expect(src).toContain("const bytes = ref.endsWith('.js') ? fs.readFileSync(file) : null")
    expect(src).toContain('const size = bytes ? bytes.length : declared')
    expect(src).toContain('if (declared > MAX_VERIFY_BUILD_BUNDLE_BYTES) fail(')
    expect(src).toContain('{ input: bytes, stdio: \'pipe\', timeout: 30000 }')
    expect((src.match(/fs\.readFileSync\(file\)/g) ?? [])).toHaveLength(1)
    expect((src.match(/timeout: 30000/g) ?? [])).toHaveLength(2)
    expect(src).toContain("if (!(size > 0)) fail(file + ' is empty')")
    expect(src).toContain("console.log('renderer ESM --check OK  ' + path.relative(root, file) + ' (' + size + ' bytes)')")
  })

  it('verify-update-manifest parses the bytes it just measured', () => {
    const src = verifyManifest()
    expect(src).toContain('mapBytes = await readFile(path.join(directory, mapName))')
    expect(src).toContain('if (mapBytes.length <= 0) throw new Error(`Empty blockmap: ${mapName}`)')
    expect(src).toContain('blockmap = parseBlockmap(mapBytes)')
    expect(src).toContain('Verified ${mapName} (${mapBytes.length} bytes')
    expect(src).not.toContain('mapStat')
    expect((src.match(/readFile\(path\.join\(directory, mapName\)\)/g) ?? [])).toHaveLength(1)
    for (const message of ['Missing blockmap:', 'Invalid blockmap:', 'Blockmap size mismatch:']) {
      expect(src).toContain(message)
    }
    // The installer branch still stats its own file once.
    expect(src).toContain('await lstat(file)')
  })
})
