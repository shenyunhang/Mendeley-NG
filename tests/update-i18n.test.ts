/**
 * Guards for the two i18n fixes that are easy to regress:
 *  - updateLine must hand back a dictionary key + vars, never a finished
 *    Chinese sentence (otherwise English mode silently shows Chinese again);
 *  - rendering that key through the Chinese translator must reproduce the
 *    exact sentences the old implementation returned.
 */
import { describe, expect, it } from 'vitest'

import { makeTranslator, translatedKeys } from '../src/lib/i18n'
import { updateLine } from '../src/lib/updateText'
import type { UpdateState } from '../shared/types'

const zh = makeTranslator('zh')
const en = makeTranslator('en')

const state = (
  phase: UpdateState['phase'],
  extra: Partial<UpdateState> = {}
): UpdateState => ({ phase, ...extra })

/** State, current version, and the exact Chinese line the old code produced. */
const cases: { s: UpdateState; current: string; chinese: string }[] = [
  { s: state('checking'), current: '1.0.0', chinese: '检查更新…（当前 1.0.0）' },
  { s: state('checking'), current: '', chinese: '检查更新…' },
  {
    s: state('available', { version: '2.0.0' }),
    current: '1.0.0',
    chinese: '新版本 2.0.0（当前 1.0.0），在「更多」或设置里下载'
  },
  {
    s: state('available', { version: '2.0.0' }),
    current: '',
    chinese: '发现新版本 2.0.0，在「更多」或设置里下载'
  },
  { s: state('not-available'), current: '1.0.0', chinese: '已是最新版本（当前 1.0.0）' },
  { s: state('not-available'), current: '', chinese: '已是最新版本' },
  {
    s: state('downloading', { version: '2.0.0', percent: 42 }),
    current: '1.0.0',
    chinese: '下载 2.0.0 42%'
  },
  {
    s: state('downloading', { percent: 42 }),
    current: '1.0.0',
    chinese: '下载中 42%'
  },
  {
    s: state('downloaded', { version: '2.0.0' }),
    current: '1.0.0',
    chinese: '2.0.0 已就绪（当前 1.0.0），重启安装'
  },
  {
    s: state('downloaded', { version: '2.0.0' }),
    current: '',
    chinese: '2.0.0 已就绪，重启安装'
  },
  { s: state('downloaded'), current: '', chinese: '安装并重启…' },
  {
    s: state('error', { message: 'network down' }),
    current: '1.0.0',
    chinese: '更新失败：network down'
  },
  { s: state('error'), current: '1.0.0', chinese: '更新失败：未知错误' },
  {
    s: state('unsupported', { message: 'portable build' }),
    current: '1.0.0',
    chinese: 'portable build'
  },
  { s: state('unsupported'), current: '1.0.0', chinese: '当前环境不支持更新' }
]

describe('updateLine keys survive translation', () => {
  it('is a key + vars object, never a finished sentence', () => {
    for (const { s, current } of cases) {
      const line = updateLine(s, current)
      expect(line).not.toBeNull()
      expect(typeof line).toBe('object')
      expect(typeof line!.key).toBe('string')
    }
  })

  it('Chinese mode reproduces every old line byte for byte', () => {
    for (const { s, current, chinese } of cases) {
      const line = updateLine(s, current)!
      expect(zh(line.key, line.vars), line.key).toBe(chinese)
    }
  })

  it('every fixed template has an English entry', () => {
    const keys = new Set(translatedKeys())
    for (const { s, current } of cases) {
      const line = updateLine(s, current)!
      // '{message}' is the runtime string itself, not a translation key.
      if (line.key === '{message}') continue
      expect(keys.has(line.key), line.key).toBe(true)
    }
  })

  it('English mode no longer leaks the Chinese sentence for fixed templates', () => {
    for (const { s, current } of cases) {
      const line = updateLine(s, current)!
      if (line.key === '{message}') continue
      // A runtime value (an error message, the fallback 未知错误) is allowed
      // to fall back to its original Chinese; only the template is translated.
      const runtimeChinese = Object.values(line.vars ?? {}).some((v) =>
        /[\u4e00-\u9fff]/.test(String(v))
      )
      if (runtimeChinese) continue
      expect(en(line.key, line.vars), line.key).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

describe('the eight placeholder keys are real dictionary keys', () => {
  const templates = [
    '撤销：{label}',
    '{filtered} / {total} 篇',
    '更新到 {version}',
    '带走这 {n} 篇…',
    '按{label}排',
    '索引中 {pct}%',
    '{n} 条结果',
    '批量修改 {n} 条的字段'
  ]

  it('each is translated and keeps its placeholder name', () => {
    const keys = new Set(translatedKeys())
    for (const k of templates) {
      expect(keys.has(k), k).toBe(true)
      const english = en(k)
      expect(english, k).not.toBe(k)
      for (const placeholder of k.match(/\{\w+\}/g) ?? []) {
        expect(english, k).toContain(placeholder)
      }
    }
  })

  it('Chinese mode interpolates them without changing the wording', () => {
    expect(zh('{n} 条结果', { n: 3 })).toBe('3 条结果')
    expect(zh('索引中 {pct}%', { pct: 42 })).toBe('索引中 42%')
    expect(zh('批量修改 {n} 条的字段', { n: 5 })).toBe('批量修改 5 条的字段')
  })
})
