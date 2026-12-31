/**
 * Check the build artifacts themselves, not just that vite exited 0.
 *
 * This is the single copy of what ci.yml and release.yml both used to inline
 * as a 39-line `node -e` block. electron-vite can emit a broken entry point,
 * drop the --smoke chunk, or fail to copy the pdf.js worker; all of those
 * only show up at runtime on an installed machine. Keeping the check in one
 * file means the push gate and the release gate cannot drift apart.
 *
 * Run it after `npm run build`:  node scripts/verify-build.mjs
 * To check a fresh build in another directory:
 *   node scripts/verify-build.mjs --outDir path/to/out
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { root } from './_shared.mjs'

const fail = (msg) => {
  console.error('build artifact check FAILED: ' + msg)
  process.exit(1)
}
const argv = process.argv.slice(2)
const outIndex = argv.indexOf('--outDir')
const outDir = outIndex >= 0 ? path.resolve(argv[outIndex + 1] || fail('--outDir needs a path')) : path.join(root, 'out')
console.log('checking ' + outDir)
const mainDir = path.join(outDir, 'main')

if (!fs.existsSync(mainDir)) fail('missing directory ' + mainDir)
const entries = fs.readdirSync(mainDir)
/** Each child gets its own 30s clock, but the chain had no clock of its own:
 *  a stale --outDir holding many smoke chunks could add up to one job timeout
 *  per file while every individual `node --check` still "passed". Both the
 *  number of children and the wall time of the whole chain are bounded. [推断] */
const MAX_VERIFY_BUILD_CHUNKS = 64
const CHECK_CHAIN_BUDGET_MS = 120_000
/** The renderer half of the same answer: a stale or hand-edited index.html
 *  can name unbounded asset references, and each JS one still gets its own
 *  30s `node --check`. A real Vite build names exactly two. [推断] */
const MAX_VERIFY_BUILD_REFERENCES = 64
const MAX_VERIFY_BUILD_HTML_CHARS = 4 * 1024 * 1024
/** A stale --outDir can name an arbitrarily large JS bundle, and the main
 *  source walk joins every .ts into one string for six regex scans. Both
 *  reads need a room before the bytes (or characters) are in memory. Real
 *  values: one ~1.9 MB bundle and ~2 MB of main sources. [推断] */
const MAX_VERIFY_BUILD_BUNDLE_BYTES = 32 * 1024 * 1024
const MAX_VERIFY_BUILD_SOURCE_CHARS = 8 * 1024 * 1024
const MAX_VERIFY_BUILD_SOURCE_TOTAL_CHARS = 64 * 1024 * 1024
const MAX_VERIFY_BUILD_CHANNELS = 4096
const smokeChunks = entries.filter((name) => /^smoke-.*\.js$/.test(name))
if (smokeChunks.length === 0) fail('no out/main/smoke-*.js chunk was produced')
if (smokeChunks.length > MAX_VERIFY_BUILD_CHUNKS) fail('too many out/main/smoke-*.js chunks; clean --outDir')

// preload is an entry point too: a truncated or syntactically broken bundle
// would otherwise pass the existsSync-only check and fail at contextBridge
// time on an installed machine.
const preload = path.join(outDir, 'preload', 'index.js')
const toCheck = [path.join(mainDir, 'index.js'), preload]
for (const name of smokeChunks) toCheck.push(path.join(mainDir, name))
const chainDeadline = Date.now() + CHECK_CHAIN_BUDGET_MS
for (const file of toCheck) {
  if (Date.now() >= chainDeadline) fail('node --check chain timed out')
  if (!fs.existsSync(file)) fail('missing ' + file)
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe', timeout: 30000 })
  } catch (e) {
    fail('node --check failed for ' + file + '\n' + String(e.stderr || e.message))
  }
  console.log('node --check OK  ' + path.relative(root, file))
}

