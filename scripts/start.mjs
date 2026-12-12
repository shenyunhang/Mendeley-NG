/**
 * Launcher for the built app.
 *
 * Some shells (notably inside Electron-based IDEs) export ELECTRON_RUN_AS_NODE=1.
 * When that variable is set, electron.exe boots as plain Node and
 * require('electron') hands back the binary path instead of the API, so the main
 * process dies on `app.whenReady()` with "Cannot read properties of undefined".
 * Stripping the variable here makes `npm start` work from anywhere.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { root, electronBin, cleanEnv, propagateExit } from './_shared.mjs'

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const bin = electronBin()

if (!fs.existsSync(path.join(root, 'out/main/index.js'))) {
  console.error('out/ 不存在，先跑 npm run build')
  process.exit(1)
}

const env = cleanEnv()

// A smoke run must not spend four minutes reading every PDF, and must not
// touch the real full-text index, so it gets its own throwaway one and a
// short document list.
if (process.argv.includes('--smoke')) {
  // Never empty a pre-existing directory: this variable can point at the
  // reader's real index. Only remove the fresh directory we created.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-smoke-index-'))
  env.MENDELEY_FT_DIR = scratch
  env.MENDELEY_FT_LIMIT ??= '80'
  process.once('exit', () => fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }))

  // An isolated `--user-data-dir` has no token.json of its own. Forgetting
  // MENDELEY_TOKEN_PATH used to crash the run at whatever point the first
  // cloud-backed assertion asked for credentials, hundreds of checks in.
  // Derive the real profile's token from the platform's appData directory,
  // read it in place, and let an explicit environment value win. A path that
  // does not exist is left unset: the app's own first-run behaviour is more
  // honest than a made-up credential location.
  const isolated = process.argv.some((arg) => arg.startsWith('--user-data-dir'))
  if (isolated && !env.MENDELEY_TOKEN_PATH) {
    const appData =
      process.platform === 'win32'
        ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library', 'Application Support')
          : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))
    const token = path.join(appData, pkg.name, 'token.json')
    if (fs.existsSync(token)) env.MENDELEY_TOKEN_PATH = token
  }
}

const args = [root, ...process.argv.slice(2)]
const child = spawn(bin, args, { stdio: 'inherit', env, cwd: root })
propagateExit(child)
console.error('launching', path.basename(bin), pkg.version)
