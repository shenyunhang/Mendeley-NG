import { app } from 'electron'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { CloudAnnotation, Doc, Folder } from '../../shared/types'
import { collectFileDocumentIds, type FilePageRow } from '../../shared/filePages'
import { collectPaged } from '../../shared/paged'
import { CLOUD_INPUT_REFUSED, isCloudIdAllowed } from '../../shared/ipcInputCaps'
import { isFileHashAllowed } from '../../shared/ipcInputCaps'
import { isCloudAnswerAllowed } from '../../shared/ipcInputCaps'
import {
  isCloudCredentialAllowed,
  isWithinLength,
  MAX_CLOUD_CREDENTIAL_LENGTH
} from '../../shared/ipcInputCaps'
import { clampToRange } from '../../shared/clamp'
import { UA } from '../../shared/userAgent'
import { CLOUD_DOWNLOAD_TIMEOUT_MS, CLOUD_REQUEST_TIMEOUT_MS } from '../../src/lib/timing'
import { raceWithTimeout } from '../../src/lib/ipcTimeout'
import {
  isAllowedCloudRedirect,
  MAX_CLOUD_RESPONSE_BYTES,
  MAX_CLOUD_DOWNLOAD_BYTES,
  MAX_TOKEN_BYTES,
  readBoundedResponseBytes,
  readBoundedResponseJson,
  readBoundedResponseText
} from '../../shared/readBudget'

const BASE = 'https://api.mendeley.com'
const TOKEN_URL = BASE + '/oauth/token'

/**
 * One ceiling for a whole `send`, on top of the per-attempt clocks.
 *
 * `ensureFresh` may refresh, a 401 may refresh again, and each of the three
 * fetches owns a full `timeoutMs`: on a weak network the same call could hold
 * a Buffer, a queued write and the sync button's busy flag for three clocks
 * in a row, while the renderer has already given up on it. The ceiling never
 * exceeds the renderer's PDF download budget, so main-process work cannot
 * outlive the call that asked for it.
 */
const WHOLE_REQUEST_CEILING_MS = CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS
function wholeRequestCeiling(timeoutMs: number): number {
  return Math.min(timeoutMs * 2, WHOLE_REQUEST_CEILING_MS)
}

/** Four error bodies in this file cross IPC into `friendlyError` and the
 *  status line. Three of them were clamped to 200 characters; `request()`
 *  used 300, so one HTTP answer could carry half again as much server text
 *  as its siblings. One named ceiling and one formatter for all four. */
const MAX_CLOUD_ERROR_TEXT = 200
function errorDetail(value: unknown): string {
  return String(value ?? '').slice(0, MAX_CLOUD_ERROR_TEXT)
}

const CT_DOC = 'application/vnd.mendeley-document.1+json'
const CT_FOLDER = 'application/vnd.mendeley-folder.1+json'
const CT_ANNOTATION = 'application/vnd.mendeley-annotation.1+json'

/** What GET /files tells us about an attachment. */
interface FileMeta {
  id: string
  document_id?: string
  file_name?: string
  mime_type?: string
  size?: number
  filehash?: string
}

export interface Token {
  access_token: string
  refresh_token?: string
  expires_in?: number
  token_type?: string
  scope?: string
  client_id?: string
  client_secret?: string
  _expires_at?: number
}

/** One day is far above a real OAuth lifetime; a bigger answer is a broken
 *  endpoint, not a longer-lived credential. */
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600

/** `expires_in` comes out of `/oauth/token`, so it is an answer, not an app
 *  constant. Infinity used to make `_expires_at` Infinity: the token was
 *  never refreshed again after it expired, and a 401's single retry could
 *  not recover. NaN, a negative number or a string made every request open
 *  with an extra token round trip. One rule for construction, refresh, save
 *  and import, with the same minute of slack as before. */
export function tokenLifetimeSeconds(value: unknown): number {
  const n = typeof value === 'number' ? value : NaN
  return Number.isFinite(n) && n > 0
    ? clampToRange(n, 1, MAX_TOKEN_LIFETIME_SECONDS)
    : DEFAULT_TOKEN_LIFETIME_SECONDS
}

