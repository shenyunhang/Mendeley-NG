import { ignoreFailure, FAILURE } from '../../../shared/failures'
import { accentTextFor } from '../../../shared/accentText'
import { restoredFontSize } from '../../../shared/fontSize'
import { nextFontSize } from '../../../shared/fontStep'
import { writeConfig } from '../configWrite'
import { raceWithTimeout, unresponsiveIpcError } from '../ipcTimeout'
import { createThemeAnswer } from '../themeAnswer'
import { boundedLocalRead } from '../boundedLocalRead'
import { failureDetail } from '../actionFailure'
import { IPC_STATUS_TIMEOUT_MS } from '../timing'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SavedSearch, SavedView } from '../../../shared/types'
import {
  DEFAULT_FT_PAGES,
  DEFAULT_LANGUAGE,
  DEFAULT_PDF_TEMPLATE,
  DEFAULT_SKY_MODE,
  DEFAULT_THEME,
  FULL_TEXT_ALL_PAGES,
  restoredSkyMode,
  type Language,
  type SkyMode,
  type SystemTheme,
  type Theme
} from '../../../shared/types'
import { restoredPageBudget } from '../../../shared/fullTextPages'
import {
  DEFAULT_SORT,
  migrateCols,
  normaliseSort,
  type ColKey,
  type SortKey
} from '../columns'
import { DEFAULT_CITE_STYLE, isCiteStyle, type CiteStyle } from '../cite'
import { restoreRecentSearches } from '../recentSearches'
import {
  DEFAULT_LEFT_W,
  DEFAULT_RIGHT_PCT,
  clampLeft,
  clampRight
} from '../panes'
/** The font sizes the toolbar can step between, shared with the restore rule
 *  and with the config write policy so a broken file cannot paint 500px. */


/**
 * Everything that is written to disk and read back at startup.
 *
 * One hook, because the whole point of these values is that they survive the
 * app: the columns the reader laid out, the sort they pressed into, the pane
 * they dragged, the theme and the type size.  They have no behaviour in
 * common beyond that — they do not move together and nothing derives one from
 * another — so the hook is a bag of state and setters and stays honest about
 * being one rather than pretending to be a model.
 *
 * Writing is not centralised on purpose.  Each caller writes the one key it
 * changed (`setConfig({ sort: next })`), which is a file write of one line
 * rather than of the whole object, and which cannot clobber a key another
 * part of the app changed a moment earlier.  A `save()` that wrote everything
 * from a snapshot would be simpler to call and would quietly undo the last
 * thing the reader did somewhere else.
 *
 * The setters are handed out rather than wrapped for the same reason: the
 * handlers in `App` each have their own idea of which keys a change touches,
 * and a hook that guessed would be wrong half the time.
 */
