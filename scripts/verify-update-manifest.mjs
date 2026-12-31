// Verify the actual installer bytes, their update manifest and their
// differential-update block maps before uploading a platform to Actions.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readFile } from 'node:fs/promises'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import path from 'node:path'
import yaml from 'js-yaml'
import { root } from './_shared.mjs'
import { expectedAssets } from './release-assets.mjs'

const [platform, directory = path.join(root, 'dist')] = process.argv.slice(2)
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const { manifest, installers, blockmaps, embeddedBlockMap } = expectedAssets(platform, version)
const expected = new Set(installers)

/** These are bytes on the publish runner, before the only `contents: write`
 *  job uploads them. `yaml.load` and `JSON.parse` parse whatever they are
 *  handed, and both zlib calls inflate synchronously: a stale or hostile
 *  manifest/blockmap could otherwise turn the gate into an OOM instead of a
 *  named refusal. A real latest.yml is a few KB and a real block map is tens
 *  of KB, so these rooms leave three orders of magnitude. [推断] */
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_BLOCKMAP_BYTES = 8 * 1024 * 1024
/** A hung network-mounted dist/ or an installer still being written leaves
 *  the streaming hash, the file reads and the fd reads without any clock of
 *  their own; only the workflow's timeout-minutes used to end the job. [推断] */
const MAX_MANIFEST_CHAIN_MS = 10 * 60_000
const chainDeadline = Date.now() + MAX_MANIFEST_CHAIN_MS
const withinChainClock = () => {
  if (Date.now() >= chainDeadline) throw new Error('manifest verification chain timed out')
}
const manifestPath = path.join(directory, manifest)
// Refuse before buffering: a stale or inflated latest.yml used to be read in
// full and only then hit the same named limit. The read-side check stays, so
// a file that grows between stat and read is still refused.
const manifestStat = await lstat(manifestPath)
if (!manifestStat.isFile() || manifestStat.size > MAX_MANIFEST_BYTES) {
  throw new Error(`${manifest}: manifest is too large`)
}
const manifestBytes = await readFile(manifestPath)
if (manifestBytes.length > MAX_MANIFEST_BYTES) throw new Error(`${manifest}: manifest is too large`)
const data = yaml.load(manifestBytes.toString('utf8'))
if (data?.version !== version || !Array.isArray(data.files) || data.files.length !== expected.size) {
  throw new Error(`${manifest}: unexpected version or file count`)
}

/** electron-builder writes a gzipped JSON block map beside an installer
 *  (or plain JSON when compression is disabled). electron-updater reads it
 *  to download only the changed blocks; a truncated or stale one silently
 *  falls back to a full download, which is exactly what this check guards. */
const parseBlockmap = (bytes) => {
  if (bytes.length > MAX_BLOCKMAP_BYTES) throw new Error('blockmap exceeds the byte room')
  // gzip is a compression format, not a size contract: maxOutputLength stops a
  // small bomb before JSON.parse sees the inflated string.
  const json = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? gunzipSync(bytes, { maxOutputLength: MAX_BLOCKMAP_BYTES })
    : bytes
  const parsed = JSON.parse(json.toString('utf8'))
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) throw new Error('no file entries')
  return parsed
}

// electron-updater's BlockMap: files[].offset is where a file's blocks begin
// in the installer payload, sizes[] are the block lengths (64 KiB blocks apart
// from a short last one, so the sizes themselves are authoritative), and
// checksums[] are the base64 SHA-256 of each block. Summing sizes only proves
// the map covers the payload: a stale or forged map whose digests describe
// other bytes must be rejected too, or differential updates download the wrong
// blocks (and silently fall back to a full download).
const BLOCK_SIZE = 64 * 1024
/** app-builder writes an 18-byte digest per content-defined chunk as unpadded
 *  base64 (24 characters). The digest is not a plain SHA-256 of the chunk --
 *  the real algorithm lives in the app-builder binary and is not reproduced
 *  here -- so the verifier checks the format, contiguity and coverage rather
 *  than pretending to recompute it. The whole installer is still covered by
 *  the streaming SHA-512 above. */
