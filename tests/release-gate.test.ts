import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { expect, it } from 'vitest'

/**
 * The release gate compares the pushed tag with the online latest release
 * numerically. Exercise the shared, dependency-free comparator directly
 * through Node's ESM loader so a string-comparison regression shows up here
 * rather than as a second release of an old version.
 */
it('compares release versions numerically and handles prereleases', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { parseSemver, compareSemver } from './scripts/semver.mjs'
    const cmp = (a, b) => compareSemver(parseSemver(a), parseSemver(b))
    const cases = [
      ['v0.1.136', 'v0.1.135', 1],
      ['v0.1.135', 'v0.1.135', 0],
      ['v0.1.134', 'v0.1.135', -1],
      ['0.1.10', '0.1.9', 1],
      ['0.1.9', '0.1.10', -1],
      ['1.0.0', '1.0.0-rc.1', 1],
      ['1.0.0-alpha.2', '1.0.0-alpha.10', -1]
    ]
    for (const [a, b, want] of cases) {
      if (cmp(a, b) !== want) throw new Error(a + ' vs ' + b + ' -> ' + cmp(a, b) + ', expected ' + want)
    }
    if (parseSemver('not-a-version') !== null) throw new Error('invalid version was accepted')
    console.log('ok')
  `], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('ok')
  expect(result.status).toBe(0)
})

/** The publish job checks out the repo and downloads artifacts but runs no
 *  `npm ci`, so every script it calls must work without node_modules. */
it('keeps shared release scripts free of npm dependencies', () => {
  const shared = fs.readFileSync('scripts/_shared.mjs', 'utf8')
  expect(shared).not.toMatch(/require\(/)
  expect(shared).not.toContain('createRequire')
})

/**
 * The Linux runtime acceptance step asks scripts/packaged-exe.mjs for the
 * unpacked executable. electron-builder's LinuxPackager names it after the
 * package name, not productName, so a path built out of "Mendeley NG" made
 * the whole release fail at that step even though the installer was fine.
 */
it('names the Linux packaged executable the way electron-builder does', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { linuxExecutableName } from './scripts/_shared.mjs'
    const pkg = JSON.parse(await (await import('node:fs/promises')).readFile('package.json', 'utf8'))
    const want = 'mendeley-ng'
    if (linuxExecutableName(pkg) !== want) throw new Error('default: ' + linuxExecutableName(pkg))
    if (linuxExecutableName({ name: 'Mendeley NG', build: { executableName: 'Custom App' } }) !== 'Custom App') {
      throw new Error('explicit executableName was not used')
    }
    if (linuxExecutableName({ name: 'Some-App', build: { linux: { executableName: 'Linux App' } } }) !== 'Linux App') {
      throw new Error('linux.executableName did not take precedence')
    }
    console.log('ok')
  `], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('ok')
  expect(result.status).toBe(0)
})
