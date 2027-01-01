import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

import { setWin } from './window'
import { raceWithTimeout } from '../../src/lib/ipcTimeout'
/**
 * `--demo` runs the app against the invented library `scripts/demo.mjs` wrote
 * and captures the screenshots the README shows.
 *
 * It exists because the alternative is to photograph somebody's real reading
 * list and publish it.  The data is synthetic, the user-data directory is the
 * one the script owns, and syncing is refused, so a run cannot reach the
 * network or touch the real library.
 */
export async function runDemo() {
  const log = (...a: unknown[]) => console.log('[demo]', ...a)
  const outDir = process.env.MENDELEY_DEMO_OUT || path.join(app.getPath('temp'), 'mendeley-ng-demo')
  fs.mkdirSync(outDir, { recursive: true })

  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })
  setWin(w)
  // 本地页面、PDF 协议和 worker 照常工作；外部请求在发出前取消。
  w.webContents.session.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (_request, reply) => reply({ cancel: true })
  )
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await w.loadFile(path.join(__dirname, '../renderer/index.html'))

  /** `waitFor` bounds its own polling probes, but ~14 other `await run(...)`
   *  arms (theme swap, screenshot setup, progress subscription, key presses,
   *  note typing, diagnostics) called `executeJavaScript` with no clock at
   *  all. One of them settling never made `runDemo()` reach `app.quit()` or
   *  its failure path; only `scripts/demo.mjs`'s outer 180s kill ended it,
   *  with no step name in the log. One clock covers every script. [推断] */
  const DEMO_SCRIPT_TIMEOUT_MS = 10_000
  const run = (body: string) => raceWithTimeout(
    w.webContents.executeJavaScript(`(() => {
    const $ = selector => document.querySelector(selector);
    ${body}
  })()`),
    DEMO_SCRIPT_TIMEOUT_MS,
    () => new Error('演示脚本应答超时')
  )
  const waitFor = async (step: string, body: string, timeout = 15_000) => {
    const end = Date.now() + timeout
    // `end` only bounds the *polling* loop. `executeJavaScript` has no clock of
    // its own: a renderer that never settles makes `await run(body)` hang, so
    // the deadline is never checked again and `app.exit(1)` is never reached.
    // Give every probe the remaining slice of the same budget; the loser keeps
    // its handler through Promise.race, as every other timed channel does.
    const probe = (script: string) => raceWithTimeout(
      run(script), Math.max(1, end - Date.now()),
      () => new Error(`${step}：等待界面应答超时`)
    )
    do {
      if (await probe(body)) return
      await new Promise((resolve) => setTimeout(resolve, 100))
    } while (Date.now() < end)
    const state = await probe(`return ['.err-text', '.pane-right .err', '.refs-error', '.ft-skipped', '.pane-mid .pane-head', '.pane-mid .empty']
      .map(s => $(s)?.innerText?.trim()).filter(Boolean).join(' · ').slice(0, 400)`).catch(() => '')
    throw new Error(`${step}：等待超时${state ? `；当前界面：${state}` : ''}`)
  }
  const click = (step: string, selector: string, text?: string) => waitFor(step, `
    const label = ${JSON.stringify(text ?? null)};
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find(el => !el.disabled && (label === null || el.textContent.trim() === label));
    if (!el) return false;
    el.click(); return true;
  `)

  const skyKind = process.env.MENDELEY_DEMO_SKY || 'horizontal'
  // Freeze theme transitions before the first capture as well as the last.
  // The OS palette can arrive before the demo config restores dark mode.
  await run(`document.documentElement.dataset.sky=${JSON.stringify(skyKind)};
    document.documentElement.dataset.skyMotion="off";
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{transition:none!important}';
    document.head.appendChild(style);`)

  const shot = async (name: string) => {
    // Hidden windows may still have the previous compositor frame queued.
    // Drain it, invalidate and wait for the requested layout before capture.
    await raceWithTimeout(w.webContents.capturePage(), DEMO_SCRIPT_TIMEOUT_MS)
    w.webContents.invalidate()
    await run(`return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(${JSON.stringify(name + '：等待窗口重绘超时')})), 5000);
      requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
    })`)
    const theme = name.endsWith('-light') ? 'light' : 'dark'
    const palette = await run('return getComputedStyle(document.documentElement).colorScheme')
    if (palette !== theme) throw new Error(`${name}：预期 ${theme} 主题，实际为 ${palette}`)
    const motion = await run(`const sky = $('.library-sky');
      return sky && getComputedStyle(sky, '::after').animationName`)
    if (motion !== 'none') throw new Error(`${name}：.library-sky::after 的 animationName 为 ${motion}，预期 none`)

    const frame = await raceWithTimeout(w.webContents.capturePage(), DEMO_SCRIPT_TIMEOUT_MS)
    if (frame.isEmpty()) throw new Error(`${name}：窗口截图为空`)
    const img = frame.resize({ width: 1440 })
    const p = path.join(outDir, name + '.png')
    fs.writeFileSync(p, img.toPNG())
    log('wrote', p, img.getSize().width + 'x' + img.getSize().height,
      (fs.statSync(p).size / 1024).toFixed(0) + ' KB')
  }

  const showDetails = async (step: string) => {
    await click(`${step}：找不到 demo-002 文献行`, '.table-wrap .row[data-id="demo-002"]')
    // The right pane keeps the tab the reader last chose. The PDF step above
    // leaves it on the reader, so ask for details explicitly instead of
    // assuming a row click switches back.
    await click(`${step}：找不到右栏详情标签`, '.pane-right .pane-head button', '详情')
    await waitFor(`${step}：demo-002 未显示已填的详情与笔记`, `
      const [title, authors, year, venue] = document.querySelectorAll('.pane-right .details .field input');
      return title?.value === 'A Small Study of Very Large Tables' && authors?.value.includes('Vermeer')
        && year?.value === '2022' && venue?.value === 'Transactions on Placeholder Methods'
        && !!$('.pane-right .details .note-box')?.value.trim();
    `)
  }
  await waitFor('01-library-dark：深色主题与星空配置未就绪', `
    return document.documentElement.dataset.skyMode && getComputedStyle(document.documentElement).colorScheme === 'dark';
  `)
  await showDetails('01-library-dark')
  // Exercise both projections with the same selection, without touching saved columns.
  const tableKeys = await run(`return [...document.querySelectorAll('.col-head [data-col]')].map(el => el.dataset.col)`)
  if (!tableKeys.includes('citation_count') || tableKeys.includes('authors')) {
    throw new Error('默认表格应显示被引并隐藏作者：' + JSON.stringify(tableKeys))
  }
  await waitFor('默认被引列未区分零、已查数字和缺失值', `
    const index = ${tableKeys.indexOf('citation_count') + 1};
    const count = id => $('.doc-row[data-id="' + id + '"] [aria-colindex="' + index + '"]')?.textContent;
    return count('demo-001') === '0' && count('demo-002') === '37' && count('demo-003') === '—';
  `)
  log('verified default citation column: 0, 37, missing; author column hidden')
  await click('切换双行列表', '.list-switch')
  await waitFor('双行列表未保留标题、作者和选中项', `
    const selected = $('.doc-grid[data-layout="summary"] .doc-row[aria-selected="true"]');
    return selected?.dataset.id === 'demo-002' && selected.querySelector('.summary-title')?.textContent === 'A Small Study of Very Large Tables'
      && selected.querySelector('.summary-byline')?.textContent.includes('Vermeer')
      && !$('.doc-grid .col-grip') && $('.list-switch')?.getAttribute('aria-pressed') === 'true';
  `)
  await shot('01-library-dark')
  await click('恢复文献表格', '.list-switch')
  await waitFor('表格未恢复原始列或选中项', `
    const keys = [...document.querySelectorAll('.col-head [data-col]')].map(el => el.dataset.col);
    return keys.length > 0 && JSON.stringify(keys) === ${JSON.stringify(JSON.stringify(tableKeys))}
      && !!$('.doc-grid[data-layout="table"] .doc-row[data-id="demo-002"][aria-selected="true"]');
  `)

  await click('02-reader-dark：找不到 demo-001 文献行', '.table-wrap .row[data-id="demo-001"]')
  await click('02-reader-dark：找不到右栏 PDF 标签', '.pane-right .pane-head button', 'PDF')
  // pdf.js 先挂载空 canvas，绘制完成后才填充同页的文本层。
  await waitFor('02-reader-dark：右栏未绘出 demo-001 的 PDF 首页', `
    const canvas = $('.pane-right .pdf-scroll canvas');
    const viewport = $('.pane-right .pdf-scroll');
    return canvas?.clientWidth > 0 && canvas.clientHeight > 0
      && viewport.scrollWidth <= viewport.clientWidth + 1
      && canvas.parentElement.querySelector('.tx-layer')?.textContent.includes('Retrieval That Admits When It Is Guessing');
  `)
  await shot('02-reader-dark')

  await waitFor('03-fulltext-dark：找不到 PDF 正文搜索范围', `
    const scope = $('.search-wrap select.scope-select');
    if (!scope?.querySelector('option[value="body"]')) return false;
    scope.value = 'body'; scope.dispatchEvent(new Event('change', { bubbles: true })); return true;
  `)
  // 区分主进程没有完成、进度没有送达、界面没有更新。诊断不参与验收判定。
  await run(`window.demoIndex = { beats: 0 };
    window.stopDemoIndex = window.api.onFtProgress(({ indexed, total, building, done }) => {
      window.demoIndex = { beats: window.demoIndex.beats + 1, indexed, total, building, done };
    });`)
  await click('03-fulltext-dark：找不到建索引按钮', '.pane-mid .pane-head button', '建索引')
  await waitFor('03-fulltext-dark：本地 PDF 未全部完成索引', String.raw`
    const counts = $('.pane-mid .pane-head')?.textContent.match(/已索引\s*(\d+)\s*\/\s*(\d+)/);
    return counts && Number(counts[2]) > 0 && counts[1] === counts[2] && !$('.pane-mid .batch-bar');
  `, 60_000).finally(async () => {
    // Unsubscribe before reading the evidence. The old probe called
    // stopDemoIndex() inside its own script, so a renderer that never
    // answered (or lost the 3s race) kept the onFtProgress subscription and
    // the demoIndex accumulator alive while the diagnostics came back null.
    await raceWithTimeout(run('window.stopDemoIndex?.()'), 3000).catch(() => undefined)
    const evidence = await raceWithTimeout(run(`
      return window.api.ftStatus().then(({ indexed, total, building, done, skippedTotal }) => ({
        status: { indexed, total, building, done, skippedTotal }, progress: window.demoIndex
      }));`), 3000).catch(() => null)
    log('index status and last progress', JSON.stringify(evidence))
  })
  await run(`const input = $('.search-wrap input.search');
    if (!input) throw new Error('03-fulltext-dark：找不到查询框');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'retrieval');
    input.dispatchEvent(new Event('input', { bubbles: true }));`)
  // Every synthetic PDF contains the word. Count distinct papers, not the
  // index status: a second copy of the index module can serve an empty search.
  await waitFor('03-fulltext-dark：正文查询 retrieval 未显示全部 12 篇的命中片段', `
    const rows = [...document.querySelectorAll('.pane-mid .ft-row')];
    return $('.search-wrap .scope-select')?.value === 'body' && $('.search-wrap input.search')?.value === 'retrieval'
      && rows.length === 12 && new Set(rows.map(row => row.dataset.id)).size === 12
      && rows.every(row => row.dataset.id && [...row.querySelectorAll('.ft-hit .ft-snip')]
        .some(hit => /retrieval/i.test(hit.textContent)));
  `)
  log('verified retrieval snippets for all 12 indexed papers')
  await shot('03-fulltext-dark')

  await click('04-library-light：找不到清空搜索按钮', '.search-wrap button.search-clear')
  await waitFor('04-library-light：未回到无搜索的书目列表', `
    return $('.search-wrap .scope-select')?.value === 'all' && $('.search-wrap input.search')?.value === ''
      && !!$('.pane-mid .table-wrap .row') && !$('.pane-mid .ft-list');
  `)
  await showDetails('04-library-light')
  // 只切换截图窗口的外观，不写回配置，也不用全局 animation:none 掩盖星空回归。
  await run(`document.documentElement.dataset.theme = 'light';`)
  await shot('04-library-light')

  // 只在虚构库、截图完成后发送按键。被文献列表消费的按键会 preventDefault，
  // 即使确认框尚未挂载，也能识别 Delete 是否穿透。
  await run(`const grip = $('.splitter[role="separator"][tabindex="0"]');
    if (!grip || !$('.doc-grid[aria-multiselectable="true"]')) throw new Error('列表或分隔条语义缺失');
    grip.focus();
    if (document.activeElement !== grip) throw new Error('无法聚焦列表分隔条');
    for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Delete']) {
      const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      if (!grip.dispatchEvent(press)) throw new Error('分隔条按键触发了列表操作：' + key);
    }`)
  await waitFor('分隔条按键改变了文献选择', `return !!$('.doc-row[data-id="demo-002"][aria-selected="true"]')
    && !$('[role="dialog"][aria-modal="true"]');`)
  log('verified separator key ownership and multi-select grid')

  // Switch immediately after typing, before any save acknowledgement. Read
  // back through IPC so an in-memory draft alone cannot make this check pass.
  await run(`const input = $('.pane-right .details textarea.note-box');
    if (!input || input.disabled) throw new Error('笔记编辑器不可用');
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'Offline acceptance note');
    input.dispatchEvent(new Event('input', { bubbles: true }));`)
  await click('离开编辑中的文献', '.table-wrap .row[data-id="demo-001"]')
  await waitFor('快速切换后笔记没有写入原文献', `return window.api.loadNotes().then(notes =>
    notes['demo-002'] === 'Offline acceptance note' && notes['demo-001'] !== 'Offline acceptance note');`)
  log('verified note persistence across document switch')
  log('done')
  app.quit()
}
