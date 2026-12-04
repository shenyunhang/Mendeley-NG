/**
 * Builds assets/starfield-dark.svg and assets/starfield-light.svg from one
 * description of the sky.
 *
 * A galaxy is not a handful of evenly spaced dots. Most of its stars sit in
 * a diagonal band seen edge-on, thinning out by a Gaussian falloff on either
 * side; a few bright ones have halos, and dark dust lanes cut the band into
 * the pieces a real photograph shows. Writing a thousand radial-gradients by
 * hand in CSS would be both unmaintainable and larger than this file, so the
 * field is generated once, deterministically, and the SVG is committed --
 * exactly the reason build/icon.* are checked in. Packaging and dev builds
 * never need this script or anything it imports.
 *
 * Both palettes are rendered from the SAME star array. A star must not move
 * or appear/disappear when the reader switches theme; only its colour and
 * the dust lanes change. The seed is fixed so a rebuild is a no-op in git.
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
const SEED = 0x4d4e4747 // "MNGG": arbitrary but fixed, never changed lightly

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
const rand = makeRandom(SEED)

/** Box-Muller, so the band's edge fades instead of ending on a hard line. */
function gaussian() {
  const u = Math.max(1e-9, rand())
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand())
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const fixed = (v, digits) => Number(v.toFixed(digits))

/** The galactic plane, tilted from upper left to lower right. */
const planeAt = (x) => H * (0.10 + 0.80 * (x / W))
const PLANE_SIGMA = H * 0.082

/* ------------------------------------------------------------------ stars */

/** tier picks one of three cool colours; a high power on the radius means
 *  most stars are pinpricks and only a few are large. */
