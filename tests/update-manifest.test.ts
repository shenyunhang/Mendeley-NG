import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { version } from '../package.json'

let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'updater-manifest-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const check = (platform: string) => spawnSync(process.execPath,
  ['scripts/verify-update-manifest.mjs', platform, dir], { encoding: 'utf8' })
const checkAssets = (platform: string) => spawnSync(process.execPath,
  ['scripts/verify-release-assets.mjs', platform, dir], { encoding: 'utf8' })
const listAssets = () => spawnSync(process.execPath,
  ['scripts/verify-release-assets.mjs', 'all', '--list', dir], { encoding: 'utf8' })

const manifestName = (manifestPlatform: string) =>
  manifestPlatform === 'windows' ? 'latest.yml' : `latest-${manifestPlatform}.yml`

const BLOCK_SIZE = 64 * 1024
const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64')
/** app-builder's per-chunk digest: 18 bytes as unpadded base64. The
 *  algorithm is in the app-builder binary, so the fixture only needs a
 *  deterministic string of the exact real format. */
const blockDigest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('base64').slice(0, 24)

/** Deterministic installer bytes spanning several 64 KiB blocks, so the
 *  verifier has to digest more than one full block and a short final block. */
const payload = (s: string) => {
  const bytes = Buffer.alloc(2 * BLOCK_SIZE + 1234)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (s.charCodeAt(i % s.length) + i * 7) & 0xff
  return bytes
}

/** electron-updater's BlockMap: files[].offset is the payload offset,
 *  checksums[] an 18-byte base64 digest of each block (short last block),
 *  sizes[] the real block lengths. Same shape app-builder writes. */
const blockMapFiles = (bytes: Buffer) => {
  const checksums: string[] = []
  const sizes: number[] = []
  for (let offset = 0; offset < bytes.length; offset += BLOCK_SIZE) {
    const block = bytes.subarray(offset, Math.min(offset + BLOCK_SIZE, bytes.length))
    checksums.push(blockDigest(block))
    sizes.push(block.length)
  }
  return [{ name: 'file', offset: 0, checksums, sizes }]
}

const blockMapJson = (bytes: Buffer) => Buffer.from(JSON.stringify({ version: 2, files: blockMapFiles(bytes) }))

/** electron-builder's companion block map is a gzipped JSON whose sizes sum
 *  to the installer's byte length; the AppImage embeds a raw-deflated JSON
 *  block map followed by a UInt32BE trailer holding the deflated length. */
const seed = (manifestPlatform: string, names: string[]) => {
  const files = names.map(s => {
    const url = `Mendeley-NG-${version}-${s}`
    let bytes = payload(s)
    const entry: { url: string, size: number, sha512: string, blockMapSize?: number } = {
      url, size: 0, sha512: ''
    }
    if (s.endsWith('.AppImage')) {
      // Match electron-builder's layout: AppImage payload, raw-deflated JSON
      // block map, then a UInt32BE trailer holding the deflated length.
      const deflated = deflateRawSync(blockMapJson(bytes))
      const trailer = Buffer.alloc(4)
      trailer.writeUInt32BE(deflated.length)
      bytes = Buffer.concat([bytes, deflated, trailer])
      entry.blockMapSize = deflated.length
    }
    writeFileSync(path.join(dir, url), bytes)
    entry.size = bytes.length
    entry.sha512 = sha512(bytes)
    if (!s.endsWith('.AppImage')) {
      writeFileSync(path.join(dir, url + '.blockmap'), gzipSync(blockMapJson(bytes)))
    }
    return entry
  })
  const data = { version, files, path: files[0]!.url, sha512: files[0]!.sha512 }
  // The real manifests are YAML, so write YAML rather than JSON-in-YAML: the
  // release-assets guard reads the `- url:` lines and `blockMapSize:` field.
  const save = () => writeFileSync(path.join(dir, manifestName(manifestPlatform)), [
    `version: ${data.version}`,
    'files:',
    ...data.files.flatMap(f => [
      `  - url: ${f.url}`,
      `    sha512: ${f.sha512}`,
      `    size: ${f.size}`,
      ...(f.blockMapSize === undefined ? [] : [`    blockMapSize: ${f.blockMapSize}`])
    ]),
    `path: ${data.path}`,
    `sha512: ${data.sha512}`,
    ''
  ].join('\n'))
  save()
  return { data, save }
}

type Manifest = ReturnType<typeof seed>['data']

/** Rewrite the AppImage's embedded block map (e.g. to tamper with a digest)
 *  and keep size / SHA-512 / blockMapSize in sync, so only the block map
 *  checksum verification can fail. */
