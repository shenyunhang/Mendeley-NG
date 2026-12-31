import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Vite 5 can switch from realpathSync to realpathSync.native during resolution.
// On Windows the latter uppercases the drive, splitting stateful modules in two.
export function canonicalDrive(id: string): string {
  return id.replace(/^[a-z]:(?=[/\\])/, drive => drive.toUpperCase())
}

export function checkModuleIdentity(ids: Iterable<string>) {
  const seen = new Map<string, string>()
  for (const id of ids) {
    if (!/^[a-z]:[/\\]/i.test(id)) continue
    const key = canonicalDrive(id).replaceAll('\\', '/')
    const first = seen.get(key)
    if (first && first !== id) throw new Error(`Duplicate Windows module: ${first} and ${id}`)
    seen.set(key, id)
  }
}

const projectRoot = canonicalDrive(__dirname)

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), {
      name: 'check-main-module-identity',
      buildEnd(error) {
        if (!error) checkModuleIdentity(this.getModuleIds())
      }
    }],
    resolve: { alias: { '@shared': resolve(projectRoot, 'shared') } },
    build: {
      rollupOptions: {
        input: { index: resolve(projectRoot, 'electron/main/index.ts') },
        // The smoke suite is loaded with a dynamic import so it stays out of
        // the production startup path.  Keep its chunk beside index.js rather
        // than in a chunks/ subdirectory: the main process resolves the
        // preload, the renderer html and the project root with __dirname, and
        // an extra directory level would move every one of those paths.
        output: { chunkFileNames: '[name]-[hash].js' }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(projectRoot, 'electron/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: resolve(projectRoot, 'src'),
    // pdf.js's binary CMaps and standard fonts are fetched by URL at runtime;
    // they live in a generated public dir (scripts/copy-pdf-assets.mjs) so the
    // dev server and the built renderer resolve the same relative paths.
    publicDir: resolve(projectRoot, '.pdfjs-assets'),
    // The title strip's logo lives in assets/, one level above the renderer
    // root.  Whitelisting the repository keeps the dev server from rejecting
    // that ?url import as a path outside the Vite root.
    server: { fs: { allow: [resolve(projectRoot)] } },
    resolve: { alias: { '@shared': resolve(projectRoot, 'shared') } },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: { index: resolve(projectRoot, 'src/index.html') }
      }
    }
  }
})