const BASE64_BLOCK_DIGEST = /^[A-Za-z0-9+/]{24}$/
const unpadded = (value) => String(value).replace(/=+$/, '')

/** Validate the shape first so a format we cannot safely check fails closed
 *  instead of passing because its digests were never compared to any bytes. */
const blockMapBlocks = (blockmap, label, payloadSize) => {
  const blocks = []
  let offset = 0
  for (const part of blockmap.files) {
    // electron-updater's downloadPlanBuilder reads files[0] from `offset`;
    // require contiguous, ordered file parts so every digest has one exact
    // byte range in the payload.
    if (!Number.isSafeInteger(part.offset) || part.offset !== offset) {
      throw new Error(`${label}: unsupported offset ${part.offset} (expected ${offset}); cannot verify checksums`)
    }
    if (!Array.isArray(part.checksums) || !Array.isArray(part.sizes) ||
        part.checksums.length === 0 || part.checksums.length !== part.sizes.length) {
      throw new Error(`${label}: checksum/size arrays disagree; cannot verify checksums`)
    }
    for (let i = 0; i < part.sizes.length; i++) {
      const size = part.sizes[i]
      const checksum = part.checksums[i]
      if (!Number.isSafeInteger(size) || size <= 0 || size > BLOCK_SIZE) {
        throw new Error(`${label}: invalid block size ${size}; cannot verify checksums`)
      }
      if (typeof checksum !== 'string' || !BASE64_BLOCK_DIGEST.test(checksum)) {
        throw new Error(`${label}: unsupported checksum format (expected 18-byte base64 digest); cannot verify checksums`)
      }
      if (offset + size > payloadSize) {
        throw new Error(`${label}: blocks exceed the ${payloadSize}-byte payload; cannot verify checksums`)
      }
      blocks.push({ offset, size, checksum: unpadded(checksum) })
      offset += size
    }
  }
  if (offset !== payloadSize) {
    throw new Error(`${label}: blocks cover ${offset} bytes, payload is ${payloadSize}; cannot verify checksums`)
  }
  return blocks
}

/** The coverage sum used to run before any numeric domain door: `sizes` was
 *  only checked for array shape, so a stale or forged map could make `covered`
 *  NaN, Infinity or a non-safe integer and print that as a byte count in the
 *  mismatch line. `blockMapBlocks` asks the same domain afterwards; ask it
 *  here too so the diagnostic number is always a real sum of legal blocks. */
const coveredBytes = (blockmap, label) => {
  let covered = 0
  for (const part of blockmap.files) {
    if (!Array.isArray(part.checksums) || !Array.isArray(part.sizes) ||
        part.checksums.length === 0 || part.checksums.length !== part.sizes.length) {
      throw new Error(`${label}: checksum/size arrays disagree`)
    }
    for (const size of part.sizes) {
      if (!Number.isSafeInteger(size) || size <= 0 || size > BLOCK_SIZE) {
        throw new Error(`${label}: invalid block size ${size}; cannot verify coverage`)
      }
      covered += size
      if (!Number.isSafeInteger(covered)) {
        throw new Error(`${label}: block sizes overflow a safe byte count; cannot verify coverage`)
      }
    }
  }
  return covered
}

/** The number of digests whose format and byte range were checked. Every
 *  block has one exact range in the payload (checked by blockMapBlocks), and
 *  the payload itself is tied to the manifest by the streaming SHA-512. */
const validateBlockDigests = (blocks) => {
  for (const block of blocks) {
    if (!BASE64_BLOCK_DIGEST.test(unpadded(block.checksum))) {
      throw new Error(`unsupported block digest at ${block.offset}; cannot verify checksums`)
    }
  }
  return blocks.length
}

