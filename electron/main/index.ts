// 必须先隔离演示目录：store 和全文索引在模块初始化时就会解析路径。
import { demoMode } from './demoProfile'
import { app, nativeTheme, net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { selectLaunch, runSpecialMode } from './launchMode'
import { activateWindow, createWindow, focusWindow, getWin, setSystemAppearance } from './window'
import { checkForUpdate } from './updater'
import { installUpdateSchedule } from './updateScheduleHost'
import { installAppMenu } from './menu'
import { installAppIpc } from './ipc'
import { loadConfig, loadLibrarySnapshotAsync } from './store'
import { canServePdf, pdfPathKey } from '../../shared/pathPolicy'
import { MAX_EXPORT_PATH_LENGTH, isWithinLength } from '../../shared/ipcInputCaps'
import { MAX_EXTERNAL_URL_LENGTH } from '../../shared/ipcInputCaps'
import { MAX_IPC_ERROR_TEXT } from '../../shared/errorAnswer'
import { ignoreFailure, FAILURE } from '../../shared/failures'
import { identityCacheHit, type IdentityCache } from '../../shared/pdfGuardCache'
import { createIdentityAnswerFlights } from '../../shared/pdfGuardFlights'
import { safeSend } from '../../shared/safeSend'

async function start() {
  const launch = selectLaunch(demoMode)
  // 未拿到锁的副本连索引、IPC 和更新器也不初始化。
  if (launch.singleInstance && !app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', focusWindow)
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  installAppIpc(launch, (s) => safeSend(() => getWin()?.webContents.send('updater:state', s)))

  await app.whenReady()
  setSystemAppearance(nativeTheme.shouldUseDarkColors)
  installAppMenu(loadConfig().language)
  installPdfProtocol()
  if (launch.mode !== 'desktop') return runSpecialMode(launch.mode)

  createWindow()
  if (app.isPackaged) {
    installUpdateSchedule(() => checkForUpdate(true))
  }
  app.on('activate', activateWindow)
}

function knownPdfRoot(): string {
  const dir = loadConfig().pdfDir
  return typeof dir === 'string' && isWithinLength(dir, MAX_EXPORT_PATH_LENGTH) ? dir : ''
}

function installPdfProtocol() {
  // 缓存随快照身份失效，目录则逐次读。先限制原始路径，避免超长路径归一化后混入白名单。
  let knownPdfs: IdentityCache<ReadonlySet<string>> | null = null
  const knownPdfFlights = createIdentityAnswerFlights<ReadonlySet<string>>()
  async function knownLocalPdfsAsync(): Promise<ReadonlySet<string>> {
    const lib = await loadLibrarySnapshotAsync()
    const hit = identityCacheHit(knownPdfs, lib)
    if (hit) return hit
    return knownPdfFlights.answer(lib, () => {
      const keys = new Set<string>()
      for (const { localPdf: p } of lib?.docs ?? []) {
        if (typeof p === 'string' && p && isWithinLength(p, MAX_EXPORT_PATH_LENGTH)) keys.add(pdfPathKey(p))
      }
      knownPdfs = { lib, allowed: keys }
      return keys
    })
  }

  protocol.handle('mendeley', async (req) => {
    if (!isWithinLength(req.url, MAX_EXTERNAL_URL_LENGTH)) return new Response('bad path', { status: 400 })
    const u = new URL(req.url)
    if (u.hostname !== 'pdf') return new Response('not found', { status: 404 })
    if (!isWithinLength(u.pathname, MAX_EXPORT_PATH_LENGTH)) return new Response('bad path', { status: 400 })
    let p: string
    try {
      p = decodeURIComponent(u.pathname.replace(/^\//, ''))
    } catch {
      return new Response('bad path', { status: 400 })
    }
    if (!isWithinLength(p, MAX_EXPORT_PATH_LENGTH)) return new Response('bad path', { status: 400 })
    const allowed = canServePdf({
      candidate: p,
      roots: [knownPdfRoot()],
      knownSet: await knownLocalPdfsAsync()
    })
    if (!allowed) return new Response('forbidden', { status: 403 })
    return servePdf(req, p)
  })
}

const PDF_SERVE_TIMEOUT_MS = 30_000

async function servePdf(req: Request, p: string) {
  const ctl = new AbortController()
  const cancel = () => ctl.abort()
  req.signal.addEventListener('abort', cancel, { once: true })
  const deadline = setTimeout(cancel, PDF_SERVE_TIMEOUT_MS)
  deadline.unref?.()
  if (req.signal.aborted) cancel()

  // fetch 只等到响应头；成功构造响应后才把超时和取消监听交给流。
  let streaming = false
  let releaseReader: (() => void) | null = null
  try {
    const served = await net.fetch(pathToFileURL(p).href, { signal: ctl.signal })
    if (!served.body) return served
    const reader = served.body.getReader()
    releaseReader = () => {
      try { reader.releaseLock() } catch (e) {
        ignoreFailure(FAILURE.pdfServeReaderRelease, e)
      }
    }
    const response = new Response(
      new ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read()
            if (done) { controller.close(); release() }
            else controller.enqueue(value)
          } catch (e) {
            controller.error(e)
            release()
          }
        },
        cancel(reason) {
          void reader.cancel(reason).catch(() => undefined)
          release()
        }
      }),
      { status: served.status, statusText: served.statusText.slice(0, MAX_IPC_ERROR_TEXT), headers: served.headers }
    )
    streaming = true
    return response
  } catch (e) {
    console.warn('[mendeley-ng] cannot serve library PDF:', String(e))
    return new Response('pdf unavailable', { status: 504 })
  } finally {
    if (!streaming) release()
  }

  function release() {
    clearTimeout(deadline)
    req.signal.removeEventListener('abort', cancel)
    releaseReader?.()
    releaseReader = null
  }
}

void start().catch((e) => {
  console.error('[mendeley-ng] start-up failed:', e)
  app.exit(1)
})
