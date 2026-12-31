/**
 * The interface dictionary uses the Chinese text itself as the key. That is
 * what keeps Chinese mode byte-for-byte identical to the interface the smoke
 * run asserts on, so these cases hold both the translation and the wiring.
 */
import { readAppSource } from './appSource'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_LABEL,
  SKY_MODE_LABEL,
  makeTranslator,
  translate,
  translatedKeys
} from '../src/lib/i18n'

function rootUp(): string {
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
  fs.readFileSync(path.join(rootUp(), p), 'utf-8').replace(/\r\n/g, '\n')

/** Every literal Chinese string passed to a translator in the renderer. */
function translatedLiterals(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf-8')
        const re = /\b(?:t|tr|translator)\(\s*'((?:[^'\\]|\\.)*)'/g
        let match: RegExpExecArray | null
        while ((match = re.exec(text))) out.push(match[1])
      }
    }
  }
  walk(path.join(rootUp(), 'src'))
  return out
}

describe('the translator', () => {
  it('defaults to Chinese and offers exactly the two languages', () => {
    expect(DEFAULT_LANGUAGE).toBe('zh')
    expect(LANGUAGES).toEqual(['zh', 'en'])
    expect(LANGUAGE_LABEL.zh).toBe('中文')
    expect(LANGUAGE_LABEL.en).toBe('English')
  })

  it('returns the Chinese text unchanged in Chinese mode', () => {
    for (const text of ['设置', '语言', '没有匹配的文献', '导入文件…']) {
      expect(translate('zh', text)).toBe(text)
    }
  })

  it('looks up English and leaves untranslated labels readable', () => {
    expect(translate('en', '设置')).toBe('Settings')
    expect(translate('en', '语言')).toBe('Language')
    expect(translate('en', '没有匹配的文献')).toBe('No matching papers')
    expect(translate('en', '一段还没翻的话')).toBe('一段还没翻的话')
  })

  it('翻译星空背景的三档，区分关闭效果和关闭窗口', () => {
    expect(translate('en', '星空背景')).toBe('Starfield background')
    expect(SKY_MODE_LABEL.zh).toEqual({ animated: '动态', still: '静态', off: '关闭' })
    expect(SKY_MODE_LABEL.en).toEqual({ animated: 'Animated', still: 'Static', off: 'Off' })
    expect(translate('en', '关闭')).toBe('Close')
  })

  it('fills placeholders without touching the rest of the sentence', () => {
    expect(translate('zh', '已选 {n} 条', { n: 3 })).toBe('已选 3 条')
    expect(translate('en', '已选 {n} 条', { n: 3 })).toBe('3 selected')
    expect(translate('en', '当前 {version}', { version: '0.1.121' }))
      .toBe('Current 0.1.121')
    // A missing variable must not silently turn into "undefined".
    expect(translate('en', '当前 {version}')).toBe('Current {version}')
  })

  it('the dictionary covers every literal translation call site', () => {
    const keys = new Set(translatedKeys())
    const literals = translatedLiterals().filter((s) => /[\u4e00-\u9fff]/.test(s))
    expect(literals.length).toBeGreaterThan(70)
    for (const text of literals) expect(keys.has(text), text).toBe(true)
  })

  it('covers the counted labels a call site builds from a base plus a suffix', () => {
    const keys = new Set(translatedKeys())
    // rowMenuItems composes these at runtime, so translatedLiterals() above
    // cannot see them. A missing one would leave that menu in Chinese.
    for (const base of ['复制引文', '取消星标', '加星标', '标为已读', '标为未读', '移入回收站']) {
      expect(keys.has(base + '（{n} 条）'), base).toBe(true)
    }
    for (const name of ['设置未能保存', '撤销失败', '改星标失败', '同步失败',
      '建索引失败', '参考文献索引状态读取失败', '参考文献查询失败']) {
      expect(keys.has(name), name).toBe(true)
    }
    // Keys chosen by a ternary or read from a lookup at runtime are invisible
    // to the literal scanner, so they are named here as well.
    for (const name of [
      '同一 DOI', '同一 arXiv id', '标题相同', '不是重复', '撤销「不是重复」',
      '下载中…', '从云端下载 PDF', '显示 PDF 目录', '这个 PDF 没有目录',
      'Mendeley 云端有这篇的附件，可以直接下载。',
      'Mendeley 云端没有这篇的附件，得自己找一份。把 PDF 拖进窗口会新建一条文献，不会挂到当前这条；要给这条补上本地文件，请把它放进设置里的 PDF 目录，文件名按「作者 - 年份 - 标题.pdf」，再在设置里重选一次目录按标题匹配。',
      '拖选即高亮 · 本页 {n} 条', '拖选即选中文字，可以复制 · 本页 {n} 条标注',
      '高亮已开启：在页面上拖选即生成高亮。再点一次关掉，拖选就只是选中文字',
      '开启后，在页面上拖选即生成高亮。关闭时拖选只是选中文字，可以直接复制',
      '笔记', '高亮',
      '退出全文搜索，回到书目字段', '清空搜索',
      '已彻底删除', '已下载', '已修改', '已移入回收站', '已加入文件夹', '已移出文件夹',
      '正在清空回收站', '正在加入文件夹', '正在移出文件夹', '正在移入回收站', '批量修改',
      '正在拉取文献…',
      // The reader-failure conclusion is picked at runtime by
      // readerFailureLine, so the literal scanner cannot see the two keys.
      '这个安装缺少读取 PDF 正文所需的组件，每一篇都会以同样的方式失败，和 PDF 文件本身无关。',
      '读取 PDF 正文的组件没能正常启动，每一篇都会以同样的方式失败，和 PDF 文件本身无关。',
      // The three format titles are picked from a lookup table at runtime by
      // exportFormatTitle, so the literal scanner cannot see them.
      '把当前列表写成 BibTeX 文件，Zotero / JabRef / LaTeX 都能读',
      '把当前列表写成 RIS 文件，EndNote / Papers 一类可以导入',
      '把当前列表写成 EndNote XML 文件',
      // The legal-document labels and the fallback are chosen from
      // EXTRA_TYPE_LABELS / UNKNOWN_TYPE_LABEL at runtime by docTypeLabel.
      '法规', '判例', '法案', '听证记录', '其他类型'
    ]) {
      expect(keys.has(name), name).toBe(true)
    }
  })

  it('a whole sentence with a placeholder reads correctly in both languages', () => {
    const en = makeTranslator('en')
    const zh = makeTranslator('zh')
    expect(zh('彻底删除「{title}」？', { title: '综述' })).toBe('彻底删除「综述」？')
    expect(en('彻底删除「{title}」？', { title: '综述' }))
      .toBe('Delete "综述" permanently?')
    expect(zh('{what} {n} 条，{m} 条失败', { what: '已下载', n: 3, m: 2 }))
      .toBe('已下载 3 条，2 条失败')
    expect(en('{what} {n} 条，{m} 条失败', { what: en('已下载'), n: 3, m: 2 }))
      .toBe('Downloaded: 3 done, 2 failed')
    expect(en('第 {at} 个匹配 · 共 {total} 个', { at: 2, total: 9 }))
      .toBe('Match 2 of 9')
    expect(zh('第 {at} 个匹配 · 共 {total} 个', { at: 2, total: 9 }))
      .toBe('第 2 个匹配 · 共 9 个')
  })

  it('the detector can see a missing key', () => {
    const keys = new Set(translatedKeys())
    expect(keys.has('设置')).toBe(true)
    expect(keys.has('一个不在字典里的词')).toBe(false)
  })

  it('a translator built for one language does not leak into another', () => {
    const zh = makeTranslator('zh')
    const en = makeTranslator('en')
    expect(zh('详情')).toBe('详情')
    expect(en('详情')).toBe('Details')
    expect(zh('详情')).toBe('详情')
  })
})