const rendererDir = path.join(outDir, 'renderer')
const renderer = path.join(rendererDir, 'index.html')
if (!fs.existsSync(renderer)) fail('missing ' + renderer)
const html = fs.readFileSync(renderer, 'utf8')
if (html.length > MAX_VERIFY_BUILD_HTML_CHARS) fail('renderer index.html is too large to verify')
if (!/<div\s+id="root">/.test(html)) fail('renderer index.html has no #root mount point')
if (!/<script[^>]+type="module"/.test(html)) fail('renderer index.html has no module entry')
// Vite emits hashed asset names. Checking only that index.html exists used to
// let a broken renderer through: the referenced bundle can be missing, empty
// or syntactically invalid while the file that loads it is fine.
const references = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+)"/g)].map((m) => m[1])
if (!references.some((ref) => ref.endsWith('.js'))) fail('renderer index.html references no JS bundle')
if (references.length > MAX_VERIFY_BUILD_REFERENCES) fail('renderer index.html references too many assets')
for (const ref of references) {
  if (Date.now() >= chainDeadline) fail('node --check chain timed out')
  const file = path.join(rendererDir, ref)
  if (!fs.existsSync(file)) fail('renderer index.html references missing ' + file)
  // A JS bundle is read once for both its size and the syntax check; the
  // stat is only a pre-read refusal, so the buffered bytes stay authoritative.
  const declared = fs.statSync(file).size
  if (declared > MAX_VERIFY_BUILD_BUNDLE_BYTES) fail(file + ' is too large to verify')
  const bytes = ref.endsWith('.js') ? fs.readFileSync(file) : null
  const size = bytes ? bytes.length : declared
  if (!(size > 0)) fail(file + ' is empty')
  if (size > MAX_VERIFY_BUILD_BUNDLE_BYTES) fail(file + ' is too large to verify')
  if (ref.endsWith('.js')) {
    try {
      // Vite bundles are ESM; feed them through stdin with --input-type=module
      // so a broken bundle is a syntax error rather than a CJS import error.
      execFileSync(process.execPath, ['--input-type=module', '--check'],
        { input: bytes, stdio: 'pipe', timeout: 30000 })
    } catch (e) {
      fail('renderer ESM --check failed for ' + file + '\n' + String(e.stderr || e.message))
    }
    console.log('renderer ESM --check OK  ' + path.relative(root, file) + ' (' + size + ' bytes)')
  } else {
    console.log('renderer asset OK       ' + path.relative(root, file) + ' (' + size + ' bytes)')
  }
}
console.log('preload + renderer OK')

const worker = path.join(mainDir, 'pdf.worker.mjs')
if (!fs.existsSync(worker)) fail('missing ' + worker)
const workerSize = fs.statSync(worker).size
if (!(workerSize > 100000)) fail(worker + ' is ' + workerSize + ' bytes; expected > 100000')
console.log('pdf.worker.mjs OK  ' + workerSize + ' bytes')

// The binary CMaps and standard font programs are public assets, not JS
// imports, so Vite cannot tell us they were copied.  Without them a CID font
// with no /ToUnicode fails to load and the canvas drops its glyphs: boxes and
// arrows still draw, labels do not.
const cMapDir = path.join(rendererDir, 'cmaps')
const fontDir = path.join(rendererDir, 'standard_fonts')
const cMap = path.join(cMapDir, 'Adobe-GB1-UCS2.bcmap')
const standardFont = path.join(fontDir, 'FoxitSerif.pfb')
if (!fs.existsSync(cMap)) fail('missing ' + cMap)
const cMapSize = fs.statSync(cMap).size
if (!(cMapSize > 30000)) fail(cMap + ' is ' + cMapSize + ' bytes; expected > 30000')
if (!fs.existsSync(standardFont)) fail('missing ' + standardFont)
const cMapCount = fs.readdirSync(cMapDir).length
const fontCount = fs.readdirSync(fontDir).length
if (!(cMapCount > 100)) fail('cmaps has only ' + cMapCount + ' files')
if (!(fontCount >= 10)) fail('standard_fonts has only ' + fontCount + ' files')
console.log('font resources OK  ' + cMapCount + ' cmaps, ' + fontCount + ' fonts')

