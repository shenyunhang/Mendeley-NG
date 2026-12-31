/**
 * Builds eight committed SVGs: four kinds of sky, each in a night and a day
 * palette. The reader gets a different kind on every launch.
 *
 * The references were three Milky Way photographs (a horizontal band across a
 * dense star field) and one Andromeda photograph (a tilted spiral disk with a
 * bright core against sparse stars). Four compositions come out of them:
 *   horizontal  -- near-level band with a bulge right of centre
 *   diagonal    -- the band tilted from upper left to lower right
 *   spiral      -- inclined disk, two arms with blue knots, luminous nucleus
 *   field       -- no band: open clusters and a faint nebula complex
 *
 * What makes it read as a photograph rather than as dots:
 *   - one brightness value per star drives its radius, its opacity and its
 *     colour. A large star is always a bright one, faint stars are neutral
 *     and only bright ones show a tint, as in a real exposure. The earlier
 *     version drew radius and opacity independently, which produced large,
 *     dim blobs no camera records;
 *   - brightness follows a steep power law: thousands of pinpricks, a few
 *     dozen bright stars, half a dozen with diffraction spikes;
 *   - a Milky Way band is a chain of star clouds, not a smooth spray, so the
 *     band is built from clumps with their own soft glow;
 *   - every glow uses three or more stops, so light falls off smoothly instead
 *     of in a cone that leaves an elliptical edge;
 *   - the field thins towards the corners (a density vignette, not dark paint,
 *     which would grey the panes) and a faint airglow sits near the bottom.
 *
 * Dust lanes are deliberately absent: they read as dirt on a pale surface and
 * hide the band's own stars on a dark one.
 *
 * Both palettes are rendered from the SAME geometry, so switching theme never
 * moves a star. Each variant has its own fixed seed, so a rebuild is a no-op
 * in git. Colours stay in the app's cool family (red never above blue), and
 * use rgb() rather than hex for the same reason the stylesheets do.
 */
import fs from 'node:fs'
import path from 'node:path'
import { root } from './_shared.mjs'

const W = 1600
const H = 1000

/* --------------------------------------------------------------- utilities */

/** mulberry32: small, fast, and -- unlike Math.random -- repeatable. */
function makeRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** Box-Muller, so every distribution fades instead of ending on a line. */
const gaussian = (rand) =>
  Math.sqrt(-2 * Math.log(Math.max(1e-9, rand()))) *
  Math.cos(2 * Math.PI * rand())
const fixed = (v, digits) => Number(v.toFixed(digits))
const degrees = (radians) => fixed((radians * 180) / Math.PI, 2)
const pick = (rand, list) => list[Math.floor(rand() * list.length)]

/* ------------------------------------------------------------------- stars */

/** Brightness at or above this gets a glow; nothing below it can reach it. */
const BRIGHT = 0.62
/** The steep end of the luminosity function: almost everything is faint. */
const faint = (rand) => Math.pow(rand(), 4.2) * BRIGHT * 0.98
const bright = (rand) => BRIGHT + rand() * (1 - BRIGHT)

function star(rand, x, y, exposure) {
  // 暗端分得更细；同一档亮度决定半径、两套透明度和是否显色。
  const b = exposure < BRIGHT
    ? fixed((Math.round(7 * Math.sqrt(exposure / BRIGHT)) / 7) ** 2 * BRIGHT * 0.98, 3)
    : fixed(exposure, 3)
  return {
    x: fixed(x, 1), y: fixed(y, 1), b,
    r: fixed(0.32 + 1.75 * b ** 0.65, 2),
    tint: b < 0.18 ? 0 : Math.floor(rand() * 4)
  }
}

/** Uniform scatter that thins towards the corners, so the frame has depth
 *  without painting anything dark over the panes. */
