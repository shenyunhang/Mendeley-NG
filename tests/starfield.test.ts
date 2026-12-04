/**
 * Four kinds of generated, committed SVG sky are used as a background image,
 * one picked per launch. These guards pin that shape: a stylesheet loaded
 * after base.css, four variants each with a night and a day palette built
 * from the same star coordinates, no dust lanes, a one-shot random pick in
 * the renderer entry, and no motion at all. A twinkle would repaint for as
 * long as the window is open, which is exactly the cost the last performance
 * round measured and removed.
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
const exists = (p: string) => fs.existsSync(path.join(ROOT, p))
const css = () => read('src/styles/starfield.css')
const KINDS = ['horizontal', 'diagonal', 'spiral', 'field']
const sky = (kind: string, palette: string) =>
  read(`assets/starfield-${kind}-${palette}.svg`)

describe('one of four skies is painted into the well', () => {
  it('is imported after base.css so the background shorthand cannot reset it', () => {
    const imports = read('src/styles.css')
    expect(imports).toContain("@import './styles/starfield.css';")
    expect(imports.indexOf("base.css")).toBeLessThan(imports.indexOf("starfield.css"))
  })

  it('lists all four kinds for both palettes', () => {
    const source = css()
    for (const kind of KINDS) {
      expect(source).toContain(`html[data-sky='${kind}']`)
      expect(source).toContain(`../../assets/starfield-${kind}-dark.svg`)
      expect(source).toContain(`../../assets/starfield-${kind}-light.svg`)
    }
    expect((source.match(/url\('/g) ?? []).length).toBe(8)
  })

  it('resolves one --sky-image for both layers and keeps the overlay visible', () => {
    const source = css()
    for (const selector of ['#root {', '#root::after {']) {
      const rule = source.slice(source.indexOf(selector))
      expect(rule).toContain('background-image: var(--sky-image);')
      expect(rule).toContain('background-size: cover;')
      expect(rule).not.toContain('background-color')
    }
    const dark = source.slice(0, source.indexOf(":root[data-theme='light']"))
    expect(Number(dark.match(/--star-overlay:\s*([0-9.]+)/)?.[1] ?? 0))
      .toBeGreaterThanOrEqual(0.4)
    expect(source.slice(source.indexOf(":root[data-theme='light']")))
      .toContain('--star-overlay:')
  })

  it('the visible overlay cannot take input and pays for no blend mode', () => {
    const rule = css().slice(css().indexOf('#root::after {'))
    expect(rule).toContain('pointer-events: none;')
    expect(rule).toContain('opacity: var(--star-overlay);')
    expect(rule).not.toContain('mix-blend-mode')
  })

  it('stays static: no animation declaration, keyframes, canvas or timer', () => {
    const source = css()
    // Words in the comment do not count; only a declaration would repaint.
    expect(source).not.toMatch(/\banimation\s*:/)
    expect(source).not.toContain('@keyframes')
    expect(source).not.toContain('<canvas')
    expect(source).not.toContain('setInterval')
    expect(source).not.toContain('requestAnimationFrame')
    expect(source).not.toMatch(/#[0-9a-fA-F]{6}\b/)
  })

  it('picks a kind once in the renderer entry, before React mounts', () => {
    const entry = read('src/main.tsx')
    for (const kind of KINDS) expect(entry).toContain(`'${kind}'`)
    expect(entry).toContain('Math.random()')
    expect(entry).toContain('document.documentElement.dataset.sky = kind')
    expect(entry.indexOf('pickSkyKind()')).toBeLessThan(entry.indexOf('createRoot('))
    // The CSP allows the external module script; an inline one is not.
    expect(read('src/index.html')).not.toContain('<script>')
    expect(read('src/index.html')).toContain('src="./main.tsx"')
  })

  it('pins one kind for the reproducible README screenshots', () => {
    const demo = read('electron/main/demo.ts')
    expect(demo).toContain("MENDELEY_DEMO_SKY || 'horizontal'")
    expect(demo).toContain('document.documentElement.dataset.sky=')
  })
})

describe('the four variants come from one generator', () => {
  it('has a generator and an npm script to rebuild it', () => {
    const script = read('scripts/make-starfield.mjs')
    expect(script).toContain("from './_shared.mjs'")
    for (const kind of KINDS) expect(script).toContain(`name: '${kind}'`)
    expect(script).not.toContain('dustLanes')
    const pkg = JSON.parse(read('package.json'))
    expect(pkg.scripts.starfield).toContain('make-starfield.mjs')
  })

  it('writes eight files and retires the two old single-sky ones', () => {
    for (const kind of KINDS) {
      for (const palette of ['dark', 'light']) {
        expect(exists(`assets/starfield-${kind}-${palette}.svg`)).toBe(true)
      }
    }
    expect(exists('assets/starfield-dark.svg')).toBe(false)
    expect(exists('assets/starfield-light.svg')).toBe(false)
  })

  it('is dense, has no dust lanes and stays in the cool family', () => {
    for (const kind of KINDS) {
      for (const palette of ['dark', 'light']) {
        const svg = sky(kind, palette)
        expect((svg.match(/<circle/g) ?? []).length).toBeGreaterThan(1000)
        expect(svg).not.toContain('<polyline')
        expect(svg).not.toMatch(/#[0-9a-fA-F]{6}\b/)
        expect(svg).toContain('generated by scripts/make-starfield.mjs')
      }
    }
  })

  it('bright stars glow through a gradient, not a flat disc', () => {
    const script = read('scripts/make-starfield.mjs')
    expect(script).toContain('radialGradient id="glow"')
    for (const kind of KINDS) {
      for (const palette of ['dark', 'light']) {
        const svg = sky(kind, palette)
        // one glow per bright star, five stops so the light falls off smoothly
        expect((svg.match(/fill="url\(#glow\)"/g) ?? []).length).toBeGreaterThan(20)
        const gradient = svg.match(/<radialGradient id="glow">[\s\S]*?<\/radialGradient>/)
        expect((gradient?.[0].match(/<stop/g) ?? []).length).toBeGreaterThanOrEqual(4)
        // a solid circle or ellipse leaves a hard rim; both are gone
        expect(svg).not.toContain('opacity="0.10"/>')
        expect(svg).not.toMatch(/<ellipse[^>]*fill="rgb\([^)]*\)"[^>]*\/>/)
      }
    }
  })

  it('uses the same star coordinates in both palettes for every kind', () => {
    const positions = (svg: string) =>
      [...svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)"/g)]
        .map((m) => `${m[1]},${m[2]}`)
        .join('|')
    for (const kind of KINDS) {
      expect(positions(sky(kind, 'dark'))).toBe(positions(sky(kind, 'light')))
    }
  })
})
