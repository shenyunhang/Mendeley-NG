import { describe, expect, it } from 'vitest'
import {
  canServePdf,
  pdfPathKey,
  isPathWithin,
  isSafeExternalUrl,
  resolveInside,
  safeConfigPatch
} from '../shared/pathPolicy'
import { MAX_SAVED_SEARCHES, MAX_SAVED_VIEWS, restoredSkyMode } from '../shared/types'

describe('isPathWithin', () => {
  it('accepts the root itself', () => {
    expect(isPathWithin('C:\\Library\\pdf', 'C:\\Library\\pdf', 'win32')).toBe(true)
  })

  it('accepts a file below the root', () => {
    expect(isPathWithin('C:\\Library\\pdf', 'C:\\Library\\pdf\\a.pdf', 'win32')).toBe(true)
  })

  it('accepts a nested directory below the root', () => {
    expect(isPathWithin('/home/me/pdfs', '/home/me/pdfs/2024/nested/a.pdf', 'posix')).toBe(true)
  })

  it('ignores case on Windows', () => {
    expect(isPathWithin('C:\\Library\\PDF', 'c:\\library\\pdf\\A.PDF', 'win32')).toBe(true)
  })

  it('keeps case significant on posix', () => {
    expect(isPathWithin('/home/me/pdfs', '/home/me/PDFS/a.pdf', 'posix')).toBe(false)
  })

  it('resolves dot segments before comparing', () => {
    expect(isPathWithin('C:\\Library\\pdf', 'C:\\Library\\pdf\\sub\\..\\a.pdf', 'win32')).toBe(true)
  })

  it('rejects a sibling whose name only starts with the root', () => {
    expect(isPathWithin('C:\\Library\\pdf', 'C:\\Library\\pdf-evil\\a.pdf', 'win32')).toBe(false)
  })

  it('rejects a parent traversal out of the root', () => {
    expect(isPathWithin('C:\\Library\\pdf', 'C:\\Library\\pdf\\..\\token.json', 'win32')).toBe(false)
  })

  it('rejects relative roots and candidates', () => {
    expect(isPathWithin('pdf', 'pdf/a.pdf', 'win32')).toBe(false)
    expect(isPathWithin('/home/me/pdfs', 'a.pdf', 'posix')).toBe(false)
  })

  it('rejects empty and non-string inputs', () => {
    expect(isPathWithin('', '/a', 'posix')).toBe(false)
    expect(isPathWithin('/a', '', 'posix')).toBe(false)
    expect(isPathWithin(3 as unknown as string, '/a', 'posix')).toBe(false)
  })
})

describe('resolveInside', () => {
  it('resolves an ordinary relative name inside the root', () => {
    expect(resolveInside('C:\\Export', 'pdf\\a.pdf', 'win32')).toBe('C:\\Export\\pdf\\a.pdf')
  })

  it('accepts a plain filename', () => {
    expect(resolveInside('/tmp/export', 'README.txt', 'posix')).toBe('/tmp/export/README.txt')
  })

  it('rejects a parent traversal', () => {
    expect(resolveInside('/tmp/export', '../token.json', 'posix')).toBeNull()
  })

  it('rejects a traversal hidden after a legitimate directory', () => {
    expect(resolveInside('/tmp/export', 'pdf/../../token.json', 'posix')).toBeNull()
  })

  it('rejects an absolute posix path', () => {
    expect(resolveInside('/tmp/export', '/etc/passwd', 'posix')).toBeNull()
  })

  it('rejects an absolute Windows path', () => {
    expect(resolveInside('C:\\Export', 'D:\\other\\a.pdf', 'win32')).toBeNull()
  })

  it('rejects a drive-relative Windows name', () => {
    expect(resolveInside('C:\\Export', 'C:secret.txt', 'win32')).toBeNull()
  })

  it('rejects a UNC path', () => {
    expect(resolveInside('C:\\Export', '\\\\server\\share\\a.pdf', 'win32')).toBeNull()
  })

  it('rejects NUL bytes, empty names and non-strings', () => {
    expect(resolveInside('/tmp/export', 'a\0.pdf', 'posix')).toBeNull()
    expect(resolveInside('/tmp/export', '', 'posix')).toBeNull()
    expect(resolveInside('/tmp/export', null as unknown as string, 'posix')).toBeNull()
  })
})

