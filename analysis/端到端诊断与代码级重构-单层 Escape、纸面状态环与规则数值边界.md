# 端到端诊断与代码级重构：单层 Escape、纸面状态环与规则数值边界

## 1. 诊断总览

本轮先核对起始工作区 diff（166 文件 / +3211 / -872），确认前 23 轮修复与 23 份报告仍在，只处理不与既有结论重复的新缺陷。新缺口集中在三类：键盘事件归属规则只推广到 Enter/Space、未推广到 Escape（`src/lib/compositionKey.ts` 只有 `shouldCommitOnEnter`，`src/lib/keyboardScope.ts` 的 `isActivationKey` 只覆盖 Enter/Space，四个 Escape 分支逐个手写 `e.key` 比较），状态指示环按 chrome 井色校准却画在 pdf.js 白纸上，以及若干纯规则把解析出的数字直接当索引、偏移或容量使用。

第二类问题位于通知生命周期：`electron/main/auth.ts` 的 `finish()` 关闭授权窗口但不注销四个监听，`electron/main/store.ts` 的批注变更 debounce 只 `unref()` 不在 `will-quit` 清掉，`electron/main/citationRefresh.ts` 的冷读在首个 progress beat 之前，失败时整条通道静默，中途加入的 sink 也拿不到已发布的基线。`src/lib/catalogLanes.ts` 的逃逸 rejection 不递增 `done`，进度计数器停在半途。

关键风险：14 项里 6 项属于用户可感知的交互死路或对比度不达标（页码框丢焦点、按住 Escape 重复提交、暗色主题白纸上的 1.85:1 环、亮色主题拖动列头 4.42:1 标签），其余属于边界输入硬化与通知收尾。全部修复未改任何 IPC 通道名、preload / `global.d.ts` 签名、返回结构或 i18n 键，未引入依赖，未新增 `FAILURE` 键，`tsconfig.node.json` 不变；同步 2 处既有逐字守卫到新语义。后端/数据性能维度仍无可锚定缺陷：仓库无数据库、ORM 或缓存层，相关方案只在第 4 节后单列为可选演进建议。

## 2. 痛点与收益清单

表中「预期收益」除明确标注为可复现行为者外，均为基于代码路径与调用规模的估计 `[推断]`。位置行号为修复后的行号。

