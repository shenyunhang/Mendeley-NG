// Reports the OS-level signature of the built installer, per platform.
//
// Signing is the only thing that stops Windows SmartScreen from warning on
// every install, and it is also the easiest thing to lose without noticing:
// electron-builder skips it silently when no certificate is in the
// environment, and the installer still builds and still runs. So the build
// asks the OS what it thinks instead of trusting that signing happened.
// macOS answers through Gatekeeper's assessment of the dmg, and (when signing
// is required) of the .app inside the update zip that electron-updater really
// downloads; a Linux AppImage has no OS-level signature to check, so that
// step only proves the artifact exists and passes.
//
// Set REQUIRE_SIGNATURE=1 to make an unsigned (or untimestamped) installer a
// failure. CI does that whenever the platform was handed a certificate, or
// when the repository variable RELEASE_SIGNING_REQUIRED=true opts in. A build
// with no certificate still works on every runner.
// EXPECT_SIGNING_SECRETS=1 comes from that same opt-in variable: an expired
// or deleted certificate secret must then fail loudly instead of silently
// degrading to an unsigned build.

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { root } from './_shared.mjs'

// Resolve from the repository, not process.cwd(): `npm run signcheck` is
// normally run from the root, but calling the script directly from elsewhere
// used to look in the wrong directory and report "no dist/ directory".
const dist = path.join(root, 'dist')
const required = process.env.REQUIRE_SIGNATURE === '1'
const expectSecrets = process.env.EXPECT_SIGNING_SECRETS === '1'
// The OS calls below are the release gate's last step. A locked dmg, a hung
// Gatekeeper service or a damaged zip must fail the job instead of blocking
// it forever; the sibling release-tag gate uses the same clock on `gh api`.
const OS_CALL_TIMEOUT_MS = 120_000
/** One PowerShell process answers the whole directory, so the generated
 *  `-Command` string is one argv entry: Windows caps a command line near 32k
 *  characters and `execFileSync` would report EINVAL/E2BIG instead of a
 *  signature verdict. A dist/ with old installers is the documented case for
 *  this script, so name both rooms instead of silently dropping files. [推断] */
const MAX_SIGNCHECK_INSTALLERS = 16
const MAX_SIGNCHECK_SCRIPT_CHARS = 24_000
/** Each OS call has its own 120s clock, but the macOS chain can still spend
 *  16 dmg + 16 zip + 16 x 8 spctl calls back to back. A per-call timeout is
 *  not a chain timeout: verify-build.mjs already bounds its `node --check`
 *  chain this way. [推断] */
const SIGNCHECK_CHAIN_BUDGET_MS = 20 * 60_000

// A build with no certificate is expected to skip signing; one that opted in
// is not. Check the configuration before looking at artifacts so the failure
// says "secret is gone" rather than "installer is unsigned".
const expectedSecrets = {
  win32: ['CSC_LINK', 'CSC_KEY_PASSWORD'],
  darwin: ['MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']
}
if (expectSecrets && expectedSecrets[process.platform]) {
  const missing = expectedSecrets[process.platform].filter((name) => !process.env[name])
  if (missing.length) {
    console.error('required signing/notarization secrets are missing: ' + missing.join(', ') +
      '. Restore them in Settings -> Secrets and variables -> Actions, or clear vars.RELEASE_SIGNING_REQUIRED.')
    process.exit(1)
  }
  console.log('signing/notarization secrets present: ' + expectedSecrets[process.platform].join(', '))
}

const listDist = () => {
  try {
    return fs.readdirSync(dist)
  } catch {
    console.error('no dist/ directory; run packaging first')
    process.exit(1)
  }
}

const needArtifacts = (names, ext, script) => {
  const found = names.filter((f) => f.endsWith(ext))
  if (!found.length) {
    console.error(`no ${ext} in dist/; run \`npm run ${script}\` first`)
    process.exit(1)
  }
  // Windows answers the whole directory in one clocked PowerShell call, but
  // macOS loops once per .dmg and once per .zip with several clocked OS calls
  // each. Keeping the count gate only in checkWindows left those loops able to
  // spend N × 120s on a dist/ that still holds older builds. [推断]
  if (found.length > MAX_SIGNCHECK_INSTALLERS) {
    console.error(`too many ${ext} installers in dist/ (${found.length}); keep only this build's`)
    process.exit(1)
  }
  return found
}

