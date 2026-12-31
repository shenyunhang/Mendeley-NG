/**
 * Assert the exact file set before upload-artifact / gh release create.
 *
 * `if-no-files-found: error` only asks whether *any* glob matched, and a
 * `find` over `-o` patterns is happy with a single hit. This script names the
 * files instead: manifest, every installer in it, and every companion
 * .blockmap (or the embedded-blockmap marker for AppImage). It also refuses
 * stray installers, so a `find` glob or an old build's leftovers cannot put
 * an unexpected binary on the Release.
 *
 *   node scripts/verify-release-assets.mjs windows
 *   node scripts/verify-release-assets.mjs all          # publish job
 *   node scripts/verify-release-assets.mjs macos path/to/dist
 *   node scripts/verify-release-assets.mjs all --list   # exact file paths
 */
import fs from 'node:fs'
import path from 'node:path'
import { root } from './_shared.mjs'
import { platforms, expectedAssets } from './release-assets.mjs'

const argv = process.argv.slice(2)
const listMode = argv.includes('--list')
const [platform, directoryArg] = argv.filter((arg) => arg !== '--list')
const directory = directoryArg || path.join(root, 'dist')
// `--list` prints paths usable from the workspace root, so keep the caller's
// spelling of the directory (default: dist) instead of root's absolute path.
const displayDir = (directoryArg || 'dist').replace(/[\\/]+$/, '')
const rel = (name) => `${displayDir}/${name}`
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
/** exists() answers from one cached stat, and the manifest's *contents* are a
 *  second read: matchAll and manifestEntries parse whatever is there at that
 *  moment. A replaced or inflated latest*.yml would otherwise be parsed in
 *  full by the publish gate. The cached stat refuses the inflated file before
 *  the read, and one buffered read answers both the post-read size check and
 *  the text, so no third stat is added. [推断] */
const MAX_ASSET_MANIFEST_BYTES = 1024 * 1024
const wanted = platform === 'all' ? platforms : [platform]
const fail = (msg) => {
  console.error('release asset check FAILED: ' + msg)
  process.exit(1)
}

/** One stat answer per name. exists() checks every manifest, installer and
 *  blockmap, and the stray-installer pass below asks about the very same
 *  installer names; caching also replaces the existsSync pre-probe, so a
 *  missing file costs one syscall instead of two. */
const statCache = new Map()
const statOf = (name) => {
  if (statCache.has(name)) return statCache.get(name)
  let stat = null
  try { stat = fs.statSync(path.join(directory, name)) } catch { stat = null }
  statCache.set(name, stat)
  return stat
}

const exists = (name) => {
  const stat = statOf(name)
  if (!stat || !stat.isFile() || stat.size <= 0) {
    fail('missing or empty ' + path.join(directory, name))
  }
}

const installerExtensions = /\.(?:exe|dmg|zip|AppImage)$/i
const expectedFiles = []
const expectedInstallers = new Set()

/** Split the manifest into `- url:` entries so a field like blockMapSize can
 *  be attributed to the entry it belongs to. An unanchored search over the
 *  whole file accepts a stray top-level field or another entry's field. */
const manifestEntries = (text) => {
  const starts = [...text.matchAll(/^(\s*)-\s*url:\s*(\S+)\s*$/gm)]
  return starts.map((match, index) => ({
    url: match[2],
    indent: match[1].length,
    body: text.slice(match.index + match[0].length,
      index + 1 < starts.length ? starts[index + 1].index : text.length)
  }))
}

