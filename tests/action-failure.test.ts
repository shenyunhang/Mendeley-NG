import { describe, expect, it } from 'vitest'

import {
  classifyActionFailure,
  describeActionFailure,
  failureDetail,
  friendlyError
} from '../src/lib/actionFailure'
import { makeTranslator } from '../src/lib/i18n'

const zh = makeTranslator('zh')
const en = makeTranslator('en')

describe('a failed action is described by cause, not by its raw text', () => {
  it.each([
    ['fetch failed', 'network'],
    ['getaddrinfo ENOTFOUND api.mendeley.com', 'network'],
    ['ECONNRESET', 'network'],
    ['The operation was aborted due to timeout', 'network'],
    ['TimeoutError: signal timed out', 'network'],
    ['request timed out', 'network'],
    ['401 no_token', 'auth'],
    ['token refresh failed: 400 invalid_grant', 'auth'],
    ['ENOENT: no such file or directory', 'file'],
    ['ENOSPC: no space left on device', 'file'],
    ['InvalidPasswordException', 'other'],
    ['', 'other']
  ] as const)('classifies %s as %s', (message, kind) => {
    expect(classifyActionFailure(message)).toBe(kind)
  })

  it('reads the message out of an Error and out of an { error } reply', () => {
    expect(failureDetail(new Error('ECONNREFUSED'))).toBe('ECONNREFUSED')
    expect(failureDetail({ error: 'ENOENT' })).toBe('ENOENT')
    expect(failureDetail(null)).toBe('')
    expect(classifyActionFailure({ error: new Error('fetch failed') })).toBe('network')
  })

  it('never puts the technical text into the visible line', () => {
    for (const raw of ['ENOENT: library.json', 'fetch failed', '401 no_token', 'weird']) {
      const text = describeActionFailure(raw, zh)
      expect(text).not.toContain(raw)
      expect(text).not.toMatch(/ENOENT|fetch failed|no_token/)
    }
    expect(describeActionFailure('weird', zh)).toBe('操作没能完成，请稍后重试。')
    expect(friendlyError('ENOENT', '导出失败', zh)).toBe(
      '导出失败：文件读写失败，请检查文件权限或磁盘空间后重试。'
    )
  })

  it('follows the interface language', () => {
    expect(describeActionFailure('fetch failed', en)).toBe(
      'Could not reach the network. Check your connection and retry.'
    )
    expect(describeActionFailure('401', en)).toContain('authorization expired')
  })

  it('separates the two halves with a colon from that language', () => {
    expect(friendlyError('ENOENT', en('导出失败'), en)).toBe(
      'Export failed: A file could not be read or written. Check permissions or free disk space and retry.'
    )
    expect(friendlyError('ENOENT', '导出失败', zh)).toContain('导出失败：')
    expect(friendlyError('ENOENT', en('导出失败'), en)).not.toContain('：')
  })
})
