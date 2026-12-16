import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { translate, translatedKeys } from '../src/lib/i18n'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

describe('a continuous page that fails to draw', () => {
  const hook = read('src/lib/hooks/useContinuousPages.ts')
  const viewer = read('src/components/PdfViewer.tsx')
  const css = read('src/styles/first-run.css')

  it('is reported instead of swallowed by an empty catch', () => {
    expect(hook).toContain('const [paintFailure, setPaintFailure] = useState<number | null>(null)')
    expect(hook).toContain("console.warn('[mendeley-ng] continuous page paint:', n, e)")
    expect(hook).not.toContain('/* a page that fails to paint stays blank until it is scrolled to */')
    expect(hook).toContain('.then(')
    expect(hook).toContain('(f) => (f === null ? n : Math.min(f, n))')
  })

  it('goes away when a later pass draws that page', () => {
    expect(hook).toContain('setPaintFailure((f) => (f === n ? null : f))')
    expect(hook).toContain('if (!alive.current || !gens.current.paintIsWanted(g)) return')
    expect(hook).toContain('setPaintFailure(null)')
    expect(hook).toContain('repaintVisible(scaleRef.current)')
  })

  it('cancelling or leaving the reader invalidates answers still in flight', () => {
    expect(hook).toContain('gens.current.invalidatePaint()')
    expect(hook).toContain('const g = gens.current.paintAtStart()')
    expect(hook).toContain('useEffect(() => () => forgetPaints(), [])')
    expect((hook.match(/if \(!alive\.current \|\| !gens\.current\.paintIsWanted\(g\)\) return/g) ?? []).length).toBe(2)
  })

  it('does not survive a new document or a new zoom', () => {
    const docEffect = hook.slice(hook.indexOf('}, [o.docKey, pdf])') - 260, hook.indexOf('}, [o.docKey, pdf])'))
    expect(docEffect).toContain('setPaintFailure(null)')
    expect(docEffect).toContain('forgetPaints()')
    const zoomEffect = hook.slice(hook.indexOf('}, [scale, continuous])') - 2200, hook.indexOf('}, [scale, continuous])'))
    expect(zoomEffect).toContain('forgetPaints()')
    expect(zoomEffect).toContain('setPaintFailure(null)')
  })

  it('offers two real commands in an announced banner', () => {
    expect(viewer).toContain('paintFailure')
    expect(viewer).toContain('retryPaint')
    expect(viewer).toContain('dismissPaintFailure')
    expect(viewer).toContain('<div className="pdf-msg paint-fail" role="alert">')
    expect(viewer).toContain("<button className=\"mini-btn\" onClick={retryPaint}>{t('重试绘制')}</button>")
    expect(viewer).toContain('<button className="mini-btn" onClick={dismissPaintFailure}>')
    expect(read('src/styles/base.css')).toContain('button.mini-btn {')
  })

  it('uses the error colour without borrowing the dismissible line cursor', () => {
    const block = css.slice(css.indexOf('.pdf-msg.paint-fail {'), css.indexOf('.ann-box {'))
    expect(block).toContain('color: var(--err)')
    expect(block).toContain('overflow-wrap: anywhere')
    expect(block).not.toContain('cursor: pointer')
    expect(css.slice(css.indexOf('.pdf-msg {'), css.indexOf('.pdf-msg[tabindex] {')))
      .not.toContain('cursor: pointer')
  })

  it('has a whole-sentence key in both languages', () => {
    expect(translatedKeys()).toContain('第 {n} 页没能显示')
    expect(translate('zh', '第 {n} 页没能显示', { n: 7 })).toBe('第 7 页没能显示')
    expect(translate('en', '第 {n} 页没能显示', { n: 7 })).toBe('Page 7 could not be displayed')
    expect(translate('en', '重试绘制')).toBe('Retry drawing')
    expect(translate('en', '忽略')).toBe('Dismiss')
  })
})