const reembed = (data: Manifest, save: () => void, mutate: (map: any) => void) => {
  const entry = data.files[0]!
  const file = path.join(dir, entry.url)
  const full = readFileSync(file)
  const oldSize = entry.blockMapSize!
  const payloadBytes = full.subarray(0, full.length - 4 - oldSize)
  const map = JSON.parse(inflateRawSync(full.subarray(full.length - 4 - oldSize, full.length - 4)).toString('utf8'))
  mutate(map)
  const deflated = deflateRawSync(Buffer.from(JSON.stringify(map)))
  const trailer = Buffer.alloc(4)
  trailer.writeUInt32BE(deflated.length)
  const bytes = Buffer.concat([payloadBytes, deflated, trailer])
  writeFileSync(file, bytes)
  entry.size = bytes.length
  entry.sha512 = sha512(bytes)
  entry.blockMapSize = deflated.length
  data.sha512 = entry.sha512
  save()
}

it.each([['windows', ['Setup.exe']], ['macos', ['macOS.zip', 'macOS.dmg']], ['linux', ['linux.AppImage']]] as const)(
  'accepts the expected %s release', (platform, suffixes) => {
    seed(platform === 'macos' ? 'mac' : platform, [...suffixes]); expect(check(platform).status).toBe(0)
    expect(checkAssets(platform).status).toBe(0)
  })
