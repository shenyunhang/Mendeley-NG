import { app } from 'electron'
import path from 'node:path'

export const demoMode = process.argv.includes('--demo')

if (demoMode) {
  const profile = process.env.MENDELEY_DEMO_PROFILE
  const selected = app.commandLine.getSwitchValue('user-data-dir')
  if (!profile || !path.isAbsolute(profile) || !/^mendeley-ng-demo-\w{6}$/.test(path.basename(profile)) ||
      !path.isAbsolute(selected) || path.relative(profile, selected) !== '') {
    console.error('[demo] 缺少独立的合成 profile，请使用 scripts/demo.mjs 启动')
    process.exit(1)
  }
  // 在库、缓存和打包版 PDF worker 首次解析路径之前完成隔离。
  for (const key of ['userData', 'sessionData', 'temp', 'appData', 'documents'] as const) {
    app.setPath(key, profile)
  }
  process.env.MENDELEY_FT_DIR = path.join(profile, 'ft')
}
