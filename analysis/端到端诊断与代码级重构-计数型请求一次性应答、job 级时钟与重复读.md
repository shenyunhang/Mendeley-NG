# 端到端诊断与代码级重构：计数型请求一次性应答、job 级时钟与重复读

## 1. 诊断总览

本轮的主线是一个 React 竞态：`src/App.tsx:293` 的 `renameReq` 是**永不清空**的计数型请求（`setRenameReq((r) => ({ id: folderId, n: (r?.n ?? 0) + 1 }))`，唯一写入点 `:1416`），而 `FolderTree.tsx:281-293` 的应答 effect 把真实 prop `folders` 列为依赖。该依赖是冷启动补答所必需的（`tests/timeout-retry-stamped-flights-and-one-key-one-layer.test.ts:155-160` 钉住），但 `folders` 的身份会在同步、新建、删除、重命名四次 `setFolders(...)` 后改变，于是任何一次文件夹答复都会对**已消费过**的请求再应答一次：读者刚用 Escape 或失焦关掉的重命名框被 `setEditing(f.id)` 弹回，`setDraft(f.name)` 把正在输入的草稿覆盖成旧名字。effect 注释 `:289-292` 已写明「re-running this because the column changed would reopen the box over a reader who had just closed it」，却只对 `shownRows` 这个派生窗口做了规避。

第二条主线是 job 级时钟只接了发布链的一节：上一轮为 `release.yml` 的 `package` job 立了 `timeout-minutes: 60`（脚本内 45 分钟看门狗的第二道门），但 `ci.yml` 的 `check`（`fail-fast: false` 三平台矩阵、含 Chromium 交互测试）、`release.yml` 的 `gate`（`npm ci` + `npm run typecheck && npm test`）和 `publish`（唯一持 `contents: write`、唯一跑 `gh release create` 上传 installer）都没有 job 级 deadline。`gate` 挂起时 `package` 的门根本没有启动机会；`publish` 挂起时带写权限的 `GITHUB_TOKEN` 与一个半上传的 Release 一起留到工作流六小时默认上限。

第三类是前两轮门禁去重未覆盖的两次同步重复读：`scripts/copy-pdf-assets.mjs:44` 在 `cpSync` 完整镜像之后又 `readdirSync(target)` 只为取日志计数；`scripts/verify-build.mjs:210` 为打包更新计划接线单独读 `electron/main/index.ts`，`:250` 的显式栈遍历 `electron/main` 下所有 `.ts` 时把同一份文件再读一次用于三向 IPC 契约。

关键风险：F2 输入框在文件夹答复后自发重开属于阻塞路径，且草稿丢失不可撤销；CI 是每次 push / PR 触发的最高频繁链路；`publish` 的写权限使挂起不只是资源占用。所有改动无 API/IPC 契约变更、无新依赖、无新导出常量到全局、无 i18n/FAILURE 键、无 CSS 改动；`[推断]` 项见各条目。

后端/数据性能维度：仓库没有数据库、ORM 或缓存服务层，不存在可锚定的慢查询、N+1 或索引缺失；本轮落地的读缓存属于既有本地文件边界。可选演进建议（未落地）：`citationCountSources.ts:99` 两家匿名引文请求缺共享取消信号（`BATCH_ITEM_TIMEOUT_MS` 与 `active.stopped` 已保证答案被丢弃，收益仅是即时释放 socket，且要跨 `citationRefresh.ts` 加控制器）、`scripts/start.mjs:58` 的启动挂起启发式、`electron/main/index.ts:191-251` 的流 deadline 时序（需真机证据）、`citationCounts.ts:144` 的 stamp 缓存、`ipc/marks.ts:410` 的整表答复，以及前 72 轮登记的 `enqueueLibraryWrite` 天花板、`queueJsonWrite` 天花板、updater 匿名订阅、303 host 白名单。这些需要契约或产品语义决策，不伪装成已修改代码。

## 2. 痛点与收益清单

按 `P0(高)` / `P1(中)` / `P2(低)` 排序，位置均为本轮改动前的真实行号。

