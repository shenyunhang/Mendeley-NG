/**
 * The "open / reveal / copy" boundary: a resolved verdict is as much a
 * failure as a rejected promise, and neither may print the raw Node error.
 */
import { describe, expect, it } from 'vitest'

import {
  openFailureMessage,
  runAcknowledgedAction
} from '../src/lib/openAction'
import { makeTranslator } from '../src/lib/i18n'

const zh = makeTranslator('zh')
const en = makeTranslator('en')

describe('openFailureMessage', () => {
  it('treats ok: true and a true boolean as the only two successes', () => {
    expect(openFailureMessage({ ok: true }, '显示文件失败', zh)).toBeNull()
    expect(openFailureMessage(true, '显示文件失败', zh)).toBeNull()
  })

  it('names a resolved failure and classifies its error', () => {
    expect(openFailureMessage({ ok: false, error: 'ENOENT: no such file' }, '显示文件失败', zh))
      .toBe('显示文件失败：文件读写失败，请检查文件权限或磁盘空间后重试。')
    expect(openFailureMessage({ ok: false, error: 'fetch failed' }, '打开文件失败', en))
      .toBe('Could not open the file: Could not reach the network. Check your connection and retry.')
  })

  it('answers a false clipboard and a missing answer without leaking Node text', () => {
    expect(openFailureMessage(false, '复制失败', zh))
      .toBe('复制失败：操作没能完成，请稍后重试。')
    expect(openFailureMessage(undefined, '打开链接失败', en))
      .toBe('Could not open the link: The action could not be completed. Please retry in a moment.')
  })
})

describe('runAcknowledgedAction', () => {
  it('reports both a rejected channel and a resolved ok: false', async () => {
    const reported: string[] = []
    const logged: string[] = []
    const log = (what: string, detail: string) => logged.push(`${what}: ${detail}`)
    const report = (m: string) => reported.push(m)

    expect(await runAcknowledgedAction(
      () => Promise.reject(new Error('ENOENT: moved')),
      '显示文件失败', zh, report, log
    )).toBe(false)
    expect(await runAcknowledgedAction(
      () => Promise.resolve({ ok: false, error: 'EACCES' }),
      '打开文件失败', zh, report, log
    )).toBe(false)

    expect(reported).toHaveLength(2)
    expect(reported[0]).toContain('文件读写失败')
    expect(reported[1]).toContain('文件读写失败')
    expect(logged).toEqual(['显示文件失败: ENOENT: moved', '打开文件失败: EACCES'])
    expect(reported.join(' ')).not.toContain('ENOENT')
    expect(reported.join(' ')).not.toContain('EACCES')
  })

  it('returns true and stays quiet on success, and works without a reporter', async () => {
    const reported: string[] = []
    const okAction = () => Promise.resolve({ ok: true })
    expect(await runAcknowledgedAction(okAction, '显示文件失败', en, (m) => reported.push(m)))
      .toBe(true)
    expect(await runAcknowledgedAction(() => Promise.resolve(true), '复制失败', en))
      .toBe(true)
    expect(reported).toEqual([])
  })

  it('catches a channel that throws before it can return a promise', async () => {
    const reported: string[] = []
    expect(await runAcknowledgedAction(
      () => { throw new Error('permission denied') },
      '打开链接失败', en, (m) => reported.push(m), () => {}
    )).toBe(false)
    expect(reported[0]).toBe('Could not open the link: The action could not be completed. Please retry in a moment.')
  })
})
