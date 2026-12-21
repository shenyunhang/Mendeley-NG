import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const pkg = JSON.parse(read('package.json')) as {
  description: string
  build: {
    productName: string
    linux: { description: string }
  }
}

/**
 * Task Manager's 名称 column reads the executable's FileDescription version
 * resource, not ProductName. electron-builder 25 writes
 * `appInfo.description || appInfo.productName` into that field, and
 * `appInfo.description` is this package.json value. The old product-positioning
 * sentence therefore showed up as "A high-DPI-native replacement for Mendeley
 * Desktop 1.19.8 (4)" among the process names.
 */
describe('the Windows process name is the product name', () => {
  it('keeps the package description equal to the product name', () => {
    expect(pkg.build.productName).toBe('Mendeley NG')
    expect(pkg.description).toBe(pkg.build.productName)
  })

  it('does not let a positioning sentence become the process name again', () => {
    expect(pkg.description).not.toMatch(/replacement|high-DPI|Desktop 1\.19\.8/)
    expect(pkg.description.length).toBeLessThan(40)
  })

  it('keeps the long wording where it is a description, not a name', () => {
    expect(pkg.build.linux.description).toBe(
      'A high-DPI-native replacement for Mendeley Desktop 1.19.8'
    )
    expect(read('HANDOFF.md')).toContain('任务管理器的「名称」列')
  })
})
