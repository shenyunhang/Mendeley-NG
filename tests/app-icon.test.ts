/**
 * The taskbar, the Start menu and the file manager take the icon embedded in
 * the executable, not the one the window passes to `new BrowserWindow`. That
 * only happens when electron-builder rewrites the exe's resources, and
 * `win.signAndEditExecutable: false` turns that step off: 0.1.130 shipped
 * with Electron's own atom mark in the taskbar while the window title bar
 * showed the right one. rcedit works on this machine, so the flag is gone and
 * these guards keep it gone.
 *
 * The second half checks the .ico itself: electron-builder reads every frame,
 * and an .ico with only the 256px frame leaves Windows scaling it down for
 * the 16px taskbar slot.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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
const ROOT = repoRoot()
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'))

describe('the executable carries our icon', () => {
  it('lets electron-builder rewrite the exe resources', () => {
    // Setting this false was a workaround for rcedit failing here; with it on
    // the exe keeps Electron's default icon and every shortcut of it too.
    expect(pkg.build.win.signAndEditExecutable).not.toBe(false)
  })

  it('points win.icon at a real .ico', () => {
    expect(pkg.build.win.icon).toBe('build/icon.ico')
    expect(fs.existsSync(path.join(ROOT, 'build/icon.ico'))).toBe(true)
  })

  it('ships every frame Windows asks for, 16px through 256px', () => {
    const ico = fs.readFileSync(path.join(ROOT, 'build/icon.ico'))
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    const count = ico.readUInt16LE(4)
    const sizes: number[] = []
    for (let i = 0; i < count; i++) {
      const e = 6 + i * 16
      // 0 means 256 in an .ico directory entry
      sizes.push(ico[e] || 256)
    }
    for (const want of [16, 32, 48, 256]) expect(sizes).toContain(want)
    expect(sizes.length).toBeGreaterThanOrEqual(8)
  })

  it('keeps the 256px frame identical to the icon the window uses', () => {
    // A different picture in the taskbar and the title bar is the other half
    // of the same bug: both come from one description in make-icon.mjs.
    const ico = fs.readFileSync(path.join(ROOT, 'build/icon.ico'))
    const count = ico.readUInt16LE(4)
    let biggest: Buffer | null = null
    for (let i = 0; i < count; i++) {
      const e = 6 + i * 16
      const size = ico[e] || 256
      const bytes = ico.readUInt32LE(e + 8)
      const offset = ico.readUInt32LE(e + 12)
      if (size === 256) biggest = ico.subarray(offset, offset + bytes)
    }
    expect(biggest).not.toBeNull()
    const windowIcon = fs.readFileSync(path.join(ROOT, 'assets/icon.png'))
    expect(Buffer.compare(biggest!, windowIcon)).toBe(0)
  })
})