describe('isSafeExternalUrl', () => {
  it('allows https', () => {
    expect(isSafeExternalUrl('https://example.com/page?q=1')).toBe(true)
  })

  it('allows http', () => {
    expect(isSafeExternalUrl('http://localhost:8080/')).toBe(true)
  })

  it.each(['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'smb://host/share', 'mailto:a@b.com', 'data:text/plain,hi', 'not a url', '', '   '])(
    'refuses %s',
    (url) => {
      expect(isSafeExternalUrl(url)).toBe(false)
    }
  )

  it('refuses non-strings', () => {
    expect(isSafeExternalUrl(undefined)).toBe(false)
    expect(isSafeExternalUrl(42)).toBe(false)
    expect(isSafeExternalUrl({ href: 'https://example.com' })).toBe(false)
  })
})

describe('canServePdf', () => {
  const roots = ['C:\\Library\\Downloaded']

  it('serves a PDF in the configured root', () => {
    expect(canServePdf({ candidate: 'C:\\Library\\Downloaded\\a.pdf', roots }, 'win32')).toBe(true)
  })

  it('serves a PDF in a subdirectory of the root', () => {
    expect(canServePdf({ candidate: 'C:\\Library\\Downloaded\\2024\\a.pdf', roots }, 'win32')).toBe(true)
  })

  it('serves a registered attachment outside the root', () => {
    expect(
      canServePdf(
        { candidate: 'D:\\Papers\\moved.pdf', roots, knownFiles: ['D:\\Papers\\moved.pdf'] },
        'win32'
      )
    ).toBe(true)
  })

  it('refuses an unregistered file outside the root', () => {
    expect(canServePdf({ candidate: 'C:\\Users\\me\\AppData\\token.json', roots }, 'win32')).toBe(false)
  })

  it('refuses a traversal that leaves the root', () => {
    expect(canServePdf({ candidate: 'C:\\Library\\Downloaded\\..\\token.json', roots }, 'win32')).toBe(false)
  })

  it('refuses a different file in the same directory as a registered one', () => {
    expect(
      canServePdf(
        { candidate: 'D:\\Papers\\secret.pdf', roots, knownFiles: ['D:\\Papers\\moved.pdf'] },
        'win32'
      )
    ).toBe(false)
  })

  it('refuses relative paths and NUL bytes', () => {
    expect(canServePdf({ candidate: 'a.pdf', roots }, 'win32')).toBe(false)
    expect(canServePdf({ candidate: 'C:\\Library\\Downloaded\\a\0.pdf', roots }, 'win32')).toBe(false)
  })

  it('ignores empty or missing roots and known files', () => {
    expect(canServePdf({ candidate: 'C:\\elsewhere\\a.pdf', roots: [undefined, ''] }, 'win32')).toBe(false)
    expect(canServePdf({ candidate: 'C:\\elsewhere\\a.pdf', roots: [] })).toBe(false)
  })

  it('a cached key set answers exactly like the array it replaces', () => {
    const knownFiles = ['D:\\Papers\\Moved.PDF', 'D:\\Papers\\..\\Papers\\second.pdf']
    const knownSet = new Set(knownFiles.map((p) => pdfPathKey(p, 'win32')))
    // Windows comparisons are case-insensitive and resolved: two spellings
    // of the same path must collapse into one key.
    expect(knownSet.size).toBe(2)
    expect(pdfPathKey('D:\\Papers\\moved.pdf', 'win32'))
      .toBe(pdfPathKey('d:/papers/MOVED.pdf', 'win32'))
    for (const candidate of ['D:\\Papers\\moved.pdf', 'D:\\Papers\\second.pdf']) {
      expect(canServePdf({ candidate, roots, knownSet }, 'win32')).toBe(true)
      expect(canServePdf({ candidate, roots, knownFiles }, 'win32')).toBe(true)
    }
    expect(canServePdf({ candidate: 'D:\\Papers\\secret.pdf', roots, knownSet }, 'win32')).toBe(false)
    expect(canServePdf({ candidate: 'C:\\Library\\Downloaded\\a.pdf', roots, knownSet }, 'win32')).toBe(true)
  })
})

describe('safeConfigPatch', () => {
  it('keeps every declared key with a valid value', () => {
    const patch = safeConfigPatch({
      pdfDir: 'C:\\pdfs',
      fontSize: 17,
      theme: 'light',
      cols: ['title'],
      colWidths: { title: 300 },
      sort: { key: 'year', dir: -1 },
      views: [],
      dupeIgnores: [['a', 'b']],
      syncOnStart: false,
      window: { x: 0, y: 0, width: 800, height: 600 }
    })
    expect(Object.keys(patch).sort()).toEqual(
      [
        'cols', 'colWidths', 'dupeIgnores', 'fontSize', 'pdfDir', 'sort',
        'syncOnStart', 'theme', 'views', 'window'
      ].sort()
    )
  })

  it('drops keys that are not in the config shape', () => {
    expect(safeConfigPatch({ injected: 'yes', fontSize: 16 })).toEqual({ fontSize: 16 })
  })

  it('drops prototype-mutating keys even if a value is supplied', () => {
    const patch = safeConfigPatch({ __proto__: { pollute: true }, constructor: 1, prototype: 2 } as unknown)
    expect(patch).toEqual({})
    expect(({} as Record<string, unknown>).pollute).toBeUndefined()
  })

  it('drops a numeric field with a non-number or non-finite value', () => {
    expect(safeConfigPatch({ ftPages: '3' })).toEqual({})
    expect(safeConfigPatch({ fontSize: NaN })).toEqual({})
    expect(safeConfigPatch({ paneLeft: Infinity })).toEqual({})
  })

  it('drops a text field with a non-string value', () => {
    expect(safeConfigPatch({ pdfDir: 123 })).toEqual({})
    expect(safeConfigPatch({ exportDir: null })).toEqual({})
  })

  it('accepts exactly the three theme choices', () => {
    expect(safeConfigPatch({ theme: 'solarized' })).toEqual({})
    expect(safeConfigPatch({ theme: 'dark' })).toEqual({ theme: 'dark' })
    expect(safeConfigPatch({ theme: 'light' })).toEqual({ theme: 'light' })
    expect(safeConfigPatch({ theme: 'system' })).toEqual({ theme: 'system' })
  })

  it('三档星空偏好通过写入校验后能原样恢复', () => {
    for (const skyMode of ['animated', 'still', 'off']) {
      const patch = safeConfigPatch({ skyMode })
      expect(patch).toEqual({ skyMode })
      expect(restoredSkyMode(patch.skyMode)).toBe(skyMode)
    }
  })

  it('缺失或无效的星空偏好读取时回退动态，写入时不覆盖原值', () => {
    for (const skyMode of [undefined, null, 'static', false]) {
      expect(restoredSkyMode(skyMode)).toBe('animated')
      expect(safeConfigPatch({ skyMode, fontSize: 16 })).toEqual({ fontSize: 16 })
    }
  })

  it('accepts only the two interface languages', () => {
    expect(safeConfigPatch({ language: 'en' })).toEqual({ language: 'en' })
    expect(safeConfigPatch({ language: 'zh' })).toEqual({ language: 'zh' })
    expect(safeConfigPatch({ language: 'fr' })).toEqual({})
    expect(safeConfigPatch({ language: 1 })).toEqual({})
  })

  it('drops a flag that is not a boolean', () => {
    expect(safeConfigPatch({ syncOnStart: 'false' })).toEqual({})
  })

  it('drops arrays and objects given the wrong shape', () => {
    expect(safeConfigPatch({ cols: { title: true } })).toEqual({})
    expect(safeConfigPatch({ colWidths: [] })).toEqual({})
    expect(safeConfigPatch({ sort: null })).toEqual({})
  })

  it('skips undefined instead of persisting it', () => {
    expect(safeConfigPatch({ paneLeft: undefined, fontSize: 15 })).toEqual({ fontSize: 15 })
  })

  it('keeps open paper ids and the active id as declared', () => {
    expect(
      safeConfigPatch({ openPaperIds: ['a', 'b'], activePaperId: 'b' })
    ).toEqual({ openPaperIds: ['a', 'b'], activePaperId: 'b' })
    // an empty active id is how a selection outside the tab bar is stored
    expect(safeConfigPatch({ activePaperId: '' })).toEqual({ activePaperId: '' })
  })

  it('bounds the tab ids a hand-edited config can persist', () => {
    expect(safeConfigPatch({ openPaperIds: ['a', 42] })).toEqual({})
    expect(safeConfigPatch({ openPaperIds: [''] })).toEqual({})
    expect(safeConfigPatch({ openPaperIds: 'a' })).toEqual({})
    expect(safeConfigPatch({ openPaperIds: Array(51).fill('a') })).toEqual({})
    expect(safeConfigPatch({ openPaperIds: ['x'.repeat(201)] })).toEqual({})
    expect(safeConfigPatch({ activePaperId: 7 })).toEqual({})
    expect(safeConfigPatch({ activePaperId: 'x'.repeat(201) })).toEqual({})
  })

  it('refuses non-object inputs without throwing', () => {
    expect(safeConfigPatch(null)).toEqual({})
    expect(safeConfigPatch([])).toEqual({})
    expect(safeConfigPatch('fontSize')).toEqual({})
    expect(safeConfigPatch(undefined)).toEqual({})
  })

  it('never carries functions, symbols or bigints into the file', () => {
    const search = { id: 's1', name: 'n', query: 'q', folderId: null, starred: false }
    expect(
      safeConfigPatch({
        savedSearches: [search],
        citeStyle: () => 'x',
        window: 10n
      })
    ).toEqual({ savedSearches: [search] })
  })

  it('validates the window rectangle and its maximized flag', () => {
    const good = { x: 0, y: 0, width: 800, height: 600 }
    expect(safeConfigPatch({ window: good })).toEqual({ window: good })
    expect(safeConfigPatch({ window: { ...good, maximized: true } })).toEqual({
      window: { ...good, maximized: true }
    })
    expect(safeConfigPatch({ window: { x: 0, y: 0, width: 800 } })).toEqual({})
    expect(safeConfigPatch({ window: { ...good, width: Infinity } })).toEqual({})
    expect(safeConfigPatch({ window: { ...good, maximized: 'yes' } })).toEqual({})
    expect(safeConfigPatch({ window: [1, 2, 3, 4] })).toEqual({})
  })

  it('validates every colWidths value is a finite number', () => {
    expect(safeConfigPatch({ colWidths: { title: 300, year: 56 } })).toEqual({
      colWidths: { title: 300, year: 56 }
    })
    expect(safeConfigPatch({ colWidths: { title: 'wide' } })).toEqual({})
    expect(safeConfigPatch({ colWidths: { title: NaN } })).toEqual({})
    expect(safeConfigPatch({ colWidths: { title: 10 }, injected: 1 } as unknown)).toEqual({
      colWidths: { title: 10 }
    })
  })

  it('validates sort is { key: string, dir: 1 | -1 }', () => {
    expect(safeConfigPatch({ sort: { key: 'year', dir: -1 } })).toEqual({
      sort: { key: 'year', dir: -1 }
    })
    expect(safeConfigPatch({ sort: { key: 42, dir: 1 } })).toEqual({})
    expect(safeConfigPatch({ sort: { key: 'year', dir: 0 } })).toEqual({})
    expect(safeConfigPatch({ sort: { key: 'year' } })).toEqual({})
    expect(safeConfigPatch({ sort: [] })).toEqual({})
  })

  it('validates array element types', () => {
    expect(safeConfigPatch({ cols: ['title', 'year'] })).toEqual({ cols: ['title', 'year'] })
    expect(safeConfigPatch({ cols: ['title', 3] })).toEqual({})
    expect(safeConfigPatch({ dupeIgnores: [['a', 'b'], ['c']] })).toEqual({
      dupeIgnores: [['a', 'b'], ['c']]
    })
    expect(safeConfigPatch({ dupeIgnores: [['a'], 'b'] })).toEqual({})
    expect(safeConfigPatch({ savedSearches: [1] })).toEqual({})
    expect(safeConfigPatch({ views: [1] })).toEqual({})
  })

  it('accepts a well-shaped saved search and view but rejects malformed fields', () => {
    const search = {
      id: 's1', name: 'n', query: 'q', folderId: null, starred: false,
      filters: ['unread', 'nopdf']
    }
    const view = { id: 'v1', name: 'compact', cols: ['title', 'year'] }
    expect(safeConfigPatch({ savedSearches: [search], views: [view] })).toEqual({
      savedSearches: [search],
      views: [view]
    })
    expect(safeConfigPatch({ savedSearches: [{ ...search, filters: [1] }] })).toEqual({})
    expect(safeConfigPatch({ savedSearches: [{ ...search, starred: 'no' }] })).toEqual({})
    expect(safeConfigPatch({ views: [{ ...view, cols: [1] }] })).toEqual({})
  })

  it('drops an oversized saved-search or view list rather than truncating it', () => {
    const search = { id: 's1', name: 'n', query: 'q' }
    const view = { id: 'v1', name: 'compact', cols: ['title'] }
    expect(MAX_SAVED_SEARCHES).toBe(100)
    expect(MAX_SAVED_VIEWS).toBe(50)
    expect(safeConfigPatch({ savedSearches: Array(MAX_SAVED_SEARCHES).fill(search) }))
      .toEqual({ savedSearches: Array(MAX_SAVED_SEARCHES).fill(search) })
    expect(safeConfigPatch({ views: Array(MAX_SAVED_VIEWS).fill(view) }))
      .toEqual({ views: Array(MAX_SAVED_VIEWS).fill(view) })
    expect(safeConfigPatch({ savedSearches: Array(MAX_SAVED_SEARCHES + 1).fill(search) })).toEqual({})
    expect(safeConfigPatch({ views: Array(MAX_SAVED_VIEWS + 1).fill(view) })).toEqual({})
    // an oversized list must not also let other keys through on the same patch
    expect(safeConfigPatch({ views: Array(MAX_SAVED_VIEWS + 1).fill(view), cols: ['title'] }))
      .toEqual({ cols: ['title'] })
  })
})