/** The read side (`findToken`, `importTokenFrom`) refuses token files above
 *  MAX_TOKEN_BYTES, while /oauth/token answers are only bounded by the much
 *  larger cloud-response ceiling. Writing an answer between the two caps
 *  would make the credential disappear at the next launch and ask the reader
 *  to authorise again, so both write doors read the same cap as the reader. */
function tokenTextAllowed(tok: Token): boolean {
  return Buffer.byteLength(JSON.stringify(tok, null, 2), 'utf-8') <= MAX_TOKEN_BYTES
}

/** One credential shape for every door a token crosses. The file ceiling
 *  bounds the whole JSON, not one field: a legal 1 MiB token.json can still
 *  carry a near-1 MiB `access_token` into the Authorization header of every
 *  request, a near-1 MiB `refresh_token` into the URLSearchParams body of
 *  every refresh, and an oversized client pair into the Basic header. The
 *  authorization window already asks isCloudCredentialAllowed for the pair
 *  the reader pasted; this reads the same ceiling for the fields that come
 *  back from /oauth/token and from the two local JSON read doors. Optional
 *  fields stay optional, so a token written by the Desktop client or the CLI
 *  scripts keeps the same answer. */
function tokenFieldsAllowed(tok: Token): boolean {
  if (!tok || !tok.access_token || !isWithinLength(tok.access_token, MAX_CLOUD_CREDENTIAL_LENGTH)) {
    return false
  }
  for (const value of [tok.refresh_token, tok.token_type, tok.scope]) {
    if (value !== undefined && !isWithinLength(value, MAX_CLOUD_CREDENTIAL_LENGTH)) return false
  }
  return (
    (tok.client_id === undefined && tok.client_secret === undefined) ||
    isCloudCredentialAllowed(tok.client_id, tok.client_secret)
  )
}

function expiryFromNow(tok: Token): number {
  return Date.now() / 1000 + tokenLifetimeSeconds(tok.expires_in) - 60
}

/**
 * A token import replaces the client while a refresh on the old one can
 * still be in flight. `resetClient` writes the new credentials to the same
 * path the app looks in on the next launch; the old refresh's `save()` would
 * then write its own (now retired) token over that file. A generation on the
 * instance decides which client is still allowed to persist a refresh.
 */
let tokenGeneration = 0
export function retireClientGenerations(): void {
  tokenGeneration++
}

export class Mendeley {
  private tok: Token
  private tokenPath: string
  private readonly generation: number

  constructor(tokenPath: string, tok: Token) {
    this.tokenPath = tokenPath
    this.tok = tok
    this.generation = tokenGeneration
    // A token file from a Desktop install or a hand edit can carry a
    // non-finite `_expires_at`; the falsy check alone let Infinity through.
    if (!Number.isFinite(this.tok._expires_at) || (this.tok._expires_at ?? 0) <= 0) {
      this.tok._expires_at = expiryFromNow(this.tok)
    }
  }

  /** A refresh happens on the way into an arbitrary cloud request, so even
   *  this small write has no business blocking the main thread. A read-only
   *  token file is still not fatal — the refreshed token stays in memory —
   *  but a silent failure meant the next start refreshed again with no clue
   *  why, so the reason is named in the log. */
  private async save(): Promise<void> {
    // The in-memory token from a retired refresh may still be used by the
    // request that started it; only its write to disk is stale.
    if (this.generation !== tokenGeneration) return
    try {
      const text = JSON.stringify(this.tok, null, 2)
      if (!tokenTextAllowed(this.tok)) {
        console.warn('[mendeley-ng] refreshed token exceeded its file ceiling')
        return
      }
      await fsp.writeFile(
        this.tokenPath,
        text,
        'utf-8'
      )
    } catch (e) {
      console.warn('[mendeley-ng] could not persist refreshed token:', String(e))
    }
  }

  private refreshPromise: Promise<void> | null = null

  /** Concurrent callers share one refresh.  Without this, several requests
   *  that all see an expired token start separate refreshes, and the second
   *  `this.tok` assignment and `save()` can overwrite the first. */
  private refresh(): Promise<void> {
    if (!this.refreshPromise) {
      this.refreshPromise = this.doRefresh().finally(() => {
        this.refreshPromise = null
      })
    }
    return this.refreshPromise
  }

