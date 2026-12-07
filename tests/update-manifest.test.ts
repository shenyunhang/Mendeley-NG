import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { version } from '../package.json'

let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'updater-manifest-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const check = (platform: string) => spawnSync(process.execPath,
  ['scripts/verify-update-manifest.mjs', platform, dir], { encoding: 'utf8' })
const seed = (platform: string, names: string[]) => {
  const files = names.map(s => {
    const url = `Mendeley-NG-${version}-${s}`
    const bytes = Buffer.from(s)
    writeFileSync(path.join(dir, url), bytes)
    return { url, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') }
  })
  const data = { version, files, path: files[0]!.url, sha512: files[0]!.sha512 }
  const save = () => writeFileSync(path.join(dir, platform === 'windows' ? 'latest.yml' : `latest-${platform}.yml`), JSON.stringify(data))
  save()
  return { data, save }
}
it.each([['windows', ['Setup.exe']], ['macos', ['macOS.zip', 'macOS.dmg']], ['linux', ['linux.AppImage']]] as const)(
  'accepts the expected %s release', (platform, suffixes) => {
    seed(platform === 'macos' ? 'mac' : platform, [...suffixes]); expect(check(platform).status).toBe(0)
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