const indexSrc = fs.readFileSync(path.join(mainDir, 'index.js'), 'utf8')
const re = /require\(\s*["']\.\/(smoke-[^"']+\.js)["']\s*\)/g
const referenced = new Set()
let match
while ((match = re.exec(indexSrc)) !== null) referenced.add(match[1])
if (referenced.size === 0) fail('index.js has no require("./smoke-<hash>.js") reference')
for (const name of referenced) {
  const chunk = path.join(mainDir, name)
  if (!fs.existsSync(chunk)) fail('index.js requires missing chunk ' + chunk)
  console.log('smoke chunk OK  ' + path.relative(root, chunk))
}

// The two chains that put the worker into an installed package. The smoke
// suite checks these source strings locally; doing it here as well makes the
// hosted gates catch a build/dist edit that forgets the other half.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const scripts = pkg.scripts ?? {}
if (!/copy-worker/.test(scripts.build ?? '')) fail('build script no longer copies the pdf.js worker')
for (const name of ['dist', 'dist:windows', 'dist:macos', 'dist:linux']) {
  if (!/npm run build/.test(scripts[name] ?? '')) fail(name + ' no longer delegates to npm run build')
}
console.log('build/dist wiring OK')

// The hosted Package step and the local dist:* scripts must go through the
// same wrapper, and that wrapper must keep --publish never. Otherwise a
// release.yml edit can quietly re-enable electron-builder's GitHub publisher
// (which would create three separate releases) without touching package.json.
const releaseYml = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8')
const installer = fs.readFileSync(path.join(root, 'scripts', 'package-installer.mjs'), 'utf8')
for (const name of ['dist', 'dist:windows', 'dist:macos', 'dist:linux']) {
  if (!/node scripts\/package-installer\.mjs/.test(scripts[name] ?? '')) {
    fail(name + ' no longer delegates to scripts/package-installer.mjs')
  }
}
if (!/node scripts\/package-installer\.mjs \$\{\{ matrix\.platform \}\}/.test(releaseYml)) {
  fail('release.yml no longer calls scripts/package-installer.mjs with matrix.platform')
}
if (/npx --no-install electron-builder/.test(releaseYml)) {
  fail('release.yml inlines electron-builder again instead of the shared script')
}
if (!/args\.push\('--publish', 'never'\)/.test(installer)) {
  fail('scripts/package-installer.mjs no longer forces --publish never')
}
console.log('single packaging entry point OK (--publish never)')

