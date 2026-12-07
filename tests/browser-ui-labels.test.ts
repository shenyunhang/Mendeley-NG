import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

/**
 * The Chromium interaction scenario clicks buttons by their visible Chinese
 * label. It is skipped locally unless CHROMIUM_BIN is set, and ci.yml only
 * sets that on the Linux runner, so a label change used to be invisible to
 * `npm test` on a developer machine and then failed four CI runs in a row.
 * Check the labels against the source strings in the pure-Node suite instead,
 * so the drift is caught before the push.
 */
const root = path.resolve(__dirname, '..')

function sources(): string {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.workbuddy') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(root, 'src'))
  return out.join('\n')
}

it('every label the browser scenario clicks still exists in the interface', () => {
  const scenario = fs.readFileSync(path.join(root, 'tests', 'sync-recovery.browser.test.ts'), 'utf8')
  const labels = new Set(
    [...scenario.matchAll(/(?:click|button)\('([^']+)'\)/g)].map((m) => m[1]!)
  )
  expect(labels.size).toBeGreaterThan(8)
  const src = sources()
  for (const label of labels) {
    // MenuButton renders `{label} ▾`; the label itself is the i18n key.
    const key = label.replace(/ ▾$/, '')
    expect(src.includes(`'${key}'`), `界面里找不到按钮文案 ${label}`).toBe(true)
  }
})

it('the authorization form still exposes two inputs for the scenario to fill', () => {
  const guide = fs.readFileSync(path.join(root, 'src', 'components', 'SetupGuide.tsx'), 'utf8')
  expect((guide.match(/className="setup-auth"/g) ?? []).length).toBe(1)
  expect((guide.match(/className="setup-id"/g) ?? []).length).toBe(2)
  const scenario = fs.readFileSync(path.join(root, 'tests', 'sync-recovery.browser.test.ts'), 'utf8')
  expect(scenario).toContain(".setup-auth input")
})
