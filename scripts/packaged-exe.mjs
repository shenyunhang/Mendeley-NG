/** Print the unpacked packaged executable for one platform.
 *
 *  Used by release.yml to hand the same path to `npm run demo` on macOS and
 *  Linux that the Windows job already uses. Exits non-zero with a clear
 *  message when the packaging step did not leave the directory behind.
 *
 *   node scripts/packaged-exe.mjs windows
 *   node scripts/packaged-exe.mjs macos
 *   node scripts/packaged-exe.mjs linux
 */
import { packagedExecutable } from './_shared.mjs'

const names = { windows: 'win32', macos: 'darwin', linux: 'linux' }
const [platform] = process.argv.slice(2)
if (!names[platform]) {
  console.error('expected windows, macos or linux')
  process.exit(1)
}
try {
  console.log(packagedExecutable(names[platform]))
} catch (e) {
  console.error(String(e.message || e))
  process.exit(1)
}
