import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import {
  detailsChanges, parseDetailsYear, reconcileDetailsDraft, type PendingDetailsSave
} from '../lib/detailsDraft'
import { patchedRow } from '../../shared/patchedRow'
import type { DocumentNotes } from '../lib/documentNotes'
import {
  CITATION_COUNT_SOURCES,
  type CitationCountEntry,
  type CitationCountSource,
  type CitationCountsForDocument,
  type Doc,
  type Folder,
  type MetaCandidate
} from '../../shared/types'
import { shortDate } from '../../shared/shortDate'
import { boundedSkipSampleName } from '../../shared/skipSample'
import {
  createDocumentScope,
  valueForDocument,
  type ForDocument
} from '../lib/documentScope'
import { byName } from '../lib/tree'
import { useI18n } from '../lib/i18nContext'
import type { Translator } from '../lib/i18n'
import { failureDetail, friendlyError } from '../lib/actionFailure'
import { raceWithTimeout } from '../lib/ipcTimeout'
import { IPC_CLOUD_ACTION_TIMEOUT_MS } from '../lib/timing'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import { copyReceiptAfter } from '../lib/copyReceipt'
import { notesStatusAnnouncement } from '../lib/notesStatusLine'
import CopyValueButton from './CopyValueButton'
import { DOC_TYPES } from '../lib/doctypes'
import { docTypeOptions } from '../lib/docTypeOptions'
import { parsePersonNames } from '../lib/splitPersonName'
import { sameList, splitList } from '../lib/listText'
import { candidateScoreLabel, candidateSourceLabel, candidateTitleText } from '../lib/candidateLabels'
import { documentSourceLinks, sourceLinkKind } from '../lib/documentSourceLinks'
import {
  allDocumentFields,
  documentFieldIndex,
  documentFieldsToPatch,
  fieldEditsAfterSave
} from '../lib/allDocumentFields'
import { detailsFormBaseline, detailsFormDirty } from '../lib/detailsForm'
import {
  candidateRowLabel,
  candidateRowMeta,
  fieldInitialValue,
  fieldRowTitle,
  fieldRowValue
} from '../lib/detailsRowFacts'
import { isActivationKey } from '../lib/keyboardScope'
import { MAX_CLOUD_BODY_STRING, MAX_NOTE_TEXT } from '../../shared/ipcInputCaps'
import { atInputCap, clipInputText, inputCapMessage } from '../lib/inputCeiling'
import {
  clipMetadataField,
  METADATA_CAP_HINT_ID,
  METADATA_FIELD_CAP,
  metadataFieldAtCap,
  metadataFieldsAtCap
} from '../lib/metadataFieldCap'
import { pressRefusal } from '../lib/busyRefusal'
import { createPressClaim } from '../lib/pressClaim'
import { shouldCommitOnEnter } from '../lib/compositionKey'

/** Service names, not translatable interface words. */
const CITATION_COUNT_SOURCE_LABEL: Record<CitationCountSource, string> = {
  crossref: 'Crossref',
  openalex: 'OpenAlex',
  'semantic-scholar': 'Semantic Scholar'
}

/** One hover sentence per source: the three answers are not the same
 *  measurement, so the tooltip says what each one actually counted. */
function citationCountTitle(
  source: CitationCountSource,
  answer: CitationCountEntry | undefined,
  t: Translator
): string {
  if (!answer) return t('点「查 Crossref 与 arXiv 补全」后会记录这篇的被引次数')
  const time = new Date(answer.fetchedAt).toLocaleString()
  switch (source) {
    case 'crossref':
      return t('Crossref 的被引次数，只统计已缴存参考文献的 Crossref 注册文献；读取于 {time}', { time })
    case 'openalex':
      return t('OpenAlex 的被引次数，按其引用图谱统计；读取于 {time}', { time })
    default:
      return t('Semantic Scholar 的被引次数，按其语料统计；读取于 {time}', { time })
  }
}

interface Props {
  doc: Doc
  /** From the local citation-counts table, never from the cloud row. */
  citationCounts?: CitationCountsForDocument
  folders: Folder[]
  onSaved: (d: Doc) => void
  onToggleFolder: (folderId: string, has: boolean) => Promise<void>
  onTrash?: () => void
  notes: DocumentNotes
  onLoadNotes: () => void
  /** The window's one visible error line, for the open/reveal commands that
   *  answer with { ok, error } instead of rejecting. */
  onErr?: (message: string) => void
}

/** The editable form is a copy of one document's fields, so building that
 *  copy has one owner. The reset effect and the "does the reader have unsaved
 *  edits" check must look at exactly the same values. The saved values come
 *  from the shared baseline rule, so the two cannot drift apart. */
function formFromDoc(doc: Doc) {
  return {
    ...detailsFormBaseline(doc),
    // a type the API's vocabulary does not contain would come back from a
    // select as if it were the first entry, which is a different type than
    // the paper has; it is left blank instead, and blank is a choice the
    // reader can make on purpose
    type: DOC_TYPES.includes((doc.type ?? '') as (typeof DOC_TYPES)[number])
      ? (doc.type as string)
      : ''
  }
}

type FormValues = ReturnType<typeof formFromDoc>

