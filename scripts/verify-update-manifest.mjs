// Verify the actual installer bytes, their update manifest and their
// differential-update block maps before uploading a platform to Actions.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import yaml from 'js-yaml'
import { root } from './_shared.mjs'
import { expectedAssets } from './release-assets.mjs'

const [platform, directory = path.join(root, 'dist')] = process.argv.slice(2)
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const { manifest, installers, blockmaps, embeddedBlockMap } = expectedAssets(platform, version)
const expected = new Set(installers)
const data = yaml.load(await readFile(path.join(directory, manifest), 'utf8'))
if (data?.version !== version || !Array.isArray(data.files) || data.files.length !== expected.size) {
  throw new Error(`${manifest}: unexpected version or file count`)
}

/** electron-builder writes a gzipped JSON block map beside an installer
 *  (or plain JSON when compression is disabled). electron-updater reads it
 *  to download only the changed blocks; a truncated or stale one silently
 *  falls back to a full download, which is exactly what this check guards. */
const parseBlockmap = (bytes) => {
  const json = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes
  const parsed = JSON.parse(json.toString('utf8'))
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) throw new Error('no file entries')
  return parsed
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

  if (embeddedBlockMap) {
    // AppImage embeds its block map; the manifest's blockMapSize is the only
    // proof that it was built. A full-redownload update needs no companion.
    if (!Number.isInteger(entry.blockMapSize) || entry.blockMapSize <= 0 || entry.blockMapSize >= stat.size) {
      throw new Error(`${entry.url}: missing or invalid embedded blockMapSize`)
    }
    console.log(`Verified embedded block map (${entry.blockMapSize} bytes)`)
    continue
  }
  const mapName = entry.url + '.blockmap'
  let mapStat
  try {
    mapStat = await lstat(path.join(directory, mapName))
  } catch {
    throw new Error(`Missing blockmap: ${mapName}`)
  }
  if (!mapStat.isFile() || mapStat.size <= 0) throw new Error(`Empty blockmap: ${mapName}`)
  let blockmap
  try {
    blockmap = parseBlockmap(await readFile(path.join(directory, mapName)))
  } catch (e) {
    throw new Error(`Invalid blockmap: ${mapName}: ${e.message}`)
  }
  let covered = 0
  for (const part of blockmap.files) {
    if (!Array.isArray(part.checksums) || !Array.isArray(part.sizes) ||
        part.checksums.length === 0 || part.checksums.length !== part.sizes.length) {
      throw new Error(`Invalid blockmap: ${mapName}: checksum/size arrays disagree`)
    }
    covered += part.sizes.reduce((sum, size) => sum + size, 0)
  }
  // Ties the block map to these exact installer bytes: a blockmap left over
  // from another build or a truncated installer cannot pass this comparison.
  if (covered !== stat.size) {
    throw new Error(`Blockmap size mismatch: ${mapName} covers ${covered} bytes, installer is ${stat.size}`)
  }
  console.log(`Verified ${mapName} (${mapStat.size} bytes, ${covered} bytes covered)`)
}

if (blockmaps.length) console.log(`${manifest}: ${blockmaps.length} companion blockmap(s) expected and present`)
const primary = data.files.find(entry => entry.url === installers[0])
if (!primary || data.path !== primary.url || data.sha512 !== primary.sha512) {
  throw new Error(`${manifest}: legacy update path or SHA-512 does not match primary file`)
}
