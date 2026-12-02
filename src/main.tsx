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
    get(target, key: string) {
      if (key in target) return target[key]
      if (/^on[A-Z]/.test(key)) return () => () => {}
      return () => Promise.resolve(null)
    }
  })
}

installPreviewFallback()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