describe('the language setting is wired end to end', () => {
  it('is a declared, validated config key', () => {
    const policy = read('shared/pathPolicy.ts')
    expect(policy).toContain('language: true')
    expect(policy).toContain("'language',")
    expect(policy).toContain("if (key === 'language' && value !== 'zh' && value !== 'en') continue")
    expect(read('shared/types.ts')).toContain('language?: Language')
  })

  it('hydrates from disk and falls back to Chinese for an old config', () => {
    const hook = read('src/lib/hooks/useConfig.ts')
    expect(hook).toContain("setLanguage(c.language === 'en' ? 'en' : 'zh')")
    expect(hook).toContain('language,')
    expect(hook).toContain('setLanguage,')
  })

  it('puts both choices on the settings sheet and drives the whole window', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain('data-lang-row')
    expect(settings).toContain('data-lang="zh"')
    expect(settings).toContain('data-lang="en"')
    expect(settings).toContain('onLanguage(')
    const app = readAppSource(read)
    expect(app).toContain('I18nProvider translator={translator}')
    expect(app).toContain('makeTranslator(language)')
    expect(app).toContain('writeConfig({ language: next })')
  })

  it('translates the section name used by "go to settings" too', () => {
    const settings = read('src/components/Settings.tsx')
    expect(settings).toContain("=== t(focus)")
    expect(settings).toContain('[focus, t]')
  })
})
