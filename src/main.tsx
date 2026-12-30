import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

/**
 * A plain browser preview has no preload bridge. Every top-level hook reaches
 * for window.api on mount, so one undefined property used to unmount the whole
 * tree before the first paint. Give the preview a read-only stand-in: empty
 * answers and no-op subscriptions, enough to inspect the UI without Electron.
 */
function installPreviewFallback() {
  const w = window as unknown as { api?: unknown }
  if (w.api) return
  const named: Record<string, (...args: unknown[]) => unknown> = {
    getConfig: () => Promise.resolve({ pdfDir: '' }),
    loadLibrary: () => Promise.resolve(null),
    appVersion: () => Promise.resolve('preview'),
    hasToken: () => Promise.resolve(false),
    sync: () => Promise.resolve({ error: 'NO_TOKEN' }),
    getSystemTheme: () => Promise.resolve({ dark: true, accent: null }),
    windowMaximized: () => Promise.resolve(false),
    loadAnnotations: () => Promise.resolve([]),
    loadNotes: () => Promise.resolve({}),
    loadReading: () => Promise.resolve({}),
    ftStatus: () => Promise.resolve({ building: false, indexed: 0, total: 0, pages: 0 }),
    checkUpdate: () => Promise.resolve({ available: false }),
    pdfUrl: () => ''
  }
  w.api = new Proxy(named, {
    get(target, key: string | symbol) {
      // DevTools and inspection probes pass symbols (Symbol.toStringTag,
      // util.inspect.custom). RegExp.test coerces its argument and throws on
      // a symbol, so the read-only stand-in answers those with undefined.
      if (typeof key !== 'string') return undefined
      if (key in target) return target[key]
      if (/^on[A-Z]/.test(key)) return () => () => {}
      return () => Promise.resolve(null)
    }
  })
}

installPreviewFallback()

/**
 * One kind of sky per launch. Set before React mounts so the very first paint
 * already has the right background; a module script is allowed by the CSP,
 * an inline script in index.html is not. The four names are the four variants
 * scripts/make-starfield.mjs generates, and the plain browser preview gets
 * the same pick as Electron does.
 */
const SKY_KINDS = ['horizontal', 'diagonal', 'spiral', 'field'] as const
function pickSkyKind() {
  const kind = SKY_KINDS[Math.floor(Math.random() * SKY_KINDS.length)]
  document.documentElement.dataset.sky = kind
}
pickSkyKind()

/**
 * One drift direction per launch, drawn once and written before React mounts.
 * The foreground texture travels one whole tile each cycle; the far sky stays
 * still. The loop continues in the same direction without a visible reset.
 */
const SKY_DRIFT_DIRECTIONS = [
  'up', 'down', 'left', 'right',
  'up-left', 'up-right', 'down-left', 'down-right'
] as const
function pickSkyDriftDirection() {
  const direction = SKY_DRIFT_DIRECTIONS[
    Math.floor(Math.random() * SKY_DRIFT_DIRECTIONS.length)
  ]
  document.documentElement.dataset.skyDrift = direction
}
pickSkyDriftDirection()

// A minimized Electron window or a hidden browser tab has nothing to animate.
function syncSkyVisibility() {
  document.documentElement.toggleAttribute('data-sky-hidden', document.hidden)
}
syncSkyVisibility()
document.addEventListener('visibilitychange', syncSkyVisibility)
if (import.meta.hot) {
  import.meta.hot.dispose(() => document.removeEventListener('visibilitychange', syncSkyVisibility))
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
