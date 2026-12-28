/**
 * A fifty-first pass: the credential shape, the `pos` body and the rename
 * preview answer meet the rules their siblings already use.
 *
 * The token file's byte ceiling bounds a whole JSON document, not one field;
 * five doors that read or write those fields now ask the same credential rule.
 * The start-up annotation pass was the only POST body that `request()` turned
 * into an unbounded `JSON.stringify`. The rename preview was the last
 * diagnostic sample whose quoted name came straight from library.json, and
 * the only path door that stat'd before asking the shared path ceiling.
 *
 * Pure rules, source-shape guards, temporary token files and fetch doubles:
 * no Electron window, no real network, no real userData.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  annotationBoxesAllowed,
  isWithinLength,
  MAX_ANNOTATION_ROW_BOXES,
  MAX_CLOUD_CREDENTIAL_LENGTH,
  MAX_DIALOG_TEXT,
  MAX_EXPORT_PATH_LENGTH
} from '../shared/ipcInputCaps'
import { boundedSkipSampleName } from '../shared/skipSample'
import { CITATION_COUNT_SOURCES } from '../shared/types'
import { exchangeCode, findToken, importTokenFrom } from '../electron/main/mendeley'

const profile = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.dir } }))

const ROOT = path.join(__dirname, '..')
const read = (p: string): string =>
  fs.readFileSync(path.join(ROOT, p), 'utf-8').replace(/\r\n/g, '\n')

const client = read('electron/main/mendeley.ts')
const marks = read('electron/main/ipc/marks.ts')
const files = read('electron/main/ipc/files.ts')
const cli = read('electron/main/citationRefreshCli.ts')

const TOKEN = { access_token: 'a', refresh_token: 'r', expires_in: 3600 }
const LONG = 'x'.repeat(MAX_CLOUD_CREDENTIAL_LENGTH + 1)

function tokenFile(name: string, tok: unknown): string {
  const p = path.join(profile.dir, name)
  fs.writeFileSync(p, JSON.stringify(tok), 'utf-8')
  return p
}

function fetchText(text: string) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => text
  }))
}

beforeAll(() => {
  profile.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mendeley-ng-credential-fields-'))
})

afterAll(() => {
  delete process.env.MENDELEY_TOKEN_PATH
  fs.rmSync(profile.dir, { recursive: true, force: true })
})

afterEach(() => {
  delete process.env.MENDELEY_TOKEN_PATH
  vi.unstubAllGlobals()
  for (const name of fs.readdirSync(profile.dir)) {
    fs.rmSync(path.join(profile.dir, name), { recursive: true, force: true })
  }
})

describe('one credential shape owns the two local reads and the three write doors', () => {
  it('a normal token is still found at the override path', () => {
    const at = tokenFile('override.json', TOKEN)
    process.env.MENDELEY_TOKEN_PATH = at
    expect(findToken()).toEqual({ path: at, tok: TOKEN })
  })

  it('a token with a legal client pair still works', () => {
    const tok = { ...TOKEN, client_id: 'cid', client_secret: 'secret' }
    process.env.MENDELEY_TOKEN_PATH = tokenFile('override.json', tok)
    expect(findToken()?.tok).toEqual(tok)
  })

  it('an oversized access_token cannot become a bearer header', () => {
    process.env.MENDELEY_TOKEN_PATH = tokenFile('override.json', { ...TOKEN, access_token: LONG })
    expect(findToken()).toBeNull()
  })

  it('an oversized refresh_token cannot become a URLSearchParams body', () => {
    process.env.MENDELEY_TOKEN_PATH = tokenFile('override.json', { ...TOKEN, refresh_token: LONG })
    expect(findToken()).toBeNull()
  })

  it('a one-sided client pair is refused, not half-used as a Basic header', () => {
    process.env.MENDELEY_TOKEN_PATH = tokenFile('override.json', { ...TOKEN, client_id: 'cid' })
    expect(findToken()).toBeNull()
  })

  it('a non-string token_type is refused before it is spread into a refresh', () => {
    process.env.MENDELEY_TOKEN_PATH = tokenFile('override.json', { ...TOKEN, token_type: 12 })
    expect(findToken()).toBeNull()
  })

  it('an import keeps its answer for a legal token', () => {
    const dest = path.join(profile.dir, 'imported.json')
    process.env.MENDELEY_TOKEN_PATH = dest
    const answer = importTokenFrom(tokenFile('source.json', TOKEN))
    expect(answer).toEqual({ path: dest, tok: { ...TOKEN, _expires_at: expect.any(Number) } })
    expect(fs.existsSync(dest)).toBe(true)
  })

  it('an import refuses an oversized field before creating the credential folder', () => {
    const dest = path.join(profile.dir, 'nested', 'imported.json')
    process.env.MENDELEY_TOKEN_PATH = dest
    expect(() => importTokenFrom(tokenFile('source.json', { ...TOKEN, scope: LONG })))
      .toThrow('token file has an invalid credential field')
    expect(fs.existsSync(path.dirname(dest))).toBe(false)
  })

  it('the /oauth/token answer is refused before the client pair is attached', async () => {
    vi.stubGlobal('fetch', fetchText(JSON.stringify({ ...TOKEN, access_token: LONG })))
    await expect(exchangeCode('code', 'cid', 'secret', 'https://localhost/cb'))
      .rejects.toThrow('token answer exceeded its credential ceiling')
  })

  it('a normal /oauth/token answer still carries the client pair', async () => {
    vi.stubGlobal('fetch', fetchText(JSON.stringify(TOKEN)))
    const tok = await exchangeCode('code', 'cid', 'secret', 'https://localhost/cb')
    expect(tok.access_token).toBe('a')
    expect(tok.client_id).toBe('cid')
    expect(tok.client_secret).toBe('secret')
  })

  it('every door reads the one named rule, in the right order', () => {
    expect(client).toContain('function tokenFieldsAllowed(tok: Token): boolean')
    expect((client.match(/tokenFieldsAllowed\(/g) ?? [])).toHaveLength(6)
    expect(client).toContain('isCloudCredentialAllowed(tok.client_id, tok.client_secret)')
    expect(client).toContain('if (tok.access_token && tokenFieldsAllowed(tok)) return { path: c, tok }')
    expect(client).toContain("if (!tokenFieldsAllowed(tok)) throw new Error('token file has an invalid credential field')")
    const importDoor = client.slice(client.indexOf('export function importTokenFrom('))
    expect(importDoor.indexOf("if (!tokenFieldsAllowed(tok)) throw new Error('token file has an invalid credential field')"))
      .toBeLessThan(importDoor.indexOf('const dest = tokenDest()'))
    const refresh = client.slice(client.indexOf('private async doRefresh()'), client.indexOf('private async ensureFresh()'))
    expect(refresh.indexOf('if (!tokenFieldsAllowed(merged))')).toBeLessThan(refresh.indexOf('this.tok = merged'))
    const write = client.slice(client.indexOf('function writeToken('), client.indexOf('export function saveToken('))
    expect(write.indexOf('if (!tokenFieldsAllowed(tok))')).toBeLessThan(write.indexOf('if (!tokenTextAllowed(tok))'))
    expect(write.indexOf('if (!tokenTextAllowed(tok))')).toBeLessThan(write.indexOf('fs.mkdirSync('))
    const exchange = client.slice(client.indexOf('export async function exchangeCode('), client.indexOf('function writeToken('))
    expect(exchange.indexOf('if (!tokenFieldsAllowed(tok))')).toBeLessThan(exchange.indexOf('tok.client_id = clientId'))
  })
})

describe('the start-up push asks the same pos rule as its four siblings', () => {
  it('a flat finite box list is accepted', () => {
    expect(annotationBoxesAllowed([{ x: 1, y: 2, w: 3, h: 4, page: 1 }])).toBe(true)
  })

  it('an extra key, a non-finite coordinate and an oversized list are refused', () => {
    expect(annotationBoxesAllowed([{ x: 1, y: 2, w: 3, h: 4, page: 1, payload: 'x' }])).toBe(false)
    expect(annotationBoxesAllowed([{ x: Number.POSITIVE_INFINITY, y: 2, w: 3, h: 4, page: 1 }])).toBe(false)
    const many = Array.from({ length: MAX_ANNOTATION_ROW_BOXES + 1 }, () => ({
      x: 1, y: 2, w: 3, h: 4, page: 1
    }))
    expect(annotationBoxesAllowed(many)).toBe(false)
  })

  it('the fresh-read guard sits before the POST body is built', () => {
    const pool = marks.slice(marks.lastIndexOf('parallelInOrder<'))
    expect(pool).toContain('const still = findAnnotation(item.id)')
    expect(pool.indexOf('if (!annotationBoxesAllowed(still.pos)) return null'))
      .toBeGreaterThan(pool.indexOf('const still = findAnnotation(item.id)'))
    expect(pool.indexOf('if (!annotationBoxesAllowed(still.pos)) return null'))
      .toBeLessThan(pool.indexOf('const created = await c.createAnnotation('))
    expect(marks).toContain("import { annotationBoxesAllowed } from '../../../shared/ipcInputCaps'")
  })
})

describe('the rename preview uses the shared path and sample rules', () => {
  it('the path ceiling accepts a legal path and refuses one character more', () => {
    expect(isWithinLength('a'.repeat(MAX_EXPORT_PATH_LENGTH), MAX_EXPORT_PATH_LENGTH)).toBe(true)
    expect(isWithinLength('a'.repeat(MAX_EXPORT_PATH_LENGTH + 1), MAX_EXPORT_PATH_LENGTH)).toBe(false)
  })

  it('the diagnostic name keeps the same 500-character ceiling', () => {
    expect(boundedSkipSampleName('n'.repeat(1000))).toHaveLength(MAX_DIALOG_TEXT)
    expect(boundedSkipSampleName(42)).toBe('')
  })

  it('the stat pass asks the path door but still counts the attempt', () => {
    expect(files).toContain('if (isWithinLength(from, MAX_EXPORT_PATH_LENGTH)) {')
    const check = files.slice(files.indexOf('const checked = await parallelInOrder('), files.indexOf('reportCheck(checkTotal)'))
    expect(check.indexOf('if (isWithinLength(from, MAX_EXPORT_PATH_LENGTH)) {'))
      .toBeLessThan(check.indexOf('await fsp.stat(from)'))
    expect(check.indexOf('checkDone++'))
      .toBeGreaterThan(check.indexOf('if (isWithinLength(from, MAX_EXPORT_PATH_LENGTH)) {'))
  })

  it('both quoted names in the preview are bounded', () => {
    const tail = files.slice(files.indexOf('const sample = plan.slice(0, 5)'))
    expect(tail).toContain('boundedSkipSampleName(path.basename(p.from))')
    expect(tail).toContain('boundedSkipSampleName(path.basename(p.to))')
    expect(files).toContain("import { boundedSkipSampleName } from '../../../shared/skipSample'")
  })
})

describe('the CLI counts its local rows without materialising them', () => {
  it('the three sources are counted from own keys', () => {
    expect(CITATION_COUNT_SOURCES.length).toBe(3)
    expect(cli).toContain('for (const id of Object.keys(entries))')
    expect(cli).toContain('Object.hasOwn(entries, id)')
    expect(cli).toContain('for (const source of CITATION_COUNT_SOURCES)')
    expect(cli).not.toContain('Object.values(entries)')
    expect(cli).not.toContain('CITATION_COUNT_SOURCES.filter(')
    expect(cli).toContain('loadCitationCounts()')
  })
})