for (const item of wanted) {
  const assets = expectedAssets(item, version)
  exists(assets.manifest)
  expectedFiles.push(assets.manifest)
  // exists() already answered this stat into the cache. Ask it before the
  // read so an inflated manifest is refused without decoding it or running
  // matchAll on it; the buffered check below closes the window where the file
  // grows between the stat and the read. No second syscall is added. [推断]
  if (statOf(assets.manifest).size > MAX_ASSET_MANIFEST_BYTES) fail(`${assets.manifest} is too large`)
  const manifestBytes = fs.readFileSync(path.join(directory, assets.manifest))
  if (manifestBytes.length > MAX_ASSET_MANIFEST_BYTES) fail(`${assets.manifest} is too large`)
  const text = manifestBytes.toString('utf8')
  const entries = manifestEntries(text)
  const urls = entries.map((entry) => entry.url)
  if (urls.length !== assets.installers.length) {
    fail(`${assets.manifest} lists ${urls.length} files; expected ${assets.installers.length}`)
  }
  if (new Set(urls).size !== urls.length) {
    fail(`${assets.manifest} lists the same installer more than once`)
  }
  for (const url of urls) {
    if (!assets.installers.includes(url)) fail(`${assets.manifest} lists unexpected installer ${url}`)
  }
  // Name every expected installer, not just the ones the manifest happens to
  // mention: a duplicated url plus a missing file must not add up to a pass.
  for (const name of assets.installers) {
    exists(name)
    expectedInstallers.add(name)
    expectedFiles.push(name)
  }
  for (const name of assets.blockmaps) {
    exists(name)
    expectedFiles.push(name)
  }
  if (assets.embeddedBlockMap) {
    // Bind the marker to the AppImage's own `- url:` entry: a blockMapSize
    // elsewhere in the manifest (top level, a comment, another entry) is not
    // proof that this AppImage carries an embedded block map.
    const appImage = assets.installers.find((name) => name.endsWith('.AppImage'))
    const appImageEntry = entries.find((entry) => entry.url === appImage)
    // A field line belongs to the `- url:` entry only when it is indented
    // deeper than that entry; top-level `path:`/`blockMapSize:` lines are not.
    const fieldLines = appImageEntry ? appImageEntry.body.split(/\r?\n/)
      .filter((line) => /^\s*/.exec(line)[0].length > appImageEntry.indent && /^\s*blockMapSize:/.test(line)) : []
    if (fieldLines.length !== 1) {
      fail(`${assets.manifest} has no blockMapSize on the AppImage entry ${appImage}; the AppImage has no embedded block map`)
    }
    const field = /^\s*blockMapSize:\s*(\S+)\s*$/.exec(fieldLines[0])
    if (!field || !/^[1-9]\d*$/.test(field[1])) {
      fail(`${assets.manifest} has an invalid blockMapSize (${field?.[1]}) on the AppImage entry ${appImage}; expected a positive integer`)
    }
  }
  if (!listMode) {
    console.log(`${item}: ${assets.manifest}, ${assets.installers.length} installer(s), ` +
      `${assets.blockmaps.length} companion blockmap(s)${assets.embeddedBlockMap ? ' + embedded block map' : ''} OK`)
  }
}

// A stray installer (another version, another platform, a partial build) must
// not be uploaded. upload-artifact's globs and `find` would both pick it up.
// One directory answer for both the installer pass and the blockmap pass.
const dirNames = fs.readdirSync(directory)
for (const name of dirNames) {
  if (installerExtensions.test(name) && statOf(name)?.isFile() &&
      !expectedInstallers.has(name)) {
    fail('unexpected installer ' + name)
  }
}

if (platform === 'all') {
  const expected = new Set(wanted.flatMap((item) => expectedAssets(item, version).blockmaps))
  const found = dirNames.filter((name) => name.endsWith('.blockmap'))
  for (const name of found) {
    if (name.startsWith(`Mendeley-NG-${version}-`) && !expected.has(name)) {
      fail('unexpected blockmap ' + name)
    }
  }
  const foundForVersion = found.filter((name) => name.startsWith(`Mendeley-NG-${version}-`))
  if (foundForVersion.length !== expected.size) {
    fail(`expected ${expected.size} companion blockmaps for ${version}, found ${foundForVersion.length}`)
  }
  if (!listMode) console.log(`release asset set OK  version ${version}, ${expected.size} companion blockmaps`)
}

// Nothing but paths on stdout in --list mode: release.yml feeds these lines
// straight into `gh release create` and `sha256sum`. An empty list or a name
// with a line break would make `mapfile` invent an empty element and truncate
// SHA256SUMS.txt after every asset check had already passed.
if (listMode) {
  if (!expectedFiles.length) fail('empty asset list')
  const lines = expectedFiles.map(rel)
  if (lines.some((line) => /[\r\n]/.test(line))) fail('asset path contains a line break')
  console.log(lines.join('\n'))
}
