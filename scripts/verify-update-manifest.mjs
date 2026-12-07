// Verify the actual installer bytes before uploading a platform to Actions.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import yaml from 'js-yaml'
import { root } from './_shared.mjs'

const [platform, directory = path.join(root, 'dist')] = process.argv.slice(2)
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const prefix = `Mendeley-NG-${version}-`
const targets = new Map([
  ['windows', ['latest.yml', ['Setup.exe']]],
  ['macos', ['latest-mac.yml', ['macOS.zip', 'macOS.dmg']]],
  ['linux', ['latest-linux.yml', ['linux.AppImage']]]
])
if (!targets.has(platform)) throw new Error('Expected windows, macos or linux')
const [manifest, suffixes] = targets.get(platform)
const expected = new Set(suffixes.map(suffix => prefix + suffix))
const data = yaml.load(await readFile(path.join(directory, manifest), 'utf8'))
if (data?.version !== version || !Array.isArray(data.files) || data.files.length !== expected.size) {
  throw new Error(`${manifest}: unexpected version or file count`)
}
for (const entry of data.files) {
  if (!expected.delete(entry?.url)) throw new Error(`${manifest}: unexpected or duplicate filename`)
  const file = path.join(directory, entry.url)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size <= 0 || stat.size !== entry.size) throw new Error(`Size mismatch: ${entry.url}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== entry.sha512) throw new Error(`SHA-512 mismatch: ${entry.url}`)
  console.log(`Verified ${entry.url} (${stat.size} bytes)`)
}
const primary = data.files.find(entry => entry.url === prefix + suffixes[0])
if (!primary || data.path !== primary.url || data.sha512 !== primary.sha512) {
  throw new Error(`${manifest}: legacy update path or SHA-512 does not match primary file`)
}