function vignetteScatter(rand, stars, count, strength) {
  let placed = 0
  for (let guard = 0; placed < count && guard < count * 30; guard++) {
    const x = rand() * W
    const y = rand() * H
    const d2 = 0.5 * ((x - W / 2) / (W / 2)) ** 2 + 0.5 * ((y - H / 2) / (H / 2)) ** 2
    if (rand() > 1 - strength * d2) continue
    stars.push(star(rand, x, y, faint(rand)))
    placed++
  }
}

const CLOUD_TINTS = ['neb', 'nebV', 'nebC']

/* ------------------------------------------------------------------ skies */

/**
 * A Milky Way band. `centre(x)` is the galactic plane; the glow is rotated
 * by the angle that plane actually has, computed rather than written down --
 * the first diagonal version drew the stars at 26.6 degrees and the glow at
 * 39, which is why the band looked smeared off its own stars.
 */
function bandSky(rand, o) {
  const stars = []
  const clouds = []
  const tilt = Math.atan2(o.centre(W) - o.centre(0), W)
  const angle = degrees(tilt)

  // 椭圆内的星点与辉光使用同一组主轴，而不是分别沿屏幕的 x、y 轴采样。
  function knot(cx, cy, sx, sy, rotation, count, g, op) {
    const cos = Math.cos(rotation), sin = Math.sin(rotation)
    for (let i = 0; i < count; i++) {
      const u = gaussian(rand) * sx, v = gaussian(rand) * sy
      stars.push(star(rand, cx + u * cos - v * sin, cy + u * sin + v * cos, faint(rand)))
    }
    clouds.push({ cx, cy, rx: sx * 2.8, ry: sy * 2.8, rot: degrees(rotation), g, op })
  }

  // the unresolved band, a wide halo and a narrower body
  clouds.push(
    { cx: W / 2, cy: o.centre(W / 2), rx: W * 0.95, ry: o.sigma * 2.8, rot: angle, g: 'neb', op: 0.55 },
    { cx: W / 2, cy: o.centre(W / 2), rx: W * 0.88, ry: o.sigma * 1.25, rot: angle, g: 'nebV', op: 0.45 }
  )

  // the smooth part of the band
  for (let i = 0; i < o.band; i++) {
    const x = rand() * W
    stars.push(star(rand, x, o.centre(x) + gaussian(rand) * o.sigma, faint(rand)))
  }

  // star clouds: dense knots with their own glow, which make the band mottled
  for (let c = 0; c < o.clumps; c++) {
    const cx = W * (c + 0.15 + 0.7 * rand()) / o.clumps
    const cy = o.centre(cx) + gaussian(rand) * o.sigma * 0.34
    const sx = W * (0.024 + rand() * 0.032)
    const sy = o.sigma * (0.16 + rand() * 0.16)
    knot(cx, cy, sx, sy, tilt + (rand() - 0.5) * 0.24, o.clumpStars,
      pick(rand, CLOUD_TINTS), fixed(0.45 + rand() * 0.4, 2))
  }

  // the bulge: where the band is brightest
  const bx = o.bulge.x
  const by = o.centre(bx)
  knot(bx, by, o.bulge.sx, o.bulge.sy, tilt, o.bulge.count, 'core', 0.85)

  vignetteScatter(rand, stars, o.background, 0.45)
  for (let i = 0; i < o.bright; i++) {
    const x = rand() * W
    const y = rand() < 0.7 ? o.centre(x) + gaussian(rand) * o.sigma * 0.8 : rand() * H
    stars.push(star(rand, x, y, bright(rand)))
  }
  return { stars, clouds }
}

const horizontalSky = (rand) =>
  bandSky(rand, {
    centre: (x) => H * 0.46 + (x / W - 0.5) * H * 0.10,
    sigma: H * 0.12,
    band: 880,
    clumps: 10,
    clumpStars: 42,
    bulge: { x: W * 0.66, count: 170, sx: W * 0.07, sy: H * 0.06 },
    background: 420,
    bright: 30
  })

