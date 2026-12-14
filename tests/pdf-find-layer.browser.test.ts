import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

/**
 * The page scan divides a text run into equal character slots, while the
 * painted layer scales a whole run once. On a proportional font the two
 * disagree by whole words. Measure the real characters in a browser and
 * assert the drawn box covers the queried word rather than the slot the old
 * calculation would have picked.
 */
it.skipIf(!process.env.CHROMIUM_BIN)('find boxes follow the painted words, not equal character slots', async () => {
  const source = resolve('src/lib/pdfFindLayer.ts')
  const { transform } = await import('esbuild')
  const bundled = await transform(
    (await import('node:fs')).readFileSync(source, 'utf8'),
    { loader: 'ts', format: 'iife', globalName: 'FindLayer' }
  )
  const dir = await mkdtemp(join(tmpdir(), 'pdf-find-layer-'))
  const page = `<!doctype html><html><head><style>
    #layer { position: absolute; left: 0; top: 0; width: 800px; height: 200px; }
    #layer .tx { position: absolute; left: 0; top: 40px; font-family: Georgia, serif;
      font-size: 26px; white-space: pre; transform-origin: 0 0; }
  </style></head><body><div id="layer">
    <span class="tx" style="top:40px">WWWWWWWWWWWWWWWWWWWW Wang, rest of the line</span>
    <span class="tx" style="top:100px">iiiiiiiiiiiiiiii Wang again on the second line</span>
  </div><pre id="probe"></pre><script>${bundled.code}
  const layer = document.getElementById('layer');
  const out = FindLayer.findLayerRects(layer, 'Wang');
  // Equal-width slot for the first hit: run width / run length * char index.
  const span = layer.querySelector('.tx');
  const idx = span.textContent.indexOf('Wang');
  const w = span.getBoundingClientRect().width / span.textContent.length;
  const box = layer.getBoundingClientRect();
  const slot = { x: (idx * w) / box.width, w: (4 * w) / box.width };
  const mid = out[0] ? out[0].x + out[0].w / 2 : 0;
  // What character sits at the centre of each proposed box?
  const at = (x, y) => {
    const r = document.caretRangeFromPoint(box.left + x * box.width, box.top + y * box.height);
    if (!r) return '';
    const n = r.startContainer; const i = r.startOffset;
    const s = (n.textContent ?? '').slice(Math.max(0, i - 2), i + 3);
    return s;
  };
  document.getElementById('probe').textContent = JSON.stringify({
    count: out.length,
    first: out[0], slot,
    exactContext: at(mid, out[0] ? out[0].y + out[0].h / 2 : 0),
    slotContext: at(slot.x + slot.w / 2, out[0] ? out[0].y + out[0].h / 2 : 0)
  });
  </script></body></html>`
  const file = join(dir, 'page.html')
  await writeFile(file, page)
  try {
    const { stdout } = await promisify(execFile)(process.env.CHROMIUM_BIN!, [
      '--headless', '--disable-gpu', '--no-first-run', '--disable-sync',
      '--virtual-time-budget=3000', '--dump-dom', `file:///${file.replace(/\\/g, '/')}`
    ], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 })
    const m = stdout.match(/<pre id="probe">([\s\S]*?)<\/pre>/)
    expect(m, '探针没有产出结果').not.toBeNull()
    const data = JSON.parse(m![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, '&'))
    expect(data.count).toBe(2)
    expect(data.exactContext.toLowerCase()).toContain('wang')
    // The old equal-slot centre lands on a different part of the line.
    expect(data.slotContext.toLowerCase()).not.toContain('wang')
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 4 }) }
}, 45000)