// A target or an icon that drifts back to Windows-only is only caught on the
// runner for that platform, and the release workflow would then upload a
// partial set of installers and update manifests. Check the wiring on every
// runner instead. `zip` is not optional: Squirrel.Mac needs it to produce
// latest-mac.yml, so a dmg-only build loses auto-update without failing.
const platformBuild = pkg.build ?? {}
if (!/\.ico$/.test(platformBuild.win?.icon ?? '')) fail('build.win.icon is no longer an .ico')
if (!/\.icns$/.test(platformBuild.mac?.icon ?? '')) fail('build.mac.icon is no longer an .icns')
const macTargets = platformBuild.mac?.target ?? []
if (!(Array.isArray(macTargets) ? macTargets : [macTargets]).includes('zip')) {
  fail('build.mac.target no longer includes zip; latest-mac.yml cannot be produced')
}
if (!/icons/.test(platformBuild.linux?.icon ?? '')) fail('build.linux.icon no longer points at build/icons')
if (/--win/.test(scripts.dist ?? '')) fail('dist is pinned to Windows again')
for (const name of ['dist:windows', 'dist:macos', 'dist:linux']) {
  if (!scripts[name]) fail('missing packaging script ' + name)
}
// build.publish is what electron-builder would use if --publish never were
// ever dropped. Pin its behaviour to a final, v-prefixed GitHub release and
// refuse a plaintext RFC3161 timestamp server (a signature whose timestamp
// travels over HTTP is not trustworthy).
const publish = platformBuild.publish ?? {}
if (publish.provider !== 'github') fail('build.publish.provider is no longer github')
if (publish.releaseType !== 'release') fail('build.publish.releaseType no longer pins a final release')
if (publish.vPrefixedTagName !== true) fail('build.publish.vPrefixedTagName is no longer true')
const signtool = platformBuild.win?.signtoolOptions ?? {}
for (const key of ['rfc3161TimeStampServer', 'timeStampServer']) {
  if (!/^https:\/\//.test(signtool[key] ?? '')) fail('build.win.signtoolOptions.' + key + ' must use HTTPS')
}
if (platformBuild.mac?.notarize !== true) {
  fail('build.mac.notarize is disabled; the APPLE_* secrets injected by release.yml would be ignored')
}
console.log('publish / timestamp / notarization wiring OK')
for (const icon of ['build/icon.ico', 'build/icon.icns', 'build/icons/512x512.png']) {
  if (!fs.existsSync(path.join(root, icon))) {
    fail('missing generated icon ' + icon + '; run `npm run icon`')
  }
}
console.log('cross-platform packaging wiring OK')

// The Linux runtime demo launches the unpacked Electron binary from a hosted
// checkout. Two environment details have already broken that step after the
// installer itself was built: electron-builder cannot setuid chrome-sandbox
// without sudo, and a headless runner needs a display. Guard the workflow so
// the acceptance run cannot quietly disappear with them.
if (!/install -y libfuse2 xvfb/.test(releaseYml)) {
  fail('release.yml no longer installs xvfb for the Linux runtime demo')
}
if (!/chmod 4755 dist\/linux-unpacked\/chrome-sandbox/.test(releaseYml)) {
  fail('release.yml no longer fixes the unpacked chrome-sandbox mode')
}
if (!/xvfb-run -a/.test(releaseYml)) {
  fail('release.yml no longer runs the Linux runtime demo under xvfb-run -a')
}
console.log('Linux runtime acceptance wiring OK')

// The packaged-app update schedule is wired in the main entry point, not in
// the build config. Guard that exact callback so a refactor cannot silently
// stop checking for updates on launch / on a new day in installed builds.
// One read answer per absolute path. The packaged-app wiring check below
// reads electron/main/index.ts, and the bounded walk over electron/main reads
// every .ts in that same directory again for the three-way IPC contract.
const sourceCache = new Map()
let sourceChars = 0
const readSource = (full) => {
  if (sourceCache.has(full)) return sourceCache.get(full)
  if (fs.statSync(full).size > MAX_VERIFY_BUILD_SOURCE_CHARS * 2) {
    fail(full + ' is too large to verify')
  }
  const src = fs.readFileSync(full, 'utf8')
  sourceChars += src.length
  if (src.length > MAX_VERIFY_BUILD_SOURCE_CHARS ||
      sourceChars > MAX_VERIFY_BUILD_SOURCE_TOTAL_CHARS) {
    fail('main source tree is too large to verify')
  }
  sourceCache.set(full, src)
  return src
}
const mainIndex = readSource(path.join(root, 'electron', 'main', 'index.ts'))
if (!/if \(app\.isPackaged\) \{[\s\S]{0,400}?installUpdateSchedule\(\(\) => checkForUpdate\(true\)\)/.test(mainIndex)) {
  fail('electron/main/index.ts no longer wires installUpdateSchedule(() => checkForUpdate(true)) under app.isPackaged')
}
console.log('packaged update schedule wiring OK')

// The font resources have two more links in that chain: a prebuild/predev
// step that fills Vite's publicDir, and an asarUnpack rule so Chromium can
// fetch them in an installed app (it cannot read files inside app.asar).
if (!/copy-pdf-assets/.test(scripts.prebuild ?? '')) fail('prebuild no longer copies pdf.js font resources')
if (!/copy-pdf-assets/.test(scripts.predev ?? '')) fail('predev no longer copies pdf.js font resources')
const viteConfig = fs.readFileSync(path.join(root, 'electron.vite.config.ts'), 'utf8')
if (!/\.pdfjs-assets/.test(viteConfig)) fail('renderer publicDir no longer points at the generated font resources')
const unpack = pkg.build?.asarUnpack ?? []
if (!unpack.some((p) => /out\/renderer\/cmaps/.test(p))) fail('build.asarUnpack no longer unpacks cmaps')
if (!unpack.some((p) => /out\/renderer\/standard_fonts/.test(p))) fail('build.asarUnpack no longer unpacks standard_fonts')
console.log('font resource wiring OK')

// The preload casts every invoke with `as Promise<...>`, so a channel whose
// handler disappeared cannot be caught by the type checker. Compare the three
// lists here; the hosted gates should refuse a bridge that points at nothing.
const preloadSrc = fs.readFileSync(path.join(root, 'electron/preload/index.ts'), 'utf8')
const mainSources = []
// An unbounded recursion over a checkout that should hold a few dozen .ts
// files is the last unguarded walk in the release gate. Truncating silently
// would let a renamed channel pass the three-way check below, so hitting
// either ceiling fails the gate instead. [推断]
const MAX_VERIFY_BUILD_DIRS = 512
const MAX_VERIFY_BUILD_SOURCES = 1024
const walkMain = (dir) => {
  const pending = [dir]
  let visited = 0
  while (pending.length > 0) {
    if (++visited > MAX_VERIFY_BUILD_DIRS) fail('main source tree is too deep to verify')
    const current = pending.pop() ?? dir
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) pending.push(full)
      else if (entry.name.endsWith('.ts')) {
        if (mainSources.length >= MAX_VERIFY_BUILD_SOURCES) fail('too many main source files')
        mainSources.push(readSource(full))
      }
    }
  }
}
walkMain(path.join(root, 'electron/main'))
const mainSrc = mainSources.join('\n')

