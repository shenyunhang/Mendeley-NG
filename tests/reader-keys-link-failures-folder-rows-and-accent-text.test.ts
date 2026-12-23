/**
 * This round's surfaces: one table for the reading pane's keys, the fatal
 * answer a dead link used to give, the paint records of a reloaded PDF, the
 * three element trees a keystroke used to rebuild in the details pane, and
 * one text token that clears the light theme's contrast floor. Pure rules are
 * compared against the exact inline expression they replaced; the rest are
 * wiring, CSS and dictionary guards.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { paneAccessibleKeys, panePageForKey, type PaneKey } from '../src/lib/readerKeyNavigation'
import { translate, translatedKeys } from '../src/lib/i18n'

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

const viewer = () => read('src/components/PdfViewer.tsx')
const panel = () => read('src/components/DetailsPanel.tsx')
const hook = () => read('src/lib/hooks/useContinuousPages.ts')
const css = (name: string) => read(`src/styles/${name}.css`)

describe('the reading pane answers every key the README promises', () => {
  /** The handler before it had a table, verbatim: five keys shared one +1
   *  expression, ArrowLeft had no branch, and ArrowRight answered in the
   *  continuous column despite the comment above it. */
  const oldPanePageForKey = (
    key: string,
    shiftKey: boolean,
    current: number,
    numPages: number,
    continuous: boolean
  ): number | null => {
    if (key === 'Home') return 1
    if (key === 'End') return numPages || 1
    if (key === 'PageDown' || key === ' ' || key === 'ArrowRight') {
      return current + (key === ' ' && shiftKey ? -1 : 1)
    }
    if (key === 'PageUp') return current - 1
    if (!continuous && (key === 'ArrowDown' || key === 'ArrowUp')) {
      return current + (key === 'ArrowDown' ? 1 : -1)
    }
    return null
  }

  const keys = [
    'Home', 'End', 'PageDown', 'PageUp', ' ', 'ArrowLeft', 'ArrowRight',
    'ArrowDown', 'ArrowUp', 'Escape', 'a'
  ]

  it('agrees with the old expression everywhere the old one was right', () => {
    for (const key of keys) {
      for (const shiftKey of [false, true]) {
        for (const current of [1, 2, 17, 0]) {
          for (const numPages of [0, 1, 24]) {
            for (const continuous of [false, true]) {
              const e: PaneKey = { key, shiftKey }
              const old = oldPanePageForKey(key, shiftKey, current, numPages, continuous)
              const next = panePageForKey(e, current, numPages, continuous)
              const intentional =
                (key === 'ArrowLeft' && !continuous) ||
                (key === 'ArrowRight' && continuous)
              if (intentional) continue
              expect(next, `${key}/${shiftKey}/${current}/${numPages}/${continuous}`).toBe(old)
            }
          }
        }
      }
    }
  })

  it('adds the missing back direction and leaves the column arrows to the browser', () => {
    for (const current of [1, 2, 17]) {
      expect(panePageForKey({ key: 'ArrowLeft' }, current, 24, false)).toBe(current - 1)
      expect(panePageForKey({ key: 'ArrowRight' }, current, 24, false)).toBe(current + 1)
    }
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(panePageForKey({ key }, 7, 24, true)).toBeNull()
    }
    expect(panePageForKey({ key: ' ', shiftKey: true }, 7, 24, false)).toBe(6)
    expect(panePageForKey({ key: ' ' }, 7, 24, false)).toBe(8)
    expect(panePageForKey({ key: 'End' }, 7, 0, false)).toBe(1)
    expect(panePageForKey({ key: 'Escape' }, 7, 24, false)).toBeNull()
  })

  it('is wired as the pane one key table and advertised to assistive tech', () => {
    const src = viewer()
    expect(src).toContain("import { paneAccessibleKeys, panePageForKey } from '../lib/readerKeyNavigation'")
    expect(src).toContain('panePageForKey(e, pageRef.current, numPages, continuous)')
    expect(src).toContain('aria-keyshortcuts={paneAccessibleKeys(continuous)}')
    expect(paneAccessibleKeys(false)).toBe('PageUp PageDown Space Shift+Space ArrowLeft ArrowRight ArrowUp ArrowDown Home End')
    expect(paneAccessibleKeys(true)).toBe('PageUp PageDown Space Shift+Space Home End')
    expect(src).not.toContain("else if (e.key === 'PageDown'")
    expect(read('tsconfig.node.json')).toContain('"src/lib/readerKeyNavigation.ts"')
  })

  it('reports a dead link in the dismissible line, not the fatal pane', () => {
    const src = viewer()
    expect(src).toContain("'打开链接失败', t, setMsg")
    expect(src).not.toContain("'打开链接失败', t, setErr")
    expect(src).toContain('className="pdf-msg"')
    expect(src).toContain('{t(\'PDF 打开失败。\')}')
    expect(read('tests/renderer-cost-and-answers.test.ts')).toContain("'打开链接失败', t, setMsg")
  })
})