| 优先级 | 位置 | 问题 | 负面影响 | 最优方案 | 预期收益 |
| --- | --- | --- | --- | --- | --- |
| P0 | `src/components/FolderTree.tsx:281-293`、`src/App.tsx:293,1416` | `renameRequest` 永不清空且带计数 `n`，effect 依赖真实 prop `folders`，没有「已应答序号」 | 任何文件夹答复/同步/新建/删除都重跑 effect，重新 `setEditing` + `setDraft`，把读者刚用 Escape/失焦关掉的框弹回并覆盖草稿；F2 二次按压的计数语义被反向利用 | 新增纯规则 `shouldAnswerRenameRequest(answered, request)`（严格更新的安全整数才算新请求），`answeredRename` ref 只在成功臂（找到文件夹 + 行在窗口内）推进 `[推断]` | 一次按压一次应答；冷启动补答（f 未找到）、窗口外请求、连按两次 F2 三种语义逐字保留 |
| P1 | `.github/workflows/ci.yml:32-37` | `check` job 无 `timeout-minutes`，`fail-fast: false` 三平台并行，`:55-67` 启用 Chromium 交互测试、`:69-81` 跑单测/构建/产物校验 | 挂起的 Chromium 或 electron-vite build 一次占用 3 个 hosted runner 到六小时默认上限；这是每次 push/PR 都跑的链路 | job 级 `timeout-minutes: 45` `[推断]` | 三平台矩阵有界失败；不改任何 step、不改 `CHROMIUM_BIN` 断言 |
| P1 | `.github/workflows/release.yml:34-35` | `gate` 无 `timeout-minutes`，`:61` 的 `npm run typecheck && npm test` 与 `npm ci` 无独立时钟；`package`/`publish` 都 `needs: gate` | 上游挂起时下游 `package` 的 60 分钟门从未启动，整条发布链仍被六小时默认上限兜住 | `timeout-minutes: 30`，与 gate 工作量匹配 `[推断]` | 上游先于下游有界失败；`tag_commit`/`tag_object` 输出与 `if: github.event_name == 'push'` 不变 |
| P1 | `.github/workflows/release.yml:250-255` | `publish` 是唯一 `contents: write` 且唯一做网络写入的 job，无 `timeout-minutes`；`:336` `git ls-remote`、`:381` `gh release create` 逐个上传 3 平台 installer/blockmap | Release API 限流或大文件 stall 时，写权限 token 与半完成态 Release 一起挂到六小时默认上限 | `timeout-minutes: 30` `[推断]` | 上传窗口有界；`needs: [gate, package]`、HEAD 断言、`--generate-notes` 不变 |
| P2 | `scripts/copy-pdf-assets.mjs:37-44` | 两个目录各 3 次 `readdirSync`；第 3 次仅用于 `console.log` 的计数 | `predev`/`prebuild` 热路径上每目录一次多余的同步目录枚举；前两轮已对 `verify-release-assets.mjs`/`verify-release-tag.mjs` 做过同类去重 | 循环已删掉 `target` 中不在 `wanted` 的条目、`cpSync` 又完整镜像 source，故 `readdirSync(target).length === wanted.size`；改 `const count = wanted.size` `[推断]` | 每目录少一次 syscall；日志数值与镜像语义逐字不变 |
| P2 | `scripts/verify-build.mjs:210,250` | 打包更新计划接线读一次 `electron/main/index.ts`，`walkMain` 的三向契约遍历把同一绝对路径再读一次 | 共用门禁在 CI 三平台与 release 的 package 矩阵各跑一遍，同一份源码两种口径读两次 | 绝对路径 `Map` 缓存 `readSource(full)`，两处共用；`MAX_VERIFY_BUILD_DIRS`/`MAX_VERIFY_BUILD_SOURCES` 与 `fail()` 语义不动 | 每路径一次 `readFileSync`；`mainSrc`、三条 `collectChannels` 与 IPC 契约计数不变 |

