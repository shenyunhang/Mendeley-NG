import { app, BrowserWindow } from 'electron'
import path from 'node:path'

import {
  loadLibrarySnapshot
} from './store'

import { getIpcTimings, resetIpcTimings, summariseIpcTimings } from './ipc/timing'
import { setWin } from './window'
import { raceWithTimeout } from '../../src/lib/ipcTimeout'

/** A long perf run should not grow two sample arrays without a ceiling: the
 *  harness calls `app.exit(0)` when it is done, so neither the observer nor
 *  the rAF loop has an unload path to clean them up. Reset clears both at the
 *  start of every experiment; this caps the gap between two resets. */
const MAX_PERF_SAMPLES = 4096

/** `executeJavaScript` has no deadline: a renderer whose main thread is
 *  blocked neither resolves nor rejects. Four memory samples sit between the
 *  idle report and the `app.exit(0)` at the end of the run, so one hung sample
 *  would stall the whole harness with no summary and no exit. */
const MAX_PERF_MEMORY_SAMPLE_MS = 8_000
const PERF_MEMORY_TIMED_OUT = Symbol('perf-memory-timeout')

/** The four memory samples are not the only `executeJavaScript` calls: the
 *  harness issues ~60 more probes, some of which await a renderer-side IPC
 *  answer. A renderer whose main thread is blocked leaves *any* of those
 *  promises unsettled, so the run never reached `summary` or `app.exit(0)`.
 *  One clock per probe turns that into a named crash (`index.ts` exits 1),
 *  and one wall-clock deadline stops a chain of individually-fast probes from
 *  adding up to a job timeout. Both are diagnostic budgets, not thresholds
 *  that fail a measurement. [推断] */
const MAX_PERF_PROBE_MS = 60_000
const MAX_PERF_CHAIN_MS = 15 * 60_000

/** Sample between experiments, never inside the IPC timer or the frame loop.
 * Electron reports working sets in KiB, Node reports bytes. Shared pages can
 * appear in several processes, so do not sum them or call them JS heap. */
export async function samplePerfMemory(js: (script: string) => Promise<unknown>) {
  const mainBytes = process.memoryUsage()
  let processes: { pid: number; type: string; workingSetBytes: number }[] | null = null
  let renderer: unknown = null
  let clock: ReturnType<typeof setTimeout> | undefined
  try {
    processes = app.getAppMetrics().map(({ pid, type, memory }) => ({
      pid, type, workingSetBytes: memory.workingSetSize * 1024
    }))
  } catch (error) {
    console.warn('[perf] process memory unavailable', error)
  }
  try {
    renderer = await Promise.race([
      js(`({
        estimatedHeapBytes: performance.memory?.usedJSHeapSize ?? null,
        textSpans: document.querySelectorAll('.tx-layer span').length,
        pageWrappers: document.querySelectorAll('.pg-wrap, .pdf-scroll:not(.pdf-cont) > div').length,
        canvases: document.querySelectorAll('.pdf-scroll canvas').length
      })`),
      new Promise<typeof PERF_MEMORY_TIMED_OUT>((resolve) => {
        clock = setTimeout(() => resolve(PERF_MEMORY_TIMED_OUT), MAX_PERF_MEMORY_SAMPLE_MS)
      })
    ])
    // A null sample is a named answer, not a silent hole: the summary still
    // carries mainBytes and the process working sets for that checkpoint.
    if (renderer === PERF_MEMORY_TIMED_OUT) {
      renderer = null
      console.warn('[perf] renderer sample timed out')
    }
  } catch (error) {
    console.warn('[perf] renderer sample unavailable', error)
  } finally {
    // The race always settles, so the timer is cleared on both arms.
    if (clock !== undefined) clearTimeout(clock)
  }
  return { mainBytes, processes, renderer }
}

/**
 * `--perf` measures the same interactions the reader complains about, on the
 * real library, and prints the numbers.  It is how "it feels slow" becomes a
 * claim that can be checked: main-thread blocks (`longtask`) and dropped
 * frames (rAF intervals) are recorded while a specific thing is being done,
 * so a fix can be shown to have moved one of them.
 *
 * Nothing here fails the run.  A threshold that the machine it is measured on
 * decides would start failing on somebody else's laptop, and what is wanted
 * is the number before and after, not a gate.
 */
