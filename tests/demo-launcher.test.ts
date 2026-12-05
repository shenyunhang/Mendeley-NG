import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

it('冒烟启动失败也不清空已有索引或留下自己的临时目录', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-test-'))
  try {
    const index = path.join(base, 'existing-index')
    fs.mkdirSync(index)
    fs.writeFileSync(path.join(index, 'sentinel'), 'keep')
    const result = spawnSync(process.execPath, [path.resolve('scripts/start.mjs'), '--smoke'], {
      env: { ...process.env, TMPDIR: base, TMP: base, TEMP: base, MENDELEY_FT_DIR: index,
        ELECTRON_OVERRIDE_DIST_PATH: path.join(base, 'no-electron') }, encoding: 'utf8'
    })
    expect(result.status).not.toBe(0)
    expect(fs.readFileSync(path.join(index, 'sentinel'), 'utf8')).toBe('keep')
    expect(fs.readdirSync(base)).toEqual(['existing-index'])
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

it('成品参数不含仓库目录；启动失败时只清理本次 profile 和暂存截图', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-cli-test-'))
  const script = path.resolve('scripts/demo.mjs')
  const out = path.join(base, '截图 目录')
  const existing = path.join(base, 'mendeley-ng-demo-ABC123')
  const profiles = new Set<string>()
  try {
    fs.mkdirSync(existing)
    fs.writeFileSync(path.join(existing, 'keep'), '保留')
    fs.mkdirSync(out)
    fs.writeFileSync(path.join(out, '01-library-dark.png'), '旧截图')
    for (const exe of [process.execPath, path.join(base, '不存在的应用.exe')]) {
      const r = spawnSync(process.execPath, [script, '--out', out, '--executable', exe], {
        cwd: base, encoding: 'utf8', env: { ...process.env, TMPDIR: base, TMP: base, TEMP: base }
      })
      // 若把 repo root 当作第一个位置参数，Node 会执行项目，而不会拒绝 --demo。
      expect(r.stderr).toContain(exe === process.execPath ? 'bad option: --demo' : 'ENOENT')
      expect(r.status).not.toBe(0)
      const profile = r.stdout.match(/^\[demo\] profile (.+)$/m)![1].trim()
      expect(path.dirname(profile)).toBe(base)
      expect(profiles.has(profile)).toBe(false)
      profiles.add(profile)
      expect(fs.existsSync(profile)).toBe(false)
      expect(fs.readFileSync(path.join(existing, 'keep'), 'utf8')).toBe('保留')
      expect(fs.readdirSync(out)).toEqual(['01-library-dark.png'])
      expect(fs.readFileSync(path.join(out, '01-library-dark.png'), 'utf8')).toBe('旧截图')
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
