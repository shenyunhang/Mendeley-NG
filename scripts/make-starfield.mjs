/**
 * Builds eight committed SVGs: four kinds of sky, each in a night and a day
 * palette. The reader gets a different kind on every launch.
 *
 * The references were three Milky Way photographs (a horizontal band across a
 * dense star field) and one Andromeda photograph (a tilted spiral disk with a
 * bright core against sparse stars). Four compositions come out of them:
 *   horizontal  -- near-level band, bright core right of centre, dense field
 *   diagonal    -- the steeply tilted band from upper left to lower right
 *   spiral      -- tilted disk, two logarithmic arms, luminous nucleus
 *   field       -- no band at all: an even, dense star field with two clusters
 *
 * Dust lanes are deliberately absent. They read as dirt on a pale surface and
 * hide the band's own stars on a dark one; the references' bright, unbroken
 * starlight is the part worth keeping.
 *
 * Both palettes are rendered from the SAME star array, so switching theme
 * never moves a star. Each variant has its own fixed seed, so a rebuild is a
 * no-op in git. The SVGs are committed for the same reason the icons are:
 * packaging and dev builds never need this script or anything it imports.
 *
 * Colours use rgb()/rgba() rather than hex: the cool-slate guard reads every
 * stylesheet for warm colours, and staying in one cool family also keeps the
 * field in step with the violet -> cyan brand gradient.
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
/** Box-Muller, so a band's edge fades instead of ending on a hard line. */
const gaussian = (rand) =>
  Math.sqrt(-2 * Math.log(Math.max(1e-9, rand()))) *
  Math.cos(2 * Math.PI * rand())
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const fixed = (v, digits) => Number(v.toFixed(digits))

/** One star. A high power on the radius means most are pinpricks and only a
 *  few are large; bright ones additionally get a halo in starShapes(). */
function pin(rand, x, y, bright = false) {
  return {
    x: fixed(x, 1),
    y: fixed(y, 1),
    r: bright
      ? fixed(1.5 + rand() * 1.6, 2)
      : fixed(0.35 + Math.pow(rand(), 5) * 1.9, 2),
    a: bright
      ? fixed(0.82 + rand() * 0.18, 2)
      : fixed(0.28 + Math.pow(rand(), 1.6) * 0.68, 2),
    tier: Math.floor(rand() * 3),
    bright
  }
}
const scatter = (rand, stars, count) => {
  for (let i = 0; i < count; i++) stars.push(pin(rand, rand() * W, rand() * H))
}

/* ------------------------------------------------------------------ layouts */

/** ref1 / ref2: a band almost level with the horizon, slightly brighter to
 *  the right, and starlight over the whole frame rather than only in the band. */
function horizontalStars(rand) {
  const stars = []
  const centre = (x) => H * 0.50 + (x / W - 0.5) * H * 0.07
  for (let i = 0; i < 820; i++) {
    const x = rand() * W
    stars.push(pin(rand, x, clamp(centre(x) + gaussian(rand) * H * 0.145, 0, H)))
  }
  scatter(rand, stars, 420)
  for (let i = 0; i < 32; i++) {
    const x = rand() * W
    stars.push(pin(rand, x, clamp(centre(x) + gaussian(rand) * H * 0.09, 0, H), true))
  }
  return stars
}

/** The steep band from upper left to lower right. */
function diagonalStars(rand) {
  const stars = []
  const plane = (x) => H * (0.10 + 0.80 * (x / W))
  for (let i = 0; i < 780; i++) {
    const x = rand() * W
    stars.push(pin(rand, x, clamp(plane(x) + gaussian(rand) * H * 0.082, 0, H)))
  }
  scatter(rand, stars, 260)
  for (let i = 0; i < 34; i++) {
    const x = rand() * W
    stars.push(
      pin(rand, x, rand() < 0.75
        ? clamp(plane(x) + gaussian(rand) * H * 0.05, 0, H)
        : rand() * H, true)
    )
  }
  return stars
}

/** ref4: an inclined disk, two logarithmic arms and a crowded nucleus, with
 *  a much thinner field of foreground stars than a Milky Way shot. */
