/**
 * Four kinds of generated, committed SVG sky are used as a background image,
 * one picked per launch. These guards pin that shape: a stylesheet loaded
 * after base.css, four variants each with a night and a day palette built
 * from the same star coordinates, no dust lanes, a one-shot random pick in
 * the renderer entry, and motion that never repaints the full-window layer.
 * Only opacity and transform may be animated; a paint property or a timer
 * was measured to drop the window from 60fps to 8-38fps.
 */
import { readAppSource } from './appSource'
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
  it('loads the library sky after the base theme', () => {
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

  it('paints a single noninteractive composition behind the library, never above the reader', () => {
    const source = css()
    expect(source.match(/background:\s*var\(--sky-image\)/g)).toHaveLength(1)
    const layer = source.match(/\.library-sky \{([^}]+)\}/)?.[1]
    expect(layer).toContain('z-index: -1')
    expect(layer).toContain('pointer-events: none')
    expect(layer).toContain('overflow: clip')
    expect(source).not.toMatch(/#root::|background-attachment|mix-blend-mode/)
    const app = readAppSource(read)
    expect(app).toMatch(/className="body" ref=\{bodyRef\}>\s*<div className="library-sky" aria-hidden="true"/)
    expect(app.match(/className="library-sky"/g)).toHaveLength(1)
    expect(read('src/styles/pdf.css')).toMatch(/\.pdf-pane \{[^}]*background: var\(--surface\)/)
  })

  it('opts into a visible surface and animation only when the mode and media allow it', () => {
    const source = css()
    expect(source).toMatch(/\.library-sky \{\s*display: none/)
    expect(source).toMatch(/@media screen and \(forced-colors: none\)[^{]*\{[^@]*\[data-sky-mode='still'\][^@]*display: block;/)
    const motion = source.match(/@media screen and \(forced-colors: none\) and \(prefers-reduced-motion: no-preference\) \{([\s\S]+?)\n\}/)?.[1]
    expect(motion).toContain("html[data-sky-mode='animated']:not([data-sky-motion='off']) .library-sky::after")
    expect(motion).toContain('sky-drift')
    expect(motion).toContain('sky-breath')
    expect(motion).toContain('--sky-play-state: paused')
    expect(source.match(/\banimation:/g)).toHaveLength(1)
    expect(read('src/main.tsx')).toContain("toggleAttribute('data-sky-hidden', document.hidden)")
  })

  it('moves just the repeating texture exactly one tile, using only compositor properties', () => {
    const source = css()
    expect(source).toContain('background-size: var(--sky-tile) var(--sky-tile)')
    expect(source).toContain('background-repeat: repeat')
    for (const axis of ['x', 'y']) {
      expect(source).toContain(`--travel-${axis}: calc(var(--sky-${axis}) * var(--sky-tile))`)
    }
    const frames = [...source.matchAll(/@keyframes ([\w-]+) \{([\s\S]+?)\n\}/g)]
    expect(frames.map(([, name]) => name).sort()).toEqual(['sky-breath', 'sky-drift'])
    for (const [, name, body] of frames) {
      const properties = [...body.matchAll(/\{\s*([\w-]+):/g)].map((m) => m[1])
      expect(properties).toEqual(Array(2).fill(name === 'sky-drift' ? 'transform' : 'opacity'))
      expect(body).not.toMatch(/;\s*[\w-]+:/)
    }
    expect(source).toMatch(/from \{ transform: translate3d\(0, 0, 0\); \}\s*to\s*\{ transform: translate3d\(var\(--travel-x\), var\(--travel-y\), 0\); \}/)
    expect(source).toMatch(/sky-drift [\d.]+s linear infinite/)
    expect(source).not.toMatch(/alternate|scale\(/)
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
      const rule = source.split(`html[data-sky-drift='${direction}']`)[1].split('}')[0]
      const axis = (key: string) => Number(rule.match(new RegExp(`--sky-${key}: (-?1);`))?.[1] ?? 0)
      expect([axis('x'), axis('y')]).toEqual([
        Number(direction.includes('right')) - Number(direction.includes('left')),
        Number(direction.includes('down')) - Number(direction.includes('up'))
      ])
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
  const tags = (svg: string, name: string) =>
    [...svg.matchAll(new RegExp(`<${name}\\b([^>]*)>`, 'g'))].map(([, attrs]) =>
      Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])))

  function catalogue(svg: string) {
    const batches = tags(svg, 'path').map((p) => {
      const dots = [...p.d.matchAll(/M([\d.]+) ([\d.]+)h0/g)]
      expect(dots.length).toBeGreaterThan(0)
      expect(dots.map(([command]) => command).join('')).toBe(p.d)
      return { r: Number(p['stroke-width']) / 2, a: Number(p['stroke-opacity']),
        points: dots.map(([, x, y]) => [Number(x), Number(y)]) }
    })
    const circles = tags(svg, 'circle')
    const cores = circles.filter((c) => c.fill.startsWith('rgb('))
    const halos = circles.filter((c) => c.fill.startsWith('url(#glow'))
    return { batches, cores, halos }
  }

  it('regenerates the committed SVG content without writing to the working tree', async () => {
    const { execFileSync } = await import('node:child_process')
    expect(JSON.parse(read('package.json')).scripts.starfield).toContain('make-starfield.mjs')
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/make-starfield.mjs'), '--check'])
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

  it.each(KINDS)('%s keeps thousands of dots inside a bounded SVG', (kind) => {
    for (const palette of ['dark', 'light']) {
      const svg = sky(kind, palette)
      const { batches, cores } = catalogue(svg)
      const dots = batches.flatMap((b) => b.points)
      expect(dots.length).toBeGreaterThan(1000)
      expect(dots.length).toBeLessThan(2200)
      expect(batches.length).toBeLessThanOrEqual(32)
      expect(dots.concat(cores.map((c) => [+c.cx, +c.cy]))
        .every(([x, y]) => x > 0 && x < 1600 && y > 0 && y < 1000)).toBe(true)
      expect(svg).toContain('<g fill="none" stroke-linecap="round"><path')
      expect(svg).not.toMatch(/<polyline|<filter|<mask|\sopacity=|#[0-9a-fA-F]{6}\b/)
      expect([...svg.matchAll(/rgb\((\d+),\d+,(\d+)\)/g)].every(([, r, b]) => +r <= +b)).toBe(true)
      expect(Buffer.byteLength(svg)).toBeLessThan(45_000)
      expect((svg.match(/<[a-zA-Z]/g) ?? []).length).toBeLessThan(200)
    }
  })

  it.each(KINDS)('%s centres a fading halo on each bright core', (kind) => {
    for (const palette of ['dark', 'light']) {
      const svg = sky(kind, palette)
      const { halos, cores } = catalogue(svg)
      expect(cores.length).toBeGreaterThan(20)
      expect(cores.length).toBeLessThanOrEqual(40)
      expect(halos.map(({ cx, cy }) => [cx, cy])).toEqual(cores.map(({ cx, cy }) => [cx, cy]))
      expect(halos.every((h, i) => +h.r > +cores[i].r)).toBe(true)
      for (const fill of new Set(halos.map((h) => h.fill))) {
        const id = fill.slice(5, -1)
        const gradient = svg.split(`<radialGradient id="${id}">`)[1]?.split('</radialGradient>')[0] ?? ''
        const stops = tags(gradient, 'stop')
        expect(stops.length).toBeGreaterThanOrEqual(4)
        expect(+stops[0]['stop-opacity']).toBeGreaterThan(0)
        expect(stops[stops.length - 1]['stop-opacity']).toBe('0')
      }
    }
  })

  it.each(KINDS)('%s ties apparent brightness to size across batches and cores', (kind) => {
    for (const palette of ['dark', 'light']) {
      const { batches, cores } = catalogue(sky(kind, palette))
      const levels = [...batches, ...cores.map((c) => ({ r: +c.r, a: +c['fill-opacity'] }))]
        .sort((a, b) => a.r - b.r || a.a - b.a)
      expect(new Set(batches.map((b) => b.r)).size).toBeGreaterThanOrEqual(5)
      expect(levels.every(({ r, a }, i) => r > 0 && a > 0 && a <= 1 && (!i || a >= levels[i - 1].a))).toBe(true)
      expect(levels[levels.length - 1].a).toBeGreaterThan(2 * levels[0].a)
    }
  })

  it('strings elongated clumps along the diagonal, with more stars on-axis than across it', () => {
    const svg = sky('diagonal', 'dark')
    const dots = catalogue(svg).batches.flatMap((b) => b.points)
    const knots = tags(svg, 'ellipse').filter((e) => +e.rx < 400 && e.fill !== 'url(#core)')
    expect(knots.length).toBeGreaterThanOrEqual(8)
    expect(new Set(knots.map((e) => Math.floor(+e.cx / 400))).size).toBe(4)
    const hits = (mirror: number) => knots.reduce((sum, e) => {
      expect(Math.abs(+e.cy - (100 + 0.5 * +e.cx))).toBeLessThan(85)
      const angle = Number(e.transform.match(/rotate\(([\d.-]+)/)?.[1]) * Math.PI / 180
      expect(Math.abs(Math.tan(angle) - 0.5)).toBeLessThan(0.2)
      const c = Math.cos(angle), s = mirror * Math.sin(angle)
      return sum + dots.filter(([x, y]) => {
        const dx = x - +e.cx, dy = y - +e.cy
        return ((dx * c + dy * s) / +e.rx) ** 2 + ((dy * c - dx * s) / +e.ry) ** 2 < 0.57 ** 2
      }).length
    }, 0)
    expect(hits(1)).toBeGreaterThan(1.2 * hits(-1))
  })

  it('lights the spiral nucleus with extended gradients rather than a pile of points', () => {
    const svg = sky('spiral', 'dark')
    const [disk] = tags(svg, 'ellipse')
    const nucleus = tags(svg, 'ellipse').filter((e) => e.cx === disk.cx && e.cy === disk.cy && e.fill === 'url(#core)')
    expect(nucleus.length).toBeGreaterThanOrEqual(2)
    expect(nucleus.every((e) => +e.ry > 24 && +e['fill-opacity'] >= 0.8)).toBe(true)
    const inCore = ([x, y]: number[]) => Math.hypot(x - +disk.cx, y - +disk.cy) < 12
    const { batches, cores } = catalogue(svg)
    expect(batches.flatMap((b) => b.points).filter(inCore).length).toBeLessThan(12)
    expect(cores.some((c) => inCore([+c.cx, +c.cy]))).toBe(false)
  })

  it('adds spikes and airglow at night only', () => {
    for (const kind of KINDS) {
      expect(sky(kind, 'dark')).toContain('url(#spikeH)')
      expect(sky(kind, 'dark')).toContain('url(#airglow)')
      expect(sky(kind, 'light')).not.toContain('url(#spikeH)')
      expect(sky(kind, 'light')).not.toContain('url(#airglow)')
    }
  })

  it.each(KINDS)('%s changes exposure without moving any geometry between themes', (kind) => {
    const darkSvg = sky(kind, 'dark'), lightSvg = sky(kind, 'light')
    const dark = catalogue(darkSvg), light = catalogue(lightSvg)
    expect(light.batches.map(({ points, r }) => [points, r]))
      .toEqual(dark.batches.map(({ points, r }) => [points, r]))
    expect(light.batches.every((b, i) => b.a < dark.batches[i].a)).toBe(true)
    const circles = (svg: string) => tags(svg, 'circle').map(({ cx, cy, r }) => [cx, cy, r])
    expect(circles(lightSvg)).toEqual(circles(darkSvg))
    expect(tags(lightSvg, 'ellipse')).toEqual(tags(darkSvg, 'ellipse'))
  })
})