function sameForm(a: FormValues, b: FormValues): boolean {
  const keys = Object.keys(a) as (keyof FormValues)[]
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

function textToAuthors(s: string): { first_name?: string; last_name?: string }[] {
  // Importers and this form answer the comma-or-space question with the same
  // rule, so a suffix after a comma is not lost here and kept there.
  return parsePersonNames(s, ';')
}

/** The whole subtree is memoised: a keystroke in the library search box
 *  changes neither the selected paper nor its folders, and this pane draws
 *  every cached field as a controlled input. Rebuilding it on every key was
 *  the difference between a 20ms and a 65ms keystroke with the pane open. */
export default memo(function DetailsPanel({
  doc,
  citationCounts,
  folders,
  onSaved,
  onToggleFolder,
  onTrash,
  notes,
  onLoadNotes,
  onErr
}: Props) {
  const t = useI18n()
  /** Notes go to `notes:set` and the abstract to a cloud PATCH; both doors
   *  refuse text past MAX_NOTE_TEXT (MAX_CLOUD_BODY_STRING aliases it). The
   *  box has to know that number, or a long paste is refused on save with a
   *  generic "not saved" button and no reason. */
  const capMessage = useMemo(() => inputCapMessage(t, t('这段内容'), MAX_NOTE_TEXT), [t])
  const allFieldsCapMessage = useMemo(
    () => inputCapMessage(t, t('这段内容'), MAX_CLOUD_BODY_STRING),
    [t]
  )
  const [form, setForm] = useState(() => formFromDoc(doc))
  const pendingSave = useRef<(PendingDetailsSave & { latest: Doc }) | null>(null)
  const [saving, setSaving] = useState(false)
  /** One flag patch in flight. A controlled checkbox that does not move until
   *  the cloud answers invites a second press and two racing PATCHes. */
  const [flagsBusy, setFlagsBusy] = useState(false)
  /** One folder-membership patch in flight. A chip that does not move until
   *  the cloud answers invites a second press and two racing PATCHes, and a
   *  silent channel used to leave the panel looking like the click was lost. */
  const [folderBusy, setFolderBusy] = useState(false)
  /** The colour follows the outcome, not the first character of a sentence:
   *  guessing from a Chinese success prefix painted every English one red. */
  const [msg, setMsg] = useState<{ text: string; kind: 'ok' | 'err'; yearError?: boolean } | null>(null)
  /** The failure line is clipped to one row; the whole sentence has to reach
   *  the accessibility tree without that row growing past the action bar. */
  const noteId = useId()
  const fieldId = useId()
  // The full record is part of the pane's one scroll flow, not a fold. It
  // comes after the editable form, so opening the pane still starts at the
  // fields a reader can change, and 保存到云端 stays in the fixed action bar.
  // Edits to the full record, keyed by the field name shown in each row.
  const [fieldEdits, setFieldEdits] = useState<Record<string, string>>({})
  // A candidate list carries the id of the paper that was looked up, so a
  // list that somehow outlives its paper cannot even be drawn (155 / 174).
  const [cands, setCands] = useState<ForDocument<MetaCandidate[]> | null>(null)
  const [looking, setLooking] = useState(false)
  const [tags, setTags] = useState(() => (doc.tags ?? []).join(', '))
  const editField = (key: keyof FormValues, value: string) => {
    const pending = pendingSave.current
    if (pending && key !== 'type') {
      pendingSave.current = { ...pending, edits: { ...pending.edits, [key]: value } }
    }
    if (key === 'year' && msg?.yearError) setMsg(null)
    setForm((current) => ({ ...current, [key]: value }))
  }
  /** The whole form shares one ceiling and one explanation. The hint exists
   *  exactly when an input's `aria-describedby` names it. */
  const metadataAtCap = metadataFieldsAtCap(form, tags)
  /** One shape for the thirteen controlled metadata inputs: `maxLength`
   *  stops ordinary typing and pasting, the clip covers a restored or
   *  IME-composed value, and the description target names the single hint. */
  const cappedField = (key: keyof typeof form, value: string) => ({
    id: `${fieldId}-${key}`,
    maxLength: METADATA_FIELD_CAP,
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      editField(key, clipMetadataField(e.target.value).text),
    'aria-describedby': metadataFieldAtCap(value) ? METADATA_CAP_HINT_ID : undefined
  })
  /** Tags are patched on blur, so they keep their own state instead of
   *  joining `form`; the ceiling and the description target are the same. */
  const cappedTags = {
    maxLength: METADATA_FIELD_CAP,
    value: tags,
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      setTags(clipMetadataField(e.target.value).text),
    'aria-describedby': metadataFieldAtCap(tags) ? METADATA_CAP_HINT_ID : undefined
  }
  useSyncExternalStore(notes.subscribe, notes.editorRevision, notes.editorRevision)
  // 键盘切换、面板卸载不一定触发 blur；清理函数仍持有离开前的文献 ID。
  useEffect(() => () => { void notes.save(doc.id) }, [notes, doc.id])

  // 渲染时切换，避免同次提交的 effect 仍把甲的元数据响应显示在乙的面板。
  // 笔记与此不同：离开甲之后仍须保存到甲。
  const scope = useRef(createDocumentScope(doc.id))
  scope.current.switchTo(doc.id)
  // One epoch for this render: every async action below carries it across its
  // awaits, so a quick A -> B -> A switch cannot land an old answer on A.
  const at = scope.current.epoch()

  const visibleCands = cands ? (valueForDocument(cands, doc.id) ?? []) : []
  const candOwnerId = cands?.docId ?? doc.id

  // 记录生成草稿的基线，与用户在回包前继续输入的内容区分开。
  const formRef = useRef(form)
  formRef.current = form
  const fieldEditsRef = useRef(fieldEdits)
  fieldEditsRef.current = fieldEdits
  const formOwner = useRef<{ id: string; form: FormValues; tags: string } | null>(null)

  // Four cloud/network entrances in this pane read a `busy` state that React
  // commits after the press. Two presses in one frame therefore share the
  // same `false` and send two PATCHes (or two lookups) with the first
  // `finally` unlocking the button while the second is still out. A claim is
  // a ref, so it is won synchronously; `finally` releases the instance it
  // claimed, not the one currently in the ref.
  const saveClaim = useRef(createPressClaim())
  const flagsClaim = useRef(createPressClaim())
  const folderClaim = useRef(createPressClaim())
  const metaClaim = useRef(createPressClaim())

  useEffect(() => {
    const next = formFromDoc(doc)
    const nextTags = (doc.tags ?? []).join(', ')
    const owner = formOwner.current
    formOwner.current = { id: doc.id, form: next, tags: nextTags }
    if (owner?.id !== doc.id) setMsg(null)
    else {
      // 同篇刷新时保留在途写入门，独立更新标签与未改动的书目字段。
      setTags((current) => current === owner.tags ? nextTags : current)
      const pending = pendingSave.current
      if (pending) pendingSave.current = { ...pending, latest: doc }
      const hasLocalEdits =
        pending !== null ||
        !sameForm(formRef.current, owner.form) ||
        Object.keys(fieldEditsRef.current).length > 0
      if (hasLocalEdits) return setForm((current) => reconcileDetailsDraft(owner.form, current, next, pending))
      return setForm(next)
    }

    pendingSave.current = null
    setFieldEdits({})
    setCands(null)
    setLooking(false)
    setSaving(false)
    setFolderBusy(false)
    setFlagsBusy(false)
    saveClaim.current = createPressClaim()
    flagsClaim.current = createPressClaim()
    folderClaim.current = createPressClaim()
    metaClaim.current = createPressClaim()
    setForm(next)
    setTags(nextTags)
  }, [doc])

  // The whole cached record, including fields the editable form never drew.
  // Expanding it walks every key of the saved document, so it belongs to the
  // document rather than to a render of this pane.
  const allFields = useMemo(() => allDocumentFields(doc), [doc])
  // Built once per document: the dirty check below runs on every keystroke.
  const fieldIndex = useMemo(() => documentFieldIndex(allFields), [allFields])
  // Only rows that really changed, and only rows this block owns. Typing a
  // value back to its original text must not light up the save button.
  const { dirtyFieldEdits, fieldDirty, editableCount } = useMemo(() => {
    const dirtyFieldEdits: Record<string, string> = {}
    for (const [name, next] of Object.entries(fieldEdits)) {
      const f = fieldIndex.byName.get(name)
      if (!f || !f.editable) continue
      if (next !== fieldInitialValue(f)) dirtyFieldEdits[name] = next
    }
    return {
      dirtyFieldEdits,
      fieldDirty: Object.keys(dirtyFieldEdits).length > 0,
      editableCount: fieldIndex.editableCount
    }
  }, [fieldIndex, fieldEdits])
  // One status line for the whole expanded list, not one per row: dozens of
  // inputs share the same ceiling and the same explanation. The id has to
  // exist exactly when an input's own `aria-describedby` names it, so this
  // asks the same question with the same value the row draws, including an
  // unedited cloud value that arrived already at the ceiling.
  const allFieldsAtCap = useMemo(
    () => allFields.some((f) => f.editable
      && atInputCap(fieldRowValue(f, fieldEdits, f.name), MAX_CLOUD_BODY_STRING)),
    [allFields, fieldEdits]
  )

  // The saved side of the comparison belongs to `doc`, not to the keystroke
  // that changed `form`. Splitting it means an edit only compares fourteen
  // strings instead of joining the author and keyword lists again.
  const baseline = useMemo(() => detailsFormBaseline(doc), [doc])
  const dirty = useMemo(
    () => detailsFormDirty(form, baseline, fieldDirty),
    [form, baseline, fieldDirty]
  )

  const changes = useMemo(() => detailsChanges(form, baseline), [form, baseline])
  const save = async () => {
    const { authors, year, keywords, abstract, doi, ...text } = changes
    const parsedYear = year === undefined ? undefined : parseDetailsYear(year)
    if (year !== undefined && parsedYear === undefined) {
      setMsg({ text: t('年份须为 -9999 到 9999 的整数，或留空'), kind: 'err', yearError: true })
      return
    }
    const claim = saveClaim.current
    if (!claim.claim()) return
    const id = doc.id
    pendingSave.current = { latest: doc, submitted: changes, edits: {} }
    setSaving(true)
    setMsg(null)
    try {
      // 不重写没碰过的作者、关键词或折叠区字段。空字符串也是一次编辑。
      const fieldPatch = documentFieldsToPatch(dirtyFieldEdits, allFields, doc)
      const body: Record<string, unknown> = { ...text, ...fieldPatch }
      if (authors !== undefined) body.authors = textToAuthors(authors)
      if (keywords !== undefined) body.keywords = splitList(form.keywords)
      if (abstract !== undefined) body.abstract = abstract.trim()
      if (parsedYear !== undefined) body.year = parsedYear
      if (doi !== undefined) {
        body.identifiers = {
          ...doc.identifiers,
          ...(fieldPatch.identifiers as Doc['identifiers']),
          doi: form.doi.trim()
        }
      }
      const updated = await raceWithTimeout(
        window.api.patchDoc(id, body), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!scope.current.isCurrent(id, at)) return
      onSaved(updated)
      setFieldEdits((current) => fieldEditsAfterSave(fieldEdits, current))
      setMsg({ text: t('已保存到云端'), kind: 'ok' })
      // 并发刷新可能已带回相同记录，父组件不会再刷新。直接接收归一化值，
      // 只覆盖提交后又输入的字段，下一次刷新仍以真实回包为基线。
      const { latest, edits } = pendingSave.current
      const saved = formFromDoc(patchedRow(latest, updated))
      const owner = formOwner.current
      if (owner) formOwner.current = { ...owner, form: saved }
      setForm({ ...saved, ...edits })
    } catch (e) {
      if (!scope.current.isCurrent(id, at)) return
      console.warn('[mendeley-ng] save details:', failureDetail(e))
      setMsg({ text: friendlyError(e, t('保存失败'), t), kind: 'err' })
    } finally {
      claim.release()
      if (scope.current.isCurrent(id, at)) {
        pendingSave.current = null
        setSaving(false)
      }
    }
  }

  /** Flags are patched on the spot: nobody wants to press save to set a star.
   *  The response is trusted over the local guess because Mendeley normalises
   *  tags, and an emptied list comes back absent rather than as []. */
  const setFlags = async (patch: Partial<Doc>) => {
    // Blurring the tag box still reaches this gate while a star or a read
    // PATCH is in flight. Swallowing that press in silence left the typed tag
    // on screen with no line saying it was not saved and no retry to press.
    const refusal = pressRefusal(flagsBusy, msg?.text ?? null, t('上一次改动还在保存，稍后再试'))
    if (refusal) setMsg(refusal)
    if (flagsBusy) return
    const claim = flagsClaim.current
    if (!claim.claim()) return
    const id = doc.id
    setMsg(null)
    setFlagsBusy(true)
    try {
      const updated = await raceWithTimeout(
        window.api.patchDoc(id, patch), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!scope.current.isCurrent(id, at)) return
      onSaved(updated)
    } catch (e) {
      if (scope.current.isCurrent(id, at)) {
        console.warn('[mendeley-ng] save flags:', failureDetail(e))
        setMsg({ text: friendlyError(e, t('保存失败'), t), kind: 'err' })
      }
    } finally {
      // The document scope can change while the cloud PATCH is out. Letting
      // the old answer clear the gate of the document now on screen would
      // allow two star/tag patches to race for the same row.
      claim.release()
      if (scope.current.isCurrent(id, at)) setFlagsBusy(false)
    }
  }

  const saveTags = () => {
    const list = splitList(tags)
    // A tag with a `|` in it used to make two different lists join to the
    // same string, so the PATCH that would have saved it never went out.
    if (sameList(list, doc.tags ?? [])) return
    return setFlags({ tags: list })
  }

  /** The type dropdown's vocabulary is fixed, so its labels only follow the
   *  interface language and not the form's nine keystroke-driven states. */
  const typeOptions = useMemo(() => docTypeOptions(t), [t])
  const owned = useMemo(() => new Set(doc.folder_uuids ?? []), [doc])
  /** This panel owns nine pieces of local state, so every keystroke in a
   *  metadata field re-renders it even though `memo` protects it from the
   *  parent. Splitting and sorting the folder list belongs to `folders` and
   *  `owned`, not to each keystroke. */
  const folderChoices = useMemo(() => ({
    owned: folders.filter((f) => owned.has(f.id)),
    other: folders.filter((f) => !owned.has(f.id)).sort(byName)
  }), [folders, owned])
  // Derived from the saved record, not from `form`: an address being typed
  // into the editable link box is not a source until it has been saved.
  const sourceLinks = useMemo(() => documentSourceLinks(doc), [doc])

  /** The folder action reads nine keystroke-driven states and the live scope,
   *  so a live ref keeps the delegate's identity while the closure it
   *  forwards to stays current. The two row tables below are memoised on
   *  their own answers, not on the form. */
  const folderActionLive = useRef<(fid: string, has: boolean) => Promise<void>>(
    async () => {}
  )
  folderActionLive.current = async (fid, has) => {
    const refusal = pressRefusal(folderBusy, msg?.text ?? null, t('上一次文件夹修改还在进行，稍后再试'))
    if (refusal) setMsg(refusal)
    if (folderBusy) return
    const claim = folderClaim.current
    if (!claim.claim()) return
    const id = doc.id
    const at = scope.current.epoch()
    setFolderBusy(true)
    setMsg(null)
    try {
      // An Electron invoke has no ceiling of its own. Without this one the
      // chips stay disabled forever on a lost channel, with no line saying
      // what stopped and no way to try again.
      await raceWithTimeout(onToggleFolder(fid, has), IPC_CLOUD_ACTION_TIMEOUT_MS)
    } catch (e) {
      if (scope.current.isCurrent(id, at)) {
        console.warn('[mendeley-ng] change folders:', failureDetail(e))
        setMsg({ text: friendlyError(e, t('修改文件夹归属失败'), t), kind: 'err' })
      }
    } finally {
      claim.release()
      if (scope.current.isCurrent(id, at)) setFolderBusy(false)
    }
  }
  const toggleFolder = useCallback((fid: string, has: boolean) => {
    void folderActionLive.current(fid, has)
  }, [])

  /** One element tree per answer that does not follow the form. Typing a
   *  title used to rebuild every source anchor (and a new `onClick` closure
   *  for each) and every folder chip and `<option>`, even though all three
   *  answer only to the saved record, the folder list, the language and the
   *  one busy flag. */
  const sourceLinkNodes = useMemo(
    () =>
      sourceLinks.length ? (
        sourceLinks.map((link, index) => (
          <span className="source-link-row" key={`${link.origin}-${index}`}>
            <a
              className="source-link"
              href={link.url}
              title={link.url}
              onClick={(e) => {
                e.preventDefault()
                void runBoundAcknowledgedAction(
                  () => window.api.openExternal(link.url),
                  '打开链接失败',
                  t,
                  onErr
                )
              }}
            >
              <span className="source-link-kind" title={link.label}>
                {t(sourceLinkKind(link.origin))}
              </span>
              <span className="source-link-url">{link.url}</span>
            </a>
            {/* The anchor owns the press that opens the address; the copy
                button is a sibling so a nested interactive control cannot
                swallow that press or confuse the accessible tree. */}
            <CopyValueButton
              value={link.url}
              failure="复制失败"
              label="把这个来源链接的完整地址复制到剪贴板"
              onErr={onErr}
            />
          </span>
        ))
      ) : (
        <span className="source-links-empty">{t('暂无来源链接')}</span>
      ),
    [sourceLinks, t, onErr]
  )
  const folderChipNodes = useMemo(
    () =>
      folderChoices.owned.map((f) => (
        <button
          key={f.id}
          className="primary mini-btn"
          disabled={folderBusy}
          aria-busy={folderBusy || undefined}
          onClick={() => toggleFolder(f.id, true)}
          title={t('点击移出')}
        >
          {f.name} ×
        </button>
      )),
    [folderChoices, folderBusy, toggleFolder, t]
  )
  const folderOptionNodes = useMemo(
    () =>
      folderChoices.other.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      )),
    [folderChoices]
  )
  const findMeta = async () => {
    const claim = metaClaim.current
    if (!claim.claim()) return
    const id = doc.id
    setLooking(true)
    setMsg(null)
    try {
      const list = await raceWithTimeout(
        window.api.lookupMeta(id), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!scope.current.isCurrent(id, at)) return
      // The answer carries the id of the paper it was looked up for, so a
      // list that outlives its paper can neither be drawn nor applied.
      setCands({ docId: id, value: list })
      if (!list.length) setMsg({ text: t('没找到可信的匹配，宁缺勿错。'), kind: 'ok' })
    } catch (e) {
      if (!scope.current.isCurrent(id, at)) return
      console.warn('[mendeley-ng] lookup metadata:', failureDetail(e))
      setMsg({ text: friendlyError(e, t('查询失败'), t), kind: 'err' })
    } finally {
      claim.release()
      if (scope.current.isCurrent(id, at)) setLooking(false)
    }
  }

  const applyCandidate = async (c: MetaCandidate, ownerId: string) => {
    // Two candidate rows pressed in a row used to PATCH the same document
    // twice, with the last answer to arrive winning and no "saving" sign on
    // either row.  The main save button shares this gate, which is the point:
    // a typed edit and a candidate write must not race for the same fields.
    if (saving || !scope.current.isCurrent(ownerId, at)) return
    const claim = saveClaim.current
    if (!claim.claim()) return
    setSaving(true)
    try {
      const updated = await raceWithTimeout(
        window.api.patchDoc(ownerId, c.patch), IPC_CLOUD_ACTION_TIMEOUT_MS
      )
      if (!scope.current.isCurrent(ownerId, at)) return
      onSaved(updated)
      setCands(null)
      setMsg({ text: t('已按 {from} 补全', { from: candidateSourceLabel(c.from, t) }), kind: 'ok' })
    } catch (e) {
      if (scope.current.isCurrent(ownerId, at)) {
        console.warn('[mendeley-ng] apply candidate:', failureDetail(e))
        setMsg({ text: friendlyError(e, t('写入失败'), t), kind: 'err' })
      }
    } finally {
      claim.release()
      if (scope.current.isCurrent(ownerId, at)) setSaving(false)
    }
  }

  /** Stable delegates for the two windowed rows. `applyCandidate` reads the
   *  form, the scope epoch and the document id, so a live ref keeps the
   *  delegate's identity while the closure it forwards to stays current. */
  const applyLive = useRef(applyCandidate)
  applyLive.current = applyCandidate
  const applyCandidateRow = useCallback(
    (c: MetaCandidate, ownerId: string) => applyLive.current(c, ownerId),
    []
  )
  const setFieldEdit = useCallback((name: string, value: string) => {
    // A field in 「全部字段」 goes straight into the cloud PATCH body. The
    // main-process door refuses anything past MAX_CLOUD_BODY_STRING with a
    // generic "not completed" error, so the box has to know the cap too:
    // otherwise a long paste stays on screen and every save tells the
    // reader to check their connection. Same two-line defence the abstract,
    // the notes and the batch-edit value already use.
    const text = clipInputText(value, MAX_CLOUD_BODY_STRING).text
    setFieldEdits((prev) => ({ ...prev, [name]: text }))
  }, [])

  return (
    <>
      {visibleCands.length > 0 && (
        <div className="cand-box" aria-busy={saving}>
          <div className="cand-head">
            <span>{t('候选元数据 · 点一条写回云端')}</span>
            <span className="grow" />
            <button className="mini-btn" onClick={() => setCands(null)}>
              {t('收起')}
            </button>
          </div>
          {visibleCands.map((c, i) => (
            <CandidateRow
              key={i}
              c={c}
              saving={saving}
              ownerId={candOwnerId}
              t={t}
              onApply={applyCandidateRow}
            />
          ))}
        </div>
      )}
      <div className="details" key={doc.id}>
        {metadataAtCap && (
          <span id={METADATA_CAP_HINT_ID} className="cap-hint" aria-live="off">{capMessage}</span>
        )}
        <div className="field field--title">
          <label htmlFor={`${fieldId}-title`}>{t('标题')}</label>
          <div className="detail-line">
            <span aria-hidden="true">{form.title}</span>
            <input
              aria-label={t('标题')}
              title={boundedSkipSampleName(form.title)}
              {...cappedField('title', form.title)}
            />
          </div>
        </div>
        <div className="field field--authors">
          <label htmlFor={`${fieldId}-authors`}>{t('作者（姓, 名，分号分隔）')}</label>
          <div className="detail-line">
            <span aria-hidden="true">{form.authors}</span>
            <input
              aria-label={t('作者（姓, 名，分号分隔）')}
              title={boundedSkipSampleName(form.authors)}
              {...cappedField('authors', form.authors)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${fieldId}-abstract`}>{t('摘要')}</label>
          <textarea
            id={`${fieldId}-abstract`}
            aria-label={t('摘要')}
            className="abs-box"
            value={form.abstract}
            placeholder={t('这篇还没有摘要')}
            maxLength={MAX_NOTE_TEXT}
            aria-describedby={atInputCap(form.abstract, MAX_NOTE_TEXT) ? 'abstract-cap-hint' : undefined}
            onChange={(e) => editField('abstract', clipInputText(e.target.value, MAX_NOTE_TEXT).text)}
          />
          {atInputCap(form.abstract, MAX_NOTE_TEXT) && (
            <span id="abstract-cap-hint" className="cap-hint" aria-live="off">{capMessage}</span>
          )}
        </div>
        <div className="field-row">
          <div className="field field--year">
            <label htmlFor={`${fieldId}-year`}>{t('年份')}</label>
            <input
              aria-label={t('年份')}
              aria-invalid={msg?.yearError}
              aria-errormessage={msg?.yearError ? noteId : undefined}
              {...cappedField('year', form.year)}
            />
          </div>
          <div className="field field--grow">
            <label htmlFor={`${fieldId}-source`}>{t('发表处')}</label>
            <input aria-label={t('发表处')} {...cappedField('source', form.source)} />
          </div>
          {/* Read-only: `created` belongs to Mendeley, not to the editable
              metadata. The day is the same value the list column shows; the
              exact moment is one hover away. It is not part of `form`, so it
              cannot make the save button light up. */}
          <div className="field field--date">
            <label>{t('加入时间')}</label>
            <input
              aria-label={t('加入时间')}
              value={shortDate(doc.created) || t('未知')}
              readOnly
              title={boundedSkipSampleName(doc.created ?? '')}
            />
          </div>
        </div>
        <DetailGroup label={t('被引次数')} hint={t('三个来源的统计范围不同，数值不能直接比较')}>
          <div className="citation-counts">
            {CITATION_COUNT_SOURCES.map((source) => {
              const answer = citationCounts?.[source]
              return (
                <div
                  className="citation-counts__row"
                  key={source}
                  title={citationCountTitle(source, answer, t)}
                >
                  <span>{CITATION_COUNT_SOURCE_LABEL[source]}</span>
                  <span className="citation-counts__value">
                    {answer ? String(answer.count) : t('未查询')}
                  </span>
                </div>
              )
            })}
          </div>
        </DetailGroup>
        <DetailGroup
          label={[t('类型'), t('卷'), t('期'), t('页码'), t('出版社 / 机构'), t('关键词')].join(' · ')}
          edited={['volume', 'issue', 'pages', 'publisher', 'keywords'].some((key) => key in changes)}
        >
          <div className="field-row">
            <div className="field field--grow">
              <label htmlFor={`${fieldId}-type`}>{t('类型')}</label>
              <select
                id={`${fieldId}-type`}
                aria-label={t('类型')}
                value={form.type}
                aria-busy={flagsBusy || undefined}
                onChange={(e) => {
                  const nextType = e.target.value
                  if (nextType) void setFlags({ type: nextType })
                  else editField('type', '')
                }}
              >
                <option value="">{t('（未设）')}</option>
                {typeOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="field field--short">
              <label htmlFor={`${fieldId}-volume`}>{t('卷')}</label>
              <input aria-label={t('卷')} {...cappedField('volume', form.volume)} />
            </div>
            <div className="field field--short">
              <label htmlFor={`${fieldId}-issue`}>{t('期')}</label>
              <input aria-label={t('期')} {...cappedField('issue', form.issue)} />
            </div>
            <div className="field field--pages">
              <label htmlFor={`${fieldId}-pages`}>{t('页码')}</label>
              <input aria-label={t('页码')} {...cappedField('pages', form.pages)} placeholder="1–12" />
            </div>
          </div>
          <div className="field-row">
            <div className="field field--grow">
              <label htmlFor={`${fieldId}-publisher`}>{t('出版社 / 机构')}</label>
              <input aria-label={t('出版社 / 机构')} {...cappedField('publisher', form.publisher)} />
            </div>
            <div className="field field--grow">
              <label htmlFor={`${fieldId}-keywords`}>{t('关键词（逗号分隔）')}</label>
              <input aria-label={t('关键词（逗号分隔）')} {...cappedField('keywords', form.keywords)} />
            </div>
          </div>
        </DetailGroup>
        <DetailGroup
          label={`${t('引用键')} · DOI · ${t('链接')}`}
          edited={['citation_key', 'doi', 'url'].some((key) => key in changes)}
        >
          <div className="field-row">
            <div className="field field--grow">
              <label>{t('引用键')}</label>
              <input aria-label={t('引用键')} {...cappedField('citation_key', form.citation_key)} />
            </div>
            <div className="field field--grow">
              <label htmlFor={`${fieldId}-doi`}>DOI</label>
              <input aria-label="DOI" {...cappedField('doi', form.doi)} />
            </div>
          </div>
          <div className="field">
            <label>{t('链接')}</label>
            <input aria-label={t('链接')} {...cappedField('url', form.url)} placeholder="https://…" />
            <div className="source-links">{sourceLinkNodes}</div>
          </div>
        </DetailGroup>
        <div className="field">
          <label htmlFor={`${fieldId}-tags`}>{t('标签（逗号分隔）')}</label>
          <input
            id={`${fieldId}-tags`}
            aria-label={t('标签（逗号分隔）')}
            // Enter saves tags to the cloud; name that key on the control
            // which owns it. Escape is not handled here.
            aria-keyshortcuts="Enter"
            {...cappedTags}
            placeholder={t('to-read, 综述…')}
            onBlur={saveTags}
            onKeyDown={(e) => {
              // A CJK tag is finished with Enter; that press must not also
              // save the half-composed value to the cloud.
              if (shouldCommitOnEnter(e)) {
                e.preventDefault()
                saveTags()
              }
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={`${fieldId}-notes`}>{t('笔记（只存在本机，不会同步到云端）')}</label>
          <textarea
            id={`${fieldId}-notes`}
            aria-label={t('笔记（只存在本机，不会同步到云端）')}
            className="note-box"
            value={notes.text(doc.id)}
            disabled={notes.status !== 'ready'}
            placeholder={notes.status === 'error' ? t('笔记读取失败，未改动原文件') :
              notes.status !== 'ready' ? t('正在读取本地笔记…') : t('这篇讲了什么、要不要读、和哪篇相关…')}
            maxLength={MAX_NOTE_TEXT}
            aria-describedby={atInputCap(notes.text(doc.id), MAX_NOTE_TEXT) ? 'notes-cap-hint' : undefined}
            onChange={(e) => notes.edit(doc.id, clipInputText(e.target.value, MAX_NOTE_TEXT).text)}
            onBlur={() => void notes.save(doc.id)}
          />
          {atInputCap(notes.text(doc.id), MAX_NOTE_TEXT) && (
            <span id="notes-cap-hint" className="cap-hint" aria-live="off">{capMessage}</span>
          )}
          {/* The buttons below are the recovery path, not the announcement:
              a placeholder change and a button appearing are both silent. */}
          <span className="sr-only" role="status">
            {notesStatusAnnouncement(notes.status, notes.failed(doc.id), t)}
          </span>
          {notes.status === 'error' && <button onClick={onLoadNotes}>{t('重新读取笔记')}</button>}
          {notes.failed(doc.id) && (
            <button onClick={() => void notes.save(doc.id)}>{t('笔记未保存，重试')}</button>
          )}
        </div>
        <div className="flag-row" aria-busy={flagsBusy}>
          <label>
            <input
              type="checkbox"
              checked={!!doc.starred}
              disabled={flagsBusy}
              onChange={(e) => setFlags({ starred: e.target.checked })}
            />
            {t('星标')}
          </label>
          <label>
            <input
              type="checkbox"
              checked={doc.read !== false}
              disabled={flagsBusy}
              onChange={(e) => setFlags({ read: e.target.checked })}
            />
            {t('已读')}
          </label>
          {/* The star / read / tag PATCH is the only busy state in this panel
              whose line changes without a live region. The folder door below
              already announces its own. */}
          <span className="dim-text small" role="status">
            {flagsBusy ? t('保存中…') : t('标签 / 星标 / 已读都存在云端，跟着账号走')}
          </span>
        </div>
        <div className="field" aria-busy={folderBusy || undefined}>
          <label htmlFor={`${fieldId}-folders`}>{t('文件夹归属（点击切换，会同步到云端）')}</label>
          <div className="folder-chips">{folderChipNodes}</div>
          <select
            id={`${fieldId}-folders`}
            className="field-select"
            aria-label={t('文件夹归属（点击切换，会同步到云端）')}
            value=""
            disabled={folderBusy}
            onChange={(e) => {
              if (e.target.value) toggleFolder(e.target.value, false)
            }}
          >
            <option value="">{t('＋ 加入文件夹…')}</option>
            {folderOptionNodes}
          </select>
          {folderBusy && (
            <span className="sr-only" role="status">{t('正在更新文件夹…')}</span>
          )}
        </div>

        <DetailGroup label={t('文献编号与本地文件')} className="technical-details">
          <div className="technical-body dim-text small">
            {t('文献编号：{id}', { id: doc.id })}
            <br />
            {/* The two hardest strings to retype are also the two a reader
                most often needs elsewhere. Both presses go through the same
                bounded clipboard door as the right-click menu. */}
            <button
              className="mini-btn"
              title={t('把这篇文献的编号复制到剪贴板')}
              onClick={() =>
                void copyReceiptAfter(
                  runBoundAcknowledgedAction(
                    () => window.api.copyText(doc.id),
                    '复制文献编号失败',
                    t,
                    onErr
                  ),
                  'documentId', 1, t,
                  (line) => setMsg({ text: line, kind: 'ok' })
                )
              }
            >
              {t('复制文献编号')}
            </button>
            {doc.localPdf ? (
              <>
                <br />
                {t('本地 PDF：{path}', { path: doc.localPdf })}
                <br />
                <button
                  className="mini-btn"
                  onClick={() =>
                    void runBoundAcknowledgedAction(
                      () => window.api.revealPdf(doc.localPdf!),
                      '显示文件失败',
                      t,
                      onErr
                    )
                  }
                  title={t('在文件管理器里选中这个文件，方便改名或挪走')}
                >
                  {t('在文件夹中显示')}
                </button>{' '}
                <button
                  className="mini-btn"
                  onClick={() =>
                    void runBoundAcknowledgedAction(
                      () => window.api.openPdfExternally(doc.localPdf!),
                      '打开文件失败',
                      t,
                      onErr
                    )
                  }
                  title={t('用系统默认的 PDF 程序打开，例如 Edge 或 Acrobat')}
                >
                  {t('用系统程序打开')}
                </button>{' '}
                <button
                  className="mini-btn"
                  onClick={() =>
                    void copyReceiptAfter(
                      runBoundAcknowledgedAction(
                        () => window.api.copyText(doc.localPdf!),
                        '复制文件路径失败',
                        t,
                        onErr
                      ),
                      'paths', 1, t,
                      (line) => setMsg({ text: line, kind: 'ok' })
                    )
                  }
                  title={t('把这个 PDF 的完整路径复制到剪贴板')}
                >
                  {t('复制文件路径')}
                </button>
              </>
            ) : null}
          </div>
        </DetailGroup>

        {/* The full record is the tail of the pane's one scroll flow, not a
            fold and not a second scroll box. It still is not a `.field`: the
            details smoke checks read that list as the editable form. */}
        <div className="all-fields">
          <div className="all-fields-head">
            <span>{t('全部字段')}</span>
            <span className="sr-only">
              {t('由上方表单、专用控件或云端管理，不在这里编辑')}
            </span>
            <span
              className="all-fields-count"
              title={t('可编辑字段与上方表单一起保存；云端不接受的字段保存后会弹回原值')}
            >
              {t('{n} 项 · 可编辑 {m} 项', { n: allFields.length, m: editableCount })}
            </span>
          </div>
          <div className="all-fields-list">
            {allFields.map((f, i) => (
              <AllFieldsRow
                key={`${f.name}-${i}`}
                f={f}
                value={fieldRowValue(f, fieldEdits, f.name)}
                edited={dirtyFieldEdits[f.name] !== undefined}
                t={t}
                onEdit={setFieldEdit}
              />
            ))}
          </div>
          {allFieldsAtCap && (
            <span id="all-fields-cap-hint" className="cap-hint" aria-live="off">
              {allFieldsCapMessage}
            </span>
          )}
        </div>
      </div>

      <div className="meta-actions">
        <button
          className="primary"
          onClick={save}
          disabled={!dirty || saving}
          aria-busy={saving || undefined}
        >
          {saving ? t('保存中…') : dirty ? t('保存到云端') : t('无改动')}
        </button>
        {msg && (
          <>
            <span
              className={'meta-note ' + msg.kind}
              role={msg.kind === 'err' ? 'alert' : 'status'}
              title={msg.text}
              aria-describedby={msg.kind === 'err' ? noteId : undefined}
            >
              {msg.text}
            </span>
            <span className="sr-only" id={noteId}>
              {msg.kind === 'err' ? msg.text : ''}
            </span>
          </>
        )}
        <button
          onClick={findMeta}
          disabled={looking}
          aria-busy={looking || undefined}
          title={t('查 Crossref 与 arXiv 补全')}
        >
          {looking ? t('查询中…') : t('补全元数据')}
        </button>
        <span className="grow" />
        <button
          className="danger"
          onClick={() => { void onTrash?.() }}
          title={t('移入回收站，可在回收站恢复')}
        >
          {t('移入回收站')}
        </button>
      </div>
    </>
  )
})

// 保持控件挂载，收起只移出 Tab 顺序；键盘仍由原生按钮处理。
function DetailGroup({ label, hint, edited, className, children }: {
  label: string
  hint?: string
  edited?: boolean
  className?: string
  children: ReactNode
}) {
  const t = useI18n()
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <section className="detail-group">
      <button
        type="button"
        className="detail-toggle"
        aria-expanded={open}
        aria-controls={id}
        title={hint}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
        {edited && (
          <span className="detail-edited" title={t('此字段有未保存的改动')}>
            <span className="sr-only">{t('此字段有未保存的改动')}</span>
          </span>
        )}
      </button>
      <div id={id} hidden={!open} className={className}>{children}</div>
    </section>
  )
}

/** One row of the metadata candidate list. The pane owns nine keystroke
 *  driven states, so even with `memo` on the pane a single character typed
 *  into any form field used to rebuild every candidate row, its two badges,
 *  its name and its tooltip. The row now answers only its own candidate,
 *  the one busy flag and the interface language. */
interface CandidateRowProps {
  c: MetaCandidate
  saving: boolean
  ownerId: string
  t: Translator
  onApply: (c: MetaCandidate, ownerId: string) => void
}

const CandidateRow = memo(function CandidateRow({
  c,
  saving,
  ownerId,
  t,
  onApply
}: CandidateRowProps) {
  const label = candidateRowLabel(saving, t, c.title)
  const meta = candidateRowMeta(c.patch)
  // `aria-label` names the action, so the year and source inside the row are
  // otherwise silent; the clipped `.n` span is also too deep for the touch
  // tooltip to reach from the focused row. One sr-only sentence serves both.
  const metaId = useId()
  const whole = `${candidateTitleText(c)} · ${meta}`
  return (
    <div
      className="cand-row"
      role="button"
      tabIndex={0}
      aria-disabled={saving}
      aria-label={label}
      aria-describedby={metaId}
      title={whole}
      onClick={() => onApply(c, ownerId)}
      onKeyDown={(e) => {
        if (isActivationKey(e)) {
          e.preventDefault()
          onApply(c, ownerId)
        }
      }}
    >
      <span className="t" title={candidateTitleText(c)}>
        {c.title}
      </span>
      <span className="n" title={meta}>{meta}</span>
      <span className="sr-only" id={metaId}>{whole}</span>
      <span className="badge">{candidateSourceLabel(c.from, t)}</span>
      <span className="badge" title={t('分数越接近 1，越可能是同一篇')}>
        {candidateScoreLabel(c.score, t)}
      </span>
    </div>
  )
})

/** One row of 「全部字段」. The value and the "unsaved" marker are primitives
 *  derived once by the pane, so typing in one input can no longer redraw the
 *  other dozens, their labels and their tooltips. */
interface AllFieldsRowProps {
  f: ReturnType<typeof allDocumentFields>[number]
  value: string
  edited: boolean
  t: Translator
  onEdit: (name: string, value: string) => void
}

const AllFieldsRow = memo(function AllFieldsRow({
  f,
  value,
  edited,
  t,
  onEdit
}: AllFieldsRowProps) {
  return (
    <div className="all-fields-row" data-edited={edited || undefined}>
      <span className="all-fields-name" title={f.name}>
        {f.name}
      </span>
      {f.editable ? (
        <input
          className="all-fields-input"
          value={value}
          maxLength={MAX_CLOUD_BODY_STRING}
          aria-describedby={atInputCap(value, MAX_CLOUD_BODY_STRING) ? 'all-fields-cap-hint' : undefined}
          onChange={(e) => onEdit(f.name, e.target.value)}
          // The visible field name is a sibling span, so associate
          // it by name rather than leaving a bare internal key.
          aria-label={t('{name} 字段', { name: f.name })}
          title={fieldRowTitle(edited, f.name, t('此字段有未保存的改动'))}
        />
      ) : (
        <span
          className="all-fields-value"
          // The whole value belongs in the tooltip; the explanation of why
          // this row has no input is one sr-only sentence in the fold head,
          // not one hover-only sentence repeated on every row.
          title={f.value}
        >
          {f.value}
        </span>
      )}
    </div>
  )
})
