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
      ['1.0.0-alpha.2', '1.0.0-alpha.10', -1],
      // semver 11.4.3: numeric identifiers always rank below non-numeric
      ['1.0.0-alpha.1', '1.0.0-alpha.beta', -1],
      ['1.0.0-alpha.beta', '1.0.0-alpha.1', 1],
      ['1.0.0-beta', '1.0.0-beta.2', -1],
      ['1.0.0-beta.11', '1.0.0-rc.1', -1],
      ['1.0.0-rc.1', '1.0.0', -1]
    ]
    for (const [a, b, want] of cases) {
      if (cmp(a, b) !== want) throw new Error(a + ' vs ' + b + ' -> ' + cmp(a, b) + ', expected ' + want)
    }
    for (const bad of ['not-a-version', '0.1.139whatever', '0.1.139-', 'v1.2', '1.2.3.4']) {
      if (parseSemver(bad) !== null) throw new Error('invalid version was accepted: ' + bad)
    }
    if (parseSemver('  v0.1.139-rc.1  ')?.core.join('.') !== '0.1.139') throw new Error('valid version was rejected')
    console.log('ok')
  `], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('ok')
  expect(result.status).toBe(0)
})

/** Every script the publish job calls must work with only the declared
 *  devDependencies: requiring sanitize-filename from _shared.mjs once made
 *  verify-release-assets fail there after all three package jobs had passed.
 *  Cover the whole chain, including the byte verifier publish now runs. */
it('keeps the publish job scripts free of npm dependencies', () => {
  const files = [
    'scripts/_shared.mjs',
    'scripts/release-assets.mjs',
    'scripts/verify-release-assets.mjs',
    'scripts/verify-update-manifest.mjs'
  ]
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8')
    expect(src, file).not.toMatch(/require\(/)
    expect(src, file).not.toContain('createRequire')
    // ESM `import 'sanitize-filename'` / `import x from 'pkg'` style. Only
    // node: builtins, relative imports and the one declared YAML parser are
    // allowed; anything else needs a package the checkout may not have.
    const specs = [...src.matchAll(/^\s*import\s+(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)]
      .map(m => m[1])
    for (const spec of specs) {
      expect(spec, file).toMatch(/^(?:node:|\.{1,2}\/|js-yaml$)/)
    }
  }
})

/** The publish job's verifier scripts import the declared js-yaml
 *  devDependency. Its checkout is fresh, so `npm ci` has to stay wired before
 *  they run, or the release fails after all three package jobs passed. */
it('installs devDependencies before the publish job runs the verifier scripts', () => {
  const release = fs.readFileSync('.github/workflows/release.yml', 'utf8')
  const publish = release.slice(release.indexOf('\n  publish:'))
  const npmCi = publish.indexOf('- run: npm ci')
  const byteVerifier = publish.indexOf('node scripts/verify-update-manifest.mjs windows')
  const assetVerifier = publish.indexOf('node scripts/verify-release-assets.mjs all')
  expect(publish).toContain('js-yaml')
  expect(npmCi, 'publish job must run npm ci').toBeGreaterThan(-1)
  expect(byteVerifier).toBeGreaterThan(npmCi)
  expect(assetVerifier).toBeGreaterThan(npmCi)
})

/** spctl writes its verdict to stderr and exits non-zero on a rejection, so
 *  both streams and both outcomes must be read before deciding. */
it('reads a Gatekeeper verdict from stdout and stderr on both outcomes', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { verdictFromOutput } from './scripts/signcheck.mjs'
    const cases = [
      ['', 'accepted', 'accepted'],
      ['accepted', '', 'accepted'],
      ['', 'rejected', 'rejected'],
      [null, null, 'rejected']
    ]
    for (const [out, err, want] of cases) {
      const got = verdictFromOutput(out, err)
      if (got !== want) throw new Error(JSON.stringify([out, err]) + ' -> ' + got + ', expected ' + want)
    }
    console.log('ok')
  `], { encoding: 'utf8' })
  expect(result.stderr).toBe('')
  expect(result.stdout).toContain('ok')
  expect(result.status).toBe(0)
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