  private async doRefresh() {
    const rt = this.tok.refresh_token
    if (!rt) throw new Error('no refresh_token; re-authorisation needed')
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rt
    })
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': UA,
      Accept: '*/*'
    }
    if (this.tok.client_id && this.tok.client_secret) {
      const b = Buffer.from(
        `${this.tok.client_id}:${this.tok.client_secret}`
      ).toString('base64')
      headers.Authorization = 'Basic ' + b
    }
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers,
      body: body.toString(),
      signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)
    })
    if (!res.ok) {
      const detail = await readBoundedResponseText(res)
      throw new Error(`token refresh failed: ${res.status} ${errorDetail(detail)}`)
    }
    const fresh = await readBoundedResponseJson(res)
    if (!fresh || typeof fresh !== 'object') throw new Error('token refresh answered with no body')
    const tok = fresh as Token
    const merged: Token = { ...this.tok, ...tok }
    merged._expires_at = expiryFromNow(tok)
    if (!tokenFieldsAllowed(merged)) throw new Error('token refresh answered with an invalid credential field')
    // Refuse before touching the in-memory token: an answer the read side
    // will not accept is a failed refresh, not a credential to serve requests
    // with until the next restart.
    if (!tokenTextAllowed(merged)) throw new Error('token refresh answered with an oversized body')
    this.tok = merged
    await this.save()
  }

  /** One freshness check and one header shape for every authenticated call,
   *  including the two that carry raw bytes instead of JSON. */
  private async ensureFresh(): Promise<void> {
    if ((this.tok._expires_at ?? 0) < Date.now() / 1000) await this.refresh()
  }

  private authHeaders(): Record<string, string> {
    return {
      Authorization: 'Bearer ' + this.tok.access_token,
      'User-Agent': UA,
      Accept: '*/*'
    }
  }

  /** Send once, and once more after a refresh if the token was rejected.
   *
   *  The JSON, download and upload paths each used to hand-roll this retry;
   *  the two raw-byte ones never went through request() at all and so could
   *  drift in both their error format and their retry behaviour.
   *
   *  `send()` adds the whole-call ceiling; `sendOnce()` keeps the per-attempt
   *  signals that the 401 retry needs. Promise.race attaches a handler to the
   *  losing branch, so a late answer cannot become an unhandled rejection. */
  private send(
    url: string,
    build: (headers: Record<string, string>) => RequestInit,
    timeoutMs = CLOUD_REQUEST_TIMEOUT_MS
  ): Promise<Response> {
    const ceiling = wholeRequestCeiling(timeoutMs)
    return raceWithTimeout(
      this.sendOnce(url, build, timeoutMs),
      ceiling,
      // The ASCII marker lets the shared classifier say "check the
      // connection" instead of the neutral "try again later" line.
      () => new Error(`cloud request did not answer within ${ceiling} ms (timeout)`)
    )
  }

  private async sendOnce(
    url: string,
    build: (headers: Record<string, string>) => RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    await this.ensureFresh()
    // A connection that never answers is the one failure that leaves the sync
    // button busy forever and says nothing. Each attempt gets its own clock:
    // the retry after a 401 is a new request, not an extension of the old one.
    const once = (headers: Record<string, string>) =>
      fetch(url, { ...build(headers), signal: AbortSignal.timeout(timeoutMs) })
    let res = await once(this.authHeaders())
    if (res.status === 401) {
      await this.refresh()
      res = await once(this.authHeaders())
    }
    return res
  }

  /** A bearer token for callers that talk to Mendeley without going through
   *  `request`, which is what the catalogue lookup in lookup.ts does.  GET
   *  /catalog answers 401 "No auth header" anonymously, so it cannot be used
   *  without this. */
  async bearer(): Promise<string> {
    await this.ensureFresh()
    return this.tok.access_token
  }

  async request<T = unknown>(
    method: string,
    p: string,
    opts: {
      params?: Record<string, string>
      body?: unknown
      contentType?: string
    } = {}
  ): Promise<T> {
    let url = BASE + p
    if (opts.params) {
      url += '?' + new URLSearchParams(opts.params).toString()
    }
    const res = await this.send(url, (headers) => {
      const h = { ...headers }
      let payload: string | undefined
      if (opts.body !== undefined) {
        h['Content-Type'] = opts.contentType ?? CT_DOC
        payload = JSON.stringify(opts.body)
      }
      return { method, headers: h, body: payload }
    })
    if (!res.ok) {
      const txt = await readBoundedResponseText(res).catch(() => null)
      throw new Error(`${method} ${p} -> ${res.status} ${errorDetail(txt)}`)
    }
    if (res.status === 204) return undefined as T
    // An over-large answer must be a named failure, not `undefined`: a page
    // that reads as "no rows" would end the paged walk and write a library
    // built from a prefix of the catalogue.
    const txt = await readBoundedResponseText(res)
    if (txt === null) throw new Error(`${method} ${p} -> response exceeded ${MAX_CLOUD_RESPONSE_BYTES} bytes`)
    // `readBoundedResponseJson` answers null for a bounded but unparseable
    // body, while this JSON client must *reject*: returning undefined would
    // end a paged walk and write a library built from a prefix. A 200 with
    // an HTML error page or a stream cut mid-object used to escape as a raw
    // SyntaxError, whose text goes to the reader's failure line with no
    // channel or endpoint in it. Name the failure instead, keeping the
    // "no partial answer" contract of the two ceilings above.
    try {
      return (txt.trim() ? JSON.parse(txt) : undefined) as T
    } catch {
      throw new Error(`${method} ${p} -> invalid JSON response`)
    }
  }

  /** Full or incremental pull.  `view=all` is mandatory: the default view
   *  omits citation_key, file_attached and folder_uuids.  `since` is an
   *  ISO timestamp and really does filter — verified against the live API,
   *  where "now" returns nothing and "an hour ago" returns the one document
   *  touched in that window. */
  async allDocuments(onPage?: (n: number) => void, since?: string): Promise<Doc[]> {
    const base: Record<string, string> = { limit: '100', view: 'all' }
    if (since) base.modified_since = since
    return collectPaged<Doc>(
      (marker) =>
        this.request<Doc[]>('GET', '/documents', {
          params: marker ? { ...base, marker } : base
        }),
      100,
      200,
      onPage
    )
  }

  async allFolders(): Promise<Folder[]> {
    return collectPaged<Folder>(
      (marker) =>
        this.request<Folder[]>('GET', '/folders', {
          params: marker ? { limit: '200', marker } : { limit: '200' }
        }),
      200,
      20
    )
  }

  /** Document ids that actually carry a file.  file_attached lies often
   *  enough to be worth cross-checking against this. The paging rule lives in
   *  shared/filePages.ts: the marker is the file id, and a duplicate page ends
   *  the walk instead of being requested two hundred times. */
  async fileDocumentIds(): Promise<Set<string>> {
    return collectFileDocumentIds((marker) =>
      this.request<FilePageRow[]>('GET', '/files', {
        params: marker ? { limit: '200', marker } : { limit: '200' }
      })
    )
  }

  /** Metadata of the file attached to a document, or null when there is none. */
  async fileMeta(documentId: string): Promise<FileMeta | null> {
    const r = await this.request<FileMeta[]>('GET', '/files', {
      params: { document_id: documentId, limit: '1' }
    })
    // `file_name` becomes the local PDF name and reaches `pdfNameFor`, which
    // only truncates *after* three regex passes over the whole string; `id`
    // is concatenated into `/files/{id}` by downloadFile. Every sibling
    // answer in this client already asks its own door (fileHash, downloadFile,
    // createDocumentFromFile). A row outside the same cloud answer shape is
    // not an attachment this channel can act on, so answer null rather than
    // letting the oversized text reach the rename pass and the path.
    const row = r?.[0] ?? null
    return isCloudAnswerAllowed(row) ? (row as FileMeta) : null
  }

  /**
   * GET /files/{id} answers 303 to a presigned S3 URL rather than returning
   * the bytes, so it cannot go through `request`, which would try to parse
   * the PDF as JSON.
   */
  async downloadFile(fileId: string): Promise<Buffer> {
    // The id here is not an IPC argument: it came back from GET /files and is
    // concatenated into `/files/{id}` below. The IPC door already checks the
    // document id, but a server answer with ?, # or ../ in its own `id` would
    // otherwise address a different endpoint without crossing that door.
    if (!isCloudIdAllowed(fileId)) throw new Error(CLOUD_INPUT_REFUSED)
    // `send()` puts a ceiling on the first fetch only. The 303's signed-URL
    // fetch used to start a fresh, equally long clock of its own, so the two
    // halves plus the bounded body read could take nearly twice the budget
    // the renderer allows this channel. One ceiling for the whole download,
    // with the per-attempt signals kept for the individual transfers.
    const ceiling = wholeRequestCeiling(CLOUD_DOWNLOAD_TIMEOUT_MS)
    return raceWithTimeout(
      this.downloadFileWithinCeiling(fileId),
      ceiling,
      () => new Error(`cloud request did not answer within ${ceiling} ms (timeout)`)
    )
  }

  /** Both transfers and the response read of one signed download. */
  private async downloadFileWithinCeiling(fileId: string): Promise<Buffer> {
    let res = await this.send(
      `${BASE}/files/${fileId}`,
      (headers) => ({ headers, redirect: 'manual' }),
      CLOUD_DOWNLOAD_TIMEOUT_MS
    )
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error(`download ${fileId}: ${res.status} without location`)
      // A 303 is the only place a server-chosen URL enters this client. The
      // signed URL is self-contained, so no auth header goes with it, but it
      // still needs its own clock and its own scheme check.
      if (!isAllowedCloudRedirect(loc)) {
        throw new Error(`download ${fileId}: ${res.status} with an unsafe location`)
      }
      res = await fetch(loc, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(CLOUD_DOWNLOAD_TIMEOUT_MS)
      })
    }
    if (!res.ok) throw new Error(`download ${fileId} -> ${res.status}`)
    const bytes = await readBoundedResponseBytes(res, MAX_CLOUD_DOWNLOAD_BYTES)
    if (!bytes) throw new Error(`download ${fileId} -> exceeded ${MAX_CLOUD_DOWNLOAD_BYTES} bytes`)
    return Buffer.from(bytes)
  }

  async createDocument(body: Record<string, unknown>): Promise<Doc> {
    return this.request<Doc>('POST', '/documents', {
      body,
      contentType: CT_DOC
    })
  }

  /**
   * Create a document straight from a file.  This is not JSON: the PDF goes
   * in as the raw body with two headers, and the server creates the record
   * *and* attaches the file in one request.  It only ever takes the title
   * from the file name, so anything else has to be patched afterwards.
   */
  async createDocumentFromFile(fileName: string, data: Buffer): Promise<Doc> {
    const res = await this.send(`${BASE}/documents`, (headers) => ({
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/pdf',
        // the server parses the file name out of this header
        'Content-Disposition': `attachment; filename="${fileName.replace(/["\r\n]/g, '')}"`
      },
      body: data
    }), CLOUD_DOWNLOAD_TIMEOUT_MS)
    if (!res.ok) {
      const detail = await readBoundedResponseText(res)
      throw new Error(`create from file -> ${res.status} ${errorDetail(detail)}`)
    }
    const answer = await readBoundedResponseJson(res)
    if (!answer || typeof answer !== 'object') throw new Error('create from file answered with no body')
    return answer as Doc
  }

  async patchDocument(id: string, body: Record<string, unknown>): Promise<Doc> {
    // Same shape door for the id returned by `createDocumentFromFile`: the
    // import handler feeds it straight into this path segment, and a later
    // `draft.addDoc(doc)` would otherwise persist an id-less cloud row.
    if (!isCloudIdAllowed(id)) throw new Error(CLOUD_INPUT_REFUSED)
    return this.request<Doc>('PATCH', '/documents/' + id, {
      body,
      contentType: CT_DOC
    })
  }

  async createFolder(name: string, parentId?: string): Promise<Folder> {
    const body: Record<string, string> = { name }
    if (parentId) body.parent_id = parentId
    return this.request<Folder>('POST', '/folders', {
      body,
      contentType: CT_FOLDER
    })
  }

  /** Annotations for one document.  Highlight positions are absolute PDF
   *  points, not the normalised 0..1 rects we keep locally. */
  async listAnnotations(documentId: string): Promise<CloudAnnotation[]> {
    const base: Record<string, string> = { document_id: documentId, limit: '200' }
    return collectPaged<CloudAnnotation>(
      (marker) =>
        this.request<CloudAnnotation[]>('GET', '/annotations', {
          params: marker ? { ...base, marker } : base
        }),
      200,
      50
    ).then((rows) =>
      // `collectPaged` already refuses rows outside the cloud answer shape,
      // but an id inside that shape can still be 256 KiB long or carry `/`,
      // `?` and `#`. `mergeCloudAnnotations` and `annotations:pull` turn it
      // into a local `remoteId`, and `annotations:deleteRemote` refuses such
      // a value at `isCloudIdAllowed`. Drop the unusable row at the producer
      // so both consumers and the delete channel read one id domain.
      rows.filter((r) => isCloudIdAllowed(r?.id))
    )
  }

  /**
   * The live API is picky here, and getting it wrong silently downgrades the
   * annotation instead of failing:
   *   - no filehash  -> becomes a plain note and **positions are dropped**
   *   - filehash + positions + text -> sticky_note
   *   - filehash + positions, no text -> highlight
   * so a highlight must be sent without `text`.
   */
  async createAnnotation(body: {
    document_id: string
    filehash: string
    type: 'highlight' | 'sticky_note'
    positions: { top_left: { x: number; y: number }; bottom_right: { x: number; y: number }; page: number }[]
    text?: string
    privacy_level?: string
  }): Promise<CloudAnnotation> {
    return this.request<CloudAnnotation>('POST', '/annotations', {
      body: { privacy_level: 'private', ...body },
      contentType: CT_ANNOTATION
    })
  }

  async deleteAnnotation(id: string): Promise<void> {
    await this.request('DELETE', '/annotations/' + id, { contentType: CT_ANNOTATION })
  }

  /** filehash of a document's attached file; highlights cannot be created
   *  without it.  It is the SHA-1 of the PDF bytes, so a local copy can stand
   *  in if the API ever stops returning it. */
  async fileHash(documentId: string): Promise<string | null> {
    const files = await this.request<{ filehash?: string }[]>('GET', '/files', {
      params: { document_id: documentId, limit: '10' }
    })
    // The answer crosses IPC (`annotations:fileHash`) and is copied into
    // every POST /annotations body by the startup sync. The push door
    // already refuses a filehash above MAX_FILE_HASH_LENGTH, so accepting a
    // longer one here only built requests that could never have come from
    // the renderer. Absent stays null, exactly as before. The row is an
    // answer like the one `fileMeta` asks `isCloudAnswerAllowed` about;
    // without that shape door a bounded response can still hand back extra
    // nested keys that get stringified into every annotation request.
    if (!isCloudAnswerAllowed(files?.[0] ?? null)) return null
    const hash = files?.[0]?.filehash ?? null
    return isFileHashAllowed(hash) ? hash : null
  }

  /** Move to trash.  Mendeley has no hard delete for documents. */
  async trashDocument(id: string): Promise<void> {
    await this.request('POST', `/documents/${id}/trash`)
  }

  async listTrash(): Promise<Doc[]> {
    const base: Record<string, string> = { limit: '100', view: 'all' }
    return collectPaged<Doc>(
      (marker) =>
        this.request<Doc[]>('GET', '/trash', {
          params: marker ? { ...base, marker } : base
        }),
      100,
      100
    )
  }

  /** Restore from trash.  Undocumented but stable, and the web client uses it. */
  /** Permanent delete.  DELETE /documents/{id} 404s for a trashed document;
   *  /trash/{id} is the only thing that actually removes it. */
  async purgeDocument(id: string): Promise<void> {
    await this.request('DELETE', '/trash/' + id)
  }

  async restoreDocument(id: string): Promise<Doc> {
    return this.request<Doc>('POST', `/trash/${id}/restore`)
  }

  /** Rename, or move by passing a new parent_id (null moves it to the root). */
  async patchFolder(id: string, body: { name?: string; parent_id?: string | null }): Promise<Folder> {
    return this.request<Folder>('PATCH', '/folders/' + id, {
      body,
      contentType: CT_FOLDER
    })
  }

  async deleteFolder(id: string): Promise<void> {
    await this.request('DELETE', '/folders/' + id)
  }

  async addToFolder(folderId: string, docId: string): Promise<void> {
    await this.request('POST', `/folders/${folderId}/documents`, {
      body: { id: docId }
    })
  }

  async removeFromFolder(folderId: string, docId: string): Promise<void> {
    await this.request('DELETE', `/folders/${folderId}/documents/${docId}`)
  }
}

