import { useMemo } from 'react'
import { boundedSkipSampleName } from '../../shared/skipSample'
import type { Doc } from '../../shared/types'
import { useI18n } from '../lib/i18nContext'
import { runBoundAcknowledgedAction } from '../lib/localAckAnswer'
import CopyValueButton from './CopyValueButton'
import { candidateTypeLabel } from '../lib/candidateLabels'
import { detailsAuthorsText, detailsDoi } from '../lib/detailsForm'

interface Props {
  doc: Doc
  onRestore: () => void
  /** The other entrance to the same cloud call can already be in flight. */
  restoring?: boolean
  onPurge: () => void
  onOpenPdf: () => void
  /** The window's one visible error line, so a file that has moved says so. */
  onErr?: (message: string) => void
}

/** What the right pane shows for a paper that is in the bin.
 *
 *  DetailsPanel is an editor: it writes fields back to the cloud and moves
 *  folder memberships.  A trashed document is not in the library, so those
 *  calls do not describe anything that exists there — and a "移入回收站"
 *  button on a document already in the bin is a contradiction.  This is a
 *  read-only view of the same record, with the two things that really are
 *  available: look at the file, or put the paper back. */
export default function TrashedDocPanel({ doc, onRestore, restoring, onPurge, onOpenPdf, onErr }: Props) {
  const t = useI18n()
  // The details form already answers these two strings. A second copy here
  // would be two chances to disagree about what an author line or a DOI is.
  const authors = detailsAuthorsText(doc)
  const doi = detailsDoi(doc)
  const arxiv = doc.identifiers?.arxiv ?? ''
  const bits = useMemo(() => [
    doc.year != null ? String(doc.year) : '',
    doc.source ?? '',
    candidateTypeLabel(doc.type, t)
  ].filter(Boolean), [doc.year, doc.source, doc.type, t])
  const bitsLine = bits.join(' · ')
  // The copy buttons keep the whole value: a path or an author list is what
  // the reader is here to carry away. Only the hover attributes are samples,
  // so one long field cannot put a megabyte into an accessible tooltip. [推断]
  const shownAuthors = boundedSkipSampleName(authors)
  const shownBitsLine = boundedSkipSampleName(bitsLine)
  const shownDoi = boundedSkipSampleName(doi)
  const shownArxiv = boundedSkipSampleName(arxiv)
  const shownLocalPdf = boundedSkipSampleName(doc.localPdf)

  return (
    <>
      <div className="details trash-doc">
        <div className="trash-doc-banner">
          {t('这条在回收站里。恢复之后才能编辑、归入文件夹或同步。')}
        </div>
        <div className="field">
          <label>{t('标题')}</label>
          <div className="trash-doc-title">{doc.title || t('(无标题)')}</div>
          {doc.title && (
            <div className="trash-doc-actions">
              <CopyValueButton
                value={doc.title}
                failure="复制失败"
                label="把这篇文献的标题复制到剪贴板"
                onErr={onErr}
              />
            </div>
          )}
        </div>
        {authors && (
          <div className="field">
            <label>{t('作者')}</label>
            {/* The bin is read-only, so these two lines cannot reach the row
                menu's copy action either. A long author list and a mixed
                year / source / type line are exactly the values a reader
                carries into a citation or a bug report. */}
            <div className="trash-doc-value">
              <span title={shownAuthors}>{authors}</span>
              <CopyValueButton
                value={authors}
                failure="复制失败"
                label="把这篇文献的作者复制到剪贴板"
                onErr={onErr}
              />
            </div>
          </div>
        )}
        {bits.length > 0 && (
          <div className="field">
            <label>{t('年份 / 发表处 / 类型')}</label>
            <div className="trash-doc-value">
              <span title={shownBitsLine}>{bitsLine}</span>
              <CopyValueButton
                value={bitsLine}
                failure="复制失败"
                label="把这条文献信息复制到剪贴板"
                onErr={onErr}
              />
            </div>
          </div>
        )}
        {doc.abstract && (
          <div className="field">
            <label>{t('摘要')}</label>
            <div className="trash-doc-abs">{doc.abstract}</div>
            <div className="trash-doc-actions">
              <CopyValueButton
                value={doc.abstract}
                failure="复制失败"
                label="把这篇文献的摘要复制到剪贴板"
                onErr={onErr}
              />
            </div>
          </div>
        )}
        {doi && (
          <div className="field">
            <label>DOI</label>
            {/* The bin is read-only: restoring just to reach the row menu's
                copy action is one cloud write the reader should not need. */}
            <div className="trash-doc-value">
              <span title={shownDoi}>{doi}</span>
              <CopyValueButton value={doi} failure="复制 DOI 失败" label="复制 DOI" onErr={onErr} />
            </div>
          </div>
        )}
        {arxiv && (
          <div className="field">
            <label>arXiv</label>
            <div className="trash-doc-value">
              <span title={shownArxiv}>{arxiv}</span>
              <CopyValueButton
                value={arxiv}
                failure="复制失败"
                label="把这个 arXiv 编号复制到剪贴板"
                onErr={onErr}
              />
            </div>
          </div>
        )}
        {doc.localPdf && (
          <div className="field">
            <label>{t('本地 PDF')}</label>
            <div className="trash-doc-pdf" title={shownLocalPdf}>
              {doc.localPdf}
            </div>
            <div className="trash-doc-actions">
              <CopyValueButton
                value={doc.localPdf}
                failure="复制文件路径失败"
                label="把这个 PDF 的完整路径复制到剪贴板"
                onErr={onErr}
              />{' '}
              <button
                className="pane-head-btn"
                onClick={() =>
                  void runBoundAcknowledgedAction(
                    () => window.api.revealPdf(doc.localPdf!),
                    '显示文件失败',
                    t,
                    onErr
                  )
                }
              >
                {t('在文件夹中显示')}
              </button>{' '}
              <button
                className="pane-head-btn"
                onClick={() =>
                  void runBoundAcknowledgedAction(
                    () => window.api.openPdfExternally(doc.localPdf!),
                    '打开文件失败',
                    t,
                    onErr
                  )
                }
              >
                {t('用系统程序打开')}
              </button>
            </div>
          </div>
        )}
        <div className="trash-doc-id">
          {t('文献编号：{id}', { id: doc.id })}
          <CopyValueButton
            value={doc.id}
            failure="复制文献编号失败"
            label="把这篇文献的编号复制到剪贴板"
            onErr={onErr}
          />
        </div>
      </div>
      <div className="meta-actions">
        {/* Restoring is the action the banner says the reader needs before
            this paper can be edited, filed or synced again; opening its PDF
            is a read-only look. A single primary button keeps that order
            visible instead of giving both the same weight. */}
        <button
          className="primary"
          onClick={onRestore}
          disabled={restoring}
          aria-busy={restoring || undefined}
        >
          {restoring ? t('恢复中…') : t('恢复')}
        </button>
        {doc.localPdf && (
          <button onClick={onOpenPdf}>
            {t('打开 PDF')}
          </button>
        )}
        <span className="grow" />
        {/* A tooltip is not reachable from the keyboard. The one irreversible
            command in this pane names its consequence in the accessibility
            tree too, the way the copy buttons and the status rows do. */}
        <span className="sr-only" id="trash-purge-detail">
          {t('不可恢复，云端记录也会一并删除')}
        </span>
        <button
          className="danger"
          onClick={onPurge}
          title={t('不可恢复，云端记录也会一并删除')}
          aria-describedby="trash-purge-detail"
        >
          {t('彻底删除')}
        </button>
      </div>
    </>
  )
}