**跳过项（只读核对后确认为非缺陷或需契约决策，勿重复报告）**：`src/App.tsx:827-838` 的 expression-bodied effect 由 preload 的 `removeListener` 返回值清理；`useFullText`/`usePdfFind`/`CopyValueButton`/四处 `ResizeObserver`/`useDialogFocus` 的定时器、扫描、rAF、订阅与焦点归还均成对注销；`FolderTree` 的 `renameReturnId` + `shouldHandoffFocus` + `treeRef` 仍是同一套焦点归还出口，新计数门不改动它；`mendeley.ts`/`lookup.ts` 的 9 处 fetch 全带 `AbortSignal.timeout` 与有界响应读；`FolderTree.draggedDocs` 的 `JSON.parse` 前有 `MAX_DRAGGED_IDS_TEXT`、后有 `Array.isArray` + `slice` + `isCloudIdAllowed`；`App.searchInFullText` 改 `useCallback` 需同步 3 处逐字守卫；`scripts/start.mjs` 是长驻进程，不该套固定超时；三条 App 批量 join 与 `ColumnDef.text` 属复制/可见文本产品语义。

## 3. 完整可运行代码

### 3.1 变更清单

| 文件 | 改动 |
| --- | --- |
| `src/lib/renameRequestOnce.ts` | 新增纯规则 `shouldAnswerRenameRequest` 与 `RenameRequestSequence` |
| `tsconfig.node.json` | include 追加该纯规则，供测试直接导入 |
| `src/components/FolderTree.tsx` | 导入规则、新增 `answeredRename` ref、effect 加待应答门与成功臂申领 |
| `.github/workflows/ci.yml` | `check` job 的 `timeout-minutes: 45` |
| `.github/workflows/release.yml` | `gate`、`publish` 两个 job 的 `timeout-minutes: 30` |
| `scripts/copy-pdf-assets.mjs` | 日志计数改读 `wanted.size` |
| `scripts/verify-build.mjs` | `sourceCache`/`readSource` 一次读答复，两处共用 |
| `tests/last-attribute-rooms-instance-check-and-package-watchdog.test.ts` | 逐字守卫同步到三个 job 时钟 + CI 时钟 |
| `tests/rename-request-once-job-deadlines-and-duplicate-reads.test.ts` | 新增 21 例（纯规则行为 + 源码接线 + 工作流时钟 + 脚本去重） |

无 API/IPC 契约、依赖、导出常量到全局、i18n/FAILURE 键、CSS 改动。语义化结构与样式沿用既有设计系统，本轮不引入新组件或视觉令牌。

### 3.2 `src/lib/renameRequestOnce.ts` — 一次按压一次应答

```ts
export interface RenameRequestSequence {
  id: string
  n: number
}

export function shouldAnswerRenameRequest(
  answered: number,
  request: RenameRequestSequence | null | undefined
): boolean {
  if (!request) return false
  if (!Number.isSafeInteger(request.n)) return false
  return request.n > answered
}
```

严格大于而非不等：计数由 App 单调产生，变小、分数、`NaN`、`Infinity` 都是陈旧或畸形请求，不该重开输入框。`id` 不参与判断，因为「同一文件夹连按两次 F2」也必须算两次请求。纯规则无 React、无 DOM、无 IPC、无时钟。

### 3.3 `src/components/FolderTree.tsx` — 成功臂才申领

```tsx
import { shouldAnswerRenameRequest } from '../lib/renameRequestOnce'
...
  const renameReturnId = useRef<string | null>(null)
  /** The last F2 counter that actually opened a box. `renameRequest` is
   *  never cleared by App, so this ref is the only record of consumption. */
  const answeredRename = useRef(0)
  const treeRef = useRef<HTMLDivElement>(null)
...
  useEffect(() => {
    if (!renameRequest) return
    if (!shouldAnswerRenameRequest(answeredRename.current, renameRequest)) return
    const f = folders.find((x) => x.id === renameRequest.id)
    if (!f) return
    if (!shownRows.some((r) => r.folder.id === f.id)) return
    // Claim the counter only on the successful arm: a press made before the
    // list arrived, or on a row outside the drawn window, stays pending.
    answeredRename.current = renameRequest.n
    setDraft(f.name)
    renameReturnId.current = f.id
    setEditing(f.id)
    // `shownRows` is deliberately not a dependency ...
  }, [renameRequest, folders])
```