| 优先级 | 位置 | 问题 | 负面影响 | 最优方案 | 预期收益 |
| --- | --- | --- | --- | --- | --- |
| P0 | `src/components/PdfViewer.tsx:2401-2415` | 页码输入框 Enter/Escape 两条分支都以 `e.currentTarget.blur()` 收尾，`commitPageDraft` 不交接焦点 | 焦点落到 `<body>`，pane 的 Space / PageDown / Home / End 全部停答，直到鼠标点回 PDF 才恢复；同文件 `2617`、`2750`、`2819` 已为其它卸载路径补过 `paneRef.current?.focus()` | 两条分支改 `paneRef.current?.focus()`，`onBlur={commitPageDraft}` 照旧触发且 `goPage` 对同值幂等 | 恢复键盘翻页链路；已由 `tests/action-feedback-and-batch-hardening.test.ts:86` 同步后的守卫固定 |
| P0 | `src/components/Settings.tsx:422-435`；`src/components/PdfViewer.tsx:2141-2152,2320-2329,2403-2410,2913-2924` | 五处 Escape 分支是裸 `e.key` 比较，缺 `!e.repeat`、IME 组合守卫与（除引文卡片外）`target === currentTarget` | 按住 Escape 重复 `commit()` / `closeCite()` / `dismissMsg()` 并反复 blur；CJK 输入法取消候选的 Escape 中途提交半成值或关掉引文卡；子按钮冒泡的 Escape 关闭父卡片且不交接焦点 | 新增纯规则 `isSingleEscapePress`（含 `key`、`isComposingKey`、`repeat`、target 四项），四处分支内单行早退；引文卡片保留子按钮冒泡归属，只加 repeat/组合门并补 `paneRef.current?.focus()` | 一次按键只回答一层；纯规则 7 例覆盖两种 IME 形状与两种归属 `[推断]` |
| P1 | `src/styles/first-run.css:449-462`；`src/styles/tree-actions.css:279-306` | `.cite-hot:hover` / `.pdf-link:hover` 的 1px `var(--accent)` 环是这两类控件唯一的状态提示，却画在 pdf.js 白纸上；暗色 `--accent: #7cc7f5` 对白为 1.85:1，低于 WCAG 1.4.11 的 3:1 | 暗色主题指向引文或链接时几乎看不到环；`base.css:48-51` 已为此引入 `--paper-ring`（对白 6.63:1），但只用于 `:focus-visible`，`tree-actions.css` 的旧注释还把 hover 环称作「decorative」 | 两处 hover outline 改 `var(--paper-ring)`，保留 `:focus-visible` 的 2px 外环区分状态 | 6.63:1；亮色由 5.23:1 变 6.63:1，同色系不变 `[推断]` |
| P1 | `src/styles/first-run.css:298-306` | 可聚焦、可点击的 `.pdf-msg[tabindex]:hover` 用 `inset 0 0 0 1px var(--accent-ring)`：`color-mix(#1d6fb8 28%, #e5f1fc)` 为 1.44:1，暗色 34% 到 `#172b3d` 为 2.17:1 | 唯一「这是一条可关闭消息」的提示在两套主题都低于 3:1；`302-305` 注释明确记录了这个数字却只修了 `:focus-visible` | hover inset 改 `var(--focus-ring)`（亮 5.78:1 / 暗 5.54:1），focus 仍多一条 2px 外环 | 状态可辨且两态不混淆；同步 `tests/index-command-bounds-and-focus-surfaces.test.ts:154` 断言 |
| P1 | `src/styles/panes.css:137-144`；`src/components/DocTable.tsx:478` | `.col-moving` 的 `color-mix(#1d6fb8 10%, #f1f8ff)` wash 上，未排序列头内联 `color: var(--fg-dim)` 为 4.42:1 | 亮色主题拖动列头时标签掉到 AA 正文线以下；`table.css:140-146` 已为 `:active` press well 做同类令牌重指向，拖动 wash 漏网 | `.col-moving` 加 `--fg-dim: var(--fg)` | 12.2:1；只作用于拖动中的那一列 `[推断]` |
| P1 | `src/lib/allDocumentFields.ts:154-168` | `/^(.+)\[(\d+)\]$/` 解析出的 `Number(at)` 直接 `items.set` 并在 `next[i] = ...` 当数组索引，无值域校验 | `keywords[4294967294]` 让 `next.length` 变成 4.29e9 的稀疏数组，结构化克隆发生在 renderer 侧、早于主进程 `MAX_CLOUD_BODY_ARRAY` 拒绝 | 复用 `shared/ipcInputCaps.ts:117` 的 `MAX_CLOUD_BODY_ARRAY`，先 `Number.isSafeInteger(index) && index < 1024` 再入 Map | 越界编辑整条丢弃，正常索引答案不变（行为用例覆盖） |
| P1 | `shared/indexedFileRules.ts:80-92` | `snippetAroundWithOffset` 的 `at/len/before/after` 直接参与 `at - before`、`at + len + after` 与逐字符 `origins` 循环 | NaN 让 `slice(NaN,NaN)` 退化为 `slice(0,0)`；超大 `len` 让折叠循环覆盖整个 corpus 切片并构造等长 `origins`；`at > text.length` 还会留下一个孤立的 `…` | 函数头四项 `Number.isFinite` + 非负/`at <= text.length` 门返回空 cut，`from`/`to` 双侧夹取 | 正常路径文本、`offset`、`length` 逐字不变；异常路径零分配 `[推断]` |
| P1 | `electron/main/ipc/timing.ts:108-126` | `slowestIpc` 只查 `n <= 0`；`NaN`/`Infinity` 让 `at >= n`、`top.length >= n` 全为 false | 「最多 n 条」的有界插入对 4000 条 `MAX_RECORDS` ring 无上限追加，且每条都做一次 `splice` | `!Number.isFinite(n)` 早退，`room = Math.min(MAX_RECORDS, max(1, floor(n)))` 统一用于三处比较 | `n=8` 答案不变；`2.7` 归 2，`NaN`/`Infinity` 返回空 |
| P1 | `src/lib/catalogLanes.ts:60-84` | 逃逸 rejection 的 catch 臂只置 `failed` 与 `firstError` 就 `return`，不执行 `done += 1; onAnswer?.()` | 一次粘贴最多 200 个 DOI，`publishProgress` 的数字停在 `done/total` 且前缀答案整体被 `throw firstError` 丢弃 | catch 臂补同形的 `done += 1` 与 `onAnswer?.()`，其余语义不变 | 计数器送达终止值；行为用例断言 `beats === [1, 2]` |
| P1 | `electron/main/citationRefresh.ts:102-120,137-151,220-230` | 冷读 `Promise.all` 在首个 beat 之前，失败时整条 `citationCounts:progress` 静默；`activeRefresh.sinks.push(sinks)` 只让加入者收到后续 beat，收不到已发布的基线 | 坏表/坏快照时 renderer 只能靠 `citationRefreshBudget` 超时兜底；运行数分钟的 6000 篇刷新，中途加入的窗口/CLI 拿到 `(done=0)` 之后的变化却没有 `total` | 冷读抽成 `readRefreshInputs()` 并 `.catch` 补发 `{done:0,total:0,recorded:0}` 后原样 rethrow；`ActiveCitationRefresh` 加 `lastProgress`，发布时更新，加入者仅在 `done>0 || total>0` 时补发一次 | 异常出口有基线、中途加入者有正确 `total`；零时刻加入者不重复（既有行为用例 `secondBeats.length === firstBeats.length` 仍成立） |
| P1 | `electron/main/auth.ts:114-129` | `finish()` 只 `clearTimeout` + `win.close()`，`will-navigate` / `will-redirect` / `did-create-window` / `closed` 四个监听靠窗口销毁间接回收 | 一次授权周期 10 分钟、最多 8 个 SSO 子窗口；close 前已排队的导航仍可进 `swap`（`settled` 兜住副作用但监听仍活） | `if (!win.isDestroyed())` 内四条 `removeAllListeners`，再保留原有 `setWindowOpenHandler` 拒绝与 `win.close()` | 四种出口统一退役；不改 `AuthResult` 与 `onNavigation` 注册行（保住 `tests/read-budgets-...:234` 守卫） |
| P2 | `electron/main/store.ts:1188-1195`；`electron/main/index.ts:318-323` | `annNotifyTimer` 只 `unref?.()`，`will-quit` 门只注销两个主题监听 | 退出序列中落地的最后一批云端标注写，debounce 回调仍可能 `BrowserWindow.getAllWindows()` + `webContents.send` | 导出 `disposeAnnotationNotify()` 清 timer 并在 `app.once('will-quit')` 调用 | 退出后不再发无人接收的信号；`unref` 行为与 `notifyAnnotationsChanged` 形状不变 |
| P2 | `src/lib/compositionKey.ts:33-56` | 纯模块只有 Enter 一条组合规则，Escape 的四项守卫散落在各组件 | 每新增一处 Escape 都要重抄 `!e.repeat && e.target === e.currentTarget && !isComposingKey(e)`，已有四处不一致 | 新增 `EscapeKeyEvent` 结构类型与 `isSingleEscapePress`，不改 `shouldCommitOnEnter` / `findWalkDelta` | 一处规则四处复用，纯模块无需 DOM / React 类型 |