describe('a reloaded PDF cannot keep the old column paint records', () => {
  it('invalidates them on the pdf.js proxy as well as the file path', () => {
    const src = hook()
    expect(src).toContain('}, [o.docKey, pdf])')
    const effect = src.slice(src.indexOf('}, [o.docKey, pdf])') - 320, src.indexOf('}, [o.docKey, pdf])'))
    expect(effect).toContain('forgetPaints()')
    expect(effect).toContain('jump.current = null')
    expect(effect).toContain('setPaintFailure(null)')
  })

  it('drops the paint record when the text layer fails, so retry really draws', () => {
    const body = hook().slice(hook().indexOf('const paintPage = useCallback('))
    const textLayer = body.indexOf('await drawTextLayer(pg, viewport, contLayer.current.get(n))')
    const recorded = body.indexOf('painted.current.set(n, k)')
    const dropped = body.indexOf('painted.current.delete(n)')
    expect(textLayer).toBeGreaterThan(-1)
    expect(recorded).toBeLessThan(textLayer)
    expect(dropped).toBeGreaterThan(textLayer)
    expect(body.slice(dropped)).toContain('throw e')
    expect(body).toContain('if (!current()) return')
    expect(body).toContain('if (current()) painted.current.delete(n)')
    expect(body).toContain('mayCommitPaint(')
  })

  it('the existing recovery guard follows the new dependency shape', () => {
    expect(read('tests/continuous-paint-recovery.test.ts')).toContain("'}, [o.docKey, pdf])'")
  })
})

describe('the details pane rebuilds only what a keystroke can change', () => {
  it('keeps three element trees behind memo boundaries', () => {
    const src = panel()
    for (const name of ['sourceLinkNodes', 'folderChipNodes', 'folderOptionNodes']) {
      expect(src).toContain(`const ${name} = useMemo(`)
    }
    expect(src).toContain('[sourceLinks, t, onErr]')
    expect(src).toContain('[folderChoices, folderBusy, toggleFolder, t]')
    expect(src).toContain('[folderChoices]')
    expect(src).toContain('<div className="source-links">{sourceLinkNodes}</div>')
    expect(src).toContain('<div className="folder-chips">{folderChipNodes}</div>')
    expect(src).toContain('{folderOptionNodes}')
    // The old inline maps are still in the file, but now behind useMemo:
    // the source-link guard keeps looking for their exact strings.
    expect(src).toContain('sourceLinks.map((link, index) =>')
    expect(src).toContain('() => window.api.openExternal(link.url),')
  })

  it('gives the folder patch one gate, one ceiling and one honest busy state', () => {
    const src = panel()
    expect(src).toContain('const [folderBusy, setFolderBusy] = useState(false)')
    expect(src).toContain('const folderActionLive = useRef<')
    expect(src).toContain('folderActionLive.current = async (fid, has) =>')
    expect(src).toContain('raceWithTimeout(onToggleFolder(fid, has), IPC_CLOUD_ACTION_TIMEOUT_MS)')
    expect(src).toContain('onToggleFolder: (folderId: string, has: boolean) => Promise<void>')
    expect(src).toContain('const toggleFolder = useCallback(')
    expect(src).toContain('aria-busy={folderBusy || undefined}')
    expect(src).toContain('disabled={folderBusy}')
    expect(src).toContain("className=\"sr-only\" role=\"status\"")
    expect(src).toContain("t('正在更新文件夹…')")
    expect(src).toContain("friendlyError(e, t('修改文件夹归属失败'), t)")
    expect(src).toContain('scope.current.isCurrent(id, at)')
  })

  it('says the busy sentence in both languages', () => {
    expect(translatedKeys()).toContain('正在更新文件夹…')
    expect(translate('zh', '正在更新文件夹…')).toBe('正在更新文件夹…')
    expect(translate('en', '正在更新文件夹…')).toBe('Updating folders…')
    expect(translate('en', '修改文件夹归属失败')).toBe('Could not change which folders this paper belongs to')
  })
})

