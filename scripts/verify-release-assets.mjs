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
const wanted = platform === 'all' ? platforms : [platform]
const fail = (msg) => {
  console.error('release asset check FAILED: ' + msg)
  process.exit(1)
}

const exists = (name) => {
  const file = path.join(directory, name)
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size <= 0) {
    fail('missing or empty ' + file)
  }
}

const installerExtensions = /\.(?:exe|dmg|zip|AppImage)$/i
const expectedFiles = []
const expectedInstallers = new Set()

for (const item of wanted) {
  const assets = expectedAssets(item, version)
  exists(assets.manifest)
  expectedFiles.push(assets.manifest)
  const text = fs.readFileSync(path.join(directory, assets.manifest), 'utf8')
  const urls = [...text.matchAll(/^\s*-\s*url:\s*(\S+)\s*$/gm)].map((m) => m[1])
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
  if (assets.embeddedBlockMap && !/blockMapSize:\s*[1-9]\d*/.test(text)) {
    fail(`${assets.manifest} has no blockMapSize; the AppImage has no embedded block map`)
  }
  if (!listMode) {
    console.log(`${item}: ${assets.manifest}, ${assets.installers.length} installer(s), ` +
      `${assets.blockmaps.length} companion blockmap(s)${assets.embeddedBlockMap ? ' + embedded block map' : ''} OK`)
  }
}

// A stray installer (another version, another platform, a partial build) must
// not be uploaded. upload-artifact's globs and `find` would both pick it up.
for (const name of fs.readdirSync(directory)) {
  if (installerExtensions.test(name) && fs.statSync(path.join(directory, name)).isFile() &&
      !expectedInstallers.has(name)) {
    fail('unexpected installer ' + name)
  }
}

if (platform === 'all') {
  const expected = new Set(wanted.flatMap((item) => expectedAssets(item, version).blockmaps))
  const found = fs.readdirSync(directory).filter((name) => name.endsWith('.blockmap'))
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
// straight into `gh release create` and `sha256sum`.
if (listMode) console.log(expectedFiles.map(rel).join('\n'))