const collectChannels = (src, re) => {
  const found = new Set()
  for (const m of src.matchAll(re)) {
    if (found.size >= MAX_VERIFY_BUILD_CHANNELS) fail('too many IPC channels to verify')
    found.add(m[1])
  }
  return found
}
const invokes = collectChannels(preloadSrc, /invoke\(\s*['"]([^'"]+)['"]/g)
const handles = collectChannels(mainSrc, /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)
const listens = collectChannels(preloadSrc, /ipcRenderer\.on\(\s*['"]([^'"]+)['"]/g)
const sends = collectChannels(mainSrc, /webContents\.send\(\s*['"]([^'"]+)['"]/g)
// The renderer also sends one-way channels that main answers with ipcMain.on
// and event.reply. Without this third pair a renamed `updater:subscribed`
// passes the gate: ipcRenderer.send to a missing listener is silent, and the
// settings panel then waits for a state replay that never arrives. `on?.`
// is the demo branch of initUpdater and has to count as a registration.
const sendsToMain = collectChannels(preloadSrc, /ipcRenderer\.send\(\s*['"]([^'"]+)['"]/g)
const ons = collectChannels(mainSrc, /ipcMain\.on(?:\?\.)?\(\s*['"]([^'"]+)['"]/g)

for (const channel of invokes) {
  if (!handles.has(channel)) fail(`preload invokes ${channel} but no ipcMain.handle registers it`)
}
for (const channel of listens) {
  if (!sends.has(channel)) fail(`preload listens for ${channel} but no webContents.send emits it`)
}
for (const channel of sendsToMain) {
  if (!ons.has(channel)) fail(`preload sends ${channel} but no ipcMain.on registers it`)
}
console.log(`ipc contract OK  ${invokes.size} invokes, ${listens.size} subscriptions, ${sendsToMain.size} sends`)

console.log('build artifacts OK')