/** WCAG relative luminance and contrast ratio on sRGB hex colours. */
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}
function ratio(a: string, b: string): number {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function blend(fg: string, bg: string, alpha: number): string {
  return '#' + [1, 3, 5].map((i) => {
    const f = parseInt(fg.slice(i, i + 2), 16)
    const b = parseInt(bg.slice(i, i + 2), 16)
    return Math.round(f * alpha + b * (1 - alpha)).toString(16).padStart(2, '0')
  }).join('')
}

describe('accent-coloured text clears 4.5:1 on every light press surface', () => {
  const base = css('base')
  const lightBlock = base.slice(base.indexOf(":root[data-theme='light']"), base.indexOf('color-scheme: light;'))
  const old = '#1d6fb8'
  const text = '#175f9e'
  /** resting wash on --surface, --panel-head, hover and active button */
  const wells = ['#f8fcff', '#f1f8ff', '#d5e6f8', '#c5dcf2']

  it('the token exists in both themes and keeps --accent itself untouched', () => {
    expect(base).toContain('--accent-text: var(--accent);')
    expect(lightBlock).toContain('--accent-text: #175f9e;')
    expect(lightBlock).toContain('--accent: #1d6fb8;')
    expect(base.indexOf('--accent-text')).toBeLessThan(base.indexOf(':root[data-theme'))
  })

  it('the old text failed and the new one passes', () => {
    for (const well of wells) {
      const surface = well === '#f8fcff' || well === '#f1f8ff'
        ? blend(old, well, 0.10)
        : well
      expect(ratio(old, surface), `old/${well}`).toBeLessThan(4.5)
      expect(ratio(text, surface), `new/${well}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('primary buttons, the reading CTA, source links and badges use it', () => {
    const primary = base.slice(base.indexOf('button.primary {')).split('}')[0]!
    expect(primary).toContain('color: var(--accent-text)')
    expect(css('layout').slice(css('layout').indexOf('.toolbar > .reading-button {')).split('}')[0]!)
      .toContain('color: var(--accent-text)')
    // .source-link-row .source-link is a separate flex rule added earlier;
    // anchor on the line start so the contrast check reads the real rule.
    expect(css('details').slice(css('details').indexOf('\n.source-link {')).split('}')[0]!)
      .toContain('color: var(--accent-text)')
    const results = css('results')
    expect(results.slice(results.lastIndexOf('.badge {')).split('}')[0]!)
      .toContain('color: var(--accent-text)')
    // Borders and rings keep the calibrated accent: only text moved.
    expect(primary).toContain('border-color: var(--accent)')
    expect(css('statusbar')).toContain('inset 2px 0 0 var(--accent)')
  })
})

describe('the fifth coarse-pointer pass covers the find row and the details pane', () => {
  const coarse = css('first-run').slice(css('first-run').indexOf('@media (pointer: coarse)'))
  const added = coarse.slice(coarse.indexOf('.pdf-find button,'))

  it('gives the real buttons both dimensions and the shrinkable ones height', () => {
    expect(added).toContain('.pdf-find button,')
    expect(added).toContain('.meta-actions button {')
    expect(added).toContain('min-height: 44px;')
    expect(added).toContain('min-width: 44px;')
    for (const selector of [
      '.pdf-find input', '.field-select', '.source-link',
      '.flag-row label'
    ]) {
      expect(added).toContain(selector)
    }
  })

  it('keeps the original height-only group free of a min-width', () => {
    const group = coarse.slice(
      coarse.indexOf('.paper-tab-label,'),
      coarse.indexOf('.pdf-bar,')
    )
    expect(group).toContain('min-height: 44px')
    expect(group).not.toContain('min-width: 44px')
    expect(group).toContain('.dupe-group .trash-row-open {')
  })

  it('sizes the native checkbox and contains the find row overscroll', () => {
    expect(added).toContain(".flag-row input[type='checkbox']")
    expect(added).toContain('width: 24px;')
    expect(added).toContain('height: 24px;')
    expect(added).toContain('.pdf-find {')
    expect(added).toContain('overscroll-behavior-x: contain;')
    expect(added).toContain('align-items: center;')
  })
})
