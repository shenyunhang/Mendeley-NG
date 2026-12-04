/**
 * The star field is a background image, not a layer of DOM or a canvas.
 * These guards pin that shape: a stylesheet loaded after base.css, one shared
 * set of positions with per-palette brightness, and no motion at all. A
 * twinkle would repaint for as long as the window is open, which is exactly
 * the cost the last performance round measured and removed.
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
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

describe('the star field is loaded into the well', () => {
  it('is imported after base.css so the background shorthand cannot reset it', () => {
    const css = read('src/styles.css')
    expect(css).toContain("@import './styles/starfield.css';")
    expect(css.indexOf("base.css")).toBeLessThan(css.indexOf("starfield.css"))
  })

  it('paints #root without changing its colour', () => {
    const css = read('src/styles/starfield.css')
    const rule = css.slice(css.indexOf('#root {'))
    expect(rule).toContain('background-image: var(--starfield);')
    expect(rule).toContain('background-attachment: fixed;')
    expect(rule).not.toContain('background-color')
  })

  it('keeps one set of positions and redefines only brightness for daylight', () => {
    const css = read('src/styles/starfield.css')
    const lightAt = css.indexOf(":root[data-theme='light']")
    expect(lightAt).toBeGreaterThan(0)
    const dark = css.slice(0, lightAt)
    const light = css.slice(lightAt)
    for (const token of ['--star-bright', '--star-mid', '--star-dim', '--star-haze', '--star-overlay']) {
      expect(dark).toContain(`${token}:`)
      expect(light).toContain(`${token}:`)
    }
    expect((dark.match(/radial-gradient\(/g) ?? []).length).toBeGreaterThan(30)
    expect((light.match(/radial-gradient\(/g) ?? []).length).toBe(0)
  })

  it('the overlay is not turned back down to an invisible level', () => {
    const css = read('src/styles/starfield.css')
    const dark = css.slice(0, css.indexOf(":root[data-theme='light']"))
    const value = Number(dark.match(/--star-overlay:\s*([0-9.]+)/)?.[1] ?? 0)
    // 0.14 over 1px dots lifted the brightest channel by only ~16 of 255,
    // which no thumbnail and no reader could see.
    expect(value).toBeGreaterThanOrEqual(0.4)
  })

  it('the visible overlay cannot take input and pays for no blend mode', () => {
    const css = read('src/styles/starfield.css')
    const rule = css.slice(css.indexOf('#root::after {'))
    expect(rule).toContain('pointer-events: none;')
    expect(rule).toContain('opacity: var(--star-overlay);')
    expect(rule).toContain('background-image: var(--starfield);')
    // A full-screen blended layer would be re-composited on every scroll.
    expect(rule).not.toContain('mix-blend-mode')
  })

  it('stays static: no animation declaration, keyframes, canvas or timer', () => {
    const css = read('src/styles/starfield.css')
    // Words in the comment do not count; only a declaration would repaint.
    expect(css).not.toMatch(/\banimation\s*:/)
    expect(css).not.toContain('@keyframes')
    expect(css).not.toContain('<canvas')
    expect(css).not.toContain('setInterval')
    expect(css).not.toContain('requestAnimationFrame')
  })

  it('uses no warm six-digit colour', () => {
    const css = read('src/styles/starfield.css')
    expect(css).not.toMatch(/#[0-9a-fA-F]{6}\b/)
  })
})