const diagonalSky = (rand) =>
  bandSky(rand, {
    centre: (x) => H * (0.10 + 0.80 * (x / W)),
    sigma: H * 0.085,
    band: 820,
    clumps: 11,
    clumpStars: 38,
    bulge: { x: W * 0.55, count: 130, sx: W * 0.06, sy: H * 0.05 },
    background: 300,
    bright: 34
  })

/** Andromeda: an inclined disk whose light falls off exponentially from the
 *  centre, two arms studded with blue star-forming knots, a bright nucleus
 *  and its two small companions. */
function spiralSky(rand) {
  const stars = []
  const clouds = []
  const cx = W * 0.47
  const cy = H * 0.48
  const tilt = -0.56
  const q = 0.42 // apparent axis ratio of the inclined disk
  const rot = degrees(tilt)
  const place = (px, py) => [
    cx + px * Math.cos(tilt) - py * Math.sin(tilt),
    cy + px * Math.sin(tilt) + py * Math.cos(tilt)
  ]

  // disk light, outer to inner, then the nucleus
  clouds.push(
    { cx, cy, rx: W * 0.36, ry: W * 0.36 * q, rot, g: 'neb', op: 0.6 },
    { cx, cy, rx: W * 0.22, ry: W * 0.22 * q, rot, g: 'nebV', op: 0.65 },
    { cx, cy, rx: W * 0.10, ry: W * 0.10 * q * 1.2, rot, g: 'core', op: 0.95 },
    { cx, cy, rx: W * 0.047, ry: W * 0.031, rot, g: 'core', op: 1 }
  )

  // 面亮度按指数衰减：环带面积与 r 成正比，所以半径取两个指数变量之和。
  // 不截断长尾到同一半径，也不把中央一圈的光挤到几个像素里。
  for (let i = 0; i < 580; i++) {
    const r = -Math.log((1 - rand()) * (1 - rand())) * W * 0.079
    const a = rand() * Math.PI * 2
    const [x, y] = place(Math.cos(a) * r, Math.sin(a) * r * q)
    stars.push(star(rand, x, y, faint(rand)))
  }

  // two logarithmic arms, each with a few blue knots along it
  for (let arm = 0; arm < 2; arm++) {
    for (let i = 0; i < 170; i++) {
      const t = 0.3 + (i / 170) * Math.PI * 2.3
      const r = W * 0.034 * Math.exp(0.24 * t)
      const a = t + arm * Math.PI
      const [x, y] = place(
        Math.cos(a) * r + gaussian(rand) * W * 0.01,
        (Math.sin(a) * r + gaussian(rand) * W * 0.01) * q
      )
      stars.push(star(rand, x, y, faint(rand)))
    }
    for (let k = 0; k < 5; k++) {
      const t = 1.4 + rand() * Math.PI * 1.9
      const r = W * 0.034 * Math.exp(0.24 * t)
      const a = t + arm * Math.PI
      const [kx, ky] = place(Math.cos(a) * r, Math.sin(a) * r * q)
      for (let i = 0; i < 9; i++) {
        stars.push(star(rand, kx + gaussian(rand) * 4, ky + gaussian(rand) * 3, faint(rand)))
      }
      clouds.push({ cx: kx, cy: ky, rx: W * 0.012, ry: W * 0.009, rot, g: 'nebC', op: 0.8 })
    }
  }

  // the two companions the reference carries: one round and close, one long
  clouds.push(
    { cx: W * 0.585, cy: H * 0.40, rx: W * 0.016, ry: W * 0.014, rot: 0, g: 'core', op: 0.75 },
    { cx: W * 0.30, cy: H * 0.70, rx: W * 0.034, ry: W * 0.014, rot: -18, g: 'core', op: 0.55 }
  )

  vignetteScatter(rand, stars, 230, 0.5)
  for (let i = 0; i < 22; i++) stars.push(star(rand, rand() * W, rand() * H, bright(rand)))
  return { stars, clouds }
}

