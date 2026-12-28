import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  isAnnotationRowAllowed,
  isAnnotationTableAllowed,
  isCloudIdAllowed,
  MAX_ANNOTATION_ROW_ID_LENGTH,
  MAX_CLOUD_ID_LENGTH
} from '../shared/ipcInputCaps'
import { isAnnotationEditAllowed } from '../shared/annotationEdit'
import { isAnnotationSyncIntentAllowed } from '../shared/annotationSyncIntent'
import {
  classifyActionFailure,
  describeActionFailure,
  failureDetail,
  friendlyError
} from '../src/lib/actionFailure'
import { MAX_IPC_ERROR_TEXT } from '../shared/errorAnswer'

const root = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

/** The shape the scoped edit and the whole-table save both accept. */
const row = (extra: Record<string, unknown> = {}) => ({
  id: 'mark-1',
  docId: 'paper-a',
  page: 3,
  type: 'highlight',
  color: '#ffd54f',
  rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }],
  text: 'a sentence',
  created: '2026-12-14T00:00:00.000Z',
  ...extra
})

const edit = (annotation: Record<string, unknown> = {}) =>
  ({ kind: 'add', docId: 'paper-a', annotation: row(annotation) })

const intent = (cloud: unknown[] = [], uploaded: unknown[] = []) =>
  ({ docId: 'paper-a', cloud, uploaded })

describe('the two local write doors agree with the cloud id domain', () => {
  it('the shape rule itself rejects path-shaped and over-long ids', () => {
    expect(isCloudIdAllowed('c1')).toBe(true)
    expect(isCloudIdAllowed('a1b2-c3d4_5.e6')).toBe(true)
    expect(isCloudIdAllowed('../annotations/x')).toBe(false)
    expect(isCloudIdAllowed('c1?x=1')).toBe(false)
    expect(isCloudIdAllowed('c1#frag')).toBe(false)
    expect(isCloudIdAllowed('.hidden')).toBe(false)
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH))).toBe(true)
    expect(isCloudIdAllowed('a'.repeat(MAX_CLOUD_ID_LENGTH + 1))).toBe(false)
  })

  it('a normal remoteId still passes both write doors', () => {
    const withRemote = row({ remoteId: 'cloud-1' })
    expect(isAnnotationRowAllowed(withRemote)).toBe(true)
    expect(isAnnotationTableAllowed([withRemote])).toBe(true)
    expect(isAnnotationEditAllowed(edit({ remoteId: 'cloud-1' }))).toBe(true)
    expect(isAnnotationRowAllowed(row())).toBe(true)
    expect(isAnnotationEditAllowed(edit())).toBe(true)
  })

  it('refuses an id the delete channel could never act on', () => {
    for (const remoteId of ['../annotations/x', 'c1?x=1', 'c1#frag', '.hidden', 'c/1']) {
      expect(isAnnotationRowAllowed(row({ remoteId }))).toBe(false)
      expect(isAnnotationTableAllowed([row(), row({ remoteId })])).toBe(false)
      expect(isAnnotationEditAllowed(edit({ remoteId }))).toBe(false)
    }
  })

  it('refuses an id that was legal at 4096 characters but not at the cloud cap', () => {
    const long = 'a'.repeat(MAX_CLOUD_ID_LENGTH + 1)
    expect(long.length).toBeLessThan(MAX_ANNOTATION_ROW_ID_LENGTH)
    expect(isAnnotationRowAllowed(row({ remoteId: long }))).toBe(false)
    expect(isAnnotationEditAllowed(edit({ remoteId: long }))).toBe(false)
  })

  it('the sync-intent writer keeps answering the same as before', () => {
    const pos = [{ x: 1, y: 2, w: 3, h: 4, page: 1 }]
    expect(isAnnotationSyncIntentAllowed(intent([], [
      { id: 'a1', remoteId: 'cloud-1', pos }
    ]))).toBe(true)
    expect(isAnnotationSyncIntentAllowed(intent([], [
      { id: 'a1', remoteId: '../x', pos }
    ]))).toBe(false)
  })

  it('all three doors name the same predicate in the source', () => {
    expect(read('shared/ipcInputCaps.ts'))
      .toContain('if (a.remoteId !== undefined && !isCloudIdAllowed(a.remoteId)) return false')
    const editSrc = read('shared/annotationEdit.ts')
    expect(editSrc).toContain('isCloudIdAllowed,')
    expect(editSrc).toContain('if (a.remoteId !== undefined && !isCloudIdAllowed(a.remoteId)) return false')
    // The existing eight-cap literal guard must not drift.
    expect((editSrc.match(/isWithinLength\(/g) ?? [])).toHaveLength(8)
    expect(read('shared/annotationSyncIntent.ts'))
      .toContain('if (!isCloudIdAllowed(row.remoteId)) return false')
  })
})