/** The one authoritative destination for credentials.
 *
 *  findToken, saveToken and importTokenFrom used to disagree about it: with
 *  MENDELEY_TOKEN_PATH set, a fresh authorization was written to the override
 *  while the next launch still returned the older userData token first, so
 *  the new token never took effect and nothing said why.  The override is now
 *  both the first place looked and the only place written. */
function tokenDest(): string {
  return process.env.MENDELEY_TOKEN_PATH ||
    path.join(app.getPath('userData'), 'token.json')
}

/** Look for an existing token in the obvious places, so the app can reuse the
 *  credentials the CLI scripts already produced instead of asking the user to
 *  authorise again. */
export function findToken(): { path: string; tok: Token } | null {
  const candidates = [
    tokenDest(),
    path.join(app.getPath('userData'), 'token.json'),
    path.join(app.getPath('userData'), 'mendeley-token.json')
  ]
  // the override and the default can be the same path; only read it once
  for (const c of new Set(candidates)) {
    try {
      if (fs.existsSync(c)) {
        // These candidates include paths derived from a Desktop install and
        // an environment override, so the file is not always one we wrote.
        // A token is a few hundred bytes; refuse to parse a huge impostor.
        if (fs.statSync(c).size > MAX_TOKEN_BYTES) continue
        const tok = JSON.parse(fs.readFileSync(c, 'utf-8')) as Token
        if (tok.access_token && tokenFieldsAllowed(tok)) return { path: c, tok }
      }
    } catch {
      /* ignore unreadable candidates */
    }
  }
  return null
}