function spiralStars(rand) {
  const stars = []
  const cx = W * 0.48
  const cy = H * 0.50
  const tilt = -0.55
  const spin = (px, py) => [
    cx + (px - cx) * Math.cos(tilt) - (py - cy) * Math.sin(tilt),
    cy + (px - cx) * Math.sin(tilt) + (py - cy) * Math.cos(tilt)
  ]
  // disk: uniform over an ellipse, flattened to suggest the inclination
  for (let i = 0; i < 480; i++) {
    const r = Math.sqrt(rand())
    const a = rand() * Math.PI * 2
    const [x, y] = spin(cx + Math.cos(a) * r * W * 0.30, cy + Math.sin(a) * r * W * 0.30 * 0.52)
    stars.push(pin(rand, clamp(x, 0, W), clamp(y, 0, H)))
  }
  // two arms, each a logarithmic spiral with a little scatter
  for (let arm = 0; arm < 2; arm++) {
    for (let i = 0; i < 160; i++) {
      const t = 0.25 + (i / 160) * Math.PI * 2.4
      const r = W * 0.018 * Math.exp(0.22 * t)
      const a = t + arm * Math.PI
      const [x, y] = spin(
        cx + Math.cos(a) * r + gaussian(rand) * W * 0.012,
        cy + Math.sin(a) * r * 0.52 + gaussian(rand) * H * 0.012
      )
      stars.push(pin(rand, clamp(x, 0, W), clamp(y, 0, H)))
    }
  }
  // nucleus
  for (let i = 0; i < 120; i++) {
    const a = rand() * Math.PI * 2
    const r = Math.pow(rand(), 2) * W * 0.07
    stars.push(pin(rand, cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.55))
  }
  scatter(rand, stars, 220)
  for (let i = 0; i < 24; i++) stars.push(pin(rand, rand() * W, rand() * H, true))
  return stars
}

/** No band: an even, dense field with two loose clusters. */
function fieldStars(rand) {
  const stars = []
  scatter(rand, stars, 1000)
  for (const [cx, cy, n] of [
    [W * 0.28, H * 0.32, 180],
    [W * 0.74, H * 0.70, 140]
  ]) {
    for (let i = 0; i < n; i++) {
      stars.push(
        pin(rand,
          clamp(cx + gaussian(rand) * W * 0.075, 0, W),
          clamp(cy + gaussian(rand) * H * 0.09, 0, H))
      )
    }
  }
  for (let i = 0; i < 30; i++) stars.push(pin(rand, rand() * W, rand() * H, true))
  return stars
}

const LAYOUTS = [
  { name: 'horizontal', seed: 0x484f5231, stars: horizontalStars },
  { name: 'diagonal', seed: 0x4449414c, stars: diagonalStars },
  { name: 'spiral', seed: 0x53504952, stars: spiralStars },
  { name: 'field', seed: 0x4649454c, stars: fieldStars }
]

/* ---------------------------------------------------------------- palettes */

const PALETTES = {
  dark: {
    tiers: ['rgb(236,246,255)', 'rgb(178,214,255)', 'rgb(198,190,255)'],
    halo: 'rgb(190,220,255)',
    core: 'rgb(226,240,255)', coreAlpha: 0.42,
    nebula: 'rgb(120,170,255)', nebulaAlpha: 0.20,
    arm: 'rgb(109,150,245)', armAlpha: 0.16
  },
  light: {
    tiers: ['rgb(40,85,145)', 'rgb(58,105,165)', 'rgb(72,96,158)'],
    halo: 'rgb(60,105,160)',
    core: 'rgb(90,150,210)', coreAlpha: 0.10,
    nebula: 'rgb(90,150,210)', nebulaAlpha: 0.06,
    arm: 'rgb(90,150,210)', armAlpha: 0.05
  }
}

/* --------------------------------------------------------------- structures */

/** Shared gradients. A radial gradient is far cheaper than a blur filter and
 *  needs no extra compositing pass. `glow` is the star's point-spread
 *  function: several stops instead of one flat disc, so the light falls off
 *  to zero at the rim and there is no circle to see around a bright star. */
function commonDefs(p) {
  const grad = (id, color, alpha, middle) =>
    `<radialGradient id="${id}">` +
    `<stop offset="0" stop-color="${color}" stop-opacity="${alpha}"/>` +
    (middle ? `<stop offset="0.45" stop-color="${color}" stop-opacity="${fixed(alpha * 0.35, 3)}"/>` : '') +
    `<stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`
  const glow =
    `<radialGradient id="glow">` +
    `<stop offset="0" stop-color="${p.halo}" stop-opacity="0.55"/>` +
    `<stop offset="0.10" stop-color="${p.halo}" stop-opacity="0.34"/>` +
    `<stop offset="0.28" stop-color="${p.halo}" stop-opacity="0.14"/>` +
    `<stop offset="0.55" stop-color="${p.halo}" stop-opacity="0.04"/>` +
    `<stop offset="1" stop-color="${p.halo}" stop-opacity="0"/></radialGradient>`
  return (
    `<defs>${grad('core', p.core, p.coreAlpha, true)}` +
    `${grad('neb', p.nebula, p.nebulaAlpha, false)}` +
    `${grad('arm', p.arm, p.armAlpha, false)}${glow}</defs>`
  )
}
const ellipse = (cx, cy, rx, ry, fill, opacity = 1, transform = '') =>
  `<ellipse cx="${fixed(cx, 1)}" cy="${fixed(cy, 1)}" rx="${fixed(rx, 1)}" ry="${fixed(ry, 1)}" ` +
  `fill="${fill}" opacity="${opacity}"${transform ? ` transform="${transform}"` : ''}/>`