`}, [renameRequest, folders])`、`const f = folders.find(...)`、`if (!shownRows.some(...)) return`、`` `shownRows` is deliberately not a dependency `` 四个既有守卫字面全部保留。ref 申领放在两个早退之后、`setDraft` 之前，使「F2 早于文件夹列表到达」仍由 `folders` 身份变化补答，`shownRows` 窗口外请求也不被误标为已消费。焦点归还 effect（依赖 `[editing]`）与 `rovingTreeId` 一字不动。

### 3.4 `.github/workflows/ci.yml` 与 `release.yml` — 四个 job 的时钟

```yaml
  check:
    strategy:
      fail-fast: false
      matrix:
        os: [windows-latest, ubuntu-latest, macos-latest]
    runs-on: ${{ matrix.os }}
    # Second door behind every step: a stalled Chromium in the browser
    # interaction tests or a hung electron-vite build must not hold all three
    # matrix runners (fail-fast: false) for the six-hour workflow default.
    timeout-minutes: 45
```

```yaml
  gate:
    runs-on: ubuntu-latest
    # The package job's own deadline never starts if this upstream gate hangs:
    # npm ci and the unit suite have no clock of their own.
    timeout-minutes: 30
    outputs:
      tag_commit: ${{ steps.tag.outputs.commit }}
      tag_object: ${{ steps.tag.outputs.tag_object }}
...
  publish:
    needs: [gate, package]
    if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')
    permissions:
      contents: write
    runs-on: ubuntu-latest
    # The only job with a write token and the only one uploading installers.
    # A stalled `gh release create` must not leave a half-uploaded Release
    # holding that token until the six-hour workflow default.
    timeout-minutes: 30
```

`package` 的 60 分钟仍大于 `package-installer.mjs` 的 `PACKAGE_TIMEOUT_MS = 45 * 60 * 1000`；`gate`/`publish` 的 30 分钟与各自工作量匹配 `[推断]`。`--publish never`、`forwardSignals`、`fetch-depth: 0`、`verify-release-tag.mjs` 的 `tag_commit` 输出与 `workflow_dispatch` 分支语义不变。

### 3.5 `scripts/copy-pdf-assets.mjs` — 计数取自已镜像的集合

```js
  const wanted = new Set(fs.readdirSync(source))
  for (const entry of fs.readdirSync(target)) {
    if (!wanted.has(entry)) {
      fs.rmSync(path.join(target, entry), { recursive: true, force: true })
    }
  }
  fs.cpSync(source, target, { recursive: true, force: true })
  // The loop above removed every target entry outside `wanted` and cpSync
  // mirrored the whole source, so the drawn set is exactly `wanted`. Asking
  // the directory again only to count it is a third synchronous read of a
  // predev/prebuild path that runs on every build.
  const count = wanted.size
  console.log(`copied ${name} (${count} files) -> ${path.relative(root, target)}`)
```

`cpSync` 抛错时脚本仍立即失败，不存在用旧集合撒谎的路径。构建实测日志仍为 `169 cmaps, 16 fonts`（`verify-build.mjs` 的 font resources 检查读的是产物目录，不受影响）。

### 3.6 `scripts/verify-build.mjs` — 一条绝对路径一次读答复

```js
// One read answer per absolute path. The packaged-app wiring check below
// reads electron/main/index.ts, and the bounded walk over electron/main reads
// every .ts in that same directory again for the three-way IPC contract.
const sourceCache = new Map()
const readSource = (full) => {
  if (sourceCache.has(full)) return sourceCache.get(full)
  const src = fs.readFileSync(full, 'utf8')
  sourceCache.set(full, src)
  return src
}
const mainIndex = readSource(path.join(root, 'electron', 'main', 'index.ts'))
...
        mainSources.push(readSource(full))
```

