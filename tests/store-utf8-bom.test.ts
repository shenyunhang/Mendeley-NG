import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../shared/types'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.dir } }))

let store: typeof import('../electron/main/store')

beforeEach(async () => {
  profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-bom-'))
  vi.stubEnv('LOCALAPPDATA', profile.dir)
  vi.spyOn(os, 'homedir').mockReturnValue(profile.dir)
  vi.resetModules()
  store = await import('../electron/main/store')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(profile.dir, { recursive: true, force: true })
})

function seed(name: string, value: unknown) {
  const file = path.join(store.dataDir(), name)
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(value), 'utf8')
  return file
}

describe('带 UTF-8 BOM 的本地存储', () => {
  it('编辑一篇文献后，其他文献的笔记及正文中的 U+FEFF 仍在磁盘上', () => {
    const old = { first: '第一段\uFEFF第二段', second: '旧笔记' }
    const file = seed('notes.json', old)
    const notes = store.loadNotes()
    notes.second = '新笔记'
    store.saveNotes(notes)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...old, second: '新笔记' })
  })

  it('新增高亮不覆盖另一篇文献已有的离线高亮', () => {
    const old: Annotation = {
      id: 'mark-1', docId: 'paper-1', page: 1, type: 'highlight', color: '#ffff00',
      rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }], created: '2026-01-01', text: '原文'
    }
    const file = seed('annotations.json', [old])
    const added = { ...old, id: 'mark-2', docId: 'paper-2' }
    store.saveAnnotations([...store.loadAnnotations(), added])
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual([old, added])
  })

  it('修改字号保留原 PDF 目录及其他设置', () => {
    const old = { pdfDir: path.join(profile.dir, 'papers'), fontSize: 16, theme: 'dark' }
    const file = seed('config.json', old)
    store.saveConfig({ ...store.loadConfig(), fontSize: 18 })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...old, fontSize: 18 })
  })

  it('文献库保留文献和同步水位，单纯读取不改写文件', () => {
    const lib = { docs: [{ id: 'paper-1' }], folders: [], syncedAt: '2026-01-01T00:00:00.000Z' }
    const file = seed('library.json', lib)
    const original = fs.readFileSync(file)
    expect(store.loadLibrary()).toEqual(lib)
    expect(fs.readFileSync(file)).toEqual(original)
  })

  it('阅读位置仍按原规则归一化', () => {
    seed('reading.json', { first: 4.9, second: -1 })
    expect(store.loadReading()).toEqual({ first: 4 })
  })
})