/**
 * Swap an authorization code for a token.
 *
 * This lives here rather than in auth.ts because the Cloudflare rule is the
 * same one every request in this file obeys: /oauth/token answers 1010 to
 * anything without a browser User-Agent, so the header cannot be an
 * afterthought in one of the two places that call it.
 */
export async function exchangeCode(
  code: string,
  clientId: string,
  clientSecret: string,
  redirectUri: string
): Promise<Token> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization:
        'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
      'User-Agent': UA,
      Accept: '*/*'
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri
    }).toString(),
    signal: AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)
  })
  const text = await readBoundedResponseText(res)
  if (!res.ok) {
    throw new Error(`换 token 失败：${res.status} ${errorDetail(text)}`)
  }
  if (text === null) throw new Error('换 token 失败：响应过大')
  const tok = JSON.parse(text) as Token
  if (!tokenFieldsAllowed(tok)) throw new Error('token answer exceeded its credential ceiling')
  // kept next to the token because refreshing needs them: a client_secret
  // that was never written down is a re-authorisation a year later
  tok.client_id = clientId
  tok.client_secret = clientSecret
  return tok
}

/** Credentials stay a plain write rather than the shared tmp+rename helper on
 *  purpose: renaming replaces the inode and would discard the file permissions
 *  and the plaintext temp file that this path is deliberately careful about. */
