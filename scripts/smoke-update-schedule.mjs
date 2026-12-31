/**
 * Offline acceptance for the packaged app's update schedule.
 *
 * The main process implements `--smoke-update-schedule`: it creates a hidden
 * window, verifies that `startUpdateSchedule` fires its 4-second startup
 * check, exercises the `powerMonitor.resume` and `will-quit` cleanup paths,
 * and writes a JSON result to the path given by `--smoke-update-out <path>`.
 * It must not access the network or the real library, and must exit 0.
 *
 * This launcher gives the app a throwaway user-data-dir and an allowlisted
 * environment (same discipline as `npm run demo`), then asserts both the exit
 * code and the result file so a stale JSON from an earlier run cannot pass.
 *
 *   node scripts/smoke-update-schedule.mjs windows
 *   node scripts/smoke-update-schedule.mjs --executable "dist/win-unpacked/Mendeley NG.exe"
 *   node scripts/smoke-update-schedule.mjs --executable <path> --out <result.json>
 *
 * Result contract (main process -> this script):
 *   { "ok": true, "startupDelayMs": 4000, "startupTriggered": true,
 *     "resumeTriggered": true, "cleanupOnWillQuit": true }
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { packagedExecutable, forwardSignals } from './_shared.mjs'

const { values, positionals } = parseArgs({
  options: { executable: { type: 'string' }, out: { type: 'string' } },
  allowPositionals: true
})
const names = { windows: 'win32', macos: 'darwin', linux: 'linux' }
const [platform] = positionals
let exe
try {
  exe = values.executable
    ? path.resolve(values.executable)
    : packagedExecutable(names[platform || ({ win32: 'windows', darwin: 'macos', linux: 'linux' })[process.platform]] || process.platform)
} catch (e) {
  console.error('[update-smoke] ' + (e.message || e))
  process.exit(1)
}
if (!fs.existsSync(exe)) {
  console.error('[update-smoke] missing packaged executable ' + exe)
  process.exit(1)
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-update-smoke-'))
process.once('exit', () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }))
const resultFile = values.out ? path.resolve(values.out) : path.join(scratch, 'result.json')
if (values.out) fs.mkdirSync(path.dirname(resultFile), { recursive: true })
if (fs.existsSync(resultFile)) {
  console.error('result file already exists, refusing to accept a stale run: ' + resultFile)
  process.exit(1)
}

// Only what a desktop app needs to boot; no credentials, no proxies, no
// inherited full-text index or Electron-as-Node injection.
const env = {}
for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'DISPLAY',
  'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XAUTHORITY']) {
  if (process.env[key] !== undefined) env[key] = process.env[key]
}
for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'TEMP', 'TMP', 'TMPDIR']) {
  env[key] = scratch
}

const args = [
  '--smoke-update-schedule', '--smoke-update-out', resultFile,
  `--user-data-dir=${scratch}`,
  '--disable-background-networking', '--disable-component-update', '--no-proxy-server',
  '--host-resolver-rules=MAP * ~NOTFOUND'
]
console.log('[update-smoke] launching', exe)
const child = spawn(exe, args, { stdio: 'inherit', env, cwd: scratch })
forwardSignals(child)
let timedOut = false
// The clock is the only thing that can claim a timeout: 'error' already has
// its own resolve(1) arm, and a killed child can still report code 0 on some
// platforms. With the flag wired to 'error' instead, a packaged app that
// wrote ok:true and then hung for 180s would pass the offline acceptance.
const stop = () => { timedOut = true; child.kill() }
const timer = setTimeout(() => {
  console.error('[update-smoke] timed out after 180s')
  stop()
}, 180000)
timer.unref()
const code = await new Promise((resolve) => {
  child.on('error', (e) => { console.error(String(e)); resolve(1) })
  child.on('close', (c, signal) => resolve(signal || timedOut ? 1 : (c ?? 1)))
})
clearTimeout(timer)
if (code !== 0) {
  console.error('[update-smoke] packaged app exited with ' + code)
  process.exit(code)
}

/** The 180s clock and the child are gone by the time this read runs, so an
 *  inflated --out file is no longer covered by any deadline. A real result is
 *  five small fields; bound the text before JSON.parse like the other gates.
 *  [推断] */
const MAX_UPDATE_RESULT_BYTES = 1024 * 1024
let result
try {
  const bytes = fs.readFileSync(resultFile)
  if (bytes.length > MAX_UPDATE_RESULT_BYTES) throw new Error('result JSON exceeds the byte room')
  result = JSON.parse(bytes.toString('utf8'))
} catch (e) {
  console.error('[update-smoke] missing or invalid result JSON ' + resultFile + ': ' + e.message)
  process.exit(1)
}
// `JSON.parse` of "null" or "42" is a legal bounded text; the field checks
// below dereference the answer and would escape as a raw TypeError instead of
// the named acceptance failure.
if (!result || typeof result !== 'object' || Array.isArray(result)) {
  console.error('[update-smoke] result JSON is not an object ' + resultFile)
  process.exit(1)
}
const required = {
  ok: result.ok === true,
  startupDelayMs: result.startupDelayMs === 4000,
  startupTriggered: result.startupTriggered === true,
  resumeTriggered: result.resumeTriggered === true,
  cleanupOnWillQuit: result.cleanupOnWillQuit === true
}
for (const [key, good] of Object.entries(required)) {
  if (!good) {
    console.error(`[update-smoke] result field ${key} failed (got ${JSON.stringify(result[key])})`)
    process.exit(1)
  }
}
console.log('[update-smoke] PASS ' + JSON.stringify(result))