function star(x, y, bright = false) {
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

const stars = []
// the band: dense, Gaussian around the plane
for (let i = 0; i < 780; i++) {
  const x = rand() * W
  stars.push(star(x, clamp(planeAt(x) + gaussian() * PLANE_SIGMA, 0, H)))
}
// the rest of the sky: sparse and uniform, so empty corners are not empty
for (let i = 0; i < 260; i++) stars.push(star(rand() * W, rand() * H))
// a few named-bright stars with halos, mostly inside the band
for (let i = 0; i < 34; i++) {
  const x = rand() * W
  const y = rand() < 0.75
    ? clamp(planeAt(x) + gaussian() * PLANE_SIGMA * 0.6, 0, H)
    : rand() * H
  stars.push(star(x, y, true))
}

/* --------------------------------------------------------------- palettes */

const PALETTES = {
  dark: {
    tiers: ['rgb(236,246,255)', 'rgb(178,214,255)', 'rgb(198,190,255)'],
    halo: 'rgb(190,220,255)',
    nebula: [
      { color: 'rgb(109,59,245)', alpha: 0.20 },
      { color: 'rgb(31,209,229)', alpha: 0.14 },
      { color: 'rgb(120,170,255)', alpha: 0.16 }
    ],
    planeGlow: 'rgb(150,190,255)',
    planeAlpha: 0.16,
    dust: 'rgb(6,10,18)',
    dustAlpha: 0.34
  },
  light: {
    tiers: ['rgb(40,85,145)', 'rgb(58,105,165)', 'rgb(72,96,158)'],
    halo: 'rgb(60,105,160)',
    nebula: [
      { color: 'rgb(90,150,210)', alpha: 0.05 },
      { color: 'rgb(90,150,210)', alpha: 0.04 },
      { color: 'rgb(90,150,210)', alpha: 0.04 }
    ],
    planeGlow: 'rgb(120,165,215)',
    planeAlpha: 0.05,
    dust: null,
    dustAlpha: 0
  }
}

/* ------------------------------------------------------------------- parts */

/** Three soft elliptical clouds along the plane. A radial gradient is far
 *  cheaper than a blur filter and needs no extra compositing pass. */
function nebulaDefs(p) {
  return p.nebula
    .map(
      (n, i) =>
        `<radialGradient id="neb${i}"><stop offset="0" stop-color="${n.color}" stop-opacity="${n.alpha}"/>` +
        `<stop offset="1" stop-color="${n.color}" stop-opacity="0"/></radialGradient>`
    )
    .join('')
}
function nebulaShapes(p) {
  const spots = [
    [0.30, 0.36, 0.34, 0.13],
    [0.62, 0.58, 0.30, 0.11],
    [0.84, 0.76, 0.24, 0.09]
  ]
  return spots
    .map(
      ([cx, cy, rx, ry], i) =>
        `<ellipse cx="${fixed(cx * W, 1)}" cy="${fixed(cy * H, 1)}" rx="${fixed(rx * W, 1)}" ry="${fixed(ry * H, 1)}" ` +
        `fill="url(#neb${i})" transform="rotate(39 ${fixed(cx * W, 1)} ${fixed(cy * H, 1)})"/>`
    )
    .join('')
}

/** The continuous glow of the unresolved band. Two ellipses: a wide, faint
 *  halo of scattered light and a narrow bright core. The wide one also keeps
 *  the average background as light as the earlier gradient version -- without
 *  it the sky reads as a black rectangle with dots rather than a galaxy. */
function planeShape(p) {
  const spin = `transform="rotate(39 ${W / 2} ${H / 2})"`
  const wide =
    `<ellipse cx="${W / 2}" cy="${H / 2}" rx="${fixed(W * 0.78, 1)}" ry="${fixed(H * 0.34, 1)}" ` +
    `fill="${p.planeGlow}" opacity="${fixed(p.planeAlpha * 0.38, 3)}" ${spin}/>`
  const core =
    `<ellipse cx="${W / 2}" cy="${H / 2}" rx="${fixed(W * 0.78, 1)}" ry="${fixed(H * 0.115, 1)}" ` +
    `fill="${p.planeGlow}" opacity="${p.planeAlpha}" ${spin}/>`
  return wide + core
}

/** Dark dust lanes, drawn only at night. On a pale theme they would read as
 *  dirt rather than as the absence of stars. */
function dustLanes(p) {
  if (!p.dust) return ''
  const lanes = [
    [0.06, 0.18, 0.34, 0.38, 0.58, 0.60, 0.88, 0.86],
    [0.12, 0.30, 0.40, 0.47, 0.66, 0.68, 0.94, 0.93]
  ]
  return lanes
    .map((d, i) => {
      const pts = []
      for (let n = 0; n < d.length; n += 2) {
        pts.push(`${fixed(d[n] * W, 1)},${fixed(d[n + 1] * H, 1)}`)
      }
      // A polyline with a wide translucent stroke looks like an irregular
      // rift; a smooth bezier would look like a decorative ribbon.
      return (
        `<polyline points="${pts.join(' ')}" fill="none" stroke="${p.dust}" ` +
        `stroke-opacity="${p.dustAlpha - i * 0.08}" stroke-width="${i === 0 ? 26 : 15}" ` +
        `stroke-linecap="round" stroke-linejoin="round"/>`
      )
    })
    .join('')
}

function starShapes(p) {
  const groups = [[], [], []]
  for (const s of stars) groups[s.tier].push(s)
  return groups
    .map((group, tier) => {
      const circles = group
        .map((s) => {
          const halo = s.bright
            ? `<circle cx="${s.x}" cy="${s.y}" r="${fixed(s.r * 3.4, 1)}" fill="${p.halo}" opacity="0.10"/>`
            : ''
          return (
            halo +
            `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" opacity="${s.a}"/>`
          )
        })
        .join('')
      return `<g fill="${p.tiers[tier]}">${circles}</g>`
    })
    .join('')
}

function svgFor(name) {
  const p = PALETTES[name]
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" ` +
    `width="${W}" height="${H}" role="img" aria-label="Mendeley NG star field">\n` +
    `  <!-- generated by scripts/make-starfield.mjs; edit the generator, not this file -->\n` +
    `  <defs>${nebulaDefs(p)}</defs>\n` +
    `  ${planeShape(p)}\n` +
    `  ${nebulaShapes(p)}\n` +
    `  ${starShapes(p)}\n` +
    `  ${dustLanes(p)}\n` +
    `</svg>\n`
  )
}

/* ------------------------------------------------------------------ output */

const assets = path.join(root, 'assets')
fs.mkdirSync(assets, { recursive: true })
for (const name of ['dark', 'light']) {
  const file = path.join(assets, `starfield-${name}.svg`)
  const text = svgFor(name)
  fs.writeFileSync(file, text)
  console.log(
    `wrote assets/starfield-${name}.svg ${text.length} bytes ` +
      `(${stars.length} stars, ${stars.filter((s) => s.bright).length} with halos)`
  )
}
console.log('generated by scripts/make-starfield.mjs; run `npm run starfield` to rebuild')