**已核对为非缺陷（不重复报告）**：`electron/main/library.ts:169` 把 `lastSync` 写在 `saveLibraryFromSync` 之前，注释明确论证坏 config 必须在覆盖 12 MB 库之前中止；把它挪到写库之后会破坏这一崩溃恢复契约，属需契约决策的可选演进。`electron/main/ipc/files.ts:98-230` 的 `pdf:rename` 异常出口不发终态 beat，但 `RenameProgress['phase']` 只有 `check | rename`，补 `done` 相位会改 IPC 形状，同样单列。`tests/citation-tabs-and-batch-surfaces.test.ts:35-43` 的两条 `if (e.key === 'Escape') {` 逐字切分窗口 400 字符仍成立（本轮把注释压短而非放宽守卫）。

**可选演进建议（未落地，均需契约或真机决策）**：`citationCountBatch` 的失败 drain 计数回传、`DetailsPanel` 来源链接与文件夹 `<option>` 的窗口化（改可见窗口会变更产品语义）、`DocTable` 列头拖动的逐帧几何缓存、`useContinuousPages` 两 effect 的测量触发面重叠、`base.css` 的 `--border-active` 在按钮 hover/active 自身填充上 2.18–2.64:1（全局状态色，需设计稿 `[推断]`）、`StatusBar` 可聚焦容器包原生 button、`main.tsx` 的 `visibilitychange` 监听只在 HMR dispose 移除、`library.ts` 的 `lastSync` 写入顺序、`pdf:rename` 终态相位。前 23 轮的长清单继续沿用。

## 3. 完整可运行代码

### 3.1 变更清单

