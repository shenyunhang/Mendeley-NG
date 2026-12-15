import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  candidateScoreLabel,
  candidateSourceLabel,
  candidateTypeLabel
} from '../src/lib/candidateLabels'
import { DOC_TYPES, DOC_TYPE_LABELS } from '../src/lib/doctypes'
import { makeTranslator, translatedKeys } from '../src/lib/i18n'

const zh = makeTranslator('zh')
const en = makeTranslator('en')
const keys = new Set(translatedKeys())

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
const read = (p: string): string =>
  fs.readFileSync(path.join(repoRoot(), p), 'utf-8').replace(/\r\n/g, '\n')

describe('catalogue vocabulary becomes readable labels', () => {
  it('names every source the lookup can return instead of printing an enum', () => {
    expect(candidateSourceLabel('catalog', zh)).toBe('Mendeley 目录')
    expect(candidateSourceLabel('crossref-doi', zh)).toBe('Crossref DOI')
    expect(candidateSourceLabel('crossref', zh)).toBe('Crossref 标题')
    expect(candidateSourceLabel('arxiv', zh)).toBe('arXiv')
    expect(candidateSourceLabel('brand-new-catalogue', zh)).toBe('其他来源')
    expect(candidateSourceLabel('catalog', en)).toBe('Mendeley catalogue')
    expect(candidateSourceLabel('crossref', en)).toBe('Crossref title')
    expect(candidateSourceLabel('brand-new-catalogue', en)).toBe('Other source')
  })

  it('every type label has an English answer and the Chinese answer is unchanged', () => {
    for (const type of DOC_TYPES) {
      const label = candidateTypeLabel(type, zh)
      expect(label).toBe(DOC_TYPE_LABELS[type])
      expect(keys.has(label), label).toBe(true)
      expect(en(label)).not.toBe(label)
    }
    expect(candidateTypeLabel(undefined, zh)).toBe('')
  })

  it('a bare ratio becomes a named number in both languages', () => {
    expect(candidateScoreLabel(0.8734, zh)).toBe('匹配度 0.87')
    expect(candidateScoreLabel(0.8734, en)).toBe('Match 0.87')
  })

  it('all three views use the labels rather than the raw values', () => {
    const add = read('src/components/AddByIdView.tsx')
    const panel = read('src/components/DetailsPanel.tsx')
    const imp = read('src/components/ImportView.tsx')
    const trash = read('src/components/TrashedDocPanel.tsx')
    expect(panel).toContain('candidateSourceLabel(c.from, t)')
    expect(panel).toContain('candidateScoreLabel(c.score, t)')
    expect(panel).not.toContain('{c.score.toFixed(2)}')
    expect(add).toContain('candidateSourceLabel(c.from, t)')
    expect(add).toContain('candidateTypeLabel(c.patch.type, t)')
    expect(imp).toContain('candidateTypeLabel(e.type, t)')
    expect(trash).toContain('candidateTypeLabel(doc.type, t)')
    expect(imp).not.toContain('<span className="badge">{e.type}</span>')
  })
})

describe('the finished import cannot be imported twice', () => {
  it('keeps only the failed rows selected and marks the ones that landed', () => {
    const src = read('src/components/ImportView.tsx')
    expect(src).toContain('const failedIndexes = tried.filter((_, i) => answers[i] === null)')
    expect(src).toContain('setPicked([...failedIndexes, ...picked.slice(attempted)])')
    expect(src).toContain('setImported((old) => [...old, ...landedIndexes])')
    // The row boundary receives the two booleans a press can change.
    expect(src).toContain('disabled={busy || imported}')
    expect(src).toContain('imported={importedSet.has(i)}')
    expect(read('src/lib/importRowLabels.ts')).toContain("t('已导入')")
    expect(src).toContain('} finally {')
    expect(keys.has('已导入')).toBe(true)
  })

  it('the two busy buttons name the phase that is actually running', () => {
    const src = read('src/components/AddByIdView.tsx')
    expect(src).toContain("progress?.phase === 'add' ? t('添加中…')")
    expect(src).toContain("progress?.phase === 'resolve' ? t('查询中…')")
    expect(src).not.toContain("busy ? t('添加中…')")
    expect(src).not.toContain("busy ? t('查询中…')")
  })

  it('an unknown index status is a loading state, not a conclusion', () => {
    const src = read('src/components/RefsView.tsx')
    expect(src).toContain('{!building && !status && error ? (')
    expect(src).toContain(') : !building && !status ? (')
    expect(src).toContain("t('正在读取索引状态…')")
    expect(src).not.toContain(": '…'")
    expect(keys.has('正在读取索引状态…')).toBe(true)
    expect(keys.has('读取需要一点时间，长时间没有结果会给出重试按钮。')).toBe(true)
    expect(keys.has('索引状态没读出来。')).toBe(true)
  })

  it('the two small close buttons stay on the 26px baseline', () => {
    for (const [file, selector] of [
      ['src/styles/results.css', '.err-close {'],
      ['src/styles/panes.css', '.paper-tab-close {']
    ]) {
      const css = read(file)
      const block = css.slice(css.indexOf(selector)).slice(0, 220)
      expect(block).toContain('min-height: 26px')
      expect(block).toContain('min-width: 26px')
    }
  })
})