const finish = (bad, total, hint, label = 'are not signed') => {
  if (!bad) return
  const msg = `${bad} of ${total} installer(s) ${label}. ${hint}`
  if (required) {
    console.error('\n' + msg)
    process.exit(1)
  }
  console.warn('\nwarning: ' + msg)
}

/** One PowerShell process for the whole directory. Launching one per file
 *  makes a dist/ that still holds a few older installers take minutes, and
 *  on CI there is only ever one. A marker line per file keeps the output
 *  parseable even when a certificate field is empty. */
function checkWindows(names) {
  const installers = needArtifacts(names, '.exe', 'dist:windows')
  if (installers.length > MAX_SIGNCHECK_INSTALLERS) {
    console.error(`too many .exe installers in dist/ (${installers.length}); keep only this build's`)
    process.exit(1)
  }
  const script = installers
    .map((name) => {
      const full = path.join(dist, name).replace(/'/g, "''")
      return (
        `$s = Get-AuthenticodeSignature -LiteralPath '${full}'\n` +
        `Write-Output '===${name}==='\n` +
        'Write-Output ("STATUS " + $s.Status.ToString())\n' +
        'Write-Output ("SIGNER " + $s.SignerCertificate.Subject)\n' +
        'Write-Output ("STAMP " + $s.TimeStamperCertificate.Subject)'
      )
    })
    .join('\n')
  if (script.length > MAX_SIGNCHECK_SCRIPT_CHARS) {
    console.error('Authenticode command exceeds the Windows command-line room')
    process.exit(1)
  }
  const lines = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: OS_CALL_TIMEOUT_MS }
  ).split(/\r?\n/)

  const report = []
  for (const line of lines) {
    const marker = /^===(.+)===$/.exec(line)
    if (marker) {
      report.push({ name: marker[1], status: '?', signer: '', stamp: '' })
      continue
    }
    const entry = report[report.length - 1]
    if (!entry) continue
    if (line.startsWith('STATUS ')) entry.status = line.slice(7).trim()
    else if (line.startsWith('SIGNER ')) entry.signer = line.slice(7).trim()
    else if (line.startsWith('STAMP ')) entry.stamp = line.slice(6).trim()
  }
  if (report.length !== installers.length) {
    console.error('could not read Authenticode status for every installer')
    process.exit(1)
  }

  let unsigned = 0
  let unstamped = 0
  for (const entry of report) {
    if (entry.status !== 'Valid') unsigned++
    else if (!entry.stamp) unstamped++
    console.log(
      `${entry.name}\n  status    ${entry.status}\n  signer    ${entry.signer || '(none)'}` +
        `\n  timestamp ${entry.stamp || '(none)'}`
    )
  }
  finish(
    unsigned,
    installers.length,
    'Windows will show a SmartScreen warning. Provide CSC_LINK and ' +
      'CSC_KEY_PASSWORD in the environment to sign; see the README.'
  )
  // Without an RFC3161 counter-signature the Authenticode signature stops
  // being valid when the certificate expires. Printing it was never enough:
  // a valid-but-untimestamped installer used to pass this gate.
  finish(
    unstamped,
    installers.length,
    'The signature will expire with the certificate. Set ' +
      'build.win.signtoolOptions.rfc3161TimeStampServer / timeStampServer to an HTTPS RFC3161 server.',
    'have no RFC3161 timestamp'
  )
}

/** Pure verdict parsing, exported so the both-streams/both-outcomes rule can
 *  be unit-tested without macOS or a real Gatekeeper assessment. */
export const verdictFromOutput = (stdout, stderr) =>
  /\baccepted\b/.test(String(stdout ?? '') + String(stderr ?? '')) ? 'accepted' : 'rejected'

/** spctl writes its verdict to stderr and exits non-zero on a rejection, so
 *  both streams and both outcomes have to be read before deciding.
 *  execFileSync returns only stdout on success (its thrown error is the only
 *  place stderr shows up), which loses a verdict written to stderr by a
 *  successful spctl. spawnSync exposes stdout, stderr and status in one
 *  result, so the same concatenation applies to both the 0 and non-zero paths. */
