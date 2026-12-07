import { spawnSync } from 'node:child_process'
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
