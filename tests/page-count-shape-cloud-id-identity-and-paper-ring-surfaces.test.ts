/**
 * A thirtieth pass: two answers that came back from outside the process were
 * trusted as if they were IPC arguments (pdf.js's `/Pages /Count` and the
 * cloud's own `id`), one in-flight authorization slot shared an answer across
 * different credentials, one local table still materialised its whole object
 * on the read side, and one export payload door let arbitrary row keys through.
 * On the glass, the current-find ring was the last paper-facing --accent edge,
 * three state rules lost to a more specific sibling, and the full-text stop
 * button had no pending answer at all.
 *
 * Pure rules, source-string guards and CSS specificity/contrast arithmetic.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isCloudIdAllowed, isWithinExportPayloadCaps } from '../shared/ipcInputCaps'
import { MAX_LOCAL_READING_ROWS, MAX_LOCAL_ANNOTATION_ROWS } from '../shared/readBudget'
import { MAX_READING_PAGE } from '../shared/readingPage'
import { resultCapLine, resultCapNeutralLine } from '../src/lib/resultCap'
import { makeTranslator } from '../src/lib/i18n'

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const at = css.indexOf(selector)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at) + 1)
}

const refsindex = read('electron/main/refsindex.ts')
const fulltext = read('electron/main/fulltext.ts')
const mendeley = read('electron/main/mendeley.ts')
const auth = read('electron/main/auth.ts')
const store = read('electron/main/store.ts')
const caps = read('shared/ipcInputCaps.ts')
const useFullText = read('src/lib/hooks/useFullText.ts')
const fullTextView = read('src/components/FullTextView.tsx')
const refsView = read('src/components/RefsView.tsx')
const dupesView = read('src/components/DupesView.tsx')
const app = readAppSource(read)
const pdfCss = read('src/styles/pdf.css')
const firstRunCss = read('src/styles/first-run.css')
const statusbarCss = read('src/styles/statusbar.css')
const treeActionsCss = read('src/styles/tree-actions.css')
const panesCss = read('src/styles/panes.css')
const baseCss = read('src/styles/base.css')

describe('a page count parsed out of a PDF cannot own the event loop', () => {
  it('the references tail uses the same shared ceiling as the full-text side', () => {
    expect(MAX_READING_PAGE).toBe(100_000)
    expect(refsindex).toContain("import { MAX_READING_PAGE } from '../../shared/readingPage'")
    const guard = 'if (!Number.isInteger(d.numPages) || d.numPages < 0 || d.numPages > MAX_READING_PAGE) {'
    expect(refsindex).toContain(guard)
    expect(fulltext).toContain(guard)
  })

  it('the refusal happens before the synchronous tail loop', () => {
    const at = refsindex.indexOf('Number.isInteger(d.numPages)')
    const loop = refsindex.indexOf('for (let n = first; n <= d.numPages; n++)')
    expect(at).toBeGreaterThan(-1)
    expect(loop).toBeGreaterThan(at)
    // The shared task owns the worker before the page count is checked.
    const opened = refsindex.indexOf('const d = await task.open(')
    expect(opened).toBeGreaterThan(-1)
    expect(opened).toBeLessThan(at)
    expect(refsindex.indexOf('await task.release()')).toBeGreaterThan(at)
    expect(refsindex.slice(at, at + 200)).toContain("throw new Error('页数异常')")
  })
})

describe('an id returned by the cloud is checked where it becomes a path', () => {
  it('the shared shape rule refuses path and query characters', () => {
    expect(isCloudIdAllowed('f1')).toBe(true)
    expect(isCloudIdAllowed('a-b_c.1')).toBe(true)
    for (const bad of ['', '.hidden', '../documents', 'a/b', 'a?b', 'a#b', 'a%2Fb', 1, null]) {
      expect(isCloudIdAllowed(bad)).toBe(false)
    }
  })

  it('both concatenation sites consult the same rule', () => {
    expect(mendeley).toContain("import { CLOUD_INPUT_REFUSED, isCloudIdAllowed } from '../../shared/ipcInputCaps'")
    const download = mendeley.slice(mendeley.indexOf('async downloadFile('), mendeley.indexOf('async createDocument('))
    expect(download).toContain('if (!isCloudIdAllowed(fileId))')
    expect(download.indexOf('if (!isCloudIdAllowed(fileId))')).toBeLessThan(download.indexOf('let res = await this.send('))
    const patch = mendeley.slice(mendeley.indexOf('async patchDocument('), mendeley.indexOf('async createFolder('))
    expect(patch).toContain('if (!isCloudIdAllowed(id))')
    expect(patch.indexOf('if (!isCloudIdAllowed(id))')).toBeLessThan(patch.indexOf("'PATCH', '/documents/' + id"))
  })
})

describe('an in-flight authorization belongs to one credential pair', () => {
  it('the slot is stamped and the release is by identity', () => {
    expect(auth).toContain('let activeAuth: { key: string; promise: Promise<AuthResult> } | null = null')
    expect(auth).toContain("const key = id + '\\u0000' + secret")
    expect(auth).toContain('if (held.key !== key)')
    expect(auth).toContain('return held.promise')
    expect(auth).toContain('if (activeAuth === slot) activeAuth = null')
    expect(auth.indexOf('} finally {')).toBeLessThan(auth.indexOf('if (activeAuth === slot)'))
  })

  it('the differing pair is refused before a second window opens', () => {
    const body = auth.slice(auth.indexOf('export async function authorize('), auth.indexOf('function openAuthorizationWindow('))
    expect(body.indexOf('if (held.key !== key)')).toBeLessThan(body.indexOf('const run = openAuthorizationWindow'))
    expect(body).toContain("error: '已有授权在进行中'")
    expect(body).not.toContain('return activeAuth')
  })
})

describe('the last unbounded local object read is counted, not materialised', () => {
  it('the reading ceiling matches the annotation table', () => {
    expect(MAX_LOCAL_READING_ROWS).toBe(MAX_LOCAL_ANNOTATION_ROWS)
    expect(MAX_LOCAL_READING_ROWS).toBe(20_000)
  })

  it('both the tolerant read and the fatal write guard use counted traversal', () => {
    const readArm = store.slice(store.indexOf('function readingFromRaw('), store.indexOf('export function loadReading('))
    expect(readArm).toContain('for (const k of Object.keys(raw))')
    expect(readArm).toContain('if (++seen > MAX_LOCAL_READING_ROWS)')
    expect(readArm).not.toContain('Object.entries(raw)')
    // 两个写口与宽容读口复用以上计数遍历；写口必须显式选择严格模式。
    expect(readArm).not.toContain('Object.values(raw)')
    expect(readArm).toContain('function readingFromRaw(raw: unknown, strict = false)')
    expect(readArm).toContain("else if (strict) throw new Error('reading.json 含无效阅读位置，原阅读位置未被替换。')")
    expect(store).toContain('readingFromRaw(readTableJson(readFile()), true)')
    expect(store).toContain('const reading = readingFromRaw(raw, true)')
  })
})

describe('the export payload door bounds its row keys like every sibling door', () => {
  const normal = () => ({
    dir: 'C:\\exports\\library',
    files: [
      { name: 'library.bib', text: '@article{a, title={x}}' },
      { name: 'notes.md', text: '' }
    ],
    copies: [{ from: 'C:\\library\\one.pdf', to: 'pdf/one.pdf' }]
  })

  it('accepts the real two-field rows', () => {
    const p = normal()
    expect(isWithinExportPayloadCaps(p.dir, p.files, p.copies)).toBe(true)
    expect(caps).toContain("keys.every((k) => k === 'name' || k === 'text')")
    expect(caps).toContain("keys.every((k) => k === 'from' || k === 'to')")
  })

  it('refuses extra keys on either row family', () => {
    const p = normal()
    expect(isWithinExportPayloadCaps(p.dir, [{ ...p.files[0], junk: 'x'.repeat(4000) }], p.copies)).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, p.files, [{ ...p.copies[0], junk: { deep: true } }])).toBe(false)
    expect(isWithinExportPayloadCaps(p.dir, [{ ...p.files[0], junk: '' }], [])).toBe(false)
  })
})

describe('the full-text stop button owns a visible pending answer', () => {
  it('the hook holds the flag, refuses a second press and releases in a terminal arm', () => {
    const arm = useFullText.slice(useFullText.indexOf('const cancel = useCallback('), useFullText.indexOf('/** The index goes,'))
    expect(arm).toContain('if (canceling) return')
    expect(arm).toContain('setCanceling(true)')
    expect(arm).toContain('.finally(() => {')
    expect(arm).toContain('cancelClaim.current.release()')
    expect(arm).toContain('setCanceling(false)')
    expect(arm.indexOf('if (canceling) return')).toBeLessThan(arm.indexOf('commandEpoch.current.send()'))
    expect(useFullText).toContain('const [canceling, setCanceling] = useState(false)')
    expect(useFullText).toContain('}, [onError, canceling])')
    const returned = useFullText.slice(useFullText.lastIndexOf('return {'))
    expect(returned).toContain('canceling,')
  })

  it('the pane accepts the flag and matches the references pane language', () => {
    expect(app).toContain('canceling: ftStopping,')
    expect(app).toContain('stopping={ftStopping}')
    expect(fullTextView).toContain('stopping: boolean')
    expect(fullTextView).toContain('disabled={stopping}')
    expect(fullTextView).toContain('aria-busy={stopping || undefined}')
    expect(fullTextView).toContain("{t(stopping ? '正在停止…' : '停止')}")
    expect(refsView).toContain("{t(stopping ? '正在停止…' : '停止')}")
  })

  it('the raw diagnostic is one hover and one press away', () => {
    expect(fullTextView).toContain("import { failureDetail } from '../lib/actionFailure'")
    expect(fullTextView).toContain('const failureDetailText = error === null ? null : failureDetail(error)')
    expect(fullTextView).toContain('title={failureDetailText || undefined}')
    expect(fullTextView).toContain('value={failureDetailText || failureText}')
  })
})

describe('the last paper ring and three lost state rules', () => {
  const luminance = (hex: string): number => {
    const h = hex.replace('#', '')
    const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    const [r, g, b] = ch.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
  }
  const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05)
  }
  const blend = (fg: string, bg: string, alpha: number): string => {
    const f = fg.replace('#', '')
    const g = bg.replace('#', '')
    return '#' + [0, 2, 4]
      .map((i) => Math.round(alpha * parseInt(f.slice(i, i + 2), 16) + (1 - alpha) * parseInt(g.slice(i, i + 2), 16))
        .toString(16).padStart(2, '0'))
      .join('')
  }

  it('the current find hit uses the paper-facing ring, above 3:1 on its wash', () => {
    const cur = rule(pdfCss, '.find-hit.cur {')
    expect(cur).toContain('box-shadow: 0 0 0 1.5px var(--paper-ring)')
    expect(cur).not.toContain('1.5px var(--accent)')
    const wash = blend('#3f8fd8', '#ffffff', 0.6)
    expect(ratio('#175f9e', wash)).toBeGreaterThan(3)
    expect(ratio('#175f9e', '#ffffff')).toBeGreaterThan(3)
    expect(ratio('#1d6fb8', wash)).toBeLessThan(3)
  })

  it('the dismissible message focus matches the shared selector specificity', () => {
    expect(firstRunCss).toContain('.pdf-msg[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {')
    expect(rule(firstRunCss, '.pdf-msg[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {'))
      .toContain('inset 0 0 0 1px var(--focus-ring)')
    expect(statusbarCss).toContain('.status-line[tabindex]:focus-visible:not(.splitter):not(.pdf-pane)')
    expect(baseCss).toContain('[tabindex]:focus-visible:not(.splitter):not(.pdf-pane) {')
  })

  it('a danger button has its own press arm at hover specificity', () => {
    const active = rule(treeActionsCss, 'button.danger:active:not(:disabled) {')
    expect(active).toContain('background: var(--btn-active)')
    expect(active).toContain('border-color: var(--border-active)')
    expect(treeActionsCss.indexOf('button.danger:hover:not(:disabled) {'))
      .toBeLessThan(treeActionsCss.indexOf('button.danger:active:not(:disabled) {'))
  })

  it('the long journal string can shrink again', () => {
    expect(rule(treeActionsCss, '.trash-list .trash-row .n {')).toContain('flex: 0 1 auto')
    expect(rule(treeActionsCss, '.trash-row .n {')).toContain('text-overflow: ellipsis')
  })

  it('the column grip draws the same five-pixel cue for keyboard focus', () => {
    expect(panesCss).toContain('.col-grip:focus-visible::before {')
    const group = panesCss.slice(panesCss.lastIndexOf('.col-grip:hover::before,'), panesCss.indexOf('}', panesCss.lastIndexOf('.col-grip:hover::before,')))
    expect(group).toContain('.col-grip:focus-visible::before')
    expect(group).toContain('width: 5px')
    expect(panesCss).toContain('.col-grip:focus-visible:not(.splitter):not(.pdf-pane) {')
  })
})

describe('a pane with no filter does not advise the reader to narrow one', () => {
  it('the duplicate pane uses the neutral cap line', () => {
    expect(dupesView).toContain('<ResultCapHint total={listedGroups.length} shown={limit} t={t} advice="none" />')
    const t = makeTranslator('zh')
    expect(resultCapNeutralLine(t)).not.toBe(resultCapLine(t))
    expect(resultCapLine(t)).toContain('收窄条件')
    expect(resultCapNeutralLine(t)).not.toContain('收窄条件')
  })
})
