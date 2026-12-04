/**
 * Four kinds of generated, committed SVG sky are used as a background image,
 * one picked per launch. These guards pin that shape: a stylesheet loaded
 * after base.css, four variants each with a night and a day palette built
 * from the same star coordinates, no dust lanes, a one-shot random pick in
 * the renderer entry, and motion that never repaints the full-window layer.
 * Only opacity and transform may be animated; a paint property or a timer
 * was measured to drop the window from 60fps to 8-38fps.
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
    // position: fixed already pins the layer; fixed attachment would tie
    // raster to the viewport and repaint it on every scroll.
    expect(rule).not.toContain('background-attachment')
  })

  it('animates only compositor properties, never a paint property', () => {
    const source = css()
    const rule = source.slice(source.indexOf('#root::after {'))
    expect(rule).toContain('will-change: opacity, transform;')
    expect(rule).toContain('sky-breath')
    expect(rule).toContain('sky-drift')
    // Each keyframe changes exactly one compositor property. Anything else
    // invalidates the full-window SVG raster on every frame.
    const bodies = [...source.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?)\n\}/g)]
      .map((m) => m[1])
    expect(bodies.length).toBe(2)
    for (const body of bodies) {
      expect(body).not.toMatch(/background|filter|box-shadow|width|height|top|left|margin/)
    }
    expect(bodies[0]).toContain('calc(var(--star-overlay) * 0.88)')
    expect(bodies[0]).not.toContain('transform:')
    expect(bodies[1]).toContain('transform: translate3d(')
    expect(bodies[1]).not.toContain('opacity:')
    // One trip only: no mid-frame and no frame back at the origin, which is
    // what produced the there-and-back sway.
    expect(bodies[1]).toMatch(/from\s*\{/)
    expect(bodies[1]).toMatch(/to\s*\{/)
    expect(bodies[1]).not.toMatch(/50%|0%, 100%|alternate|infinite/)
    expect(bodies[1]).toContain('var(--sky-drift-x)')
    expect(bodies[1]).toContain('var(--sky-drift-y)')
    expect(rule).toContain('sky-drift 40s linear infinite;')
    expect(rule).not.toContain('sky-drift 16s ease-in-out infinite')
    expect(rule).not.toContain('forwards')
    expect(rule).not.toContain('alternate')
    // base.css only shortens every duration to 0.01ms; a looping animation
    // at that speed still composites forever, so the name must be off too.
    const reduced = source.slice(source.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toContain('animation: none')
    expect(reduced).toContain('will-change: auto')
    // The README screenshots must not depend on when each one was taken.
    expect(source).toContain("html[data-sky-motion='off'] #root::after")
    // Still no DOM layer, no timer and no blend mode.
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

  it('picks one compass direction per launch and never drifts back', () => {
    const source = css()
    const directions = [
      'up', 'down', 'left', 'right',
      'up-left', 'up-right', 'down-left', 'down-right'
    ]
    for (const direction of directions) {
      expect(source).toContain(`html[data-sky-drift='${direction}']`)
    }
    for (const offset of ['10px', '-10px']) {
      expect(source).toContain(`--sky-drift-x: ${offset}`)
      expect(source).toContain(`--sky-drift-y: ${offset}`)
    }
    const entry = read('src/main.tsx')
    expect(entry).toContain('SKY_DRIFT_DIRECTIONS')
    expect(entry).toContain('document.documentElement.dataset.skyDrift = direction')
    expect(entry.indexOf('pickSkyDriftDirection()')).toBeLessThan(entry.indexOf('createRoot('))
    expect(entry).toContain('Math.random()')
  })

  it('pins one kind and a still sky for the reproducible README screenshots', () => {
    const demo = read('electron/main/demo.ts')
    expect(demo).toContain("MENDELEY_DEMO_SKY || 'horizontal'")
    expect(demo).toContain('document.documentElement.dataset.sky=')
    expect(demo).toContain('dataset.skyMotion="off"')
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
    expect(script).toContain('radialGradient id="glow${i}"')
    for (const kind of KINDS) {
      for (const palette of ['dark', 'light']) {
        const svg = sky(kind, palette)
        // one glow per bright star, tinted per star colour
        expect((svg.match(/fill="url\(#glow\d\)"/g) ?? []).length).toBeGreaterThan(20)
        const gradient = svg.match(/<radialGradient id="glow\d">[\s\S]*?<\/radialGradient>/)
        expect((gradient?.[0].match(/<stop/g) ?? []).length).toBeGreaterThanOrEqual(4)
        // a solid circle or ellipse leaves a hard rim; both are gone
        expect(svg).not.toContain('opacity="0.10"/>')
        expect(svg).not.toMatch(/<ellipse[^>]*fill="rgb\([^)]*\)"[^>]*\/>/)
      }
    }
  })

  it('lets one brightness value drive radius and opacity together', () => {
    // A large star must always be a bright one. Drawing the two independently
    // produced big dim blobs that no camera records.
    for (const kind of KINDS) {
      for (const palette of ['dark', 'light']) {
        const stars = [...sky(kind, palette).matchAll(
          /<circle cx="[^"]+" cy="[^"]+" r="([\d.]+)" opacity="([\d.]+)"\/>/g
        )].map((m) => ({ r: Number(m[1]), a: Number(m[2]) }))
        expect(stars.length).toBeGreaterThan(1000)
        const big = stars.filter((s) => s.r >= 1.4)
        const small = stars.filter((s) => s.r <= 0.8)
        if (big.length) expect(Math.min(...big.map((s) => s.a))).toBeGreaterThan(
          Math.max(...small.map((s) => s.a))
        )
      }
    }
  })

  it('builds a band from clumps and keeps its glow on its own axis', () => {
    const script = read('scripts/make-starfield.mjs')
    // the glow angle is derived from the plane, not written down separately
    expect(script).toContain('Math.atan2(o.centre(W) - o.centre(0), W)')
    for (const kind of ['horizontal', 'diagonal']) {
      const svg = sky(kind, 'dark')
      expect((svg.match(/<ellipse/g) ?? []).length).toBeGreaterThanOrEqual(12)
      expect(svg).toContain('url(#nebV)')
    }
  })

  it('adds spikes and airglow at night only', () => {
    for (const kind of KINDS) {
      expect(sky(kind, 'dark')).toContain('url(#spikeH)')
      expect(sky(kind, 'dark')).toContain('url(#airglow)')
      expect(sky(kind, 'light')).not.toContain('url(#spikeH)')
      expect(sky(kind, 'light')).not.toContain('url(#airglow)')
    }
  })

  it('thins faint stars out in daylight instead of keeping them all', () => {
    // The day palette must draw faint stars more weakly than the night one,
    // or the pale panes look dusty.
    const faintOpacities = (svg: string) =>
      [...svg.matchAll(/r="0\.[0-6]\d*" opacity="([\d.]+)"/g)].map((m) => Number(m[1]))
    for (const kind of KINDS) {
      const dark = faintOpacities(sky(kind, 'dark'))
      const light = faintOpacities(sky(kind, 'light'))
      expect(dark.length).toBeGreaterThan(0)
      expect(Math.max(...light)).toBeLessThan(Math.max(...dark))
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