/** No band at all: a deep field with two open clusters and a faint nebula. */
function fieldSky(rand) {
  const stars = []
  const clouds = []
  vignetteScatter(rand, stars, 1050, 0.35)

  for (const [cx, cy, n, sx, sy] of [
    [W * 0.27, H * 0.33, 170, W * 0.06, H * 0.075],
    [W * 0.76, H * 0.71, 130, W * 0.05, H * 0.065]
  ]) {
    for (let i = 0; i < n; i++) {
      stars.push(star(rand, cx + gaussian(rand) * sx, cy + gaussian(rand) * sy, faint(rand)))
    }
    // an open cluster is recognised by its handful of bright members
    for (let i = 0; i < 6; i++) {
      stars.push(star(rand, cx + gaussian(rand) * sx * 0.7, cy + gaussian(rand) * sy * 0.7, bright(rand)))
    }
    clouds.push({ cx, cy, rx: sx * 2.6, ry: sy * 2.6, rot: 0, g: 'core', op: 0.35 })
  }

  // a nebula complex: overlapping clouds of two tints, none of them round
  const nx = W * 0.6
  const ny = H * 0.28
  for (let i = 0; i < 7; i++) {
    clouds.push({
      cx: nx + gaussian(rand) * W * 0.06,
      cy: ny + gaussian(rand) * H * 0.06,
      rx: W * (0.05 + rand() * 0.07),
      ry: H * (0.04 + rand() * 0.06),
      rot: fixed((rand() - 0.5) * 120, 2),
      g: pick(rand, ['nebV', 'nebC']),
      op: fixed(0.35 + rand() * 0.35, 2)
    })
  }

  for (let i = 0; i < 22; i++) stars.push(star(rand, rand() * W, rand() * H, bright(rand)))
  return { stars, clouds }
}

const SKIES = [
  { name: 'horizontal', seed: 0x484f5231, build: horizontalSky },
  { name: 'diagonal', seed: 0x4449414c, build: diagonalSky },
  { name: 'spiral', seed: 0x53504952, build: spiralSky },
  { name: 'field', seed: 0x4649454c, build: fieldSky }
]

/* ---------------------------------------------------------------- palettes */

const PALETTES = {
  dark: {
    // neutral, blue-white, lavender, cyan: the cool half of a real sky
    tints: ['rgb(232,238,250)', 'rgb(190,214,255)', 'rgb(214,204,255)', 'rgb(196,236,255)'],
    glowPeak: 0.5,
    clouds: {
      neb: ['rgb(110,150,240)', 0.18],
      nebV: ['rgb(132,108,236)', 0.15],
      nebC: ['rgb(72,186,226)', 0.13],
      core: ['rgb(228,236,255)', 0.40]
    },
    alpha: (s) => fixed(0.22 + 0.78 * s.b ** 0.45, 2),
    spikes: 0.55,
    airglow: ['rgb(56,96,170)', 0.14]
  },
  light: {
    tints: ['rgb(52,82,128)', 'rgb(40,84,150)', 'rgb(70,74,150)', 'rgb(30,98,140)'],
    glowPeak: 0.22,
    clouds: {
      neb: ['rgb(90,150,210)', 0.06],
      nebV: ['rgb(110,120,205)', 0.05],
      nebC: ['rgb(80,160,200)', 0.045],
      core: ['rgb(90,150,210)', 0.09]
    },
    // In daylight a faint star is not seen at all; keeping it at full
    // opacity is what made the day palette look dusty.
    alpha: (s) => fixed(0.05 + 0.62 * Math.pow(s.b, 0.8), 2),
    spikes: 0,
    airglow: null
  }
}

/* ------------------------------------------------------------------ render */