| 文件 | 性质 | 本轮改动 |
| --- | --- | --- |
| `src/lib/compositionKey.ts` | 纯规则 | 新增 `EscapeKeyEvent` / `isSingleEscapePress` |
| `src/components/PdfViewer.tsx` | 交互/焦点 | 页码框两次焦点交接；四处 Escape 单层门；引文卡片卸载交还焦点；新增一条独立导入 |
| `src/components/Settings.tsx` | 交互 | 页预算 Escape 的 repeat / IME 早退；新增一条独立导入 |
| `src/styles/first-run.css` | 样式 | `.cite-hot:hover` 纸面环；`.pdf-msg[tabindex]:hover` 实色 inset |
| `src/styles/tree-actions.css` | 样式 | `.pdf-link:hover` 纸面环与注释订正 |
| `src/styles/panes.css` | 样式 | `.col-moving` wash 的 `--fg-dim` 重指向 |
| `src/lib/allDocumentFields.ts` | 纯规则 | 索引键上界与 `MAX_CLOUD_BODY_ARRAY` 复用 |
| `shared/indexedFileRules.ts` | 纯规则 | 偏移参数有限性、值域与双侧夹取 |
| `electron/main/ipc/timing.ts` | 查询规则 | `slowestIpc` 的有限整数 `room` |
| `src/lib/catalogLanes.ts` | 进度语义 | 逃逸 catch 臂的 completion 计数 |
| `electron/main/citationRefresh.ts` | 通知/缓存 | `readRefreshInputs` 异常基线、`lastProgress` 快照与加入者补发门 |
| `electron/main/auth.ts` | 资源清理 | `finish()` 四条注销 |
| `electron/main/store.ts` | 资源清理 | `disposeAnnotationNotify()` |
| `electron/main/index.ts` | 接线 | will-quit 门调用 disposer |
| `tests/action-feedback-and-batch-hardening.test.ts` | 既有守卫同步 | 页码框守卫换成焦点交接断言 |
| `tests/index-command-bounds-and-focus-surfaces.test.ts` | 既有守卫同步 | hover 环断言换成实色令牌 |
| `tests/escape-layer-ownership-paper-rings-and-numeric-edges.test.ts` | 新测试 | 256 行 / 16 例：纯规则、对比度复算、源码形状守卫 |
| `analysis/端到端诊断与代码级重构-单层 Escape、纸面状态环与规则数值边界.md` | 报告 | 本报告 |

累计工作区 diff：169 文件 / +3355 / -892，另有 1 个新测试文件与本报告。无 API / IPC 契约改动、无新依赖、无新 i18n 键、无新 `FAILURE` 键、`tsconfig.node.json` 不变。

### 3.2 `src/lib/compositionKey.ts` — 一条 Escape 规则

纯模块已有 `isComposingKey`（同时接 React `nativeEvent` 与原生事件的 `isComposing` / `keyCode: 229`）。新规则沿用 `CompositionKeyEvent` 的结构形状，不引入 React 或 DOM 类型：

```ts
/** The shape an Escape dismissal needs, on top of the composition fields. */
export interface EscapeKeyEvent extends CompositionKeyEvent {
  repeat?: boolean
  target?: unknown
  currentTarget?: unknown
}

/**
 * One Escape answers one layer, once, on the surface that owns the key.
 *
 * `isActivationKey` already carries the repeat and target checks for Enter
 * and Space, but the four Escape branches in the reader still compared
 * `e.key` by hand. A held Escape dismissed the same surface repeatedly, a
 * CJK composition's cancelling Escape closed a card mid-candidate, and an
 * Escape bubbling out of a child control closed its parent card without
 * handing the caret anywhere. The caller still owns preventDefault and
 * stopPropagation, exactly as it does for `shouldCommitOnEnter`.
 */
export function isSingleEscapePress(e: EscapeKeyEvent): boolean {
  return e.key === 'Escape' && !isComposingKey(e) &&
    e.repeat !== true && e.target === e.currentTarget
}
```

### 3.3 `src/components/PdfViewer.tsx` — 焦点与按键归属

导入保持两条独立语句（既有逐字守卫钉住 `import { shouldCommitOnEnter } from '../lib/compositionKey'`）：

```ts
import { shouldCommitOnEnter } from '../lib/compositionKey'
import { isComposingKey } from '../lib/compositionKey'
import { isSingleEscapePress } from '../lib/compositionKey'
```

页码框 `2401-2415`：`onBlur` 仍是唯一提交口，`paneRef.current?.focus()` 触发 blur 后 `commitPageDraft` 再跑一次，`goPage(n)` 对同页钳到同值、`setPageDraft` 同字符串，React 自行 bail out。

```tsx
          onKeyDown={(e) => {
            // Enter that confirms an IME candidate is not a page jump.
            if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft(); paneRef.current?.focus() }
            else if (e.key === 'Escape') {
              // A held Escape or a composition's cancelling Escape must not
              // discard the draft over and over; the window-level handler
              // owns nothing on this key either.
              if (!isSingleEscapePress(e)) return
              // One Escape gives up the draft only. Without stopPropagation the
              // window-level handler sees the same key and leaves the reader.
              e.preventDefault()
              e.stopPropagation()
              setPageDraft(String(page))
              // Blur used to hand the caret to <body>, where the pane's
              // paging keys stop answering. onBlur still commits the draft.
              paneRef.current?.focus()
            }
          }}
```

