// Puts pdf.js's worker next to the bundled main process.
//
// The full-text indexer runs pdf.js in the main process, and pdf.js reaches
// its worker with a runtime `import()` relative to the module asking for it.
// After bundling that is out/main/, so the worker has to be copied there or
// every PDF fails to open with "Setting up fake worker failed".

import fs from 'node:fs'
import path from 'node:path'
import { root } from './_shared.mjs'
const src = path.join(
  root,
  'node_modules',
  'pdfjs-dist',
  'legacy',
  'build',
  'pdf.worker.mjs'
)
// electron-vite build --outDir <dir> and verify-build.mjs --outDir <dir>
// take the same argument; the worker has to land beside that build's main
// bundle, not always beside out/main.
const argv = process.argv.slice(2)
const outIndex = argv.indexOf('--outDir')
if (outIndex >= 0 && !argv[outIndex + 1]) {
  console.error('--outDir needs a path')
  process.exit(1)
}
const outDir = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : path.join(root, 'out')
const destDir = path.join(outDir, 'main')
const dest = path.join(destDir, 'pdf.worker.mjs')

if (!fs.existsSync(src)) {
  console.error('pdf.js worker not found at', src)
  process.exit(1)
}
fs.mkdirSync(destDir, { recursive: true })
fs.copyFileSync(src, dest)
console.log('copied pdf.worker.mjs ->', path.relative(root, dest))