function defsFor(p) {
  const stops = (color, list) =>
    list.map(([o, a]) => `<stop offset="${o}" stop-color="${color}" stop-opacity="${fixed(a, 3)}"/>`).join('')
  const parts = []
  // 平缓的中心与长尾衔接星云的盘、核和底光，不在椭圆外沿留下亮边。
  for (const [id, [color, alpha]] of Object.entries(p.clouds)) {
    const falloff = [[0, alpha], [0.18, alpha * 0.89], [0.48, alpha * 0.38], [0.78, alpha * 0.065], [1, 0]]
    parts.push(`<radialGradient id="${id}">${stops(color, falloff)}</radialGradient>`)
  }
  // One point-spread function per star tint, so a halo has its star's colour.
  p.tints.forEach((color, i) => {
    parts.push(
      `<radialGradient id="glow${i}">` +
        stops(color, [[0, p.glowPeak], [0.1, p.glowPeak * 0.62], [0.28, p.glowPeak * 0.25], [0.55, p.glowPeak * 0.07], [1, 0]]) +
        `</radialGradient>`
    )
  })
  if (p.spikes) {
    const spike = [[0, 0], [0.42, 0.22], [0.5, 0.9], [0.58, 0.22], [1, 0]]
    parts.push(
      `<linearGradient id="spikeH" x1="0" y1="0" x2="1" y2="0">${stops(p.tints[0], spike)}</linearGradient>`,
      `<linearGradient id="spikeV" x1="0" y1="0" x2="0" y2="1">${stops(p.tints[0], spike)}</linearGradient>`
    )
  }
  if (p.airglow) {
    parts.push(
      `<linearGradient id="airglow" x1="0" y1="0" x2="0" y2="1">${stops(p.airglow[0], [[0, 0], [1, p.airglow[1]]])}</linearGradient>`
    )
  }
  return `<defs>${parts.join('')}</defs>`
}

function cloudShapes(clouds) {
  return clouds
    .map(
      (c) =>
        `<ellipse cx="${fixed(c.cx, 1)}" cy="${fixed(c.cy, 1)}" rx="${fixed(c.rx, 1)}" ry="${fixed(c.ry, 1)}" ` +
        `fill="url(#${c.g})" fill-opacity="${c.op}"` +
        (c.rot ? ` transform="rotate(${c.rot} ${fixed(c.cx, 1)} ${fixed(c.cy, 1)})"` : '') +
        `/>`
    )
    .join('')
}

function starShapes(stars, p) {
  const batches = new Map()
  const halos = [], cores = []
  for (const s of stars) {
    if (s.b < BRIGHT) {
      const key = `${s.b}:${s.tint}`
      if (!batches.has(key)) batches.set(key, { sample: s, dots: [] })
      // 单独的 M 不会着色；h0 加圆端帽才会画出直径为 stroke-width 的点。
      batches.get(key).dots.push(`M${s.x} ${s.y}h0`)
    } else {
      halos.push(`<circle cx="${s.x}" cy="${s.y}" r="${fixed(s.r * 7, 1)}" fill="url(#glow${s.tint})"/>`)
      cores.push(`<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="${p.tints[s.tint]}" fill-opacity="${p.alpha(s)}"/>`)
    }
  }
  const paths = Array.from(batches.values(), ({ sample: s, dots }) =>
    `<path stroke="${p.tints[s.tint]}" stroke-width="${fixed(2 * s.r, 2)}" stroke-opacity="${p.alpha(s)}" d="${dots.join('')}"/>`)
  return `<g fill="none" stroke-linecap="round">${paths.join('')}</g>${halos.join('')}${cores.join('')}`
}

/** Four-point diffraction spikes on the very brightest stars, all at the same
 *  angle as a real telescope's vanes would put them. Night only. */
