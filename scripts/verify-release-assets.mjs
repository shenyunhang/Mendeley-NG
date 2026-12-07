/**
 * Assert the exact file set before upload-artifact / gh release create.
 *
 * `if-no-files-found: error` only asks whether *any* glob matched, and a
 * `find` over `-o` patterns is happy with a single hit. This script names the
 * files instead: manifest, every installer in it, and every companion
 * .blockmap (or the embedded-blockmap marker for AppImage).
 *
 *   node scripts/verify-release-assets.mjs windows
 *   node scripts/verify-release-assets.mjs all          # publish job
 *   node scripts/verify-release-assets.mjs macos path/to/dist
 */
import fs from 'node:fs'
import path from 'node:path'
import { root } from './_shared.mjs'
import { platforms, expectedAssets } from './release-assets.mjs'

const [platform, directory = path.join(root, 'dist')] = process.argv.slice(2)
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

for (const item of wanted) {
  const assets = expectedAssets(item, version)
  exists(assets.manifest)
  const text = fs.readFileSync(path.join(directory, assets.manifest), 'utf8')
  const urls = [...text.matchAll(/^\s*-\s*url:\s*(\S+)\s*$/gm)].map((m) => m[1])
  if (urls.length !== assets.installers.length) {
    fail(`${assets.manifest} lists ${urls.length} files; expected ${assets.installers.length}`)
  }
  for (const url of urls) {
    if (!assets.installers.includes(url)) fail(`${assets.manifest} lists unexpected installer ${url}`)
    exists(url)
  }
  for (const name of assets.blockmaps) exists(name)
  if (assets.embeddedBlockMap && !/blockMapSize:\s*[1-9]\d*/.test(text)) {
    fail(`${assets.manifest} has no blockMapSize; the AppImage has no embedded block map`)
  }
  console.log(`${item}: ${assets.manifest}, ${assets.installers.length} installer(s), ` +
    `${assets.blockmaps.length} companion blockmap(s)${assets.embeddedBlockMap ? ' + embedded block map' : ''} OK`)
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
  console.log(`release asset set OK  version ${version}, ${expected.size} companion blockmaps`)
}
