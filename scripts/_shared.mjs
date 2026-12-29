/**
 * The pieces every dev/build script used to copy from each other.
 *
 * `root` is derived from this file, not from process.cwd(), so a script run
 * from any directory still finds the repository. `cleanEnv` strips the two
 * variables that make Electron boot as plain Node from inside Electron-based
 * IDE terminals. `UA` is the browser-looking string Cloudflare demands; the
 * TypeScript half of the project keeps the same literal in
 * shared/userAgent.ts and tests/refactor-2026-11-16.test.ts proves the two
 * copies agree, so a change to one cannot silently leave the other behind.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The part of electron-builder's sanitize-filename rule that matters here:
 * no control characters, no characters illegal in a filename, no leading
 * dots or trailing dots/spaces. Kept local because the publish job runs these
 * scripts with only a checkout and downloaded artifacts -- it has no
 * node_modules, so even a devDependency cannot be required from here.
 */
const sanitizeFileName = (name) =>
  String(name)
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')

/** Absolute path to the repository root, independent of the caller's cwd. */
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Cloudflare in front of api.mendeley.com answers error 1010 to anything
 *  that does not look like a browser -- /oauth/token included. */
export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

/** The Electron binary for this platform.
 *
 *  The npm package records the executable's path relative to dist/ in
 *  path.txt: `electron.exe` on Windows, `electron` on Linux, and
 *  `Electron.app/Contents/MacOS/Electron` on macOS. Reading it is the same
 *  lookup node_modules/electron/index.js does and works on all three hosts;
 *  a hard-coded dist/electron happens to be right on Linux only.
 */
export const electronBin = () => {
  const dir = path.join(root, 'node_modules', 'electron')
  const relative = fs.readFileSync(path.join(dir, 'path.txt'), 'utf-8').trim()
  if (!relative) throw new Error('node_modules/electron/path.txt is empty; reinstall dependencies')
  const override = process.env.ELECTRON_OVERRIDE_DIST_PATH
  return override ? path.join(override, relative) : path.join(dir, 'dist', relative)
}

/** The unpacked executable electron-builder leaves in dist/ for each host.
 *
 *  productName is "Mendeley NG" and sanitize-filename keeps spaces, so the
 *  Windows and macOS paths are dist/win-unpacked/Mendeley NG.exe and
 *  dist/mac/Mendeley NG.app/Contents/MacOS/Mendeley NG. Linux does not use
 *  productFilename: LinuxPackager names the binary after executableName, or
 *  after the sanitized, lowercased package name, so it is
 *  dist/linux-unpacked/mendeley-ng. The installers (dmg, zip, AppImage, nsis)
 *  are built from these directories; launching them is what proves the
 *  packaged app, not the repository's out/, actually starts.
 */
/** Mirror electron-builder's LinuxPackager executableName rule. */
export function linuxExecutableName(pkg) {
  const explicit = pkg.build?.linux?.executableName ?? pkg.build?.executableName
  return explicit
    ? sanitizeFileName(explicit)
    : sanitizeFileName(pkg.name ?? '').toLowerCase()
}

/**
 * Prefer the derived name, but let the unpacked directory have the last word.
 * electron-builder owns that filename and its rule has changed between major
 * versions; guessing wrong once made the Linux runtime acceptance step fail
 * after the installer itself had been built correctly.  The directory holds
 * exactly one dotless executable that is not Chromium's own helper.
 */
function linuxExecutable(pkg) {
  const dir = path.join(root, 'dist', 'linux-unpacked')
  const derived = path.join(dir, linuxExecutableName(pkg))
  if (fs.existsSync(derived) || !fs.existsSync(dir)) return derived
  const binaries = fs.readdirSync(dir).filter((name) => {
    if (name.includes('.') || /^(chrome|lib|vk_|LICENSE)/.test(name)) return false
    const stat = fs.statSync(path.join(dir, name))
    return stat.isFile() && (stat.mode & 0o111) !== 0
  })
  return binaries.length === 1 ? path.join(dir, binaries[0]) : derived
}

export function packagedExecutable(platform) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const product = pkg.build?.productName
  if (!product) throw new Error('build.productName is missing from package.json')
  const candidates = {
    win32: path.join(root, 'dist', 'win-unpacked', product + '.exe'),
    darwin: path.join(root, 'dist', 'mac', product + '.app', 'Contents', 'MacOS', product),
    linux: linuxExecutable(pkg)
  }
  const exe = candidates[platform]
  if (!exe) throw new Error(`no packaged executable is defined for ${platform}`)
  if (!fs.existsSync(exe)) {
    throw new Error(`missing packaged executable ${exe}; run \`npm run dist:*\` first`)
  }
  return exe
}

/** A copy of the environment without the two variables that break Electron.
 *  The regular launcher adds any smoke-only overrides after this; the demo
 *  launcher builds a separate allowlisted environment for its isolated run. */
export function cleanEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  return env
}

/** A signal that reaches the launcher is not guaranteed to reach its child:
 *  an IDE terminal, a CI runner or an npm wrapper may signal only the process
 *  they started. An Electron left behind keeps the single-instance lock, its
 *  GPU processes and the library directory open while the command looks
 *  stopped. `demo.mjs` answers this with its own `stop`; the other launchers
 *  share the same two lines here. The `close` handler already counts a killed
 *  child as a failure, so no interrupted flag is needed. */
export function forwardSignals(child) {
  const stop = () => child.kill()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

/** Let the child's exit code be the script's exit code. A signal, a crash or
 *  a spawn failure leaves `code` null; treating that as 0 would make a dead
 *  Electron look like a passing `npm start` / smoke / demo run. */
export function propagateExit(child) {
  forwardSignals(child)
  child.on('error', (e) => {
    console.error(String(e))
    process.exit(1)
  })
  child.on('close', (code, signal) => process.exit(signal ? 1 : (code ?? 1)))
}
