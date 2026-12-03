// Reports the OS-level signature of the built installer, per platform.
//
// Signing is the only thing that stops Windows SmartScreen from warning on
// every install, and it is also the easiest thing to lose without noticing:
// electron-builder skips it silently when no certificate is in the
// environment, and the installer still builds and still runs. So the build
// asks the OS what it thinks instead of trusting that signing happened.
// macOS answers through Gatekeeper's assessment of the dmg; a Linux AppImage
// has no OS-level signature to check, so that step only proves the artifact
// exists and passes.
//
// Set REQUIRE_SIGNATURE=1 to make an unsigned installer a failure. CI does
// that only for a platform it was handed a certificate for, so a fork without
// one still builds on every runner.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { root } from './_shared.mjs'

// Resolve from the repository, not process.cwd(): `npm run signcheck` is
// normally run from the root, but calling the script directly from elsewhere
// used to look in the wrong directory and report "no dist/ directory".
const dist = path.join(root, 'dist')
const required = process.env.REQUIRE_SIGNATURE === '1'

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
  return found
}

const finish = (unsigned, total, hint) => {
  if (!unsigned) return
  const msg =
    `${unsigned} of ${total} installer(s) are not signed. ${hint}`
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
  const lines = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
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
  for (const entry of report) {
    if (entry.status !== 'Valid') unsigned++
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
}

/** spctl writes its verdict to stderr and exits non-zero on a rejection, so
 *  both streams and both outcomes have to be read before deciding. */
const gatekeeperVerdict = (full) => {
  let output = ''
  try {
    output = execFileSync('spctl', ['-a', '-vv', '-t', 'install', full], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (e) {
    output = String(e.stdout ?? '') + String(e.stderr ?? '')
  }
  return /\baccepted\b/.test(output) ? 'accepted' : 'rejected'
}

function checkMacos(names) {
  const installers = needArtifacts(names, '.dmg', 'dist:macos')
  let unsigned = 0
  for (const name of installers) {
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
}

function checkLinux(names) {
  const installers = needArtifacts(names, '.AppImage', 'dist:linux')
  console.log('Linux AppImage has no OS-level signature to verify; skipping signature check')
  for (const name of installers) console.log('  packaged ' + name)
}

const names = listDist()
if (process.platform === 'win32') checkWindows(names)
else if (process.platform === 'darwin') checkMacos(names)
else if (process.platform === 'linux') checkLinux(names)
else console.log('no signature check is defined for ' + process.platform)