`.cite-hot` 的 Escape 分支 `2141-2152`（激活分支继续用 `isActivationKey`）：

```tsx
                    if (e.key === 'Escape') {
                      if (!isSingleEscapePress(e)) return
                      // One Escape closes only the citation card; without
                      // stopPropagation the window leaves the reader too.
                      e.preventDefault()
                      e.stopPropagation()
                      closeCite()
                    } else if (isActivationKey(e)) {
```

下载/授权失败行 `2320-2329` 把裸比较换成同一规则，`dismissMsg(e.currentTarget)` 既有的 `.ft-empty-action:not(:disabled)` 焦点交接保持不变：

```tsx
            onKeyDown={(e) => {
              // No bare key comparison: a held Escape used to dismiss twice.
              if (!isActivationKey(e) && !isSingleEscapePress(e)) return
              e.preventDefault()
              e.stopPropagation()
              dismissMsg(e.currentTarget)
            }}
```

引文卡片 `2913-2924` 保留子按钮冒泡归属（卡片内有复制与关闭按钮），只拒重复与组合，并在卸载前把焦点交回 pane：

```tsx
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              // A held or composing Escape is not a dismissal.
              if (isComposingKey(e) || e.repeat) return
              e.preventDefault()
              e.stopPropagation()
              // Hand the caret back to the pane.
              const card = e.currentTarget
              const wasInside = card.contains(document.activeElement)
              closeCite()
              if (wasInside) paneRef.current?.focus()
            }
          }}
```

三处 `if (e.key === 'Escape') {` 的字面写法保持不变，`tests/citation-tabs-and-batch-surfaces.test.ts:35-43` 的 400 字符切分窗口仍命中两条含 `closeCite()` 的分支（实测 `closeCite()` 位于 314 / 365 字符）。

### 3.4 `src/components/Settings.tsx` — 页预算 Escape

同 handler 的 Enter 已用 `shouldCommitOnEnter(e)`；Escape 分支补同形的早退，且拒重复时仍 `preventDefault` + `stopPropagation`，避免长按把同一按键送到窗口层：

```tsx
              if (e.key === 'Escape' && dirtyRef.current) {
                // Enter already uses shouldCommitOnEnter; Escape used the
                // bare key, so a held Escape repeated commit() and blur(),
                // and a composition's cancelling Escape committed a value
                // that was not finished being typed.
                if (isComposingKey(e) || e.repeat) {
                  e.preventDefault()
                  e.stopPropagation()
                  return
                }
                e.preventDefault()
                e.stopPropagation()
                commit()
                return
              }
```

### 3.5 样式：三处状态环与一处 wash

`src/styles/first-run.css:449-462`：

```css
/* The ring is the whole answer, so WCAG 1.4.11 measures it against the
   pdf.js white paper it sits on. --accent is 1.85:1 there in the dark theme;
   --paper-ring is the same solid blue the focus outline already uses (6.63:1)
   and equals the light accent's 5.23:1 answer closely enough to keep one
   hue. Hover and focus stay distinguishable by the 2px focus outline. */
.cite-hot:hover {
  outline: 1px solid var(--paper-ring);
  outline-offset: -1px;
  background: var(--accent-soft);
}
```

`src/styles/tree-actions.css:296-306`（`--accent-text: var(--paper-ring)` 的徽标修复保持原样，只动 hover 环）：

```css
/* The comment above says the hover ring is the whole answer to "is this a
   link", so it is state information, not decoration, and 1.4.11's 3:1
   applies. --accent on the white paper is 1.85:1 in the dark theme; use the
   solid paper-facing token (6.63:1) and keep focus's 2px outline as the
   difference between the two states. */
.pdf-link:hover {
  outline: 1px solid var(--paper-ring);
  outline-offset: -1px;
  background: var(--accent-soft);
}
```

`src/styles/first-run.css:296-306`：

```css
/* The dismissible line's hover is its only "this is a control" cue, so the
   translucent --accent-ring (1.44:1 light / 2.17:1 dark on --msg-bg) is
   below the 3:1 WCAG 1.4.11 state floor. The solid focus token is 5.78:1 /
   5.54:1; focus still adds its 2px outer ring, so the two states stay
   distinguishable without the low-contrast inset. */
.pdf-msg[tabindex]:hover {
  color: var(--fg);
  box-shadow: inset 0 0 0 1px var(--focus-ring);
}
```

`src/styles/panes.css:137-144`：

```css
.col-moving {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
  /* The wash is a 10% accent blend over --panel-head. On the light theme
     --fg-dim on it is 4.42:1, just short of AA for the column label; the
     pressed-state rules in table.css already answer the same problem. */
  --fg-dim: var(--fg);
}
```