const gatekeeperVerdict = (full) => {
  const result = spawnSync('spctl', ['-a', '-vv', '-t', 'install', full], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: OS_CALL_TIMEOUT_MS
  })
  if (result.error) {
    console.error('could not run spctl: ' + result.error.message)
    return 'rejected'
  }
  return verdictFromOutput(result.stdout, result.stderr)
}

/** Collect the .app bundles unzip left in the temp dir, without descending
 *  into one (spctl assesses the bundle as a unit). A damaged or hostile zip
 *  can expand into an arbitrarily deep tree, and each .app costs one 120s
 *  Gatekeeper OS call, so both the directory walk and the number of bundles
 *  are bounded. An explicit stack keeps the recursion from growing with the
 *  archive's depth. [推断] */
const MAX_SIGNCHECK_DIRS = 512
const MAX_SIGNCHECK_APPS = 8
const findApps = (dir) => {
  const apps = []
  const pending = [dir]
  let visited = 0
  while (pending.length > 0 && visited < MAX_SIGNCHECK_DIRS) {
    const current = pending.pop() ?? dir
    visited++
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const full = path.join(current, entry.name)
      if (entry.name.endsWith('.app')) {
        if (apps.length >= MAX_SIGNCHECK_APPS) return apps
        apps.push(full)
      } else if (pending.length < MAX_SIGNCHECK_DIRS) {
        pending.push(full)
      }
    }
  }
  return apps
}

function checkMacos(names) {
  const chainDeadline = Date.now() + SIGNCHECK_CHAIN_BUDGET_MS
  const withinChainClock = () => {
    if (Date.now() > chainDeadline) throw new Error('signcheck chain clock expired')
  }
  const installers = needArtifacts(names, '.dmg', 'dist:macos')
  let unsigned = 0
  for (const name of installers) {
    withinChainClock()
    const status = gatekeeperVerdict(path.join(dist, name))
    if (status !== 'accepted') unsigned++
    console.log(`${name}\n  gatekeeper ${status}`)
  }
  finish(
    unsigned,
    installers.length,
    'macOS Gatekeeper will refuse the download. Provide MAC_CSC_LINK and ' +
      'MAC_CSC_KEY_PASSWORD for signing, and APPLE_ID / ' +
      'APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID for notarization; see the README.'
  )
  if (!required) return
  // electron-updater downloads the .zip, not the .dmg. A signed dmg says
  // nothing about the archive users actually get, so assess the .app inside
  // it with the same Gatekeeper verdict when signing is required.
  let rejected = 0
  let total = 0
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-signcheck-'))
  try {
    for (const zip of needArtifacts(names, '.zip', 'dist:macos')) {
      withinChainClock()
      const dest = path.join(tmp, zip)
      fs.mkdirSync(dest)
      execFileSync('unzip', ['-q', path.join(dist, zip), '-d', dest], {
        stdio: 'pipe', timeout: OS_CALL_TIMEOUT_MS
      })
      const apps = findApps(dest)
      if (!apps.length) throw new Error(`no .app bundle in ${zip}`)
      for (const app of apps) {
        withinChainClock()
        total++
        const status = gatekeeperVerdict(app)
        if (status !== 'accepted') rejected++
        console.log(`${zip}: ${path.basename(app)}\n  gatekeeper ${status}`)
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  finish(
    rejected,
    total,
    'macOS Gatekeeper will refuse the .app inside the update zip. Provide ' +
      'MAC_CSC_LINK / MAC_CSC_KEY_PASSWORD and the APPLE_* notarization secrets.'
  )
}

function checkLinux(names) {
  const installers = needArtifacts(names, '.AppImage', 'dist:linux')
  console.log('Linux AppImage has no OS-level signature to verify; skipping signature check')
  for (const name of installers) console.log('  packaged ' + name)
}

// Importing this file for verdictFromOutput must not assess dist/ as a side
// effect; only the CLI entry point runs the platform-specific checks.
const isDirectRun = process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
if (isDirectRun) {
  const names = listDist()
  if (process.platform === 'win32') checkWindows(names)
  else if (process.platform === 'darwin') checkMacos(names)
  else if (process.platform === 'linux') checkLinux(names)
  else console.log('no signature check is defined for ' + process.platform)
}
