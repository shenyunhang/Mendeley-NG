import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { FAILURE, ignoreFailure } from '../../../shared/failures'
import { FIND_QUERY_DEBOUNCE_MS } from '../timing'
import { modalOwnsKeys } from '../keyboardScope'
import { findWalkDelta } from '../compositionKey'
import { isCaptureEscapePress } from '../compositionKey'
import { isComposingKey } from '../compositionKey'
import { MIN_FIND_QUERY_LENGTH, normaliseQuery } from '../searchScope'
import type { FindHit, TextRun } from '../pdfgeom'
import { findInPage } from '../pdffind'
import { BoundedPageTextCache, textRunChars } from '../pageTextCache'
import { shouldPublishFindHits } from '../findPublish'
import { createFindPublishBeat } from '../findPublishBeat'
import { appendFindHits } from '../findHitCap'
import { rememberRecentSearch } from '../recentSearches'
import { FIND_LANES, findWalkBatches, readFindBatch } from '../findLanes'
import { consumeOrderedBatches } from '../orderedBatchLanes'
import {
  answerBusy, answerHits, answerMatches, createFindScan, type FindScan, type ScanAnswer
} from '../findScan'

const NO_HITS: FindHit[] = []

interface FindOptions {
  pdf: PDFDocumentProxy | null
  numPages: number
  pageRef: MutableRefObject<number>
  docKey: string | undefined | null
  hitQuery?: string
  paneRef: MutableRefObject<HTMLDivElement | null>
  onJump: (n: number) => void
}

function useFindDiagnostics(findHits: FindHit[], findAt: number) {
  const findPageCount = useMemo(
    () => new Set(findHits.map((h) => h.page)).size,
    [findHits]
  )
  useEffect(() => {
    const d = document.documentElement.dataset
    d.findHits = String(findHits.length)
    d.findPages = String(findPageCount)
    d.findPage = findHits.length ? String(findHits[findAt]?.page ?? '') : ''
    return () => {
      delete d.findHits
      delete d.findPages
      delete d.findPage
    }
  }, [findHits, findAt, findPageCount])
}

