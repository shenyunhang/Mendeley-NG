import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Doc, Folder, MetaCandidate } from '../../shared/types'
import { shortDate } from '../../shared/shortDate'
import {
  createDocumentScope,
  valueForDocument,
  type ForDocument
} from '../lib/documentScope'
import { byName } from '../lib/tree'
import { DOC_TYPES, DOC_TYPE_LABELS } from '../lib/doctypes'
import { documentSourceLinks } from '../lib/documentSourceLinks'
import { allDocumentFields, documentFieldsToPatch } from '../lib/allDocumentFields'

interface Props {
  doc: Doc
  folders: Folder[]
  onSaved: (d: Doc) => void
  onToggleFolder: (folderId: string, has: boolean) => void
  onTrash?: () => void
  /** Reported after a note is written, so whoever is searching inside notes
   *  can keep its copy in step. */
  onNoteSaved?: (docId: string, text: string) => void
}

const AUTHOR_SEP = '; '

function authorsToText(d: Doc): string {
  return (d.authors ?? [])
    .map((a) => [a.last_name, a.first_name].filter(Boolean).join(', '))
    .filter(Boolean)
    .join(AUTHOR_SEP)
}

function doiOf(d: Doc): string {
  return d.identifiers?.doi ?? d.doi ?? ''
}

function textToAuthors(s: string): { first_name?: string; last_name?: string }[] {
  return s
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      if (p.includes(',')) {
        const [last, first] = p.split(',').map((x) => x.trim())
        return { last_name: last, first_name: first }
      }
      const parts = p.split(/\s+/)
      return {
        last_name: parts[parts.length - 1],
        first_name: parts.slice(0, -1).join(' ')
      }
    })
}

/** The whole subtree is memoised: a keystroke in the library search box
 *  changes neither the selected paper nor its folders, and this pane draws
 *  every cached field as a controlled input. Rebuilding it on every key was
 *  the difference between a 20ms and a 65ms keystroke with the pane open. */