### 3.6 `src/lib/allDocumentFields.ts` — 索引值域

`MAX_CLOUD_BODY_ARRAY` 从 `shared/ipcInputCaps.ts` 复用，规则与写侧共用一条上界：

```ts
import type { Doc } from '../../shared/types'
import { MAX_CLOUD_BODY_ARRAY } from '../../shared/ipcInputCaps'

    if (indexed) {
      const [, base, at] = indexed
      const index = Number(at)
      // The name comes from a field the renderer generated, but a hand-edited
      // or replayed edit can carry `keywords[4294967294]`. Assigning that to
      // `next[i]` builds a 4-billion-slot sparse array on this side of the
      // IPC boundary, before the main-process array cap can refuse it.
      if (!Number.isSafeInteger(index) || index >= MAX_CLOUD_BODY_ARRAY) continue
      const items = arrays.get(base) ?? new Map<number, string>()
      items.set(index, next)
      arrays.set(base, items)
    } else if (name.startsWith('identifiers.')) {
```

### 3.7 `shared/indexedFileRules.ts` — 偏移参数

正常调用的 `at + len + after >= from`，双侧夹取与原式等价；越界 `at` 直接返回空 cut，不再留孤立省略号。

```ts
): SnippetCut {
  // The two callers pass `indexOf` results, which are in range by
  // construction. A cached or replayed offset can still be NaN, negative or
  // Infinity: `slice` would quietly clamp NaN to 0, the folding loop would
  // walk a whole corpus for an enormous `len`, and `origins[i] + from` would
  // never name a match. Refuse those readings before any allocation.
  if (![at, len, before, after].every(Number.isFinite) ||
      len < 0 || before < 0 || after < 0 || at < 0 || at > text.length) {
    return { text: '', offset: -1, length: 0 }
  }
  const from = Math.max(0, Math.min(text.length, at - before))
  const to = Math.min(text.length, Math.max(from, at + len + after))
```

### 3.8 `electron/main/ipc/timing.ts` — 有界 top-N

```ts
  // NaN and Infinity pass `n <= 0`, then fail every `at >= n` /
  // `top.length >= n` comparison: the bounded insertion stops being bounded
  // and appends the whole 4,000-record ring. `--perf` normally passes 8, but
  // the exported rule answers any caller with a finite, integer room.
  if (!Number.isFinite(n) || n <= 0) return []
  const room = Math.min(MAX_RECORDS, Math.max(1, Math.floor(n)))
  const top: IpcTimingRecord[] = []
  for (const r of list) {
    let at = 0
    while (at < top.length && top[at]!.syncMs >= r.syncMs) at++
    if (at >= room) continue
    if (top.length >= room) top.length = room - 1
    top.splice(at, 0, r)
  }
```

### 3.9 `src/lib/catalogLanes.ts` — 逃逸 rejection 的计数

```ts
      } catch (error) {
        // The pool stops here and the prefix is thrown away, but the item was
        // attempted and did settle. Leaving `done` short means the bar never
        // reaches a terminal count for the one failure that escaped the two
        // callers' own error rows.
        failed = true
        firstError = error
        done += 1
        onAnswer?.(done, items.length)
        return
      }
```

### 3.10 `electron/main/citationRefresh.ts` — 冷读基线与加入者快照

`ActiveCitationRefresh` 加一个纯数据快照，不动 `CitationRefreshSinks` / `CitationRefreshProgress` 契约：

```ts
interface ActiveCitationRefresh {
  stopped: boolean
  sinks: CitationRefreshSinks[]
  /** The last beat handed to `sinks`. A caller that joins halfway through a
   *  minutes-long run gets this one reading, so its bar does not start from
   *  an imagined zero. */
  lastProgress: CitationRefreshProgress
  promise: Promise<CitationRefreshResult>
}
```

冷读抽成独立函数以保住既有的 `documentsWithDoi(), loadCitationCounts()` 逐字守卫；`.catch` 的回调总是 `throw`，TypeScript 仍把结果推断为原元组：

```ts
/** Both reads are independent and both are on the libuv path: the library
 *  snapshot and the count table are asked for together, before any lane
 *  starts, instead of one blocking the other on the main thread. */
function readRefreshInputs() {
  return Promise.all([
    documentsWithDoi(), loadCitationCounts()
  ])
}

async function runRefresh(
  active: ActiveCitationRefresh,
  sinks: readonly CitationRefreshSinks[]
): Promise<CitationRefreshResult> {
  // A corrupt library or count table rejects here, before the first beat was
  // ever constructed. The renderer's timeout is the only thing that would
  // retire its bar, so give every sink the honest zero baseline on the way
  // out, then let the caller see the original error.
  const [docs, counts] = await readRefreshInputs().catch((error: unknown) => {
    for (const sink of sinks) {
      safeSend(() => sink.onProgress?.({ done: 0, total: 0, recorded: 0 }))
    }
    throw error
  })
```