export function useConfig() {
  const [pdfDir, setPdfDir] = useState('')
  const [saved, setSaved] = useState<SavedSearch[]>([])
  const [recentSearches, setRecentSearches] = useState<string[]>([])
  const [views, setViews] = useState<SavedView[]>([])
  const [cols, setCols] = useState<ColKey[]>(() => migrateCols(undefined))
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(DEFAULT_SORT)
  // widths the reader has dragged to; empty until something is dragged, so a
  // column that was never touched keeps the track its definition gives it
  const [colWidths, setColWidths] = useState<Record<string, number>>({})
  const [nameTemplate, setNameTemplate] = useState(DEFAULT_PDF_TEMPLATE)
  const [citeStyle, setCiteStyle] = useState<CiteStyle>(DEFAULT_CITE_STYLE)
  const [dupeIgnores, setDupeIgnores] = useState<string[][]>([])
  const [syncOnStart, setSyncOnStart] = useState(true)
  const [syncPdfsOnSync, setSyncPdfsOnSync] = useState(true)
  const [ftPages, setFtPages] = useState(DEFAULT_FT_PAGES)
  /**
   * Pane widths.  The folder tree is a fixed width, because a tree does not
   * get wider when the window does; the reader is a share of the window,
   * because that is exactly what it should follow.  Both are remembered.
   */
  const [leftW, setLeftW] = useState(DEFAULT_LEFT_W)
  const [rightPct, setRightPct] = useState(DEFAULT_RIGHT_PCT)
  const [theme, setTheme] = useState<Theme>(DEFAULT_THEME)
  const [skyMode, setSkyMode] = useState<SkyMode>(DEFAULT_SKY_MODE)
  /** Continuous scrolling is a reading habit, not a per-document decision, so
   *  it belongs with the other remembered preferences. The reader used to ask
   *  for the whole config again on every mount just to read this one flag,
   *  which meant a main-process JSON parse every time the right pane switched
   *  between details and PDF. */
  const [pdfContinuous, setPdfContinuous] = useState(false)
  /** What the OS is using right now.  matchMedia answers immediately, before
   *  the main-process IPC round trip, and keeps a plain browser preview in
   *  step as well. */
  const [systemTheme, setSystemTheme] = useState<SystemTheme>(() => ({
    dark:
      typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true,
    accent: null
  }))
  const [language, setLanguage] = useState<Language>(DEFAULT_LANGUAGE)
  const [fontSize, setFontSize] = useState(15)
  /**
   * The type size as a ref as well as state.  The keyboard handler is
   * installed once, so stepping from 15 to 16 has to read the size it is
   * stepping from somewhere that is not a stale closure.
   */
  const fontRef = useRef(15)
  /** False until the disk has answered.  Persistence hooks stay disabled
   *  until then, or the hydrate itself would be written straight back. */
  const [configHydrated, setConfigHydrated] = useState(false)
  /** The tab bar as it was read from disk, kept apart from the live one: the
   *  app restores it once, after both this config and the library have
   *  answered. Later changes to the live tabs never rewrite this value. */
  const [restoredOpenPapers, setRestoredOpenPapers] = useState<{
    ids: string[]
    activeId: string | null
  } | null>(null)

  useEffect(() => {
    // `configHydrated` is the gate that turns persistence on. If the tree
    // goes away while the read is in flight, neither the eighteen writes nor
    // that gate should land after unmount.
    let dead = false
    // `configHydrated` gates every persistence effect, the restored tabs and
    // the quiet start-up pull. An invoke with no ceiling used to hold that
    // gate at false for the whole session: the app looked ordinary, but
    // nothing the reader changed was ever written back. A late answer still
    // cannot land because `dead` is checked inside the `then`.
    raceWithTimeout(
      window.api.getConfig(), IPC_STATUS_TIMEOUT_MS,
      () => unresponsiveIpcError(IPC_STATUS_TIMEOUT_MS)
    ).then((c) => {
      if (dead) return
      setPdfDir(c.pdfDir)
      setSaved(c.savedSearches ?? [])
      // The terms come from a file the reader can edit. Keep only the short,
      // distinct, ordered ones the input can actually offer as suggestions.
      setRecentSearches(restoreRecentSearches(c.recentSearches))
      setViews(c.views ?? [])
      setCols(migrateCols(c.cols))
      // how the reader left the list is part of how they read it; going back
      // to newest-first on every start undid the one press that matters most
      // right after opening the app
      setSort(normaliseSort(c.sort))
      if (c.colWidths) setColWidths(c.colWidths)
      if (c.pdfNameTemplate) setNameTemplate(c.pdfNameTemplate)
      if (isCiteStyle(c.citeStyle)) setCiteStyle(c.citeStyle)
      // entries with fewer than two papers are not a group and cannot have
      // been one: the filter also throws away anything a hand edited into the
      // file, which is better than carrying it into a comparison that would
      // then never match
      setDupeIgnores((c.dupeIgnores ?? []).filter((e) => Array.isArray(e) && e.length > 1))
      // on unless it was switched off: a library that is only refreshed when
      // somebody remembers to press the button is a library that is stale by
      // whatever was done on the other machine
      setSyncOnStart(c.syncOnStart !== false)
      setSyncPdfsOnSync(c.syncPdfsOnSync !== false)
      // The guard stays: a malformed value should not even schedule a state
      // write (152). Zero is a real value now -- the all-pages budget -- so
      // an explicitly stored 0 goes through the same rule the index builder
      // uses, just as a positive number does (see 161 / 163). A config that
      // explicitly says 3 keeps saying 3: only the default changed.
      if (typeof c.ftPages === 'number' && c.ftPages >= FULL_TEXT_ALL_PAGES)
        setFtPages(restoredPageBudget(c.ftPages))
      if (typeof c.paneLeft === 'number') setLeftW(clampLeft(c.paneLeft))
      if (typeof c.paneRight === 'number') setRightPct(clampRight(c.paneRight))
      setTheme(
        c.theme === 'dark' || c.theme === 'light' || c.theme === 'system'
          ? c.theme
          : DEFAULT_THEME
      )
      setSkyMode(restoredSkyMode(c.skyMode))
      if (typeof c.pdfContinuous === 'boolean') setPdfContinuous(c.pdfContinuous)
      // An old config has no language at all; it must keep showing Chinese
      // rather than silently switching the whole interface.
      setLanguage(c.language === 'en' ? 'en' : 'zh')
      if (c.fontSize !== undefined) {
        // The stepper already clamps, but a config.json edited by hand or
        // left half written by an older build did not go through it.
        const restored = restoredFontSize(c.fontSize)
        fontRef.current = restored
        setFontSize(restored)
      }
      setRestoredOpenPapers({
        ids: c.openPaperIds ?? [],
        activeId: c.activePaperId ?? null
      })
    }).catch((e: unknown) => {
      // The defaults in state are already a usable config.  A failed or
      // unresponsive read is not a reason to leave persistence disabled
      // forever, and it is not a banner on start-up either: the detail is
      // for the console, and `finally` still opens the gate.
      console.warn('[mendeley-ng] getConfig:', e)
    }).finally(() => { if (!dead) setConfigHydrated(true) })
      // `.catch` covers the hydrate callback and the timed-out invoke, but a
      // `.finally` returns a *derived* promise of its own. Naming its tail
      // keeps one failed gate write from reaching the window's
      // unhandledrejection banner as if the library had been touched.
      .catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
    return () => { dead = true }
  }, [])

  // one knob scales the whole UI, because every size in styles.css is in rem
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--ui-fs', fontSize + 'px')
    // The theme effect below already owns its cleanup; these three global
    // <html> writes are the same shape. React runs cleanup and the next effect
    // in one passive flush, so removing them cannot flash, while an HMR
    // replace or a remount without this hook no longer inherits a font size,
    // a sky or a language it never asked for.
    return () => { root.style.removeProperty('--ui-fs') }
  }, [fontSize])

  useEffect(() => {
    // Do not flash or load a sky for someone who previously turned it off.
    if (configHydrated) document.documentElement.dataset.skyMode = skyMode
    return () => { delete document.documentElement.dataset.skyMode }
  }, [configHydrated, skyMode])

  // index.html ships with lang="zh-CN"; screen readers, spell check and CJK
  // font fallback all read the attribute, so an English session has to move it.
  useEffect(() => {
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'
    return () => { document.documentElement.lang = 'zh-CN' }
  }, [language])

  // The OS appearance can change while the app is open.  The IPC push also
  // carries the accent colour, which Chromium cannot see on its own;
  // matchMedia is the immediate answer for light/dark and the fallback for
  // any host without a preload bridge.
  useEffect(() => {
    // The one-shot IPC read and the two subscriptions are both alive here.
    // A late read answer must not land after unmount, or overwrite a newer
    // appearance (accent included) that a push or matchMedia already set.
    let dead = false
    let off: (() => void) | undefined
    const answer = createThemeAnswer<SystemTheme>()
    try {
      // A lost channel used to leave the OS appearance unread for the whole
      // session on a dark system, with a silent catch that could not even be
      // diagnosed. matchMedia still answers immediately; a timed-out read
      // returns `null` and leaves that answer in place.
      void boundedLocalRead<SystemTheme | null>(
        window.api.getSystemTheme(), null,
        (e) => console.warn('[mendeley-ng] system theme read:', failureDetail(e))
      ).then((s) => {
        if (dead || !s) return
        const accepted = answer.read(s)
        if (accepted) setSystemTheme(accepted)
      }).catch((e: unknown) => ignoreFailure(FAILURE.optionalReadTail, e))
      off = window.api.onSystemTheme((s) => {
        if (dead) return
        answer.observe()
        setSystemTheme(s)
      })
    } catch {
      /* plain browser preview: matchMedia below still follows the OS */
    }
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    const onMq = (e: MediaQueryListEvent) => {
      // The third live answer in this effect. An OS change arriving across
      // the unmount/remount edge must not advance the theme answer or write
      // appearance into a tree that has already been disposed.
      if (dead) return
      answer.observe()
      setSystemTheme((s) => ({ ...s, dark: e.matches }))
    }
    mq?.addEventListener?.('change', onMq)
    return () => {
      dead = true
      answer.dispose()
      off?.()
      mq?.removeEventListener?.('change', onMq)
    }
  }, [])

  // Only two palettes exist in CSS.  'system' resolves to one of them rather
  // than adding a third set of --bg-2 / --fg definitions (those are mirrored
  // into the OS title bar and guarded by tests).  The system accent is an
  // inline override: every accent-derived token is a color-mix() of --accent,
  // so one write recolours selections, focus rings, links and badges.
  useEffect(() => {
    const root = document.documentElement
    const resolved: 'dark' | 'light' =
      theme === 'system' ? (systemTheme.dark ? 'dark' : 'light') : theme
    if (resolved === 'light') root.dataset.theme = 'light'
    else delete root.dataset.theme
    // The OS accent recolours every color-mix() wash, but the palette's
    // --accent-text ink is a fixed value calibrated against one wash. Write
    // the ink that goes with this accent in the same effect (and remove both
    // together), or badges, primary buttons and star marks drop below 4.5:1
    // on exactly the machines that opted into the system accent. An accent
    // with no readable ink keeps the palette's own accent instead.
    const accent = theme === 'system' ? systemTheme.accent : null
    const ink = accent ? accentTextFor(accent, resolved === 'dark') : null
    if (accent && ink) {
      root.style.setProperty('--accent', accent)
      root.style.setProperty('--accent-text', ink)
    } else {
      root.style.removeProperty('--accent')
      root.style.removeProperty('--accent-text')
    }
    // The `else` arm covers an effect *re-run*, not an unmount. Without a
    // cleanup, an HMR replace or a remount without this hook would inherit
    // the previous machine's OS accent and its calibrated ink on the global
    // <html>, together with a light-theme dataset the new tree never asked
    // for. React runs cleanup and the next effect in one passive flush, so
    // removing the same three writes here cannot flash between palettes.
    return () => {
      delete root.dataset.theme
      root.style.removeProperty('--accent')
      root.style.removeProperty('--accent-text')
    }
  }, [theme, systemTheme])

  const bumpFont = useCallback((d: number) => {
    // A held Ctrl+= at the largest size used to answer every auto-repeat with
    // a render and a config write for the size already on screen. `null` is
    // the rule's way of saying there is no step to take here.
    const next = nextFontSize(fontRef.current, d)
    if (next === null) return
    fontRef.current = next
    setFontSize(next)
    void writeConfig({ fontSize: next })
  }, [])

  return {
    pdfDir,
    setPdfDir,
    saved,
    setSaved,
    recentSearches,
    setRecentSearches,
    views,
    setViews,
    cols,
    setCols,
    sort,
    setSort,
    colWidths,
    setColWidths,
    nameTemplate,
    setNameTemplate,
    citeStyle,
    setCiteStyle,
    dupeIgnores,
    setDupeIgnores,
    syncOnStart,
    setSyncOnStart,
    syncPdfsOnSync,
    setSyncPdfsOnSync,
    ftPages,
    setFtPages,
    leftW,
    setLeftW,
    rightPct,
    setRightPct,
    theme,
    setTheme,
    skyMode,
    setSkyMode,
    pdfContinuous,
    setPdfContinuous,
    language,
    setLanguage,
    fontSize,
    bumpFont,
    configHydrated,
    restoredOpenPapers
  }
}