export function usePdfFind(o: FindOptions) {
  const { pdf, numPages, pageRef, hitQuery, paneRef } = o
  const [findOpen, setFindOpen] = useState(false)
  const [findQ, setFindQ] = useState('')
  const [findAt, setFindAt] = useState(0)
  const [answer, setAnswer] = useState<ScanAnswer<string, FindHit> | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const findTerm = useRef('')
  const recent = useRef<string[]>([])
  const findRecent = recent.current
  const queryDriven = useRef(false)
  const textCache = useRef<BoundedPageTextCache<TextRun[]> | null>(null)
  const scan = useRef<FindScan<string, FindHit> | null>(null)
  const finishRef = useRef<(_q: string, _hits: FindHit[]) => void>(() => {})
  if (scan.current === null) {
    scan.current = createFindScan<string, FindHit>(setAnswer, (q, hits) => finishRef.current(q, hits))
  }

  // 同一个词可以跨文档存在。渲染时就隔离旧结果，不等被动清理。
  const docEpoch = useRef(0)
  const docKeySeen = useRef(o.docKey)
  if (docKeySeen.current !== o.docKey) {
    docKeySeen.current = o.docKey
    docEpoch.current += 1
  }
  const epoch = docEpoch.current
  const key = normaliseQuery(findQ)
  const findHits = answerHits(answer, key, docEpoch.current) ?? NO_HITS
  const findBusy = answerBusy(answer, key, docEpoch.current)
  const findPending =
    key.length >= MIN_FIND_QUERY_LENGTH && !answerMatches(answer, key, docEpoch.current)
  useFindDiagnostics(findHits, findAt)

  const focusFrame = useRef<number | null>(null)
  const cancelFocus = useCallback(() => {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current)
    focusFrame.current = null
  }, [])
  useEffect(() => () => {
    cancelFocus()
    scan.current?.cancel()
  }, [])
  const focusFind = useCallback(() => {
    focusFrame.current = null
    if (modalOwnsKeys(document)) return
    findInput.current?.focus()
  }, [])
  const openFind = useCallback(() => {
    cancelFocus()
    setFindOpen(true)
    focusFrame.current = requestAnimationFrame(focusFind)
  }, [cancelFocus, focusFind])

  useEffect(() => {
    const cache = new BoundedPageTextCache<TextRun[]>(textRunChars)
    textCache.current = cache
    scan.current?.cancel()
    cancelFocus()
    queryDriven.current = false
    setAnswer(null)
    const returning = !!paneRef.current && findInput.current === document.activeElement
    const prev = recent.current
    recent.current = rememberRecentSearch(prev, findTerm.current)
    findTerm.current = ''
    setFindQ('')
    setFindAt(0)
    setFindOpen(false)
    if (returning) paneRef.current?.focus()
    return () => {
      cache.retire()
      textCache.current = null
    }
  }, [o.docKey])

  const closeFind = useCallback(() => {
    cancelFocus()
    scan.current?.cancel()
    queryDriven.current = false
    const returning = !!paneRef.current && findInput.current === document.activeElement
    // 关闭后才执行的状态更新不能再读到清空后的词。
    const prev = recent.current
    recent.current = rememberRecentSearch(prev, findTerm.current)
    findTerm.current = ''
    setFindQ('')
    setFindAt(0)
    setFindOpen(false)
    if (returning) paneRef.current?.focus()
  }, [paneRef, cancelFocus])

  // 手动输入立即接管，不能让同一批更新中的外部清空或旧扫描抢回控制权。
  const setManualFindQ = useCallback<typeof setFindQ>((next) => {
    const value = typeof next === 'function' ? next(findTerm.current) : next
    if (value === findTerm.current) return
    scan.current?.cancel()
    queryDriven.current = false
    findTerm.current = value
    setFindAt(0)
    setFindQ(value)
  }, [])
  useEffect(() => {
    const raw = (hitQuery ?? '').trim()
    const q = normaliseQuery(raw)
    if (q.length < MIN_FIND_QUERY_LENGTH) {
      if (!queryDriven.current) return
      closeFind()
      return
    }
    if (raw !== findTerm.current) {
      scan.current?.cancel()
      setFindAt(0)
    }
    queryDriven.current = true
    findTerm.current = raw
    setFindQ(raw)
  }, [hitQuery, o.docKey, closeFind])

  const gotoHit = (i: number, list: FindHit[] = findHits) => {
    if (!list.length) return
    const at = ((i % list.length) + list.length) % list.length
    setFindAt(at)
    o.onJump(list[at].page)
  }
  finishRef.current = (_q, hits) => {
    if (!hits.length) return
    setFindOpen(true)
    // 从文献库带入的词只在阅读位置标记，只有手动查找才跳页。
    if (queryDriven.current) {
      const onThis = hits.findIndex((h) => h.page === pageRef.current)
      setFindAt(onThis >= 0 ? onThis : 0)
      return
    }
    gotoHit(0, hits)
  }

  const runFind = useCallback(async (q: string) => {
    const cache = textCache.current
    if (!cache || epoch !== docEpoch.current) return
    const needle = normaliseQuery(q)
    if (!pdf || needle.length < MIN_FIND_QUERY_LENGTH) {
      scan.current?.cancel()
      setFindAt(0)
      return
    }
    const s = scan.current!.start(needle, docEpoch.current)
    const all: FindHit[] = []
    const beat = createFindPublishBeat()
    let openedBar = false
    await consumeOrderedBatches(
      findWalkBatches(numPages),
      () => s.alive(),
      (batch) => readFindBatch(batch, (n) => findInPage(pdf, cache, n, needle), FIND_LANES),
      (batch, rows) => {
        if (!s.alive()) return true
        batch.forEach((n, i) => {
          const hits = rows[i]
          if (hits?.length) {
            appendFindHits(all, hits)
            beat.note(hits.length)
            if (queryDriven.current && !openedBar) {
              openedBar = true
              setFindOpen(true)
            }
          }
          // 批末页没有命中时，前几页的命中仍须按节奏发布。
          if (beat.shouldPublish(shouldPublishFindHits(n, numPages))) s.publish([...all])
        })
        return false
      }
    )
    if (!s.alive()) return
    s.finish(all)
  }, [pdf, numPages, epoch])

  // a query is worth a scan once the typing pauses; opening the bar is not a new query.
  useEffect(() => {
    if (!findOpen && !queryDriven.current) return
    const t = setTimeout(() => {
      if (findTerm.current !== findQ) return
      void runFind(findQ).catch((e) => {
        ignoreFailure(FAILURE.findScanOptional, e)
        if (epoch === docEpoch.current && findTerm.current === findQ) scan.current?.cancel()
      })
    }, FIND_QUERY_DEBOUNCE_MS)
    return () => {
      clearTimeout(t)
      scan.current?.cancel()
    }
  }, [findQ, runFind])

  // 结果增量发布不重装捕获监听。输入法、弹窗和其他面板优先。
  const gotoRef = useRef(gotoHit)
  gotoRef.current = gotoHit
  const findAtRef = useRef(findAt)
  findAtRef.current = findAt
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!paneRef.current) return
      if (modalOwnsKeys(document)) return
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || !!t.isContentEditable)
      const mine = !!t && paneRef.current.contains(t)
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        if (isComposingKey(e)) return
        if (typing && !mine) return
        if (!mine && !findOpen) return
        if (e.repeat) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        e.stopPropagation()
        cancelFocus()
        setFindOpen(true)
        focusFrame.current = requestAnimationFrame(() => {
          focusFind()
          if (findInput.current === document.activeElement) findInput.current?.select()
        })
        return
      }
      if (!findOpen) return
      if (isCaptureEscapePress(e)) {
        e.preventDefault()
        e.stopPropagation()
        closeFind()
        return
      }
      const delta = findWalkDelta({
        key: e.key,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        shiftKey: e.shiftKey,
        targetIsFindInput: t === findInput.current,
        targetIsMine: mine
      })
      if (delta !== null) {
        e.preventDefault()
        e.stopPropagation()
        gotoRef.current(findAtRef.current + delta)
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [findOpen, closeFind])

  return {
    findOpen, openFind, closeFind, setFindOpen, findInput, findRecent,
    findQ, setFindQ: setManualFindQ, findHits, findAt, setFindAt,
    findBusy, findPending, gotoHit, runFind
  }
}