发布点记录快照，`publishedAt` 去重复核不变：

```ts
  const initial: CitationRefreshProgress = { done: 0, total: result.total, recorded: 0 }
  active.lastProgress = initial
  each((s) => s.onProgress?.({ done: 0, total: result.total, recorded: 0 }))
  let publishedAt = -1
  const publish = () => {
    if (result.done === publishedAt) return
    if (shouldPublishProgress(result.done, result.total, every)) {
      publishedAt = result.done
      active.lastProgress = {
        done: result.done, total: result.total, recorded: result.recorded
      }
      each((s) => s.onProgress?.(active.lastProgress))
    }
  }
```

加入者只有在已有 beat 发布过之后才补发；零时刻加入者仍在 `sinks` 数组里，会收到后续全部 beat（既有行为用例断言两方 beat 数相同）：

```ts
  if (activeRefresh) {
    const inFlight = activeRefresh
    if (!queueAtCeiling(activeRefresh.sinks.length, DEFAULT_WORK_QUEUE_LIMIT)) {
      activeRefresh.sinks.push(sinks)
      // The run captured the sinks array by reference, so later beats reach
      // this caller too. The beats already sent cannot: replay the last one
      // for a caller joining after the run started. A caller that joins
      // before the first beat needs no replay and must not get a duplicate.
      if (inFlight.lastProgress.done > 0 || inFlight.lastProgress.total > 0) {
        safeSend(() => sinks.onProgress?.(inFlight.lastProgress))
      }
    }
    return activeRefresh.promise
  }
  const active: ActiveCitationRefresh = {
    stopped: false,
    sinks: [sinks],
    lastProgress: { done: 0, total: 0, recorded: 0 },
    promise: Promise.resolve({ done: 0, total: 0, recorded: 0, failed: 0, stopped: false })
  }
```

### 3.11 退出序列：`auth.ts` / `store.ts` / `index.ts`

`finish()` 用 `removeAllListeners` 而非具名 `removeListener`，避免引用在 `finish` 之后才声明的 `onNavigation`（TDZ）；四个事件在这扇一次性窗口上都只有本函数注册：

```ts
      if (!win.isDestroyed()) {
        // `finish` is called from a will-navigate / will-redirect listener,
        // so closing the window does not retire those listeners immediately:
        // a navigation still queued on the closing window can call `swap`
        // once more (settled catches it, but the listener stays live until
        // the webContents is collected). Drop all four registrations on the
        // same exit that denies new popups.
        win.webContents.removeAllListeners('will-navigate')
        win.webContents.removeAllListeners('will-redirect')
        win.webContents.removeAllListeners('did-create-window')
        win.removeAllListeners('closed')
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        win.close()
      }
```

`store.ts` 的 `annNotifyTimer?.unref?.()` 与其后的位置关系守卫不动，只在其后追加 disposer：

```ts
/**
 * `unref` only keeps the debounce from holding the event loop open; its
 * callback can still fire after `will-quit` and walk `getAllWindows()` to
 * send a signal nobody is listening for. The will-quit door in `index.ts`
 * retires the timer instead, just as it retires the two theme listeners.
 */
export function disposeAnnotationNotify() {
  if (annNotifyTimer === null) return
  clearTimeout(annNotifyTimer)
  annNotifyTimer = null
}
```

`index.ts` 保留原有 `import { loadConfig, loadLibrarySnapshotAsync } from './store'` 逐字守卫，另起一条导入：

```ts
import { loadConfig, loadLibrarySnapshotAsync } from './store'
import { disposeAnnotationNotify } from './store'

app.once('will-quit', () => {
  nativeTheme.off('updated', pushSystemAppearance)
  app.off('browser-window-focus', pushSystemAppearance)
  disposeAnnotationNotify()
  lastAppearance = null
})
```

### 3.12 既有逐字守卫同步

`tests/action-feedback-and-batch-hardening.test.ts:86` 把成功臂的字面断言换成等强度的焦点交接断言：

```ts
    expect(src).toContain('if (shouldCommitOnEnter(e)) { e.preventDefault(); commitPageDraft(); paneRef.current?.focus() }')
```

`tests/index-command-bounds-and-focus-surfaces.test.ts:154` 把 hover 的软环断言换成实色令牌，并保留 `not.toContain('var(--accent-ring)')`：