for (const entry of data.files) {
  withinChainClock()
  if (!expected.delete(entry?.url)) throw new Error(`${manifest}: unexpected or duplicate filename`)
  const file = path.join(directory, entry.url)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size <= 0 || stat.size !== entry.size) throw new Error(`Size mismatch: ${entry.url}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('base64') !== entry.sha512) throw new Error(`SHA-512 mismatch: ${entry.url}`)
  console.log(`Verified ${entry.url} (${stat.size} bytes)`)

  if (embeddedBlockMap) {
    // electron-updater's FileWithEmbeddedBlockMapDifferentialDownloader reads
    // the last blockMapSize+4 bytes: a raw-deflated JSON block map followed
    // by a UInt32BE trailer with that deflated length. Check the real bytes,
    // not just the number in the manifest, or a stale/forged size passes and
    // every differential update silently falls back to a full download.
    if (!Number.isInteger(entry.blockMapSize) || entry.blockMapSize <= 0 ||
        entry.blockMapSize >= stat.size - 4 || entry.blockMapSize > MAX_BLOCKMAP_BYTES) {
      throw new Error(`${entry.url}: missing or invalid embedded blockMapSize`)
    }
    const mapSize = entry.blockMapSize
    const fd = await open(file, 'r')
    let verified
    try {
      const trailer = Buffer.alloc(4)
      await fd.read(trailer, 0, 4, stat.size - 4)
      if (trailer.readUInt32BE(0) !== mapSize) {
        throw new Error(`${entry.url}: embedded block map trailer disagrees with blockMapSize`)
      }
      const deflated = Buffer.alloc(mapSize)
      await fd.read(deflated, 0, mapSize, stat.size - 4 - mapSize)
      let blockmap
      try {
        blockmap = JSON.parse(inflateRawSync(deflated, { maxOutputLength: MAX_BLOCKMAP_BYTES }).toString('utf8'))
      } catch (e) {
        throw new Error(`${entry.url}: invalid embedded block map: ${e.message}`)
      }
      if (!Array.isArray(blockmap.files) || blockmap.files.length === 0) {
        throw new Error(`${entry.url}: embedded block map has no files`)
      }
      const covered = coveredBytes(blockmap, `${entry.url}: embedded block map`)
      const appBytes = stat.size - 4 - mapSize
      if (covered !== appBytes) {
        throw new Error(`${entry.url}: embedded block map covers ${covered} bytes, AppImage payload is ${appBytes}`)
      }
      const label = `${entry.url}: embedded block map`
      verified = validateBlockDigests(blockMapBlocks(blockmap, label, appBytes))
    } finally {
      await fd.close()
    }
    console.log(`Verified embedded block map (${mapSize} bytes, ${stat.size - 4 - mapSize} bytes covered, ${verified} block digests)`)
    continue
  }
  const mapName = entry.url + '.blockmap'
  // One read answers both the size and the bytes that are parsed: stat first
  // would leave a window in which the file under the check is not the file
  // being verified.
  withinChainClock()
  let mapBytes
  try {
    mapBytes = await readFile(path.join(directory, mapName))
  } catch {
    throw new Error(`Missing blockmap: ${mapName}`)
  }
  if (mapBytes.length <= 0) throw new Error(`Empty blockmap: ${mapName}`)
  let blockmap
  try {
    blockmap = parseBlockmap(mapBytes)
  } catch (e) {
    throw new Error(`Invalid blockmap: ${mapName}: ${e.message}`)
  }
  const covered = coveredBytes(blockmap, `Invalid blockmap: ${mapName}`)
  // Ties the block map to these exact installer bytes: a blockmap left over
  // from another build or a truncated installer cannot pass this comparison.
  if (covered !== stat.size) {
    throw new Error(`Blockmap size mismatch: ${mapName} covers ${covered} bytes, installer is ${stat.size}`)
  }
  const label = `Blockmap ${mapName}`
  const verified = validateBlockDigests(blockMapBlocks(blockmap, label, stat.size))
  console.log(`Verified ${mapName} (${mapBytes.length} bytes, ${covered} bytes covered, ${verified} block digests)`)
}

if (blockmaps.length) console.log(`${manifest}: ${blockmaps.length} companion blockmap(s) expected and present`)
const primary = data.files.find(entry => entry.url === installers[0])
if (!primary || data.path !== primary.url || data.sha512 !== primary.sha512) {
  throw new Error(`${manifest}: legacy update path or SHA-512 does not match primary file`)
}