function spikeShapes(stars, p) {
  if (!p.spikes) return ''
  return [...stars]
    .filter((s) => s.b >= BRIGHT)
    .sort((a, b) => b.b - a.b)
    .slice(0, 6)
    .map((s) => {
      const len = fixed(14 + 26 * ((s.b - BRIGHT) / (1 - BRIGHT)), 1)
      const w = 0.9
      return (
        `<rect x="${fixed(s.x - len, 1)}" y="${fixed(s.y - w / 2, 2)}" width="${fixed(len * 2, 1)}" height="${w}" fill="url(#spikeH)" fill-opacity="${p.spikes}"/>` +
        `<rect x="${fixed(s.x - w / 2, 2)}" y="${fixed(s.y - len, 1)}" width="${w}" height="${fixed(len * 2, 1)}" fill="url(#spikeV)" fill-opacity="${p.spikes}"/>`
      )
    })
    .join('')
}

function svgFor(name, sky, paletteName) {
  const p = PALETTES[paletteName]
  // Built as parts and joined, so a palette without airglow leaves no
  // whitespace-only line in the file.
  const parts = [defsFor(p)]
  if (p.airglow) {
    parts.push(`<rect x="0" y="${H * 0.7}" width="${W}" height="${H * 0.3}" fill="url(#airglow)"/>`)
  }
  parts.push(cloudShapes(sky.clouds), starShapes(sky.stars, p), spikeShapes(sky.stars, p))
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" ` +
    `width="${W}" height="${H}" role="img" aria-label="Mendeley NG ${name} star field">\n` +
    `  <!-- generated by scripts/make-starfield.mjs; edit the generator, not this file -->\n` +
    `  ${parts.filter(Boolean).join('\n  ')}\n` +
    `</svg>\n`
  )
}

/* ------------------------------------------------------------------ output */

const assets = path.join(root, 'assets')
const check = process.argv.includes('--check')
/** `--check` is the CI/drift gate and deliberately does not create assets/:
 *  a missing file or a path replaced by a directory should be reported as the
 *  named "generated content differs" failure, not as a raw ENOENT/EISDIR
 *  stack. The generated SVGs are a few hundred KB. [推断] */
const MAX_STARFIELD_TEXT_CHARS = 4 * 1024 * 1024
if (!check) fs.mkdirSync(assets, { recursive: true })
for (const variant of SKIES) {
  const sky = variant.build(makeRandom(variant.seed))
  // 只裁掉画外星，不把高斯分布的尾部压到同一行或列；按最终输出精度判断。
  sky.stars = sky.stars.filter(({ x, y }) => x > 0 && x < W && y > 0 && y < H)
  const glowing = sky.stars.filter((s) => s.b >= BRIGHT).length
  for (const paletteName of ['dark', 'light']) {
    const file = path.join(assets, `starfield-${variant.name}-${paletteName}.svg`)
    const text = svgFor(variant.name, sky, paletteName)
    if (check) {
      // Git 在 Windows 检出时可能把 LF 换成 CRLF；生成器本身总是写 LF。
      let current
      try {
        // The character ceiling below only runs after the whole file has been
        // read and decoded. Refuse an inflated or replaced asset by its stat
        // first; UTF-8 can use up to twice the byte count in the worst case,
        // so this is a read budget, not the exact drift test. [推断]
        if (fs.statSync(file).size > MAX_STARFIELD_TEXT_CHARS * 2) {
          throw new Error('文件过大')
        }
        current = fs.readFileSync(file, 'utf8')
      } catch (e) {
        throw new Error(`生成内容与 ${file} 不一致：${String(e)}`)
      }
      if (current.length > MAX_STARFIELD_TEXT_CHARS || current.replace(/\r\n/g, '\n') !== text) {
        throw new Error(`生成内容与 ${file} 不一致`)
      }
    } else {
      fs.writeFileSync(file, text)
    }
    console.log(
      `${check ? 'checked' : 'wrote'} assets/starfield-${variant.name}-${paletteName}.svg ${Buffer.byteLength(text)} bytes ` +
        `(${sky.stars.length} stars, ${glowing} glowing, ${sky.clouds.length} clouds)`
    )
  }
}
console.log('generated by scripts/make-starfield.mjs; run `npm run starfield` to rebuild')