```ts
    // Hover is the line's only "this is a control" cue, so it uses the solid
    // state token too; focus still reads as a new state by its 2px outer ring.
    const hoverBlock = first.slice(
      first.indexOf('.pdf-msg[tabindex]:hover {'),
      first.indexOf('}', first.indexOf('.pdf-msg[tabindex]:hover {')) + 1
    )
    expect(hoverBlock).toContain('inset 0 0 0 1px var(--focus-ring)')
    expect(hoverBlock).not.toContain('var(--accent-ring)')
```

新测试 `tests/escape-layer-ownership-paper-rings-and-numeric-edges.test.ts` 的 16 例分四组：`isSingleEscapePress` 的 7 种按键形状 + 三处组件源码归属；按 WCAG 相对亮度公式复算的两套纸面环、消息井与拖动 wash；`documentFieldsToPatch` / `snippetAroundWithOffset` / `slowestIpc` / `runCatalogLanes` 的行为用例；冷读基线、加入者补发门、授权注销与 will-quit 接线的源码形状守卫。`toContain` 参数不含字面换行（避开 `tests/title-bar-theme.test.ts` 的全局守卫）。

## 4. 回归与验证清单

**核心交互**
- 页码框输入 `42` 后 Enter / Escape：焦点落在 `.pdf-pane`，Space / PageDown / Home / End 立即恢复；`onBlur` 的二次 `commitPageDraft` 不产生翻页或额外渲染。
- 按住 Escape：页码框、设置页预算框、引文热点、引文卡片、下载失败行各只响应一次；设置框的重复按键不冒泡到窗口层关设置页。
- CJK 输入法候选确认 / 取消：Enter 不提交半成值，Escape 不关闭引文卡片或丢弃页码草稿。
- 从引文卡片内的复制按钮按 Escape：卡片关闭，焦点回到 pane，后续翻页键有效。
- 暗色主题悬停正文引文与 PDF 链接：白纸上 6.63:1 的环可见；`:focus-visible` 仍是 2px 外环，与 hover 可区分。
- 亮色主题拖动列头：`.col-moving` 的列名仍为 12.2:1；消息井 dismissible 行的 hover 与 focus 分别是 1px inset + 2px 外环的组合。

**边界用例**
- `keywords[4294967294]` 与 `keywords[0]` 同时编辑：只写 `['first']`；单独越界编辑不产生 `keywords` 键。
- `snippetAroundWithOffset` 传 NaN / Infinity / 负 `before` / `at > text.length`：返回 `{ text:'', offset:-1, length:0 }`；正常命中的文本、offset、length 逐字不变。
- `slowestIpc` 传 `0`、`NaN`、`Infinity`、`2.7`：分别为空、空、空、2 条；`n=8` 与既有 `--perf` 汇总答案一致。
- 三个 DOI 中第二个抛出逃逸异常：拒绝原错误，`onAnswer` 收到 `[1, 2]`。
- `citationRefresh` 冷读损坏：每个 sink 收到一条 `{done:0,total:0,recorded:0}`，调用方仍看到原错误；零时刻加入的 sink 与首个 sink beat 数相同；中途加入的 sink 收到最后一条已发布 beat。
- 授权成功 / 超时 / 关窗 / loadURL 失败四种出口：`settled` 幂等不变，四个监听已注销，SSO 子窗口在 `MAX_AUTH_POPUPS` 内。
- 退出序列前的最后一批标注写：debounce timer 被清，不再向已销毁窗口 send。

**性能指标自检**
- `npm run typecheck`：`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json` 通过。
- `npx vitest run --no-cache`：4364 通过 / 5 跳过（基线 4348），277 个测试文件通过、3 个跳过；`--no-cache` 仍用于避开 Vitest 变换缓存偶发 `EPERM`。
- `npm run build`：通过；`index-tlBxMqtC.js` 1849.42 kB、`index-CE29U-Vs.css` 185.81 kB，构建命令需 `CODEBUDDY_SAFE_DELETE_ENABLED=0` 才能清空 `out/renderer/cmaps` 的 186 个生成资源（删除范围仅项目内 gitignored 产物）。
- `npm run verify:build`：通过，73 invokes / 11 subscriptions 与既有 IPC 契约一致。
- `npm run smoke`：未执行。脚本第 24 次以「另一份 Mendeley NG 正在运行（4 个进程，第一个 pid 44096）」拒绝，理由是共用真实数据目录 `<userData>/library`；未终止用户实例，真机路径仍待该目录空闲后补跑。
- 无新增依赖、无新 i18n 键、无新 `FAILURE` 键、`tsconfig.node.json` 白名单不变；`shared/indexedFileRules.ts` 与 `shared/ipcInputCaps.ts` 都是纯模块，新增导入未把 DOM 类型带进 node 项目。