缓存键是 `path.join` 产生的绝对路径，与 `walkMain` 用 `path.join(current, entry.name)` 传来的形状一致；`mainSources.join('\n')` 内容不变，因此 `ipc contract OK 73 invokes, 11 subscriptions, 1 sends` 的三向比对不受影响。显式栈、`MAX_VERIFY_BUILD_DIRS = 512`、`MAX_VERIFY_BUILD_SOURCES = 1024` 与撞限 `fail()` 全保留。

### 3.7 逐字守卫同步

| 测试文件 | 同步内容 |
| --- | --- |
| `tests/last-attribute-rooms-instance-check-and-package-watchdog.test.ts:154-163` | 标题与断言从「package job only / 恰好 1 次」改为「每个 job 与 CI 矩阵 / 恰好 3 次」，新增 gate/publish 切片与 ci.yml 的 45 分钟断言；`expect(60).toBeGreaterThan(45)` 保留 |

`tests/timeout-retry-stamped-flights-and-one-key-one-layer.test.ts:155-160` 的四个冷启动守卫、`tests/last-attribute-rooms-trash-answer-arms-and-release-walks.test.ts:176-193` 的 verify-build 显式栈与三向契约守卫、`tests/pdf-font-options.test.ts:122-127` 的 copy 脚本守卫、`tests/title-bar-theme.test.ts:56-74` 的全局 `\n` 守卫均无需同步。源码改动后第一轮全量 vitest 即全绿，无源码守卫冲突。

## 4. 回归与验证清单

**核心交互**：F2 打开重命名框、Enter 提交、Escape/失焦关闭与焦点归还；连按两次 F2 同一文件夹仍开两次；F2 早于文件夹列表到达时补答；文件夹同步/新建/删除/重命名答复后输入框不再自发重开、草稿不被覆盖；筛选窗口外的 F2 仍不弹框；树内方向键与 roving tab stop；`ci.yml` 的 `CHROMIUM_BIN` 断言、单测、构建、产物校验；release 的 gate → package → publish 顺序与 `npm ci` / `verify-release-tag.mjs` / `verify-release-assets.mjs` 调用；`npm run dev` / `npm run build` 的 predev/prebuild 资源镜像。

**边界用例**：`null`/`undefined` 请求、已应答序号相等或更大、`n` 为分数/`NaN`/`Infinity`/超安全整数、`Number.MAX_SAFE_INTEGER` 边界、不同 `id` 同一序号；effect 的申领位置在 `if (!f) return` 与 `if (!shownRows.some(...))` 之后、`setDraft` 之前；release 恰好 3 处 `timeout-minutes` 且 60 > 45；copy 脚本只剩 2 次 `readdirSync`、`rmSync` 仍在 `cpSync` 之前；`verify-build.mjs` 只剩 1 次 `fs.readFileSync(full, 'utf8')`，`mainSrc` 仍先于 `handles` 构造。

**性能指标自检项**：`shouldAnswerRenameRequest` 是两次数值比较，无新增订阅、缓存或状态；`answeredRename` 是单个 ref；job 时钟不改 step 数量与顺序；predev/prebuild 每目录少一次目录枚举；`verify-build.mjs` 每绝对路径一次 `readFileSync`；`npm run typecheck`（双 tsconfig）、`npx vitest run --no-cache` 5209 通过 / 5 跳过（基线 5188），326 文件通过 / 3 跳过；`npm run build`（`CODEBUDDY_SAFE_DELETE_ENABLED=0`）与 `npm run verify:build` 通过（`ipc contract OK 73 invokes, 11 subscriptions, 1 sends`，`index-BqDa2Xyd.js` 1883.66 kB / `index-rHAm-iGO.css` 199.31 kB，CSS 哈希与上轮一致）。`npm run smoke` 沿用前 72 轮结论未执行（4 个既有实例占用真实数据目录）。

改动半径：7 个既有源码/脚本/工作流文件 + 1 个新纯规则 + 1 条 tsconfig include + 1 处既有逐字守卫同步 + 1 个新测试（21 例）+ 本报告 + `HANDOFF.md` 报告计数 71 → 72。