export async function runPerf() {
  const log = (...a: unknown[]) => console.log('[perf]', ...a)
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const cached = loadLibrarySnapshot()
  log('library', cached ? cached.docs.length + ' docs' : 'empty')

  // Shown, because a hidden window is not composited: Chromium throttles
  // requestAnimationFrame to about one frame a second in a window nobody can
  // see, and the frame intervals are then a measurement of the throttle
  // rather than of the app.  `showInactive` because this is a measurement
  // running on somebody's desktop and must not steal the focus from it.
  const w = new BrowserWindow({
    width: 1500,
    height: 950,
    show: false,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  setWin(w)
  // Clear before the page loads, so the start-up waterfall is part of the
  // run rather than something the first experiment silently discards.
  resetIpcTimings()
  await w.loadFile(path.join(__dirname, '../renderer/index.html'))
  w.showInactive()
  await wait(3000)

  const chainDeadline = Date.now() + MAX_PERF_CHAIN_MS
  const js = (s: string) => {
    if (Date.now() >= chainDeadline) {
      return Promise.reject(new Error('[perf] probe chain timed out'))
    }
    // `Promise.race` keeps a handler on the losing executeJavaScript, so a
    // late renderer answer is not an unhandled rejection. `samplePerfMemory`
    // adds its own shorter 8s clock on top of this one.
    return raceWithTimeout(
      w.webContents.executeJavaScript(s),
      MAX_PERF_PROBE_MS,
      () => new Error(`[perf] renderer probe timed out after ${MAX_PERF_PROBE_MS} ms`)
    )
  }

  // Every channel is timed on the main side. The observer installed below
  // lives in the renderer and cannot see a handler that occupies this process.
  log('start-up IPC', summariseIpcTimings(getIpcTimings()))

  await js(
    '(()=>{'
    + `window.__lt=[];window.__fr=[];const CAP=${MAX_PERF_SAMPLES};`
    + 'try{new PerformanceObserver(l=>{for(const e of l.getEntries())'
    + 'if(window.__lt.length<CAP)window.__lt.push(Math.round(e.duration))})'
    + '.observe({entryTypes:["longtask"]});'
    + 'window.__ltOk=true}catch(e){window.__ltOk=String(e)};'
    + 'let last=performance.now();'
    + 'const tick=()=>{const n=performance.now();'
    + 'if(window.__fr.length<CAP)window.__fr.push(n-last);last=n;'
    + 'requestAnimationFrame(tick)};requestAnimationFrame(tick);'
    + 'return 1})()'
  )
  log('probe', await js('JSON.stringify({lt:window.__ltOk})'))

  const reset = () => js('(()=>{window.__lt.length=0;window.__fr.length=0;return 1})()')
  /** Blocks, and frames long enough to be seen as a stutter.
   *
   *  The slow-frame threshold is twice the median rather than a fixed 50ms:
   *  this window is composited without a GPU, so its steady state is already
   *  around 30ms a frame.  What counts as a stutter is a frame that stands
   *  out from *this* run's own rhythm. */
  const read = async () => {
    const r = JSON.parse(
      await js(
        'JSON.stringify({lt:window.__lt,fr:window.__fr.map(x=>Math.round(x))})'
      )
    ) as { lt: number[]; fr: number[] }
    const sorted = [...r.fr].sort((a, b) => a - b)
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
    return {
      blocks: r.lt.length,
      blockedMs: r.lt.reduce((a, b) => a + b, 0),
      worstBlock: r.lt.length ? Math.max(...r.lt) : 0,
      medianFrame: median,
      slowFrames: r.fr.filter((x) => x > median * 2).length,
      worstFrame: r.fr.length ? Math.max(...r.fr) : 0
    }
  }
  const report = async (what: string) => {
    const r = await read()
    log(what, r)
    return r
  }
  const setInput = (sel: string, v: string) =>
    js(
      `(()=>{const i=document.querySelector(${JSON.stringify(sel)});if(!i)return 0;`
      + `const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;`
      + `set.call(i,${JSON.stringify(v)});`
      + `i.dispatchEvent(new Event("input",{bubbles:true}));return 1})()`
    )
  const rows = () => js('document.querySelectorAll(".row,.res-row").length')
  log('rows at rest', await rows())

  // -- an idle window as long as two typing experiments. A long task that
  //    also shows up here cannot be charged to a keystroke: startup work
  //    (an index check, an update check, a full collection) lands several
  //    seconds after the window opens, right in the middle of typing.
  //    Measuring it separately is what keeps that block out of the typing
  //    numbers without hiding it.
  await reset()
  await wait(6000)
  const idle = await report('idle for six seconds')
  const memory = {
    idle: await samplePerfMemory(js),
    afterPaging: null as Awaited<ReturnType<typeof samplePerfMemory>> | null
  }

  /**
   * How long one keystroke costs, measured as the time the event itself takes
   * to return.
   *
   * React flushes a discrete event like `input` before it hands control back,
   * so by the time `dispatchEvent` returns, everything the keystroke caused
   * has been computed and written to the DOM: the filter, the sort, the
   * counting for the switches, the cards.  It is a far finer instrument than
   * `longtask`, whose 50ms floor reports every keystroke as zero once the
   * work has been spread thin enough.
   */
  const timeInput = async (sel: string, v: string) => {
    const ms = await js(
      `(()=>{const i=document.querySelector(${JSON.stringify(sel)});if(!i)return -1;`
      + `const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;`
      + `const t0=performance.now();`
      + `set.call(i,${JSON.stringify(v)});`
      + `i.dispatchEvent(new Event("input",{bubbles:true}));`
      + `return Math.round((performance.now()-t0)*10)/10})()`
    )
    return Number(ms)
  }

  // -- typing one word into the search box, one character at a time.  What
  //    it costs is what every keystroke costs, and the box is where the
  //    reader spends their time.
  //
  //    Three words are typed, differing only in how many papers they leave,
  //    which is what separates the two suspects: scanning the whole library
  //    (the same 5,600 documents whatever the word is) from building the
  //    cards (one per paper the word left).  A word that matches nothing
  //    still pays for the first and pays nothing for the second.
  const type = async (word: string, label = `typing "${word}"`) => {
    // Each word is its own experiment. Without this reset the third word was
    // typed over the second, so "e" was really "network -> e": a seven-character
    // query collapsing to one in a single event, which no reader ever does.
    // Its long block was a measurement artefact, not a keystroke.
    await setInput('.toolbar input', '')
    await wait(250)
    await reset()
    const per: number[] = []
    for (let n = 1; n <= word.length; n++) {
      per.push(await timeInput('.toolbar input', word.slice(0, n)))
      await wait(220)
    }
    await wait(1200)
    const left = await js('document.querySelectorAll(".res-row").length')
    return {
      left,
      msPerKey: per,
      worstKey: Math.max(...per),
      ...(await report(label))
    }
  }
  const typingNone = await type('zzzzqqq')
  const typingSome = await type('network')
  const typingMany = await type('e')
  await setInput('.toolbar input', '')
  await wait(1200)

  // -- clearing it again: the list goes back to every document at once
  await reset()
  await setInput('.toolbar input', '')
  await wait(1500)
  const clearing = await report('clearing the search')

  // -- opening a paper with a PDF: pdf.js, the text layer, the overlays
  await reset()
  // A row that actually has a PDF, which is not the first row: the dot is
  // dimmed on a paper whose file is not here, and opening one of those is a
  // measurement of the details pane, not of the reader.
  const picked = await js(
    '(()=>{const r=[...document.querySelectorAll(".row,.res-row")]'
    + '.find(x=>x.querySelector(".pdf-dot:not(.no-pdf)"));'
    + 'if(!r)return 0;'
    + 'r.dispatchEvent(new MouseEvent("click",{bubbles:true}));return 1})()'
  )
  await wait(2500)
  const opening = await report(
    'opening a paper' + (Number(picked) === 1 ? '' : ' (nothing to click)')
  )

  // -- typing with a PDF already open. This is the ordinary working posture,
  //    not an edge case: the query is also handed to the reader, which may
  //    start a page-by-page text scan on the same keystroke. Measuring the
  //    list alone would miss that entirely. The pane stays on the PDF tab so
  //    the paging measurement below still has its document.
  const typingWithPdf = await type('network', 'typing with the PDF open')
  await setInput('.toolbar input', '')
  await wait(1200)

  // -- scrolling the list: the virtualiser has to keep up with the wheel.
  //    Three rounds rather than one, because the first carries the cost of
  //    laying out rows that have never been drawn and says nothing about
  //    whether scrolling *stays* smooth once they have.
  //    One frame per step, which is what a wheel does.  Twenty steps in a
  //    tight loop is a different measurement: the browser coalesces them into
  //    a single frame that has to draw twenty screens' worth of new rows, and
  //    what it reports is a batch no reader ever asks for.
  const scrollOnce = () =>
    js(
      '(async()=>{const el=document.querySelector(".table-wrap,.res-wrap");if(!el)return 0;'
      + 'for(let i=0;i<30;i++){el.scrollTop+=100;'
      + 'el.dispatchEvent(new Event("scroll",{bubbles:true}));'
      + 'await new Promise(r=>requestAnimationFrame(r))}return 1})()'
    )
  const rounds: Record<string, unknown> = {}
  await js('(()=>{const el=document.querySelector(".table-wrap,.res-wrap");'
    + 'if(el)el.scrollTop=0;return 1})()')
  for (const n of [1, 2, 3]) {
    await reset()
    await scrollOnce()
    await wait(1200)
    rounds['scroll' + n] = await report('scrolling the list, round ' + n)
  }
  const scrolling = rounds
  await js('(()=>{const el=document.querySelector(".table-wrap,.res-wrap");'
    + 'if(el)el.scrollTop=0;return 1})()')
  await wait(600)

  // -- re-sorting what is listed: every row is re-decided at once
  await reset()
  await js(
    '(()=>{const c=[...document.querySelectorAll(".col-head [data-col]")]'
    + '.find(x=>x.textContent.includes("年份"));if(!c)return 0;c.click();return 1})()'
  )
  await wait(1500)
  const sorting = await report('re-sorting the list')

  // -- clicking through rows: one row changes, the rest must not
  await reset()
  await js(
    '(()=>{const rs=[...document.querySelectorAll(".row,.res-row")].slice(0,10);'
    + 'for(const r of rs)r.dispatchEvent(new MouseEvent("click",{bubbles:true}));'
    + 'return rs.length})()'
  )
  await wait(1500)
  const selecting = await report('clicking ten rows')

  // -- what a result card actually says.  Kept because "the card stopped
  //    naming the field" is a regression that no timing figure will show.
  await setInput('.toolbar input', 'zhang')
  await wait(1200)
  log(
    'cards for "zhang"',
    await js(
      'JSON.stringify({cards:document.querySelectorAll(".res-row").length,'
      + 'labels:[...document.querySelectorAll(".res-row .res-label")].slice(0,6)'
      + '.map(e=>e.textContent),'
      + 'marks:document.querySelectorAll(".res-row mark").length,'
      + 'first:(document.querySelector(".res-row")||{}).innerText||null})'
    )
  )
  await setInput('.toolbar input', '')
  await wait(800)

  // -- turning pages in the PDF that is open, one page at a time
  const hasPdf = await js('document.querySelectorAll(".pdf-bar").length ? 1 : 0')
  let paging: Record<string, unknown> = { skipped: 'no PDF open' }
  if (Number(hasPdf) === 1) {
    await reset()
    for (const n of [3, 4, 5, 6, 7, 8, 9, 10]) {
      await setInput('.pdf-bar input', String(n))
      await wait(400)
    }
    await wait(1200)
    paging = await report('turning eight pages')
    memory.afterPaging = await samplePerfMemory(js)
  }

  // -- selecting everything: the multi-selection is an array, and every row
  //    asks whether it is in it
  await reset()
  await js(
    '(()=>{document.dispatchEvent(new KeyboardEvent("keydown",'
    + '{key:"a",ctrlKey:true,bubbles:true}));'
    + 'window.dispatchEvent(new KeyboardEvent("keydown",'
    + '{key:"a",ctrlKey:true,bubbles:true}));return 1})()'
  )
  await wait(1500)
  const pickedAll = await js('document.querySelectorAll(".multi").length')
  const selectAll = await report('selecting every paper (' + pickedAll + ' marked)')
  await js(
    '(()=>{window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));'
    + 'return 1})()'
  )
  await wait(600)

  // -- typing with the details pane open. It lists every cached field as a
  //    controlled input, so whatever it rebuilds is paid for on every key.
  //    Last on purpose: switching the tab unloads the reader, and the paging
  //    and selection measurements above have already had their document.
  const detailsTab = await js(
    '(()=>{const b=[...document.querySelectorAll(".pane-right button")]'
    + '.find(x=>x.textContent.trim()==="详情");if(!b)return 0;b.click();return 1})()'
  )
  await wait(800)
  let typingWithDetails: Record<string, unknown> = { skipped: 'no details tab' }
  if (Number(detailsTab) === 1) {
    typingWithDetails = await type('network', 'typing with the details pane open')
    await setInput('.toolbar input', '')
    await wait(1200)
  }

  // -- the whole run, from the main side. A channel that spent 300 ms here
  //    without yielding shows up as zero long tasks in every number above.
  const mainIpc = summariseIpcTimings(getIpcTimings())
  log('main-process IPC for the run', mainIpc)

  // -- reading the same cache repeatedly. Batch edits, PDF downloads and
  //    folder changes all ask for it; only the first read should pay for a
  //    twelve-megabyte parse now that the cache is stamp-checked.
  resetIpcTimings()
  for (let n = 0; n < 6; n++) {
    await js('window.api.loadLibrary().then(x => x && Array.isArray(x.docs) ? x.docs.length : -1)')
  }
  log('library:load six times', summariseIpcTimings(getIpcTimings()))

  // -- full-text search is answered in this process by scanning the entire
  //    corpus. The library search box above never leaves the renderer, so
  //    none of the earlier experiments exercised the one remaining block.
  //    Each word resets the clock, so the number belongs to that word alone.
  const beforeSearch = await samplePerfMemory(js)
  const ftMain: Record<string, unknown> = {}
  for (const q of ['qwen3 te', 'network', 'zzzzqqq']) {
    resetIpcTimings()
    // A second channel is asked while the scan is in flight. If the scan owns
    // the main process from start to finish, this tiny config read waits for
    // the whole scan; if the scan yields, it is answered in a few ms. This is
    // the number the renderer's longtask observer could never give us.
    const r = await js(
      '(async()=>{'
      + `const pending = window.api.ftSearch(${JSON.stringify(q)});`
      + 'const t0 = performance.now();'
      + 'await window.api.getConfig();'
      + 'const concurrentMs = Math.round((performance.now()-t0)*10)/10;'
      + 'const answer = await pending;'
      + 'return JSON.stringify({'
      + 'hits: Array.isArray(answer) ? answer.length : -1, concurrentMs})})()'
    )
    const probe = JSON.parse(String(r)) as { hits: number; concurrentMs: number }
    ftMain[q] = { ...probe, ...summariseIpcTimings(getIpcTimings()) }
  }
  log('full-text search in the main process', ftMain)
  const samples = { ...memory, beforeSearch, afterSearch: await samplePerfMemory(js) }
  log('memory', JSON.stringify(samples))

  log('summary', {
    memory: samples,
    idle,
    typingNone,
    typingSome,
    typingMany,
    typingWithPdf,
    typingWithDetails,
    clearing,
    opening,
    paging,
    scrolling,
    sorting,
    selecting,
    selectAll,
    mainIpc,
    ftMain
  })
  app.exit(0)
}