export default memo(function DetailsPanel({
  doc,
  folders,
  onSaved,
  onToggleFolder,
  onTrash,
  onNoteSaved
}: Props) {
  const [form, setForm] = useState({
    title: '',
    authors: '',
    year: '',
    source: '',
    citation_key: '',
    doi: '',
    abstract: '',
    type: '',
    volume: '',
    issue: '',
    pages: '',
    publisher: '',
    url: '',
    keywords: ''
  })
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  // The full record is open by default; a reader can fold it away to get the
  // editable form back to its full height.
  const [fieldsOpen, setFieldsOpen] = useState(true)
  // Edits to the full record, keyed by the field name shown in each row.
  const [fieldEdits, setFieldEdits] = useState<Record<string, string>>({})
  // A candidate list carries the id of the paper that was looked up, so a
  // list that somehow outlives its paper cannot even be drawn (155 / 174).
  const [cands, setCands] = useState<ForDocument<MetaCandidate[]> | null>(null)
  const [looking, setLooking] = useState(false)
  const [tags, setTags] = useState('')
  const [note, setNote] = useState('')
  const noteDirty = useRef(false)

  /**
   * Switched during render, on purpose. Anything awaiting an IPC in this
   * panel asks `isCurrent` before it writes; if the switch happened only in
   * an effect, the other effects in that same commit would still see the
   * previous paper (155), and a lookup started under paper A could answer
   * onto paper B's panel and be patched with B's id.
   */
  const scope = useRef(createDocumentScope(doc.id))
  scope.current.switchTo(doc.id)
  // One epoch for this render: every async action below carries it across its
  // awaits, so a quick A -> B -> A switch cannot land an old answer on A.
  const at = scope.current.epoch()

  const visibleCands = cands ? (valueForDocument(cands, doc.id) ?? []) : []
  const candOwnerId = cands?.docId ?? doc.id

  useEffect(() => {
    setForm({
      title: doc.title ?? '',
      authors: authorsToText(doc),
      year: doc.year != null ? String(doc.year) : '',
      source: doc.source ?? '',
      citation_key: doc.citation_key ?? '',
      doi: doiOf(doc),
      abstract: doc.abstract ?? '',
      // a type the API's vocabulary does not contain would come back from a
      // select as if it were the first entry, which is a different type than
      // the paper has; it is left blank instead, and blank is a choice the
      // reader can make on purpose
      type: DOC_TYPES.includes((doc.type ?? '') as (typeof DOC_TYPES)[number])
        ? (doc.type as string)
        : '',
      volume: doc.volume ?? '',
      issue: doc.issue ?? '',
      pages: doc.pages ?? '',
      publisher: doc.publisher ?? '',
      url: doc.url ?? '',
      keywords: (doc.keywords ?? []).join(', ')
    })
    setMsg(null)
    setFieldEdits({})
    setCands(null)
    setLooking(false)
    setSaving(false)
    noteDirty.current = false
    setTags((doc.tags ?? []).join(', '))
    setNote('')
    window.api
      .loadNotes()
      .then((n) => {
        // `doc.id` here is the id that started this read. The old comment
        // said the doc may have changed while the notes were in flight and
        // then checked with that same old id, which proved nothing.
        if (!scope.current.isCurrent(doc.id, at)) return
        if (n && typeof n[doc.id] === 'string' && !noteDirty.current) setNote(n[doc.id])
      })
      .catch((e) => console.warn('[notes] load failed', String(e)))
  }, [doc.id])

  // The whole cached record, including fields the editable form never drew.
  // Expanding it walks every key of the saved document, so it belongs to the
  // document rather than to a render of this pane.
  const allFields = useMemo(() => allDocumentFields(doc), [doc])
  // Only rows that really changed, and only rows this block owns. Typing a
  // value back to its original text must not light up the save button.
  const { dirtyFieldEdits, fieldDirty, editableCount } = useMemo(() => {
    const dirtyFieldEdits: Record<string, string> = {}
    for (const [name, next] of Object.entries(fieldEdits)) {
      const f = allFields.find((x) => x.name === name)
      if (!f || !f.editable) continue
      const initial = f.raw == null || f.raw === '' ? '' : f.value
      if (next !== initial) dirtyFieldEdits[name] = next
    }
    return {
      dirtyFieldEdits,
      fieldDirty: Object.keys(dirtyFieldEdits).length > 0,
      editableCount: allFields.filter((f) => f.editable).length
    }
  }, [allFields, fieldEdits])

  const dirty = useMemo(
    () =>
      form.title !== (doc.title ?? '') ||
      form.authors !== authorsToText(doc) ||
      form.year !== (doc.year != null ? String(doc.year) : '') ||
      form.source !== (doc.source ?? '') ||
      form.citation_key !== (doc.citation_key ?? '') ||
      form.doi !== doiOf(doc) ||
      form.abstract !== (doc.abstract ?? '') ||
      form.volume !== (doc.volume ?? '') ||
      form.issue !== (doc.issue ?? '') ||
      form.pages !== (doc.pages ?? '') ||
      form.publisher !== (doc.publisher ?? '') ||
      form.url !== (doc.url ?? '') ||
      form.keywords !== (doc.keywords ?? []).join(', ') ||
      fieldDirty,
    [form, doc, fieldDirty]
  )

  const save = async () => {
    const id = doc.id
    setSaving(true)
    setMsg(null)
    const body: Record<string, unknown> = {
      title: form.title,
      authors: textToAuthors(form.authors),
      source: form.source,
      citation_key: form.citation_key
    }
    const y = parseInt(form.year, 10)
    body.year = Number.isFinite(y) ? y : null
    // doi only survives under identifiers; the top-level field is swallowed
    if (form.doi.trim()) {
      body.identifiers = { ...(doc.identifiers ?? {}), doi: form.doi.trim() }
    }
    if (form.abstract.trim()) body.abstract = form.abstract.trim()
    // the rest of the citation: what a reference list actually prints.  Volume
    // and pages are what a reader comes back to the panel for, and having to
    // open the PDF to find them is the whole reason a details panel exists.
    body.volume = form.volume
    body.issue = form.issue
    body.pages = form.pages
    body.publisher = form.publisher
    body.url = form.url
    body.keywords = form.keywords
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const fieldPatch = documentFieldsToPatch(dirtyFieldEdits, allFields, doc)
    Object.assign(body, fieldPatch)
    // The form owns identifiers.doi; editing another identifier below must
    // not overwrite the DOI the reader just typed above.
    if (form.doi.trim() && fieldPatch.identifiers) {
      body.identifiers = {
        ...(fieldPatch.identifiers as Record<string, unknown>),
        doi: form.doi.trim()
      }
    }
    try {
      const updated = await window.api.patchDoc(id, body)
      if (!scope.current.isCurrent(id, at)) return
      onSaved({ ...doc, ...updated })
      setFieldEdits({})
      setMsg('已保存到云端')
    } catch (e) {
      if (!scope.current.isCurrent(id, at)) return
      setMsg('保存失败：' + String(e))
    } finally {
      if (scope.current.isCurrent(id, at)) setSaving(false)
    }
  }

  /** Notes are per document and local, so the whole map is rewritten rather
   *  than patched.  A stray blur with no changes must not touch the file. */
  const saveNote = async () => {
    if (!noteDirty.current) return
    const id = doc.id
    noteDirty.current = false
    try {
      const all = await window.api.loadNotes()
      if (!scope.current.isCurrent(id, at)) return
      const text = note.trim()
      if (text) all[id] = text
      else delete all[id]
      await window.api.saveNotes(all)
      // the list keeps its own copy of the notes so it can search inside
      // them; it has no way of knowing this happened otherwise
      onNoteSaved?.(id, text)
    } catch {
      if (scope.current.isCurrent(id, at)) setMsg('笔记保存失败')
    }
  }

  /** Flags are patched on the spot: nobody wants to press save to set a star.
   *  The response is trusted over the local guess because Mendeley normalises
   *  tags, and an emptied list comes back absent rather than as []. */
  const setFlags = async (patch: Partial<Doc>) => {
    const id = doc.id
    setMsg(null)
    try {
      const updated = await window.api.patchDoc(id, patch)
      if (!scope.current.isCurrent(id, at)) return
      onSaved({ ...doc, ...updated })
    } catch (e) {
      if (scope.current.isCurrent(id, at)) setMsg('保存失败：' + String(e))
    }
  }

  const saveTags = () => {
    const list = tags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (list.join('|') === (doc.tags ?? []).join('|')) return
    return setFlags({ tags: list })
  }

  const owned = useMemo(() => new Set(doc.folder_uuids ?? []), [doc])
  // Derived from the saved record, not from `form`: an address being typed
  // into the editable link box is not a source until it has been saved.
  const sourceLinks = useMemo(() => documentSourceLinks(doc), [doc])
  const findMeta = async () => {
    const id = doc.id
    setLooking(true)
    setMsg(null)
    try {
      const list = await window.api.lookupMeta(id)
      if (!scope.current.isCurrent(id, at)) return
      // The answer carries the id of the paper it was looked up for, so a
      // list that outlives its paper can neither be drawn nor applied.
      setCands({ docId: id, value: list })
      if (!list.length) setMsg('没找到可信的匹配（阈值 0.90，宁缺勿错）')
    } catch (e) {
      if (!scope.current.isCurrent(id, at)) return
      setMsg('查询失败：' + String(e))
    } finally {
      if (scope.current.isCurrent(id, at)) setLooking(false)
    }
  }

  const applyCandidate = async (c: MetaCandidate, ownerId: string) => {
    if (!scope.current.isCurrent(ownerId, at)) return
    setSaving(true)
    try {
      const updated = await window.api.patchDoc(ownerId, c.patch)
      if (!scope.current.isCurrent(ownerId, at)) return
      onSaved({ ...doc, ...updated })
      setCands(null)
      setMsg('已按 ' + c.from + ' 补全')
    } catch (e) {
      if (scope.current.isCurrent(ownerId, at)) setMsg('写入失败：' + String(e))
    } finally {
      if (scope.current.isCurrent(ownerId, at)) setSaving(false)
    }
  }

  return (
    <>
      {visibleCands.length > 0 && (
        <div className="cand-box">
          <div className="cand-head">
            <span>候选元数据 · 点一条写回云端</span>
            <span style={{ flex: 1 }} />
            <button style={{ padding: '2px 6px', fontSize: '0.733rem' }} onClick={() => setCands(null)}>
              收起
            </button>
          </div>
          {visibleCands.map((c, i) => (
            <div key={i} className="cand-row" onClick={() => applyCandidate(c, candOwnerId)}>
              <span className="t" title={c.title}>
                {c.title}
              </span>
              <span className="n">
                {c.patch.year ?? '—'}
                {c.patch.source ? ` · ${c.patch.source}` : ''}
              </span>
              <span className="badge">{c.from}</span>
              <span className="badge">{c.score.toFixed(2)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="details">
        <div className="field">
          <label>标题</label>
          <input
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </div>
        <div className="field">
          <label>作者（姓, 名，分号分隔）</label>
          <input
            value={form.authors}
            onChange={(e) => setForm({ ...form, authors: e.target.value })}
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <div className="field" style={{ flex: '0 0 90px' }}>
            <label>年份</label>
            <input
              value={form.year}
              onChange={(e) => setForm({ ...form, year: e.target.value })}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>发表处</label>
            <input
              value={form.source}
              onChange={(e) => setForm({ ...form, source: e.target.value })}
            />
          </div>
          {/* Read-only: `created` belongs to Mendeley, not to the editable
              metadata. The day is the same value the list column shows; the
              exact moment is one hover away. It is not part of `form`, so it
              cannot make the save button light up. */}
          <div className="field" style={{ flex: '0 0 108px' }}>
            <label>加入时间</label>
            <input
              value={shortDate(doc.created) || '未知'}
              readOnly
              title={doc.created ?? ''}
            />
          </div>
        </div>
        {/* The abstract sits here and not at the bottom of the panel, where
            it used to be behind the tags, the note and the two switches.
            Deciding whether to read a paper is what this panel is for, and
            the title alone is not enough to decide it on — least of all
            across fields, where the title's own words are the unfamiliar
            ones.  It is the last of the four things that say what the paper
            is, and deliberately not in the middle of them: the title, the
            authors, the year and the venue are one block, and a box the
            height of a paragraph dropped between the authors and the year
            would cut that block in half. */}
        <div className="field">
          <label>摘要</label>
          <textarea
            className="abs-box"
            value={form.abstract}
            placeholder="这篇还没有摘要"
            onChange={(e) => setForm({ ...form, abstract: e.target.value })}
          />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <div className="field" style={{ flex: 1 }}>
            <label>citation key</label>
            <input
              value={form.citation_key}
              onChange={(e) => setForm({ ...form, citation_key: e.target.value })}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>DOI</label>
            <input
              value={form.doi}
              onChange={(e) => setForm({ ...form, doi: e.target.value })}
            />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <div className="field" style={{ flex: 1 }}>
            <label>类型</label>
            {/* patched the moment it is picked: it is a choice from a fixed
                vocabulary, so there is nothing to type and nothing to confirm,
                and making the reader press 保存 for a dropdown would be
                ceremony.  The vocabulary is the API's, not ours — a value
                outside it is rejected outright, which is why this is a select
                and not a text box. */}
            <select
              value={form.type}
              onChange={(e) => {
                const t = e.target.value
                setForm({ ...form, type: t })
                if (t) void setFlags({ type: t })
              }}
            >
              <option value="">（未设）</option>
              {DOC_TYPES.map((t) => (
                <option key={t} value={t}>
                  {DOC_TYPE_LABELS[t] ?? t}
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ flex: '0 0 64px' }}>
            <label>卷</label>
            <input
              value={form.volume}
              onChange={(e) => setForm({ ...form, volume: e.target.value })}
            />
          </div>
          <div className="field" style={{ flex: '0 0 64px' }}>
            <label>期</label>
            <input
              value={form.issue}
              onChange={(e) => setForm({ ...form, issue: e.target.value })}
            />
          </div>
          <div className="field" style={{ flex: '0 0 84px' }}>
            <label>页码</label>
            <input
              value={form.pages}
              placeholder="1–12"
              onChange={(e) => setForm({ ...form, pages: e.target.value })}
            />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <div className="field" style={{ flex: 1 }}>
            <label>出版社 / 机构</label>
            <input
              value={form.publisher}
              onChange={(e) => setForm({ ...form, publisher: e.target.value })}
            />
          </div>
          <div className="field" style={{ flex: 1 }}>
            <label>关键词（逗号分隔）</label>
            <input
              value={form.keywords}
              onChange={(e) => setForm({ ...form, keywords: e.target.value })}
            />
          </div>
        </div>
        <div className="field">
          <label>链接</label>
          <input
            value={form.url}
            placeholder="https://…"
            onChange={(e) => setForm({ ...form, url: e.target.value })}
          />
          {/* Every source field is its own entry, including two fields that
              resolve to the same address; the label names the field. `websites`
              and the identifiers are not `url`, and they stay read-only here:
              showing a source must never turn an unsaved edit into a write to
              the cloud. */}
          <div className="source-links">
            {sourceLinks.length ? (
              sourceLinks.map((link, index) => (
                <a
                  key={`${link.origin}-${index}`}
                  className="source-link"
                  href={link.url}
                  title={link.url}
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.openExternal(link.url)
                  }}
                >
                  <span className="source-link-kind">{link.label}</span>
                  <span className="source-link-url">{link.url}</span>
                </a>
              ))
            ) : (
              <span className="source-links-empty">暂无来源链接</span>
            )}
          </div>
        </div>
        <div className="field">
          <label>标签（逗号分隔）</label>
          <input
            value={tags}
            placeholder="to-read, 综述…"
            onChange={(e) => setTags(e.target.value)}
            onBlur={saveTags}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                saveTags()
              }
            }}
          />
        </div>
        <div className="field">
          <label>笔记（只存在本地，Mendeley 没有 /notes 接口，不会同步）</label>
          <textarea
            className="note-box"
            value={note}
            placeholder="这篇讲了什么、要不要读、和哪篇相关…"
            onChange={(e) => {
              noteDirty.current = true
              setNote(e.target.value)
            }}
            onBlur={saveNote}
          />
        </div>
        <div className="flag-row">
          <label>
            <input
              type="checkbox"
              checked={!!doc.starred}
              onChange={(e) => setFlags({ starred: e.target.checked })}
            />
            星标
          </label>
          <label>
            <input
              type="checkbox"
              checked={doc.read !== false}
              onChange={(e) => setFlags({ read: e.target.checked })}
            />
            已读
          </label>
          <span style={{ color: 'var(--fg-dim)', fontSize: 11 }}>
            标签 / 星标 / 已读都存在云端，跟着账号走
          </span>
        </div>
        <div className="field">
          <label>文件夹归属（点击切换，会同步到云端）</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
            {folders
              .filter((f) => owned.has(f.id))
              .map((f) => (
                <button
                  key={f.id}
                  className="primary"
                  style={{ padding: '2px 8px', fontSize: 12 }}
                  onClick={() => onToggleFolder(f.id, true)}
                  title="点击移出"
                >
                  {f.name} ×
                </button>
              ))}
          </div>
          <select
            style={{ width: '100%', marginTop: 6 }}
            value=""
            onChange={(e) => {
              if (e.target.value) onToggleFolder(e.target.value, false)
            }}
          >
            <option value="">＋ 加入文件夹…</option>
            {folders
              .filter((f) => !owned.has(f.id))
              .sort(byName)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </div>

        <div style={{ fontSize: 11, color: 'var(--fg-dim)', marginTop: 10 }}>
          id {doc.id}
          {doc.localPdf ? (
            <>
              <br />
              本地 PDF：{doc.localPdf}
              <br />
              <button
                style={{ padding: '1px 5px', fontSize: 11, marginTop: 4 }}
                onClick={() => void window.api.revealPdf(doc.localPdf!)}
                title="在文件管理器里选中这个文件，方便改名或挪走"
              >
                在文件夹中显示
              </button>{' '}
              <button
                style={{ padding: '1px 5px', fontSize: 11, marginTop: 4 }}
                onClick={() => void window.api.openPdfExternally(doc.localPdf!)}
                title="用系统默认的 PDF 程序打开，例如 Edge 或 Acrobat"
              >
                用系统程序打开
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Outside `.details` on purpose: the full record stays on screen while
          the editable form scrolls above it. It is not a `.field`: the details
          smoke checks read that list as the editable form. */}
      <div className="all-fields">
        <div className="all-fields-head">
          <span>全部字段</span>
          <span
            className="all-fields-count"
            title="可编辑字段与上方表单一起保存；云端不接受的字段保存后会弹回原值"
          >
            {allFields.length} 项 · 可编辑 {editableCount} 项
          </span>
          <button
            className="all-fields-toggle"
            onClick={() => setFieldsOpen((v) => !v)}
            title={fieldsOpen ? '收起全部字段' : '展开全部字段'}
          >
            {fieldsOpen ? '收起' : '展开'}
          </button>
        </div>
        {fieldsOpen ? (
          <div className="all-fields-list">
            {allFields.map((f, i) => (
              <div className="all-fields-row" key={`${f.name}-${i}`}>
                <span className="all-fields-name" title={f.name}>
                  {f.name}
                </span>
                {f.editable ? (
                  <input
                    className="all-fields-input"
                    value={fieldEdits[f.name] ?? (f.raw == null || f.raw === '' ? '' : f.value)}
                    onChange={(e) =>
                      setFieldEdits({ ...fieldEdits, [f.name]: e.target.value })
                    }
                    title={f.name}
                  />
                ) : (
                  <span
                    className="all-fields-value"
                    title="由上方表单、专用控件或云端管理，不在这里编辑"
                  >
                    {f.value}
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="meta-actions">
        <button className="primary" onClick={save} disabled={!dirty || saving}>
          {saving ? '保存中…' : dirty ? '保存到云端' : '无改动'}
        </button>
        {msg && (
          <span style={{ fontSize: 12, color: msg.startsWith('已') ? 'var(--ok)' : 'var(--err)' }}>
            {msg}
          </span>
        )}
        <button onClick={findMeta} disabled={looking} title="查 Crossref 与 arXiv 补全">
          {looking ? '查询中…' : '补全元数据'}
        </button>
        <span style={{ flex: 1 }} />
        <button
          className="danger"
          onClick={async () => {
            await onTrash?.()
          }}
          title="移入回收站，可在回收站恢复"
        >
          移入回收站
        </button>
      </div>
    </>
  )
})
