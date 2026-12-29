/**
 * The one packaging command for electron-builder.
 *
 * Both `npm run dist:windows|dist:macos|dist:linux` and release.yml's Package
 * step call this script, so the "never let electron-builder talk to the
 * Releases API" rule cannot drift between the local and hosted paths. The
 * publish job in release.yml is the only place that creates a Release.
 *
 * It only packages: release.yml has already run `npm run build` and
 * `node scripts/verify-build.mjs`, so re-running the build here would replace
 * the verified bytes with fresh ones. The `dist*` scripts keep their own
 * `npm run build` prefix for local convenience.
 *
 *   node scripts/package-installer.mjs windows
 *   node scripts/package-installer.mjs macos
 *   node scripts/package-installer.mjs linux
 *   node scripts/package-installer.mjs            # current platform, no --x64
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { root, cleanEnv, forwardSignals } from './_shared.mjs'

const flags = { windows: '--win', macos: '--mac', linux: '--linux' }
const [platform, ...extra] = process.argv.slice(2)
if (platform && !(platform in flags)) {
  console.error(`unknown platform ${platform}; expected windows, macos, linux or no argument`)
  process.exit(1)
}
if (extra.length) {
  console.error('unexpected extra arguments: ' + extra.join(' '))
  process.exit(1)
}

// An unset CI secret is still a defined, empty environment variable. On macOS
// electron-builder reads an empty CSC_LINK as a certificate path, resolves it
// to the checkout directory and fails with "not a file". Drop the empty ones
// so it takes its documented "no certificate, skip signing" path.
const env = cleanEnv()
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
  if (!env[name]) delete env[name]
}
// build.publish is pinned to the official GitHub repo in package.json, but a
// stray token in a developer's shell must never turn a local `npm run dist`
// into a release. --publish never is the rule; scrubbing the token is the
// second line of defence.
for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'EP_GH_IGNORE_TIME']) delete env[name]

// Invoke the installed CLI directly instead of `npx`: spawning a .cmd shim
// without a shell fails with EINVAL on Windows, and this keeps the dependency
// on the local node_modules explicit (the equivalent of --no-install).
const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js')
if (!fs.existsSync(builder)) {
  console.error('missing ' + builder + '; run `npm ci` first')
  process.exit(1)
}
const args = [builder]
if (platform) args.push(flags[platform], '--x64')
args.push('--publish', 'never')

// `mac.notarize` is enabled in package.json so the APPLE_* secrets injected on
// the official macOS runner actually take effect. A fork without those
// credentials must still be able to package, so only there do we turn it off
// explicitly; electron-builder's dot-notation config override is documented
// and handled by its own CLI (`-c.mac.notarize=false`).
const notarizationReady = Boolean(env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID)
if (platform === 'macos' && !notarizationReady) args.push('-c.mac.notarize=false')

// forceCodeSigning makes electron-builder itself fail when it was handed a
// signing configuration but silently skipped signing. Pass it only when the
// caller has declared that a signature is required, so a fork without a
// certificate still packages.
if (env.REQUIRE_SIGNATURE === '1') args.push('-c.forceCodeSigning=true')

console.log(`packaging: electron-builder ${args.slice(1).join(' ')} (notarize: ${notarizationReady ? 'configured' : 'skipped'})`)
if (env.PACKAGE_INSTALLER_DRY_RUN === '1') {
  console.log('dry run: no packaging performed')
  process.exit(0)
}
const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
forwardSignals(child)
/** A notarytool queue, a keychain prompt or a stalled download can leave
 *  electron-builder alive without output for hours: `close` never fires, so
 *  neither the local `npm run dist` nor the release job's package step has
 *  an answer. The launchers for demo and the update-schedule smoke already
 *  own a timer of this shape; the workflow's timeout-minutes is the second
 *  door. 45 minutes is far above a normal single-platform package job. [推断] */
const PACKAGE_TIMEOUT_MS = 45 * 60 * 1000
const watchdog = setTimeout(() => {
  console.error(`packaging timed out after ${PACKAGE_TIMEOUT_MS / 60000} minutes`)
  child.kill()
}, PACKAGE_TIMEOUT_MS)
watchdog.unref?.()
child.on('error', (e) => {
  console.error('could not launch electron-builder: ' + String(e))
  clearTimeout(watchdog)
  process.exit(1)
})
child.on('close', (code, signal) => {
  clearTimeout(watchdog)
  process.exit(signal ? 1 : (code ?? 1))
})
