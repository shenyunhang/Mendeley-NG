import { app } from 'electron'
import { wantsSingleInstance } from './instance'

// 模式按优先级互斥，计时和单实例策略仍看全部参数（包括组合开关）。
export function selectLaunch(demoMode: boolean) {
  const measure = process.argv.includes('--perf')
  const mode = demoMode ? 'demo'
    : process.argv.includes('--smoke') ? 'smoke'
    : measure ? 'perf'
    : process.argv.includes('--smoke-update-schedule') ? 'schedule'
    : process.argv.includes('--citation-refresh') ? 'citation'
    : 'desktop'
  return { mode, measure, singleInstance: wantsSingleInstance(process.argv) } as const
}

type SpecialMode = Exclude<ReturnType<typeof selectLaunch>['mode'], 'desktop'>

// 普通启动不加载验收脚本。仅冒烟执行失败需要交还配置，加载失败时没有可恢复的状态。
export async function runSpecialMode(mode: SpecialMode) {
  let smoke: typeof import('./smoke') | undefined
  try {
    switch (mode) {
      case 'demo':
        return await (await import('./demo')).runDemo()
      case 'perf':
        return await (await import('./perf')).runPerf()
      case 'smoke':
        smoke = await import('./smoke')
        return await smoke.runSmoke()
      case 'schedule':
        return await (await import('./updateScheduleSmoke')).runUpdateScheduleSmoke()
      case 'citation': {
        const { runCitationRefreshCli } = await import('./citationRefreshCli')
        app.exit(await runCitationRefreshCli())
        return
      }
    }
  } catch (e) {
    if (mode === 'schedule') throw e
    if (mode === 'citation') console.error('[citation-refresh] failed:', e)
    else if (mode === 'smoke' && !smoke) console.log('[smoke] could not load', String(e))
    else console.log(`[${mode}] crashed`, String(e))
    smoke?.restoreSmokeConfig()
    app.exit(1)
  }
}