it('rejects same-size tampering, missing companion installer and an inconsistent legacy pointer', () => {
  const { data, save } = seed('mac', ['macOS.zip', 'macOS.dmg'])
  const file = path.join(dir, data.files[1]!.url)
  const bytes = readFileSync(file)
  const tampered = Buffer.from(bytes)
  tampered[100] ^= 0xff
  writeFileSync(file, tampered)
  expect(check('macos').stderr).toContain('SHA-512 mismatch')
  writeFileSync(file, bytes)
  data.path = data.files[1]!.url; save()
  expect(check('macos').stderr).toContain('legacy update path')
  data.files.pop(); save()
  expect(check('macos').stderr).toContain('file count')
})
it('rejects a missing, corrupt or stale companion blockmap', () => {
  seed('windows', ['Setup.exe'])
  const map = path.join(dir, `Mendeley-NG-${version}-Setup.exe.blockmap`)
  rmSync(map)
  expect(check('windows').stderr).toContain('Missing blockmap')
  expect(checkAssets('windows').stderr).toContain('missing or empty')
  writeFileSync(map, 'not a blockmap')
  expect(check('windows').stderr).toContain('Invalid blockmap')
  writeFileSync(map, gzipSync(Buffer.from(JSON.stringify({
    version: 2, files: [{ name: 'file', offset: 0, checksums: ['AAAA'], sizes: [1] }]
  }))))
  expect(check('windows').stderr).toContain('Blockmap size mismatch')
})
it('rejects a companion blockmap whose block digests are malformed', () => {
  const { data } = seed('windows', ['Setup.exe'])
  const map = path.join(dir, data.files[0]!.url + '.blockmap')
  const parsed = JSON.parse(gunzipSync(readFileSync(map)).toString('utf8'))
  parsed.files[0].checksums[1] = 'AAAA'
  writeFileSync(map, gzipSync(Buffer.from(JSON.stringify(parsed))))
  const result = check('windows')
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('unsupported checksum format')
})
it('fails closed on a companion blockmap checksum format it cannot verify', () => {
  const { data } = seed('windows', ['Setup.exe'])
  const map = path.join(dir, data.files[0]!.url + '.blockmap')
  // Placeholder digests of the right count and covered size used to pass.
  const parsed = JSON.parse(gunzipSync(readFileSync(map)).toString('utf8'))
  parsed.files[0].checksums = parsed.files[0].checksums.map(() => 'AAAA')
  writeFileSync(map, gzipSync(Buffer.from(JSON.stringify(parsed))))
  const result = check('windows')
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('unsupported checksum format')
})
it('rejects an AppImage whose embedded block map bytes do not match the manifest', () => {
  const { data, save } = seed('linux', ['linux.AppImage'])
  const url = path.join(dir, data.files[0]!.url)
  const bytes = readFileSync(url)
  // A plausible-looking number in the manifest is not proof that the AppImage
  // carries a usable block map: the trailer and the covered bytes must agree.
  data.files[0]!.blockMapSize = (data.files[0]!.blockMapSize ?? 0) + 1
  save()
  expect(check('linux').stderr).toContain('trailer disagrees')
  data.files[0]!.blockMapSize = (data.files[0]!.blockMapSize ?? 0) - 1
  save()
  expect(check('linux').status).toBe(0)
  // Corrupt the deflated payload while leaving the trailer intact.
  const last = bytes.length - 4
  bytes[last - 1] ^= 0xff
  writeFileSync(url, bytes)
  // Keep the SHA-512 check passing so the failure comes from the block map.
  data.files[0]!.sha512 = sha512(bytes)
  data.sha512 = data.files[0]!.sha512
  save()
  expect(check('linux').stderr).toContain('invalid embedded block map')
})
it('rejects an AppImage whose embedded block map digests are malformed', () => {
  const { data, save } = seed('linux', ['linux.AppImage'])
  reembed(data, save, (map) => {
    map.files[0].checksums[map.files[0].checksums.length - 1] = 'AAAA'
  })
  const result = check('linux')
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('unsupported checksum format')
})
it('rejects an AppImage whose manifest no longer records the embedded block map', () => {
  const { data, save } = seed('linux', ['linux.AppImage'])
  delete data.files[0]!.blockMapSize
  save()
  expect(check('linux').stderr).toContain('embedded blockMapSize')
  expect(checkAssets('linux').stderr).toContain('no blockMapSize')
})
it('only accepts blockMapSize on the AppImage entry and only as an integer', () => {
  const { data, save } = seed('linux', ['linux.AppImage'])
  const manifest = path.join(dir, manifestName('linux'))
  const text = readFileSync(manifest, 'utf8')
  // A stray top-level blockMapSize used to satisfy an unanchored regex.
  writeFileSync(manifest, text.replace(/^    blockMapSize: \d+\n/m, '')
    .replace(/^path: /m, `blockMapSize: ${data.files[0]!.blockMapSize}\npath: `))
  expect(checkAssets('linux').stderr).toContain('no blockMapSize')
  save()
  const withField = readFileSync(manifest, 'utf8')
  writeFileSync(manifest, withField.replace(/^    blockMapSize: \d+$/m, '    blockMapSize: 12abc'))
  expect(checkAssets('linux').stderr).toContain('invalid blockMapSize')
})
it('publish needs the full three-platform asset set, not just one matched glob', () => {
  expect(checkAssets('all').stderr).toContain('missing or empty')
  seed('windows', ['Setup.exe'])
  seed('mac', ['macOS.zip', 'macOS.dmg'])
  // Two platforms are not enough: electron-updater would leave the third one
  // stuck at its installed version.
  expect(checkAssets('all').stderr).toContain('missing or empty')
  seed('linux', ['linux.AppImage'])
  expect(checkAssets('all').status).toBe(0)
  // The publish job's `all` invocation, pointed at the seeded asset set (CI
  // uses the default dist/). Assert a real success instead of merely accepting
  // that the script ran and printed a failure.
  const ci = spawnSync(process.execPath,
    ['scripts/verify-release-assets.mjs', 'all', dir], { encoding: 'utf8' })
  expect(ci.status).toBe(0)
  expect(ci.stdout).toContain('release asset set OK')
})
it('rejects duplicate urls, missing installers and unexpected installers', () => {
  const { data, save } = seed('mac', ['macOS.zip', 'macOS.dmg'])
  data.files.push({ ...data.files[0]! }); save()
  expect(checkAssets('macos').stderr).toContain('lists 3 files')
  data.files.pop(); save()
  const duplicate = data.files[1]!.url
  data.files[1]!.url = data.files[0]!.url; save()
  expect(checkAssets('macos').stderr).toContain('more than once')
  data.files[1]!.url = duplicate; save()
  expect(checkAssets('macos').status).toBe(0)
  rmSync(path.join(dir, duplicate))
  expect(checkAssets('macos').stderr).toContain('missing or empty')
  writeFileSync(path.join(dir, duplicate), 'macOS.dmg')
  writeFileSync(path.join(dir, `Mendeley-NG-${version}-extra.zip`), 'stale')
  expect(checkAssets('macos').stderr).toContain('unexpected installer')
})
it('--list prints exactly the verified release paths', () => {
  seed('windows', ['Setup.exe'])
  seed('mac', ['macOS.zip', 'macOS.dmg'])
  seed('linux', ['linux.AppImage'])
  const result = listAssets()
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  expect(result.stdout.trim().split(/\r?\n/)).toEqual([
    'latest.yml', `Mendeley-NG-${version}-Setup.exe`, `Mendeley-NG-${version}-Setup.exe.blockmap`,
    'latest-mac.yml', `Mendeley-NG-${version}-macOS.zip`, `Mendeley-NG-${version}-macOS.dmg`,
    `Mendeley-NG-${version}-macOS.zip.blockmap`, `Mendeley-NG-${version}-macOS.dmg.blockmap`,
    'latest-linux.yml', `Mendeley-NG-${version}-linux.AppImage`
  ].map(name => `${dir}/${name}`))
})
