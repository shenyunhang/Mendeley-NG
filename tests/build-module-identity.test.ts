import { describe, expect, it } from 'vitest'
import { canonicalDrive, checkModuleIdentity } from '../electron.vite.config'

describe('Windows build module identity', () => {
  it('keeps the module id stable when native realpath uppercases the drive', () => {
    expect(canonicalDrive('d:/Mendeley-NG/electron/main/fulltext.ts')).toBe('D:/Mendeley-NG/electron/main/fulltext.ts')
    expect(canonicalDrive('d:\\Mendeley-NG')).toBe('D:\\Mendeley-NG')
    for (const id of ['/work/Library', '//server/share', 'd:relative', 'node:fs', '\0virtual']) {
      expect(canonicalDrive(id)).toBe(id)
    }
  })

  it.each(['fulltext', 'store', 'window', 'ftops'])('rejects split instances of %s', name => {
    const path = `/Mendeley-NG/electron/main/${name}.ts`
    expect(() => checkModuleIdentity([`d:${path}`, `D:${path}`])).toThrow(/Duplicate Windows module/)
    expect(() => checkModuleIdentity([`D:${path}`, `d:${path.replaceAll('/', '\\')}`])).toThrow(name)
  })

  it('does not collapse distinct files or Vite resource queries', () => {
    expect(() => checkModuleIdentity([
      'D:/src/image.svg', 'd:/src/image.svg?url', 'D:/src/image.svg?raw',
      'E:/src/image.svg', '/src/A.ts', '/src/a.ts', 'D:/src/image.svg'
    ])).not.toThrow()
  })
})