describe('the cloud annotation list drops unusable ids at the producer', () => {
  it('the filter sits inside listAnnotations and uses the shared id rule', () => {
    const src = read('electron/main/mendeley.ts')
    const from = src.indexOf('async listAnnotations(')
    const to = src.indexOf('async createAnnotation(', from)
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(from)
    const block = src.slice(from, to)
    expect(block).toContain('collectPaged<CloudAnnotation>')
    expect(block).toContain('rows.filter((r) => isCloudIdAllowed(r?.id))')
    expect(block.indexOf('collectPaged<CloudAnnotation>'))
      .toBeLessThan(block.indexOf('rows.filter'))
  })

  it('the same predicate is the one the delete channel reads', () => {
    const src = read('electron/main/mendeley.ts')
    expect(src).toContain("import { CLOUD_INPUT_REFUSED, isCloudIdAllowed } from '../../shared/ipcInputCaps'")
    expect(src).toContain("await this.request('DELETE', '/annotations/' + id")
  })
})

describe('the technical failure detail answers one bounded domain', () => {
  it('ordinary diagnostics keep their exact text', () => {
    expect(failureDetail('ENOENT: library.json')).toBe('ENOENT: library.json')
    expect(failureDetail(new Error('ECONNREFUSED'))).toBe('ECONNREFUSED')
    expect(failureDetail({ error: { error: new Error('fetch failed') } })).toBe('fetch failed')
    expect(failureDetail(null)).toBe('')
    expect(failureDetail(42)).toBe('42')
  })

  it('a wrapped, oversized rejection cannot reach the tooltip or React state whole', () => {
    const huge = `Error invoking remote method 'export:leave': Error: ` +
      'x'.repeat(MAX_IPC_ERROR_TEXT * 8) + ' ENOENT'
    const detail = failureDetail({ error: huge })
    expect(detail.length).toBe(MAX_IPC_ERROR_TEXT)
    expect(detail).toContain("Error invoking remote method 'export:leave'")
    expect(failureDetail(huge).length).toBe(MAX_IPC_ERROR_TEXT)
    expect(detail).not.toContain('ENOENT')
  })

  it('classification still reads its markers from the bounded prefix', () => {
    const prefix = `Error invoking remote method 'library:sync': Error: fetch failed`
    const padded = prefix + ' ' + 'x'.repeat(MAX_IPC_ERROR_TEXT * 4) + ' 401'
    expect(classifyActionFailure(padded)).toBe('network')
    expect(classifyActionFailure(new Error('401 no_token'))).toBe('auth')
    expect(classifyActionFailure('ENOSPC: no space left on device')).toBe('file')
    expect(classifyActionFailure('InvalidPasswordException')).toBe('other')
    expect(classifyActionFailure('')).toBe('other')
  })

  it('the visible line and the friendly join are unchanged', () => {
    expect(describeActionFailure('fetch failed')).toBe('连不上网络，请检查连接后重试。')
    expect(describeActionFailure('401 no_token')).toBe('账号授权已失效，请重新授权后再试。')
    expect(friendlyError('ENOENT', '导出失败')).toBe(
      '导出失败：文件读写失败，请检查文件权限或磁盘空间后重试。'
    )
    expect(describeActionFailure('x'.repeat(MAX_IPC_ERROR_TEXT * 4)))
      .toBe('操作没能完成，请稍后重试。')
  })

  it('the classifier imports and reads the shared cap', () => {
    const src = read('src/lib/actionFailure.ts')
    expect(src).toContain("import { MAX_IPC_ERROR_TEXT } from '../../shared/errorAnswer'")
    expect(src).toContain('return errorDetail(error)')
    expect(src).toContain('.slice(0, MAX_IPC_ERROR_TEXT)')
    expect(src.indexOf('const low = failureDetail(error).toLowerCase()'))
      .toBeGreaterThan(src.indexOf('export function failureDetail'))
  })
})
