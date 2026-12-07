import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { version } from '../package.json'

let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'updater-manifest-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const check = (platform: string) => spawnSync(process.execPath,
  ['scripts/verify-update-manifest.mjs', platform, dir], { encoding: 'utf8' })
const checkAssets = (platform: string) => spawnSync(process.execPath,
  ['scripts/verify-release-assets.mjs', platform, dir], { encoding: 'utf8' })

const manifestName = (manifestPlatform: string) =>
  manifestPlatform === 'windows' ? 'latest.yml' : `latest-${manifestPlatform}.yml`

/** electron-builder's companion block map is a gzipped JSON whose sizes sum
 *  to the installer's byte length; the AppImage embeds it and only records a
 *  blockMapSize in the manifest. */
const seed = (manifestPlatform: string, names: string[]) => {
  const files = names.map(s => {
    const url = `Mendeley-NG-${version}-${s}`
    const bytes = Buffer.from(s)
    writeFileSync(path.join(dir, url), bytes)
    const entry: { url: string, size: number, sha512: string, blockMapSize?: number } = {
      url, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64')
    }
    if (s.endsWith('.AppImage')) entry.blockMapSize = 8
    else writeFileSync(path.join(dir, url + '.blockmap'), gzipSync(Buffer.from(JSON.stringify({
      version: 2,
      files: [{ name: 'file', offset: 0, checksums: [entry.sha512.slice(0, 24)], sizes: [bytes.length] }]
    }))))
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
it.each([['windows', ['Setup.exe']], ['macos', ['macOS.zip', 'macOS.dmg']], ['linux', ['linux.AppImage']]] as const)(
  'accepts the expected %s release', (platform, suffixes) => {
    seed(platform === 'macos' ? 'mac' : platform, [...suffixes]); expect(check(platform).status).toBe(0)
    expect(checkAssets(platform).status).toBe(0)
  })
it('rejects same-size tampering, missing companion installer and an inconsistent legacy pointer', () => {
  const { data, save } = seed('mac', ['macOS.zip', 'macOS.dmg'])
  writeFileSync(path.join(dir, data.files[1]!.url), 'macOS.bad')
  expect(check('macos').stderr).toContain('SHA-512 mismatch')
  writeFileSync(path.join(dir, data.files[1]!.url), 'macOS.dmg')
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
it('rejects an AppImage whose manifest no longer records the embedded block map', () => {
  const { data, save } = seed('linux', ['linux.AppImage'])
  delete data.files[0]!.blockMapSize
  save()
  expect(check('linux').stderr).toContain('embedded blockMapSize')
  expect(checkAssets('linux').stderr).toContain('no blockMapSize')
})
it('publish needs the full three-platform asset set, not just one matched glob', () => {
  expect(checkAssets('all').stderr).toContain('missing or empty')
  seed('windows', ['Setup.exe'])
  seed('mac', ['macOS.zip', 'macOS.dmg'])
  seed('linux', ['linux.AppImage'])
  expect(checkAssets('all').status).toBe(0)
})