function writeToken(dest: string, tok: Token): void {
  tok._expires_at = expiryFromNow(tok)
  // Same answer ceiling as the refresh door. Creating the directory first
  // and then refusing would leave an empty credential folder behind.
  if (!tokenFieldsAllowed(tok)) throw new Error('token answer exceeded its credential ceiling')
  if (!tokenTextAllowed(tok)) throw new Error('token answer exceeded its file ceiling')
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, JSON.stringify(tok, null, 2), 'utf-8')
}

/** Write a token where the app will look for it on the next launch. */
export function saveToken(tok: Token): string {
  const dest = tokenDest()
  writeToken(dest, tok)
  return dest
}

export function importTokenFrom(src: string): { path: string; tok: Token } {
  if (fs.statSync(src).size > MAX_TOKEN_BYTES) throw new Error('token file is too large')
  const tok = JSON.parse(fs.readFileSync(src, 'utf-8')) as Token
  // `null`, `[]` and `"oops"` are all legal JSON but not a token. The IPC
  // handler wraps this in a friendly error answer, so asking for the field
  // first turned a hand-edited file into "Cannot read properties of null"
  // instead of the named 'token file has no access_token'.
  if (!tok || typeof tok !== 'object' || Array.isArray(tok)) {
    throw new Error('token file has no access_token')
  }
  if (!tok.access_token) throw new Error('token file has no access_token')
  if (!tokenFieldsAllowed(tok)) throw new Error('token file has an invalid credential field')
  const dest = tokenDest()
  writeToken(dest, tok)
  return { path: dest, tok }
}