function horizontalShapes(p) {
  const tilt = `rotate(4 ${W / 2} ${H * 0.5})`
  return (
    ellipse(W / 2, H * 0.50, W * 0.86, H * 0.21, 'url(#neb)', 1, tilt) +
    ellipse(W * 0.30, H * 0.46, W * 0.22, H * 0.13, 'url(#arm)') +
    ellipse(W * 0.72, H * 0.50, W * 0.24, H * 0.17, 'url(#core)')
  )
}
function diagonalShapes(p) {
  const spin = `rotate(39 ${W / 2} ${H / 2})`
  return (
    // Gradient-filled, not flat: a solid ellipse leaves a visible rim where
    // the band ends, which reads as a drawn shape rather than starlight.
    ellipse(W / 2, H / 2, W * 0.78, H * 0.34, 'url(#neb)', 0.30, spin) +
    ellipse(W / 2, H / 2, W * 0.78, H * 0.115, 'url(#neb)', 0.80, spin) +
    ellipse(W * 0.52, H * 0.50, W * 0.20, H * 0.15, 'url(#core)', 1, spin)
  )
}
function spiralShapes(p) {
  const spin = `rotate(-32 ${W * 0.48} ${H * 0.50})`
  return (
    ellipse(W * 0.48, H * 0.50, W * 0.32, H * 0.17, 'url(#neb)', 1, spin) +
    ellipse(W * 0.48, H * 0.50, W * 0.26, H * 0.12, 'url(#arm)', 1, spin) +
    ellipse(W * 0.48, H * 0.50, W * 0.11, H * 0.08, 'url(#core)') +
    // the small companion Andromeda carries in the reference photograph
    ellipse(W * 0.79, H * 0.73, W * 0.045, H * 0.030, 'url(#core)', 0.55, spin)
  )
}
function fieldShapes(p) {
  return (
    ellipse(W / 2, H / 2, W * 0.80, H * 0.62, 'url(#neb)', 0.35) +
    ellipse(W * 0.28, H * 0.32, W * 0.20, H * 0.20, 'url(#core)', 0.45) +
    ellipse(W * 0.74, H * 0.70, W * 0.18, H * 0.18, 'url(#core)', 0.40)
  )
}
const SHAPES = {
  horizontal: horizontalShapes,
  diagonal: diagonalShapes,
  spiral: spiralShapes,
  field: fieldShapes
}

/* ------------------------------------------------------------------ render */

function starShapes(stars, p) {
  const groups = [[], [], []]
  for (const s of stars) groups[s.tier].push(s)
  return groups
    .map((group, tier) => {
      const circles = group
        .map((s) => {
          const halo = s.bright
            ? `<circle cx="${s.x}" cy="${s.y}" r="${fixed(s.r * 7, 1)}" fill="url(#glow)"/>`
            : ''
          return halo + `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" opacity="${s.a}"/>`
        })
        .join('')
      return `<g fill="${p.tiers[tier]}">${circles}</g>`
    })
    .join('')
}

function svgFor(variant, stars, paletteName) {
  const p = PALETTES[paletteName]
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" ` +
    `width="${W}" height="${H}" role="img" aria-label="Mendeley NG ${variant} star field">\n` +
    `  <!-- generated by scripts/make-starfield.mjs; edit the generator, not this file -->\n` +
    `  ${commonDefs(p)}\n` +
    `  ${SHAPES[variant](p)}\n` +
    `  ${starShapes(stars, p)}\n` +
    `</svg>\n`
  )
}

/* ------------------------------------------------------------------ output */

const assets = path.join(root, 'assets')
fs.mkdirSync(assets, { recursive: true })
for (const variant of LAYOUTS) {
  const stars = variant.stars(makeRandom(variant.seed))
  for (const paletteName of ['dark', 'light']) {
    const file = path.join(assets, `starfield-${variant.name}-${paletteName}.svg`)
    const text = svgFor(variant.name, stars, paletteName)
    fs.writeFileSync(file, text)
    console.log(
      `wrote assets/starfield-${variant.name}-${paletteName}.svg ` +
        `${text.length} bytes (${stars.length} stars)`
    )
  }
}
console.log('generated by scripts/make-starfield.mjs; run `npm run starfield` to rebuild')
