# HANDOFF

给接手的人看的：这份文档只描述**当前**的代码与约定——跑得起来、知道哪里能动、
哪里是雷区。改动过程看 git 历史，面向用户的说明看 README。
文中不写本机路径、库规模或个人身份信息。

---

## 0. 一页速览

- **本地优先的 Mendeley 客户端**。Electron 33 + React 18 + pdf.js 4.10 直接读写
  Mendeley 云端库；云端只是同步源，不是宿主。
- 文献、PDF、正文索引、高亮、笔记全部落盘，读、搜、标注、导出都不经过网络。
  仍需联网的只有三件事：同步条目、下载 PDF、把高亮推回 `/annotations`。
- **改完代码按这个顺序跑**：`npm run typecheck` → `npm test` → `npm run build`
  → `npm run verify:build` → `npm run smoke`。顺序不能换：smoke 跑的是 `out/`
  里那一版，它不替你构建；产物校验要读刚构建的 `out/`。
- 三条分层约定：三端共享的规则只放 `shared/`；与 React 无关的纯规则只放
  `src/lib/`；IPC 契约只在 `src/global.d.ts` 定义一份。
- 运行时数据都在 `<userData>`（Windows `%APPDATA%\mendeley-ng`、macOS
  `~/Library/Application Support/mendeley-ng`、Linux `$XDG_CONFIG_HOME/mendeley-ng`）：
  `token.json`、`library/` 下的五个 JSON 与全文索引文件。它们都不在仓库里。

## 目录

| 节 | 内容 |
| --- | --- |
| 1 | 产品主张、三件事的层级、明确不做的事 |
| 2 | 跑起来、本地验证顺序、CI 与发布门禁、发版与签名、只编译不发布、自检口径 |
| 3 | 代码结构与分层约定 |
| 4 | 工程约定：数据、凭据、仓库、图标、配置写入、测试纪律 |
| 5 | IPC 与信任边界 |
| 6 | Mendeley API 的怪癖 |
| 7 | 环境与打包 |
| 8 | 改这些地方之前先读（按主题） |
| 9 | 当前的取舍与边界 |
| 10 | 长期目标：内存占用（实测基线、结构性缺口、阶段路线、验收口径） |

---

## 1. 产品主张与边界

### 1.1 主张

库在 Elsevier 的服务器上，而能完整打开它的桌面客户端正在被冻结：Mendeley
Desktop 停在 1.19.8，官方只保留关键安全维护，指定的接班人是另一个账号与云端优先的
产品。NG 不替代其中任何一个，它换的是**依赖关系**：同步下来的东西全部落本地，
读和搜都不取决于哪个客户端还活着。

诚实边界：同步、下载 PDF、推送高亮仍要联网。对外只说「不必依赖 Mendeley 的客户端，
暂时仍要依赖它的 API」，不写成「完全脱离 Mendeley」。API 关掉、token 过期或断网时，
屏幕上的库照常能用，不工作的只有同步与下载 PDF。

改这块时守住两条：任何新功能先问「离网能不能用」；任何把本地数据往云端搬的改动
（把笔记同步上去之类）都违反主张。每类数据都要有可见、格式通用、包含实际内容的出口，
「导出 → 带走整个库…」就是这条的兑现。

DPI 靠 Chromium 按系统 scale factor 缩放 CSS 像素，不加任何 DPI 补丁。字体发虚或
错位时先查是否引入了 `zoomFactor` / `--force-device-scale-factor`。DPI 只是
「为什么不用旧客户端」的理由，产品主张是「库在你自己手里」；别把项目读成为修字体大小而存在。

### 1.2 三件事与层级

按「离网能不能做」排，不按功能清单排：

| 层 | 是什么 | 判据 | 落在哪 |
| --- | --- | --- | --- |
| **读** | 把一篇 PDF 读明白 | 离网可用 | 渲染 / 翻页 / 缩放 / 篇内查找 / 目录 / 页内链接 / 高亮 / 笔记 / 标注侧栏 |
| **找** | 找到那一篇、那一处 | 离网可用 | 全文检索 / 字段搜索 / 筛选 / 排序 / 列定制 / 文件夹与标签 |
| **守** | 库在你自己手里 | 联网才能做，是**手段**不是目的 | 同步 / 本地 PDF 目录 / 下载 PDF / 导入 / 导出 / 引文格式 |
| 附带 | 库管理的传统动作 | 三层都不属于 | 查重合并 / 批量编辑 / 保存搜索 / 回收站 / 补全元数据 / 按标识符添加 |

三条规矩：

- 「守」层动作不占主位：联网按钮不做工具栏第一个、不做 `primary`。工具栏第一个按钮是
  「阅读」，它把 PDF 交给整个窗口（`.body.reading`）；再按一次同一个按钮直接回列表，
  Esc 和面板头的「← 回到列表」是另外两条出路。规则是 `src/lib/view.ts` 的
  `viewAfterReadingToggle`：只有 `reader` 回列表，其它视图一律进阅读。阅读模式下按钮
  不受 `canRead` 限制，免得论文失去本地 PDF 时连列表都回不去。右栏 PDF 页签这条通路
  保留，新增路径不替换它。
- 「读」层动作不挤在右栏 `PdfViewer` 内部；附带层收在「更多」里，新功能默认也进那里。
- 工具栏恒为一行、不溢出。溢出会让按键那一帧抖到几百毫秒，判据是
  `the bar fits without being scrolled`，不要改断言去迁就布局。

### 1.3 明确不做与可接受的差距

写下来是为了避免后来人热心补回来：

- **Word / LibreOffice 引用插件**：要引 CSL + citeproc + 各办公软件插件体系，是另一个
  量级的工程，官方已有 Mendeley Cite。折中是「复制格式化引文」。
- **分组协作**：`/groups` 已标 deprecated，1.19.8 末版已移除建组入口。
- **相关文献推荐 / 站内文献检索 / 个人主页 / 关注者**：依赖已下线的社交图谱。
- **下划线 / 墨水 / 文本标注**：云端 `/annotations` 只认 `highlight` 与 `sticky_note`，
  硬做会变成「本地能画、云端丢一半」。
- **多附件 / 快照 / EPUB / 附件缩略图**：Mendeley 一条就一个主文件；按标识符添加 +
  拖 PDF 已覆盖抓取场景。
- **浏览器扩展抓取、AI 摘要 / 问答**：前者已被覆盖，后者会把「不联网也能用」这个
  最大优点搭进去。
- **双栏重排（reflow）与引文网络推荐**：前者要重排整篇 PDF，后者要联网要语义。
- **全文检索默认读完整篇 PDF**；「设置 ▸ 全文检索」仍可改成只索引前 1–50 页来省空间，
  那是能力取舍不是缺陷。选了限量档就要让人看得见：搜不到时的空态要写明读了多少、
  这证明了什么、去哪改页数并重建，别让人误判成库里没有。改页数会丢索引，因为它
  描述的已经是另一份语料；配置里显式写过的页数保留，不随默认值迁移。

---

## 2. 跑起来与验证

### 命令

```bash
npm install
npm run build              # 产出 out/；不替 smoke 构建
npm run verify:build       # 校验 out/ 产物；CI 与 release 共用这一份脚本
node scripts/verify-build.mjs --outDir /path/to/out   # 校验另一份全新产物
npm start                  # 启动，走 scripts/start.mjs
npm run dev                # 热重载
npm run typecheck          # main/preload 与 renderer 双侧检查
npm test                   # Vitest，纯 Node 单测
npm run test:watch
npm run dist               # 按当前平台打包
npm run dist:windows       # Windows NSIS
npm run dist:macos         # macOS dmg + 更新用 zip（x64）
npm run dist:linux         # Linux AppImage
npm run smoke              # 真实库 + 真实 PDF 的端到端自检
npm run smoke -- --no-sync # 用本地缓存，跳过同步
npm run perf               # 真实库上的按键 / 滚动测量
npm run demo               # 造虚构库，重生成 README 的四张截图
npm run citation:refresh   # 不开窗口，补一次本机全库被引次数（要先 build，且关掉已开的应用）
npm run smoke:update-schedule -- windows   # 打包版更新调度离线验收
npm run signcheck          # 按平台自查安装包签名
npm run icon               # 从一份多边形环表重建 SVG / ICO / 两种 PNG
npm run starfield          # 重建八张星图
npm run starfield -- --check   # 只校验不写文件

# 发布链校验（均可本地复现）
GH_TOKEN=<只读 token> npm run verify:release-tag -- --tag <tag>  # 本地复核指定 tag，不绑定 HEAD
node scripts/verify-update-manifest.mjs windows dist
npm run verify:release-assets -- all
node scripts/verify-release-assets.mjs all --list
PACKAGE_INSTALLER_DRY_RUN=1 node scripts/package-installer.mjs windows
```

**首次云端同步需要 token**，阅读已缓存的本地库不需要。项目没有内置 client credential，接入云端时每人都要注册自己的应用。
完整步骤见 README「获取 token」，或跑
`node scripts/get-token.mjs <client_id> <client_secret>`。

### 本地验证顺序

按 `typecheck` → `npm test` → `build` → `verify:build` → `smoke` 的顺序跑，一步都不能省：

1. `npm run typecheck` 是唯一真正做类型检查的入口。根 `tsconfig.json` 是
   `files: []` + `references`，`npx tsc --noEmit` 等于跑空。两个工程分别覆盖主进程与
   渲染层，`tsconfig.node.json` 的 `include` 是手工白名单，新增一个被主进程或单测
   import 的 `src/lib` 纯函数就要列进去，否则报 TS6307。
2. `npm test` 跑 `tests/` 下的 Vitest 用例：不开窗口、不碰真实库、不启动 Electron，
   是 shared 规则、渲染层纯函数、安全边界与主进程 IPC 唯一的自动化回归。
   `main-ipc-*.test.ts` 用 `vi.mock('electron')` 把 Electron、云端客户端、JSON 缓存
   和索引驱动换成桩，捕获 `ipcMain.handle` 注册的 handler 后直接调用——测的是
   channel 回答什么（含失败形态），不是源码里有没有那一行。
3. `npm run build` 产出 `out/`。`scripts/start.mjs` 只检查 `out/main/index.js` 在不在，
   然后直接起 Electron，所以忘了构建跑的是上一版，而且会**安静地全绿**。
   Windows 构建入口与别名使用统一盘符。若 `check-main-module-identity` 报重复路径，
   检查是否用不同大小写盘符载入了同一个文件：`ftops` 建索引和 `ft:search` 可能
   各持一份状态。`npm run demo` 要求合成库的 12 份 PDF 全部显示 `retrieval` 命中片段。
4. `npm run verify:build` 逐个 `node --check` 主进程、preload 与 smoke chunk、确认 worker
   在且大于 100 KB、确认 `out/renderer/` 下的 cMap 与标准字体资源齐全、确认 `index.js`
   引用的 chunk 真实存在；渲染层还按 `index.html` 的 `src`/`href` 逐个确认
   `assets/*.js|css` 存在、非空，JS 以 `--input-type=module --check` 解析；最后核对
   `build` / `dist*` / `prebuild` / `asarUnpack`、单一打包入口（`--publish never`）、
   `build.publish.releaseType`、HTTPS 时间戳与 `mac.notarize` 的接线。可用
   `--outDir` 指向另一份全新产物。同一份 `scripts/verify-build.mjs` 被 `ci.yml` 与
   `release.yml` 调用，两处门禁不会漂移。它查的是产物与源码串，**不启动 Electron、
   不验签名、不查发布附件**，这些分别在下面的签名自查、更新清单校验和打包版验收里。
5. `npm run smoke` 用真实库和真实 PDF，开隐藏窗口逐条断言，日志以
   `[smoke] PASS` / `[smoke] FAIL` 打点，最后出现 `all checks passed` 才算过。
   断言数会变；只数 `smoke.ts` 的 `expect(` 会漏掉 `smoke-*.ts` 里的 `ctx.expect(`，
   且有分支断言只在数据满足条件时才跑。不要把具体数字写进文档。

### CI 与发布门禁

- **`actions/checkout` 在 release.yml 的 gate 必须 `fetch-depth: 0` + `fetch-tags: true`**。
  tag 门禁用 `git cat-file -t <tag>` 判 annotated，而默认的浅检出可能只取到
  commit、本地根本没有 tag ref，于是正确的 annotated tag 也会被判失败、整个
  release 被 skip（`v0.1.112` 首次 run 42789647855 就是这样）。门禁里还显式
  `git fetch origin refs/tags/<tag>:refs/tags/<tag>` 作第二道保险，失败时打印
  `show-ref --tags`，别让日志只剩一个 exit 1。三个 `package` job 用
  `ref: ${{ github.ref }}` 显式检出同一个 ref。
- **官方 action 全是 node24 主版本**：checkout v6、setup-node v6、upload-artifact v7、
  download-artifact v8 的 `runs.using` 都是 `node24`，用来消掉 #140 的
  「Node.js 20 is deprecated … forced to run on Node.js 24」annotation。
  `node-version: 22` 是给 `run` 步骤用的 LTS，和 action 自身 runtime 无关；22 与本地
  Node 22 / `npm ci` / electron-builder 25 / vite 5 的已验证组合一致，不额外跳到 24。
- `.github/workflows/ci.yml` 在 Windows / macOS / Linux 三个 runner 上各跑一遍
  `typecheck`、`npm test`、`build`，再调 `node scripts/verify-build.mjs` 验一遍 `out/`。
  它逐个 `node --check` 主进程、preload 与全部 smoke chunk、按 `index.html` 引用校验
  渲染层 `assets/*.js|css` 并以 ESM 解析 JS、确认 `pdf.worker.mjs` 大于 100 KB、
  确认 `index.js` 里 require 的 chunk 真实存在、`cmaps/` 与 `standard_fonts/` 都齐，
  并核对 `build` 仍含 `copy-worker`、`prebuild` / `predev` 仍调 `copy-pdf-assets`、
  四条 `dist*` 仍委托 `npm run build` 且都走 `scripts/package-installer.mjs`、
  `asarUnpack` 仍覆盖两个资源目录、三个平台的 target / icon / 图标文件齐全，以及
  `--publish never`、`build.publish.releaseType`、HTTPS 时间戳、`mac.notarize` 未回退。
  **它是产物与源码串守卫，不是运行时验收，也不验签名、公证、更新清单或发布附件。**
- `.github/workflows/release.yml` 可由 `build-*` 标签、手动运行或 `v*` 标签触发，
  三种入口均先跑 `npm run typecheck && npm test`；gate 的
  `node scripts/verify-release-tag.mjs` 只在 tag push 时跑，判附注标签、
  比对 `package.json` / `package-lock.json`、用 `gh api repos/<repo>/releases/latest`
  做 semver 数值单调比较（公开仓库 + `contents: read` 的 `GITHUB_TOKEN` 即可，404 视为
  首次发布），并把 tag 对象 sha、tag→commit sha、HEAD sha 与线上 latest 写进日志和
  job summary，commit sha 作为 `gate` output 传给三个 `package` job 与 `publish` 断言
  `git rev-parse HEAD`；`publish` 还在 `gh release create` 前用
  `git ls-remote origin refs/tags/<tag>^{}`（附注 tag peel `^{}`）读远端 tag 的 commit
  并断言仍等于该 sha。commit 绑定由这两个断言完成：tag 已存在时 GitHub 的 Create a
  release API 忽略 `target_commitish`，`--target` 不负责绑定；`--verify-tag` 只检查远端
  tag 存在。手动运行没有 tag，这一层绑定不适用于它，也不能证明 tag 是谁打的或 commit
  经过评审。
- 三个 `package` job 在各自 runner 上构建一次、验一次产物，然后调
  `node scripts/package-installer.mjs <平台>`（与本地 `dist:*` 同一脚本，统一
  `--publish never`，不重复 `npm run build`）。打包版验收：Windows 跑 `npm run demo`
  与 `npm run smoke:update-schedule -- windows`（后者依赖主进程的
  `--smoke-update-schedule` / `--smoke-update-out`），macOS / Linux 用
  `node scripts/packaged-exe.mjs <平台>` 解析可执行文件后跑同一份 `npm run demo`，
  Ubuntu 用 `xvfb-run -a`。上传前 `node scripts/verify-update-manifest.mjs <平台>`
  核对文件名、大小、SHA-512 与伴随 `.blockmap` 的 `sizes` 之和；
  `node scripts/verify-release-assets.mjs <平台>` 按名字点齐全部应上传文件
  （`if-no-files-found` 只判断任意 glob 命中，不够）。
- `publish` job 依赖 `gate` 与 `package`，用 tag ref 检出并断言 HEAD 等于 gate 的 commit；
  下载产物后重跑三平台 `node scripts/verify-update-manifest.mjs <平台>` 核对字节，再跑
  `node scripts/verify-release-assets.mjs all`（点齐文件、拒绝重复 URL 与多余安装包）并确认
  恰好 3 份伴随 `.blockmap`。`all --list` 打印这份精确清单，`gh release create` 的附件与
  `sha256sum` 的输入都取自它，`SHA256SUMS.txt` 作为额外附件；把 Release 绑到 gate 记录
  的 commit 的是「checkout HEAD 断言 + `gh release create` 前的远端 tag commit 断言」，
  不是 `--target`（tag 已存在时 API 忽略 `target_commitish`）。`build-*` 与手动运行仅保留
  30 天 Actions 产物，
  构建 job 本身只有仓库内容读取权限。tag 可以指向任意提交，不能假定它走过 CI。
- Linux CI 还使用本机 Chrome 和合成 IPC 运行首次使用、重新授权、离线重读三条交互测试；本地用 `CHROMIUM_BIN` 指定 Chromium 可执行文件可复现。
- **`smoke` 不进 CI**：它要真实库、真实 PDF 和一个本地桌面会话，还要量按键那一帧
  的主线程耗时，托管 runner 给不出诚实的答案。

### 发版操作

安装包不进 git，走 GitHub Release。推送 annotated `v*` tag 触发 `release.yml`：`gate` 类型与单测 → 三个 `package` job 各在对应 runner 打包并做离线验收 → `publish` 把三份产物挂到同一个 Release。

| 平台 | runner | 安装包 | 更新清单 |
| --- | --- | --- | --- |
| Windows | `windows-latest` | `Mendeley-NG-<版本>-Setup.exe` | `latest.yml` |
| macOS | `macos-latest` | `Mendeley-NG-<版本>-macOS.dmg` 与同名 `.zip` | `latest-mac.yml` |
| Linux | `ubuntu-latest` | `Mendeley-NG-<版本>-linux.AppImage` | `latest-linux.yml` |

macOS 的 `zip` 不是可选格式：Squirrel.Mac 靠它写 `latest-mac.yml`，只打 dmg 会静默丢掉自动更新。macOS 包固定 x64，Apple Silicon 经 Rosetta 2 运行。

```bash
npm version X.Y.Z --no-git-tag-version   # 同时改 package.json 与 package-lock.json
git add package.json package-lock.json
git commit -m "Release vX.Y.Z"
git tag -a vX.Y.Z -m "Release vX.Y.Z"   # 必须是 annotated tag
git push origin vX.Y.Z
```

- tag 必须 annotated：`git cat-file -t` 对轻量 tag 返回 `commit` 而不是 `tag`，会被 gate 拒绝，结果是 Release commit 有了、Release 页面空的。
- `package.json`、`package-lock.json` 与 tag 三处版本要一致；安装包文件名与三份更新清单都取自它，不一致会让自更新判断错乱。**功能改动单独一个提交，版本 bump 单独一个提交。**
- **任务管理器的「名称」列取自 exe 的 `FileDescription`，不是 `ProductName`**：
  electron-builder 25 的 `winPackager.signAndEditResources()` 写
  `appInfo.description || appInfo.productName`，而 `appInfo.description` 就是
  `package.json` 的 `description`。原来那句产品定位长描述因此在进程列表里显示成
  `A high-DPI-native replacement for Mendeley Desktop 1.19.8 (4)`。现在
  `description` 与 `build.productName` 同为 `Mendeley NG`，NSIS 安装包的
  `FileDescription` 也跟着变短；长描述移到 `build.linux.description`，Linux
  desktop 的 Comment 仍是原句。护栏在 `tests/windows-file-description.test.ts`。
  已安装 exe 的版本资源是打包时写入的，改配置要在下一次发版后生效。
- gate 还要求 tag 版本数值高于线上 latest，同一版本号不能打第二次 tag 指向另一份代码。
- `scripts/hooks/post-commit` 会自动推 `main`（见第 4 节），所以最后只需推 tag。手动运行（`workflow_dispatch`）没有 tag，不做 commit 绑定。

### 只编译，不发布

打开 [Build installers](https://github.com/shenyunhang/Mendeley-NG/actions/workflows/release.yml) → **Run workflow → main → Run workflow**。也可用已有的 Git 推送权限触发同一构建，不必为命令行额外登录 GitHub：

```bash
tag="build-$(git rev-parse --short HEAD)"
git tag -a "$tag" -m "Build desktop installers"
git push origin "refs/tags/$tag"
```

打开本次运行的 **Artifacts**，按系统下载 `Mendeley-NG-windows` / `Mendeley-NG-macos` / `Mendeley-NG-linux`，解压即是上表的安装包，产物保留 30 天。`build-*` 标签与手动运行都不创建 Release，也不向已安装的客户端推更新。同一提交已有构建标签时，在原运行页点 **Re-run all jobs**，不要覆盖标签。

### 代码签名与公证的配置

未签名的 Windows 安装包每次安装都弹 SmartScreen 的「未知发布者」，要点两次「更多信息 → 仍要运行」；未签名或未公证的 macOS 包会被 Gatekeeper 拦下。消除它只有一条路：**用代码签名证书签名**。

Windows 要一张 OV 代码签名证书（IV 声誉建立更快；各 CA 价格差异大，属个人开支），拿到 `.pfx` / `.p12` 与密码：

```bash
base64 -w0 cert.pfx > cert.b64      # Linux / Git Bash
certutil -encode cert.pfx cert.b64  # Windows cmd
```

到仓库 Settings → Secrets and variables → Actions 建两个 secret：`CSC_LINK` 是上面那串 base64 单行文本，`CSC_KEY_PASSWORD` 是 pfx 的密码。

macOS 用另一张证书（Apple Developer ID Application），另建五个 secret：`MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。前两个用于签名，后三个用于公证；证书 secret 按平台隔离，Windows 的 OV 证书不能发给 macOS job。

`build.mac.notarize` 为 `true`，上面三个 Apple secret 由 macOS job 注入后才真正公证；fork 没有这些凭证时 `scripts/package-installer.mjs` 临时传 `-c.mac.notarize=false`，构建照常成功。Windows 的 `build.win.signtoolOptions` 时间戳服务器必须走 HTTPS 的 RFC3161：没有时间戳，证书一过期签名就失效。

electron-builder 读到证书环境变量就自动签名，读不到就静默跳过——安装包照样能编出来、能运行，看不出区别。所以每个打包 job 之后都跑 `npm run signcheck`；三档判定口径（无证书只警告、配证书强制、仓库变量 `RELEASE_SIGNING_REQUIRED=true` 强制且先查 secret）见第 7 节。本地自查：`npm run signcheck`，或显式 `REQUIRE_SIGNATURE=1 EXPECT_SIGNING_SECRETS=1 CSC_LINK=… CSC_KEY_PASSWORD=… npm run signcheck`。

新证书的声誉要下载量积累一段时间才会完全消失提示，这是 SmartScreen 的机制，不是配置问题。

### 自检口径

`--smoke` 拍三张到系统临时目录：`mendeley-ng-smoke.png`、
`mendeley-ng-smoke-light.png` 与点开 PDF 之后的 `mendeley-ng-smoke-pdf.png`；浅色是
临时改 DOM 拍完还原，不动用户配置。前两张都在点开第一行 PDF **之前**；点开之后另读
canvas 后备尺寸与 CSS 尺寸（前者应是后者的 `dpr` 倍）——这是验证高 DPI 是否生效的
唯一可靠办法，比肉眼看截图靠谱。

自检会造一次合成选区验证文本层能选出文字并算出正确矩形，然后把配置与
`annotations.json` 按文件快照恢复回去。开跑前检查有没有第二份 Mendeley NG 在跑
（两份会写同一个 `config.json`，跑出来的红是随机的），有就拒绝；确需降级用
`SMOKE_ALLOW_OTHER_INSTANCE=1`。

`--demo` 与真实库自检分开。每次生成独占的临时 profile，不读个人凭证、禁用更新；
论文与 PDF 当场生成，索引也就地建。Windows 打包后运行
`npm run demo -- --executable "dist/win-unpacked/Mendeley NG.exe" --out dist/acceptance`，
逐项验证安装目录内的详情、PDF、全文搜索与主题，而不是回退到仓库里的开发版。
真实库自检的全文索引也独占临时目录，不使用或清空外部指定的 `MENDELEY_FT_DIR`。
`--perf` 用真实库、跳过同步、只测不判，同时记 `longtask` 与 rAF 帧间隔。

---

## 3. 代码结构与分层

```
electron/main/
  index.ts              入口：单实例、启动时序、PDF 自定义协议与流释放
  launchMode.ts         选择启动模式，按需加载演示、自检、测量及被引刷新
  desktopIpc.ts         窗口控制、系统主题与进程级订阅的注册和清理
  window.ts             窗口创建、隐藏的系统标题栏与 bounds 记忆、往渲染器推状态
  menu.ts               隐藏的中文角色菜单，保住复制/粘贴/开发者工具的快捷键
  instance.ts           单实例锁与第二次点击
  library.ts            同步（增量水印、PDF 挂载、缓存合并）
  mendeley.ts           Mendeley REST 客户端
  auth.ts / lookup.ts   OAuth 窗口、Crossref / arXiv 查元数据
  store.ts / pdfindex.ts / pdfname.ts  本地缓存、文件名匹配、命名模板
  fulltext.ts / ftops.ts 正文索引与驱动层
  refsindex.ts           参考文献索引
  citationCounts.ts      本地被引次数表（按来源分槽，不写回云端）
  citationCountSources.ts  OpenAlex / Semantic Scholar 匿名 DOI 取数
  citationRefresh.ts     一次有界、可停止的全库补查（界面与命令行共用）
  citationRefreshCli.ts  --citation-refresh 的日志与结果行
  updater.ts / demo.ts / perf.ts  自更新与两种开发期运行模式
  smoke.ts              冒烟入口：窗口、快照、共享 expect、收尾与配置恢复都留在这里
  smoke-*.ts            六个纯 Node 断言块 + smoke-ctx.ts 的共享类型，静态 import
  ipc/                  library / system / docs / marks / refs / files / citationCounts，按域注册
  ipc/timing.ts         仅 --perf 装的 ipcMain.handle 计时，量主进程侧耗时
electron/preload/index.ts  contextBridge，按 Api 契约暴露白名单方法
src/
  App.tsx               组装层：串联状态域和视图，切换全窗阅读与三栏文献库
  components/AppHeader / LibrarySidebar / WorkspaceRoute / LibraryList / CatalogResults
                        工具栏、文件夹、视图分派、列表操作、表格或双行列表与检索结果
  components/ReadingPane / OperationProgress / AppOverlays  右栏、进度、弹窗与菜单
  lib/hooks/useCatalog.tsx  列表派生与缓存；双行模式只影响本窗口，不写回用户列配置
  lib/detailsDraft.ts   仅提交改动字段，保存和刷新期间按字段保护后续输入
  global.d.ts           唯一的 IPC 契约 Api
  window.d.ts           Window.api 的 ambient 声明（与 DOM 隔离）
  components/           视图组件，PdfViewer.tsx 是阅读器、TitleBar.tsx 是工具栏内的窗口身份片段
  lib/allDocumentFields.ts  把缓存记录展开成字段名/值行，并把编辑还原成 PATCH body
  lib/hooks/            React 状态簇，按「谁跟谁一起变」切
  lib/hooks/useOverlayStack.ts  设置面板与三张工具条卡片的状态 + 一次 Esc 关一层
  lib/searchScope.ts    唯一的检索归一化、范围枚举与篇内查找词长
  lib/libraryOrder.ts   全库排一次序、按序过滤匹配行的纯规则
  lib/mergeFields.ts    查重合并只补空缺字段的纯规则
  lib/budgets.ts        下载并发、路径 flush 与批量进度的具名预算
  lib/                  与 React 无关的纯规则，可直接在 Node 里 import
  lib/overlayStack.ts   浮层优先级的纯规则 topOverlay
  lib/configWrite.ts    渲染层所有配置写入的统一入口
  lib/batch.ts          批量动作的进度节流与失败名单，不碰 React
  styles.css            样式唯一入口，只有一串按原顺序排列的 @import
  styles/               样式分片，规则顺序不可重排；starfield.css 引用四型随机星图并只做合成器动效
shared/                  三端共享：类型、规则常量、原子写、安全策略、IPC 载荷上界、索引规则
  citationRefreshPlan.ts 纯规则：哪些文献、哪些来源槽位要补查，以及数量上限
                         ipcInputCaps.ts：跨 IPC 的条数/长度上界与「前缀+overflow / 整批拒绝」两类规则
                         indexedFileRules.ts：两套索引共用的文件判定、片段与进度
                         fulltextRules.ts：全文表的形状、偏移、页码与 worker 故障
                         librarySync.ts：把云端回答变成同步提议的三条纯规则
                         pdfFontOptions.ts：pdf.js 字体资源的目录名与两种取法
                         titleBarTheme.ts：单行 chrome 的高度、两套主题色（CSS 变量的镜像）
                         与把 system 解析成深 / 浅的 resolveTheme
                         其余纯规则按用途全名命名：答复身份门、在飞合并、等待队列上界、
                         保存搜索范围、故障常量与进度发送门，不在此逐个列全
tests/                   Vitest 单测：shared / renderer-pure / security / refactor-regression
                         文档源码串护栏：约定句写进 HANDOFF 后由用例读回断言，
                         改文档措辞要以这些断言为准
                         main-ipc-system / main-ipc-files（Electron 用替身，捕获 handler）
                         main-library / main-marks（同步 pull、标注与阅读位置的接线）
                         library-sync / overlay-stack（抽出的纯规则）
                         pure-modules（export / importText / updateText / doctypes 的纯 Node 用例）
                         refactor-2026-11-16（页数与归一化的逐值差分 + 源码串护栏）
scripts/
  _shared.mjs           脚本共用：仓库根、Electron 路径、打包版可执行文件路径、环境清理、UA
  verify-build.mjs      产物校验，ci.yml 与 release.yml 只调这一份
  package-installer.mjs 唯一的打包入口，dist* 与 release.yml 共用，强制 --publish never
  verify-release-tag.mjs gate：版本单调性 + tag→commit 绑定
  semver.mjs            无依赖的数值 semver 比较
  release-assets.mjs    每个平台应上传的文件清单（含伴随 .blockmap）
  verify-release-assets.mjs / verify-update-manifest.mjs  发布附件清单 / 安装包与块图字节校验
  packaged-exe.mjs / smoke-update-schedule.mjs  打包版可执行文件路径 / 更新调度离线验收
  copy-pdf-assets.mjs   prebuild / predev 填 Vite publicDir 的 cMap 与标准字体
  ...                   启动器、token、假库与截图、图标与星图、worker 拷贝、签名自查、钩子
docs/screenshots/        README 的四张图，由 npm run demo 生成
analysis/                三份分析报告（架构实现 / 演化 / 第一性原理与巧思，各含 md + 自包含 html）；
                         端到端诊断与代码级重构：一份总报告 + 83 份分轮报告（仅 md）
.github/workflows/       ci.yml（三 runner 的类型 / 单测 / 构建 / 产物）、
                         release.yml（gate + 三平台打包 + 合并发布）
vitest.config.ts         test 只收 tests/**/*.test.ts，环境为 node
electron.vite.config.ts  main / preload / renderer 三段构建配置
```

分层约定：

- **哪一层能改状态**：`App.tsx` 与 `src/lib/hooks/` 持有状态；`src/lib/` 与 `shared/`
  是纯规则，不碰 React / DOM，所以主进程、冒烟和单测都能直接喂假时钟与手控 promise
  去验证。判断一个 hook 该不该拆，看「这段回答哪个问题」，不是「这段长不长」。
- `useConfig` 必须在 `useLibrary` 之前调用，后者用前者的 `syncOnStart` 决定是否启动同步。
  `PdfViewer` 只留缩放、翻页、拖选与 JSX；几何 / 位图 / 文本 / 查找 / 选区放
  `src/lib/pdf*.ts`，连续滚动账本放独立 hook。
- 类型只在 `shared/types.ts` 改，不在三处各写一份；跨 IPC 的规则（页数预算、位图尺寸、
  夹取、延时、静默失败、路径策略）也只留一份，别在调用点手抄。检索归一化只有
  `src/lib/searchScope.ts` 一份；两套索引的基础设施共用 `shared/indexedFileRules.ts`，
  全文表的只读规则在 `shared/fulltextRules.ts`；纯规则下沉时同步在 `tests/` 留一份
  旧表达式逐值差分，探测器先喂旧写法证明抓得到。
- `src/global.d.ts` 定义唯一的 `Api`，preload 用 `const api: Api = {...}` 在编译期照它
  校验；`src/window.d.ts` 只提供 `Window.api` 的 ambient 声明，这样主进程工程 import
  契约时不会被拉进 DOM 的 `Window` 类型。
- 所有尺寸用 rem（`--ui-fs` 为基准），不写死 px，否则字号旋钮失效。
- 主进程产物必须是 CJS，`package.json` 里不能加 `"type": "module"`；
  `contextIsolation: true`，renderer 拿不到 node，所有能力走 `window.api`。
- 新增 IPC 通道按「属于哪个域」放进 `electron/main/ipc/` 对应文件，不往入口列表里插。
- `--smoke` 走动态 `import('./smoke')`，作为独立 chunk 与 `index.js` 平级产出。
  `electron.vite.config.ts` 的 `chunkFileNames` 必须保持这个布局：主进程用 `__dirname`
  定位 preload、renderer html 和项目根，chunk 多一层目录会让这些路径全部失效。

---

## 4. 工程约定

### 数据与凭据

- token 在 `<userData>/token.json`、`<userData>/mendeley-token.json` 或环境变量
  `MENDELEY_TOKEN_PATH` 指向的路径；应用会依次找。
- `library/` 下：`library.json`（文献与文件夹）、`annotations.json`（标注）、
  `config.json`（偏好）、`notes.json`（文献级笔记，只在本机、界面写明不同步）、
  `reading.json`（阅读位置）、以及全文索引文件。换机器要重新导入 token。
- `config.json` 的 `theme` 取 `dark` / `light` / `system`，缺省与非法值都按 `system`
  处理；显式写过 `dark` / `light` 的旧配置保持原样，不随默认值迁移。
- `config.json` 的 `openPaperIds` 是标签栏的文献 id（按标签顺序），`activePaperId`
  是正在看的那篇。只存 id：启动时从当前 `library.json` 查回记录，云端同步过或被移入
  回收站的旧 id 直接丢弃，不会带回过期的 `Doc` 快照；页码不存，仍由 `reading.json`
  恢复。恢复要等配置与本地库都就绪，只做一次；恢复出的标签一律是固定标签。
- 提交前确认没有 `token.json` / `.env` / 硬编码个人路径入库，`.gitignore` 已拦截。
- `store.ts` 有两个读口。`loadLibrary()` 返回可编辑的深副本（`ensureLibrary()`
  同，只留给测试与小表），写 handler 一律走 `queueLibraryWrite()`；
  `loadLibrarySnapshot()` 返回缓存对象本身，只给只读调用方
  （`library:load` IPC、PDF 路径白名单、导出路径守卫、sync 的 `started` / `current`、
  `saveLibrary` 取 watermark）。后者**不得原地改**，否则未保存的编辑会留在缓存里被
  下一条通道读走。`refsindex.candidates()` 也只读快照，并把「哪些 PDF 还在」按
  快照身份 + `CANDIDATE_MAX_AGE_MS` 缓存：库一写就是新对象，PDF 自己在盘上消失
  也有时间上限兜住；build 仍逐篇 `statSync`，不会拿缓存的猜测去建索引。
  `loadAnnotations()` 同样按纳秒文件戳缓存解析结果、返回行副本、写后失效，
  但 `assertAnnotationTable()` 必须读真实文件，写守卫不能走缓存。缓存里另有一张
  `byId` 索引，`findAnnotation(id)` 只克隆命中的那一行；`annotations:syncAtStart`
  每次上传前用它复查标注是否还在，不要再退回 `loadAnnotations()` + `find()`——
  那会变成每条高亮一次整表分配与线性比较，全在主进程同步执行。同一份缓存里的
  `byDocId` 让启动同步按文献取行时也不必过滤整表，门是 `annotationRowsByDoc()`。
  `npm run perf` 的 `library:load` 连读六次从 115.1ms 降到 17.2ms（5733 篇，
  隔离 userData 实跑），启动 IPC 总阻塞从 536.7ms 降到 223.2ms。
- 原子写盘统一走 `shared/atomicJson.ts` 的 tmp + rename。`token.json` 等凭据与
  `saveConfig` 的内联写法是**刻意例外**：前者涉及 inode / 明文 tmp / 文件权限，后者
  受一条源码串断言守护。动这两处先改约定和断言。
- `library.json` 是写盘上的另一个例外：它走 `store.ts` 里唯一的写队列
  `queueLibraryWrite()`，磁盘两步用 `fs.promises`，固定 `<file>.tmp` 名靠队列串行
  才安全。队列头才读新鲜快照、跑 mutator、`JSON.stringify`，所以两次编辑不会互相
  覆盖，失败的任务也不会毒化队列；写成功后 `rememberLibraryWrite()` 用刚写入的
  `lib` 与 rename 之后的纳秒 stamp 回填 `libCache`（含 `byId`），读口仍走同一套
  stamp 检查，外部改写照样让它失效。`writeYieldPoints()` 描述整批让出点：每 8 个
  mutator 一次，外加 stringify 前与 rename 后各一次，让写阶段两端也不独占事件循环。
  mutator 必须**替换**行而不是原地改行，因为数组里的行与只读缓存共享对象；
  现在 mutator 收到 `(lib, draft)`，`draft.replaceDoc(id, ...)` 换掉的是
  `libraryForWrite()` 那张新数组的一个槽位，行对象仍是新建的，不是改缓存行。
  `saveLibraryFromSync(reconcile)` 也进同一条队列，`library.ts` 会 await 它再发
  `done`；同步的 `loadLibrary()` / `ensureLibrary()` / `saveLibrary()` 留给自检与测试，
  真实 handler 不再用它们。三方对账由 `library.ts` 把规则作为回调交给
  `saveLibraryFromSync`，在队列头拿 `libraryForWrite()` 的新鲜快照执行：读、决策、
  写是同一条链上的一步，不存在「对账读完、上一次本地写盘完成」之间的 IO 窗口。
  回调要返回 `docs` / `folders` / `trashedIds` / `syncedAt`，store 把真正写入的答案
  回给调用方，状态行与渲染端拿到的就是落盘的那一份，不能各说各话。
  如果已有 `syncedAt` 晚于本次拉取开始时间，不能把它用作增量起点。先全量拉取，成功后
  即便行没有变化也要把异常水位回退落盘；请求失败不提前推进。正常增量仍保留一分钟重叠。
- `saveConfig()` 写完显式作废 `configCache`：本进程一次同尺寸的原子改名可能落在
  同一个文件系统时间戳刻度上，`mtimeNs:ctimeNs:size` 三元组不变时，只靠戳判断的
  `loadConfig()` 会把刚写的新设置说成旧的；外部手改仍由戳兜住。
- 配置写盘在渲染层统一走 `src/lib/configWrite.ts` 的 `writeConfig`。它把**错误对象**
  交给 App 注册的 reporter，由 App 用当前语言拼出可操作的一行；原始异常在这里只进
  console。不让「内存已更新、磁盘没写进去」无声发生，也不让英文模式看到中文报错。
- 搜索框的历史词存在 `config.json` 的 `recentSearches`，最新在前、最多 12 条、每条
  不超过 120 字。规则在 `src/lib/recentSearches.ts`，`safeConfigPatch` 另有独立的
  形状与上限校验；`useConfig` 启动时清洗，App 在词静止
  `RECENT_SEARCH_SETTLE_MS` 后才写一次，清空时也会取消在途计时器。输入框用原生
  `<datalist>` 提供建议，不新增浮层，因此不进 Esc 栈、不需要焦点陷阱；不要在它
  上面叠自定义下拉，那会把键盘与 Esc 的单一所有权拆成两份。
- `dialog:openFiles` 回的是 `shared/importFileRules.ts` 的 `PickedImportFiles`
  （`files` + `skipped` + `overflow`），不是裸数组。选中的文件在对话框开着时
  消失或读不动，主进程用 `{ skipped: name }` 记名而不让整个 handler 失败；
  App 把名字接进错误横幅，其余文件照常走同一条导入路径。`global.d.ts` /
  preload / App 三处共用这一个形状。一次选中超过 `MAX_PICKED_FILES=200`：
  三路读池只限制并发、不限制跨 IPC 的字节数，所以
  `limitPickedFilePaths()` 取对话框顺序的前缀，`overflow` 回剩下的条数，
  App 另给一句「分批再选一次」。两种「没能导入」可以同时发生，横幅把两句
  接在一起，不互相覆盖。条数之外还有字节闸门：读之前先 `fsp.stat`，
  `pickedFileByteCap()` 按扩展名给单文件上限（PDF 256MB、书目 16MB），
  三条泳道共用 `pickedBudget.used` 与 512MB 总预算；超限的同样记进
  `skipped`，不让 `MAX_IMPORT_PDF_BYTES` 这道跨 IPC 之后的检查独自承担
  内存风险。规则在 `shared/importFileRules.ts`。
- 面板里的批量动作统一以 `BATCH_PROGRESS_STEPS` 为进度上限：下载条每完成
  一项就 `setDlRun` 会重渲染整个窗口，现在按二十步推进并补末步；本地路径仍按
  `DOWNLOAD_FLUSH_EVERY` 攒批。文件夹批量的成功集与拖放 id 集一律用 `Set`，
  两条撤销路径都走 `runBatch` 的有界池，不要退回裸 `for await` 或裸 `Promise.all`。
- 更新命令的失败是 **resolved verdict**：`checkUpdate` 回 `{ error }`、
  `installUpdate` 回 `{ ok: false }`。「更多」菜单与设置页一样要读这两个形状，
  只挂 `.catch()` 会让真实的失败静默。
- `PdfViewer` 页码框用 `pageDraft` 存输入中的字符串，Enter 或失焦才 `goPage`；
  受控数字会让输入「123」触发三次 pdf.js 重绘、三次阅读位置写入与三次滚动。
  `DetailsPanel` 的星标 / 已读共用一个 `flagsBusy` 门并在门内显示「保存中…」，
  避免受控复选框不动时读者连点、连发互相竞态的 PATCH。
- `.swatch` 是 26px 热区 + `background-clip: content-box` 的小色块，
  `.cite-open` 是 26px 下限与 `4px 8px` 内距；两者都沿用 8px 节奏与
  `:focus-visible`，不要为了省几像素把热区缩回去。
- 同步与回收站恢复的 PDF 匹配不再在主线程读盘：`pdfindex.ts` 的
  `readPdfNames()` 用 `fsp.readdir({ withFileTypes: true })` 排除同名目录，
  `matchPdfFiles()` 是纯规则，队列头只做后者；`library.ts` 的拉库尾巴用
  `attachPdfsAsync()`，`trash:list` 在云请求之前先起 `readPdfNames()`、拿到
  云端答案后用 `matchPdfFiles()` 施加，两者共用 `pdfNameFlights` 的在途共享。
  `keepLocalPdfPathsAsync()` 把「旧路径还在不在」的去重问题
  交给 8 条通道的异步 `fsp.access`，答案仍由原来的同步规则施加。同步的
  `attachPdfs()` 只留给自检与测试，不要在 handler 里再调用它。
- `reading:set` 每次先 `loadReading()` 再合并再 `saveReading()`，不留进程内快照。
  曾经缓存一份在 handler 闭包里，外部（第二个窗口、恢复、手改）一写就过期，
  下一次 set 会把旧页码写回去，而 `reading:load` 读的是文件、两边答案不一致。
  文件只有每篇一个页码，多读一次的成本可以忽略。
- 笔记同步写与异步写都在 `updateNote` 检查是否有改动和剩余条数。无变化跳写，超限明确报错。
  `assertNotesBytes` 在创建临时文件前按最终 JSON 的 UTF-8 字节数核对读上限，校验与写盘共用一次序列化。
- 页码只有当前 PDF 成功打开且恢复或跳转已提交后才允许写回；加载中的默认第一页不代表阅读进度。
  渲染层的页码写入在 `PdfViewer.tsx` 的 `savePosition` 一处：翻页 600ms 后落盘；
  `doc.id` 变化时 effect cleanup 立即把**该次渲染闭包里**的 id 与 page 写下去，
  否则 debounce 窗口内刚翻到的那页既没进 `resumeRef` 也没进文件；翻页本身只重新
  计时，靠 `currentDocId` 与闭包 id 是否相等区分这两种 cleanup。关窗的
  `beforeunload` 与切到详情时的组件卸载共用一次尽力保存，renderer 可能在
  invoke 完成前就没了，真正的保证仍是那次 debounce。恢复只认 `reading.json`，
  不在 config 里另存一份页码。
- `library.json` 是例外：十二兆字节、主进程有几十处调用点，所以
  `loadLibrary()` 留了一份按 `mtimeNs` / `ctimeNs` / 字节数校验的解析缓存，
  每次写入都会显式丢掉它，返回的每一行及其数组字段都是副本。这与上面
  `reading:set` 的闭包快照不是一回事：那份没有校验、外部一写就过期；这份
  每次读都对文件身份，外部写入、手改和本进程写入都必然失效。其余四个
  小 JSON 仍然每次读盘，不为省几毫秒引入同一类风险。

### 仓库

- 远端 `github.com/shenyunhang/Mendeley-NG`，分支 `main`。
- `scripts/hooks/post-commit` 是自动推送钩子的规范副本，新 clone 后复制到 `.git/hooks/`
  并 `chmod +x`；`.git/hooks` 不进版本库。临时不推用 `GIT_AUTO_PUSH=0 git commit`。
- 安装包不进 git，走 GitHub Release 分发；版本 bump 单独一个 commit，
  `package.json` 与 `package-lock.json` 的 `version` 必须与 tag 一致。
  tag 必须是 annotated（`-a`）：轻量 tag **会**触发 workflow，但会被 `release.yml` 的
  gate 拒绝；gate 还要求版本号数值上高于线上 latest release。
- `scripts/_shared.mjs` 是所有脚本的公共底座：仓库根（从 `import.meta.url` 算，不看 cwd）、
  Electron 二进制、打包版可执行文件路径、`cleanEnv()`（剔除
  `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS`）、`UA`。
  新增脚本不要再抄这四样。`UA` 在 `shared/userAgent.ts` 里还有一份 TS 字面量（CJS 主进程
  不能直接 import `.mjs`），`tests/refactor-2026-11-16.test.ts` 逐字比对两份，改一边忘
  另一边会红。`scripts/verify-build.mjs` 是产物校验的唯一实现，两个 workflow 只调它。

### 图标与截图

- 图标只改 `scripts/make-icon.mjs` 的形状表；`assets/logo.svg`、`build/icon.ico`、
  `build/icon.png`、`assets/icon.png` 全是脚本产物并故意提交（CI 没有 SVG 光栅化器）。
  手改产物会在下次 `npm run icon` 被覆盖，位图与矢量必须同一份描述。
- 星图只改 `scripts/make-starfield.mjs`；`assets/starfield-<构图>-<主题>.svg`
  共八份是脚本产物并故意提交，理由同图标：打包不需要生成器。
  `npm run starfield` 重建，同一构图的深 / 浅两份星点坐标必须逐值相同
  （测试护栏守着），并且都不含尘埃暗纹。
- 光栅化用脚本自带的 4 倍超采样 + 面积平均，不用 Electron 渲染 SVG。
  在 16 px 检验形状，不设彩色底板；`assets/logo.svg` 保持在 4 KiB 以内，否则
  `.about-logo` 会从内联 data URL 变成外链。
- README 截图只许用 `npm run demo` 生成的四张虚构库图，不许对真实库拍照。
- 隐藏窗口不主动重绘，`capturePage()` 可能交回上一帧：`demo.ts` 的 `shot()`
  先等界面内容就绪再等两帧截图。演示窗口从第一张起就禁用 CSS 过渡，避免系统主题
  切到虚构库的深色、或最后切回浅色时拍到过渡中的按钮。产品里的过渡照常保留。
- 加了过渡的组件改主题色时留意 `--bg-2` / `--fg`：它们是
  `shared/titleBarTheme.ts` 里系统标题栏按钮颜色的镜像，不能只改 CSS。

### 测试纪律

- 纯规则配固定输入的行为断言；源码串断言只用来佐证接线，重构时应随产品代码一起
  校正并写明旧串为什么不再成立，**不放宽判据**。
- 主进程 handler 的桩打在输入侧：替身 `electron` 及被 import 的云端客户端、缓存、
  索引驱动，捕获 `ipcMain.handle` 后直接调用 channel。别给产品模块本身打桩，
  也别让 `app.getPath('userData')` 落到真实用户目录。临时目录要在异步用例
  `await` 完之后再删，否则断言读的是已经被清理掉的文件。
- 以「没有找到任何 X」为结论的断言，先证明探测器找得到 X（喂一段旧代码进去必须抓到）。
  数调用点数 `name(` 而不是 `\bname\b`，并排除声明与 import 路径。
- 抽共享规则前把旧表达式逐行抄进测试、对大批量输入逐值比，并单独证明退化差异真实存在。
  共享常量不等于共享规则，「怎么夹取」也要收进同一模块。
- 回退验证的判据是红点逐条一致、基线连跑多轮；先怀疑机器、再怀疑代码、最后怀疑
  自己的改动，方法是撤掉改动再跑一遍，而不是盯数字猜。
- 桩打在被测代码的输入侧，不打在被测代码身上；对照的两端必须来自同一个对象。
- 冒烟里「按年份翻方向」的断言读的是**可见**结果卡的 `.res-year`。`sortValue`
  曾把没年份的文献当成 0，升序时它们排在最前；`--res-h` 从 5.2 提到 6.4rem 后
  一屏卡片变少，整屏都是无年份文献，`yearsShown()` 直接返回空数组，
  连红两条断言。产品侧现已让无年份文献两个方向都排最后（见 §8.3）；冒烟仍保留
  「滚到第一批有年份的卡片再读」作为兜底，判据（真实年份严格升序、首尾年份
  对调）一个都没放宽。别改成「配置里 dir 翻了就算过」。
- 写下的诊断动手前要复核一次；文档不写死会变的数字。
- 冒烟窗口隐藏且 rAF 节流，等待被测对象用 `until` + 上限而不是固定 sleep；
  前提要单独写一条会说话的断言，前提不成立时别静默跳过后续断言。
- 跑冒烟时别在旁边跑 `npm run build` / `npm run perf`，它们会改 `out/` 或抢真实库。
- 安装版开着又必须跑冒烟时，**别直接 `SMOKE_ALLOW_OTHER_INSTANCE=1`**：两份会写同一个
  `config.json`，红是随机的。改用隔离数据目录——把
  `<userData>/library`（约 80MB，含 library.json / fulltext.dat）拷到临时
  `--user-data-dir` 下，再用 `MENDELEY_TOKEN_PATH=<真实目录>/token.json` 指向**原文件**
  （不复制凭据），最后 `SMOKE_ALLOW_OTHER_INSTANCE=1 npm run smoke -- --no-sync
  --user-data-dir=<临时目录>`。这样守卫仍会提示「另一份在跑」，但两边写的不是同一个
  config，降级是安全的；`findToken()` 也会返回 true，启动同步那两条断言不会误红。
  跑完删临时目录。`--smoke` 带 `--user-data-dir` 时启动脚本会按平台默认的
  `<appData>/<name>` 自动补上 `MENDELEY_TOKEN_PATH`（仅当真实 token 存在且调用方没设），
  显式设置的值优先；上面那行环境变量因此是可选的双保险，不再是漏设就崩的开关。
- **源码串护栏不能假设 LF**。三平台 CI 里 `windows-latest` 的 checkout 是 CRLF，
  `toContain('.title-bar {\n  display: none;')` 本地通过、CI 从 `997c514`
  起连红五个提交，release 也跟着卡在单测；读文件先把 `\r\n` 归一成 `\n`，
  `tests/title-bar-theme.test.ts` 另有一条护栏禁止 `toContain` 的参数里再出现
  `\n`。改这类断言后，用一份 CRLF 副本（`git ls-files` 拷出文本并换行转换、
  软链 `node_modules`）跑一遍完整 `typecheck`/`test`/`build`/`verify:build`，
  别只信本地 LF 的绿。

---

## 5. IPC 与信任边界

渲染进程是 `file://` 页面、`contextIsolation: true`，但它发过来的**数据仍然不可信**。
所有路径与输入校验集中在 `shared/pathPolicy.ts`，平台参数可注入以便确定性测试：

- `mendeley://pdf/<path>` 只服务 `pdfDir` 根内的文件，或 `library.json` 里已登记的
  `localPdf` 附件（`canServePdf`）。别把这个协议当成第二个文件 API。**不要新增任何
  「传一个路径进来、直接 `fs.readFileSync` 返回字节」的 IPC 通道**：那种通道绕过
  `pathPolicy` 且渲染层无法证明路径是自己的 PDF。
  `tests/refactor-2026-11-16.test.ts` 有源码串护栏防止这类通道回来。
- `export:leave` 的每个 `files[].name` 与 `copies[].to` 先经 `resolveInside` 解析到所选
  目录内，任何一个越界就整批拒绝；`../`、绝对路径、盘符相对名、UNC 与 NUL 都拒收。
  复制源 `from` 不限制，导出的是用户自己的 PDF。
- `dialog:saveText` 的 `name` 只取 basename，`ext` 只接受字母数字后缀。
- `dialog:openFiles` 的路径来自主进程自己弹的 `showOpenDialog`，不是渲染层传进来的，
  所以它可以在 handler 里直接读盘。它按文件名返回两种载荷：书目格式是 UTF-8 `text`
  （进导入预览），PDF 是原始 `bytes`（按 UTF-8 读二进制会损坏文件）。规则在
  `shared/importFileRules.ts`，一次可混选，渲染层分流后 PDF 走与拖放同一条
  `doc:importPdf`。别把它改成「渲染层给路径、主进程读字节」的形状。
- `shell:openExternal` 只放行 `http:` / `https:`（`isSafeExternalUrl`）。
- **并发池限的是「同时几件」，不是「总共几件」**。所有跨 IPC 载荷的条数与长度上界
  集中在 `shared/ipcInputCaps.ts`：`pdf:rename` 模板、两个搜索通道的查询串、
  `export:pdfPlan` 的文件数、整个 `export:leave` 载荷、`annotations:push` 批次，
  以及 `safeConfigPatch` 的模板与目录文本。上限都远高于界面能产生的真实值，
  所以合法动作的答案一字不变。形状分三类，别混用：`limitExportPlanFiles` 取有序前缀
  并回 `overflow`（渲染层出整句提示与下一步，跟 `limitPickedFilePaths` 同规约）；
  `isWithinExportPayloadCaps` 与 `isValidHighlightBatch` 超限时**整批拒绝**
  （前者走既有 `{ error }`，后者 reject 由标注层当作「仍是本地高亮」），
  因为截断一份导出目录或按下标配对的云端 id 会把错的东西说成对的。
  `export:leave` 的 `failed` 是 `skipSample` 的 30 条样本，真实数在 `failedTotal`，
  渲染端必须 `shownSkipCount(failedTotal, failed.length)` 才不会把 5000 说成 30。
- `theme:system` 是主进程单向告知 OS 深浅色与系统强调色（`SystemTheme`），渲染层
  只读、不传路径：`getSystemTheme` 取初值，`onSystemTheme` 订阅 `nativeTheme` 变化
  与窗口重新聚焦时的推送。
- `config:set` 只接受 `safeConfigPatch` 白名单内的键与类型；未知键、非有限数值、
  `theme` 不在 `dark` / `light` / `system` 之内、`__proto__` 类键一律丢弃。白名单用
  `satisfies Record<keyof AppConfig, true>` 声明，新增配置字段却忘了决定是否可写，
  是编译错误而不是静默忽略。写入 `ftPages` 时同步调 `setFullTextPages` 让索引立刻生效。
  `config:get` 与 `config:set` 的合并基线都走 `shared/configRead.ts` 的
  `restoreConfigAnswer(loadConfig(), configFallback())`：`loadConfig()` 对主进程保持宽容，
  交给渲染层的那一半复用写侧白名单，坏形状的 `views` / `openPaperIds` 不再中止 hydrate
  后被 `.catch` 吞成警告、又被 `.finally` 打开写门写回默认值。

契约与错误处理：

- `Api` 只在 `src/global.d.ts` 定义一份，preload 编译期照它校验；新增或改签名时
  两边不会再各自漂移。所有 `ipcRenderer.invoke` 都带返回类型断言，不留 `Promise<any>`。
- handler 的失败形态不统一：一部分返回 `{ error }`，一部分（例如 `doc:*` 在无 token 时）
  直接 reject。渲染层两种都要处理。
- 配置读取、全文索引控制、四个导出动作与本地缓存读取都有 rejection 边界；
  「静默失败」走 `shared/failures.ts` 的具名 `ignoreFailure` / `reportFailure` 两道门，
  不写没有名字的空 catch。`reportFailure` 的 reader 副作用失败由 App 注册的
  `setFailureSink` 显示一行「本地改动仍在」，启动期的 best effort 例外保持安静。
- 面向用户的失败文案只写一类原因和一件可做的事：`src/lib/actionFailure.ts`
  把 auth / network / file / other 分类成短句，原始异常只进 console、title 或日志，
  不回显 `ENOENT`、`fetch failed` 之类的开发术语。**所有**失败出口都走它：
  `configWrite`、`useUndo`、`usePdfAnnotations`（注入 `describeFailure`）、
  `DetailsPanel`、右键星标、参考文献三处 IPC、`AddByIdView`、
  工具条更新/外链与「复制列表」。动作名是字典键，由持有 translator 的一方传入；
  不要在纯模块里拼中文句子。
- 由点击发起的短异步动作统一走 `src/lib/actionGuard.ts` 的 `run`（带并发闸门）或
  `attempt`（不带闸门）：动作自己报名字，失败显示一行可操作文案并在 `finally` 释放闸门，
  二次点击明确回答「还在进行中」。不要再写没有 `catch` 的 `async` 事件回调，
  那样只会在窗口里留一个没有反应的按钮和一条 unhandled rejection。

---

## 6. Mendeley API 的怪癖

改这块之前必读：

- `GET /documents` 必须带 `?view=all`，否则不返回 `citation_key` / `file_attached` /
  `folder_uuids`。
- `api.mendeley.com` 有 Cloudflare 1010 拦截，所有请求（含 `/oauth/token`）都要带
  Chrome UA，规则在 `shared/userAgent.ts`。
- `POST /folders` 必须用 `application/vnd.mendeley-folder.1+json`，默认 content-type
  直接 415；`POST /folders/{id}/documents` 的 body 是 `{"id": did}`，不是 `document_id`。
- `DELETE /folders/{id}/documents/{did}` 成功返回 204，目标已不在该文件夹返回 409，
  重复调用会 500。
- 本地库是 SQLCipher 加密的，1.19.8 存在里面的凭据也取不出来，元数据只能走云端 API。
- `file_attached` 不可信，同步时额外拉一次 `/files` 交叉核对；`/files` 的分页 `marker`
  是文件自己的 `id`，不是 `document_id`，并加「整页都是见过的 id 就停」防死循环。
- `GET /files/{id}` 返回 303 到 S3 预签名地址，跳转时不要再带 Authorization 头；
  预签名下载并发高了是被拒不是排队，并发限 2–3、失败跳过、给进度和可停止。
- `POST /documents` 带 PDF 裸字节加两个头（`Content-Type: application/pdf`、
  `Content-Disposition: attachment; filename="..."`），一次建条目并自动附件。
  multipart 会被拒且报错有误导性；服务端会自己从 PDF 抽元数据，别用文件名回填标题。
  `doi` / `arxiv` 写在顶层无效，真字段是 `identifiers`。
- 云端把导入时收集的来源地址放在 `websites` 数组里，`url` 是另一个可编辑字段；
  本地缓存里几乎每篇的 `url` 都是空的。详情面板的「链接」输入框读写 `url`，
  它下面那组只读来源链接由 `src/lib/documentSourceLinks.ts` 从 `url`、每个
  `websites[i]`、`identifiers.doi` / `doi`、`identifiers.arxiv` / `arxiv`
  逐条推导，标签就是字段名，重复地址也各占一条，不写回云端。
- 详情面板的「全部字段」区块把缓存记录的每个键都列出来：`identifiers` 展开成
  点号路径、标量数组展开成 `field[i]`、作者 / 编辑按一行列出全部成员。除上方表单
  与专用控件已拥有的字段（`title` / `year` / `keywords` / `tags` / `folder_uuids` /
  `identifiers.doi` 等）和系统字段（`id` / `created` / `last_modified` /
  `profile_id` / `file_attached` / `localPdf` / 各项布尔标志）外都可编辑，改动随
  「保存到云端」一起 PATCH；点号路径合回父对象、索引路径重建数组、数字与布尔按
  原类型还原。云端不接受的字段会在回包里弹回原值，不要假装它保存成功。
  这张表是 `.details` 滚动流的末尾，不是折叠区，也没有自己的 9rem 可拖拽滚动盒：
  30 行按自然高度全部渲染，`.all-fields-head` 吸顶给出「{n} 项 · 可编辑 {m} 项」，
  整栏只有一个滚动条；「保存到云端」仍在固定的 `.meta-actions` 里。
- `POST /documents` 只接受固定 `type` 集合，用 `DOC_TYPES` 白名单做下拉；库里有但
  白名单没有的值留空并显示「（未设）」，别顶成第一项。
- 标注坐标是绝对 PDF 点，`top_left` 存 y 更小的那个点即视觉左下角，
  视觉顶部 = `pageHeight - max(y)`。`POST /annotations` 必须带 `filehash`
  （云端文件字节的 SHA-1），缺了会静默降级成 note 并丢 `positions`；
  `filehash + positions + text` 是 `sticky_note`，无 `text` 才是 `highlight`，
  所以高亮绝不能带 `text`。
- `POST /notes` 与 `GET /notes` 都是 404，文献级笔记只能落本地且界面写明不同步；
  `tags` 清空后 PATCH 回来的响应里没有 `tags` 字段（不是空数组）。
- `GET /metadata` 官方标着未实现，补全元数据走 Crossref / arXiv / `/catalog` 兜底。
  `GET /catalog?doi=` 可用，`?arxiv=` / `?isbn=` / `?pmid=` 会返回无关记录，
  arXiv id 一律走 `export.arxiv.org`。`/catalog` 拒绝匿名请求，按 DOI 添加时先传
  bearer，没 token 就降级到 Crossref。`/catalog` 会把标题改成句首大写，所以 DOI 解析
  用 Crossref 与 catalog 并行取再合并，重叠字段以 Crossref 为准。
- `/catalog?view=stats` 的 `reader_count` 是「把这篇加入 Mendeley 库的用户数」，不是被引次数，官方字段表里没有 citation count。三家**免注册**来源各自回答一个数，统计范围不同，绝不能合成一个：Crossref 单条 `/works/{DOI}` 自带 `is-referenced-by-count`（列表路由 `/works` 要把它写进 `select`），只统计已缴存参考文献的 Crossref 注册文献；OpenAlex `https://api.openalex.org/works/doi:{DOI}?select=doi,cited_by_count` 匿名可读 `cited_by_count`；Semantic Scholar `https://api.semanticscholar.org/graph/v1/paper/DOI:{DOI}?fields=citationCount` 匿名可读 `citationCount`（匿名共享限流，429 / 404 都算「没回答」，不是 0）。Google Scholar 没有官方 API，`robots.txt` 禁止 `/scholar` 自动访问；第三方 SERP 代理要注册付费，不算免注册方法。
- `MetaCandidate.citationCount` 不进 `patch`（`doc:patch` 的 body 发往云端）；`meta:lookup` 用缓存里规范化过的 DOI 与 `lookup(doc)` **并行**问 `fetchAnonymousCitationCounts()`，再把 `from === 'crossref-doi'` 那条和两家答案一起交给 `recordCitationCounts()` 一次入队写盘，推 `citationCounts:changed` 时带 `entries: CitationCountEntry[]`。`citationCounts.json` 是 v2：`docId -> source -> entry`，v1 单条 Crossref 表自动迁进 `crossref` 槽；缺某个来源不动它，绝不覆盖成 0。全量同步会整行替换缓存，所以这个数不能挂在 `Doc` 上；`citation_count` 列与排序从 `primaryCitationCount()` 派生的独立 map 读（优先级 Crossref → OpenAlex → Semantic Scholar，让旧表继续显示原来的数），未记录的排在最后；详情面板按 `CITATION_COUNT_SOURCES` 逐条列出各来源数值，悬停给各自口径与读取时间。单篇 `meta:lookup` 和全库补查均可写入。桌面启动先读本地表，再调用与手动刷新、命令行共用的 `refreshCitationCounts()` 补查缺失来源；没有可用记录时显示「—」。界面显示位置、触发时机与英文文案见 §8.3。
- `GET /documents?modified_since=` 与 `?sort=created&order=desc` 可用；
  `/deleted_documents` 是 404，`GET /trash` 是删除通道，每次同步（含增量）都取它的
  id 集合对账；彻底删除要 `DELETE /trash/{id}`。
- OAuth 没有 PKCE，code flow 必须带 `client_secret`；implicit flow 不返回 refresh token。
  需要输入一律用应用内 `AskDialog`，不用 `window.prompt()`（Electron 里会抛，
  但 `typeof` 是 `function`，静态检查看不出来）。

---

## 7. 环境与打包

- 某些 shell 会导出 `ELECTRON_RUN_AS_NODE`，带着它启动 Electron 二进制会退化成纯 Node，
  主进程死在 `app.whenReady()`。`scripts/start.mjs` 剔除该变量后再 spawn，
  不要改回直接 `electron .`；二进制路径由 `scripts/_shared.mjs` 读
  `node_modules/electron/path.txt` 得到，macOS 是 `Electron.app/Contents/MacOS/Electron`，
  不能写死 `dist/electron`。
- `app.quit()` 不接受参数，带退出码用 `app.exit(code)`。
- exe 内嵌图标由 electron-builder 的 rcedit 那一步写入，**不能**关
  `build.win.signAndEditExecutable`。它曾经被设成 `false` 绕过 rcedit 在本机的报错，
  结果是 0.1.130 及更早的安装包在任务栏、开始菜单和资源管理器里都是 Electron
  的默认原子图标，只有窗口和标题栏是对的。rcedit 现已可用：`npm run dist:windows`
  打出的 exe 有 9 帧 `RT_ICON`，256px 帧与 `assets/icon.png` 逐字节相同。
  `tests/app-icon.test.ts` 守住「开关不得设回 false」与「ico 必须含 16/32/48/256 帧」。
  窗口自己那份图标仍走 `new BrowserWindow({ icon })`，与 exe 内嵌的来自同一份
  `scripts/make-icon.mjs` 描述。
- 打包 `files` 是 `out/**/*`、`package.json`、`assets/icon.png`；`build/` 是
  buildResources 目录，不会打进 app，窗口图标用 `assets/icon.png` 那份副本。
- 四条 `dist*` 都委托给 `build` 与 `scripts/package-installer.mjs`，不再抄一遍构建链：
  `build` 是 `electron-vite build && node scripts/copy-worker.mjs`，四条命令都是
  `npm run build && node scripts/package-installer.mjs [windows|macos|linux]`，
  由后者统一加平台 flag、`--x64` 与 `--publish never`。`release.yml` 已经先跑
  `build` + `verify:build`，只调后半段，不会重复构建覆盖已校验字节。
  从前两条命令各写一份 copy-worker，改一处忘另一处就会装出没有 worker 的包，
  每篇 PDF 都抛 `No "GlobalWorkerOptions.workerSrc" specified`。
  **往 `build` 里加东西时不必再问 `dist`，但要确认四条 `dist*` 仍然只走
  `npm run build`。** `scripts/verify-build.mjs` 会断言两处都引用同一个打包脚本且
  脚本仍含 `--publish never`，并核对三个平台的 target、icon 与图标文件，
  改打包配置时不要绕过它。
- 主进程用 pdf.js 必须自带 worker。冒烟读 PDF 测不出打包缺件：要查
  `out/main/pdf.worker.mjs` 存在且大于 100 KB、`build` 脚本仍含
  `copy-worker`、四条 `dist*` 仍委托 `npm run build` 与 `package-installer.mjs`；
  CI 与 release 另有一道产物门禁，逐个 `node --check` 主进程、preload 与 smoke chunk，
  按 `index.html` 引用校验渲染层 ESM 产物，核对 `index.js` 里 require 的 chunk
  文件真实存在。复现打包缺件去看装好的包
  （`npx asar list …/resources/app.asar`），不是看源码目录。
- pdf.js 的字体资源是运行时按 URL 拼文件名取的，不是 JS 模块，Vite 发现不了
  漏拷：`prebuild` / `predev` 调 `scripts/copy-pdf-assets.mjs` 把
  `pdfjs-dist/cmaps`（169 个 `.bcmap`）与 `standard_fonts`（16 个 `.pfb`）放进
  Vite publicDir，构建后落在 `out/renderer/`。所有 `getDocument` 统一从
  `shared/pdfFontOptions.ts` 取 `cMapUrl` / `cMapPacked` / `standardFontDataUrl`：
  渲染层按 `document.baseURI` 拼 URL，主进程按 `out/renderer` 拼路径（Node 工厂
  用 `fs.readFile`，不吃 `file://`）。**安装包必须 `asarUnpack` 这两个目录**——
  Chromium fetch 不到 `app.asar` 里的文件，Electron 会把请求重定向到
  `app.asar.unpacked`。缺资源时 CID 字体加载失败，pdf.js 换 ErrorFont，canvas
  静默丢字形：插图的框线箭头都在、框内文字全空，篇级诊断还不会报错。
  该脚本按镜像同步：覆盖上游已有的文件、逐个删掉上游已不存在的，不整棵删除
  生成目录——185 个资源每次全删全拷既慢，也会被某些受管环境的批量删除守卫
  拦下，让 `npm run build` 直接失败。
- 诊断不能替文件背锅：库级故障（一轮一篇都没读出来）与篇级失败分开报，
  面板把 pdf.js 的原话原样显示。
- `electron-builder` 没有证书时静默跳过签名，安装包照常能跑；`npm run signcheck`
  按平台问 OS 拿真实状态（Windows `Get-AuthenticodeSignature`、macOS `spctl`、
  Linux 只验 AppImage 存在），别只看构建成功。Windows 的状态、签名者与 RFC3161
  时间戳都参与判定：有效签名但缺时间戳在要求签名时同样判失败（证书过期即失效），
  时间戳服务器只走 HTTPS。三档口径：无证书 → `REQUIRE_SIGNATURE=0` 只警告；
  配了证书、或设置仓库变量 `RELEASE_SIGNING_REQUIRED=true` → `REQUIRE_SIGNATURE=1`
  且打包脚本传 `-c.forceCodeSigning=true`；该变量还带出
  `EXPECT_SIGNING_SECRETS=1`，证书/公证 secret 缺失时明确报出缺哪些，不会静默降级。
  变量默认不设置，官方仓库也不会因为硬编码仓库名被强制签名。
  Windows 与 macOS 的证书 secret 按平台隔离，不能共用。
- `build.mac.target` 必须含 `zip`：Squirrel.Mac 靠它写 `latest-mac.yml`，只打 dmg
  不会报错但自动更新会静默失效。`mac.notarize` 是 `true`，三个 `APPLE_*` secret
  由 macOS job 注入后才会公证；fork 没凭证时 `package-installer.mjs` 临时传
  `-c.mac.notarize=false`，构建不会因此变红。
- Release 附件必须同时包含三份安装包、`latest.yml` / `latest-mac.yml` /
  `latest-linux.yml`，以及 Windows 与两份 macOS 归档的伴随 `.blockmap`：
  `electron-updater` 按运行平台挑清单，漏一份那个平台点了更新也找不到东西；缺块图
  不报错，但差量更新退化成整包下载。Linux AppImage 把块图内嵌，由
  `latest-linux.yml` 的 `blockMapSize` 证明。`verify-update-manifest.mjs` 解压块图并
  比对 `sizes` 之和与安装包字节数，`verify-release-assets.mjs all` 按名字点齐全套、
  拒绝重复 URL 与多余安装包，`publish` 还确认恰好 3 份伴随块图。
- 从 PDF 抽文本只能用 pdf.js；纯 zlib + 正则取 `Tj`/`TJ` 在真实论文上召回率近零
  （subset 字体存的是字形索引）。

---

- `electron-updater` 锁在 `^6.8.11`；官方文档当前描述的较新版本行为（`crossOriginHeaders`、签名 manifest）尚未评估，升级要单独验三份更新清单。
- 仓库没有 `.gitattributes`：源码串护栏靠测试内的 CRLF 归一化，三平台 CI 上尚未实跑过这一层。

## 8. 改这些地方之前先读

### 8.1 全文索引

- `countEntries` 按 `entries` 对象缓存计数，真正新增文献时才递增。状态查询不排序；换表与回卷时
  同步清掉计数和排序缓存。单词和短语共用一次精确扫描；每篇的结束偏移是下一次扫描的起点，
  不能再加一。精确命中、长词、短词和摘要都限在所属文献的 `[start, start + len)` 内。
  短词只扫描候选文献；页码和摘要仍用原语料的 UTF-16 绝对偏移，覆盖命中按实际最早的词标记。
- 全文与参考文献索引共用 `electron/main/pdfIndexTask.ts`。打开时持有加载任务，成功后转交给
  文档；超时只发起一次销毁，不等待清理完成，迟到的答复不得再派发页面。
- `haystacks.ts` 先比有序 ID 与检索文本；打星、标已读等不改变文本的操作复用三张表和词集。
  有重复 ID 时不能仅凭 Map 比较跳过词集重建。篇内查找中，手动改词即接管自动带入的查询，
  旧扫描不再跳页，清空库搜索也不再关闭手动查找框。

- 索引错了比没有索引更糟：建完直接审索引文件本身——一条 entry 一篇不重复、无空文本、
  `entry.file` 还在且大小对、每个命中能在所属那篇的文本里找到、页码落在该篇页数内。
- 搜索 hay 用 `Map<id,string>` 缓存，只在 docs / notes 变化时重算；追加与全量建索引
  不能同时写 `.dat`，用一个 `busy` 互斥排队。追加完把内存 blob 置 null；
  entry 表为空时不许追加；自动建索引不阻塞 UI。
- 全文是追加 + 改指向，不是原地覆盖（offset 是 UTF-16 code unit、文件是 UTF-8 字节，
  除文件末尾无法定点回写），换文件留的孤儿文本只由 rebuild 回收。
- `truncate` 与 entry 表同一次 `saveMeta`，`bytes` 每次 `writeSync` 后就地更新、
  是唯一可靠的锚点；不要用「读一遍文件数 code unit」对齐。只处理行末连字符，
  `skipped` 只在结束时报一次。
- 索引作废分 `format` 与 `budget` 两种原因各说各话；空态用
  `done > 0 && skipped.length` 区分「从没建过」与「跑完但零篇」，且放在
  `!status?.indexed` 分支之前；`skipped` 字段必填。
- 搜索只在词变化时跑，但「索引建完」也算一次变化：用 `ftEpoch` 在 `building`
  由 true 变 false 时 +1 并放进依赖，`ftWasBuilding` 在 `onFtProgress` 与
  `ftBuild().then()` 两处都更新。
- 全文索引默认读完整篇（`FULL_TEXT_ALL_PAGES = 0`，`DEFAULT_FT_PAGES` 指向它）；
  1–50 是可选的省空间档位，在「设置 ▸ 全文检索」里填「全部」或数字。页数的边界、
  全文档位与默认值只有一份规则（`shared/fullTextPages.ts`）：设置面板、索引构建
  和开机时的配置恢复共用；配置里显式写过的页数保留，不随默认值迁移。预算写进
  `fulltext.json` 的 `pages`，改动作废旧索引并提示重建。
- 两个索引不各写一份基础设施：`sameIndexedFile`（mtime+size，追加路径额外比 `file`）、
  `snippetAround`（先按原文本切片再折叠空白）、`progressAllowed` 都在
  `shared/indexedFileRules.ts`；`fulltext.dat` 表的形状、偏移定位、页码与 worker
  故障判定在 `shared/fulltextRules.ts`。两处的旧表达式逐字抄在
  `tests/indexed-file-rules.test.ts` 与 `tests/fulltext-rules.test.ts` 里做逐值差分。

### 8.2 阅读器与 PDF

- 清缓存不等于作废在途渲染：缓存带代次，stale 时让这次 warm 失败（`StaleFlight`），
  别给每个调用点补判断。
- 用裸 `pdfjs-dist` 的 `getTextContent()` 自建每页命中表，不引 `pdfjs-dist/web` 的
  viewer / `PDFFindController`；缓存按文档 + 页存。
- pdf.js 不允许同一 canvas 并发渲染，缩放触发第二次 render 前必须 `cancel()`
  上一个 RenderTask 并吞掉 `RenderingCancelledException`。
- 预取的离屏渲染排在可见页之后，加入正在飞的 `Map<key, Promise<canvas>>` 而不是重开
  一次；缓存按 `页:缩放:dpr` 做 key + LRU，不在缩放变化时整表清空。
- 缩放后只重绘视口附近的页，用 `src/lib/continuousScroll.ts` 的
  `pagesNearViewport` 按 `REPAINT_MARGIN_PX` 决定范围，和 IntersectionObserver 的
  `rootMargin` 共用同一个数。旧实现把整列 `[data-page]` 全塞进 `visible`，
  于是一次 Ctrl+wheel 的每一步都把整篇重画一遍；全窗口阅读模式窗口大、视口内页多、
  位图也大，所以比右栏卡得多。别把「已经在屏幕上的页」写成遍历所有页。
- 连续滚动里「适宽」取最宽的那一页算、整列共用一个稳定缩放，不按当前页算，
  否则滚动→重排→改滚动位置死循环。单页与连续模式挂载的是两个不同滚动容器
  （`scrollRef` / `contRef`），适宽计算必须读当前挂载的那个，否则连续模式下
  「适宽」/「整页」会静默失效；ResizeObserver 同时观察 `paneRef` 与**当前挂载的
  滚动容器**：适宽是从滚动盒量的，它比 pane 窄一根滚动条，垂直滚动条出现时
  适宽该变几个百分点而 pane 尺寸没变，只盯 pane 的观察器不会触发。窗口 / 字号 /
  分隔条 / 滚动条变化都由 `tick` 触发重新适宽。点已激活的「适宽」/「整页」
  也会经 `applyZoomMode` 强制重算一次，因为同值 `setZoomMode` 不会触发渲染。
- **连续列的「整页」按制约页算，不是按最宽页的高度算**：`src/lib/pdfFit.ts` 的
  `columnFitCandidates(sizes)` 只留不被别的页同时「更宽且更高」压住的页，按宽度降序，
  第一项仍是最宽页；`fitScaleForColumn` 对这些候选取 `min(availW/w, availH/h)` 的
  最小值。混排横竖页的论文里，宽横页不高，窄竖页很高，用 `widest.h` 会把竖页底部
  裁掉；候选集通常只有一到两项，且按 `sizes` 用 `useMemo` 缓存，所以适宽 effect
  不因翻页或 resize tick 重扫所有已测页。建候选集本身用「按宽度降序 + 跑一个最高值」
  的单趟扫描（先去重再排序，O(N log N)），不要写「每页再去问有没有更大的页」的
  二次扫描：千页论文每来 16 个尺寸就要重算一次。`fit-width` 的答案逐值不变，
  单页模式仍用 `sizes[page]` 自己那一页。
- 适宽**不能**在页面尺寸未知时静默 `return`。`sizes[page]` 是由渲染逐页填的，
  快速滚轮缩放后立刻点「适宽」，该页尺寸可能还没落表；此时模式已是 `fit-width`
  且按钮高亮，比例却停在旧值，用户看到的就是「点了没反应」。现在缺尺寸时调
  `sizeOf(page)` 并把结果写回 `sizes`（它是这个 effect 的依赖），下一轮自动补完。
- 阅读器键只在右侧是 PDF 页签且焦点不在输入框时生效，capture 阶段
  `stopPropagation` 抢键，别让 App 的全局 handler 把 ↑↓/Space/Home/End 拿去滚列表；
  切文档写回页码挂在「文档已稳定」之后。
- Ctrl+滚轮缩放用
  `window.addEventListener("wheel", h, { passive: false, capture: true })`，
  不能用 React `onWheel`（passive 忽略 `preventDefault`），也不能挂 pane 元素
  （文档没加载时不在 DOM）。
- 查找条是 `.pdf-bar` 与 `.pdf-body` 之间**独立一行**（`flex: 0 0 auto`、
  `--panel-head` 底色、底边框），不在 `.pdf-body` 里做 `position: absolute`
  浮层，也不挂 `.pdf-scroll`；`tests/find-bar.test.ts` 盯着两者的先后顺序。
  命中标记标检索词而不是命中片段；扫描能在查找条关着时跑，`findOpen` 只进条件
  不进依赖；词驱动时只 `setFindAt` 当前页首个命中、绝不 `setPage`。
- 画布「画过了」要读 `getImageData` 数 alpha 非零点（`canvas.width` 默认 300，
  让「有画布且 width > 0」永远为真）；按页 + 缩放记账的缓存键必须带文档 id。
- 引用弹窗只认 DOI / arXiv id，核不上的一律不画热区；参考文献不一定在末页，
  从最靠后的 `References` 标题往前试；热区画在链接层之上。
- 高亮做成默认关的开关，开启时指针变十字、不记忆它；划下来的那句话一并存下
  （只有矩形的高亮换个地方就没法读）；笔记框始终属于当前选中的那一条。
- **连续列某一页画失败要出声且能重试**：`useContinuousPages` 的 `repaintVisible`
  以前用空 `catch` 吞掉非 `RenderingCancelledException`，用户看到的是一页空白，
  只能滚走再盼着重绘。现在记 `paintFailure`（取最小的失败页），原始异常只进
  `console.warn`，成功后自动撤掉横幅，换文档或换缩放时清空；`PdfViewer` 给一条
  `.pdf-msg.paint-fail` 的 `role="alert"` 横幅，带「重试绘制」与「忽略」两个
  `.mini-btn`。横幅不带 `tabindex`，所以不会继承可关闭状态行的 pointer / hover 样式。
- **翻回第 1 页要撤销记住的位置**：`savePosition` 只在 `resumeRef` 里本来有页码时
  才写 `setReading(id, 1)` 并删掉该条；旧写法直接 `return`，读者从 12 页翻回 1 页
  后下次打开又被拽回 12 页。空白状态仍不写盘，因为第 1 页本来就是默认值。
  `fit-width` 缺页尺寸时那次 `void sizeOf(page)` 必须接
  `ignoreFailure(FAILURE.pageMeasurementOptional, e)`：切文档时它在途会 reject，
  全局兜底横幅会为一次无后果的后台测量叫人重启窗口。

### 8.3 列表、列与布局

- 排序要有不属于任何一列的入口（工具条「排序」卡片），全文结果与文献列表共用同一个
  排序；默认方向按键定，方向写成文字不只用箭头。
- **比较规则只有一份**：`columns.ts` 的 `sortKeyFor()` / `compareSortKeys()`，
  `App.tsx` 预计算键之后也调它，不再内联 `(a.v < b.v ? -1 : 1) * dir`。
  `sortKeyFor` 只对 `year` 与 `citation_count` 标 `missing`（`created` 的空串仍按旧规则
  排最前，`starred` 的 0 是真实值不是缺失；`!citationCounts?.has(d.id)` 是「本机没
  记过」，不是 0 次被引）。缺失年份与没有被引记录的文献都在**两个方向都排最后**，
  所以这一支比较不能乘 `dir`；`tests/renderer-pure.test.ts` 把旧表达式逐行抄进
  测试做了逐值对照，并单独证明差异真实存在，`refactor-regression.test.ts` 锁住接线。
  `ColumnDef.text` 的第三参数、`sortKeyFor` / `compareDocs` / `sortedLibrary` /
  `LibraryOrderCache.sorted` 的第三参数都是同一个 `ReadonlyMap<string, number>`：
  列文本与排序都不读 `Doc`，而是读 App 由独立本地表派生的 `citationCountValues`。
- **默认表格显示「被引」、隐藏「作者」**：`migrateCols()` 只迁移与旧七列、八列默认值完全相同的布局，保留自定义顺序。双行列表仍显示作者。`columns.ts` 的
  `citation_count` 列宽 72px / `min: 56`，文本取 `citationCounts?.get(d.id)`，没记录显示
  `—`；排序菜单里的 key 是「被引次数」，方向文案「少的在前 / 多的在前」，默认
  `SORT_DEFAULT_DIR = -1`（多的在前）。列表里那一个数由 App 的 `primaryCitationCount()`
  从 `CitationCountsTable` 按 `CITATION_COUNT_PRIORITY`（Crossref → OpenAlex →
  Semantic Scholar）取，让 P0 的单来源表迁到 v2 后仍显示原来的数；各来源自己的数只在
  `DetailsPanel` 的 `.citation-counts` 块逐行列出（按 `CITATION_COUNT_SOURCES`，数值用
  `font-variant-numeric: tabular-nums`，缺一个显示「未查询」），每行 `title` 由
  `citationCountTitle()` 给该来源的统计范围与读取时间，块标题悬停写明三个数不能直接
  比较。整块只读、不属于 `form`，不会点亮「保存到云端」。单篇 `meta:lookup` 和批量补查
  写完都推 `citationCounts:changed`。英文界面「被引」「被引次数」同为 `Cited by`，「未查询」为 `Not looked up`。
- **启动补查**：`useCitationRefresh` 等配置、本地库和 `loadCitationCounts()` 就绪；若有启动同步，
  等它结束以包含新增文献。未登录、关闭启动同步或拉取失败也可用本地库。自动请求带 `startup`，
  主进程按进程去重，手动先查也算本次已运行。重载或重开窗口不重跑；非桌面模式不经窗口联网。
  自动补查只在有任务时显示进度，失败不弹横幅，用户仍可手动重试。
- **全库补查**：启动、「更多 → 刷新被引次数」和 `--citation-refresh`（`npm run citation:refresh`）
  共用 `electron/main/citationRefresh.ts` 的 `refreshCitationCounts()`。窗口通过 `citationCounts:progress`
  更新独立 `.batch-bar`，命令行打日志。惰性读取 DOI 候选，只有实际待补的文献占用本轮额度。
  `shared/citationRefreshPlan.ts` 的纯规则 `citationRefreshTargets()` 从本地库和本地表
  派生目标：没 DOI 的、DOI 形状被 `isCitationLookupDoi()` 拒的、三个槽都答过的都跳过；
  只把**尚未回答**的来源放进 `missingSources`，所以已答过的来源不会被重复请求或覆盖；
  `CITATION_REFRESH_MAX_DOCUMENTS = 6000` 封顶，`CITATION_REFRESH_LANES = 3` 沿用其他
  批量池。每项用 `raceWithTimeout(..., BATCH_ITEM_TIMEOUT_MS, ...)`，进度走
  `BATCH_PROGRESS_STEPS`（约 20 次），失败计一篇、不中断整轮；`stopCitationRefresh()`
  只让在途请求收尾、不再认领新文献，已经落盘的数保留，下一次运行从空槽继续。
  同一时刻只有一轮：第二次按下拿到在途那一轮的 promise。写入仍只有本机
  `citationCounts.json`，`crossrefCitationCount()` 走 `meta:lookup` 同一条单条
  `/works/{DOI}`，`fetchAnonymousCitationCounts()` 新增可选 `sources` 只问匿名缺口。
  `--citation-refresh` **故意保留单实例锁**：两个进程不共享 `queueJsonTransform` 的
  串行写队列，同时写这张表会互相抹掉行；`scripts/start.mjs` 已经透传所有 argv，
  所以 npm 脚本只加一个显式 flag。
- 工具条一行放不下靠 `.toolbar > .search` 的 `min-width` 让步（其余
  `flex: 0 0 auto`），别压扁按钮。
- **记住的三栏宽度不等于窄窗口里看得见的宽度**：`clampLeft` / `clampRight` 只在
  拖动与恢复配置时夹取，窗口变窄时 CSS 会按 `flex-shrink: 1` 缩两个侧栏来保住
  `.pane-mid` 的 260px 下限，滑块、`aria-valuenow` 和内联 `flexBasis` 却还在报
  宽窗口的数字。`src/lib/panes.ts` 的 `fitPaneWidths(boxWidth, leftW, rightPct)`
  按同一套下限和「按 basis 比例分担收缩」算出**有效**宽度；`usePaneWidths`
  用观察 `document.documentElement` 的 ResizeObserver 提供 `effective`（不能观察
  `.body`，阅读视图会换掉那个元素），App 只把它用于内联样式与滑块 value / nudge，
  `config.json` 里的偏好一个字都不改。有余量时逐值原样返回，所以正常窗口没有差别；
  `PANE_SPLITTER_PX=7` 与 `RIGHT_PANE_MIN_PX=180` 与 `panes.css` 由测试对着读。
- 中文控件被挤会站起来（min-content 是一个字宽），`.toolbar` / `.pdf-bar` 统一
  `flex-wrap: nowrap` + `overflow-x: auto` + `> * { flex: 0 0 auto }`，
  唯一让位的提示句同时给 `min-width: 0`。
- **最后一列的复选框说得出为什么点不动**：`ColumnPicker` 用 `lastOne = on && cols.length === 1`
  给 `disabled` 和 `title={t('至少保留一列')}`，`toggle` 的 `if (cols.length === 1) return`
  守卫保留作状态兜底；`.col-row label:has(input:disabled)` 关掉 pointer 与 `:active` 回执。
  复选框看起来可点却什么都不做，比禁用一个控件更难归因。
- 列宽拖动在 `window` 上听 `mousemove`（把手只有 7px）、一帧合并一次、起始宽度用
  `getBoundingClientRect()` 量、落盘值按 `ColumnDef.min` 分列 clamp；拖动规则抽成
  `src/lib/useDragX.ts` 两处共用。列布局至少留一列 `fr`、列头跟着横向滚；
  落盘在 `useEffect` 里等 state 定下来，不在 `mouseup` 写闭包值。
- 列头拖动要有阈值，落点是「间隙」0..n 再换算成数组下标，指示线画在 `.col-head`
  （给 `position: relative`）而不是格子。
- 搜索有词时中间栏是结果卡片（`div.res-row`）、清空才回表格（`div.row`），
  卡片与表格行都带 `data-id`；`selected` 在 `filtered` 找不到时回退到 `docs`，
  右栏按 `d.localPdf ? 'pdf' : 'details'` 决定显示哪个页签。
- **右栏一次只渲染一个 `PdfViewer`**（`reader` 没有 `key`，跨文献复用同一组件；
  `smoke.ts` 的单 viewer 注释与 `documentScope` 都依赖它）。「打开多篇」不是多个
  reader，而是 `src/lib/openPapers.ts` 的 `OpenPaper[]`：`id / doc 快照 / page / tab`。
  `OpenPaper` 多一个 `preview` 位，固定策略是 VS Code 那一套：`openPaper`
  （所有单击入口）建预览标签，`upsertPaper` 让新预览**替换现有预览标签**、
  固定标签既不替换也不因再单击而降级，`pinPaper` 把预览就地转固定，
  `nextActivePaper` 决定关闭当前标签后落到哪篇。App 的 `activatePaper`
  把激活标签投影到 `selId / pinned / rightTab / jump`，`selected` 与 `reader`
  的语义不变，冒烟里单 `.pdf-pane`、单行 `.open` 的断言仍成立；右栏空态后来随隐藏规则删除（见下一条）。
  **所有「打开」动作都走 `openPaper`**：文献列表行 / 搜索结果卡片
  （`onRowSelect`）、全文 / 参考文献 / 标注 / 查重 / 回收站 / PDF 内链接。
  点列表行不指定页码（`page: null`），仍按 `reading.json` 恢复上次读到的页。
  唯一例外是键盘方向键的 `selectOnly`，只 `setSelId` 不打开标签。
- **没有论文也没有标签时右栏整体离开**：`src/lib/panes.ts` 的
  `rightPaneVisible(hasSelectedPaper, openPaperCount)` 是唯一的纯规则。App 用
  `showRightPane` 把右侧 `<Splitter>` 与 `.pane-right` 一起包住，分隔条不会变成
  没有对象可拖的一根细线，中栏自然占满整行。点空白只清 `selId` 不清标签，
  所以仍有标签时栏与标签条都留着、栏体是 `null`；「选中左侧一条文献查看详情或 PDF」
  与它那个「聚焦搜索框」按钮连同词典键一起删掉，其余空态的出口不变。记住的
  `rightPct` 不重置，下一次点行连宽度一起回来。护栏在
  `tests/visible-pane-widths-and-batch-identity-surfaces.test.ts` 与
  `tests/citation-counts-still-answers-and-last-experience-surfaces.test.ts`；
  冒烟在 `blank click in the table` 之后关掉所有标签，核对 `.pane-right` 与
  第二条 splitter 同时消失、中栏变宽，再点一行把它们带回来。
- **双击固定只在一处接线**：App 用 `document` 的 `dblclick` 捕获，从
  `target.closest('[data-id]')` 取文献 id 调 `pinPaper`，并排除 `.pane-right`
  （标签栏有自己的 `onDoubleClick`，详情面板不该触发固定）。各视图的行只要带
  `data-id` 就自动生效，`DocTable` / `SearchResults` / `DupesView` /
  `TrashView` 原本就有，`RefsView` / `FullTextView` 的 `.ft-row` 与 `NotesView`
  的 `.notes-row` 已补齐。双击会先派发两次 `click`（两次 `openPaper` 同一篇，
  幂等），随后 `dblclick` 才固定，顺序不要改。预览标签加 `.preview` 类，
  `panes.css` 里 `.paper-tab.preview .paper-tab-label { font-style: italic }`。
  回收站文献不在 `docs` 里，靠标签里的 `doc` 快照与 `pinned` 兜底。
  要改预览/固定规则只动 `upsertPaper` / `pinPaper`，别在各调用点各写一份。
- 标签栏是 `.pane-head` **上面独立一行** `.paper-tabs`（`flex: 0 0 auto` +
  横向滚动），不塞进 `pane-head`：和浏览器一样，「切哪篇文献」的层级在「详情 /
  PDF」这组只作用于当前文献的按钮之上，顺序不能倒过来。仍是固定高度，不会抢走
  PDF 的高度，也不挤 `PdfViewer`。标签按钮文字不能叫「详情」「PDF」「返回列表」，
  冒烟用 `find(textContent.trim()===...)` 在 `.pane-right button` 里找它们。
- 逐字段搜（`src/lib/match.ts`）标出命中的字段 + 片段 + `<mark>`，作者命中时
  改用全名显示；Unicode 折叠后的下标要映射回原串再切片。
- 批量下载并发 2–3、失败跳过、路径攒 10 条 flush 一次再末尾 flush；
  按钮写篇数，为 0 时禁用并写明原因。
- **搜索结果是 listbox，不是一列 toggle 按钮**：`SearchResults` 的 `.res-wrap` 带
  `role="listbox"` / `aria-label={t('文献列表')}` / `aria-multiselectable`，虚拟器
  的定位 spacer 用 `role="presentation"` 让 option 仍算 listbox 的子项；每张卡
  `role="option"` + `aria-selected`，不再用 `aria-pressed` 宣称一个不存在的
  开/关语义。`tabIndex`、右键菜单快捷键、双击阅读与冒烟的 `div.res-row` 判据
  全部不动；与 `DocTable` 的 `role="grid"` 共用「文献列表」这个字典键。

### 8.4 交互状态、键盘、焦点与浮层

- 串行网络循环（`AddByIdView` 的查询与添加）必须有 `进度 done/total`、
  可点的「停止」和 `finally` 释放按钮；一次上限 200 条，超出先说明而不是
  静默跑几分钟。单项失败存 `describeActionFailure`，添加失败的项目**留在选中里**，
  再点一次就是只重试失败项。
- 短动作要有一句确认：「复制列表」成功后按钮临时显示「已复制」（`useFlashMessage`），
  失败走友好文案；工具条的检查/安装更新与项目主页外链也要 `catch`。
- 接入引导可以从「设置」菜单重新打开（先选离线用的人后来还能接账号）；
  更新卡片给「更新日志 ↗」直达 releases，让重启之外还有一个正向触达。
- `BatchEdit` 的应用中不能被 Esc、veil 点击或「取消」卸掉：`busyRef` 是同步闸门，
  `alive` 保护 await 之后的 `setError` / `setBusy`，对话框带 `aria-busy`。
  尾链 reject 只在这里给出分类原因与「重试」，不在全局横幅；关掉盒子等于把
  「已经改动的部分可以撤销」这句一起扔掉。
- 工具条「全文」按钮的 `ftStatus()` 套 `raceWithTimeout(..., IPC_STATUS_TIMEOUT_MS)`，
  失败经 `p.onErr` 出可操作文案；以前只 console 一行，已有索引的用户会看到
  「还没有索引。」且没有「建索引」按钮，也没有重试入口。

- `aria-haspopup="menu"` 必须有键盘通路：Chromium 不会把 `ContextMenu` 键或
  Shift+F10 变成 React 的 `onContextMenu`。`src/lib/contextMenuKey.ts` 的
  `isContextMenuKey` / `rowMenuAnchorFor` 是两处行组件共用的唯一规则，
  `RowMenuAnchor` 是 `openRowMenu` 接受的形状（React 鼠标事件天然满足），
  `aria-keyshortcuts` 把组合键写进无障碍树。行的焦点同时是 `RowMenu` 记住的
  opener，所以键盘打开、Escape 归还焦点沿用同一套逻辑。
- 一次 Esc 只关最上面一层：capture 阶段接键 → `preventDefault` + `stopPropagation`
  → 只关自己这层，浮层分支排在「退出视图」之前；`AskDialog` / `BatchEdit` /
  `RowMenu` 都别漏 `stopPropagation`，`<select>` 最容易漏。
- 工具条三张卡片与设置面板这四层的顺序是纯规则 `src/lib/overlayStack.ts` 的
  `topOverlay`（settings → columns → sort → filters），状态与事件在
  `src/lib/hooks/useOverlayStack.ts`。App 的 Esc 分支只问一次 `closeTopOnEscape(e)`，
  返回 true 就停；退出阅读视图与清多选排在后面，不属于浮层。
- ↑↓/Delete/Space/Ctrl+A 只在焦点不在 INPUT/TEXTAREA/按钮时当导航键，且只在
  `library` 视图里当导航键；Ctrl+F 用 capture 抢（App 先注册了 bubble 监听）。
  `src/lib/viewKeys.ts` 是「哪个视图拥有 Escape、哪个视图拥有列表键」的唯一规则：
  `viewOwnsEscape` 让九个视图里除 library 外的八个都能用 Esc 退出，`libraryKeysActive`
  挡住全局 `filteredRef` / `navRef` 在回收站、标注、全文等面板里继续操作一张没挂载的
  表（以前在回收站按 Delete 会把看不见的文献移进回收站）。`leaveViewEffects` +
  App 的 `leaveView()` 让 Esc 与关闭按钮共用同一个出口：离开全文要复位 body scope，
  离开回收站要清选中，离开重新授权要关引导。快捷键表里
  「关闭当前面板或回到列表」这句现在对得上实现。
- 「谁拥有这个键」是两道纯规则，不要退回只看 `tagName`：
  `src/lib/keyboardScope.ts` 的 `isClaimedFocus` 把 `role="button"` /
  `columnheader` / `menuitem` / `option` / `tab` 与 INPUT/TEXTAREA/SELECT/BUTTON/A
  一并算作已经认领，所以搜索结果卡、候选元数据行与表头按 Enter 时，window 层不会
  再用旧 `selected` 答第二次（排序顺手开文献、补全元数据时右栏被切走）。
  `isTreeRowFocus` 仍单独管文件夹行，且**不进** `isClaimedFocus`，F2 改名才没被收走。
  `src/lib/viewKeys.ts` 的 `listKeysHaveOwner(kind, scope)` 补上 scope 这一层：
  `references` 面板替换掉中间那张表却不改 `view.kind`，以前在那里按 Delete 会把看不见的
  文献移进回收站、Ctrl+A 会选中看不见的行、命中行按 Enter 会被旧 `selected` 覆盖刚开的页签。
  scope 由 `scopeRef` 读进按键监听，`view.kind` 的依赖数组与两套源码串护栏都不动。
  `.ann-hit` 的 Enter/Space 另在组件里 `stopPropagation()`：阅读器 `.pdf-pane` 把 Space
  当翻页，那是 React 父层，window 层的 `claimed` 管不到。
- `annotations.json` 每次成功落盘由 `store.ts` 推一次 `annotations:changed`
  （主进程侧 250ms 合批），App 用 `onAnnotationsChanged` 订阅并再合批一次
  `loadAnnotations()`，让 `anns` 这份只用于判断导出菜单有没有东西可带的副本跟上
  阅读器自己写的高亮；信号不带行，接收端读的总是最新表。
- 文件夹列是**扁平 ARIA tree**：`role="tree"` 有具名 `aria-label`，行用
  `aria-level`（全部文献 1，文件夹 `depth + 2`，保存的搜索 1）、
  `aria-posinset` / `aria-setsize`（按未分页的 `rows` + `visibleSaved` 计）
  把只由 `padding-left` 画出来的层级也说给键盘读者听；分页器、分组标题与
  空态是 `role="presentation"`，不被当作 tree 的子项。改树结构时要同步
  `onTreeKey` 的 `querySelectorAll('[role="treeitem"]')` 与这三个计数。
- 文件夹行是带 roving tab stop 的 div，不是按钮，`claimed` 看不见它。全局列表
  导航还要用 `src/lib/keyboardScope.ts` 的 `isTreeRowFocus` 挡一层，否则在文件夹行
  上按 Delete 会删掉列表里的文献。树自己接 ↑↓ 选行、←→ 折叠展开、Enter/Space
  选中，首尾行也要把方向键吞掉；F2 仍由 App 全局认，不受这条影响。
- Esc / Ctrl+A 仍由 App 统一管理，但 handler 依赖数组现在带的是
  `closeTopOnEscape`（hook 在四个浮层状态变化时重建它）、`folderId`、`leaveView`
  与 `view.kind`，不再逐个列 `settings` / `showCols`。少任何一个都会让闭包抓到
  旧值，Esc 彻底没反应。
- 改名请求带 `{ id, n }` 计数器，F2 由 App 全局认、`FolderTree` 用 effect 应答；
  没有打开文件夹、焦点在输入控件、焦点不在 `.pane-left`、或该行被筛选掉时都拒绝开框。
- `onBlur` 在冒烟里要派发 `focusout`（React 把 `onBlur` 映射成 `focusout`），
  或走 `keydown Enter` 提交路径。
- `overflow-x: auto` 会连坐 `overflow-y` 变成裁剪框，挂在按钮下方的卡片一律
  `position: fixed` 并用 `src/lib/popspot.ts` 的 `usePopSpot` 在 layout effect 里量坐标
  （下放不下往上翻、右出界往左收、resize 重算）。
- 浮层断言用 `elementFromPoint`（卡片中心点最上面那个元素是不是它），
  不用 `getBoundingClientRect`（被裁掉的卡片照样报完整矩形）。
- 声明了 `role="menu"` 就要能走键盘：`src/lib/menuNav.ts` 决定按键含义与落点，
  分隔线 / disabled / 计数说明都不是落点，方向键首尾环绕，Esc 归还焦点给开菜单的按钮，
  Tab 不拦但会收起菜单。计数这类信息用 `.menu-note` 文本，别用 disabled 的按钮。
  `MenuButton` 与右键 `RowMenu` 共用这套规则；后者记录打开时的 `activeElement`，
  Esc 时把焦点还给那一行。菜单是纯展示组件：label / title 由 App 翻好再传，
  标题与本地路径是读者数据，绝不过 `t()`。
- 三张工具条卡片的触发按钮带 `aria-haspopup` / `aria-expanded`；卡片自己接 Esc
  （`stopPropagation` 后归还焦点给锚点），避免与 window 上的 `closeTopOnEscape`
  一次关两层。`ColumnPicker` 的视图行是 `role="button" tabIndex=0`，Enter/Space 可用。
- `aria-modal="true"` 的对话框配 `src/lib/hooks/useDialogFocus.ts`：Tab 在框内环绕、
  关闭后把焦点还给打开它的控件；`ConfirmDialog` 指定「取消」，`AskDialog` 与
  `BatchEdit` 指定输入框。焦点规则挂在对话框本身，不要挂到 window 抢别层的快捷键。
- 搜索框的值与列表用的值允许差一个字符（`useDeferredValue`），大库打字不卡；
  两者不等时工具条徽标显示「正在筛选…」，`computeLibrarySearch` 只吃 deferred 值，
  其余吃 `query` 的逻辑（参考文献 IPC、引文高亮、空态文案）保持不变。
- 面板里的小按钮共用一个 26px 下限（`.pane-head-btn` / `button.mini` /
  `.search-clear` / `.status-restart` / `.ft-more`）：原先 17–21px 的落地在
  hover 或 `:focus-within` 才出现的 `.acts` 里尤其难点。小目标不该靠放大图标补救。
- 表头是 `role="columnheader"` 的 Tab 落点，Enter/Space 排序，带 `aria-sort`；
  目录行、查重行、回收站行这类「点一下就打开」的 div 同时给 `role="button"`
  `tabIndex=0` 和 Enter/Space，`e.target !== e.currentTarget` 时跳过，免得行内按钮
  被键盘按两次。`.col-head > div:focus-visible` 与 `.trash-row:focus-visible`
  这两条 CSS 现在有真实焦点可落。
- `aria-label` 会盖掉 `title` 成为可访问名：工具条 × 在全文模式下是「退出全文搜索」，
  `title` 与 `aria-label` 必须同出一个 `clearLabel`。状态行的诊断原句放在
  `.sr-only` 里，用 `aria-describedby` 挂到可聚焦 `tabIndex=0` 的行上，别只写
  在普通 div 的 `title` 上。主题/语言三档互斥按钮带 `aria-pressed` 和
  `role="group" aria-labelledby`，设置里的页数框带 `aria-label` / `aria-describedby`。
- 全文结果的「还有 N 处…」是真按钮：状态按查询词在渲染期复位，展开只作用到
  那一篇。标题、`ft-meta` 与 `.ft-near` 改成 flex 三段，长标题只裁 `.ft-name`，
  「相近」徽标不会被挤出可视区。
- 设置里的页数框 Enter 仍直接提交（冒烟派发的是合成 keydown，没有真焦点，
  `blur()` 不会触发 focusout）；防重复提交靠 `dirtyRef` 只让未落盘的改动进
  `commit()`，`pendingBudgetChange()` 比较 `pending.changed`（与
  `commitPageBudget()` 同一条规则），同值不再触发 `actionGuard` 的
  「还在进行中」误报，也不再白扔一次索引。
- **输入框卸载不等于失焦**：页数框与高亮笔记框都是「只在某状态成立时才挂载」，
  React 卸载 input 不派发 focusout。页数框由 `dirtyRef` + `pendingBudgetChange()`
  在 Esc（脏时 `stopPropagation`，一次按键一层）、遮罩 / 完成 / 修改模板 / 全量同步
  四条关闭路径与卸载 cleanup 里补提交，并给 `role="status"` 的
  「改动还没生效」提示；笔记框由 `pendingNoteFlush(draft, selection, dirty)`
  在 `[sel]` 的 effect cleanup 与 `beforeunload` / 卸载路径里 flush，草稿自带
  annotation id，选中项已变或已消失也写回原标注，Enter / blur 清 `noteDirty`
  避免重复写。两条纯规则在 `tests/unsaved-edits-and-focus-handoff.test.ts`。
- **卡片是具名非模态对话框**：`FilterMenu` / `SortMenu` / `ColumnPicker` 带
  `role="dialog"` + `aria-label` + `tabIndex={-1}`，用 `usePopoverFocus()` 打开时
  聚焦卡片本身、卸载时只在焦点掉到 body / 已断连时归还给 anchor；不设
  `aria-modal`、不困住 Tab，因为卡片的意义就是让底下的表格仍可见可用。
  `RowMenu` 的六条关闭原因走 `menuCloseReturnsFocus(reason)`：只有
  `outside`（按到了别的控件）不归还焦点，其余都还给右键那一行。
- CSS 里写了 `:focus-visible` 不等于那个元素能拿焦点：接入引导的 Redirect URL
  从 `<code onClick>` 改成 `<button className="copyable">`（`first-run.css` 里
  用 `.setup button.copyable` 还原 monospace 外观），引文热区补 `role="button"`
  `tabIndex` 与 `onFocus` / `onBlur` / Enter/Space/Esc，卡片用 `onFocus={keepCite}`
  接住从热区 Tab 过去的焦点；标注时热区 `tabIndex=-1` 让位给选取文本。
  只给 `title` 的 `×` 按钮要补 `aria-label`，互斥的「详情 / PDF」带 `aria-pressed`。
- splitter 既然是 `role="separator"` 的可聚焦控件，就要有
  `aria-valuenow` / `min` / `max` 与 `aria-label`：App 传 `leftW`（px，
  `LEFT_MIN`..`LEFT_MAX`）和 `rightPct`（百分比，`RIGHT_MIN`..`RIGHT_MAX`），
  否则方向键微调对读屏用户是在改一个不知其值的东西。
- 会变的句子要能被播报：保存回执、参考文献建索引进度、查找计数、`.pdf-msg`
  都是 `role="status"`；后者同时可 Tab 聚焦并按 Enter/Esc 收起。颜色 `swatch`
  的 `title` 是十六进制色值，另给 `aria-label` 与 `aria-pressed`。
  链接要有 `:hover` / `:focus-visible`，`.notes-bar` 换行且筛选框不低于 140px。
  查重里所有组都被标成「不是重复」时不能只留一片空白，给一句说明和
  「看看被放下的 {n} 组」直达。

- 文献表要真的是表：`.doc-grid` 只带 `role="grid"` 与原来两个滚动盒的 flex 列布局，
  `.col-head` 是 `role="row"`，虚拟行容器是 `role="rowgroup"`，单元格是
  `gridcell` 并带 `aria-colindex`；行带 `aria-rowindex` 与 `aria-selected`，
  `aria-rowcount` 报的是虚拟列表的总行数而不是 DOM 行数。列宽手柄补
  `aria-valuemin` / `aria-valuemax`（`columns.ts` 的 `MIN_PX` / `MAX_PX`），
  没拖过的列保持分数轨道，故 `aria-valuenow` 只在首次拖动后出现。
- 「已复制」不能只改 `title`：`aria-label` 会盖掉 `title` 成为可访问名，
  SetupGuide 另给 `.sr-only` + `role="status"` 播报。预览标签的斜体是纯样式，
  在标签按钮里补 `.sr-only` 的「预览标签」并用 `aria-current` 标当前篇；
  没有实现方向键漫游就别挂 `role="tablist"`。主输入三处补整句 `aria-label`，
  `MenuButton` 的分隔线与说明分别用 `role="separator"` 与 `role="presentation"`，
  PDF 点的三态给 `role="img"` + `aria-label`。
- 容器上挂 `role="button"` 会让子元素在无障碍树里变成 presentational，
  行内的真按钮因此完全不可达。回收站先做了拆分，本轮把 `ColumnPicker`
  的已保存视图、`DupesView` 的组内行、`NotesView` 的标注行补齐：容器只留
  鼠标 `onClick`（冒烟按的是行），主操作改原生
  `button.{ol-row-open,trash-row-open,notes-row-open}`，`type="button"` +
  `aria-label` + `stopPropagation`，CSS 剥掉按钮外观但保留
  `button:focus-visible` 的 `--focus-ring` 与 26px 热区下限，行高亮从
  `:focus-visible` 换 `:focus-within`。`isClaimedFocus()` 认 `BUTTON`
  tagName，所以原生按钮照样挡住窗口级快捷键抢 Enter。
  `DetailsPanel` 的候选行、阅读器高亮矩形、虚拟结果卡是无内嵌控件的
  单动作面，仍保留 `role="button"`。

### 8.5 图标与视觉

- 不透明度折扣和令牌一样要过对比度：`results.css` 的 `.err-close` 继承 `--err`
  再乘 0.65，落在 8% 的 `--err` wash 上，浅色主题只有 2.84:1，低于本项目给
  非文本指示器定的 3:1。默认态改成 `opacity: 1`，hover / focus-visible 的
  `1` 保留，`:disabled` 的 0.3 不受约束。`tests/last-bounded-waits-and-keyboard-menu.test.ts`
  用两套主题 × 两种表面实算 AA 文本阈值并验证旧值确实不达标。故障态也不许
  冒充加载态：`RefsView` 的 `role="status"` 在 `status === null` 而 `error` 已有
  时改说「参考文献索引状态暂时读不到」。

- 当前图标是 Mendeley 官方图形标记 + 紫→青水平渐变；改图标只动
  `scripts/make-icon.mjs` 的形状表，改色只改 paint 不动形状。
- 把「好看」变成可测的：解 PNG 像素断言四角透明、暖色像素为零、无 mask /
  dasharray；矢量和位图要真的画进 canvas 读回像素比过。
- 颜色写在 inline style 里优先级高于 class，光改 CSS 变量没用，必须删掉 inline
  那行让 `[data-theme=light]` 去翻。同理，`DetailsPanel` 元数据行的固定像素宽度
  已收敛到 `details.css` 的 `.field-row` / `.field--*` / `.folder-chips`，行用
  `flex-wrap: wrap` 与 `min-width: 0`：右栏拖窄时行会重排而不是把四个输入框压到
  一行，纯动态值（位置、语义色）才留在 inline style。折叠区的静态 4/6px
  `marginTop` 与下拉的 `width: 100%` 也一起收进 `details.css` 的
  `.technical-details > div` / `.technical-details .mini-btn` /
  `.folder-chips + .field-select`，统一按 8px 节奏；inline 静态间距会盖过
  密度令牌，改主题时调不动。
- `base.css` 的全局 `::selection` 给选中文字上 `--fg` 色；PDF 文本层 `span.tx`
  平时是 `color: transparent`，字形由 canvas 画，只靠一层半透明 wash 表示选区。
  因此 `.tx-layer span.tx::selection` 必须显式写 `color: transparent`，否则深色
  主题下选中的正文会变成近白字压在白纸上。
- **视觉打磨是令牌驱动的**。`base.css` 的 `:root` 与 `[data-theme=light]` 各自定义
  `--radius` / `--radius-sm` / `--accent-soft` / `--accent-ring` / `--shadow-pop` / `--t`；
  选中态（`.row.sel`、`.res-row.sel`、`.folder-row.sel`）从整块 `--accent-dim`
  蓝底换成半透明 wash + `inset 2px 0 0` 竖条，活动标签用顶部竖条。主命令
  `toolbar > .reading-button` 用 accent wash 强调，但**padding 一个像素没动**——
  冒烟量的是按钮几何。`--bg-2` / `--fg` 刻意保持不变，它们是
  `shared/titleBarTheme.ts` 里系统标题栏按钮颜色的镜像，
  `tests/title-bar-theme.test.ts` 逐值盯着；改这两个值必须同步改 TS。
  焦点用 `box-shadow` ring 而非 `outline`，滚动条细化，所有过渡在
  `prefers-reduced-motion: reduce` 下关掉。`tests/visual-tokens.test.ts` 锁住
  两套主题都有令牌、浮层共用一份阴影、选中态不再回到饱和蓝。软 wash、焦点环、
  多选底色与活动边框都是 `--accent` 的 `color-mix()` 派生值；跟随系统主题时渲染层
  只 inline 覆盖 `--accent`，一处改动就换掉全部派生色。
- **第二遍打磨只动层级，不动尺寸**。列头从 `--bg-2` 换成更深的
  `--panel-head`、字距加 `0.02em`、hover 反馈、排序列用 `inset 0 -2px 0`
  下划线而不是只靠颜色；详情面板字段标签与 `.pane-head` 加字重/字距，
  「详情 / PDF」的活动按钮补一条底边；更新状态行加 `inset 2px 0 0` 竖条。
  空状态用 `.empty:not([style])` 变成虚线卡片——列表里那些紧凑提示自己
  带 inline padding，正好用 `[style]` 做免类名的例外，不必在十几个调用点
  各加一个 class。全部是颜色 / 字重 / 内阴影，几何一律没碰。
- 顶端与底端的品牌渐变线共用 `body::before` / `body::after` 一份
  `position: fixed` 定义铺满视口（分别 `top: 0` / `bottom: 0`），不画在
  `.toolbar` 的背景上：工具栏是横向滚动容器，背景按滚动内容区计算，内容溢出时
  渐变会被拉长，可见右端留一截空白。两条都 `pointer-events: none`，不挡标题栏拖拽
  和底行点击；`tests/visual-tokens.test.ts` 盯着这两条。
- 官方标记是别人的商标，公开分发留意使用范围。
- 窗口顶栏不再用系统那条白底英文菜单：Windows 上 `titleBarStyle: 'hidden'`，
  最小化/最大化/关闭由 `TitleBarControls` 画在页面里，不交给 `titleBarOverlay`
  ——那层不透明色块会盖住右上角 138px 的品牌渐变线。原来是「34px 标题条 +
  一行工具栏」两行，现已**合并成唯一一行** `.toolbar`（固定 46px）：
  `TitleBar.tsx` 的 `TitleBar` 只渲染身份（图标、名字、`本地优先`），
  作为工具栏第一个子元素；`TitleBarControls` 用 `position: fixed` 钉在窗口
  右上角（138px 宽、46px 高、透明底、`z-index: 71`），不随 `.toolbar` 的横向
  滚动跑掉，`html.custom-title-bar .toolbar { padding-right: 150px }` 给它让位。
  三个按钮只经 `window:minimize` / `window:toggleMaximize` / `window:close` /
  `window:maximized` IPC 驱动窗口，OS 发起的最大化由 `window:maximized` 推回页面。
  `shared/titleBarTheme.ts` 的 `TITLE_BAR_HEIGHT = 46` 仍与 `.toolbar` 的 `height`
  对齐；`--bg-2` / `--fg` 的镜像现在只用于预渲染窗口背景与按钮字形，
  建窗、`config:set` 收到 `theme`、`nativeTheme` 变化与窗口重新聚焦时由
  `applyWindowChrome()` 刷新 `setBackgroundColor`，`resolveTheme` 把 `system`
  解析成深 / 浅两套之一；`tests/title-bar-theme.test.ts` 断言它与
  `base.css` 的 `--bg-2` / `--fg` 逐值一致。
  合并需要约 300px：身份 176 + 控件 138。腾法是把字号/主题簇、「全量」和
  「撤销」收进「更多」（`筛选 / 排序 / 列` 实测仍放得下，留在栏上），
  计数徽标保留在栏上——冒烟的筛选测试从 `.badge` 读 `\d+ / \d+` 判断收窄
  前后数量，藏进菜单会让 `shown()` 读到 0。搜索框自动从 218 缩到约 184px，
  冒烟的一行 / 不折行 / `overflow <= 0` 判据一个没放宽。
  拖拽区只在 `.title-bar-identity` 与 `.toolbar > .grow` 两处；控件区是
  `no-drag`（按钮要能点），`.toolbar` 本身若设 drag，里面的浮层菜单会继承
  drag 而点不动。
  非 Windows 由 preload 的 `html.custom-title-bar` class 把身份和控件占位
  一并隐藏，仍用系统标题栏。
- **结果头两半都要截断，密集筛选行要到 26px**：`.ft-title` 的 `overflow: hidden`
  加上 `.ft-meta` 的 `flex: 0 1 auto` / ellipsis，长期刊名不再把篇名挤到 0 宽；
  整行完整文字由 `paperTitleLine(d)` 进 `title`，全文与参考文献面板共用这条纯规则。
  `.ft-title:active`、`.col-row:focus-within`、`.col-row label:active` 给键盘和按下
  同一份回执，`.col-row label` 的 `min-height: 26px` 让原生复选框整行成为热区。
- 默认英文菜单不能直接 `setApplicationMenu(null)`：复制、粘贴、全选、重载、
  开发者工具这些 role 快捷键挂在应用菜单上。`electron/main/menu.ts` 换成中文
  role 菜单，`autoHideMenuBar: true` 收起它；按 Alt 才会短暂出现。

- 焦点环是 `--focus-ring` 的实色，不是 `--accent-ring` 的半透明 mix：后者在深色
  主题只有 2.19:1、浅色 1.44:1，低于 WCAG 1.4.11 的 3:1。深 `#5aa8d8` /
  浅 `#175f9e` 在 `bg` / `bg-2` / `bg-3` / `surface` / `surface-2` / `panel` /
  `panel-head` 七种底色上均达标，`chrome-feedback.test.ts` 逐值算过。
  `--accent-ring` 继续只做嵌边等装饰。另有 `@media (forced-colors: active)`
  给所有 `:focus` / `:focus-visible` 一条 `Highlight` 的 2px 实线：高对比模式
  会丢掉 `box-shadow` 与半透明色，而上面的规则都写了 `outline: none`。
- **不可用是具名状态，不是整键压暗**：`button:disabled` 原先的 `opacity: 0.45`
  （`button.mini` 0.35、`.err-close` 0.3）把标签、边框和底色一起与所在面板混合，
  浅色工具条只有 2.62:1、浅色小按钮 2.10:1，深色约 3.66–3.74:1。`base.css`
  两套配色各带 `--btn-disabled` / `--fg-disabled` / `--border-disabled`，禁用态
  用平底、静边、无 bevel 与可读的淡字表达，`button.primary:disabled` 单独盖掉
  accent wash，`.err-close:disabled` 与 `button.mini:disabled` 各自保留无边框 /
  透明底形状但颜色回到同一 token。两套主题在 `btn-disabled` / `panel` /
  `surface` / `bg-2` 四种底色上都算到 ≥4.5:1，见
  `tests/undo-budget-disabled-state-and-result-semantics.test.ts`；改这三个 token
  要重算，不要恢复 opacity。

### 8.6 窗口、更新、打包与分发

- 保存对话框只走 IPC：main 里 `dialog.showSaveDialog` 拿路径再 `writeFile`，
  取消返回 `null`、静默返回，不写空文件、不弹错误条。
- 窗口 bounds 与最大化在 `close` 里写、不在 `resize` / `blur` 里写，
  最大化用 `isMaximized()` 单独存，不能靠宽高猜。
- 单实例锁在建窗之前抢，`requestSingleInstanceLock()` 返回 false 时 `app.quit()`，
  `whenReady` 里也用 `alone` 标志挡一道；`--smoke` 与 `--demo` 不抢锁
  （`wantsSingleInstance(argv)` 是纯函数）。
- 第二次点击只处理「最小化」这一种不可见，用 `isMinimized()` 判断，
  别用 `!isVisible()` 把还没到 ready-to-show 的窗口强行拽出来。
- 静默检查更新失败或没有新版时回到 `idle` 什么都不显示，用户自己点按钮才如实报错；
  整个静默周期（checking / available / downloading）都不推渲染层，只有 `downloaded`
  才推一次。主进程在 `update-available` 里自己调 `downloadUpdate()`，因为
  electron-updater 的 `autoDownload` 发生在 `checkForUpdates()` 内部，那里分不出是谁发起的检查。
- `startDownload()` 交回它创建的 promise：`update-available` 那条仍 fire-and-forget
  但自己接 `catch(reportUpdateError)`，`updater:download` 这条 await 后回
  `{ ok: false, error }`，让「下载更新」这一次按压能说出失败原因，而不是在传输
  开始前就报成功。`reportTerminal` 仍按 cycle 去重，事件与 verdict 不会报两次。
  授权窗口同理：`auth.ts` 的 `swap()` 在发起交换前和 `resetClient` 前都查 `settled`，
  超时或关窗之后迟到的 code 不能再写 token、换掉 client。
- `autoInstallOnAppQuit = true`：重启是唯一要问的事。「立刻重启」走 `quitAndInstall(false, true)`，
  靠默认的 `autoRunAppAfterInstall = true` 在装完后重新启动；「稍后」只收起提示卡，退出应用时
  由 electron-updater 静默安装（Windows / Linux 不重启，macOS 由 Squirrel.Mac 决定，所以文案只说
  「静默安装」不承诺不重启）。状态行和设置里始终留一个「重启并安装」入口。
  `updater:install` 仍由 `downloaded` 闸门守着，没下好不许退。
- 每个 phase 的文案把当前版本与新版本两个数字并排写出来
  （`UpdateState.current` 由主进程在 `send` 时统一带上）；`UpdateState` 只在
  `shared/types.ts` 定义一份、updater re-export。`updater:subscribed` 的两处快照回放
  与 `window.ts` 的 `sendMaximized` 都走 `shared/safeSend.ts`：这些推送挂在窗口自己的
  事件上，关窗竞态抛出的 `Object has been destroyed` 不再落到主进程未捕获异常里。

### 8.7 破坏性操作、引导与批量反馈

- 确认框说清能不能撤回（「移入回收站可恢复」与「彻底删除不可恢复」是两种决定），
  Esc 必须是取消且与已有 Esc 逻辑不打架。
- 确认只在 App 一侧挂一份（`onMerge` / `onPurge` / `onBuild` / `onClear` 都由 App
  提供），组件里不各自 `confirm()`；只有 `PdfViewer` 的「删除标注」传一个 `confirm` 进去。
  并发请求由 `src/lib/confirmQueue.ts` 排队：单个状态槽位直接覆盖会丢掉前一个
  `resolve`，让先发起的操作永久停在 `await`。
- 批量反馈走 `runBatch` / `reportBatch` 报「没做成几条」并给失败名单，
  undo 只登记真正成功的 id（按失败名单反推会误伤同名记录）。`runBatch` 同时回
  `failed`（名字，只用于文案）与 `failedItems`（原始行，用于身份）；
  `src/lib/batchOutcome.ts` 的 `succeededIds` / `succeededRows` 是唯一反推规则，
  文件夹批量用它算 `moved`、批量改字段用它算 `changed` 与 `pushUndo` 的工作量。
  别再写 `new Set(failed)` 去 filter 行：同名的一条失败会连带丢掉成功的那条，
  而撤销整个 `list` 会给从未改过的行各发一次 PATCH 并把它们的失败算进摘要。
- `batchMsg` / `importMsg` 2.5 秒自己消失、不加关闭按钮；只有 `err` 不自动消失、
  只给一个关闭。
- 引导是渲染进程里的一张卡片，只在真的缺东西时出现（无 token / 未设 PDF 目录 /
  库里没有文献），不在 `whenReady` 之前用 `dialog` 弹（那时读不到 userData）。
- 三种空态区分清楚：`docs.length === 0`（库空）、
  `filtered.length === 0 && docs.length > 0`（筛掉了）、搜索词本身；
  判断顺序写反会把「库空」说成「没搜到」。
- 空态必须给下一步，而不只是解释：书目字段搜不到时「用这个词搜 PDF 正文」直接带着词
  进全文面板，筛选把列表清空时「只清空筛选」保留搜索词与文件夹，
  「清空这些条件」才是全清。
- **查重合并是两步破坏性操作，半途失败也要给撤销**：`onMerge` 先 PATCH 留下的那条、
  再逐条把其余移入回收站。`patched` / `trashed` 只记录真正成功的步骤，任一步
  `reject` 或 `{ok:false}` 都报一句「已改动的部分可以撤销」并 `pushUndo` 同一个
  `rollback()`；成功路径也走它，不再另写一遍 `revertFields` + `readmit`。
  别把旧的那句「文献库没有改动」通用横幅用在这里。
- **删除标注是全库唯一没有回收站的动作**，必须有自己的门禁：`deletingAnn`
  在 `NotesView` 上禁用所有「删除」按钮（`saveAnnotations` 是整表重写，两次并发会
  把第一次删掉的行写回来），读表和写表各自一条具名可操作失败文案，原文只进 console。
  第一次读表只为拼确认框那句话，问题问完后要在门禁内**重读一次**再 filter 并写回；
  确认框停留期间阅读器自己的写队列仍在画高亮，用旧快照覆盖会丢掉这些新标注。
  行已不在新快照里就直接返回，别写一份没有它的表。
- **上传被拒与「本来就没东西要传」不是一句话**：`usePdfAnnotations.syncCloud`
  的 worker 仍把失败留在本地等下次重试，但记 `failed`，结果行走整句字典键
  `'云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去'`；`failed = 0` 时
  原来那行逐字不变（`tests/annotation-sync-pool.test.ts` 按源码串计数）。
- **拖入的一批 PDF 也要有出口**：`importPdfFiles` 走 `runStoppableBatch` 的
  `IMPORT_PDF_LANES` 条通道，每篇开工前问 `importStop.current`，`importRun` 状态画
  `.batch-bar` 的「正在导入 PDF {done} / {total}…」与「停止」；按下后立即把
  `stopping` 写进同一状态，按钮禁用并显示「正在停止…」，因为已在途的上传还要答复。
  `finally` 复位三个标志。停止时回报已导入的篇数并说明剩下的可以重新拖入，
  已落到云端的文献不会回滚。结果 flash 只调用一次
  `IMPORT_FINISHED_MESSAGE_VISIBLE_MS`，冒烟的 `REPEATS` 表按 3 次计数，
  多写一个分支会让「十三处具名时长」判据变红。
- **按模板改名也有出口，且磁盘与库不能对不上**：`electron/main/ipc/files.ts`
  的 `activeRenameRun` 只由 `apply: true` 的一次认领，预览不占停止目标；
  `pdf:renameCancel` 把它置为 `stopped`，stat 与 rename 两个池在开工前各问一次，
  `finally` 只清自己那次 run。停止发生在 stat 阶段就返回 `stopped: true` 且一个文件
  都不动；发生在落盘阶段仍要**把 `results` 全数走完**再 `queueLibraryWrite`，因为
  四条泳道里已经 `fsp.rename` 过的文件确实换了名字，中途 break 会让 library.json
  指着旧路径。App 的 `renameRunning` 画独立 `.batch-bar`，停止走
  `raceWithTimeout(cancelRenamePdfs(), IPC_STATUS_TIMEOUT_MS)` 而不是占用
  `actionGuard` 的门；结果只有一次 `flashBatch`，停止与正常完成共用
  `RENAME_RESULT_MESSAGE_VISIBLE_MS`，冒烟的具名时长普查才不会多一处调用点。
- **一批 PDF 不是一条长队**：并行、进度与结果汇总的规则在
  `src/lib/importPdfBatch.ts`（`IMPORT_PDF_LANES` / `IMPORT_PDF_FLUSH_EVERY` /
  `progressEvery` / `summarizeImportAnswers` / `formatFileNames`）。答案是保序的
  连续前缀，单篇失败是答案不是 rejection；`setLib` 只在 `flush()` 里出现一次，
  每 8 篇追加一批，进度最多 `BATCH_PROGRESS_STEPS` 次并在末尾补一次，
  别改回每篇一次 `setLib` 或每篇一次 `setImportRun`。失败横幅必须点名前几个
  文件名（其余给数量），`openImportFiles` 的「没能读取，已跳过」也用同一个
  `formatFileNames`，两种语言都是整句字典键带 `{names}` 占位符。
- **失败项要能单独重试，别让用户重贴一整批**：`AddByIdView` 的 `retryOne(qi)`
  只重查 `found[qi].query`，原位替换这一行，勾选由
  `src/lib/retryPicks.ts` 的 `replacePickedForQuery` 按 `qi:` 精确前缀处理
  （`1:` 不能误伤 `10:`）；`retrying` 单独上锁，失败仍留一行可操作文案。
  同类道理：`PdfViewer` 里「导入授权文件后再下载」成功后直接 `void download()`，
  凭据补齐后不该再要一次点击。
- **关掉面板要真的停掉批次**：`AddByIdView` 的 `aliveRef` 在卸载时同时置
  `stopRef.current = true`，「关闭」走 `close()`；`resolve` / `add` / `retryOne`
  在每次 await 后复查，`finally` 也只在还活着时复位 `busy`。云端已经创建的条目
  仍交给 `onAdded(created)`，别因为面板关了就把它们从库里藏起来。
- **过界载荷在读之前就挡住，失败批次给一键重试**：`shared/ipcInputCaps.ts` 的
  `MAX_IMPORT_PDF_BYTES=256MB` 与 `isImportPdfSizeAllowed()` 同时在拖入文件的
  `File.size`、`readBytes()` 之后的 `byteLength` 和主进程 `doc:importPdf`
  入口把门；超限回 ASCII `IMPORT_PDF_TOO_LARGE`，渲染端 `isImportPdfTooLargeError()`
  认到后归入 `tooLarge`，与真正的失败分开报整句字典提示。
  `clipboard:write` 用 `MAX_CLIPBOARD_TEXT` 拒绝超大文本并回 `false`，调用方
  已有的「复制失败」链路照常出可见文案。`importPdfBatch.ts` 的
  `retryableImportPdfFiles()` 取失败文件与被停止批次的未动后缀，App 把读取
  thunk 留在 `retryImport` 状态里，`.import-retry` 行的「重试这些文件」一次按键
  重跑，不必让用户重新找文件；超限文件不进重试名单。
- **等待也要有可见状态**：PDF 解析那几秒由 `.pdf-opening` 的 `role="status"`
  说明「正在打开 PDF…」，它不是可关闭的 `.pdf-msg`，冒烟里
  `document.querySelector(".pdf-msg")` 读到的仍是该读的那条消息。
  `SetupGuide` 唯一的错误行补 `role="alert"`。工具条计数与确认框里的书名号、
  全角括号改成整句字典键：`'（{n}）'` 与 `'「{query}」'`，模板串里的标点
  不会被 `interface-language-parity.test.ts` 的单引号字面量扫描抓到。

### 8.8 文件夹

- `buildTree` 的 `walk` 递归到每一个节点都要写 `subtree`（返回之后写
  `out.slice(start)`），子树规则对每一个文件夹成立：选子文件夹带全部后代、
  拖放不允许把父拖进自己的后代。
- 拖动带「当时选中的」（拖未选中行按单行、拖已选中行按整个多选）；加入前过滤
  已在文件夹里的文献；遮罩判断看 `e.dataTransfer.types` 而不是 `files`
  （拖动中 `files` 为空）。
- 移出与加入都 `pushUndo` 反向操作；排序在 `buildTree` 里用 `byName`
  （文件夹列、加入下拉、详情面板三处共用），`numeric` 与 `sensitivity: 'base'`
  都要，子层也要排。

### 8.9 性能与测量

内存占用的实测基线、无上界项与阶段路线单列在 §10；本节只记 CPU、主线程与 IPC 节奏的规则。

- **一次云端批次只交 handful 次全库 render，逐页遍历只交 handful 次状态发布**：
  `src/lib/restoreBatch.ts` 的 `applyRestoredDocs()` 一次遍历合并已存在的行、按答复
  顺序追加新行，`shouldFlushRestores()` 让撤销批量删除每 8 篇做一次 `setLib`，
  `finally` 负责收尾；`src/lib/findPublish.ts` 的 `shouldPublishFindHits()` 复用
  `PAGE_BATCH_SIZE`，让篇内查找与另两段逐页遍历同样按 8 页发一次，最后一页交给
  `finish()`（`tests/restore-batch-find-publish-and-command-epoch-surfaces.test.ts`
  与旧逐条规则逐值对照）。别让云节奏的批处理器在每个 await 后直接 `setLib`／`publish`：
  前者击穿排序、haystack 与全部 memo，后者复制累积数组并重画整列。
- **迟到 30 秒的命令答复不再覆盖索引进度**：`src/lib/commandEpoch.ts` 的
  `createCommandEpoch()` 让 `useFullText` 的三条命令与 `ft:progress` 共用一个代数，
  `send()` / `observe()` 都推进它，`.then` / `.catch` 只有 `isCurrent()` 才写状态；
  `clear` 的「清掉命中并重启搜索」是命令自身的副作用，不受代数约束，
  只把 `setFtStat` 挡在门内。
- **连续列的页偏移由前缀和回答，不再每帧走全表或量全 DOM**：
  `src/lib/continuousGeometry.ts` 的 `PageTops` 存 PDF 点数单位的累积页高，
  `extendPageTops()` 每批只追加 16 项且不随缩放失效；`pageTop()`、
  `pageAtOffset()`、`pageBoxesNear()` 分别给跳转、滚动页码框和缩放重绘 O(1) /
  O(log N) 答案。`useContinuousPages` 在渲染期按 `docKey` 复位并延长这张表，
  缩放的 rAF 只读一次容器高度，不再对每个 `[data-page]` 调
  `getBoundingClientRect()`；`continuousScroll.ts` 的 `continuousPageTop()` 保留为
  线性参照，测试逐点对照（`tests/continuous-geometry-surfaces.test.ts`）。
- **本地确认删除后才能删除云端副本**：`usePdfAnnotations.ts` 的删除和撤销共用
  `removeCloudCopy()`，只认本地回执 `answer?.removed?.remoteId`，不认界面快照；
  本地失败时队列正常返回 `null`，不能把 Promise 完成视为成功。云端调用走
  `src/lib/cloudFollowUp.ts` 的 `boundedCloudFollowUp()`，统一用
  `IPC_CLOUD_ACTION_TIMEOUT_MS` 兜底、把失败交给 `reportFailure`。
  阅读器与 App 的删除标注、撤销高亮都走它，合并撤销的逐字段 `patchDoc` 也各有钟
  （`tests/local-first-cloud-follow-up.test.ts`）。别退回「先 await 云端、再写本地」
  或空 catch：前者会让丢失的 invoke 永久占住写队列，后者把超时与「云端记录已不存在」
  混为一谈。
- **一次 await 之后找一行，走的是索引而不是全表**：`electron/main/store.ts` 的
  `libCache` 现在带 `byId`，与 `lib` 在同一次解析里建成、由同样三处失效点一起丢掉，
  写成功后则与 `byId` 一起从刚写入的对象回填（`tests/library-cache.test.ts` 用
  `JSON.parse` 大字符串次数证明写后第一次读不再重新解析）；
  `libraryDocById()` 先走 `loadLibrarySnapshot()` 的纳秒 stamp 检查，再 O(1) 取行，
  返回只读行。`files.ts` 的 `pdf:download`、`docs.ts` 的 `trash:restore` 与
  `meta:lookup` 原本各用 `loadLibrarySnapshot()?.docs.find(...)`，三条下载泳道就是
  每篇一次 5700 行线性扫描。索引化后答案逐值不变，`pdf:rename` 仍需整份快照做计划，
  保持原样（`tests/indexed-snapshot-and-stoppable-rename-surfaces.test.ts`）。
- **滚动时不再把整份标注表走一遍**：`PdfViewer` 的 `annotationPageNumbers` 用
  `useMemo([anns])` 算有序页集合，尺寸批 effect 只把当前页并入，依赖由
  `[pdf, anns, page, sizeOfBatch]` 收成 `[pdf, annotationPageNumbers, page, sizeOfBatch]`。
  连续滚动每跨一页都会改 `page`，旧实现在这一帧重建 Set、遍历每个标注的每个位置、
  排序并重起异步批循环；`sizeOfBatch` 本来就挡得住 worker 往返，挡不住主线程构造。
- **带索引的写门之外还有代次门**：`DetailsPanel.setFlags` 的 `finally` 补
  `scope.current.isCurrent(id, at)`，与同文件 save / findMeta / applyCandidate 一致。
  否则 A 文档在途的 `patchDoc` 落地会清掉 B 文档的 `flagsBusy`，允许第二次星标竞态。
- **本地路径检查池会真的让出事件循环**：`shared/librarySync.ts` 的
  `keepLocalPdfPathsAsync` 每 `LOCAL_PDF_YIELD_EVERY=16` 次检查共享一个
  `gate` 宏任务。只让单个 worker 各自 `setImmediate` 不够：其余泳道会在同一轮
  微任务排空里继续领路径，整批仍在一个 check 阶段之前跑完。热缓存下
  `fsp.access` 立刻 resolve 时，IPC、进度事件和配置写入现在能插进来
  （`tests/async-pdf-matching.test.ts` 用排队 immediate 实测）。

- **静默启动的一整排答案只解析一次标注表**：`store.ts` 的
  `annotationChainHead()` 在写链头部先做 `fileStampAsync()` 的纳秒检查，命中就用
  `annHeadCache` 里那份**私有**行数组，未命中才 `readTableJsonAsync()` +
  `assertAnnotationRaw()` 并缓存；两个写门（`queueAnnotationsTransform` 与
  `saveAnnotationsAsync`）共用它，真写入后与 `annCache` 一起丢掉。私有是硬要求：
  交给 mutator 的不能是 `annCache.rows`，否则一个违反纯性契约、就地改行的 mutator
  能污染读缓存。`annotationMerge.ts` 的两个 mutator 在稳态答同一数组，
  `annotationTableChanged()` 的 `before === next` 因此连整表值比较都省掉
  （`tests/quiet-chain-head-and-narrow-layout-surfaces.test.ts` 用 `fsp.readFile`
  桩证明三篇文献只解析一次、真写入与手工改文件都会强制重读）。
- **窄窗口、长名称与穿透明文重渲染**：`.settings` 宽 `min(520px, calc(100vw - 24px))`
  与 `.modal-veil` 的 12px padding / `overflow:auto`、`.modal` 的 `margin:auto` 和
  `min-width: min(320px, 100%)` 是一套数，改一个要同时改另一个；
  `.folder-row .name` 必须保持 `flex: 1 1 auto` + `min-width: 0`，否则 nowrap 的
  长文件夹名不吃 ellipsis，会把计数和 hover 操作挤出左栏。`NotesView` 用 `memo`
  包住并从 `paneLive` / `panes` 收四个稳定委托，三个结果面板折叠态共用
  `src/lib/emptyIds.ts` 的 `NO_IDS`，别把内联箭头和 `: new Set()` 写回来。

- **一批本地编辑共用一份带索引的草稿，不再每行扫全库**：`shared/libraryWriteDraft.ts`
  的 `createLibraryWriteDraft()` 按需建 `id -> 行号` Map，换数组、回滚或存在重复 ID 的改名会使索引失效。
  `replaceDoc()` 记旧行，`addDoc()` 在队列私有数组上追加、记旧长度并维护已有索引，不能改共享行对象。
  `begin`/`commit`/`rollback` 让抛错的 mutator 只逆序撤回自己的修改。`store.ts` 的
  `queueLibraryWrite()` 现在把 `(lib, draft)` 交给每个 mutator，按
  `writeYieldPoints()` 每 8 个（`WRITE_BATCH_YIELD_EVERY`）用一次 `setImmediate`，
  并在 `atomicWriteLibraryAsync()` 的 stringify 之前与 rename 之后各让出一次，
  让进度事件、配置写入与阅读位置通过，整批仍只做一次 12MB 原子写。`docs.ts` 的 patch / 恢复 / 加减文件夹 / 新建 /
  导入与 `files.ts` 的模板改名 / 下载都改成按 id 写单格；`pdf:reattach` 这类真要遍历
  全表的保持原样。两个 `main-ipc-*.test.ts` 的写队列桩也走真实草稿
  （`tests/indexed-write-batch-and-undo-gate.test.ts` 有 5700 行 × 100 次只建一次索引、
  逐值与 `findIndex` 对照、回滚与让出轮数的实测）。
- **一次只撤销一步，并且把「正在撤销」说出来**：`src/lib/undoStep.ts` 的
  `createUndoGate()` 在第一个 await 之前同步占用，`useUndo` 的 `finally` 释放；两次
  Ctrl+Z 落在同一 tick 时第二次不再弹掉下一步、也不会与上一步的云调用交错。
  `Toolbar` 用 `undoing` 把菜单项改成「撤销中…」并禁用，词典补 `撤销中…`。
- **保存中的候选行不再整行压暗**：`first-run.css` 的
  `.cand-row[aria-disabled='true']` 原来 `opacity: 0.45`，浅色主题下标题与年份在
  `--panel` / `--cand-hover` 上都掉到 4.5:1 以下；改用 `--fg-dim` 的 inset 竖条与
  `cursor: progress`，状态本身仍由 `aria-busy` 和「保存中…」可访问名播报。顺带把
  `.cand-row:hover .n` 提到 `--fg`，修掉浅色悬停时 4.40:1 的年份行。对比度数字由
  新测试从真实主题 token 实算。

- **互不依赖的两段 IO 一起起跑，答案仍分别校验**：`electron/main/pdfTail.ts` 的
  `pullPdfTail()` 把 `/files` 云分页与本地 PDF 目录列举同时起跑，两者都 settle
  后才施加 `file_attached`，空 `/files` 答案仍不改缓存标志；`trash:list` 在
  `c.listTrash()` 之前起 `readPdfNames(cfg.pdfDir)`，云答案到了再 `matchPdfFiles`。
  `pdf:download` 把本地行的解析挪到两次云调用之前（陈旧标签不再白下一整份 PDF），
  并用 `shared/settledWork.ts` 的 `settledWork(fsp.mkdir(..))` 把目录创建与云请求
  并行、把结果留成值，早退不会丢一个未处理的拒绝；提交前 `takeSettled()` 才把
  失败抛回原分类文案。三者答案与原串行实现逐值一致
  （`tests/parallel-tails-and-trash-actions.test.ts` 有手控 promise 的并发实测）。
- **回收站的高危动作与恢复共用一个门**：`purgeTrashed` / `purgeAllTrashed` 都包进
  `actionGuard.run()`，与 `restoreTrashed` 互斥；确认框开着时恢复不会把同一条删掉，
  连按两次清空也不会发两批 `trash:purge`，`runBatch` 的拒绝现在有一句具名反馈
  而不是落到全局 `unhandledrejection` 的通用横幅。动作名 `彻底删除文献` 走词典。
- **带 onClick 的整行不再是 ARIA 按钮**：`TrashView` 的行改成普通容器，标题与作者
  属于 `button.trash-row-open`（原生 Enter/Space、焦点环、`aria-label`、`aria-current`），
  行内 `恢复` / `彻底删除` 保持真实按钮。旧 `role="button"` 让子元素全部
  presentational，屏幕阅读器根本到不了这两个操作；`:focus-within` 接住原来的
  行高亮，CSS 只剥掉 chrome 按钮外观、不覆盖 `button:focus-visible` 的焦点环。

- **写门与批次池也有钟，读门之外不留半个门**：`src/lib/timing.ts` 的
  `BATCH_ITEM_TIMEOUT_MS` 与 `IPC_CLOUD_ACTION_TIMEOUT_MS` 同源，`runBatch` 的每个
  worker 用注入的 `TimeoutClock` 套 `raceWithTimeout`，超时走既有 `failedItems`
  与「失败 N 条」；`parallelInOrder` 的 `Promise.allSettled(workers)` 不再被一个
  失联 `invoke` 永远挂住。`IPC_LOCAL_WRITE_TIMEOUT_MS=30000` 是本地 JSON 表写入的
  专用钟，比 8 秒状态读长，因为整表 stringify 加落盘在忙盘上本来就慢；
  `src/lib/annotationWrite.ts` 的 `writeAnnotationTable()` 与 `annotationRead.ts`
  对称，接住 App 删除标注与阅读器写队列两处，`DocumentNotes.save` 也用它解开
  `draft.pending` 才让「笔记未保存，重试」出现。`src/lib/undoStep.ts` 的
  `raceUndoStep()` 给「先弹栈再 await」的撤销一个 `UNDO_TIMEOUT_MS`，失联通道
  现在出「撤销失败」而不是悄悄丢掉这一步。同一轮补的天花板还有
  `restoreDoc`（它同时占着 `actionGuard` 的全局门）、`importPdf` 的三条通道、
  查重合并的 `patchDoc` / `trashDoc` 链、`NotesView` 的剪贴板复制（`finally`
  释放整屏 `copying`）；`DupesView` 的 `busy` 改成整张卡片单槽，两个组不再互相
  覆盖「合并中…」。纯模块的注入式假时钟与接线判据在
  `tests/bounded-writes-and-accessible-state.test.ts`。
- **启动标注同步的独立 GET 不等写链**：`electron/main/ipc/marks.ts` 的 `syncDoc`
  在 `queueAnnotationsTransform` 之前用 `settledWork(c.fileHash(docId))` 起跑，
  到旧等待点才 `takeSettled`；`candidates` 本来就来自 await 之前的本地读，两件事
  没有数据依赖。三通道的每篇少一次串行云往返，写失败或提前 return 也不会留下
  没人接的拒绝。`tests/main-marks.test.ts` 用手控写链实测旧串行实现会被抓到。
- **读不出来不能伪装成「还没有标注」**：`createDocumentLoad` 增可选 `onFailure`
  回调（仍受代次门约束），`usePdfAnnotations` 的 loader 改走
  `readAnnotationTable()`，失联或失败的读现在置 `loadFailed` 并给侧栏一行
  `role="alert"` +「重新读取标注」按钮，按钮在 live region 之外；成功读会清掉
  同一 docId 的失败标记。两张浮层卡片也把状态放进无障碍树：`FilterMenu` 的计数
  用 `aria-describedby` + 整句 `'{n} 篇'` 描述复选框（可见数字不变，冒烟仍读
  `span:last-child`），`SortMenu` 的 `.col-list` 是 `role="group"`，当前项
  `aria-pressed`，箭头 `aria-hidden`，方向文字仍在按钮可访问名里。

- **持有门控/busy 的等待一律有具名天花板**。`useConfig` 的 `getConfig()` 套
  `IPC_STATUS_TIMEOUT_MS`，失败只进 console，`finally` 仍把 `configHydrated`
  打开，否则持久化、恢复标签页与静默启动拉库全都停在 false 且没有任何提示；
  `DocumentNotes.fetchSaved` 的 `loadNotes()` 同样套本地天花板，超时经既有
  `catch` 变 `status='error'` 才出现「重新读取笔记」按钮；阅读器单份 PDF 下载用
  `IPC_PDF_DOWNLOAD_TIMEOUT_MS`（主进程字节流天花板 + 一次目录请求的余量）；
  App 的 `setFlags` 是第四个 `patchDoc` 调用点，也补 `IPC_CLOUD_ACTION_TIMEOUT_MS`，
  打星、批量标记与撤销共用它；`ImportView` 的 `createDoc` 补同一天花板，
  因为 `runStoppableBatch` 只在领取下一个 index 前问 `shouldStop()`，挂在途的
  worker 会让「导入中」永远不落地，且卸载 cleanup 现在也抬 `stopRef`。
  本地一律用 `unresponsiveIpcError`，不带 `timeout` 标记，免得报「检查网络」。
- **一次云动作是一整个时钟，不是每步各一个**。`src/lib/actionDeadline.ts` 的
  `createActionDeadline()` 给整段持有资源的动作一个 deadline：`check()` 在每步前后
  拦住过期后还要开工，`race()` 让每个 await 最多用掉剩余预算，外层再 `race()` 整段
  `Promise`。`ANNOTATION_SYNC_TIMEOUT_MS` / `BATCH_APPLY_TIMEOUT_MS` 都与
  `MANUAL_SYNC_TIMEOUT_MS` 同源。`usePdfAnnotations.syncCloud` 用它包住拉云端、
  取 hash、三通道推高亮与整段 `enqueueWrite`，`syncHeld` ref 防止超时放开 busy 后
  再排一次仍占着写队列的同步；`enqueueWrite` 的 `report` 关掉后由 `syncFailure`
  统一出一句分类文案，不会与队列自己的「保存高亮失败」互相覆盖。
  `BatchEdit.run` 用它包住 `onApply`，超时后 `aria-busy` 松开、Esc / 取消 / 重试
  重新可用，已改动的行仍能撤销。超时错误带 ASCII `timeout`，走 network 文案。
  `App.batchDownload` 也用同一道钟：`src/lib/downloadRunBudget.ts` 按波数给预算，
  单项 5.5 分钟封顶是地板、30 分钟是天花板，`check()` 在每轮领取前、`race()` 包住整个
  三泳道 `Promise.all`。超时抬 `dlStop`、退休进度条、播一句分类失败文案，已落盘的文件不丢，
  `dlPending` 也不再自动起下一轮。
- `React.StrictMode` 会让同一实例 mount → cleanup → mount 且复用 ref：
  `useFullText` 只写 cleanup 的 `alive` 会让第二次挂载后三条索引命令的 IPC
  照跑、渲染端答案全被丢掉。带 `alive` 的 effect 必须在 setup 里先重置为
  `true`，与 `useContinuousPages` 一致。

- **单行编辑不该重算全库字符串**：`src/lib/haystacks.ts` 的 `createHayCache()`
  用 `WeakMap<Doc, Cached>` 按 `Doc` 对象身份缓存 hay / folded / compact / words
  四份形式，缓存判据同时看 scope 与该篇笔记。App 的四个 `useMemo` 合成一次
  `hayCache.build(docs, scope, (id) => noteMap[id])`，一次遍历填满四张表。
  打星、PATCH 一行、导入批次 flush 都只替换那几行的对象，其余行直接复用
  forms；  换 scope 或换整库仍全部重算，答案与旧四个 memo 逐值一致
  （`tests/haystack-cache-and-import-retry.test.ts` 逐 scope 对照）。
  `HayForms.version` 是每行 forms 重算才递增的稳定 token，`HayDerived.corpusVersion`
  只在语料词集合真的变了才递增；`src/lib/savedCounts.ts` 的
  `createSavedCountCounter()` 用这两个 token 加规则形状、`allowNear` 向量、文献数，
  把每篇对每个保存搜索的判定缓存在 `WeakMap<Doc, …>` 里。App 的 `savedCounts`
  改走 `savedCounter.counts(...)`，打星只重问一行而不是 N × S 次谓词；
  `countSavedSearches()` 保留为逐值对照的参考实现，两者共用 `prepareRules()`，
  不许各备一套规则。
- **能一次算完的判据别在渲染期反复算**：`src/lib/ignoredGroups.ts` 给「不是重复」
  的每组 id 算一个排序后的 key，`DupesView` 用 `Set` 分出 open / put 两组并给行上的
  「已放下」徽标用同一个索引。旧规则是组数 × 忽略数的 `some` + 两次 sort + join，
  上千组打开一次就是十万量级的数组拷贝；新规则与旧规则逐值一致。
- **安静的启动链也要有天花板与名字**：`useLibrary` 的静默拉库套
  `raceWithTimeout(..., STARTUP_SYNC_TIMEOUT_MS)`，catch 仍不出横幅，但在 console
  留一条具名原因；`annotations:syncAtStart` 的 `skipped[]` 由
  `src/lib/annotationSyncSkips.ts` 汇总条数与前三个主体（只取冒号前，不把云端异常
  原文贴进渲染端 console，冒烟按 `/error/i` 收集 console 行），
  `ignoreFailure(FAILURE.startupAnnotationSync)` 与调用点计数都不变。
- **IPC 边界不重复克隆**：`store.readAnnotationRows()` 直接交回带 stamp 缓存的行
  （`invoke` 本来就会结构化克隆一次），`store.annotationDocIds()` 只取有标注的
  文献 id，启动同步不再先 clone 整表再经 IPC clone 一次。
  `rememberAnnotationRows()` 同一趟 `for` 里另建 `byDocId`，
  `annotationRowsByDoc(docId)` 先过 stamp 检查再 O(1) 取；
  `annotations:syncAtStart` 每篇不再 filter 整张表，从 O(文献数 × 标注数) 降到
  只建一次索引。索引与 `byId` 共用同一份缓存、同一套写后失效规则，
  `tests/library-cache.test.ts` 有与旧 filter 逐值对照的用例。同步块内
  `saveAnnotations(markPushedMany(loadAnnotations(), pushedNow))` 保持不变。
- 阅读器打开后的页级背景遍历走 `src/lib/pageWalk.ts`：一批 `PAGE_BATCH_SIZE=8`
  页由 `parallelInOrder` 的 `PAGE_WALK_LANES=4` 条通道读，整批按页码顺序只
  `publish` 一次，所以列的重绘次数没变而 worker 往返从数百次串行变成四路叠加。
  `isDead()` 在每批前后都问，`finally` 里释放该批所有 `claim`，退出阅读器不会
  留下一堆再也读不了的页。`tests/renderer-pure.test.ts` 用手控 promise 实测并发数、
  顺序与释放。
- 交给 `memo(PdfViewer)` 的 `hitQuery` 也要 `useDeferredValue`：它是触发全篇
  find 扫描的词，直接吃 `query` 会让库里每敲一个字都重跑一遍 PDF 查找。
  批量改字段后按成功 id 取回行用 `Set`，别用 `changedIds.includes`。
- `usePdfAnnotations` 的写队列必须有终端 `catch` 且**必须 resolve**：改色、删除、
  保存笔记都是 `void` 调用，写盘失败曾变成未处理拒绝、界面看着改了却没落盘，
  还会把后续编辑全卡在队列里。现在失败报一句可操作文案，原文只进 console。
  `electron/main/index.ts` 的 `app.whenReady()` 同样接 `catch`，启动失败先打日志再
  `app.exit(1)`，不留一个没有窗口也没有日志的进程。
- 「有点卡」先量再改：`npm run perf` 用真实库、跳过 sync、只测不判；
  窗口必须真的 `showInactive()`，隐藏窗口 rAF 被节流到约 1 秒一帧，
  量到的是节流不是程序。
- 慢帧阈值用当次测量的中位数 ×2、不写死 50ms；滚动一格一格地滚
  （每次 `await requestAnimationFrame`），按键代价读 `dispatchEvent` 的同步返回耗时。
- 三档受控实验（0 篇 / 几十篇 / 上千篇）分嫌疑；排序键在比较函数外算
  （`map → sort → map`，n 次而非 n·log n 次）。把键按 id 缓存、在比较函数里
  `Map.get` 看似省了 n 次计算，实测反而慢约 40%：每轮比较两次哈希查找比
  从行对象读属性贵，`tests/library-search.test.ts` 留着两种写法的对照基准。
  模块级复用一个 `Intl.Collator`，只为读长度别用 `filter()` 建五个数组。
  列表、筛选计数与近义标记共用一次遍历（`src/lib/librarySearch.ts`），三个
  `useMemo` 各自扫全库会让按键白付两遍。
- **「库换了身份」不等于「答案变了」**。单行打星会 `l.docs.map` 生成新数组，
  于是 `refIx` 也换新对象；`refDocFor` / `linkDocFor` 若以 `[refIx]` 建 callback，
  就会击穿 `memo(PdfViewer)` 并让每页已缓存的近千个链接锚点全部重建。现在两个
  callback 空依赖、经 `refIxRef` 读索引，另传 `idIndexVersion(refIx)` 的**内容版本**
  给阅读器：只有标识符真到达/离开或标题变了才失效缓存，答案一字不变。
  同理，`savedSearchMatches` 接可选的预算 `q`，`countSavedSearches` 把每条保存搜索
  的 `normaliseQuery` 结果透传下去，省掉 文献数 × 保存搜索数 次 trim/lower/正则；
  批量下载按钮上的数字改 `useMemo` 的单趟计数，不再是 JSX 里每次 render 的
  `filter().length`；`NotesView` 的 ISO 时间串用 `<`/`>`，`RefsView` 复用
  `TITLE_ORDER`，不再每次比较新建 `Intl.Collator`。
  `tests/ipc-input-caps-and-identity-surfaces.test.ts` 逐值对照这几处改动的答案。
- 没人回答的查询只发一个稳定的空数组：`useFullText` 的 `NO_HITS` 是模块级常量，
  `FullTextView` 里按 `hits` 分组的 `useMemo` 才不会因 App 任意状态变化重算。
  同理，纯规则给出的字典 key + vars 不要在调用点先插值成整句再交给 `t()`：
  `useExport` 与 `usePdfAnnotations` 都注入 translator，`ConfirmDialog` 自己也
  翻译 title/body，构造出的中文句子会既不可译又查不到词典。
- 面板卸载时把在飞的页面任务作废：`useContinuousPages` 的
  `forgetPaints()` 与 `useLazyPdfPages` 的 `lazy.current?.invalidate()` 各有
  一个空依赖的卸载清理 effect，换文档的清理挡不住关闭阅读器这条路径。
- 虚拟化的收益会被全量预处理吃掉，`matchAt(i)` 按需建并缓存在 `useMemo`；
  别把力气花在没量到问题的动作上。
- **渲染进程的 longtask 看不见主进程的阻塞**。`perf.ts` 的
  `PerformanceObserver` 与 rAF 探针都装在渲染进程，主进程里 `ft:search`
  同步扫几十 MB 语料的那几百毫秒会被记成 0 长任务，而同一时间其它通道全在排队。
  现在 `--perf` 在 `ipc/index.ts` 注册通道之前装 `ipc/timing.ts` 的包装：
  `syncMs` 是交回值或 promise 之前不让出事件循环的那一段，`totalMs` 另含
  promise 的等待，同步处理器仍返回同步值、rejection 仍原样抛出。普通启动不装，
  环形缓冲上限 4000 条。`perf.ts` 末段另跑三个全文词，逐个给主进程报告，
  并在扫描进行中并发问一次 `config:get`，用它的等待时间证明主进程有没有让出事件循环。
- **全文与参考文献检索只有一个算法、两个驱动**。`fulltext.ts` 的
  `ftSearchSteps` 与 `refsindex.ts` 的 `searchRefsSteps` 是 generator，按篇/按偏移
  分片 `yield`；`ftSearch` / `searchRefs` 一口气跑完，冒烟与差分测试仍拿同步数组，
  IPC handler 走 `ftSearchAsync` / `searchRefsAsync`，每片之间 `setImmediate`。
  首份语料用 `fs.promises.readFile` 读，新查询在下一片放弃旧扫描，渲染层的
  `LatestSearch` 本来就会丢掉过期答案。`tests/async-search-parity.test.ts`
  逐个查询对两个驱动的命中逐值比，并证明 generator 确实 yield、事件循环确实空闲。
- **排序不跟着按键走**。`src/lib/libraryOrder.ts` 按 `[docs, sort, counts]` 把全库排一次
  （`OrderSlot.counts` 是被引数 map 的身份，新 map 会触发重排），
  按键只按这个顺序过滤 `search.matched`；比较规则与子集无关、`sort` 稳定，
  所以答案与旧写法逐值相同（`tests/library-order.test.ts` 覆盖八个键、两个方向、
  二十四组子集，并先证明探测器抓得到错误顺序）。`App.tsx` 不再 import
  `sortKeyFor` / `compareSortKeys`，两处源码串护栏已随接线一起改。
- **切行要销毁 pdf.js 的 loading task**。`PdfViewer` 的 effect 只在 `doc.localPdf`
  变化时清理，旧写法只把 `dead` 置真，十个 `getDocument()` 会各自解析到底。
  现在 cleanup 调 `src/lib/pdfTaskCleanup.ts` 的 `destroyLoadingTask(task)`，
  完成与未完成的任务都归它释放；`destroy()` 对已拆掉的 worker 会 reject，
  走 `ignoreFailure(FAILURE.workerCleanup, e)` 这道具名门而不写空 catch，
  所以冒烟里「十二道门」的计数不动。`tests/pdf-task-cleanup.test.ts` 锁接线
  并实测两种结局，`tests/` 其余接线断言与冒烟的预取判据一个字没放宽。
- 冒烟跑在真实配置上会残留 sort、第一行论文每次可能不同，
  别把「哪篇排第一」写进断言。
- `--perf` 的三个词各自从空框起测，是三次独立实验；不清空会让第三个词变成
  「上一个整词塌成一个字母」，那个跳变没有读者会做，量到的停顿也就不能算在
  按键头上。开头另有 6 秒空闲基线：窗口 `showInactive()` 不抢焦点，启动若干
  秒后会出现一帧 600ms 级的合成停顿而 `longtask` 仍是 0；不先量这一段，它会
  随机落进某次输入被读成按键卡顿。另测右栏开着 PDF 与详情面板时逐字输入，
  那才是一边读一边搜的常态。
- 书目 haystack 的三份派生按库变化建，不按按键建：折叠串、去空格的比较串、
  全语料词表。近义兜底要求至少一个查询词在词表里精确出现（`matchWords` 的
  `exactWords > 0`），词表里一个查询词都没有时逐篇切词注定白跑，无命中词的
  按键从几百毫秒回到十几毫秒。两份比较缓存都是 `matchQuery` 的可选参数，
  不传时就地重算，答案不变；`tests/search-match-corpus-pruning.test.ts` 用旧
  表达式逐值差分盯着这一点。
- 详情面板把每条缓存字段画成受控输入框，所以展开结果、脏字段、脏状态与来源
  链接都按 `doc` 缓存，整块用 `memo` 包住，App 侧四个回调是 `useCallback` 的
  稳定引用。搜索词变化不该让这几十行重建。
- `meta:lookup` 只读一条文献，改用 `loadLibrarySnapshot()` 的 `find`，不再把 12 MB
  缓存整份深拷贝一遍。写路径也不再深拷贝：`queueLibraryWrite()` 在队列头只复制两个
  数组，改哪行就替换哪行。
- `fulltext.ts` 的页级抽取由逐页串行改成 `parallelInOrder` 的四条页通道：pdf.js 的
  `getPage` 走 worker，78 页论文原来是 78 次串行往返。文本跑的拼接规则抽出成
  `src/lib/pdfTextRuns.ts`（连字符断词规则逐字不变），页面结果仍按页码顺序拼回，
  否则 `bounds` 偏移表会描述一份并不存在的语料。
- `fulltext.ts` 的按 `start` 排序结果只随 meta 变化、与查询无关，现在按
  `{ owner, count }` 缓存在 `sortedEntries()`。`appendEntry` 写的是队列顺序的
  连续偏移，所以新 id 且 `start` 不小于尾部时由 `shared/entryOrder.ts` 的
  `extendSortedEntryCache()` 就地追加（另带 id 集合做 O(1) 判重）；替换同 id、
  偏移回退、非有限值或换了 meta 才作废缓存。建索引六分钟里的每次进度推送与
  按键不必再重排整张表，`docAt` 的二分输入语义一点没改。
- `DocTable` 用一次 `useMemo` 建 `id → index` Map，切行不再对全库 `findIndex`，
  且 effect 依赖带上 `docs`，排序或同步把选中行挪位后视口会跟上。
- `FolderTree` 的 `dragover` 只在目标行变化时更新，`dragleave` 用
  `relatedTarget` 检查是否还在同一行内，避免拖过子元素的整树重画与高亮闪烁。
- **五个 pane 共用一个窗口规则**：全文、参考文献、全部标注、回收站、查重都按
  `src/lib/resultPaging.ts` 的 `firstPage / shownLimit / nextPage / remainingCount`
  先画 40 项，末尾一个真按钮再显示下一批；窗口复位在渲染期完成，不用 effect
  先画一次旧答案。答案由多个控件决定时用 `pagingKey(...)` 组合（分隔符是用户
  打不出的 `\u0000`）：标注是筛选词 + 「只看写了笔记的」，查重是
  `showIgnored` + 两组计数。标注与回收站的筛选另用 `useDeferredValue` 把
  分组/排序与按键拆开，pane 头显示的是全量计数，窗口只管画出来的那一段。
  新增长列表先接这条规则，别再 `.map()` 全量数组。
- `annotations:push` 不再一条 `await` 一个 `createAnnotation`：`src/lib/parallelInOrder.ts`
  的 3 个 worker 拉取下一个下标、写进预分配的输出槽，顺序与入参一致，在飞请求
  不超过 3 个，一个失败整批 reject；并发数与 `annotations:syncAtStart` 对齐。
  `tests/parallel-in-order.test.ts` 用倒序 resolve 锁住顺序、峰值与失败传播。
- **第六个窗口是导入预览**：`ImportView` 也走 `resultPaging`，另外把 `skip` /
  `picked` 的 `includes` 换成 `Set`，确认导入用 `parallelInOrder` 的
  `IMPORT_LANES = 3` 个小 worker 并在每屏一次地报进度。大 BibTeX 原先是
  每行三次线性成员判断 + 一次画完 + 一条 `await` 一次的创建链。
- **查重按长度上界剪枝，按库身份缓存**：`dupes.ts` 的 `canReachTitleRatio` 用
  `2·min/(min+max)` 这个 LCS 比值的严格上界先挡掉不可能到 0.9 的标题对，
  答案逐值不变；`lib/duplicateScan.ts` 只在真正点「查重」时算一次并按 `docs`
  数组身份复用，别改成 `Toolbar` 渲染期的 `useMemo`（没打开菜单也要白算）。
- **`PdfViewer` 用 `memo` 包住，但前提是 App 侧的回调稳定**：`readerLocalPdf`、
  `readerOpenDoc`、`openPaper`、`activatePaper` 都是 `useCallback`，依赖是库与
  文件夹而不是按键状态。少一个稳定回调，`memo` 就退化成一次全量重建。
  连续滚动另把标注与查找命中按页建成两个 `Map`，避免每页各扫一遍全量数组。
- **一次 pull 的三个独立分页 GET 并发**：`library.ts` 里 folders / trash /
  documents 一起发，status 相位仍按原顺序推；`Mendeley.refresh()` 已有
  `refreshPromise` 去重，并发 401 不会重复刷新。`fileDocumentIds()` 依赖
  `changed.length` 的短路优化，不要并进这一批。导出的两次本地读同样并发。
- **主进程里库级别的文件批处理一律用有界池并让出事件循环**：`ipc/system.ts` 的
  `export:pdfPlan`（8 lanes 的 `fsp.stat`）、`export:leave`（4 lanes 写文本、
  `LEAVE_COPY_LANES=4` 批次复制，每份 `Promise.all` 后按输入顺序汇总）、
  `dialog:openFiles`（3 lanes 读字节或文本）都走 `parallelInOrder` 或等价的
  有界保序批次，不再让几千次 `statSync` / `readFileSync` / `copyFileSync`
  把主进程钉死在一个同步 for 里，也不让整库导出逐份等磁盘往返。`COPYFILE_EXCL`
  让并发下的同名后缀竞争仍是原子的；`done` / `bytes` / `failed` 只在批次汇总里
  推进，进度条与回执描述的始终是计划的同一个前缀。复制循环每 16 份
  `await setImmediate`，这一步
  不能省：一串已 resolve 的 Promise 同样会饿死事件循环，进度发不出去、窗口
  控制与 `export:leaveCancel` 也递不进来。停止只置标志，已落盘的 PDF 保留，
  回执多一个 `cancelled`；`useExport` 把 `pdf` 相位写成 `leaveRun` 状态，App
  用带「停止」的 `.batch-bar` 呈现，`tests/main-ipc-system.test.ts` 锁住让位、
  停止与下一轮不受上一轮标志影响。
- **会回答 `{ok:false}` 的动作统一过 `runAcknowledgedAction`**：行菜单的复制 /
  显示 / 外部打开、引文复制、更新安装与稍后安装、阅读器里的外链、更新卡片的
  重启与更新日志都走这一道门，原文只进 console。`TitleBar` 的窗口控制没有
  可给读者的补救动作，用 `windowCommand` 把 rejection 收进 console。演示模式
  不注册 `clipboard:write`，裸 `void copyText` 在那里必然是 unhandled rejection。
- **模态框的 veil 打开后 300ms 才接受关闭**：`hooks/useVeilArm.ts` 挡住「打开它的
  那一次手势的下一按落在新挂载的 veil 上」，三个对话框共用； veil 只对自己
  `e.target === e.currentTarget` 的按压生效，内部控件不受影响。
- **确认框的整句 key 规则也适用于 hook**：`usePdfAnnotations` 的删除问题改成
  字典 key + `vars`，笔记正文不再插进句子；`ConfirmRequest.vars` 的接线没变。
- **连续滚动只给窗口内的页挂 canvas**：`.pg-wrap` 仍然每页一个，它们是滚动高度
  与 IntersectionObserver 的度量对象，冒烟也按它数页；`pageWindowFor` 由观察器的
  `visible` 集合加减 `PAGE_WINDOW_CUSHION=3` 页算出 `pageWindow`，只有这一段挂
  canvas、文本层与覆盖层。未画的 canvas 同样占 300×150 的位图内存，所以长论文省下
  的是几十 MB 与上千 DOM 节点。窗口变化时 `useContinuousPages` 删掉离场页的
  `painted` 记录、重画可见页；`paintPage` 画完再核对 canvas 仍是原来那个，防止
  离场竞态留下「以为画过」的黑页。缩放后由 `pagesNearViewport` 重算窗口，不能只靠
  观察器，因为缩放会改所有页高。冒烟的 `continuous lays out every page` 认
  `.pg-wrap` 数，`continuous paints …` 认 `canvas.width>0` 的张数，两者不能混。
- **开档拿页尺寸是分批而不是逐页**：`sizeOfBatch` 每 16 页一次 `Promise.all` 加一次
  `setSizes`，`measuredRef` 防止 React 提交落后于下一批造成重复测量；单页路径
  `sizeOf` 仍保留给 fit / 标注 / 跳转。逐页 `await sizeOf(n)` 会让长论文开档时渲染
  几百次整个阅读器。
- **云端请求都有具名寿命**：`CLOUD_REQUEST_TIMEOUT_MS`（30 秒）用于目录、token 与
  元数据，`CLOUD_DOWNLOAD_TIMEOUT_MS`（5 分钟）用于签名下载与整份 PDF 上传；
  `send()` 给每次尝试（含 401 后的重试）新建 `AbortSignal.timeout`，签名 URL 那次
  自带时钟。`actionFailure.ts` 把 timeout / aborted 归到 network，超时因此得到
  「检查网络」而不是「稍后重试」的文案。改网络层时别把裸 `fetch` 留在 `send` 外面。
- **冒烟等状态行认类不认中文**：`smoke.ts` 找 `.status-line.sync`，轮询上限由
  `SYNC_DONE_VISIBLE_MS * 2 / SYNC_LINE_POLL_MS` 推出；英文 config 下不再空转，
  状态行寿命也只有一个来源。结果卡片的字段标签是界面词不是文献数据，
  `matchDoc` 接 translator，缓存依赖带 `t`，中文逐字不变；缺的 `出处` / `关键词`
  英文词条已补进字典。

- **索引的 checkpoint 写盘走 `shared/jsonWriteQueue.ts` 的 `queueJsonWrite`**：
  `atomicWriteJson` 是同步写死 `<file>.tmp` 再 rename，两处异步写叠在一起会互相
  截断同一个临时文件；按目标文件串成一条队列后，`fsp.writeFile` / `fsp.rename`
  走 libuv，主进程不再为大表整段阻塞。`JSON.stringify` 在队列头做，所以每次写的
  都是当时的新表；失败的写返回的 promise 会 reject 给调用方，但队列尾吞掉异常，
  一次满盘不会把后续写全部卡死。`tests/json-write-queue.test.ts` 用 12 个并发写
  与一个循环引用实测顺序、临时文件清理和队列不中毒。
- **参考文献索引与全文增量都是文档级有界并发**：`refsindex.buildRefsIndex` 用
  `parallelInOrder(list, BUILD_LANES=3)`，`fsp.stat` 代替 `fs.statSync`，每篇只写
  `c.entries[d.id]`；`skipped` 由池按输入顺序交回，所以面板里的失败行仍按库顺序读。
  `fulltext.ftAdd` 用 `lanes()` 分批 `Promise.all` 抽取、按队列顺序 `appendEntry`，
  偏移表保持单调，批次间 `setImmediate` 让出事件循环。两者都别改回逐篇 `await`：
  新导入的一批 PDF 会被前面每一篇拖住，正是增量索引要消掉的那段等待。
  `refsindex.candidatesAsync()` 用 8 条 `fsp.stat` 通道给出同一份候选表，
  `candidatesInFlight` 按快照身份让同一次状态轮询与开跑的 build 共用一趟扫描；
  `refsStatusAsync()` 把缓存读与候选表并发起来，`refs:status` 只走这条异步门。
  同步 `refsStatus()` / `candidates()` 仅留给索引单测，别接回 IPC：冷盘上
  逐篇 `existsSync` 能让主进程哑掉数秒。
- **一个坏面板不能带走整个窗口**：`src/components/PaneBoundary.tsx` 按 pane 包住
  主视图、阅读器全屏视图、右侧栏和设置页；`scope` 变了就自动清掉 failed 状态，
  换文献或换 tab 本身就是一次重试。恢复卡只说「这一栏没能显示」加两个真命令
  （重新打开这一栏 / 重新载入窗口），原始异常只在 `componentDidCatch` 进 console。
  App 另装 `unhandledrejection` 监听，把漏网的拒绝变成一条可关闭的共享横幅并在
  卸载时移除监听。新词都进 i18n 词典，`tests/pane-recovery.test.ts` 兼查状态机、
  接线、英文文案与 `.pane-error` 的 8px / 26px 基线。

- **批量云操作与本地表写入都有上界**：`src/lib/batch.ts` 的 `runBatch` 走
  `parallelInOrder(items, BATCH_LANES=3)`，失败项仍按输入顺序交回（调用点拿它重试），
  进度由**完成数**驱动、最多 `BATCH_PROGRESS_STEPS` 步且最后一步是总数；别改回逐条
  `await run(items[i])`，也不要用裸 `Promise.all`。`annotations:syncAtStart` 的每次上传
  仍在循环里重新读表确认标注没被删，但成功结果收进 `pushedNow`，一篇文献只用
  `markPushedMany(loadAnnotations(), pushedNow)` 整表写一次；三个 worker 各自的那次
  读与写仍在同一同步块内，所以不会互相覆盖。
- **IPC 与后台批次里不留同步建目录/查文件**：`pdf:download` 与 `doc:importPdf` 用
  `await fsp.mkdir`，`fulltext.ts` 两处建索引批次的文件检查用一次
  `Promise.all(batch.map(fsp.stat))`，结果仍按队列顺序决定 `todo` 与 `skipped`，
  偏移表保持单调。`AddByIdView` 的两个循环是**故意串行**的：目录服务对突发限流，
  别为了「看起来并发更快」把 `parallelInOrder` 套上去；那里靠进度条与「停止」兜底。
- **按下按钮失败要出声，界面不能比云端乐观**：`useFullText(active, onError)` 的
  build / cancel / clear 三处 catch 都把错误交给 App 的 `reportIndexFailure`，
  索引状态仍由进度订阅决定、原文只进 console；`revertFields` 只把云端真正接受的
  字段写回本地，失败另给一条可操作文案。详情面板的 `formOwner` 记着表单上次由哪份
  `doc` 生成，同一 id 的行被星标、保存或重挂 PDF 换掉时：没有本地编辑就刷新表单，
  有编辑就保留输入并推进基线，避免按钮与输入框各说各话。
- **冷启动的偏移表由每个入口自己预热**：`ft:status` / `ft:search` 早有
  `loadMetaAsync`，`ft:build` / `ft:cancel` / `ft:clear` 现在也先
  `await warmFullTextMeta()` 再进同步的 `ftStatus`。别把这三个 handler 改回同步：
  冷启动后第一次按「建索引」会在 IPC handler 里同步解析数 MB 偏移表。
- `annotations:syncAtStart` 篇内上传复用 `parallelInOrder(..., PUSH_CONCURRENCY)`，
  输入顺序即 `pushedNow` 的顺序；上传前的 `findAnnotation` 仍是紧挨着云请求的那次
  新读，末尾那次读与写仍在同一同步块内，否则外层三篇文献会互相覆盖刚记下的 id。
- **长批次与永不答复的 IPC 都有出口**：`src/lib/stoppableBatch.ts` 的
  `runStoppableBatch` 在 worker 取下一个 index 前问 `shouldStop`，交回连续前缀
  `answers` 与 `attempted`，未开跑的尾部由调用方原样留在选中列表里；`ImportView`
  的「停止」和「关闭」都置 `stopRef`，`aliveRef` 只挡本地 setState，云端真正落下的
  条目仍要 `onImported`。`src/lib/ipcTimeout.ts` 给 `refsStatus()` 三处读取
  `IPC_STATUS_TIMEOUT_MS` 的天花板；超时走既有的 `refs-error` 横幅与「重试」，
  `RefsView` 不再教人「关掉面板再打开」。
- **全文检索失败不是「没找到」**：`createLatestSearch` 的 `onFailure` 只在当前代次
  报告，`useFullText` 存 `ftError` 并给 `retrySearch`，`FullTextView` 用
  `.refs-error` 横幅 + `!groups.length && failureText` 分支挡掉「重建索引 / 打开设置」
  这两条会毁掉有效索引的建议。
- **批量改名先定名再并发**：`shared/renameClaims.ts` 的 `claimRenameTargets` 在任何 IO
  之前把目标名按 `path.normalize` + 小写归一，拒绝「已被前面的行认领」与「还是另一篇
  当前文件名」两种目标。旧串行循环靠 `stat(to)` 紧挨 `rename` 保证不覆盖，答案还依赖
  行顺序（A→B、B→C 时谁先跑不一样）；现在 `pdf:rename` 的 apply 用
  `parallelInOrder(..., RENAME_APPLY_LANES)` 4 通道保序落盘，`renamed` / `skipped` /
  `touched` 都在汇总阶段由保序结果算，跟磁盘时序无关。`RENAME_YIELD_EVERY` 的让出
  改按尝试数而不是成功数，否则大部分目标重名时整批不让出事件循环。
- **手动同步标注也走有界并发**：`usePdfAnnotations.syncCloud` 以前在 `enqueueWrite`
  持锁期间逐条 `await pushAnnotations`，二十条高亮就是二十次端到端往返。现在用
  `parallelInOrder(..., SYNC_PUSH_LANES=3)`，失败项在 worker 里吸收（留作本地高亮
  下次再试），按输入顺序把 `remoteId` / `pos` 贴回；持锁语义、`const saved` 与结果句
  不变。进度按 `SYNC_PROGRESS_STEPS=10` 分档报「已处理 {done}/{total} 条」，避免每条
  高亮都重渲染一次阅读器。
- **正文语料的写链也离主线程**：`fulltext.dat` 的打开、写入、截断、关闭全走
  `fsp.FileHandle`，`appendEntry` 改 async 由 `ftBuild` / `ftAdd` 按批次顺序 await；
  偏移表与字节锚点仍在同一处一起推进，所以中断后截断与二分查找的规则不变。
  `ftClear()` 是同步命令、仍保留一次同步清空，不要顺手改成 fire-and-forget。
- **挂起的路径各有自己的时钟**：`updater` 的 `checkForUpdates` 与 `downloadUpdate`
  用 `raceWithTimeout` 限 30 秒 / 5 分钟，否则 `activeCheck` 会永久占用单一槽位；
  `mendeley://pdf` 的 `net.fetch` 带 `AbortSignal.timeout` 且把拒绝转成 504；
  授权窗口有 `AUTH_TIMEOUT_MS` 第四条出路，`AUTH_TIMEOUT_MESSAGE` 在
  `shared/types.ts` 里由主进程和引导卡共用，引导卡给专属文案而不是通用失败句。
  `IpcTimeoutError` 的消息里那个 ASCII `timeout` 是分类依据，删掉会让超时从
  「检查连接」退化成「请稍后重试」。
- **左栏也进窗口化**：`FolderTree` 的文件夹行与保存的搜索各开一个 40 项窗口，
  结尾是 `.ft-more-pager` 里的真按钮；`rovingId` 与 F2 改名请求只认 `shownRows`，
  否则焦点停靠点或输入框会指向没画出来的行。`.folders .ft-more-pager` 用
  8px 节奏与 26px 热区，别套宽面板的 padding。
- **界面 chrome 复用同一套节奏**：`AddByIdView` 的计数、查询行与提示收进
  `.pane-head-stat` / `.cand-actions` / `.cand-hint` / `.cand-dup`，8px 间距、
  `var(--fs-sm)` 与窄栏换行；`.empty` 的紧凑变体仍靠内联 padding 作为
  `.empty:not([style])` 的显式退出，别改成 class。设置菜单里的授权文件入口不再写
  `token` / `get-token` 这类脚本黑话，冒烟的中文菜单判据随之更新。两处紧凑
  `.empty` 的内联 padding 统一成 `0.4rem 0.6rem`；`.menu-note` 与 `.menu-item`
  同用 `5px 10px`；`.trash-doc-title` 与 `.badge` 分别用 `overflow-wrap` /
  `max-width` + `title` 兜住不可断的读者数据；列头静态 chrome 从 TSX 内联搬进
  `table.css` 的 `.col-head` / `.col-head > div` / `.col-head-label`，只剩列宽模板与
  排序列的三个动态值留在 JSX。
- **一次按键只关一层，指针动作都有键盘替身**：`PdfViewer` 的引文热区、引文卡片与
  可收起的 `.pdf-msg` 三处 Escape 都 `preventDefault()` + `stopPropagation()`，
  否则 React 事件继续冒泡到 window 的 Esc 监听，关一张卡片会把整个阅读视图也退出。
  预览标签除双击外多一个 `.paper-tab-pin` 真按钮（26px 热区、`固定这个标签`
  具名标签）；`App.sortedFolders` 与 `DetailsPanel.folderChoices` 让文件夹排序不再
  跟着搜索框 / 元数据输入的每次击键重跑。`BatchEdit.run` 只在成功时 `onClose()`，
  失败留 `.be-error` 的 `role="alert"` 横幅、分类文案、撤销提示与就地重试，
  原文只进 console；`tests/citation-tabs-and-batch-surfaces.test.ts` 钉住接线。

- **同一轮的库编辑合批落盘**：`store.ts` 的 `queueLibraryWrite` 把同一轮里排队的
  `mutate` 收进 `pendingEdits`，在**第一次调用时**就占好写链的位置，链头只做一次
  `libraryForWrite()` + 一次 `atomicWriteLibraryAsync()`。每个 mutator 拿到自己的浅
  快照，抛错只 reject 自己那个 promise；快照或写盘失败则整批 reject，且这个 job
  永远不能抛出，否则 `libraryWrites` 吞掉拒绝会让一批 IPC 永久等待。
  `enqueueLibraryWrite(job, openNewBatch)` 在别人入链时关闭当前批次，否则排在 pull
  之后的编辑会被并到 pull 之前、被 pull 覆盖。`saveLibraryFromSync` 不参与合批，
  它要在链头交回真正写入的答案。
- **三张主列表是 `memo` 组件且 props 稳定**：`FolderTree` / `DocTable` /
  `SearchResults` 用 `export default memo(function …)`，App 侧 `applySearch` /
  `deleteSearch` / `sortBy` / `moveCol` / `changeCols` / `onRowSelect` /
  `clearSelection` / `openRowMenu` / `toggleStar` 与文件夹树的五个回调都是
  `useCallback`。  `folderBatch` 故意仍是普通函数，拖放用 `folderBatchRef`
  读最新值，别为了让一个 prop 稳定去改动批次门禁的形状。
  `AddByIdView` 的勾选判断同理：`pickedSet = useMemo(() => new Set(picked), [picked])`，
  两千条候选行里不要每行都做一次 `picked.includes(k)` 的线性扫描。
- **两份 PDF 字节写入离主线程**：`shared/uniquePdfPath.ts` 的
  `writeUniquePdfAsync` 用 `fsp.writeFile(..., { flag: 'wx' })` 保住原子认领，
  `doc:importPdf` 与 `pdf:download` 两处 async handler 都 await 它；同步
  `writeUniquePdf` 只留给单测与冒烟的并发认领实测。冒烟里
  `writeUniquePdf(dir, wanted, buf)` 的接线判据已换成 `await writeUniquePdfAsync(...)`。
- **对外元数据查询一律 https**：`lookup.ts` 的两条 arXiv Atom 查询用
  `https://export.arxiv.org`，Atom 返回的 `<id>` 仍可能是 http 形式，正则必须认
  `https?://arxiv.org/abs/`。明文出口被代理拦下时，`catch` 里的「查无结果」
  会变成误导；`config:set` 也直接交回刚写入的 `next`，不再第三次同步读盘。
- **带标注的开档按批测量页尺寸**：`PdfViewer` 收集标注页后用
  `SIZE_MEASURE_BATCH` 分批 `sizeOfBatch`，和连续列共用一次 `setSizes` 的规则；
  `dead` 仍在批间挡住换文档前的迟到任务，逐页 `await sizeOf(n)` 不应回来。
- **后台追加也要走异步偏移表门**：`ftAdd` 的三个生产调用点都传全库 ids，
  所以 `ids.includes(d.id)` 是 O(N²) 字符串比较，`pending.some` 又是一层 O(k²)；
  现在 `wanted` / `queuedIds` 两个 `Set` 一次建好。更要紧的是 `ftops.indexAddedMany`
  在导入或模板改名后从后台直接调 `ftAdd`，前面没有 `warmFullTextMeta()`：
  `ftAdd` 自己先 `await loadMetaAsync()` 再取 `loadMeta()`，否则冷启动第一次导入
  会在主进程主线程同步 parse 数 MB 偏移表，窗口在刚按下导入后立刻失去响应。
  `tests/fulltext-progress.test.ts` 用 `readFileSync` / `fsp.readFile` 实测这条路径。
- **导入预览与保存搜索徽标不重复走全库**：`src/lib/importDuplicateIndex.ts` 把
  DOI 与折好的标题各建一次 `Set`，`ImportView` 用 `useMemo` 持有索引，逐条只问
  `isDuplicateIn`；旧写法在 `useState` 的惰性初始器里对每条没有 DOI 的 entry 把
  全库标题重新归一化一遍。`src/lib/import.ts` 只重导出 `isDuplicate`，规则本身
  留在无 DOM 的模块里，两个 tsconfig 都能读。`src/lib/savedCounts.ts` 反过来
  遍历：规则按保存搜索准备一次，docs 走一趟、内层累加计数，去掉 S 份
  `docs.filter` 中间数组；答案仍是每个 id 一条、含 0 的 Map。
- **App 的 id → 行是一张 Map**：`docsById` 取代 `menuTargets` / `readerOpenDoc` /
  菜单标题里的 `docs.find`。菜单打开时 App 每次重渲染原本要做四次全库线性扫描，
  菜单标题现在在 render 开头用 `menuHead` 算一次；冒烟与
  `failure-visibility-and-guard-cost.test.ts` 的 `readerOpenDoc` deps 判据认
  `[docsById, openPaper]`。
- **两处测量循环要接 `catch`**：`useContinuousPages` 与 `PdfViewer` 的匿名
  `sizeOfBatch` 循环都是 `void (async () => {})().catch(...)`，`await` 后再查一次
  `dead`；只看批前标志会留下卸载后在途的批次，reject 则只落到全局兜底横幅。
  批量导入与批量下载里被折叠成「失败 N 条」的 per-item `catch` 现在把原始原因
  写进 console，界面文案不变。
- **标注表只有一个赢家**：`annotations:save` 走 `store.saveAnnotationsAsync()`
  → `shared/jsonWriteQueue.ts` 的 `queueJsonTransform`（写守卫也在链头异步读，
  不再为每条新高亮在主线程同步读几兆字节）；启动批注同步的两处写与渲染端
  共用同一条按目标文件串行化的链，改走 `store.queueAnnotationsTransform(mutator)`。
  变换在**链头**用 `readTableJsonAsync()` 读新表、跑 `assertAnnotationRaw()` 守卫、
  把行副本交给 `mutator`，只写它交回的答案，落盘后失效 `annCache`。
  旧形状里启动同步用同步 `atomicWriteJson()` 的 `.tmp`、渲染端用 `.queue.tmp`，
  两次原子 rename 谁后落谁赢，早先拍下的快照会抹掉对方刚加的行；现在入链顺序
  即落盘顺序，且这几兆字节的 stringify / write / rename 全在 libuv。
  handler 必须 `await` 写盘再回 `{ok:true}`。同步 `saveAnnotations()` 只留给
  `store-utf8-bom.test.ts` 的同步抛错断言，没有生产调用方。
- **笔记与阅读位置的读—改—写在链头**：`shared/jsonWriteQueue.ts` 多一个
  `queueJsonTransform(file, transform)`，与 `queueJsonWrite` 共用 `enqueue()`；
  `transform` 在轮到它时才跑，`makeValue()` 在链头求值。`store.setNoteAsync()` /
  `setReadingAsync()` 经 `readTableJsonAsync()`（`fsp.readFile` + fatal UTF-8 解码 +
  悬空链接判据，与同步版同规则）在链头读新表，`setReadingAsync` 还在同一份 raw 上
  跑 `assertReadingRaw()`。同步 `setNote()` / `saveReading()` 留给
  `store-utf8-bom.test.ts` 的同步抛错断言。两篇文献可同时按失焦顺序写，捕获快照
  再 await 会让最后一次 rename 抹掉另一篇的笔记；handler 必须 `await` 这两个门。
- **标注面板的两层窗口**：`NotesView` 的 40 项窗口只限制组数，一篇读到底的 PDF 仍
  能一次画几百个 `notes-row`。现在组内也按 `RESULT_PAGE_SIZE` 截断，给一条
  `.ft-more` 的 `aria-expanded` 真按钮展开 / 收起，`expandedRows` 按外层 `pagingKey`
  复位；`tests/reader-write-surfaces.test.ts` 钉住两层接线。
- **参考文献扫描的键序按代次缓存**：`sortedDocIds(c)` 缓存
  `Object.keys(c.entries).sort()`，两次扫描共用一份；`adoptCache()` 与 build 里
  三处条目增删都递增 `entriesVersion`，保证建索引期间新增/剪掉的条目立刻对
  搜索可见。条目内容仍每次从 `c.entries` 读，缓存的只是键的顺序。键序另跟
  `entrySetVersion`（`shared/refsIndexVersion.ts` 的 `bumpForEntrySet`，只在键
  集合变化时自增），所以替换已有 id 的值不再让几千个 key 重排；`countIndexed()`
  按 `entriesVersion` 用 `cachedCount()` 缓存计数，值变了才算一遍。
  `refs:status` 轮询与建索引并发时不再各自过滤全表。
- **保存搜索的近义词门控只走一趟语料**：`savedCounts.ts` 用一组 `pending`
  查询在 `haystack` 上走一次，得到和 `allowNearFor` 逐条调用完全相同的
  `allowNear` 布尔值；`corpusWords` / `compactFoldedHay` 由 `savedSearch.ts`
  透传给 `queryMatches`，让全库无词的保存搜索不必逐篇切词。这两项都不改变
  答案，`tests/import-index-and-failure-surfaces.test.ts` 与旧逐条扫描逐值对照。
- **两份小表的读门**：`store.ts` 的 `dir()` 记住第一次算出的 `userData/library`，
  不再每次读表都 `mkdirSync`；`loadConfig()` 按 `fileStamp()` 的纳秒戳缓存解析结果，
  命中只回一份浅拷贝，手改、原子 rename 与首次运行（`stamp === null`）都会失效。
  `libraryPdfGuard()` 仍按库快照身份 + pdfDir + TTL 失效，**不要**改成只看 TTL 先返回：
  库里刚登记的 PDF 必须立刻通过守卫，`tests/main-ipc-system.test.ts` 有整组行为用例钉住。
  `annotations:syncAtStart` 每篇只读 `readAnnotationRows()` 的缓存行，不再克隆整表。
- **参考文献建索引的页级并发**：`refsindex.ts` 的末 20 页交给
  `parallelInOrder(..., EXTRACT_PAGE_LANES=4)`，worker 内仍做 `shouldStop()` 与
  `p.cleanup?.()`，保序结果回来后再找 References 头并拼行。`BUILD_LANES` 管的是文献，
  这一层管的是页，两者叠加但各自有界；`tests/refs-index.test.ts` 实测并发上界与页序。
- **浮层定位不跟着每个滚动事件重渲染**：`popspot.ts` 用 `cardSpot.ts` 的 `sameSpot()`
  比坐标（新对象恒不相等会骗过 `Object.is`），并把 resize / capture scroll 合并到
  每帧一次 `requestAnimationFrame`；首次测量仍在 `useLayoutEffect` 里同步做，
  卸载 `cancelAnimationFrame`。改这块时别把首次 `place()` 也挪进帧回调，
  冒烟会看到卡片落在 CSS 静态位置。
- **恢复一篇文献不再枚举整个 PDF 目录**：`trash:restore` 先用
  `loadLibrarySnapshot()?.docs.find()` 看现有行与云端回执是否已带 `localPdf`，
  只有确实要按标题找文件时才 `await readPdfNames()`。写队列头仍用自己的新鲜
  快照决定最终行，短路只可能让 `names` 为空，匹配把它当作「没找到」而非错误答案。
  `tests/trash-restore.test.ts` 断言已有 localPdf 时 `attachCalls` 为空。
- **config:set 保持同步写，不进异步写队列**：`config.json` 只有几百字节，
  `loadConfig()` 已有纳秒戳缓存，收益是几次微秒级 syscall；而同步恢复
 （`saveConfig()` 在同步 pull、目录选择、窗口 chrome 与 smoke 收尾）无法
  await 同一条链，改成异步会开出「异步 rename 覆盖同步写」的丢更新窗口。
- **token 刷新落盘在 libuv**：`Mendeley.save()` 改 `await fsp.writeFile`，
  `doRefresh()` await 它；写失败不再静默，给一条具名 console 行，进程内 token 照旧有效。
- **渲染端三条读门都不在主线程解析整表**：`annotations:load` / `notes:load` /
  `reading:load` 分别 `await` `readAnnotationRowsAsync()` / `loadNotesAsync()` /
  `loadReadingAsync()`。`annotationRowsAsync()` 用 `fileStampAsync()` 查同一份
  `annCache`（含 `byId`），同步版 `annotationRows()` 与它共用
  `annotationRowsFromRaw()` 和 `rememberAnnotationRows()`，信任规则只有一份：
  每次写盘都会让缓存失效，所以标注刷新紧跟一次高亮落盘时，这一改才真正省掉
  几 MB 的同步 `readFileSync` + `JSON.parse`。笔记与阅读位置**仍然每次读盘**，
  只是读在 libuv；不要在这里加进程内快照。启动标注同步保留同步读门
  （它的读刻意与网络 await 成对），但 `mine` 与 `candidates` 合成一趟
  `for (const a of current)`，不再两次全表 `filter`。
  `tests/async-read-doors-and-last-column.test.ts` 逐值对照两条门。
- **打开的右键菜单不在每次渲染里扫六遍多选集**：`src/lib/rowMenuFacts.ts` 的
  `rowMenuFacts(list, folderId, doiOf)` 一趟 `for` 同时给出 `starred` / `unread` /
  `dois`（按输入序）/ `inFolder` / `localPdf`，`doiOf` 注入便于单测数与计数。
  App 把 `menuList` 按 `[menu, multi.length, multiSet, docsById, selectedDocs]`
  记忆、把 facts 按 `[menuList, currentFolder?.id]` 记忆，`menuHead` 复用同一份
  `menuList`；`rowMenuItems()` 不再接 id 参数。旧规则逐值对照在
  `tests/row-menu-facts-and-lifecycle.test.ts`，别把 `every` / `some` / `map`
  写回去，Ctrl+A 后一次 flash 或状态推送就会扫几千行。
- **四处启动期 promise 有 `dead` 门**：`PdfViewer` 的连续阅读偏好、`useConfig`
  的整份水合（含 `configHydrated` 闸门）、`useLibrary` 的 appVersion / hasToken、
  `TitleBar` 的 windowMaximized，都在 effect cleanup 里 `dead = true`，await 之后
  复查再写 state 或上报失败。读者是唯一会真卸载的 `memo` 组件，这四个是最后
  一批「订阅清理了、初始值 promise 没清理」的地方。

- **启动读盘与全文状态读各有唯一天花板**：`useLibrary` 的
  `createLocalLibraryReader` 读门是 `raceWithTimeout(loadLibrary(), IPC_STATUS_TIMEOUT_MS)`；
  超时由 `offline.ts` 原有 catch 变成 `failed` 相位，而 `libraryStartView` 的
  `loading` 相位是刻意不给「重新读取本地库」按钮的，所以没有天花板等于冷启动
  永久停在「正在读取…」。全文状态侧 App 只有一个 `readFtStatus()`（同一天花板 +
  具名可见错误），`onScope` / 空态一键搜正文 / 改页数 / 面板头重试四处共用；
  Toolbar 的切换按钮另带 `statusPending` 与 `toggleGeneration`，迟到答案不写进
  已经离开的视图。`FullTextView` 在 `status === null` 时禁用「重建 / 清空」，
  给「重试读取状态」，空态不再谎称「还没有索引。」。
- **启动静默拉库把刚写的行直接交出去**：`onStartupPull?: (docs?: Doc[]) => void`，
  `startupPullCallback.current?.(r.docs)` → `fetchMissingPdfsAfterSync(true, docs)`，
  与手动同步的 `r.docs` 对称。旧形状只为算一次 `needsPdf` 又跨 IPC 克隆整份
  `library.json`；`syncedDocs` 为空时仍保留 `library:load` 兜底。
- **迟到答案不回写已变的上下文**：`openImportFiles` 在 await 前
  `viewRef.current.read()`、导入预览前 `still(from)`，几分钟的 PDF 导入结束后
  不再把人从阅读器或回收站拽回导入预览。App 的 `annGeneration` 让语言切换前
  发出的 `annotations:load` 与已清掉 timer 的合批读作废；`useFullText` 三条
  索引命令与 `usePdfAnnotations` 的写队列答案都带 `alive`，写盘本身照常完成。
- **一次粘贴超限是分批，不是拒绝**：`src/lib/queryBatches.ts` 的
  `splitQueryBatch` 把前 `MAX_QUERIES` 条交给查询循环，其余回填输入框并显示
  「还剩 {n} 条没查」。上限仍是目录限流与结果窗口的取舍，改这块别把它换成
  无界循环或把 `found` / `picked` 的 `qi:ci` 位置规则一起改掉。

- **`useSyncExternalStore` 的快照身份就是一条渲染期依赖**：`src/lib/documentNotes.ts`
  的 `sameNotes()` 让 `fetchSaved` 只在键或值真的变了才替换 `saved` 并 `notify()`；
  读失败与 `loading → ready` 仍然要通知。窗口每次聚焦都走 `reload()`，旧实现
  无条件造新对象，一次 Alt-Tab 就作废 `haystack` / `foldedHay` / `corpusWords` /
  `compactFoldedHay` 与整库搜索，磁盘一个字没变却重算几千行。
- **安静启动的诊断样本也要封顶**：`annotations:syncAtStart` 的 `skipped[]` 由
  `MAX_MARKS_SKIPPED=30` 截断，另回 `skippedTotal` 给
  `summarizeAnnotationSkips(skipped, total)` 报真实条数。离线启动时每篇有标注的
  文献都会失败并带一条原始异常串，整份数组跨 IPC 而渲染端只取条数与前三主体，
  与 `fulltext.ts` / `refsindex.ts` 的同型上限对齐。
- **取消与切换都要能作废在途答案**：`cancelLeave` 套
  `EXPORT_LEAVE_CANCEL_TIMEOUT_MS` 且用 `finally` 复位「正在停止…」；
  `useConfig` 的一次性 `getSystemTheme()` 与 `onSystemTheme` 订阅都带 `dead` 门；
  `PdfViewer.goTo` 用 `currentDocId` + `pdfRef` 两次 await 后复查；
  `useContinuousPages` 的 `forgetPaints()` 递增 `gen`，`repaintVisible` 的两个
  `.then` 回调都查 `alive` 与代次（取消 render task 是 resolve，不是 reject）。
  `RowMenu` 把 inline `onClose` 存进 ref，四个 capture 监听不再随父组件每次
  渲染拆装；卸载时 `confirmQueue.current.clear()` 拒绝 13 条悬挂的 `await askConfirm`。
- **按住 `busy` 的每次 invoke 都要有天花板**：`MANUAL_SYNC_TIMEOUT_MS`（手动同步）
  与 `IPC_CLOUD_ACTION_TIMEOUT_MS`（开回收站、补元数据、PATCH 字段、按标识符查询
  与创建）在 `timing.ts` 里各自是一条具名决定；`useLibrary.sync` 超时后把
  `IpcTimeoutError` 归一成既有 `{ error }` 形状，仍走失败横幅与「重试同步」。
  纯本地通道（停止索引、打开全部标注）用 `IPC_STATUS_TIMEOUT_MS` 加
  `unresponsiveIpcError()`：它不带 `timeout` 标记，分类器因此给「稍后重试」
  而不是误导性的「检查网络」。`openTrash` / `openNotes` / `openImportFiles`
  的 catch 与 skipped 横幅都查 `still(from)`，冒烟里的代次检查计数是 7。
- **失败不能把门留在后面**：`parallelInOrder` 的 `failed` 标志让其余 worker
  不再认领新项，拒答前 `Promise.allSettled(workers)` 等在途的云 POST 落地，
  重试不会叠在旧通道上。`refsindex.buildRefsIndex` 在两次前置 await 失败时
  复位 `building` / `activeCandidates`，否则整轮会话都答「已有一次索引在跑」；
  `saveAnnotationsAsync` 写前用 `assertAnnotationRaw(list)` 校验新表，避免
  一次畸形载荷把 `annotations.json` 永久锁死；`window.status()` 包 send，
  关窗时的进度推送不再把 pull 变成原始 Node 错误。
- **整条分页云请求也要有天花板**：`shared/paged.ts` 的
  `PAGED_COLLECT_TIMEOUT_MS` 与 `MANUAL_SYNC_TIMEOUT_MS` 相等，四个
  `collectPaged` 端点与 `shared/filePages.ts` 共用。每页各自有
  `AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)`，但两百页 × 30 秒是
  一百分钟：每一页都「成功」时渲染层先放弃，主进程却在之后拿一段目录前缀
  去做三方对账。现在查询前后各问一次注入的时钟，超出预算抛
  `PagedCollectTimeoutError`（带 ASCII `timeout` 标记，分类器给「检查连接」），
  绝不回一份看起来完整的前缀；`Infinity` 是纯规则与自检的显式豁免。
  只有 `null`、`undefined` 和空数组表示空页。分页器先检查数组、行数和行结构，再把未去重的
  有效页交给 `/files` 收集文献 ID；非数组或非对象行抛 `PagedCollectShapeError`，不能当成目录结束。
- **后台到达的卡片不抢焦点**：`src/lib/updatePromptFocus.ts` 的
  `shouldTakePromptFocus` 只在焦点属于 body 或已卸载节点时把焦点交给更新卡片，
  `useUpdatePromptFocus` 在卸载时只把焦点还给仍连接的 anchor；卡片本身
  `tabIndex={-1}` 作为具名落点，不设 `aria-modal`，也不困住 Tab。
- **一次性 gate 也要经得起 StrictMode 的第二次 setup**：`useLibrary` 的
  `startupAlive` 只在 `[]` effect 的 cleanup 里落 false，而 React 18 会
  mount → cleanup → mount 且复用 ref；第二次 setup 不抬回来，静默启动拉库
  的 IPC 答案就会在 await 后的门上被丢掉，`startedSync` 又挡住重跑，标注
  同步与启动 PDF 拉取都不发生。setup 首行抬 `true` 是唯一位置：带 deps 的
  那个 effect 会在拉库在途时重跑，不是卸载。与 `useFullText` /
  `useContinuousPages` 的 `alive` 约定同源。
- **同一条本地通道的每个读门共用一个天花板**：`src/lib/annotationRead.ts`
  的 `readAnnotationTable()` 把 `annotations:load` 套在
  `IPC_STATUS_TIMEOUT_MS` + `unresponsiveIpcError` 上，App 的五处调用点
  （打开全部标注、删除标注前的确认句、确认后的复读、挂载读、写后防抖读）
  全部改走它。原来只有打开全部标注一处有钟：删除标注在通道不应答时
  既不出现确认框也不出现错误行，导出菜单则长期停在旧快照。本地通道不带
  ASCII `timeout` 标记，分类器给「稍后重试」而不是「检查连接」。
- **每敲一个键不该扫两次全库**：`src/lib/selectedDoc.ts` 的
  `resolveSelected()` 复用 App 已有的 `docsById`，`stepIndex()` 复用新
  `filteredIndex`（`useMemo` 的 id → 行号 Map）。`filtered` 随
  `deferredQuery` 每次换身份，旧的 `selected` 因而重跑
  `filtered.find` + `docs.find`，按住方向键又是每次 `findIndex`；
  `filterSortedLibrary` 只重排不复制行，所以 Map 的答案逐值相同。
- **同目录的并发枚举只跑一趟，但绝不缓存答案**：`pdfindex.ts` 的
  `createPdfNameFlights()` 按目录共享**在途** promise，`readPdfNames()`
  走它；一次拉取、回收站列表、恢复、重新挂载与导入预览可能在同一秒内
  各扫一遍几千个 Dirent。刻意不加 TTL / stamp：刚落盘的 PDF 必须对下一次
  读取可见，所以只去重并发、不做失效。`fsp.readdir({ withFileTypes: true })`
  的过滤与 `attachPdfsAsync` 的形状不变。`createPdfNameFlights` 现在是泛型的，
  在途答案带 `shared/pdfNameListing.ts` 的判别联合：`readPdfNames()` 取 `names`
  给容错调用方，`readPdfNamesStrict()` 把「目录没读成」和「目录是空的」分开，
  两者共用同一次 readdir。`pdf:reattach` 只用 strict 版：读不出来就回稳定 ASCII
  `{ error }`，绝不进 `queueLibraryWrite` 清空全库 `localPdf`，App 按当前语言
  给整句说明并保留原有对应关系。选择目录的第三步因此不再是「一次权限抖动
  等于整库失联」。
- **整行 opacity 不能再用来标状态**：`.cand-dup`（仍可勾选的重复候选行）
  与 `.empty .sub`（空态里唯一可操作的句子）都把文字连同徽标一起压暗，
  前者在两套主题只有 1.81–3.89:1，后者在浅色主题是 3.47–3.83:1。
  前者改用 `box-shadow: inset 3px 0 0 var(--accent)` 加「已在库中」徽标
  作第二线索，与 `.trash-row.dup-row` 同型；后者直接去掉 opacity，
  `--fg-dim` 在两套主题、四种底色上都是 4.57–7.71:1。

- **后台链不但要限并发，还要限总长**：`shared/startupMarksBudget.ts` 的
  `createStartupMarksBudget()` 给 `annotations:syncAtStart` 三通道领取文献的
  整段过程一个 `STARTUP_MARKS_DEADLINE_MS`（与 `PAGED_COLLECT_TIMEOUT_MS` 同源）。
  每篇的单个请求都有 `AbortSignal.timeout`，但在慢链路上每篇都刚好成功时，
  两千篇有标注的文献会让后台请求与整表写持续数小时，且没有开关能停。
  超时不取消已在途的单篇，只停止领取；未开始的篇数进 `skippedTotal`，
  `skipped` 只加一条具名样本，答案形状与静默语义不变。
- **不依赖云答复的本地 IO 一律提前起跑并托管答案**：`trash:restore` 的
  `readPdfNames()` 与 `doc:importPdf` 的 `fsp.mkdir()` 现在都在云调用前用
  `settledWork()` 起跑，在旧代码等待的位置 `takeSettled()` 取回。云调用
  失败或提前返回都不会留下未处理拒绝；`refsindex.buildRefsIndex` 的
  `loadCacheAsync()` 与 `candidatesAsync()` 也改成一次 `Promise.all`，
  与 `refsStatusAsync()` 口径一致，省掉冷缓存扫描与多 MB 缓存解析之和。
- **race 超时不能释放真正资源的旗标**：`raceWithTimeout()` 不取消
  `autoUpdater.downloadUpdate()`。`updater.ts` 的 `downloadInFlight` 现在挂在
  原始 `transfer` 的 `settledWork()` 答案上，而不是挂在 race 结果的
  `finally`；否则 300 秒超时后仍活着的传输会与重试、静默周期检查或第二次
  `update-available` 叠出第二份写同一安装包的传输。

- **两张命中面板现在真的能跳过无关渲染**：`FullTextView` / `RefsView` /
  `HitSnippet` 包了 `memo`，但两者原先从 `App` 拿的全是内联箭头，`memo` 一次也
  命中不了。`paneLive`（每个 render 刷新的活对象）加 `paneDelegates`（只建一次的
  十二个固定委托）沿用 `chromeLive` / `chromeDelegates` 的写法：打星、选中、同步
  进度、另一个搜索框的按键不再重建最多 40 张命中卡；重建索引的两段确认文案与
  `readFtStatus` 的有界读逐字留在委托里。
- **chrome 行与对话框也不再能把整棵树带下水**：`PaneBoundary` 增 `compact` 与
  `onRetry`，`paneRecovery.ts` 增 `paneScope()` 与 `CHROME_BOUNDARY_SCOPES`；
  工具栏、状态行 + 更新提示、询问/确认对话框、文件夹树各有一道边界，作用域分别
  是 `toolbar` / `status` / `dialogs:<标题>` / `folders:<数量>`。紧凑恢复卡是一行
  8px 节奏的 `role="alert"` 加「重试」「重新载入窗口」，不是会把文献库挤下去的
  整屏卡片；对话框重试还要 `settle(false)` 并清掉 `ask`，否则挂着的
  `await askConfirm` 永不返回。未失败的边界仍直接返回 children，不添 DOM。
- **多篇撤销是一条有界批次，不是静默的串行链**：`src/lib/rollbackBatch.ts` 收
  `rollbackSummary()` / `rollbackFailedVars()` 与五个整句词典键；批量删除的撤销与
  合并失败的回滚都改走 `restoreDocs()` → `runBatch()`（`BATCH_LANES` 并发、每篇
  有钟、`正在恢复文献 x/y…` 进度）。`readmitDoc()` 抛错交给池计数，单篇的
  `readmit()` 仍给「可到回收站里手动恢复」整句；部分成功用
  `已恢复 {n} 条，{m} 条没成功` 的短提示加留在横幅里的失败名单与首个原因，
  不再让最后一次失败冒充全部结果。
- **整步撤销的钟要覆盖它自己的并发批次**：`UNDO_TIMEOUT_MS`（180 s）包住的是
  弹出后的整个 `run()`，而批量删除的逆操作是 `runBatch` 的 `BATCH_LANES=3`
  条泳道、每篇各有 `BATCH_ITEM_TIMEOUT_MS`；十篇就是四波共 240 s，外层钟先赢
  会提前释放 `createUndoGate` 并报「撤销失败」，随后仍在跑的 `restoreDocs`
  又用成功汇总盖掉那行，读者还能再按一次 Ctrl+Z 叠出第二个回滚。
  `src/lib/undoStep.ts` 的 `undoStepBudget(poolItems, serialItems)` 按波数 +
  一波余量 + 单链路字段恢复算出整步预算，`useUndo.pushUndo()` 在登记时收两个
  **工作量**而不是时长，`App.tsx` 六处登记各自传入逆批次的篇数与合并回滚的
  字段数。  `raceUndoStep()` 第二参兼容原来的注入时钟，第三参才是预算时钟；
  单步撤销仍落在 `UNDO_TIMEOUT_MS` 这个下限上，永远有界。
- **单页阅读器的画布与文字层只能由最新一次绘制写入**：`src/lib/renderGeneration.ts`
  的 `createRenderGeneration()` / `stillRender()` 在 `render()` 第一行就认领代次，
  `getPage`、在途位图、缓存位图写入、`drawTextLayer` 前后与邻居预热各挡一道；
  effect cleanup 再 `invalidate()` 让卸载后的迟到答案全部作废。旧实现只在
  pdf.js 的非缓存分支有 `renderId`，一次快速翻页里旧的缓存分支会把上一页位图
  和上一页可选文字层盖到新页上，取词高亮随之错位。`drawTextLayer` 的第四个
  可选 `still` 参数在 `getTextContent()` 之后复查，连续列不传、仍用自己的代次。
- **工具栏的 `memo` 要覆盖全部回调**：`chromeLive` / `chromeDelegates` 原先只收
  十个委托，另有十五个普通函数（同步、导入 PDF、三种导出、范围、查询、筛选、
  保存/应用/删除视图、回收站、保存搜索、主题两处）每次 render 新建，打字、
  打星、选中与同步进度仍能击穿 `memo`。这十五个一律换成读 `chromeLive.current`
  的固定委托；`<Toolbar>` 属性块内不出现内联箭头的判据不变。纯规则与源码护栏
  在 `tests/render-generation-card-spots-and-selection-surfaces.test.ts`。
- **卡片定位与虚拟列表选择跟随**：`cardSpot.ts` 的 `spotState()` 让引文卡片在
  坐标未变时返回上一个对象，`frameSchedule.ts` 把一次窗口拖动的多次 `resize`
  合成每帧一次读数（`dispose` 还给迟到帧加了 token 门）；`virtualSelection.ts`
  的 `buildSelectionIndex()` / `selectionScrollTarget()` 由 `DocTable` 与
  `SearchResults` 共用，方向键越过虚拟窗口时才会 `scrollToIndex(..., 'auto')`。
  `createSelectionFollower(selectedId)` 另记上一次跟随的 id，且用挂载时的
  选中态播种：结果卡每次打字都会重建 `indexById`，若跟着它滚、或刚挂载就滚到
  旧选中态，新答案的顶部会被换成上一个词里选中的那篇（冒烟的「按年份翻方向」
  读可见 `.res-year`，会连红三条）；只有挂载之后选中态真变了才滚。
  同一份护栏还钉住 `NotesView` 的复制、筛选与行内显示共用
  `shownAnnotationLabel(a, tr)`，以及 `.menu-item` 在小字号下的 26px 命中区。

- **带走整个库的主 invoke 有与工作量相称的钟**：`src/lib/exportBudget.ts` 的
  `exportLeaveBudgetMs(copies)` 按 `LEAVE_COPY_LANES=4` 一波一份
  `EXPORT_LEAVE_WAVE_TIMEOUT_MS`（= 状态读的 8s），下限是 `MANUAL_SYNC_TIMEOUT_MS`、
  上限半小时；主进程 `system.ts` 的 `LEAVE_COPY_LANES` 从这个规则取值，渲染层与
  工作批次不会各自漂移。超时用 `unresponsiveIpcError()`：这是本地通道，不带 ASCII
  `timeout`，分类器给「稍后重试」而不是「检查网络」。`useExport` 另外把三个
  `dialog:saveText` 出口收进 `askSaveText()` 的 `savingRef` / `saving` 单槽，
  原生保存对话框由用户决定时长、不套钟，但连按两次不再开出第二个对话框；
  `MenuButton` 新增 `busy` 把状态送进无障碍树，工具条的五项导出在忙时禁用并
  给出整句原因。选择 PDF 目录的第三步 `pdf:reattach` 补
  `IPC_LOCAL_WRITE_TIMEOUT_MS`。纯规则、假时钟超时分类、词典与接线护栏在
  `tests/export-gates-and-final-visual-surfaces.test.ts`。
- **最后几处随每次 render 重建的大结构**：`rowMenuItems` 从普通函数改
  `useMemo<RowMenuItem[]>`，捕获的动作经 `rowMenuLive` ref 读取（沿用
  `chromeLive` / `paneLive` 形状），依赖只有菜单行、事实、文件夹与语言；
  `activatePaper` 的 `docs.some` 换 `docsByIdRef.current.has`，回调依赖收到 `[]`，
  `openPaper` 及引用它的 pane 委托随之恒稳；`currentFolder` 收进 `useMemo`。
  `FullTextView` / `RefsView` / `NotesView` 不再各建一份 5700 项 `byId` Map，
  改收 `docById={docsById}`；三个面板只问「这条命中属于哪篇」，App 已有一份，
  库一写不必重建四份索引。`tests/list-windowing.test.ts` 与
  `render-generation-card-spots-and-selection-surfaces.test.ts` 的依赖串、
  `row-menu-facts-and-lifecycle.test.ts` 的菜单串同步改写。
- **元素级 opacity 不再压暗交互文本和焦点环**：`panes.css` 的 `.col-moving`
  从 `opacity: 0.55`（深色 3.20:1 / 浅色 2.18:1）改 `--accent-soft` 底色 +
  inset 边；`pdf.css` 的 `.find-hit` / `.find-hit.cur` 把透明度挪进
  `color-mix(... transparent)` 背景，当前命中的 `--accent` 环不再被合成到
  浅色 2.41:1；`.ann-hit:focus-visible` 删 `opacity: 0.5` 并改用实色
  `--focus-ring`，`pdfgeom.ts` 的 `highlightWash()` 把云端色值收进同一条
  纯规则（只认六位 hex，其余回落 `DEFAULT_HIGHLIGHT_COLOR`），消除了行内
  `opacity: 0.32` 把 outline 一起压到 1.8/1.64:1 的问题。
  `.ft-hit` 补 26px 热区与 `box-sizing`，`ImportView` 主按钮补 `aria-busy`。
  两套主题 × 两种底色的旧值复现与实算 AA 都在同一份新测试里。
- **一次适宽重算不再等于一次整列重绘**：`src/lib/pdfFit.ts` 把适宽缩放收成三条纯规则——
  `widestMeasuredSize()`（连续列只按最宽的已测页拟合，跳过畸形尺寸）、`fitScaleFor()`（与旧的
  内联公式逐值相同）与 `shouldCommitFitScale()`（`FIT_SCALE_COMMIT_RATIO=0.004`，小于此的
  相对变化不提交）。`PdfViewer` 用 `useMemo([sizes])` 记住最宽页，翻页与 resize tick 不再
  全表扫一次；`scaleRef` 让 fit effect 能比对手上的缩放而不必依赖自己写的值；
  `ResizeObserver` 的回调改走 `createFrameSchedule()`，一次窗口拖拽只出一帧一个 tick，
  卸载还能撤掉在途 tick。因为每次 `setScale` 都会让 `useContinuousPages` 取消在途渲染、
  清绘制记录、下一帧重画可见页，八个尺寸批次里的 0.1% 级变化从八次重绘降到两次以内，
  且最终缩放与理想值相差不到阈值。纯规则、批次流模拟、假帧队列与接线护栏在
  `tests/fit-scale-and-continuous-entry.test.ts`。
- **连续列开关与缩放都跟着页码框走**：`PdfViewer` 用 `wasContinuous` + `scrollToPageRef`
  只在「连续模式从关变开」时把当前页交给 `scrollToPage`（跳转本就会随页高到达重试），
  修掉开着连续偏好或中途按下「连续」时新列停在顶部、第一次滚轮把页码框悄悄改回第 1 页；
  `useContinuousPages` 的缩放 rAF 补一次 `readScrollPageRef.current()`，因为改内容高度
  不触发 scroll 事件，同一个 `scrollTop` 在新缩放下已经是另一页。缩放百分比另进
  `role="status"` 的 `aria-live`，按缩放键时不再只有视觉变化。
- **空态文案与列表同帧**：`emptyState` 原来依赖未 defer 的 `query` 与整个
  `folders`，每次按键都造一段新 JSX，打穿 `memo(DocTable)` / `memo(SearchResults)`，
  文案还比列表领先一个字符。现在用 `deferredQuery` 与 `emptyFolderName`
  （只有当前文件夹名字的 memo），`searchInFullText` 也拿同一个词。
  `dropOnFolder` 经 `docsLive` ref 读行，依赖收到 `[]`，一次星标不再重建整棵
  文件夹树。`readFtStatus` 用 `viewRef.current.view()` 判断答案落地时是否还在
  fulltext 视图（不能在按下的那一帧取 generation：切视图的 render 还没发生），
  迟到失败不会把全局错误条弹到新屏幕，也不会用旧状态覆盖新状态；
  `buildRefs` / `retryRefs` 用 `scopeRef` 挡住离开 references 后的迟到答案。
  接线与纯规则护栏在 `tests/destructive-listing-budget-and-build-caches.test.ts`。
- **安静的启动批注同步不再重写整张表**：`shared/jsonWriteQueue.ts` 的
  `SKIP_JSON_WRITE` 让链头变换可以在读完成新文件之后答「没有改动」，跳过 stringify、
  临时文件、rename、缓存失效与 `annotations:changed` 广播；`shared/annotationWriteDraft.ts`
  的 `annotationTableChanged()` 按值比较行（undefined 键与 JSON 一样视为不存在，未知形状
  保守判为改动）。`store.ts` 的 `queueAnnotationsTransform` 与 `saveAnnotationsAsync` 共用它，
  只在真改动时丢 `annCache` 并通知渲染层。`src/lib/annotationMerge.ts` 的
  `applyMergedAnnotations` 用一次 Map 索引替掉逐行 `find`，未变的行保留原对象，并改为
  沿 `current` 的文件顺序输出——旧实现的「其他文献在前、本篇在后」会把每篇的标注挪到
  表尾，安静启动因此每篇都算一次真实改动。`annotationStartSnapshot()` 一次索引读同时回答
  「哪些文献有标注」与「哪些需要 filehash」，`marks.ts` 据此把两个互不依赖的 GET 一起发、
  把本地表读失败收进 `budget.stop()` 而不是给剩余每篇各发一次云端请求，未启动篇数用
  `STARTUP_MARKS_TABLE_SUBJECT` 具名上报。真文件行为与值对照在
  `tests/annotation-noop-writes-and-startup-overlap.test.ts`、`tests/main-marks.test.ts`。
- **复制引文与整库导出共用一次键分配**：`cite.ts` 的 `formatCitation(docs, 'bibtex')`
  直接交给 `toBibtex(docs)`，不再逐篇调 `toBibtex([d])`——后者把每篇都算作位置 0，
  同姓同年的两篇会拿到同一个 key，粘进书稿后 `\cite{}` 指向另一篇。
  `export.ts` 的 `surnameKey` 在前 26 篇之后追加周期序号，整库导出第 27 篇不再与第 1 篇重键，
  前 26 个 key 逐字不变，EndNote 的 `ref-id` 也走同一个函数。判据在
  `tests/distinct-citation-keys-and-merge-lanes.test.ts`，`smoke.ts` 仍锁
  `String.fromCharCode(97 + (i % 26))` 与两处 `|| surnameKey(` 调用点。
- **合并重复条目的回收站调用有并发也有顺序**：`src/lib/mergeTrash.ts` 的
  `MERGE_TRASH_LANES` 与 `mergeTrashOutcome()` 把 `parallelInOrder` 的答案按输入顺序还原，
  失败不取消已在途的泳道，所以 `trashed` 收录**所有**真正落盘的篇目供撤销恢复，
  失败句只按原顺序点第一篇；`reason` 区分「被拒答」与「超时/异常」两种整句。
  单条泳道抛错要先收成 `{ ok: false, reason }`，不能让池子直接 reject。
- **错误文本只在 `shared/errorDetail.ts` 剥壳**：`errorDetail()` 递归取最内层字符串、
  带深度上限、无 message 时回退 `name`。`actionFailure.ts` 的 `failureDetail()` 与
  `ipcInputCaps.ts` 的两个 ASCII 尺寸门都读它；只剥一层的旧规则遇到
  `{ error: { error: new Error(verdict) } }` 会拿到对象从而漏分类，把原始串放上屏。
  值对照与嵌套/循环引用在 `tests/error-detail-and-indexed-renders.test.ts`。
- **语言切换不重挂订阅**：App 的挂载订阅 effect 依赖恒为
  `[loadNotes, reloadNotes, refreshAnns]`，两个 reporter 通过 `translatorRef.current`
  读当前语言；否则改一次语言就重读整张 `annotations.json`、重挂 focus /
  `annotations:changed` / `update:state` 三个监听。`DetailsPanel` 的脏字段判定走
  `documentFieldIndex(allFields)`，`PdfViewer` 的选中标注走 `annsById`，
  都不在每次 render 上做线性 `find`。
- **安静启动的合并只看本篇的标注**：`shared/annotationScope.ts` 的
  `annotationRowIndex()` 在链头那次解析里顺手建 docId → 行位置索引；
  `queueAnnotationsTransform(mutator, scopeDocId?)` 把该篇的几行交给 mutator，
  `marks.ts` 的云端合并与上传回执两处写入都传入 `docId`。`scopedAnswerIsSame` 保住恒等快路径，
  `scopedAnswerKeepsRows` 只认「原 id 顺序不变、后面才是追加」的答案，
  `restoreScopedAnswer` 按原位置替换、追加行仍放表尾，所以文件顺序与读出顺序不变；
  id 被改名、重排或删掉时退回旧的整表 mutator 调用，绝不用猜测去拼接。
  不带 scope 的写入仍收到整表。旧实现每篇都要 `filter` + 遍历全表一次，
  两千篇 × 一万行是两千万次行访问，全在主进程的安静启动窗口里。
  值对照、5000 行顺序、回退、真文件落盘与接线在
  `tests/scoped-annotation-chain-and-enter-to-authorize.test.ts`。
- **首跑引导可以只用键盘走完**：`SetupGuide` 的两个输入框包在
  `<form className="setup-auth">` 里，Enter 提交、`type="submit"` 的主按钮带
  `aria-busy`，`runningRef` 挡住同一帧的两次 Enter 各开一个授权窗口。
  `first-run.css` 的 `.setup-actions` 换行、620px 以下收紧 `.setup` 内距并让
  两个整句式按钮平分宽度，窄窗口不再把第二颗按钮推到横向滚动条后面。

- **一次标注编辑只带一个意图过 IPC，不带整张表**：`shared/annotationEdit.ts` 的
  `AnnotationEdit` 是 add / remove / color / note 四类小对象，`applyAnnotationEdit()`
  与旧渲染层四个整表 transform 逐值一致，且在 scoped 切片和整表回退两种调用下都成立；
  `isAnnotationEditAllowed()` 在通道边界挡住畸形行、超大文本与坐标框。
  `annotations:edit` 在 `queueAnnotationsTransform(mutator, edit.docId)` 的链头施加改动，
  只把本篇行和 remove 取出的那一行答回去，所以启动合并后新挂上的 `remoteId` 仍能用于云端补刀。
  `usePdfAnnotations` 的 `enqueueEdit` 与手动同步的 `enqueueWrite` 共用同一个 `writeQueue`
  链尾，云端同步持链时新画的高亮仍排在它后面；`src/lib/editAnnotations.ts` 用
  `IPC_LOCAL_WRITE_TIMEOUT_MS` 给这条通道上钟，失联不会永久占住队列。
  值对照、边界、真 handler 行为与接线在
  `tests/scoped-annotation-edits-paper-focus-and-gesture-release.test.ts` 和 `tests/main-marks.test.ts`。
- **白纸上的焦点环与 chrome 上的不是一种颜色**：`base.css` 的 `--paper-ring`
  在两套主题都是 `#175f9e`，对 pdf.js 的白色纸面 6.7:1；深色主题原来的
  `--accent` 与 `--focus-ring` 只有 1.85:1 / 2.6:1。`.pdf-link`、`.cite-hot`、
  `.ann-hit` 三个 `:focus-visible` 一律用 2px 实心 `--paper-ring`，
  前两者补 `:active` 按下态；装饰性 hover 环仍用 `--accent`。
  数字由新测试从真实主题 token 实算，不写死在文档里。
- **拖拽与批量泳道都有结束条件**：`src/lib/useDragX.ts` 的 `move` 遇到
  `!(e.buttons & 1)` 就收尾，effect 另听 `blur` 与 `pointercancel` 并在 cleanup 对称移除；
  Alt+Tab 或原生对话框抢走 mouseup 时不再把 `body.resizing` 和 mousemove 监听留到会话结束。
  冒烟的三次合成 `mousemove` 因此带 `buttons: 1`，模拟真实按住状态。
  `App.batchDownload` 的每个 `downloadPdf` 与导入池共用 `IPC_PDF_DOWNLOAD_TIMEOUT_MS`，
  一条失联泳道不再拖住 `Promise.all`、进度条和 `dlRunning` 门。
- **三个写门共用一次有界的值比较**：`shared/jsonValue.ts` 的 `sameJsonValue()`
  用限深的结构比较代替 `JSON.stringify`，`undefined` 键按 JSON 语义视为不存在，
  形状超出深度一律答「改了」走安全的整写路径。`annotationWriteDraft` 与
  `patchedRow` 都改走它：`doc:patch` 收到云端回显的同值整行时把原行还给
  `replaceDoc`，写入计数不动，`libraryWriteChanged` 不再触发十二兆字节的
  stringify 与原子改名；真改字段仍写一次。真文件用例在
  `tests/library-write-queue.test.ts`，纯规则与旧展开规则的值对照在
  `tests/identity-writes-stable-page-props-and-watched-runs.test.ts`。
- **连续列每次 render 不再刷两个 Map 和 O(pages) 个事件 prop**：
  `src/lib/refRegistry.ts` 的 `createRefRegistry()` 给每个页号缓存一条 ref 回调，
  React 只在身份变化时调用它，因此 `contCanvas` / `contLayer` 只在实际挂载、
  卸载元素时被写。`PdfViewer` 另用 `gestureLive` ref 把 `onDown` / `onMove` /
  `onUp` 收成三条稳定的委托，页包裹的 DOM 结构、`Array.from({ length: numPages }`
  与滚动几何都不变，冒烟的页数判据不动。模拟六轮整列 render 的用例实测
  旧内联回调 55 次 store 操作、稳定回调只有首轮 5 次。
- **在标注里打字不再重排整张标注表**：`src/lib/notesRows.ts` 的
  `sortedNoteRows()` 只依赖 `anns` / `docById` / `onlyNotes`，
  `filterNoteRows()` 只依赖排序结果、`deferredQuery` 与翻译后的标签；
  空查询把原数组原样交回，让下游分组 memo 也留得住。`NotesView` 由
  `[anns, docById, deferredQuery, onlyNotes, tr]` 的一个 memo 拆成两个，
  与旧一趟规则在 14 组查询 × 只看笔记组合上逐值对照。
- **长时间建索引有心跳而不是固定天花板**：`src/lib/progressWatch.ts` 的
  `createProgressWatch()` 在每次 `refs:progress` 到达时重开
  `REFS_BUILD_STALL_MS`（90 秒，数倍于主进程每篇 20 秒的读取上限与三泳道），
  健康的长跑永不过期，静默的失联则把 `expired` 交给 `buildRefs` 已有的失败
  路径与「重试」按钮；错误刻意不带 ASCII `timeout`，本地通道失联不该让人去查网络。
  `RefsView` 的批量条另加原生 `<progress className="refs-progress">`，
  给「读到哪了」一个不用读文字的确定性反馈。
- **删除标注只带意图过 IPC，链头也认得「少了一行」的答案**：`NotesView`
  的 `onDelete` 交整行而不是 id，`App.deleteAnnotation(mark)` 不再为确认
  文案和写回各读一次整表，也不再 `writeAnnotationTable(next)`；它发
  `editAnnotations({ kind: 'remove', docId, id })` 到 `annotations:edit`，
  主进程在 `queueAnnotationsTransform` 链头施加，只答本篇行与被删行。
  `answer.removed.remoteId` 来自链头的新行，确认框开着时启动同步挂上的云端
  id 不会漏删；`replaceScopedRows()` 把本篇行合回窗格列表，`refreshAnns()`
  让导出菜单的副本跟着变更信号走。`shared/annotationScope.ts` 的
  `scopedAnswerPlan()` 把 scoped 契约放宽成「按 id 有序子序列 + 全新追加」，
  因此删除不再退回整表 mutator 调用；重排、改名、重复 id 仍退回旧路径。
- **派生量跟着自己的输入走，不跟着击键和进度 tick 走**：`emptyState` 只依赖
  `ftIndexEmpty` 这个布尔，建索引每 300 毫秒的新 `ftStat` 不再重建空态 JSX
  与两张 memo 列表；`useExport` 的 `noteIds` / `annDocIds`、`usePdfFind` 的
  `findPageCount`、`DupesView` 的 `goneKeys` 都从各自的源数据 memo 出来；
  `src/lib/trashHay.ts` 用 `WeakMap<Doc, string>` 把回收站每行的折叠串按行
  身份缓存，查询网格与旧内联规则逐值对照。两个 `<select>`（引文样式、
  批量加入文件夹）补上与 `title` 同源的 `aria-label`。
- **打开一篇文献只读这一篇的标注**：`store.readAnnotationRowsByDocAsync()` 在
  `annotationRowsAsync()` 的纳秒 stamp 检查之后走 `annCache.byDocId`，
  `annotations:rowsFor` 不再把整表 `filter` 一遍；`src/lib/annotationRead.ts`
  的 `readAnnotationRowsFor()` 与整表读门共用 `IPC_STATUS_TIMEOUT_MS`、
  `unresponsiveIpcError` 和注入式时钟，`usePdfAnnotations` 的 loader、
  切文献与失败后的「重试」都走它。别把 `readAnnotationTable()` 写回 loader：
  那是一次随全库高亮数增长的跨 IPC 结构化克隆，只为留下其中几行。
- **一串真实的标注写只解析一次表**：`store.rememberAnnotationChainWrite()`
  在 rename 之后用 `fileStampAsync()` 取新 stamp，把刚写下的私有行数组与
  `annotationRowIndex()` 一起回填 `annHeadCache`；`queueAnnotationsTransform`
  与 `saveAnnotationsAsync` 各调一次。共享读缓存 `annCache` 仍照旧丢掉，
  私有头与读缓存因此保持两份不同的行对象。手工改文件、另一个进程的写
  依旧靠 stamp 未命中强制重读（`quiet-chain-head-and-narrow-layout-surfaces`
  的真文件用例）。
- **一次筛选只建一张位置表**：`App.filteredIndex` 是 `filtered` 的唯一
  `id -> 行号` 派生，`DocTable` 与 `SearchResults` 收 `indexById` prop，
  不再各自 `buildSelectionIndex(docs)`；`AddByIdView.windowKey` 按 `found`
  memo，复选框与进度 tick 不再重算整批候选数。删除失败分支的迟到整表读
  带 `annGeneration`，与 `refreshAnns` 同一个代次，不覆盖更新的导出菜单快照。
- **两个浮层/控件补齐已有规则**：`.row-menu` 与 `.menu-pop` 共用
  `max-height: calc(100vh - 8px)` + `overflow-y: auto` +
  `overscroll-behavior: contain`，矮窗口里右键菜单尾部选项可达；PDF 工具条
  的上一页/下一页补与 `aria-label` 同源的 `title`，鼠标 hover 也能确认字形。
- **云通道的最后一类无界形状由一条规则收口**：`shared/ipcInputCaps.ts` 的
  `MAX_CLOUD_ID_LENGTH = 200` 同时是 `pathPolicy` 的 `MAX_PAPER_ID_LENGTH`，
  保存视图能写下的 id 就是云通道能用的 id；`isCloudIdAllowed`、
  `isFileHashAllowed`、`isIdentifierPairAllowed`、`isCloudCredentialAllowed`
  与带节点预算的 `isCloudPatchAllowed`（不靠 stringify 量大小）由
  `assertCloudInput()` 统一报 `CLOUD_INPUT_REFUSED`。`doc:patch`、
  `doc:create`、`folder:*`、`trash:*`、`doc:importPdf`、`annotations:*`、
  `pdf:download`、`auth:authorize` 各在动作前自己调一次；ASCII 标记经
  `describeActionFailure` 变成本地语句，原始细节不进可见行。外链 URL 的长度
  也由 `isSafeExternalUrl` 与 `MAX_EXTERNAL_URL_LENGTH` 一起管住。
- **首跑引导的输入框与主进程同一把尺**：`SetupGuide` 两处
  `maxLength={MAX_CLOUD_CREDENTIAL_LENGTH}`，到上限时 `atCap` 挡住提交并在
  字段下方给一条同源整句提示（新增 EN 键），不做静默截断也不弹授权窗口。
- **右键菜单第一帧就在窗内**：`src/lib/rowMenuSpot.ts` 的 `clampMenuSpot`
  是唯一放置规则（先翻转再夹紧，viewport 注入、尺寸可注入），`RowMenu` 的
  首帧用估算高度、layout effect 用实测尺寸各调一次，`sameMenuSpot` 避免同值
  重渲染；卡片仍可聚焦，方向键起点不变。冒烟相应地把 300ms 固定 sleep 换成
  对 `inWindow` 的 `until`，无文件行的菜单在卡片被滚动关掉时于同一行重问，
  最后一个断言的 detail 改成自己那次读的结果。
- **同值设置不是一次写盘**：`shared/configWriteGate.ts` 的 `configWriteNeeded()`
  用 `sameJsonValue` 的限深值比较回答「磁盘上这份是不是已经等于要写的形状」，
  `saveConfig()` 在信任守卫之后、tmp/rename 之前据此返回，连 `configCache` 也不丢；
  文件不存在仍创建，顶层不是对象的坏文件仍照旧抛错。`changedConfigKeys()` 只比
  patch 里的键，`config:set` 用它决定要不要 `setFullTextPages` / `applyWindowChrome`，
  别退回「patch 里有这个键就算改动」。`shared/fontStep.ts` 的 `nextFontSize()`
  在夹到边界时答 `null`，`useConfig.bumpFont` 直接返回，按住字号快捷键不再每个
  自动重复都发一次 `config:set`。`tests/noop-config-writes-lazy-chain-index-and-bounded-paste.test.ts`
  用真 config.json 的 `writeFileSync` / `renameSync` 次数守住这条门。
- **标注链头的按篇索引只在按篇写时建**：`store.ts` 的 `annHeadCache.index` 可空，
  `annotationChainHead()` 交出的 `index()` 绑定到那一份私有 head，首次 scoped 写才
  `annotationRowIndex(head.rows)` 并回填；`rememberAnnotationChainWrite()` 回填时把
  索引置 `null`。`annotations:save` 与不带 docId 的整表 transform 因此不再为一次
  全库快照分配几千格的 Map，而紧接着的 scoped 写仍按文件位置回答。别把索引改回
  「解析时无条件建」或让闭包去读模块级当前缓存，后者会拿另一份解析的位置。
- **粘贴框有上限、有说明，也有键盘直达**：`MAX_ID_PASTE_TEXT`（256 KiB，约五十批
  普通 DOI）与 `src/lib/queryBatches.ts` 的 `pasteAtCap()` 一起给 `AddByIdView` 的
  textarea 加 `maxLength` 和到顶时的整句提示，不做静默截断；Ctrl/⌘+Enter 走与
  「查询」同一个 `resolve()`，`e.repeat` 与 `busy` 挡住连发，快捷键表与中英词典
  同步列名。`.cand-row .n` 用 `flex: 0 1 auto` + `min-width: 0` + ellipsis，
  `candidateMetaLine()` 让可见文本与 `title` 同源，长期刊名不再把标题和徽章挤出卡片。
- **被截掉的标签要承认自己被截掉**：`src/lib/textClamp.ts` 的 `clampText()` /
  `clampTail()` 给 App 五处裸 `slice()` 补一个省略号，路径取尾部、其余取头部；
  完整值仍在各自的 `title`。`PDF 目录` 的硬编码 `PDF: ` 变成整句词典键
  `PDF：{dir}`，英文界面不再夹一个中文前缀。别把省略号写回 JSX 里逐处拼，
  五种调用点的界限与可读性由 `tests/clipped-labels-shared-hit-rules-and-touch-surfaces.test.ts`
  与旧 `slice` 逐值对照守住。
- **两张命中目录共用一个分组规则，两个批次池共用一个并发上限**：
  `src/lib/hitGroups.ts` 的 `groupHitsByDocId()` 收掉 `FullTextView` / `RefsView`
  各自那一段「按 docId 分桶 + 查共享索引 + 缺文献兜底」，排序仍是各自的比较器；
  `src/lib/workerCount.ts` 的 `workerCount()` 收掉 `parallelInOrder` 与
  `runStoppableBatch` 里逐字相同的 `Math.max(1, Math.min(len, floor(c) || 1))`。
  连续列的 `pageNumbers(numPages)` 收进 `useMemo([numPages])`：`.pg-wrap` 仍是
  O(页数) 个 DOM 节点，但每跨一页的 rAF render 不再新建整列页号数组。
- **进度提示里的采样不是全量**：`src/lib/skipNames.ts` 的 `skipNamesTitle()` 让
  「等 {n} 篇」的 tooltip 在列出有界样本后补上真正没列出的篇数，且由
  `useMemo([status?.skipped, skipTotal, t])` 挡住每 300ms 一次的索引进度 join。
  `FtStatus.skipped` 只是三十条采样，`skippedTotal` 才是全量，别把两者混用。
- **触控热区与忙碌状态要说全**：`first-run.css` 的 `@media (pointer: coarse)`
  补进 `.sort-pick` / `button.star` / `.notes-act` / `.status-restart` 四个同样声明
  26px 下限的控件，`base.css` 的共享焦点环加 `summary:focus-visible`，两处原生折叠
  各补 `:active`；`DetailsPanel` 的保存与补全元数据、`DupesView` 的合并按钮各补
  `aria-busy`，让持有云写门 / 全局动作门的等待也进无障碍树。

- **派生量只跟着自己的输入重算**：`src/lib/columnPickerFacts.ts` 的
  `columnPickerIndex()`（首次位置胜出，与 `indexOf` 同答案）与
  `savedViewTitles()` 让 `ColumnPicker` 的两个 `useMemo` 替掉每行两遍 `includes` /
  `indexOf` 和每个视图的 `map` + `join` + 逐列翻译；`cite.ts` 的
  `citeStyleOptions()`、`recentSearches.ts` 的 `searchBoxTitle()`、
  `shortcutRows(t)` 各挂到 `[t]` 的 memo；`src/lib/fullTextStatusLines.ts` 的
  `fullTextStatusLines()` 一次回答全文面板的三条长句（含 `budgetWords`），
  `src/lib/detailsForm.ts` 的 `detailsFormBaseline()` / `detailsFormDirty()`
  把「已保存的一侧」从每次按键的 `dirty` 比较里分出来。`StatusBar` 的更新 / 同步
  两行各挂自己的输入，下载百分比推送不再顺带翻译同步句。这些纯规则都与被替掉的
  内联表达式逐值对照（`tests/derived-chrome-busy-identity-and-bounded-summaries.test.ts`）。
- **忙碌播报与触控清单共用一条规则**：`src/lib/updateText.ts` 的 `updateBusy()`
  收掉设置页与工具条菜单里 `['checking','downloading']` 的两份判定，两者与
  `data-full-resync`、全文 / 参考文献两个建索引按钮及停止按钮各补 `aria-busy`；
  `first-run.css` 的 `@media (pointer: coarse)` 第三批补进 `.pane-head-btn`、
  `.row-menu-item`、`.ft-more` 等十二个同样声明 26px 下限的控件，鼠标窗口矩形不变。
- **带 stamp 的快照不需要 TTL**：`shared/pdfGuardCache.ts` 的 `pdfGuardCacheHit()`
  只按 `loadLibrarySnapshot()` 的对象身份与 `pdfDir` 判命中，`system.ts` 的
  `libraryPdfGuard()` 去掉一秒 TTL 与 `Date.now()`；库文件或配置一变身份就变，
  隔一秒再点「在文件夹中显示」不再于主进程重扫 5700 行造路径 Set，`canServePdf`
  的信任边界不动。
- **前 N 名与「相近」徽章不该付整表排序 / 每行扫描**：`electron/main/ipc/timing.ts`
  的 `slowestIpc()` 用有界插入取代 `[...list].sort().slice(0, 8)`，等值仍按调用顺序
  （与稳定排序同答案）；`src/lib/hitGroups.ts` 的 `hasNearHit()` /
  `annotateNearGroups()` 在两张结果面板的 `groups` memo 里一次附上 `near`，
  JSX 只读那个布尔，分组对象本身的 `{ id, hs, d }` 形状不变。
- **值比较写门不分配键数组，唯一的 tab stop 由两张成员表回答**：
  `shared/jsonValue.ts` 的 `equal()` 对象分支改成原地计数与遍历 own keys
  （`for...in` + `hasOwnProperty`），与旧的 `Object.keys(o).filter()` 两条规则
  在形状网格 × 深度上逐值对照；整表写门每行、每个 rects / pos box 都不再造两个
  短命数组。`src/lib/treeRoving.ts` 的 `rovingTreeId()` 收掉 `FolderTree` 内联的
  两次 some 判定，`savedIds` 与 `shownFolderIds` 各按自己的输入 memo 一次；
  `App.tsx` 的 `openPaperIds` 也按 `openPapers` memo，不再每次 render 全扫标签
  （`tests/allocation-free-write-gate-roving-tree-and-last-press-surfaces.test.ts`）。
- **最后几个无归属动作与无反馈按压**：全文面板 `onFtBuild` / `onFtClear` 的两处
  async IIFE 与 `PdfViewer` 的改色 / 删除高亮回调都接上具名失败通道，原文不进界面；
  `.ann-hit` 补与 `:focus-visible` 同色的 `:active` 环，因为它是 `role="button"` 的
  div，全局 `button:active` 到不了它；工具条计数说明行进 `sr-only`，右键菜单标题
  加 `role="presentation"`，导入预览的空态补一个「返回列表重新选文件」按钮。
- **触控清单的第四条规则只给高度**：`first-run.css` 的 `@media (pointer: coarse)`
  里 `.paper-tab-label`、`.cite-box select`、`.ft-hit`、`.drop-root` 单独一组
  `min-height: 44px`，不进 `min-width: 44px` 那组——前两者要靠可收缩宽度保留
  省略号，后两者是整行与占位区。鼠标窗口的矩形不变。
- **行内一句话只算一次**：`src/lib/savedSearchTip.ts` 的 `savedSearchTips()` 让
  `FolderTree` 的可见保存搜索按 id 查一张表；`src/lib/columnHeadLabels.ts` 的
  `columnHeadLabelTable(defs, t)` 把列头重复四次的 `t(c.label || '此列')` 收成一次；
  `src/lib/noteRowLabels.ts` 的 `noteRowLabels()` 让标注行的 `aria-label` / `title` /
  可见文本 / 复制名共用一次回答；`src/lib/trashRowLabels.ts` 的
  `createTrashHintCache()` 按 `Doc` 身份 + 翻译器把回收站悬停句缓存成弱表。四个规则
  都与被替掉的内联表达式逐值对照，且都挂在「自己的输入」上而不是每次 render
  （`tests/one-answer-per-row-honest-keys-and-modal-boundaries.test.ts`）。弱表在
  换语言时按翻译器身份失效，别改成只按 `Doc` 缓存，否则英文界面会留中文句子。
- **模态对话框也是快捷键边界**：`src/lib/keyboardScope.ts` 的 `modalOwnsKeys()` 读
  `[role="dialog"][aria-modal="true"]`，App 的 Ctrl+F 分支先让位，否则改名 / 确认 /
  批量框会把插入符让给遮罩后面的库搜索框；Esc 与 `FolderTree` 的 Enter/Space 各加
  `e.repeat` 门，方向键连发仍保留。非模态卡片故意不拦，它们不独占插入符。
- **防抖窗口不是「无匹配」**：`usePdfFind` 的 `findPending` 由
  `answer?.question !== key` 回答，250ms 内显示「查找中…」而不是先闪一句错的
  「无匹配」；`PdfViewer` 的短词门改用 `MIN_FIND_QUERY_LENGTH` 而非 `>= 2` 字面量。
  `Toolbar` 的「全文」是模式按钮，补 `aria-pressed`，`撤销：{label}  (Ctrl+Z)` 让被
  省略号截断的撤销项在 tooltip 里说出它要撤销哪一批；详情表单的 `citation key`
  走已有的 `引用键` 词典键。
- **一次索引增量只读一份库**：`ftops.ts` 的 `indexAddedMany` 把 `ftDocs()` 的答案存成
  `current`，`ftStatus(current)` 与 `localPdfTotal(current)` 共用同一份带缓存的数组
  （`startBuild` 仍自己取一次，因为它是另一段长时间构建）。旧写法在同一个 `.then`
  里两次 `ftDocs()` 并额外 `filter(...).length` 走一遍全表。
- **被裁掉的文字不能盖住操作**：`.trash-row .n` 补 `min-width: 0` + ellipsis，
  `.menu-item` 补 `overflow: hidden` + `text-overflow: ellipsis`；PDF 目录缩进改走
  `--tree-indent` / `--tree-step` 与文件夹树同一套随字号缩放的步长，星标列的
  `paddingLeft: 6` 对齐到 8px 网格，`.source-link:active` 补上按压回执。

- **查重窗格的三类句子各按自己的输入答一次**：`src/lib/dupeRowLabels.ts` 的
  `dupeStaticLabels(t)` 收掉 20 句固定文案（含三种重复原因的徽章），`dupeCountLines(t)`
  把五条带 `{n}` 的句子按数字缓存，`createDupeRowLabelCache(labels, t)` 按 `Doc` 身份 +
  翻译器把悬停句、题名兜底与有无 PDF 后缀缓存成弱表，悬停句复用
  `trashRowLabels.ts` 的 `trashOpenHint`，查重行与回收站行因此不会再描述两种动作。
  旧写法在四十组 × 每组两三条的窗口里把每句话都在 JSX 里插值一遍，一次全文状态推送
  就要付几百次词典查表。空状态的两句仍留在 JSX 里，因为可访问性判据按原文点名它们。
- **作用域回退不再走第二遍全表**：`shared/annotationScope.ts` 的
  `scopedFallbackChanged()` 用链头的行位置回答变化与否；跳出的整表 mutator 是纯的，
  本篇之外的行按引用透传，所以只需按值比较本篇的几行。重建了外部行、索引过期或
  找不到本篇时答 `null`，`store.ts` 仍交回 `annotationTableChanged` 的旧门，慢但不会
  漏写；`Array.isArray(next)` 的格式门留在窄规则之前。形状网格与旧门逐值对照。
- **打开论文的标题行在触屏上也是 44px**：`.ft-title` 与 `.ft-hit` 同为
  `role=button`、点击开卷的两个结果行，一起进 coarse 的「只给高度」组，不套
  `min-width: 44px`，否则 `.ft-name` / `.ft-meta` 的省略号会被顶开；鼠标窗口矩形不变。

- **标识符结果窗有真正的行边界**：`AddByIdView.tsx` 里的 `CandidateRow` 与
  `FoundGroup` 都是同文件内的 `memo` 组件，键 `qi:ci` 提到模块级。`resolve` 每完成
  一个标识符就发一次进度，旧的内联 `map` 在那个节奏上把整个窗口的每一行重问
  `alreadyHave` / `candidateMetaLine` / 三个徽章翻译并新建五个元素；现在组只收
  `Found` 对象、索引、勾选集与两个稳定委托，行只收原始值。委托要真的稳定：
  `toggle` 用 `useCallback` 只依赖 state updater，`retryOne` 的异步体读自己的
  `found` / `busy` / `retrying` / `index` / `t`，行拿到的是读 `retryLive` 的
  `useCallback` 空依赖壳；把 `retryOne` 直接挂 `useCallback` 会因这些依赖在每次进度
  推送换身份而击穿 `memo`。`picked` / `dup` 作为布尔值从组里算好再传，勾选一次只有
  被勾的那一行重画。行 JSX 与四颗 `mini-btn` 仍留在同一文件，既有源码串护栏不用改形状。
- **没有标签的那一列只有一个名字**：`src/lib/columnFallbackName.ts` 的
  `columnFallbackName(label, t)` 与 `COLUMN_FALLBACK_NAME = 'PDF'` 同时供
  `columnHeadLabels`、`columnPickerFacts`、`pickerLabels` 使用。列头过去答 `此列`、
  两张列卡答 `PDF`，同一个图标列在 tooltip 里叫「此列」、在卡片里叫 PDF；拖动
  26px 宽的抓手时 pronoun 也不如列名有用。旧 `此列` 词典键已无引用，一并删掉；
  `PDF` 不需要词典条目，英文翻译器本来就回退到原文。四句列头句子与旧内联表达式
  双语逐值对照，只把回退词换成同一个名字。
- **目录勾选行在触屏上是 44px**：`.cand-row` 既是 `AddByIdView` 的 `<label>` 也是
  `DetailsPanel` 的 `role=button` 候选行，进 coarse 的「只给高度」组；它靠
  `min-width: 0` + ellipsis 容纳长期刊名，不能套 `min-width: 44px`，鼠标窗口矩形不变。

- **四个窗口化列表各有一道行边界**：`SearchResults.tsx` 的 `ResultCard`、
  `DocTable.tsx` 的 `DocRow`、`FullTextView.tsx` 的 `FullTextRow`、
  `RefsView.tsx` 的 `RefsRow` 都是同文件内的 `memo` 组件。pane 自己被 `memo` 包住挡不住 App 级的进度推送：方向键换选中行、
  星标、索引每 300ms 一次 `ft:progress` 仍会让 pane 重新 `map` 整个可见窗口，
  每行重跑 `c.text`、`partsToPlainText`、若干 tooltip 与一整棵元素树。现在父层
  只回答每行的 `selected` / `picked` 两个布尔值与虚拟器的三个原始数，style 对象
  在边界内构造，结果卡片的匹配从跨渲染存活的 `matchAt` 缓存里取；全文行拿到
  自己的 group 数组、`labels`、`shownHits` 与依赖分页键的 `useCallback` 展开委托。
  全文与参考文献只在父层读取 `openIds`，展开一篇不会把新集合传给其余行。
- **一行的类名与拖拽载荷只有一条规则**：`src/lib/listRowFacts.ts` 的
  `selectionClassNames`、`dragIdsForRow`、`resultCardStyle` 收掉表格与结果卡各自
  逐字相同的内联表达式。拖拽携带的是整个多选数组本身而不是副本，选中一篇不算
  多选；两处答案漂移会先表现为「拖进文件夹的论文少了几篇」，很难定位。
- **触屏的目录行装得下自己的 44px 星标**：`first-run.css` 的 coarse 块把
  `--row-h` 设为 `max(45px, 2.94rem)`，给底边留 1px；星标列显示宽度至少
  52px，含左内边距 8px。`DocTable` 通过 `ResizeObserver` 监听探针，字号或指针
  模式变化时同步表头、虚拟行和列宽手柄；不自动改写已保存的桌面列宽。

- **最后三个窗口也各自有一道边界**：`AddByIdView`、`ImportView`、`TrashView`
  以前既没被 `memo` 包住，又从 App 拿一堆内联箭头，所以每次索引进度推送、
  方向键换选中行、字号或语言切换都会把整块 pane 连同可见窗口重画一遍。
  `paneLive` 补进 `setLib` 与回收站的三条动作，`panes` 补进八条固定 delegate；
  `appendCreated()` 把两个目录 pane 逐字相同的「把云端真落地的文献追加进库」
  收成一条模块级规则，内联箭头不再有存在的理由。改 delegate 时别退回内联箭头，
  那会让 `memo` 又变成一层空壳；`paneLive.current` 每轮赋新值，delegate 只读它。
- **两份行内固定词表与两道行边界**：`src/lib/importRowLabels.ts` 的
  `importRowLabels(t)`、`importEntryLabel`、`createImportEntryLabelCache()` 与
  `importEntryMetaLine(e)` 收掉导入预览每行的 `(无标题)` / `重复` / `已导入`、
  插值出来的勾选框名字和作者年份来源行；`src/lib/trashRowLabels.ts` 补
  `trashRowStaticLabels(t)` 与 `trashRowMetaLine(d, labels)`，让回收站一行的
  七个固定词与 PDF 标签只有一条规则。`ImportView` 的 `ImportRow` 和
  `TrashView` 的 `TrashRow` 都是同文件内的 `memo`，父层只回答一次勾选、导入、
  重复、打开、恢复这几个布尔或原始值；`TrashView` 最长的头部统计句同时是
  tooltip 和可见文本，收进 `useMemo(() => t(...), [rows.length, docs.length, t])`。
  旧内联表达式在两种语言与形状网格上逐值对照过，翻译器身份变化会让弱缓存失效。
- **没查过标识符时结果窗不空着**：`.folders` 里补一条说明与「回到输入框」按钮，
  `pasteRef` 直接聚焦粘贴框；两句文案都进 `i18n.ts` 词典，英文界面不说中文。
  `.dupe-group .trash-row-open` 进 coarse 的「只给高度」组：查重窗格的行打开按钮
  此前被 `.trash-list .trash-row button` 的 44px 规则漏掉，也不能套
  `min-width: 44px`，否则标题与 `.n` 的省略号会被顶开。

### 8.10 通用

- 新建高亮的默认色是 `pdfgeom.ts` 的 `DEFAULT_HIGHLIGHT_COLOR = PALETTE[0]`：拖选框、
  本地新建、云端合并兜底与 `annotationMerge` 四处共用，不要写回 `#8ed6f5` 字面量
  （冒烟用它造标注并比对颜色，改调色板时只需改一处）。
- 静态尺寸回 CSS，inline 只留运行时值：`.doc-row` 收虚拟行的定位 / 栅格 /
  `--fs-base`，`DocTable` 只留 `height` / `transform` / `gridTemplateColumns`；
  工具条的 `.has-clear`、阅读器工具条的 `.pdf-page-input` / `.pdf-bar-gap` /
  `.pdf-zoom-val` 与 `.ann-box > .pdf-note-input` 同理。改这些宽度时别在 TSX
  里补 `style`，两套来源会让字号缩放与窄栏换行各走各的。
- `file://` 页面用 Electron 的 `clipboard` 模块，不用 `navigator.clipboard`。
- 点空白判断用 `e.target.closest('.row')` 且行类名作参数；Esc / 批量栏只清多选
  保留正在读的论文，点空白才连右栏一起清。
- 按文档 id 贴标签（`ForDocument<T>` / `valueForDocument` / `ownerId`），
  `switchTo` 放渲染期不放 effect；取消只作废代次、不靠 `setState` 清空，
  清 state 停不了已经发出的 promise。
- 跨层 import 一个纯函数前先看它所在文件是不是真的无 DOM（EndNote XML 的
  `DOMParser` 拆在 `src/lib/importText.ts`）。`src/lib/view.ts` 的 `Entry` 必须直接从
  `importText.ts` 取，别经 `import.ts` 的转导出：后者带 `DOMParser`，一旦 `view.ts`
  被列进 `tsconfig.node.json` 白名单，node 工程就报一串 DOM 类型错误。
- 快捷键清单在 `src/lib/shortcutHelp.ts`，设置页只调 `shortcutRows(t)`：新增按键要
  同时补清单与字典键，`Ctrl / ⌘ + F` 那行必须写明阅读态改由 PDF 面板截获。
  `shared/fontSize.ts` 的 `[11,24]` 是步进、恢复与 `safeConfigPatch` 共用的界限；
  `--ui-fs` 是根字号，越界值会让固定高度的工具栏裁掉所有按钮，别只在步进器夹取。
- 空库主按钮之外保留「按标识符添加…」直达 `setView({ kind: 'add' })`：没有 PDF、
  也不想接账号时这是最短第一步。行菜单的「复制 DOI」「打开原文 ↗」与详情面板的
  来源标签共用 `documentSourceLinks.ts` 的只读规则，字段路径只进 tooltip，
  可见标签用 `sourceLinkKind()` 翻成「链接 / 网页 / DOI / arXiv」。
- **原生文件对话框的文案由渲染端送过去**：`dialog:openFiles` 收可选的
  `DialogFilterLabels`（`shared/types.ts`），`dialog:saveText` 多收可选 `title`；
  OS 画的过滤器名与标题不经过 `t()`，英文界面必须让 App 用 `translator()`、
  `useExport` 用 `t('导出为 {kind}')` 显式传。`system.ts` 的 `dialogLabel` 限长
  80 并保留中文默认值，自检与旧调用方不带参数照样工作。
- **关掉授权窗口不是故障**：`AUTH_CANCELLED_MESSAGE` 与超时哨兵一样放
  `shared/types.ts`，`auth.ts` 的 `closed` 分支和 App 的判断都引用它；别再用中文
  字面量跨进程比对，任何一边改文案都会让用户主动的取消变成红色失败句。
- 查重合并的 `onMerge` 类型必须是 `Promise<void>`：`DupesView` 自己 `catch` 成
  `.refs-error` 横幅（原文只进 console 与 title），`finally` 只解 `busy`，别让
  处理器外的拒绝落到 App 的全局通用兜底。
- **用户自己攒起来的两份配置列表有上界**：`MAX_SAVED_SEARCHES=100` /
  `MAX_SAVED_VIEWS=50` 放 `shared/types.ts`，`pathPolicy.ts` 的
  `isSavedSearchArray()` / `isSavedViewArray()` 与 App 的 `saveView` /
  `saveSearch` / `addSearch` 引用同一对常量。超限的整份列表在配置校验里
  **丢弃而不是截断**（与 `recentSearches` 同规矩，写的一方才拥有排序规则），
  App 在打开命名对话框之前就用 `warnSavedLimit()` 给一条可操作的提示，
  共用 `BATCH_FAILED_MESSAGE_VISIBLE_MS`；冒烟的 `REPEATS` 表认这个第三处出现。
  保存搜索是全库逐篇匹配、视图是浮层一次画完的行数，没有上界的手改配置
  会同时拖慢渲染与把几百行铺到卡片里。
- 需要输入一律用 `AskDialog`；`window.confirm` 可用。
- 冒烟里取消路径要真点「取消」，别用 `window.confirm = () => false` 打桩。
- 界面文案双语走 `src/lib/i18n.ts`：**中文原文就是 key**，中文模式逐字返回，英文模式
  查 `EN` 表，还没翻的回退中文而不是画出空按钮。`useI18n()` 从 `i18nContext.tsx`
  拿同一个 translator，语言切换靠 context 传到被 `memo` 的子组件，别给每个组件
  再加一个语言 prop。默认中文：老配置没有 `language` 时界面必须和以前一模一样。
  新增配置键要同时进 `CONFIG_KEYS` 白名单与 `safeConfigPatch` 对应的值校验。
  `tests/i18n.test.ts` 扫全部 `t('…')` 字面量，漏进字典会红。冒烟固定中文运行
  （几十处按中文按钮文字定位 DOM），只在自己的语言断言里切到英文再切回。
  文献标题、笔记、文件夹名是读者的数据，不过 `t()`；但表格里的
  「无 PDF」「（无标题）」「未读」「{name} 等」是界面词：`ColumnDef.text`
  改成 `(d, t)`，`DocTable` 把自己的 `useI18n()` 传进去，标题、作者名等
  读者数据仍原样返回。空态的筛选片段（词、文件夹名）与 ColumnPicker 的
  视图 tooltip 同理，整句或列名走 `t()`，名字只当占位值。
  右键菜单的「（{n} 条）」标签和具名动作是在调用点拼 key 的，
  扫描器看不见，`tests/i18n.test.ts` 另有显式清单守着，新增同类写法要补进去。
  确认框与批量反馈更进一步：`ConfirmRequest.vars` 把文献名、数量等读者数据
  作为占位符值传进 `ConfirmDialog`，`t(title, vars)` / `t(body, vars)` 整句翻译；
  **不要先把变量插值进句子再交给 `t()`**，那样英文模式会查不到 key 而退回中文，
  偏偏是在最需要读懂的破坏性提问和失败告警上。`reportBatch` / `batchProgress`
  同样先翻动词再套整句 key；含 `\n` 转义的 key 会与 `translatedKeys()` 的运行时
  换行不一致，尽量把换行放在拼接里，别塞进 key 本身。
  `PdfViewer` / `DupesView` 的 aria-label、title、placeholder、空态与查找计数
  已全量接 `t()`；`tests/interface-language-parity.test.ts` 扫这两个组件里的
  中文字符串字面量，漏进字典或绕过 `t()` 会红。英文模式切换靠 context 穿过
  `memo`，不要给组件加语言 prop。
  `DetailsPanel` 也已全量接 `t()`：状态色看 `{ kind: 'ok' | 'err' }`，不看文案首字；
  全字段表排在编辑表单之后，别把内部字段名铺成首屏。
  导出文件夹里的 `README.txt` 也走字典：`toExitReadme(counts, t)` 由 `useExport`
  注入当前 translator，中文逐字不变（冒烟据此断言 `没有导入格式`），英文整篇英文。
  `friendlyError` 的冒号跟随成句的语言，别在英文失败行里留全角冒号。
- **目录枚举不是给人看的标签**：`MetaCandidate.from` 的 `catalog` /
  `crossref-doi` / `crossref` / `arxiv`、裸 `score` 比值与 `doc.type` 都经过
  `src/lib/candidateLabels.ts`；类型沿用 `DOC_TYPE_LABELS`（词典已有这 13 个键）。
  `AddByIdView` / `DetailsPanel` / `ImportView` / `TrashedDocPanel` 共用，
  未知来源回退「其他来源」而不是把新枚举印到界面上。
- **一次操作只有一个按钮说自己在进行**：`AddByIdView` 的两个 CTA 用
  `progress.phase` 判断 `'resolve'` / `'add'`，别共用 `busy` 让两颗按钮同时
  变成「查询中…」和「添加中…」。`ImportView` 完成后只保留失败行的选中态，
  成功的行标「已导入」并禁用复选框，再按一次「导入选中项」不会重写整批；
  `run` 的 `finally` 负责解锁。`RefsView` 在 `status` 还没回来时画加载态，
  不要提前断言「还没有参考文献索引」。
- **`{ ok, error }` 型通道只有一个收口**：`openExternal` / `revealPdf` /
  `openPdfExternally` 在主进程里自己 catch，resolved 的 `ok: false` 不会变成
  rejected promise；`copyText` 的 `false` 同理。`src/lib/openAction.ts` 的
  `runAcknowledgedAction(action, whatKey, t, report)` 同时管两种失败，原始
  `ENOENT` 只进 console，`what` 传**字典 key** 而不是先翻好的句子，
  两个面板通过 `onErr={setErr}` 接到窗口那一条错误行。别再写
  `void window.api.*()` 而不接结果。`pdf:reveal` 特别地先 `await fsp.access(p)`
  再调 `shell.showItemInFolder`：后者各平台都返回 void，PDF 被挪走时往往既不抛错
  也不做任何事，旧实现因此一直回 `{ok:true}`，三个「显示文件」入口全在假报成功；
  现在 OS 拒绝与同步抛错也都收成 `{ok:false, error}`，`ENOENT` 只进 console。
- **两份本地索引的查询都要有天花板**：`src/lib/localLookupTimeout.ts` 的
  `lookupWithTimeout` 给 `ft:search`（`useFullText` 的 `run`）与 `refs:search`
  套 `IPC_LOOKUP_TIMEOUT_MS=20000`（比状态读长，因为扫全库语料是真活）。
  通道永不答复时前者会一直停在「正在查找…」、后者一直占着 `refsSearching`，
  两个面板都没有失败横幅与重试按钮。`LocalLookupTimeoutError` 故意不带
  `timeout` 字样，免得共享分类器把它误判成网络故障；
  `describeLookupFailure` 对它与 `IpcTimeoutError` 都回同一句「重试一次，仍不行再
  重建索引」，普通故障仍走 `friendlyError`。`latestSearch` 的代次守卫继续挡迟到答案。
- `.grow` 是全局 flex 占位（`base.css`），之前只在 `.toolbar` 下定义，pane 头、
  对话框动作行与查重头里的同名 span 全是哑的：按钮挤在标题旁边而不是靠右。
  筛选框统一 `.pane-search` / `.notes-filter`，清除 × 复用 `.search-clear` 的
  26px 热区；小型动作不低于 26px 高。安静标签与计数统一用 `base.css` 的
  `.dim-text`（叠 `.small` 取 `--fs-sm`）：散在组件里的
  `style={{ color: 'var(--fg-dim)' }}` 跟不上主题对比度调整，还每次 render
  新建 style 对象；`.pdf-hint` 的 8px 左间距与页数输入框的 88px 宽也回到各自
  的 CSS 分片。`.dupe-head .t` 必须带 `min-width: 0` + 截断 + 同源 `title`，
  粘一整句标题当查询词时不能把结果数徽标挤出卡片。
  内联的 `style={{ flex: 1 }}` 占位、
  `style={{ marginTop: 10 }}` 空态间距和菜单锚点的内联定位都已收进
  `.grow` / `.ft-empty-action` / `.menu-btn`，不要再复制一份。
- **窄窗口靠换行而不是裁切**：`.pane-head` 与 `.batch-bar` 允许 `flex-wrap`，
  根级 `overflow: hidden` 不会给被挤出去的按钮第二次机会；`.batch-bar select`
  要能收缩（`min-width: 0`）。命中的长标题套 `.ft-name`，别让匿名 nowrap flex
  项把年份和「相近」徽标顶出视口。  更新提示主按钮的两个渐变端点用
  `color-mix` 压暗，白字对裸青色端只有 1.86:1，达不到 WCAG AA。浅色主题的
  `--ok` 同时是详情面板的成功句（小字，需 4.5:1）和空心 PDF 圆点的 1.5px
  描边（0.8 不透明度，需 3:1），取值由这两条下限共同决定；`tests/chrome-feedback.test.ts`
  会实测混合后的对比度，别只按「看起来够深」改色。浅色 `--fg-dim` 也一样按它
  **最暗的落点** `--bg-3` 取（`#586c83`，4.57:1），而不是按面板底色；「正在筛选…」
  徽标和搜索框清除 × 都坐在 `--bg-3` 上，旧值只有 4.37:1。
- **最后几个紧凑控件补齐 26px 与按下回执**：`.sort-pick` 的 `min-height: 26px`
  与 `:active`、`.cite-box select` 的 26px + `min-width: 0` + 省略号、
  `.search-wrap > .scope-select` 的 26px、`.row-menu-item` 两个 `:active` 规则
  都属于同一条基线；`.row-menu-item` 用 `background: none` 盖掉了通用按钮外壳，
  只靠全局 `button:active` 看不出按压。
- **只读路径不付费、路径守卫不重扫**：`refsindex.ts` 的 `candidates()` 用
  `loadLibrarySnapshot()` 并按快照身份 + 15 秒缓存，构建中的状态复用
  `activeCandidates`；缓存按 `CHECKPOINT_MIN_MS` 落盘而不是每 20 篇整表重写一次，
  落盘失败要出声。`fulltext.ts` 的偏移表同理按 `FULL_TEXT_CHECKPOINT_MIN_MS`
  时间驱动（原来是每 `width * 8` 篇一次，缓存命中的快速重跑也要付满 171 次
  整表同步写）；偏移表的写盘本身也走 `shared/jsonWriteQueue.ts` 的按目标文件
  串行异步原子写，`saveMeta()` 是 async，checkpoint、`finally` 与 `applyDeferred()`
  全部 await，`busy` 一直持有到最后一次落盘与延迟 clear 生效之后，落盘失败只
  出声不抛；同步的 `saveMetaSync()` 只留给无人占用索引时的 `ftClear()`。
  `adoptMeta()` 是信任磁盘表的唯一规则，同步 `loadMeta()` 与共享在途读取的
  `loadMetaAsync()` 都走它，`metaGeneration` 挡住预算变更/重建/清空之后的迟到答案；
  `ft:status` 走 `ftStatusAsync()`，`ftSearchAsync()` 用 `Promise.all` 预热语料与
  偏移表，所以冷启动第一次状态轮询与第一次检索都不再在主线程解析 MB 级 JSON。
  `statusWithTotal` 用 `meta.bytes` 与 `sortedEntries` 的计数，
  不再每 300ms 去 stat 367MB 的语料；`publish()` 吞掉关窗后的进度回调。
  `shared/corpusGeneration.ts` 给语料缓存补上与 `metaGeneration` 对称的代次门：
  `invalidateCorpus()` 是六处失效点的唯一入口，`textAsync()` 记下读盘开始时的代次，
  迟到答案只交本次调用者（有新缓存就交新缓存，否则交空串），绝不覆盖 `blob`；
  否则刚建索引的论文配着旧语料整场搜不到，几十上百 MB 的旧字符串还一直常驻。
  `initFullText()` 换目录时也走 `replaceMeta(null)` + `invalidateCorpus()`，读的是新目录、
  写的也是新目录。
- **封顶的诊断样本要带真实总数**：`shared/skipSample.ts` 收了「计数 + 截断 + 消费端回退」
  三条规则；`fulltext.ts` 的 `skips` 保留前 `MAX_SKIPPED=30` 条名字与原因，
  `FtStatus.skippedTotal` 另给真实条数，`FullTextView` 的首句与「等 {n} 篇」都读它，
  不再把 30 条样本说成 5000 篇里只坏了 30 篇（与 `annotations:syncAtStart` 的
  `skippedTotal` 同形）。`tests/key-ownership-and-corpus-surfaces.test.ts` 用真目录实测
  37 篇全失败时的样本与总数。
  `pathPolicy.pdfPathKey()` 给出归一化的键，`mendeley://` 协议处理器与
  `libraryPdfGuard()` 各持一个 `Set`，`pdf:reveal` / `pdf:openExternal` 也复用
  这个守卫而不是传 5743 项的 `knownFiles` 逐项 `resolve`；`knownPdfRoot()`
  让每页多次的协议请求共用一次 config 读取。
- **元数据查询既不挂死也不排队**：`lookup.ts` 里所有 `fetch` 都带
  `AbortSignal.timeout(CLOUD_REQUEST_TIMEOUT_MS)`，`lookup()` 的三个来源与
  `resolveIdentifier` 的两个来源用 `Promise.all` 起，结果仍按原顺序拼回去。
- **一次停止只属于一次导出**：`export:leave` 用 `activeLeaveRun` 这个本次运行的
  对象承载 stopped，`finally` 只在自己仍是当前运行才清空；同名后缀循环有
  `MAX_COPY_SUFFIX` 上界。模板改名用 `indexAddedMany` 一次 `ftAdd`，不要为每份
  移动的 PDF 重开索引与重写元数据表。
- **滚动事件按帧合并**：`useContinuousPages` 的 `onScroll` 用
  `requestAnimationFrame` 把一帧里的多次滚动合成一次 O(numPages) 的页码计算，
  卸载时 `cancelAnimationFrame`；回调读 `onPageRef` / `numPagesRef` / `scaleRef`，
  这样 `readScrollPage` 与 `onScroll` 都能保持稳定引用。

### 8.11 搜索范围与参考文献

- 范围只有一份枚举 `src/lib/searchScope.ts` 的 `SearchScope`：
  `all / title / abstract / body / references`。`body` / `references`
  不走书目 haystack，由各自的视图回答，所以 `scopeHay` 对它们仍返回全字段，
  免得文献表在切过去时整张变空。
- **归一化只有一份**：`normaliseQuery(q) = trim + toLowerCase + 折叠空白`，
  书目 haystack（`scopeHay` 的所有 scope）、`savedSearchMatches`、`refsindex.ts`
  的   `searchRefs`、`RefsView` 的高亮都用它。`all` 的契约是「等于旧 `hay()`
  再折叠空白」：这是**有意放宽**，
  因为输入带两个空格时旧书目表搜不到、参考文献却能搜到。别再让某个范围
  自己写一遍 `trim().toLowerCase()`。`fulltext.ts` 的 `ftSearch` 本来就折叠空白，
  不用改它（它有 smoke 计数断言）。**所有检索 UI 都接这一份规则**：
  `SearchResults` / `TrashView` / `NotesView` / `FolderTree` / `AddByIdView` / `RefsView`，
  且 hay 与 needle 同一份归一化（只改 needle 不改 hay 会造出「折叠后反而搜不到」）。
  `SearchResults` 若传未归一化的 `query.trim()`，双空格查询能进列表却没有 `<mark>`；
  `tests/refactor-2026-11-16.test.ts` 有「旧写法确实不高亮」的对照与源码串护栏。
  折叠空白是有意放宽，动手前按 §4 测试纪律先做逐值差分。
- **近似匹配只用于书目字段；主搜索在没有精确命中时才兜底**。规则全在 `src/lib/searchMatch.ts`：
  `foldSeparators` 把字母数字与 CJK 之外的字符当词间分隔，`compact` 再去一次空格（中文
  里多打一个空格也能命中），`tokensNear` 对每个词只允许一次替换/增删/相邻交换且长度
  小于 3 不近似，`matchQuery` 要求**每个查询词都命中、至少一个词精确命中、且命中位置
  相距不超过 `词数+1` 个词**，并返回真正出现在 hay 里的 `terms` 供高亮。位置约束不能省：
  `cud` 与长摘要里的 `can` / `cut` 只差一次编辑，没有它 `qwen cud` 会把一堆无关的
  Qwen 报告一起捞出来。`allowNearFor` 由调用方对整个 haystack 算一次，
  `queryMatches` 是列表、`filterCounts`、`savedSearchMatches` 与三个局部筛选共用的唯一
  判定：主搜索、计数与保存搜索都传 `allowNearFor(...)` 的结果，回收站 / 笔记 /
  文件夹树传 `true`（列表短、不排序、没有「相近」标签，直接兜底更实用）。App 另预建
  `foldedHay`，避免每次按键对库里每篇文献各跑一遍正则。
  **不要用改 `normaliseQuery` 的办法实现近似**：`AddByIdView` 拿它对 DOI / arXiv 做
  `===` 判重，放宽会把两篇不同的文献合成一篇。
- **近似结果必须能被标记**。`matchDoc` 第 4 参接 `terms`，`markAllTerms` /
  `snippetTerms` / `authorPartsFor` 用多个词标同一字段并合并重叠区间；`SearchResults`
  从 App 收 `nearTerms: Map<id, string[]>`，卡片加 `.res-near`「相近」标签。冒烟的
  `explained === cards` 要求每张卡都有 `<mark>`，所以这里的高亮不是装饰。
- **全文与参考文献用同一套近似规则，但不碰偏移**。`searchMatch.ts` 的 `wordSpans(text)`
  用 `/[\p{L}\p{N}]+/gu` 切词并保留每个词在**原文**里的 `at/len`，`nearSpans` 复用
  `matchWords`（每词命中 + 至少一精确 + 邻近），`spanBounds` 给出覆盖全部命中词的最紧
  区间。`fulltext.ts` 的 `nearHits()` 按 `Entry` 切出该篇文本，把 `at` 加上 `e.start`
  变回 `fulltext.dat` 的绝对偏移再交给 `pageOf` / `snippetAt`；`refsindex.ts` 在 `hay`
  上匹配并用**同一个 `hay`** 切片段。两者都不改语料、不升 `version:1`、不重建缓存，
  旧索引照常加载。
  **不能用折叠副本取偏移**：`at / start / len / bounds / docAt / pageOf / snippetAt`
  全指向固定 `fulltext.dat` 的 UTF-16 位置并由 `byteAt` / `m.bytes` 双锚点锁死，副本里
  的 100 不是原文里的 100，会错文档、错页、错片段。近似路径先用「至少一个词在整篇里
  精确出现」做快速筛，词数上限 `MAX_NEAR_WORDS`。
- **全文的多词结果是三层追加，精确短语不再独占**。顺序是整短语 `body.indexOf(needle)`
  → `docsWithAllWords`（所有词在同一篇即算命中）→ `nearHits`，每层按 `docId` 去重，
  总数受 `MAX_HITS` 限额，精确结果一条不少且排在前面。旧实现整短语一命中就 `return`：
  `qwen3 te` 只在两条参考文献里连续出现，5693 篇的库只回 2 篇；`qwen3.5 te` 整短语
  零命中，反而落到 AND 回 68 篇。现在两条查询都按词的提及量回答（`300` / `64`，
  前者触到上限），差异来自 Qwen3 系列本身被更多论文引用。
- **分词只有一份定义**。`searchMatch.ts` 的 `fullTextQueryWords(needle)` 同时给
  `coverageWords`（按空格切、保留点号，`qwen3.5` 是一个词）与 `nearWords`
  （`queryTokens`，点号/连字符拆词）。`fulltext.ts` 的整短语用字面 `needle`、AND 用
  `coverageWords`、近似用 `nearWords`，`refsindex.ts` 的近似也取
  `fullTextQueryWords(needle).nearWords`。单 token 路径仍按字面 `indexOf`，把版本号
  拆成 `qwen3` + `5` 会把所有 Qwen3 论文都拉进来。
- **短词按词首匹配，且只在候选文档里扫**。`wordBoundaryMatch` 要求长度 ≥3 的词整词
  出现、<3 的词出现在词首（`te` 命中 `technical`，不再命中 `attention` 中间的 `te`）。
  `te` 在 69 MB 语料里有 56 万处，逐处全库扫描会让 `ft:search` 这个同步 handler 卡到
  1.4 秒：AND 先用长词选出候选文档，再在每篇候选里找第一个词首命中；`nearHits` 的
  anchor 也只取 ≥3 的词，结果已满 `MAX_HITS` 时不再启窗口扫描。真实库实测多词查询
  0.17–0.44 秒，与既有近义兜底同量级。
- **参考文献仍是零命中兜底**：只有短语 `indexOf`，没有 AND 路径，与书目一致。
  `fulltext.ts` 的 `nearHits` 只在 anchor 词每次出现的前后 160/200 字符窗口内切词
  （每篇最多 12 个窗口）：命中词按规则必须紧邻 anchor，窗口是**局部短语搜索**，不能
  拿它的 token 下标去和整篇的跨度比较；`MAX_HITS` 与 `skip` 集合仍由调用方给。
- **两个视图都要标近似命中**。`FtHit` / `RefHit` 加可选 `near` / `terms`；精确命中路径
  完全不变，`FullTextView` 只在 `h.near` 时用 `markAllTerms` 标词；`RefsView.Snippet`
  原来的 `indexOf(q)` 在近义片段里找不到词，改走 `terms`。`.ft-near` 标签说明这不是
  完全匹配。
- 范围控件是 `search-wrap` **内部**的原生 `<select>`，不是工具栏直属子元素、不是
  第二个 `<input>`、也不是浮层卡片。三者分别会：多一个 gap 把字号/主题挤出一行、
  打穿冒烟里 `document.querySelector(".toolbar input")` 的唯一性假设、或给
  `overlayStack.ts` 的优先级和 `overlay-stack.test.ts` 的 16 种组合再添一层。
- **同步与更新的文字不进工具栏**。`Toolbar` 是 `flex-wrap: nowrap` 的一行，
  右端字号/主题按钮必须够得着；以前两条 `.status` 是唯一能缩的子元素，
  `max-width: 44%` + 省略号让「已是最新版本」「增量同步：…共 5691 条文献」
  互相抢宽度、两条都只剩半句，且更新条的 `title` 还错写成「当前版本 x」。
  现在 `StatusBar.tsx` 在工具栏**下面**独占一行，`statusbar.css` 只有
  `white-space: normal` + `overflow-wrap: anywhere`，没有 `nowrap` / `text-overflow`
  / 固定高度；两条消息各占一行，全文永远可见。冒烟的
  `querySelector(".toolbar .status")` 已改成遍历 `.status-line`。
- **状态行的空态返回不能跨过 Hook**：`StatusBar` 以空行挂载，同步 / 更新文字
  出现后又退场；`useI18n` / `useMemo` / `useEffect` 必须全部在
  `if (!updateText && !syncText) return null` 之前，否则退场那次少执行一个
  `useMemo`，React 抛 #310，紧凑恢复卡替掉整条状态行。
  `tests/status-bar.test.ts` 用源码顺序守住这条边界。
- 「已是最新版本」是手动点检查更新后的回答，不该挂一整场：`updateText.ts`
  的 `updateIdleDelayMs()` 只对 `not-available` 返回
  `UPDATE_NOT_AVAILABLE_VISIBLE_MS`，`App.tsx` 据此起定时器并在卸载或下一次
  状态推送时清掉；下载中/已就绪/报错必须留着等人处理。
- **状态栏不打印主进程写的中文句子**。`shared/types.ts` 的 `SyncSummary` 把一次
  完成的同步的计数当数据发过来，`syncLine.ts` 把阶段与计数映射成字典 key + vars，
  `StatusBar` 用 `t()` 渲染；`message` 只留给冒烟与日志。悬停的补充句由
  `syncLine.ts` 的 `syncDetailLine()` 把主进程阶段标签映射成字典 key，未知句子
  （含原始异常）不进 `title`。
  更新失败也走 `actionFailure.ts` 的分类，一句话说能做什么，原始异常只在 `title`。
  完成行由 `useLibrary.ts` 按 `SYNC_DONE_VISIBLE_MS` 退场，定时器在下一次推送与
  卸载时清掉，别让启动同步的总结占一整场。
- **全文命中列表不是虚拟表，但不能一次画完**：`resultPaging.ts` 的窗口规则每次
  画 `RESULT_PAGE_SIZE` 篇，查询变了在渲染期复位，末尾一个「再显示 {n} 篇…」继续。
  `RefsView` 复用同一条规则，两处的「还有 {n} 处…」都是真按钮且带 `aria-expanded`。
  头部小按钮与空态动作统一走 `.pane-head-btn` / `.ft-empty-action`，密集面板里的
  次级按钮走 `button.mini-btn`（26px 下限），不要再写内联 `padding` / `fontSize` /
  `marginTop`。全文面板的散文全部过 `t()`，不留 `pdf.js` worker 线程、`npm start`、
  字节锚点这类安装内部说法；索引失败原因（`skipped[].why`）也是固定短语，要过 `t()`。
- **按 ID 添加不扫整库**：`candidateDuplicates.ts` 把 DOI / arXiv / 标题折成三个
  `Set`，`AddByIdView` 用 `useMemo` 按 `docs` 建一次，解析循环与结果行都查表。
- **文件夹树的渲染遍历自己带环保护**：`buildTree` 的 `seen` 只护住 `subtree`，
  `FolderTree.tsx` 的 `visit` 另有一份 `seen`，坏 `parent_id` 不能把窗口走挂。
- **浮层标签由 CSS 继承，不挂全局监听**：`StatusBar` 把 `t('库内')` 写进 `:root`
  的 `--own-label`，`tree-actions.css` 的 `.pdf-link.own:hover::after` 读
  `var(--own-label)`；换页重建的链接不需要 `data-own-label`，也不要恢复
  文档级 `pointerover` 委托。
- **省略号只决定版式，不决定读者能读到多少**。全站 19 条 `text-overflow: ellipsis`
  的元素都带全文 `title`：结果卡的标题/作者/命中字段用
  `match.ts` 的 `partsToPlainText()` 把带 `<mark>` 的分段拼回整句，全文/参考文献
  命中片段、标注句子、右键菜单头、按 ID 添加的候选标题、命名模板、已保存视图名、
  阅读器提示各补自己的全文；`tests/truncation-fallback.test.ts` 逐个锁住接线。
  长散文（`.res-title`、`.ft-snip`、`.notes-text`）改 `-webkit-line-clamp: 2`
  两行显示并保留 tooltip。结果卡是固定高度的虚拟行：`.res-row` 的
  `overflow: hidden` 曾把第 4 行**静默**吞掉，现已删掉，`--res-h` 提到
  `6.4rem` 留出两行标题的空间，每个子块自己 clamp，溢出会显示省略号而不是消失。
  结果卡没整块改两行 clamp，是为了不破坏 `useVirtualizer` 的固定行高。
- `body` 就是已有的全文视图：选它切 `view.kind === 'fulltext'` 并把 `query` 单向复制成
  `ftQuery`；「全文」按钮也反向把 `scope` 设成 `body`，两处不能各说各话。
  清空搜索时把 `body` 复位成 `all`，别让下拉写着「PDF 正文」而中间是文献表。
- `references` 走 `electron/main/refsindex.ts`：只读每篇 PDF **末尾最多 20 页**，
  用 `src/lib/refly.ts` 的 `isRefHead` 找 References 标题，把之后的文本存进
  `<userData>/library/references.json`（`{version:1, entries:{[docId]:{mtime,size,text,page}}}`）。
  按 `mtime+size` 增量，单篇失败记 `skipped` 继续。周期检查点仅在内容版本与已保存
  版本不同时写入，成功只确认入队前的版本，失败可重试；退出仍无条件写一次。
  `refs:build` 推 `refs:progress`，
  `refs:search` / `refs:status` 都走异步通道（`refs:status` 用
  `refsStatusAsync()`）。**正文索引默认读完整篇，参考文献也在
  其中，但两套索引仍不要合并**，也不要去改 `fulltext.ts` 的格式：参考文献索引按
  末尾窗口现读并单独缓存，用途和失效条件都不同。
- 首次选 `references` 且索引为空时自动建一次，渲染层查询按 250ms 防抖；
  `buildRefsIndex` 的 IPC 是长任务，进度必须显示，别让一次等待看起来像卡死。
  **自动跑的 build 必须能停**：`refs:cancel` → `cancelRefsBuild()` 置
  `cancelled`，池在认领下一篇前与 `extract` 的页循环里都查它；停在半途的 PDF
  **不写空条目**（否则下次按 `mtime+size` 跳过、永远补不回来），停下的运行也不
  prune 缓存。`buildRefsIndex` 的答复带 `cancelled`，App 用独立的 `refsStopped`
  出一条中性提示与「继续建索引」，不进红色的 `refsError`。`tests/refs-index.test.ts`
  与 `tests/reference-stop-and-identifier-retry.test.ts` 锁住前缀保留、worker
  销毁、续跑与接线。
- 篇内查找也接这一份归一化：`usePdfFind` 的 `key`、`needle` 与长度判定都用
  `normaliseQuery`，查找框仍显示读者输入的原词。最短词长具名为
  `MIN_FIND_QUERY_LENGTH = 2`（要逐页问 pdf.js 取文本），与 `refsindex.ts` 的
  `MIN_QUERY = 1`（短表内精确 `indexOf`，中文单字检索）有意不同，别把两者合并。
- 范围目前是**会话内状态**，没有写进 `SavedSearch` / `AppConfig`。要持久化时
  `SavedSearch.scope` 必须可选并兼容旧配置（照 `s.filters?.filter(` 的写法），
  且别动冒烟锁住的 `filters: [...filters]` / `savedSearchMatches(` 等源码串。
- `references` 没有自己的 `View`，只换**文献表那一格**：条件分支放在
  `query.trim() ? <SearchResults> : <DocTable>` 这一层，不能放在
  `view.kind === 'add' ? …` 链的链首，否则查重 / 导入 / 回收站 / 全部标注全部被吞。
  另有 `scope === 'references' && view.kind !== 'library'` 的复位 effect 兜住所有
  `setView` 入口；`applySearch` 也要显式回 `LIBRARY` + `all`，否则已保存搜索的高亮
  和计数描述的是一张不在屏上的表。
- `refsindex.ts` 的 build 有**进程内 busy 闸门**（渲染层另有一个 `useRef` 闸门，
  防先结束者提前清进度条）；落盘按 `CHECKPOINT_MIN_MS` 时间驱动，`finally` 再写一次，
  进度按 200ms 节流且回调抛错要吞掉。跑完按 `candidates()` 的 id 集合 prune，
  否则已删文献的参考文献文本会一直被搜到、`indexed` 还能大于 `total`。
  单字查询（`MIN_QUERY = 1`）是正常中文检索，渲染层那道 `q.length < 1` 要与它一致。
- 渲染层的 refs 查询必须带 `live` 守卫和 `.catch`：清 timer 只挡住还没发出的请求，
  慢 IPC 回来会拿旧词结果盖住新词。`refs:search` / `refs:status` 返回 `{error}`
  或直接 reject 都要进 `refsError` 显示在面板上，**不能**用
  `Array.isArray(r) ? r : []` 或空的 `.catch(() => undefined)` 把故障伪装成
  「没找到」。后者会让面板留着旧命中且一句话不说；两条 catch 都带
  `live`（搜索那条还比对了归一化后的词）再写 `refsError`。
- `RefEntry.hay` 是 `normaliseQuery(text)` 的副本，**匹配与切片段都在它上面做**：
  从 `toLowerCase()` 的串取偏移、却去切原串，遇到 `İ`（小写变两个 code unit）
  会整体偏掉；边折叠边找也会让第二个命中之后的偏移全错。字段可选，旧缓存
  没有它时回退到 `normaliseQuery(e.text)`，不要求重建索引。
- `searchRefs` 对每篇循环 `indexOf` 累积命中（每篇上限 8、全局 200），
  `RefsView` 的 `hs.slice(0, 4)` /「还有 N 处」才不是死代码。推进游标用
  `at + Math.max(1, needle.length)`，单字查询才不会死循环。短文本仍可能
  四条的片段完全相同（±80 的窗口覆盖了全文），要区分得让 `RefHit` 带上
  命中在片段内的偏移，尚未做。
- **参考文献故障是一条可重试的横幅，不是空态**：`refsError` 只存
  `friendlyError` 拼出的一行，`refsErrorDetail` 是 tooltip 里的原始文本，
  三处 IPC 失败共用 `reportRefsFailure`。`RefsView` 把 `.refs-error` 画在
  pane-head 下面，命中列表与进度照常保留；「重试」刷新 `refsStatus` 并自增
  `refsRetry` 让防抖查询按同一个词再问一次。别把故障写成替换整个面板的
  `{error ? <Empty/> : ...}` 分支，那会让已读到的结果一起消失。
- **PDF 查找栏的位置**：原来 `.pdf-find` 是 `.pdf-body` 里的 `position: absolute`
  浮层，压住页面右上角正文。现改为 `.pdf-bar` 与 `.pdf-body` 之间的**独立一行**
  （`flex: 0 0 auto`、底边框、`--panel-head` 底），代价是打开时页面下移一行，
  换来正文一个字都不被盖住。关键是它在 `.pdf-scroll` **外面**：页顶偏移、
  命中矩形、连续滚动都只在滚动盒内部量，这一行不会动到任何坐标；冒烟的
  「find bar placement」断言改成量两个矩形是否 `overlap === false`
  且 `b.top - a.bottom` 在 ±2px 内，判据没有放宽，只是换了设计。
- **PDF 查找栏**：`usePdfFind` 每页命中就 `publish` 画高亮，早期实现却要等全篇
  扫完才 `setFindOpen(true)`，于是几十到上百页的论文会先出现橙框、很久之后才有
  写着词的查找栏（`box: 0`）。首次 publish 已证明词就在这篇里，此时就开框；
  冒烟的 `the marks come with a box` / `shutting the box` 两条即此项回归。
- **冒烟里的源码串护栏要跟着实现走**：文件夹树缩进改成 `--tree-indent` +
  `--tree-step` 后，顶层行判据不能再读 `style.paddingLeft === "8px"`，改认
  `0 * var(--tree-step)`；`DetailsPanel` 双语化后「加入时间」判据读 `{t('加入时间')}`；
  同步写回的 watermark 已由 `syncWatermark(...)` 决定，返回值多带 `trashedIds`。
  `IMPORT_FINISHED_MESSAGE_VISIBLE_MS` 有两个调用点（导入占用提示与完成提示），
  时长护栏用 `REPEATS` 表显式承认；失败门数随新增调用点变成 7 ignore / 6 report。
  `export:pdfPlan` 只接受已登记附件或 `pdfDir` 内的文件，冒烟的假 PDF 因此放在
  `loadConfig().pdfDir` 下而不是临时目录，用完即删。全文空态按 `pages === 0`
  （全部页）分支：此时说「全部页」「库里没有」、给「重建索引」，限额时才说
  「前 N 页」「每篇索引页数」、给「打开设置」并量设置焦点。打包护栏读
  `package-installer.mjs`，更新回执用 `updateLine` 求该 phase 的字典 key，
  渲染层对账认 `currentDocs` 与 `protectLocalAdditions`。
- **回收站两块也进了双语与键盘层**：`TrashView` 的整句计数、tooltip、占位符、
  行标题与「有PDF / 无PDF」全部走 `t()`，筛选无结果显示「没有匹配的文献」而非
  「回收站是空的」；行加 `role="button"` / `tabIndex` / `aria-pressed` 与
  Enter/Space，内层按钮保留 `stopPropagation`。`TrashedDocPanel` 的横幅、id 行与
  删除 tooltip 同样进字典；行内按钮复用 `.pane-head-btn`，面板里的文件按钮和
  数量/id 行收敛到 `.trash-doc-actions` / `.trash-doc-id` 与
  `.trash-list .trash-row button`，统一 26px 下限与 8px 间距。
- **两个索引的近义兜底共用一个窗口法**：`refsindex.ts` 不再对整篇参考文献做
  `wordSpans`，改为在每个锚点周围切 160/200 字符、
  每篇最多 12 个窗口，偏移加回 `windowFrom`；缓存结构与 `version: 1` 不变。
  `tests/refs-index.test.ts` 的长参考文献用例守住「后来才出现的锚点」与
  「隔得太远不许拼词」。
- **启动标注同步是小并发池，不是一条长链**：`annotations:syncAtStart` 以 3 个
  worker 分头跑论文，每篇先 `listAnnotations`，其后一次 `loadAnnotations()`
  同时供合并、写回与上传清单；没有云端行就不写盘。  上传前仍逐条重读，写回则交给 `queueAnnotationsTransform()` 在共享写链的链头
  重读新表，所以并发论文和阅读器的高亮编辑不会互相覆盖 `annotations.json`。
  别把 `loadAnnotations()` 的快照跨 `await` 带去写回。缓存只省掉重复解析，
  不改变「写之前必须重读」这条不变量。
- **导出的阅读文本跟着界面语言走**：`toNotesMarkdown` / `toAnnotationsMarkdown`
  与 `toExitReadme` 一样由 `useExport` 注入当前 translator，中文逐字不变；
  `match.ts` 的 `authorPartsFor` 同样接 `t`，「等 {n} 人」是整句字典键，
  默认 translator 要能插值占位符，否则卡片上会留半个 `{n}`。
- **防抖期间不说「没找到」**：`refsSearching` 由 debounce 的 effect 置位、
  响应回来（含失败）复位，`RefsView` 在 `building` 与 `!groups.length` 之间
  渲染一条 `role="status"` 的「正在查找…」。`.pdf-msg` 只有 `[tabindex]` 的
  那一条可关闭横幅有指针光标与 hover 环，其余三条是 `role="status"` /
  `role="alert"` 的纯播报；页内高亮 `.ann-hit` 与列宽 `.col-grip` 都能用键盘
  操作（方向键 ±16 / Shift ±48、Home 复位）。`--star-off` 在两套主题下对
  `--surface-2` 都要 ≥3:1（WCAG 1.4.11），未加星的 `☆` 是控件不是装饰。
- **撤销也是一次批量操作**：`setFlagsFor` 与批量改字段的两条 undo 都走
  `runBatch` 的 3 通道池、按 id 取回原值（`undoValues` Map）、用
  `reportBatch('已撤销', …)` 报部分失败，末尾再 `loadLibrary()` 重读。
  早先的裸 `Promise.all` + `.catch(() => null)` 既绕开限流也吞掉所有失败，
  `useUndo` 的 `onError` 因此永远不响。撤销仍按 `useUndo` 的约定先出栈再跑，
  失败靠横幅具名列出，不自动重放已经移动过的云端状态。
- **写盘失败不能同时报成功**：`usePdfAnnotations.commitHighlight` 现在认
  `enqueueWrite` 的 boolean，落盘失败返回 `null`，`PdfViewer` 的
  `setJustMade` 就不会给出「已高亮 · 撤销」。`posFor` 把同一页的 `sizeOf`
  提到矩形循环外，多行高亮不再一矩形一次 `getPage`。
- **整库导出一次只有一轮**：`useExport` 用 `leaveBusyRef` 同步挡第二次，
  `leaveBusy` 让工具栏菜单项变 disabled 并给出「上一次导出还在进行」的理由；
  主进程 `activeLeaveRun` 只有一个，早先第二轮会覆盖它使第一轮无法停止。
  `EXPORT_LIBRARY_MESSAGE_VISIBLE_MS` 在此文件仍只有一个调用点（冒烟的具名
  时长护栏按出现次数计数），所以拒绝第二次点击是静默的。
- **改索引页数要问一次**：`changeFtPages` 在 `actionGuard.run` 之前先走
  `askConfirm`（问题在共享动作闸门之外，免得一个对话框锁住其它命令），
  `vars.pages` 用 `formatFullTextPageBudget` 给「全部」或页数，确认后才写配置。
  取消时 Settings 的 `pagesDirty` 由 true 变 false 触发既有 effect 回填旧值。
  冒烟的 `answerBudgetConfirm()` 轮询 `.confirm-modal` 并点
  `.modal-acts button.danger`，两处预算提交都要走它，否则 veil 会挡住后续链。
- **主进程只读路径缓存与 payload**：`ipc/system.ts` 的 `libraryPdfGuard()` 按
  库快照身份 + `pdfDir` + 1 秒 TTL 缓存 `knownSet`，形状仍是
  `libraryPdfGuard()(p)`；`refsindex` 的 `skipped` 用 `MAX_REFS_SKIPPED = 30`
  截断（渲染端根本不消费它），保序不变。手动同步后的补齐 PDF 直接复用
  `doSync` 交回的 `r.docs`，只有启动静默路径仍读 `loadLibrary()`。
- **卸载即停**：`usePdfFind` 在卸载时取消扫描和 `focusFrame`。每个 `docKey` 有独立的页文本缓存，
  一轮扫描始终捕获同一实例。换文献或卸载时清空并停用旧缓存，迟到的页文本不能重新写入。
  `readerOpenDoc` 把 `folderId` / `folders` 放进 `readerFolderRef`，依赖收窄到
  `[docs, openPaper]`，选文件夹不再重绘 memo 化的整个阅读器。
- **放下查重组不再靠整组变淡**：`.dupe-gone` 去掉 `opacity`（浅色主题下
  `--fg-dim` 掉到约 2.1:1），改用 `.dupe-head` 的 3px 左边线配合已有的
  「撤销『不是重复』」按钮表达状态。`.row-menu-item` 补 26px 下限与
  `.danger` 语义色，`.notes-row` / `.cand-row` 补与 `.row:active` 一致的按下回执；
  `DupesView` / `TrashView` 最长的几条截断句带同源 `title`。
- **命中片段带着自己被找到的位置过 IPC**：`shared/indexedFileRules.ts` 的
  `snippetAroundWithOffset()` 仍是原来那次「先切片、再折空白」，但逐字记下折叠后
  每个字符在原串里的位置，额外回 `offset` / `length`；`snippetAround()` 委托它，
  字符串答案逐值不变。`FtHit` / `RefHit` 继承可选的 `HitMark`，老缓存不必重建。
  `fulltext.ts` 的 `makeHit()` 与 `refsindex.ts` 的 `makeHit()` 是唯一构造入口；
  `src/lib/snippetMarks.ts` 的 `hitSnippetParts()` 与
  `src/components/HitSnippet.tsx` 让「正文」「参考文献」两块共用同一条标记规则——
  以前一块用 `indexOf` 猜第一个同形词、另一块精确命中干脆不标，同一篇的四条
  重复片段也分不出来。测试与两套索引的逐值差分都在 `tests/` 里。
- **三条索引命令也有钟，常驻 chrome 不再跟着无关状态重画**：
  `src/lib/indexCommand.ts` 的 `boundedIndexCommand()` 用
  `IPC_INDEX_COMMAND_TIMEOUT_MS`（与本地写同长，因为 handler 先要暖一份冷 meta
  表）把 `ftBuild` / `ftCancel` / `ftClear` 的 invoke 套住，超时走中性
  `unresponsiveIpcError`，失败行与 epoch 语义不变。`usePdfFind` 的 capture 监听
  改从 `findAtRef` 读当前命中，依赖收成 `[findOpen, closeFind]`，发布逐页结果不再
  反复解绑重绑抢 Ctrl+F 的监听器。`Toolbar` / `StatusBar` 加 `memo`；App 用
  `chromeLive` ref + `chromeDelegates` 的九个固定委托替掉内联箭头，另四个读状态的
  回调用 `useCallback`，于是打字与逐篇索引进度不再重建工具栏菜单数组和
  `aria-live` 状态行。`tests/chrome-memo-surfaces.test.ts` 盯着这条接线。
- **剩下两处焦点提示改用实色环**：`statusbar.css` 的 `.status-line:focus-visible`
  与 `first-run.css` 的可关闭 `.pdf-msg[tabindex]:focus-visible` 原来把唯一指示器
  交给半透明 `--accent-ring`（两套主题都不足 3:1）；现在用 `--focus-ring`，
  hover 仍保留软 inset，两种状态可区分。对比度由
  `tests/index-command-bounds-and-focus-surfaces.test.ts` 从真实 token 实算。
- **连续列的可见页不再靠逐页 IntersectionObserver**：`src/lib/continuousVisibility.ts`
  的 `viewportOf()` / `visiblePagesFromScroll()` / `applyVisiblePages()` /
  `unmeasuredPagesFor()` 把「一帧一次布局读 + 前缀和给出的十几个页框」变成唯一答案；
  `useContinuousPages` 在已 rAF 合并的滚动帧、尺寸批与开档提交上各问一次，缩放帧
  用 `force` 重画（`forgetPaints()` 清过记录）。长论文不再注册 N 个观察目标、换 pdf
  也不再全量 disconnect/re-observe。高度未到时由 `unmeasuredPagesFor()` 给出列首几页，
  布局提交用 `force` 重问，保住「换论文立刻有墨」与「换 pdf 后同一可见集合也要重画」；
  逐值与全表 IntersectionObserver 参照对照见
  `tests/continuous-visibility-surfaces.test.ts`。`.pg-wrap` 每页一个仍是滚动几何，
  冒烟页数判据没变。
- **尺寸测量的空洞会让整列停在最前面几页**：`boundedPageSize()` 把超时、开档途中
  被销毁的 `getPage` 一律答成 `null`；旧 `sizeOfBatch` 先把十六页标成「已问过」，再把
  `null` 丢掉，`sizes` 因此留一个洞。`extendPageTops()` 在第一个洞停住，
  `pageBoxesNear()` 只描述已测连续前缀，`visible` 再也不动，于是窗口、绘制、页码框
  全部冻在洞之前，往下滚只看到黑洞与未绘制的默认 300×150 canvas。现在
  `src/lib/measuredSizeBatch.ts` 的 `measuredSizeBatch()` 对未答页做一次有界重问
  （`SIZE_MEASURE_ATTEMPTS = 2`），代次变更即停；仍为 `null` 的页释放 `measuredRef`
  认领，交给 `sizeOf` 或后续批次。`mergeMeasuredSizes` 仍是一次提交。真实错误是
  `UnknownErrorException: Cannot read properties of null (reading 'getPage')`：切标签时
  旧 `pdf` 代理被 `destroyLoadingTask()` 销毁，而仍有在途的 `getPage` 落到它上面。
  `useContinuousPages` 另有一条补洞泳道：尺寸提交后把仍缺的页按
  `pageGroupBatches(missing, SIZE_MEASURE_BATCH)` 再问一次，代次/关闭门与首批相同；
  永久读不到的页提交同一个 `sizes` 对象，effect 不再触发，因此没有轮询循环。
  逐值与重试顺序的行为用例在 `tests/measured-size-batch.test.ts`。
- **适宽在列高没测齐时不再逐批整列重画**：`src/lib/pdfFit.ts` 的
  `shouldCommitColumnFit()` 只压住「测量未收齐时的缩小提交」，增长、按钮按下
  （`forceFit`）、最后一批与 `COLUMN_FIT_GRACE_MS` 宽限期到点都照常提交，最终缩放
  逐值不变；宽限期由 `PdfViewer` 的定时器在每个尺寸批后重置，卸载清 timer，避免
  掉批后高页一直被裁。批次流模拟在 `tests/fit-scale-and-continuous-entry.test.ts`。
- **成功的云端 PATCH 不再被空本地库吞掉**：`shared/patchedRow.ts` 的 `patchedRow()`
  有行则合并、无行则把云端回执本身当行；`docs.ts` 的 `doc:patch` 按
  `draft.docById(id)` 决定 `replaceDoc` 还是 `addDoc`。`replaceDoc` 对缺失行只答
  `undefined`，先行注释承诺的「已落地」实际是假的。行为用例在
  `tests/main-ipc-files.test.ts`。
- **一批没改任何格子的编辑不再整写十二兆字节**：`shared/libraryWriteDraft.ts` 的
  `writes()` 只数 `after !== before` 的单格写、成功 append 与 remove，`begin` /
  `rollback` 记并还原计数；`libraryWriteChanged()` 把这两类写与 `(lib)` mutator 的
  数组引用变化合起来判。`store.ts` 只在真有改动时 `atomicWriteLibraryAsync()`。
  `folder:add` 的幂等返回、缺失行的 PATCH、抛错回滚都不再触发 stringify + rename，
  实测在 `tests/library-write-queue.test.ts` 与
  `tests/patched-row-and-change-detection-surfaces.test.ts`。整表重写的存储形状
  仍是 §9 记着的边界，本轮只削掉了完全无意义的那一次。
- **工具栏四张菜单不再随每次按键重建，也不会给出过期命令**：`Toolbar` 的
  `more` / `imports` / `setup` / `exports` 都用 `useMemo` 按各自读到的 props 建数组，
  导出的 `items` 不再是 JSX 里的字面量；`MenuButton` 用 `memo` 包住，关着的菜单
  连布局 effect 都不再跑。依赖覆盖由
  `tests/stable-toolbar-menus-and-shared-author-rules.test.ts` 逐块解析源码核对：
  块里出现的每个 `p.*` 都必须在自己的依赖数组里（或由它的基对象覆盖），少一个就会
  让缓存的 `run` 拿着旧库继续执行命令。`duplicateGroupsFor(p.docs)` 仍只在
  「查重」的 `run` 里出现一次，缓存菜单不会拿旧分组当答案。
- **安静的启动合并不再深拷贝整张标注表**：`store.ts` 的
  `queueAnnotationsTransform()` 在写链头部用 `readTableJsonAsync()` 拿的是一次
  私有 `JSON.parse`，与 `annCache` 既不同数组也不同对象；`mutator(current.map(cloneAnnotation))`
  因此只是给每篇文献的每条标注再分配行、rect 数组、pos 数组和每个坐标框，
  而两个生产 mutator（`applyMergedAnnotations` / `markPushedMany`）本来就是纯函数。
  现在直接传 `current`，纯性改为这条写门的契约：谁在原地改行，下面的
  `annotationTableChanged` 就看不见自己的改动。同步读门的
  `loadAnnotations()` 仍发副本，因为它发的是共享缓存的行。冻结行验证纯性与
  真文件行为用例见上面那份新测试与
  `tests/annotation-noop-writes-and-startup-overlap.test.ts`。
- **元数据补全与书目导入共用一条姓名规则**：`src/lib/splitPersonName.ts` 的
  `personNames()` 过滤空名并保持作者顺序，`electron/main/lookup.ts` 的 Crossref
  组织名、arXiv 标题检索与 arXiv 按 id 三处改用 `splitPersonName` / `personNames`。
  无逗号的名字逐值与旧的内联规则一致，带逗号的「Doe, Jane」不再把名当姓，
  空 `<name>` 不再写进库里一条空作者（`tests/stable-toolbar-menus-and-shared-author-rules.test.ts`
  用抄下来的旧规则做逐值对照）。
- **三处「没变就别写盘」共用一条行身份规则**：`shared/rowIdentity.ts` 的
  `rowsIdentityChanged()` 比长度与逐项引用，被 `libraryWriteChanged` 用来识别
  `.filter()` / `.map()` 型 mutator 只换了数组没换行的情况；
  `shared/syncWriteChanged.ts` 的 `syncAnswerChanged()` 对文献逐行比引用，对每次重取的
  文件夹按顺序逐行比值。无改动时跳过整库序列化、写盘和缓存回填，仍返回当前快照。
  `reconcile` 在写链头部用新快照对账；拉取期间两边同时新增同 ID 时保留本地导入的
  `localPdf`，其余元数据取云端答复。
  此时水印不前进是安全的：`since` 带 60 秒重叠，等真有改动落盘时一起前进，
  `tests/library-write-queue.test.ts` 已把这条行为写进断言。
  `shared/tableEntryChanged.ts` 的 `tableEntryChanged()` 让 `setNoteAsync` /
  `setReadingAsync` 在值没变时回 `SKIP_JSON_WRITE`，不再为一次失焦或同页
  flush 覆盖整张笔记表并占住写链。旧规则复现探测器、逐值对照与真文件
  mtimeNs 用例见 `tests/noop-writes-framed-gestures-and-tall-menus.test.ts`。
- **帧手势与单页标注只读一次索引**：`src/lib/dragRect.ts` 的 `dragRectFor()`
  与旧内联公式逐值一致，`PdfViewer.onMove` 把最新点写进 `dragNext` 并交给
  `createFrameSchedule` 一帧发布一次；`onUp` 用 `dragNext.current ?? drag`
  提交，一帧内松手不会丢掉最后那点，卸载与重按都 `dispose()`。单页的
  `pageAnns` 改读已建好的 `annsByPageNumber`，不再每次 render 全表 `filter`；
  App 的 `readerOpenDoc` 改走 `docsByIdRef`，整库写入不再击穿 `memo(PdfViewer)`。
- **菜单、结果与批量条的三处收口**：`.menu-pop` 补
  `max-height: calc(100vh - 8px)` 与 `overflow-y: auto`，让「更多」在矮窗口里
  最后几项仍能被鼠标和键盘焦点够到，`spotFor` 的钳位拿到的是受限后的高度；
  `SearchResults` 改收 `deferredQuery` 并用 `aria-busy` 声明结果仍在结算，
  `<mark>`、字段摘要、`nearTerms` 与列表终于同属一次查询；批量条的导出菜单
  改走 `batchExportItems` 这个 `useMemo`，`memo(MenuButton)` 在多选状态下
  才真的能跳过按键带来的重渲。
- **手动云同步只带意图过 IPC**：`shared/annotationSyncIntent.ts` 给云端答复、
  上传回执与坐标设形状与尺寸门（复用 `annotationBoxesAllowed`），
  `src/lib/annotationSyncRows.ts` 的 `syncScopedRows()` 是阅读器旧内联合并
  的纯规则版：保留下来的行仍按文件顺序摆回原位，只有全新的云端标注追加到
  表尾，因此同时满足 `scopedAnswerPlan` 的拼接契约；安静同步返回原数组。
  `annotations:rowsFor` 只回本篇行，`annotations:sync` 在
  `queueAnnotationsTransform(..., intent.docId)` 链头拿最新行合并，回执
  也只是本篇行。`usePdfAnnotations` 的 `syncCloud` 不再把整张表读进渲染层
  并跨 180 秒云端往返持有它：拉取、文件哈希与本篇行由 `settledWork` 一起
  发出，上传池照旧需要渲染层的页面尺寸。旧整表规则逐值对照、拼接契约、
  畸形 intent、真 handler 落盘与「网络回答期间落地的行不被抹掉」都在
  `tests/scoped-manual-sync-and-scoped-change-surfaces.test.ts` 与
  `tests/main-marks.test.ts` 里。
- **真写入也不再全表走一遍**：`shared/annotationScope.ts` 的
  `scopedAnswerChanged()` 只对本篇的少数行做限深值比较，缺席位置即删除、
  `appendFrom` 之后即追加；`store.ts` 的 scoped 分支用它替代
  `annotationTableChanged(current, next)`，无法拼接的答案仍退回旧的全表
  守卫。与「把 scoped 答案拼回整表再比一遍」在十种答案形状上逐值对照，
  真文件用例证明值相同的替换 0 次写、真改字段仍只写本篇。
- **同步按钮说得清、触控够得着**：`PdfViewer` 的「云同步标注」补
  `title`（中英词典同源）与 `aria-busy`；`first-run.css` 的
  `@media (pointer: coarse)` 给 `.pdf-bar` / `.ann-box` 的按钮与输入框
  44px 下限并加 `overscroll-behavior-x: contain`，鼠标窗口的按钮矩形与
  单行工具条高度不变。
- **IPC 边界最后几处无界形状收在一处**：`shared/ipcInputCaps.ts` 的
  `isDocIdAllowed()` 同时管长度与 `__proto__` / `constructor` / `prototype`，
  `reading:set`、`annotations:rowsFor` 与 `isNoteInputAllowed` 共用它，因为
  `reading.json` / `notes.json` 都是 `{}` 映射，键名会写到原型上。
  `isAnnotationRowAllowed()` 让 `annotations:save` 的整表写门与
  `annotations:edit` 的 scoped 门共用 `MAX_ANNOTATION_ROW_*` 四个常量；只数
  行数的旧规则仍允许 2 万行任意长度的文本进一次主线程 `JSON.stringify`。
  `isWithinExportPayloadCaps` 加 `MAX_EXPORT_TOTAL_TEXT` 总预算（单项仍是
  `MAX_EXPORT_TEXT`），`dialog:saveText` 的 `kind` 走 `dialogLabel` 后才有界。
  这四处规则都在
  `tests/bounded-ipc-inputs-and-touch-surfaces.test.ts` 里与旧规则逐值对照。
- **提前发出的本地 IO 不留下浮空 promise**：`trash:list` 的 `readPdfNames`
  和 `trash:restore` 一样改走 `settledWork` / `takeSettled`，云端先拒绝时不再
  由全局 `unhandledrejection` 弹出一条无关的「文献库没有改动」。
  `src/App.tsx` 三个 `readFtStatus().then` 补
  `.catch((e) => ignoreFailure(FAILURE.indexStatusOptional, e))`，`.then` 回调
  自身的异常也不再落到那条全局横幅；`shared/failures.ts` 的 reason 集合与
  `smoke.ts` 的具名门计数一起扩到 16 个 reason / 15 个 ignore。
- **配置只持久化窗口能读的形状**：`shared/colWidthCaps.ts` 的
  `MIN_COL_WIDTH_PX` / `MAX_COL_WIDTH_PX` 是 `clampColWidth` 的唯一范围来源，
  `pathPolicy.validColWidths` 改用 `isAllowedColWidth` 拒绝负数与 `1e300`；
  小于拖拽下限的存盘宽度仍合法，因为显示时本就会被夹到 48px。
  `pathPolicy` 另加 `isShortStringArray` / `isDupeIgnoreGroups` 管
  `savedSearches`、`views`、`cols`、`dupeIgnores` 的条数与元素长度，
  `validWindow` 的 x/y 允许左侧显示器的负值但限制绝对值，宽高必须为正数，
  `validSort` 的 key 也有上限。`config:set` 是同步写盘，这些上限守住的是写盘
  前的字符串分配与之后每次启动的 `cols.includes` 扫描。
- **44px 触控热区覆盖整个 chrome**：`first-run.css` 的
  `@media (pointer: coarse)` 从阅读器两条 bar 扩到 `.mini-btn` / `.mini` /
  `.search-clear` / `.menu-item` / `.paper-tab-pin` / `.paper-tab-close` /
  `.err-close` / `.col-row label` / `.folder-row .acts button` 这份共享
  26px 基线清单；规则仍只在 coarse 指针生效，鼠标窗口的按钮矩形与冒烟量到
  的高度不变，选择器清单由新测试逐项断言。
- **下载进度认得自己那篇文献**：`PdfViewer` 是跨文献复用的同一实例，
  `createDocumentScope` 的 `switchTo` 在 render 期运行，`download` 与
  「导入授权文件后再下载」各自捕获 `doc.id` 与 epoch，答复、catch 与
  `finally` 都先问 `isCurrent(id, at)` 再写共享的 `busy` / `msg` /
  `downloadNeedsToken` / `importingToken`。开档重置 effect 的依赖补上
  `doc.id`，因为连续两篇都没有本地 PDF 时 `doc.localPdf` 不变，旧实现从来
  不会重跑，A 的「正在从云端下载…」与 A 的保存路径会留在 B 的空状态上。
  代数规则与逐值接线在
  `tests/scoped-downloads-shared-preference-and-consistent-gates.test.ts`。
- **连续滚动偏好只在启动时读一次**：`useConfig` 的 hydrate 接住
  `pdfContinuous`，`App` 的 `toggleContinuous` 用 `useCallback` 管状态与
  `writeConfig`，`memo(PdfViewer)` 收 `continuous` / `onToggleContinuous`
  两个 prop。阅读器每次挂载（右栏 details/PDF 切换、阅读视图与右栏切换）
  不再为读一个布尔值发一次 `config:get` 并在主进程同步解析整个
  `config.json`；偏好写也不再藏在 state updater 里，避免开发模式下一次
  手势落两次盘。冒烟的具名 `reportFailure` 计数因此由 8 降到 7，
  `FAILURE.continuousPreference` 仍是失败通道的合法名字。
- **同一命令两个入口说同一句话**：`src/lib/exportFormatTitles.ts` 给
  BibTeX / RIS / EndNote XML 三个格式一份标签与整句 `title`，忙时统一答
  「上一次导出还在选择保存位置…」。`Toolbar` 的导出卡与批量条
  `batchExportItems` 共用它，批量条的 `MenuButton` 补 `busy={saving}`、
  三个项补 `disabled`，保存对话框开着时不再静默 no-op。另收口三处同类
  缺口：`BatchEdit` 接上 `useVeilArm` 并只认 veil 自身的按下，
  `PaneBoundary` 的全尺寸恢复卡也调 `onRetry?.()`，
  `NotesView` 的「复制列表」共用窗格级 `copying` 门与
  `IPC_STATUS_TIMEOUT_MS` 上限。
- **冒烟里的旧版索引检查不再和后台建索引赛跑**：`indexAddedMany` 在空索引
  上收到 PDF 会自己起一次后台构建，它最后那次落盘曾恰好赶在 `smoke.ts`
  写下 `{version:1}` 之前，于是后面四条断言量到的是刚建完的索引而不是
  旧版表。现在写文件前先 `ftCancel()`、用 `ftStatus([]).building` 等到停、
  `ftClear()`，再用 `initFullText()` 丢掉缓存的偏移表，让下一次 status 真的
  读刚写下的文件；判据一条都没放宽，另加一条「检查开始时索引空闲」的断言。
- **一条作者／标签／组身份规则只有一份**：`splitPersonName.ts` 的
  `parsePersonNames(text, separator, transform?)` 给 BibTeX 的 `and` 与详情表单
  的 `;` 共用逗号或空格的判定，`untex` 只作用于切好的两个字段；
  `listText.ts` 的 `splitList` / `sameList` 给关键词、标签与 BibTeX keywords 共用
  切分与逐项比较；`ignoredGroups.ts` 的 `withoutIgnoredGroup` 让「恢复查重组」
  与查重面板用同一个排序 id 键。旧的各处内联副本会丢掉 `Doe, Jane, Q` 的
  `, Q`、把含 `|` 的标签误判成未改动而跳过云端 PATCH、用 `' '` 而非 `'\0'`
  作分隔符。`hitGroups.ts` 的 `shownHitCount` 也让两张命中目录共用四条的折叠上限。
- **行内句子与固定词表按自己的输入重算**：`folderRowLabels.ts` 的
  `createFolderLabelCache()` 按文件夹对象与翻译器缓存四句话，
  `FolderTree` 每次筛选按键／拖拽换目标不再逐行插值；`scopeOptions.ts` 与
  `docTypeOptions.ts` 把两个 `<select>` 的全部标签挂到语言，
  `FullTextView` 的跳过提示与 `App` 批量条的文件夹 `<option>` 各挂到自己的输入。
- **忙碌不只写在文字里**：没有本地 PDF 时的下载与导入授权文件按钮、
  失败横幅的「重试同步」补 `aria-busy`；候选元数据框的 `aria-busy={saving}`
  从每一条候选行移到 `.cand-box` 容器，读屏不再听到 N 个忙碌区域。
- **新纯规则进白名单，过期源码串判据同轮跟齐**：`tsconfig.node.json` 的显式
  文件清单补 `listText.ts`、`folderRowLabels.ts`、`docTypeOptions.ts`、
  `scopeOptions.ts`；`tests/one-rule-per-answer-and-language-bound-options.test.ts`
  把新规则与旧内联表达式逐值对照（双语、计数翻译器、形状网格），
  另更新 5 组被改写的源码串判据。

- **清空索引时后台追加也要停**：`ftClear()` 在一次大批量导入的 `ftAdd`
  期间到达时只置 `cancelled` 与 `deferred = 'clear'`，而追加循环既不查
  `cancelled` 也不在 `finally` 复位它：`ftCancel()` 只看 `building`，进度条
  也不把追加算作 building，于是「删除索引」看起来毫无反应，剩余每篇 PDF
  仍被 stat、pdf.js 抽取并写进马上要被截断的语料。`ftAdd` 现在在批次边界
  `if (cancelled) break`，`ftCancel()` 改看 `building || busy`，复位放在
  `applyDeferred()` 之后、最后一次写盘之后，别把 `deferred` 的答复一起丢掉
  （`tests/one-label-table-per-card-and-shared-index-windows.test.ts` 的接线护栏）。
- **两个批处理共用一张「哪些 PDF 要读」的答案**：`shared/indexBatchRules.ts`
  的 `pickIndexBatch()` 把 `stat → 缺席 → 同一文件 → 待读` 收成一条规则，
  `ftBuild` 与 `ftAdd` 各只保留自己的记账（进度、跳过样本、检查点），
  `strictPath` 是追加独有的重命名判定，仍走 `sameIndexedFile`。改动窗口或
  缓存判定必须改这一处，而不是只改一个索引。
- **两个索引的近匹配窗口也是一条规则**：`src/lib/nearWindowRules.ts` 的
  `nearSpansInWindows()` 收掉 `fulltext.ts` 与 `refsindex.ts` 逐字相同的
  `nearIn` 闭包与三个常量；锚点仍由调用方按各自的边界挑选（全语料拒绝
  两字锚点，参考文献缓存靠每篇窗口上限封顶），别把这两条差异合并。
- **浮层卡与命中目录的句子按自己的输入只答一次**：`src/lib/pickerLabels.ts`
  的三张表挂 `[t]` / `[counts, t]` / `[sort, t]`，`src/lib/hitRowLabels.ts`
  与 `noteRowLabels.ts` 的 `noteRowStaticLabels()` 分别服务两张命中面板与
  标注行；带 `{n}` 的两句按数字缓存。工具条每次搜索按键重渲染浮层卡，
  旧写法为此付近百次词典查表，命中面板一页付约两百次。
  `src/lib/keyboardScope.ts` 的 `isActivationKey()` 同时给六个
  Enter/Space 处理器补上 `e.repeat` 门与子元素判定。
- **触控清单补进搜索范围下拉**：`.search-wrap > .scope-select` 与
  `.cite-box select` 同组只给 `min-height: 44px`，不套 `min-width`，
  否则 84px 的下拉会顶开搜索框的 flex 行。批量条「移入回收站」补一句
  可恢复且会先确认的 `title`，`fullTextStatusLines.ts` 的休眠字面量
  `?? 3` 改回 `DEFAULT_FT_PAGES`，`TrashedDocPanel` 复用 `detailsForm.ts`
  的作者行与 DOI 规则，`ImportView` 的头部统计句是 `title` 与文本同源。

- **一批工作只有一条「什么时候播报」的规则**：`shared/progressSteps.ts` 的
  `progressEvery` / `progressEveryCeil` / `shouldPublishProgress` /
  `shouldPublishIntermediateProgress` 收掉六个批次各自手写的步长与取模。
  云批次、PDF 导入、下载池、改名 stat/apply 两趟与 BibTeX 导入现在共用
  截断步长；只有标注同步因「结果句另说」用向上取整与只报中间态的版本。
  `shared/renamePlan.ts` 保留自己的 64 步预算但改成薄包装，
  `src/lib/importPdfBatch.ts` 只做 re-export。改节奏要改这一处和各自预算，
  而不是只改一个循环。
- **进度数的是完成数，不是刚结束那一项的序号**：`runStoppableBatch` 按序号
  派工、按完成顺序回答，旧版 `ImportView` 在 `finally` 里 `setProgress(index + 1)`，
  三泳道下「导入中 8/20」会退回 5/20，甚至二十条都写完仍停在 7/20。
  现在 `done++` 后由 `shouldPublishProgress` 决定一次发布，停在中途也只报到
  真正写完的条数。禁用按钮上的计数另有一句 `sr-only` 的 `role="status"` 播报，
  读屏不会漏掉这个变化；可见文案一个字未动。
- **查重窗格也有边界**：`DupesView` 改 `memo`，App 侧五个内联箭头收进
  `panes` 的固定 delegate。合并那一百二十行仍在 App，但经
  `mergeDupesLive` 这个 live ref 转发，所以 delegate 身份不变而闭包始终最新；
  拆这块时必须保留 live ref，否则每次索引进度推送、方向键与字号切换都会
  重画整个查重窗格和四十组行。两份以 `onMerge={async (g, keeper) => {`
  为锚点的源码串护栏已改成以 `mergeDupesLive.current` 为锚点。
- **一条标注属于哪几页只有一个答案**：`src/lib/annotationPages.ts` 的
  `annotationPages(a)` 同时服务 `PdfViewer` 的覆盖层索引与标注页尺寸集合。
  旧索引用 `pos` 且以 `page` 兜底，尺寸集合只走 `pos`，所以纯本地的旧高亮
  会被画在一页从未量过高度的纸上，连续列换论文时那块墨迹就消失。现在
  重复位置收敛、非正整数页码丢弃（原来只是永远取不到的 `undefined` 键），
  两处 memo 的依赖与形状不变。改这条规则要同时改两处调用与逐值对照测试。
- **标注窗格的行边界与一次性句子**：`NotesView` 的行收进同文件的
  `memo(NoteRowView)`，`noteRowLabels.ts` 的 `createNoteRowLabelCache()` 按
  `NoteRow` 对象身份 + 翻译器 + 注入的标签规则缓存三句话（弱表随过滤结果
  一起回收）。剪贴板门、具名天花板、闪现与卸载检查留在窗格的
  `copyRow` 稳定委托里，行只交原始值与稳定 delegate。此前筛选框按一次键、
  「已复制」闪现一次、每 300ms 一次索引进度都会重画整窗几十行。
- **没有答案的筛选和没有播报的复制都不算完成**：`NotesView` 空态在有条件
  时给「清空这些条件」按钮，一次清空 `q` 与 `onlyNotes`；复制成功那句
  「已复制」另有 `sr-only` 的 `role="status"` 播报，因为按钮自身改文案时
  读屏不会重读已经离开的元素。两者都复用既有词典键与 `.ft-empty-action`
  / `.sr-only` 样式，没有新增视觉令牌。
- **一处高亮与详情窗格的两张行表终于各有一道边界**：
  `src/lib/annotationOverlay.ts` 的 `overlayHitLabel` / `overlayHitBounds` /
  `overlayHitStyle` / `overlayHitKey` / `sameOverlayHit` 服务
  `PdfViewer` 同文件内的 `memo(OverlayHit, sameOverlayHit)`，单页与连续列
  两处 map 共用 `overlayHit(a, r, i)`。云端标注的 `pos` 每次 render 都被
  `rectsFor` 换成全新的 Rect 对象，所以普通 `memo` 只护得住本地标注，
  必须按四个数字逐值比较；`title` 与 `aria-label` 也不再各查一次「高亮」。
  `setSel` 关着当前文献 id，故 `selectAnnotation` 由 `setSelLive` live ref
  转发，delegate 身份不变而闭包最新。按键改走 `isActivationKey`，长按不再
  反复选中同一块墨迹。
- **详情窗格的行由一个字段和一个候选回答**：`src/lib/detailsRowFacts.ts`
  的 `fieldInitialValue` 同时服务 dirty 检查与输入框的 `value`（旧写法两次
  内联 `raw == null || raw === ''`，漂移会让保存按钮为看不见的改动亮起），
  `candidateRowMeta` 收掉年份与来源两段 JSX，`candidateRowLabel` 收掉
  `aria-label` 里的条件句。`memo(CandidateRow)` / `memo(AllFieldsRow)` 只收
  原始值、布尔值与稳定 delegate；`applyCandidate` 经 `applyLive` 转发，
  `setFieldEdit` 用函数式更新，不在箭头里捕 `fieldEdits`。此前面板虽有
  `memo`，自己九个按键驱动状态仍会在每敲一个字时重画几十行字段与候选。
- **未保存的那一行会自己说话**：`.all-fields-row[data-edited='true']` 用
  `inset` 阴影与 `--accent-soft`，不占宽度、不改 `9rem / 4rem` 栅格，
  输入框的 `title` 经 `fieldRowTitle` 换成「此字段有未保存的改动」；
  滚动「全部字段」时底部的「保存到云端」不在视野内，行内标记是唯一提示。
- **阅读窗格的按键只有一张表**：`src/lib/readerKeyNavigation.ts` 的
  `panePageForKey` 回答「这个键要第几页」，`null` 表示不接管；README 承诺的
  `←→` 里 `←` 原先没有分支，而 `→` 在连续列还违背「方向键交给浏览器」的注释；
  现在单页模式两个方向都翻页，连续列四个方向键一律交给浏览器做小幅滚动。
  `goPage` 负责夹到真实页数，所以规则不夹也不读 repeat（按住 PageDown 连翻是
  一种读法）。`.pdf-pane` 的 `aria-keyshortcuts` 与 README 用同一份清单。
- **打不开的外链不是打不开的 PDF**：页内链接的 `runAcknowledgedAction`
  报给 `setMsg`（可关闭的 `.pdf-msg`），不再报给 `setErr`。`setErr` 换掉的
  是整棵阅读器，还会把「重试打开」指向重新解析 PDF；一条失效 URL 不该带走
  页码、缩放、查找与标注侧栏。
- **连续列的绘制记录跟着 pdf.js proxy 走**：`forgetPaints` 的 effect 依赖
  `[o.docKey, pdf]`。`docKey` 是文件路径，「重试打开」和两条指向同一份本地
  PDF 的文献都会换 proxy 而不换路径，旧记录会让新 canvas 一页不画。
  `drawTextLayer` 失败时 `painted.current.delete(n)` 并把异常交回
  `repaintVisible` 的失败通道：旧写法已记为画过，「重试绘制」命中幂等门
  清掉横幅却什么都不重画；记录仍须在 await 之前设，否则同一次文字层读取
  期间的第二轮 repaint 会在同一个 layer 上画两遍。
- **详情窗格的三棵元素树与一道文件夹闸门**：`sourceLinkNodes` /
  `folderChipNodes` / `folderOptionNodes` 各自 `useMemo`，只挂在保存的记录、
  文件夹表、语言与 `folderBusy` 上；来源链接的 JSX 形状留在 `DetailsPanel.tsx`
  里，`document-source-links.test.ts` 的源码串判据不变。文件夹归属的 PATCH
  由 `folderActionLive` live ref 转发 `toggleFolder`，`raceWithTimeout` 给
  `IPC_CLOUD_ACTION_TIMEOUT_MS` 的天花板，`folderBusy` 门住重复点击并让
  chips / select 禁用、`aria-busy` 与 `sr-only` 的「正在更新文件夹…」出声；
  `onToggleFolder` 的类型因此是 `Promise<void>`，改 App 侧接线时别改回 `void`。
- **浅色主题的文字另有一支色**：`--accent-text` 在暗色等于 `--accent`，
  浅色是 `#175f9e`；`--accent` 仍归边框、焦点环与纸面环校准用。旧强调色
  `#1d6fb8` 在 primary 的 `--accent-soft` 上是 4.43:1、hover 4.11:1、
  active 3.71:1，都低于 13px 文字的 4.5:1；新值在最深的 `#c5dcf2` 上是
  4.70:1。所有 `color: var(--accent)` 已切到 `--accent-text`，
  `border-color` 保持原值，动主题时别把两者合并。
- **触控第五批**：`first-run.css` 的 coarse 块给 `.pdf-find button` /
  `.meta-actions button` 两个方向 44px，给 `.pdf-find input` /
  `.field-select` / `.source-link` / `.technical-details > summary` /
  `.flag-row label` 只给高度；原生复选框本身 24px（WCAG 2.5.8 下限），
  热区由 label 承担。新规则放在原 `overscroll-behavior-x` 组之后，
  四组以 `.pdf-bar,\n  .ann-box {` 为终点的源码串切片判据才不会读到
  `min-width: 44px`。
- **缩放作废的是位图，不是目的地**：`src/lib/continuousGenerations.ts` 的
  `createContinuousGenerations()` 把连续列原来一个 `gen` 拆成绘制代与文档代，
  `invalidatePaint()` / `paintIsWanted()` 回答「这次绘制还能不能写进屏幕上的
  canvas」，`openDocument()` / `claimJump()` / `jumpIsWanted()` 回答「这个待跳转
  还是不是当前这篇文献的」。旧写法里 `forgetPaints()` 每遇缩放都 `gen++`，
  而 `tryJump()` 拿同一个数挡住「旧文献的迟到页高」：恢复第 20 页时顺手转一下
  缩放轮，目的地就被丢掉，页码框写着 20、列还在顶上，下一次滚轮才悄悄改回 1。
  页高存在 PDF 点数里，所以缩放后重问一次 `pageTop` 即可，不需要作废跳转。
  `repaintVisible` 的成功与失败两个回调都改问 `paintIsWanted`，接线形状不变。
- **高亮手势认指针，不认鼠标**：`PdfViewer` 的 `onDown` / `onMove` / `onUp`
  与三个 `onPage*` 稳定 delegate 都收 `React.PointerEvent`，单页包裹层与连续列
  每个 `.pg-wrap` 的 `onMouse*` 换成 `onPointer*`，触屏因此能画同一条橡皮筋。
  `onDown` 里 `setPointerCapture` 并在 `onUp` 先释放，`pointerId` ref 挡住第二根
  手指把矩形重开；`onPointerCancel` 走 `onPageCancel`，只清橡皮筋、帧与捕获、
  不落高亮，否则一次被浏览器接管的触摸会让后续拖拽全被当作第二根手指拒绝。
  `.marking` 的 `touch-action: none` 只在开启高亮工具时阻止浏览器
  把正在画的那一页平移走，关掉工具列照常滚动，鼠标文本选择不受影响。
  冒烟的 `mouseUpOnPage` 驱动因此改发 `PointerEvent('pointerup')`：JS 派发
  `MouseEvent` 不会让 Chromium 补出 pointer 事件。
  `tests/identity-writes-stable-page-props-and-watched-runs.test.ts` 的手势护栏
  已跟着改成 `onPointerUp={onPageUp}`。
- **拖进窗口会新建一条文献**：无本地 PDF 且云端没有附件时的空态原先承诺
  「会按里面读到的 DOI / arXiv id 挂到这条上」，但 `doc:importPdf` 走的是
  `createDocumentFromFile`，返回的是一篇新文献；`ids` 只补进新记录的
  `identifiers`，不碰当前这条。文案现已改写为会新建一条，并给出给当前这条补
  本地文件的实际路径：放进设置里的 PDF 目录、按「作者 - 年份 - 标题.pdf」命名，
  再在设置里重选一次目录，由 `pdf:reattach` 按标题匹配。要真做成「挂到这条上」
  得先有把文件上传到既有 document id 的云端接口，不是改一句提示的事。
- **没有悬停的指针也能读引文卡**：`src/lib/citeTap.ts` 的 `createCiteTapController`
  与 `citeTapDecision` / `citeHoverTakesOver` / `citeTapBlocksJump` / `citeHotspotKey`
  把触点按下归成 `pin` / `replace` / `dismiss`，锚点是 `页码:标记:矩形` 的字符串而不是
  随时会被拆掉的 DOM 元素。旧链路里 Chromium 会把一次点击补成 `mouseenter` 加 `click`：
  卡片亮 260ms 就消失，读者还被送到参考文献页。现在第一次按下钉住卡片并挡住补发的
  click，第二次按下同一标记收起卡片并放行跳转，另一个标记换掉卡片，真正的鼠标悬停
  接管并清掉钉住状态。`closeCite` 是唯一的出口，钉住时 `dropCite` 不动 260ms 计时器；
  `cite` 变空的 effect 与只在钉住期安装的 `pointerdown` 捕获监听各自负责清钉，
  所以换页、翻文献、卸载都不会留下监听或孤立的关闭按钮。热点的三个 delegate 走
  `citeLive` ref 转发，`citeLayers` 的 memo 依赖与逐页缓存形状都不变。冒烟的
  `TOUCH_CITE` 只派发按下与兼容 `mouseover`，随后用 `PINNED` 轮询 `.cite-close`：
  `pointerdown` 是默认优先级的并发更新，在派发它的同一段 JavaScript 里读 DOM
  只会看到上一次悬停留下的卡片，不是钉住没有生效。
- **卡片上的「复制」只有一个答案**：`src/lib/citeCardText.ts` 的 `citeCardCopyText`
  把可复制的条目写成 `[序号] 正文`，一个标记对应多条就一行一条，pdf.js 文本层里的
  折行空白压成单空格，读不出序号或正文的条目直接丢掉。按钮走既有的
  `window.api.copyText` 与 `runAcknowledgedAction`，成功用 `setMsg` 报「已复制」，
  失败报「复制失败」；`clipboard:write` 的长度门仍在主进程。卡片自己的两颗按钮共用
  `.cite-open` 的 26px 基准与字号，coarse 下两维都长到 44px，关闭按钮只在钉住时出现。
- **三份计时器时钟收成一条**：`shared/clocks.ts` 的 `TimeoutClock` 与
  `realTimeoutClock` 是 `raceWithTimeout`、`createFlashMessage` 和
  `createProgressWatch` 共用的时钟；`ipcTimeout.ts` 仍以原名 re-export 类型，
  `flash.ts` 的 `FlashClock` 是别名，注入假时钟的十几份测试与 `REFS_BUILD_STALL_MS`
  的心跳行为都不变。唯一随平台变的一句是 `clearTimeout` 的 `ReturnType` 转换：
  web 工程下是 number，node 工程下是 `NodeJS.Timeout`，两者对规则都是不透明句柄。

- **一次拖拽只有一个指针拥有它**：`src/lib/dragPointer.ts` 的 `dragStartAllowed` /
  `dragPointerOwns` / `dragEndOwns` 是 `useDragX` 与两个窗格边、列宽手柄、列顺序手柄
  共用的边界。样式表早给 `.splitter` 与 `.col-grip` 写了 `touch-action: none`，但 hook
  一直在 window 上听兼容鼠标事件：触屏的 `pointerdown` 一旦 `preventDefault`，
  合成 mousemove 就没了；第二个手指既能改宽度也能提前结束拖拽，`pointercancel`
  也分不清是哪根手指。现在 `start` 记下 `pointerId` 并尝试 `setPointerCapture`，
  window 上的 `pointermove` / `pointerup` / `pointercancel` / `lostpointercapture` /
  `blur` 用同一个具名 handler 安装与移除，鼠标的无按键移动仍走原来的
  `if (!(e.buttons & 1))` 出口，按帧合并与 `body.resizing` 不变。冒烟的
  splitter、列宽、列顺序与「按下但没移动仍要排序」四组冒烟驱动因此从
  `MouseEvent` 换成带 `pointerId:1` 与 `pointerType:"mouse"` 的
  `PointerEvent`，判据一个没放宽；剩下两处 body 上的 `mousedown` 是关闭浮层用，
  不在拖拽链上。`click` 不是兼容鼠标事件，压住 `pointerdown` 不会吞掉列头排序。
- **第七批 coarse 触控只加不可见的命中区域**：`.splitter::after` 从
  `inset: 0 -2px` 扩到 `0 -19px`（7 + 38 = 45px），`.col-grip` 新增 `::after`
  用 `inset: 0 0 0 -37px`（37 + 7 = 44px）只往自己这一格里长，因为
  `.col-head > div` 有 `overflow: hidden`，往右伸会被裁掉。布局盒仍是 7px，
  鼠标窗口里冒烟量到的矩形不变。列头单元格原本约 25px 高，coarse 下补
  `min-height: 44px`，否则手柄只有 44 × 25；`touch-action: none` 与
  `user-select: none` 由原规则继续负责，指针所有权由 `dragPointer.ts` 负责。
- **系统时钟回拨不能让进度条装死**：`shared/indexedFileRules.ts` 的
  `progressAllowed` 在 `now < lastPing` 时直接答 true。两个索引的进度推送与
  检查点都读 `Date.now()`，NTP 校正、睡眠唤醒或手改系统时间可以让它在几分钟的
  构建里倒退几分钟，此后每个 beat 的 `now - lastPing` 都是负数，进度条、检查点
  和窗口盯着的心跳一起安静，而 PDF 还在被读。调用方只在返回 true 时写
  `lastPing = now`，所以一次播报就在新时钟上重新起算，不需要重启构建。
  同一毫秒的连续 beat 仍按原节流挡住，只有严格倒退才走新分支；旧表达式的
  正向逐值对照保留在 `tests/indexed-file-rules.test.ts`，倒退网格单独成例。
- **三张浮卡只有一套关闭规则**：`src/lib/popoverDismiss.ts` 的
  `createPopoverDismiss` / `popoverPointer` / `popoverPressCloses` /
  `popoverLeaveCloses` 是筛选、排序、列三张卡共用的判定，接线在
  `src/lib/hooks/usePopoverDismiss.ts`。旧写法只有 `onMouseLeave={onClose}`：
  Chromium 会把一次 tap 补成兼容鼠标事件，卡片刚打开就可能被合成的 leave
  关掉；手指也没有「离开」，点卡片外面关不掉。现在捕获期 `pointerdown` 对
  所有指针种类都在卡与锚点按钮之外关闭，锚点上那一次交给自己的 `onClick`；
  只有真正的鼠标 `mouseleave` 会关，`pointerover` 让混合设备上的鼠标拿回这条
  规则。`onClose` 是工具条的内联箭头，走 live ref 转发，监听只在卡片生命周期
  里装一次；打开卡片的那次按下发生在监听安装之前，不会自己关掉自己。
- **卡片跟着它量的两个盒子走**：`src/lib/popspot.ts` 除 `resize` 与捕获期
  `scroll` 外，再给 `anchor.current` 与 `card.current` 挂一个 `ResizeObserver`，
  回调走原 `schedule()` 并在 cleanup 里 `disconnect()`。字号快捷键改 `--ui-fs`、
  换语言改标签宽度、保存视图在列卡里加一行，都不发 resize 也不发 scroll，
  但按钮和卡片高度都变了；`position: fixed` 的坐标不跟着变就会与按钮错位甚至
  越出窗口。`sameSpot` 与逐帧合并保证尺寸回调没改坐标时不产生渲染循环。
- **看门狗放弃的那次索引不再假装完成**：`src/lib/refsBuildAnswer.ts` 的
  `refsBuildOutcome` / `refsProgressIsCurrent` 是渲染侧与主进程 `building` 门
  之间的边界。`watch.expired` 赢了 `Promise.race` 之后，App 的 catch 会补一次
  `window.api.cancelRefsIndex()` 让主进程停止读剩下的 PDF（已读前缀仍由它自己
  的 finally 落盘），`onRefsProgress` 只在 `refsBuildRef.current` 且仍在
  references 范围时写状态并 `beat()`；否则每 200ms 一次的事件会在进度条消失后
  继续重画整窗。主进程回答 `skipped: ['已有一次索引在跑']` 时不再当成一次
  完成的构建去读状态并清条，而是给一条「上一次索引还在收尾」的可重试状态行，
  词典里另有对应英文。
- **输入框与主进程上限只有一个答案**：`src/lib/inputCeiling.ts` 的
  `usableInputCap` / `clipInputText` / `atInputCap` / `inputCapMessage` 是渲染侧
  共用规则，接进 `Toolbar` 搜索框、`DetailsPanel` 的摘要与笔记、`BatchEdit` 的值。
  上限本身仍留在 `shared/ipcInputCaps.ts`：全文查询过 500 字时四个主进程通道返回
  空结果，界面看起来与「库里没有这个词」完全一样；笔记与 PATCH 字段超过
  `MAX_NOTE_TEXT` 时在保存时被拒，只留一句「笔记未保存，重试」。现在
  `maxLength` 挡住普通输入，纯规则挡住 IME / 恢复的配置值 / 程序化赋值，达到上限
  时输入框下方出现一句当前语言的上限说明并带 `role="status"`；工具条里是一个
  `已达上限` 小徽标加 `title` 与 `sr-only` 的整句，因为 `.toolbar` 的
  `overflow-x: auto` 会连带裁掉 `overflow-y`，挂在行下方的卡片会被剪掉；徽标
  `flex: 0 0 auto`，由 `min-width: 0` 的输入框让出宽度，行高不变。
- **划选高亮失败不再留下橡皮筋**：`PdfViewer.onUp` 的两个 `commitHighlight` 都要先
  问 pdf.js 页尺寸，失败时旧写法从 async handler 里抛出未处理拒绝，且清理语句在
  await 之后，`dragStart` / `dragBox` / `dragNext` / `setDrag` 全都不执行，下一次
  手势被残留的指针 id 拒绝。现在提交段包在 `try/catch/finally` 里，失败只写一句
  经分类的「高亮保存失败」状态行、原文只进 console，选区保留供重试，finally 无条件
  清理手势状态。`importPdfFiles` 的池尾同样补 catch，逐文件失败仍由原本的
  `summarizeImportAnswers` 逐名说明，不重复原始错误串。
- **全文状态只有一个发布口**：`src/lib/ftStatusShape.ts` 的 `sameFtStatus` 按界面真正
  读的字段比较，`skipped` 按数组逐项比、可选字段按屏幕上的空值归一；`useFullText`
  的 `publishFtStat` 用 ref 记住当前值，进度订阅、三个命令回答与启动期轮询都走它，
  返回的 `setFtStat` 也是它。构建循环每 300ms、`indexAddedMany`、`ftStatus()` 轮询
  各自新建对象与 `skipped` 数组，旧写法每次都让整窗重画；空闲库换个视图也不再为
  同一句话重画。`commandEpoch` 仍负责迟到命令答案，两者不互相代替。
- **第八批 coarse 触控与列头对比度**：`.update-prompt-acts button` 在
  `@media (pointer: coarse)` 里升到 44 × 44，卡片在窄窗本来就换行，几何不变；
  `.menu-note` 补 `overflow: hidden` + `text-overflow: ellipsis`，与 `.menu-item`
  同规则；`DocTable` 排序列头文字从 `--accent` 改 `--accent-text`，浅色 wells 上
  对比度由 3.707~4.435 提到 4.703~5.626，underline 的 `boxShadow` 仍是 `--accent`。
  设置快捷键表补 `Shift + F10 / Menu`，批量栏「复制引文」补 `Ctrl+Shift+C` 提示，
  两处都是把已有行为说出来，不新增按键路径。

- **一次性的系统外观读取不能再盖掉更新的推送**：`src/lib/themeAnswer.ts` 的
  `createThemeAnswer()` 把答案分成「活订阅」与「一次性读取」两类，`observe()`
  永久作废读取，`read()` 只在没有活答案时接受，`dispose()` 也封住迟到答案。
  `useConfig` 原来只有 `dead` 一道卸载门，注释却承诺了不会覆盖更新的外观：
  `getSystemTheme()` 是 IPC 往返，而 `onSystemTheme` 与 `prefers-color-scheme`
  能在同一帧先答，随后落地的旧读取会把 `dark` 连 `accent` 一起写回去，
  窗口在 OS 切主题后自己又跳一次色。
- **查找答案属于一个词加一篇文献**：`findScan.ts` 的 `ScanAnswer.epoch` /
  `answerMatches()` 与 `start(question, epoch)` 让 `answerHits` / `answerBusy`
  多认一代文档；`usePdfFind` 在 render 期按 `docKey` 推 `docEpoch`（不是放在
  doc effect 里，effect 前的那次提交正是错框画上去的那次）。库检索词在换论文时
  会被重新应用，词没变，于是 250ms 防抖期间旧论文的蓝框、命中数与光标全落在新 PDF 上。
  不传 epoch 的调用方与旧测试形状不变，`cancel()` 仍只作废不写空答案。
- **参考文献建索引的进度也有渲染上限**：`refsBuildAnswer.ts` 的
  `refsProgressShouldRender` 是 `shared/progressSteps.ts` 缺的第六个调用方，
  App 的 `onRefsProgress` 只在步长或末次时 `setRefsProgress(p)`；主进程每 200ms
  一个新对象、几千篇跑几分钟，旧写法为此重画整窗上千次。心跳的
  `refsBeatRef.current?.()` 必须留在门外，90 秒看门狗要看见每一次 beat。
- **只有带命中的页才量字形**：`src/lib/findLayerMeasure.ts` 的
  `shouldMeasureFindLayer` 按页扫描索引与检索词决定是否调 `findLayerRects`；
  连续列对每个挂载页都要一次 `findMarks`，旧写法为此逐页遍历 `.tx` 字符并用
  `createRange()` 强制布局，一次状态行推送就付 O(挂载页数 × 页字符数)。
  规则单独成文件是为了不把 DOM 类型带进 node 项目。
- **最后一个鼠标形状的窗口出口**：`RowMenu` 的捕获期 `mousedown` 换成
  `pointerdown`，`MenuButton` 与它共用 `popoverPressCloses`；长按触发的
  `contextmenu`、笔和被滚动取消的 tap 都不产生兼容鼠标事件，菜单曾因此悬在表上
  没有出口。`<RowMenu>` 另加 `docId:x:y` 的 key，长按另一行重开时不再沿用
  上一次捕获的 `opener` 与 active index。冒烟两处关闭驱动改发 `PointerEvent`，
  另加触屏与鼠标各一条真机判据。
- **四次标注表读取只有一代答案**：`src/lib/annotationAnswer.ts` 的
  `createAnnotationAnswerEpoch()` 复用 `commandEpoch.ts` 的计数器，App 的挂载读、
  写入突发后的防抖读、`openNotes` 与删除失败后的补读都在读开始时 `claim()`，
  `.then` 只认 `isCurrent(mine)`，卸载 `invalidate()`。旧计数器只在挂载与卸载自增，
  四条通道共用一代，慢的防抖答案会盖掉刚打开标注窗格时读到的新表，让导出菜单
  说没有可导出的高亮。`openNotes` 的 `setView` 仍只由视图门决定，不能被读取代拦下。
- **连续列的每个包装层有一道行边界**：`src/lib/continuousPageFacts.ts` 的
  `continuousPageBox` 与 `sameContinuousPage`，`PdfViewer` 同文件内
  `memo(ContinuousPage, sameContinuousPage)`，父层只传页码、高宽、marking、是否
  在窗口内与一份每 render 新建的 `contPageContent`。比较器对未挂载行完全忽略内容包，
  对挂载行按内容包身份重画；缩放改高宽因此仍能到达每一行。此前滚动一页、敲一个字、
  一次进度推送都会重建整篇长论文几百个 `.pg-wrap` 与 `.pg-box`，DOM 形状与
  观察器读到的盒子不变。
- **第十批 coarse 触控**：触屏没有 hover，`first-run.css` 让 PDF 外链的 `↗` 与
  库内链接的 `库内` 短标签常显，读者在按下前就知道会跳到哪里；鼠标窗口的
  hover-only 规则与所有测量矩形不变。

- **第九批 coarse 触控与失败恢复**：`first-run.css` 给首次运行向导里从没声明
  26px 基线的四个控件补 44px 高度，`.copyable` 用 `inline-flex` 才能在不撑破
  句子的前提下接受高度；`PdfViewer` 的 `ResizeObserver` effect 依赖补 `err` /
  `openRetry`，`err` 会卸载整棵 `.pdf-pane`，「重试打开」成功后观察器原本仍盯着
  脱离文档的节点，fit-width / fit-page 就此停在旧比例而按钮看着还是激活的。
- **引文卡跟着它量的那个标记走**：`src/lib/cardSpot.ts` 的 `createCardSpotter`
  多一个 `follow()`，与 `resize()` 同一条规则：从新的盒子重算坐标，标记随页面拆掉
  时 `onGone()` 关卡，而不是挂在旧坐标上。`useCiteCard` 把 `resize`、捕获期
  `scroll` 与挂在 `cite.anchor` / 卡片上的 `ResizeObserver` 都接进同一个
  `createFrameSchedule`，`spotState` 保证坐标没动时不重画。此前 `.pdf-body` 只有
  `onWheel` 会关卡：手指滚连续列、拖滚动条、字号快捷键与换语言都不发 wheel，
  钉住的卡留在旧位置，标记已经滚出窗口也不消失。鼠标窗口的 `onWheel` 出口与
  冒烟量到的矩形不变。
- **看门狗的心跳只在快到期时才重上发条**：`shared/progressSteps.ts` 的
  `heartbeatRearmDue` 是时间侧规则，与已有的计数侧规则并列；`shared/clocks.ts` 的
  `TimeoutClock` 多一个可选 `now`，假时钟因此停留在自己的虚拟时间上。
  `createProgressWatch` 的 `beat()` 只在用掉半个 `stallMs` 后重设定时器：主进程
  每 200ms 一次进度，90 秒预算下几分钟的构建原本要清设上千次定时器，而每次
  重设只把期限往后挪 200ms。跳过重设时距离旧期限至少还有半个预算，正常长跑
  不会被误判成停住；系统时钟回拨立即重设，与 `progressAllowed` 同一条纪律。
- **第十一批 coarse 触控**：`.cite-open` 是 `.cite-row` 里的行按钮，不在第六批
  覆盖的 `.cite-pop-head` 里，触屏上仍是 26px 的「打开」。补 44 × 44 与
  `align-self: center`，不撑破 460px 卡片，也不拉动折行参考文献的基线；
  鼠标窗口的尺寸不变。
- **迟到的绘制与页高不再落到新论文上**：`src/lib/continuousPaintAnswer.ts` 的
  `mayCommitPaint` 与 `mergeMeasuredSizes` 是同一件事的两次落地。`forgetPaints()`
  只能取消它认识的 render task，取消不了还在飞的 `pdf.getPage()`；旧论文的那一次
  醒来会把位图、文本层和 `page:scale:dpr` 的绘制记录写进新论文的 canvas，新论文
  自己的 repaint 再撞上同一把 key 直接跳过，于是上一篇文章的墨留在整列上，没有
  横幅也没有可重试的入口。`paintPage` 现在收下 `repaintVisible` 发出去的绘制代，
  在 `getPage`、`task.promise` 与文本层失败三个出口都问 `mayCommitPaint`（绘制代、
  是否还活着、canvas 是否仍挂载），失败时的 `painted.delete` 也只在当代执行，免得
  删掉新论文刚写下的记录。页高是同样的形状：重置 effect 清了 `sizes` 与
  `measuredRef`，但十六页一批的 `Promise.all` 落地后仍把旧高度写回空表，而前缀和
  只在 `sizes` 变成空对象的那一次渲染重置，之后只 append，几何再也不会自己纠正。
  `PdfViewer` 的 `sizeScope` 用 `doc.id:openRetry` 作代际，`sizeOf` 与 `sizeOfBatch`
  都走 `mergeMeasuredSizes`，接受与否在 updater 内部再读一次代际，因为 React 可能
  比排队的 promise 更晚才执行它。非有限高度现在被丢掉，是有意的断裂：
  `extendPageTops` 本来就拒绝它，留在表里只会让 fit 与跳转拿到 NaN。
- **懒加载页的身份跟着 PDF 代理走**：`src/lib/lazyPageScope.ts` 的
  `createLazyPageScope` / `sameLazyPageIdentity` / `lazyPageDocKey` 把路径与 pdf.js
  代理合成一个带代际的不透明 id，`useLazyPdfPages` 在 render 期 `observe()`，复位
  effect、`ensure` 的 `read` 与 `createLazyPages` 的 `render` 都认它。此前复位只认
  `docKey`，`PageAnswer.doc` 传进去又被丢掉：「重试打开」与两条指向同一本地 PDF 的
  目录行都会换代理不换路径，于是 `known` 里旧论文的链接与 `[n]` 标记、没被清掉的
  参考文献列表和 `isClaimed` 的整页跳过一起留在新 PDF 上。epoch 让 A → B → A 不与
  从未离开 A 混淆。鼠标窗口、连续列的扫描形状与 `createLazyPages` 的 `invalidate()`
  卸载清理都不变。
- **标记滚出窗口的卡片不再贴边**：`src/lib/cardSpot.ts` 的 `anchorInView` 是
  `createCardSpotter` 的第四个出口，和标记被拆掉走同一条规则：只有 `follow()` 与
  `resize()` 这类「移动后的读数」才问可见性并 `onGone()`，`measure()` 仍按旧规则
  从打开它的标记量起。首次读数故意不判视口：一次按下或 hover 就是读者刚刚选中
  那个标记，同一个 commit 里把卡藏起来会像这次按下没生效，而且被滚动容器裁掉、
  矩形落在窗口之外的标记也能由程序化事件打开。上一轮让钉住的卡跟着标记重算坐标，但
  标记还在 DOM 上、只是被手指滚出视口时，`spotFor` 只会把卡夹到窗口边缘，卡上
  仍写着读者已经看不到的那条引文，还留着会跳去别处的「打开」。判定是「完全出界」
  而不是「部分被裁」：窄窗边缘露出一半的标记仍算在看，卡要照常从它量起。
  `usePopSpot` 的工具条卡不走 `createCardSpotter`，窗口矩形与 hover 出口不变。
- **迟到的全文状态只有一个发布口**：`src/lib/ftStatusRead.ts` 的
  `createFtStatusReadEpoch` / `ftStatusReadMayPublish` / `ftStatusReadMayReportFailure`
  接进 `useFullText` 的 `publishFtStat` 与 App 的 `readFtStatus`。四条门（范围选择器、
  空态捷径、状态重试、设置页改页数）都在读**开始**时 `claim()`，进度订阅每发布一个
  真正不同的状态就 `observe()`，卸载 `invalidate()`；旧写法让建索引前发出的慢读取在
  进度之后落回「没有索引」，且把视图门放在**答案**上，于是从设置页保存新的全文页数
  （会作废索引）之后的状态刷新被整条吞掉，状态栏仍说索引完好。现在视图门只管
  全局错误横幅，设置页用 `{ outsideView: true }` 显式豁免；`sameFtStatus` 仍负责
  同形状的推送去重，两者不互相替代。
- **导出菜单一次遍历与一条订阅**：`src/lib/exportAvailability.ts` 的
  `exportAvailability` 把原先两个 `some` 合成一趟带提前退出的遍历，`noteIds` 与
  `annDocIds` 仍各自按自己的输入做 `useMemo`；筛选视图每敲一个字就换身份，几千行
  被走两遍只为两个灰掉的菜单项。`src/lib/exportRunLife.ts` 的
  `createExportRunLife` 收住「带走整个库」唯一的 `onLeaveProgress`：卸载 `dispose()`
  与 invoke 的 `finally` 里 `retire()` 谁先到都只摘一次监听，`install()` 在树已消失时
  立刻摘掉刚建好的订阅并挡住后面的复制，长链路里每一处状态写入都先问
  `mayReport()`；`revive()` 供 StrictMode 二次挂载复用同一个控制器。
- **第十二批 coarse 触控**：设置页「启动时」「同步时」两个复选框决定软件会不会
  在无人照看时下载成千上万份 PDF，触屏上却仍是 16px 原生方框加一行高的句子。
  `.set-check` 给 44px 高度且允许折行，方框按第五批 `.flag-row` 的同一尺度取
  WCAG 2.5.8 的 24px；鼠标窗口里 `width: auto` 与 `flex: 0 0 auto` 不变。
- **详情动作的迟到答案只谈它出发时那一行**：`src/lib/selectionScope.ts` 的
  `createSelectionScope` 复用 `createDocumentScope` 的「值 + 代次」规则，
  `selectionAnswer` 把两件事分开回答：库表改动无论当前选中是谁都要落地，
  但清掉选中和说「这条还在库里」只属于当前那一行。App 在 render 期
  `selScope.current.switchTo(selId)`，两个 callback 在首个 await 前取 `epoch()`。
  此前确认框关闭后 `trashDoc` 还能在途 60 秒且表格已可点击，A 的答案会
  `setSelId(null)` 关掉 B 的详情窗格，并把 A 的失败说成 B 的失败；`addToFolder`
  的全局错误行同样落在 B 的上下文。切换后的错误改说论文标题，
  不再用「这条」；A → B → A 因代次不与「从未离开 A」混淆。
- **剪贴板门是真的窗格级**：`src/lib/clipboardGate.ts` 的 `createClipboardGate`
  用 `claim` / `release` 把按下与 React 提交 `copying` 之间的那一回合也挡住；
  `NotesView` 的 `copyRow` 与「复制列表」共用它。此前 `copying` 看着是全窗格的门
  （行按钮、列表按钮、`aria-busy` 都读它），却只有行复制会置位：一次几千行的
  列表复制在 8 秒上限内不显示任何忙态，再按一次或按任一行的「复制」会发第二次
  `copyText`，剪贴板最后落下的是竞速赢家，`role="status"` 却播报另一份内容。
- **原生 `title` 有了触屏等价物**：`src/lib/tooltipPress.ts` 的
  `createTooltipPress` / `tooltipPressIsEligible` / `tooltipPressWithinSlop` /
  `tooltipBox` 与 `src/components/TouchTooltip.tsx` 的一个委托捕获监听，给长按
  500ms 的控件显示 4 秒的 `.touch-tooltip`。几百个密集控件靠 `title` 解释自己，
  而手指没有 hover，Chromium 也不把 tap 合成 `title`。只对非鼠标指针装计时器，
  监听只观察、不 `preventDefault` / `stopPropagation`，气泡 `pointer-events: none`
  且带 `role="tooltip"`；普通 tap 在 500ms 前抬手即清掉计时器，滚动、缩放、
  第二根手指、键盘与卸载共用一个 `invalidate()` / `dispose()` 出口。
  鼠标窗口的 DOM 与量到的矩形都不变：没有长按就不渲染任何节点。
- **迟到的全量快照不再抹掉本机改动**：`src/lib/librarySnapshot.ts` 的
  `createLibrarySnapshotReads` / `snapshotDocsAnswer` / `snapshotFoldersAnswer` /
  `snapshotLibraryAnswer` 与 `useLibrary` 的 `refreshLibraryFromCache` 是同一件事的两次落地。
  改本地 PDF 文件名与两处批量撤销原本都以 `setLib(res)` 收尾，那是主进程在**读取发出前**
  拍下的整份 `library.json`；这段时间里打星、恢复一条、改文件夹归属只写在 React 状态里，
  答案落地就把它们整表换掉，屏幕还会与磁盘不一致到下一次全量读。现在 `commitLib` 记下
  每一次本机写入并同步 `libRef`，读在发出时 `claim()`，`needsReconcile` 为假就直接用答案，
  为真才按 `started` / `proposed` / `current` 走与主进程 pull 同一份 `reconcileSyncWrite`
  （两张表各一次，删除集合由 `reconcileTrashIds` 从两张表推出来，不去问 `GET /trash`）。
  两个重叠的读都按落地时刻的表做合并，谁先谁后只决定双方都没碰的字段；`dispose()` 只拦住
  卸载后的答案，StrictMode 二次挂载由 `revive()` 复原。启动读缓存与 `applyPull` 的路子不变。
- **四个模态的遮罩认指针按下**：`AskDialog` / `ConfirmDialog` / `BatchEdit` / `Settings`
  的 `.modal-veil` 与内层 `stopPropagation` 共八处 `onMouseDown` 改 `onPointerDown`。
  触屏没有 `mousedown`，Chromium 只在判定一次 tap 完整结束后才补发兼容鼠标事件；长按、
  被手势打断的按下都不会补发，于是点遮罩关不掉包括不可恢复操作确认框在内的四个模态。
  `useVeilArm` 的 300ms 上膛门与四处 `canDismiss()` 条件逐字不变，鼠标窗口的 DOM 与
  关闭行为也不变。`useVeilArm.ts` 的说明同步改成指针按下。
- **两处复制共用一个门**：`src/lib/clipboardGate.ts` 的 `createClipboardGate` 现在也接进
  `PdfViewer.copyCiteItems` 与 `SetupGuide` 的 Redirect URL 复制。引文卡的「复制引文」和
  引导页的 `copyable` 都在第九批、第十三批 coarse 里放大到 44px，手指连点很自然；此前
  两次 `copyText` 可以并发，`已复制` 与 `复制失败` 按落地顺序互相覆盖，剪贴板里的却是
  另一份。引文卡补 `disabled` / `aria-busy`，引导页补 `aliveRef`，避免授权成功后组件卸载
  而迟到答案写进下一屏；两者都在 `finally` 里 `release()`，失败照样能重试。
- **第十三批 coarse 触控**：`.notes-only` 是标注窗格唯一够不着的筛选开关，导入预览的
  `.folders > .trash-row` 要求读者在几千条 BibTeX 行里逐条勾选，两者仍是 16px 原生方框。
  按第十二批 `.set-check` 的同一尺度给 44px 行高与 24px 方框；导入行用
  `.folders:not(.trash-list) > .trash-row` 收窄，免得碰到回收站被虚拟表量到的行高和查重
  分组里的嵌套行。鼠标窗口的 `width: auto`、省略号与折行基线都不变。
- **表头跟随滚动只在值变了才写**：`librarySnapshot.ts` 的
  `shouldSyncHorizontalScroll` 让 `DocTable` 的 `onScroll` 先比一次再给 `.col-head`
  赋 `scrollLeft`。惯性滚动一帧能送来多个事件，每次赋值都强制一次布局，还叠在虚拟表的
  重排上；一百个同值事件现在只写一次。答案仍是同一帧同步给出，冒烟的
  `header follows the rows when the table is wider than the pane` 不需要加等待。

- **全量同步的进度只按读者看得见的数字重画窗口**：`src/lib/syncStatusPush.ts` 的
  `syncStatusShouldPublish` / `createSyncStatusPublisher` 接在 `useLibrary` 的
  `onSyncStatus` 门口。主进程 `collectPaged` 每 100 篇文献推一次 `sync:status`，
  5,691 篇的一次全量拉取就是 57 次 `setStatus`，每次都要跑一遍 App 的整棵渲染树；
  启动时的静默拉取走同一条通道，于是大库每次启动都付这笔与库大小成正比的成本。
  现在 `documents` 阶段只放行首个正数、倒退的计数与每 500 篇一次的台阶
  （`SYNC_STATUS_COUNT_STEP`），其余阶段、`message` 变化与 `done` / `error` 一律照旧放行，
  `syncIdleDelayMs('done')` 的 12 秒退场计时器与冒烟轮询窗口不动。发布器记住的是
  **上一次真正到达 React 的状态**，被压掉的推送不参与下一次比较，台阶因此不会被连跳。
  英文与中文状态行、失败横幅、启动标注同步的接线都不变。
- **三个等待中的动作各有一道有名字的天花板**：`src/lib/actionAnswer.ts` 的
  `cloudActionAnswer` / `localCacheAnswer` 把 `raceWithTimeout` 的两类错误收成一份纯规则。
  `purgeTrashed` 与 `readmitDoc` 各自 await 一次没有时钟的云端 `invoke`，前者还压着
  `actionGuard` 的全局布尔——一次挂住的 DELETE 会让选 PDF 目录、全量同步与回收站其余
  破坏性动作永远收到「还在进行中」，且确认框已关、没有失败行也没有重试；后者让批量删除
  的撤销与半完成合并的回滚既不落地也不报错，尽管批量池里的同一个 `restoreDoc` 早有上限。
  `refreshLibraryFromCache` 则被重命名与两处批量撤销 await 着，丢掉的 `library:load`
  通道同样锁住它们。云端走 `IpcTimeoutError`（`classifyActionFailure` 归为 network，
  说「检查连接」），本地全表读走 `unresponsiveIpcError`（中性，说「稍后重试」）；
  两者都不能取消 `invoke`，`Promise.race` 仍给迟到答案挂着处理器，调用方原有的
  代际门与 `friendlyError` 逐字不变。
- **分栏复位不再只有鼠标双击**：`src/lib/resetPress.ts` 的 `resetKeyAction` /
  `createDoublePressReset` 与 `Splitter.tsx` 的三处接线。两个分隔条都写着
  「拖动改变宽度，双击复位」，却只有 `onDoubleClick` 一个出口；`panes.css` 的
  `touch-action: none` 让手指能拖也顺带关掉了双触合成，键盘侧只有方向键微调，
  而 `DocTable` 的列宽把手早已有 `Home` / `Enter` 复位。现在触屏或笔的两次按下
  （320ms、12px 容差、位移超过容差或 `pointercancel` 即作废）与 `Home` / `Enter`
  都调 `onReset?.()`；鼠标指针一律交给原生 `dblclick`，不会一次动作复位两遍。
  `onPointerDown={start}`、`useDragX` 的指针所有权、`aria-valuenow` 与冒烟的
  鼠标拖拽驱动都没变。
- **建索引的进度只按进度条看得见的数字重画窗口**：`src/lib/ftProgressPush.ts` 的
  `ftProgressAnswerChanged` / `ftProgressEvery` / `ftProgressShouldPublish` /
  `createFtProgressPublisher` 接在 `useFullText` 的 `onFtProgress` 门口。主进程把
  `ft:progress` 按 300ms 节流，但一次几千篇的建索引仍持续几分钟，每拍的 `done`、
  `indexed`、`bytes`、`current` 都在变，`sameFtStatus` 于是如实判定为「新形状」，
  `publishFtStat` 让整棵 App 为一个数字重画。`sync:status` 与 `refs:progress`
  早有接收端的上限，这一条是同一族里最后缺的一个。只有 `building` 的边沿、总数、
  页数预算、跳过的样本与原因、reader / legacy / voided 这些**答案**无条件放行；
  首个数、重新开跑的倒退、`progressEvery(total, 20)` 的台阶与最后一拍也放行；
  不在任何窗格渲染的 `current` 文件名与三个计数器一起被压掉。发布器只记住真正到达
  React 的状态，`publishFtStat` 的 `accept(s)` 让三个命令回答、启动轮询、Settings
  的状态刷新成为新基线，压掉的拍子不会平移下一条边界。`commandEpoch.observe()`、
  `wasBuilding` 边沿触发的重新检索与最后一条 idle 状态都在门之外，逐拍照旧。
- **后台下载只按状态行看得见的百分比重画窗口**：`src/lib/updateStatePush.ts` 的
  `updateStateShouldPublish` / `createUpdateStatePublisher` 接在 App 的
  `onUpdateState` 门口。`download-progress` 每个数据块推一个整数百分比，一百来次
  推送逐次 `setUpd`，连带 `Toolbar` 的 setup 菜单 memo、五个状态行 memo 与翻译。
  相位、版本、当前版本、`message` 与 `deferred` 的变化一律放行，`downloaded` 的
  「稍后」答案和 `updateIdleDelayMs` 的退场计时器都在门之外；`downloading` 内
  五点一台阶，首拍、倒退与 100 照旧，一次下载约由 101 次降到 21 次渲染。
  「已是最新版本」退场时 `reset()`，下一次同名状态不会因此被吞掉。
- **改名这条长链路也有一次命名的退订**：`createExportRunLife` 本是为导出写的，
  但它管的只是一条订阅、一个存活标记与 StrictMode 的二次挂载，`renameStep` 的形状
  完全一样。此前 `onRenameProgress` 只在 invoke 的 `finally` 里退订，窗口先走而
  主进程的三分钟 stat 还在跑时，监听器会往死树里写 `setRenameRun(p)`，
  `setErr`、`setRenameRun(null)`、`setRenameStopping(false)` 同样落在死树上。
  现在 `renameLife` 的 `install` 在树已走时立刻摘掉订阅且不再启动 invoke，
  `retire` 与 `dispose` 谁先到都只摘一次，`finally` 与失败横幅都问 `mayReport()`；
  进度回调的源码串、预算、停止按钮与确认框的两段闸门逐字不变。
- **第十四批 coarse 触控**：文件夹树的折叠箭头仍是 12px 的 `span` 且写着
  `cursor: default`，它是展开子文件夹唯一的指针入口（键盘侧有 ArrowLeft /
  ArrowRight），手指一偏就落到行上变成「选中文件夹」。coarse 块里给它 44px 高、
  居中字形与 `inset: 0 -16px` 的不可见回答区，正好 44 × 44；向右覆盖名字前几个
  字符是有意的取舍，触屏上以折叠为准。   `flex: 0 0 12px` 的布局盒、鼠标窗口量到的
  矩形与 `tree-actions.css` 里的 `cursor: pointer` 提示互不干扰。
- **最后一批「永不答复」的等待各有命名上限**：`src/lib/timing.ts` 新增
  `USER_DIALOG_TIMEOUT_MS`（600000）与 `PDF_META_SCAN_TIMEOUT_MS`（15000），
  `src/lib/dialogAnswer.ts` 的 `userDialogAnswer` 接住 `dialog:pickPdfDir` /
  `dialog:importToken` 两个原生选择器。前一个 invoke 压着 `actionGuard.run`
  的 `running`，后一个压着阅读器的 `importingToken` 与禁用按钮；网络盘、
  凭据弹窗或丢失的通道既不 reject 也没有失败行，整个会话里十五个 gated
  动作都只会答「还在进行中」。上限刻意比 `IPC_STATUS_TIMEOUT_MS` 长两个
  数量级，人在目录里翻找不是卡死的请求；错误用 `unresponsiveIpcError`
  的中性形，本机对话框不该让人去查网络。  `config:set` 是二十余处调用共用的
  唯一偏好写入口，其中 `修改全文检索页数` 就在全局动作门里，现在
  `src/lib/configAnswer.ts` 的 `configAnswer` 给出 `IPC_STATUS_TIMEOUT_MS`
  的本地上限与注入时钟，`writeConfig` 只在门口接它，好让 `window` 留在
  Node-only 的 typecheck 工程之外；超时走原来的 `.catch` → `reporter`
  →「设置未能保存」，`finally` 也放门；
  四个文件夹命令（改名 / 删除 / 移动 / 新建）补 `cloudActionAnswer`；
  `reading:load` 与 `hasToken` 两道启动门补短上限，前者的 `.catch` /
  `.finally` 把超时退化成「没有历史位置」但保住写回路径，后者的
  `.catch(() => false)` 正好当退化。
- **一份 PDF 的元数据扫描只有一次有界的销毁**：`src/lib/pdfMetaIds.ts` 的
  `pdfMetaPages` / `pdfTextLine` / `pdfIdsFromText` / `readPdfIds`，
  `src/lib/pdfmeta.ts` 只留 `pdfFontOptionsFromUrl(document.baseURI)` 的
  `openPdf`。旧写法丢掉 `getDocument()` 的 loading task、串行等两页、
  且在三车道导入池里没有天花板：一个加密 / 损坏 PDF 或没起来的 worker
  会留下 pdf.js 的 document 与 worker，并让一条车道、进度行与停止按钮
  永远不退场。现在两页由 `Promise.all` 一起要且按页序拼文本，`finally`
  一律 `void destroyLoadingTask(task)`——与 `PdfViewer` 换文献时的单一出口
  同形，不额外调 `pdf.destroy()`；清理不 await，因为 `destroy()` 本身要
  跟可能已经挂住的 worker 说话。整个扫描包 `PDF_META_SCAN_TIMEOUT_MS` 的
  中性上限，失败与超时一律答 `{}`，上传照常拿到原始字节。`open` 与时钟
  都注入，任务没 settle 的超时分支也只销毁一次。
- **键盘焦点也能读到 `title`**：`src/lib/tooltipPress.ts` 的
  `tooltipFocusTarget` 把气泡锚在控件下沿中点，`TouchTooltip.tsx` 用
  委托的 `focusin` / `focusout` 与同一个 `tipRef` 接进已有的气泡。
  Chromium 的原生 `title` 只在 hover 时出现，Tab 到密集工具条的图标按钮
  读得到可访问名称却读不到那句更长的说明；上一轮的触屏长按只补了手指。
  `:focus-visible` 是浏览器自己给出的「这次焦点来自键盘」，鼠标按下不会
  在原生气泡旁再叠一个；`scroll` / `resize` / `keydown` 的 `invalidate`
  同时清 Press 与焦点两种提示，`focusout` 与卸载对称退订，`tooltipBox`
  仍把贴边控件夹回窗口内。
- **剩下的原生对话框共用一条长上限，答案只谈发起它的界面**：
  `userDialogAnswer` 接齐 `useExport` 的 `dialog:saveText` 与 `dialog:pickDir`、
  `App` 的 `dialog:openFiles`，以及工具栏设置菜单与首启引导两处
  `dialog:importToken`。前两个分别压着 `savingRef` 与 `leaveBusyRef`，
  丢失的通道让三个导出项与「带走整个库…」一整个会话不可用；导入对话框
  既不报错也不拒绝重复点击。`src/lib/answerScope.ts` 的
  `answerBelongsToSurface` / `createAnswerSurface` 在 `createViewGeneration`
  之上再记一份「界面是否还可见」，因为引导可以关掉而视图不变；
  `src/lib/tokenAnswer.ts` 的 `tokenAnswerIntent` 把 `null` / `ok:false` /
  `ok:true` 分别定成 silent / report / sync，两个调用点不再各写一套判断。
  迟到答案不触发同步，也不把「导入授权文件失败」挂到别的视图。
- **四处归属门补齐**：`cancelRefsBuild` 用 `refsAnswerScope` 挡住离开
  references 之后的「停止索引失败」，进入该范围的状态 effect 同时清掉两个
  错误栏，下一趟进面板不再看到上一趟的失败；`trashAnswerScope` 让恢复、
  彻底删除与清空回收站的失败行和 `reportBatch` 只在回收站视图当次访问里
  播报，成功路径原有的函数式 `setView` 一字未动；`cancelRename` 的三处
  写入改问同簇的 `renameLife.mayReport()`；`.pdf-msg[tabindex]` 是第十五批
  coarse 触控，只在触屏给这行能真正关闭的状态条 44px 高，普通状态行与
  鼠标窗口量到的矩形不变。
- **补齐 PDF 的最后一条无界整库读**：`src/lib/missingPdfAnswer.ts` 的
  `missingPdfNeedsSnapshot` / `missingPdfDocsFromSnapshot` /
  `readMissingPdfLibrary` 把 `fetchMissingPdfsAfterSync` 的回退
  `library:load` 收进 `localCacheAnswer` 的中性上限，它是渲染层最后一个
  裸 `await window.api.loadLibrary()`。丢失的通道此前既不拒绝也不落地，
  手动拉取与启动静默拉取一起停在原地，读者看不到失败行也没有 PDF 被
  补齐。空数组仍是「这次没有行」的答案而不是再克隆一遍整库；手动拉取
  给一条可重试的 `读取本地文献库失败`，`quiet` 启动拉取按原设计保持
  安静，两条路径都照样走 `needsPdf` 与 `batchDownload`。
- **两个进度通道在接收端各有一道台阶**：`src/lib/runProgressPush.ts` 的
  `runProgressShouldPublish` / `createRunProgressPublisher` 同时接
  `rename:progress` 与 `export:leaveProgress`。主进程那侧的 64 拍与
  「每 50 份一拍」是有意保留的（它们还负责事件循环让出与停止目标），
  过去每一拍都在接收端 `setRenameRun` / `setLeaveRun` 重画整窗；现在按
  `progressEvery(total, 20)` 的台阶放行，总答案的变化、首个正数、倒退与
  最后一拍照旧，`reset` 让 check 与 apply 两趟各从零开始。进度生命门、
  停止按钮、收尾清零与 `files` 阶段的文字横幅都未改。
- **失败行不等十三次串行 PATCH 走完**：`revertFields` 的第一个 `catch`
  就 `setErr(friendlyError(failure, …))`，后续字段仍逐个尝试，但不再
  重复挂同一条横幅；旧写法要等整条链（最坏 13 × 60 秒）才说第一个
  字段没能恢复。`.cite-hot::after` 是第十六批 coarse 触控，只给印在
  PDF 上的引文数字扩出不可见回答区，继承高亮时的 `pointer-events: none`，
  不画方框、不动键盘焦点环与鼠标窗口量到的矩形。
- **查找也按发布边界分批走泳道**：`src/lib/findLanes.ts` 的
  `findWalkBatches` / `readFindBatch` 让 `usePdfFind` 的 `runFind` 拿
  `shouldPublishFindHits` 早已有的 `FIND_PUBLISH_EVERY` 边界当批次，批内
  按 `PAGE_WALK_LANES` 泳道读，再按页序折回 `all`。百页论文不再是上百次
  `getPage` / `getTextContent` 首尾相接；`publish` 的边界、首个命中开箱、
  `finish` 与代际门逐字不变，单页读不出文本仍只少一条命中。
- **尺寸测量的批间等待不是依赖**：`src/lib/batchLanes.ts` 的
  `consecutiveBatches` / `pageGroupBatches` / `runBatchLanes` 让
  `useContinuousPages` 与 `PdfViewer` 的标注页测量各放三批在飞。
  `mergeMeasuredSizes` 在函数式 updater 里合并，`extendPageTops` 只吃从
  第一页起的连续高度，所以后一批先落地不改变任何几何答案；批仍从顶部
  依次发起，`dead` 在每次发起前再问一次，失败仍只是一条警告。
- **单行对话框的输入也有上限**：`MAX_DIALOG_TEXT` 与 `inputCeiling` 接进
  `AskDialog`，四个调用方（存视图、存搜索、新建文件夹、改名模板）的答案
  原先能整段粘进 `config.json` 再出现在侧栏与 title 里；`maxLength` 加
  纯规则双层，`已达上限` 状态行说明被丢掉的部分，空答案直接禁用主按钮，
  不再让四个调用方各写一次 `if (!name) return`。`FilterMenu` 的计数改成
  `aria-describedby` 指向的 sr-only 整句（普通 `<span>` 的 `aria-label`
  会被忽略），`RowMenu` 补上可读名称。
- **第十七批 coarse 触控**：`.modal-acts button` 是保存、删除、覆盖与
  「带走整个库」四个确认落点，此前仍是 26px 基准；只在触屏给 44 × 44，
  动作行的 gap 与右对齐、鼠标窗口量到的按钮矩形不变。
- **两份目录往返各走三条泳道**：`src/lib/catalogLanes.ts` 的
  `CATALOG_LANES` / `runCatalogLanes` 接进 `AddByIdView` 的查询与添加两条
  长链。一次可粘两百个 DOI，旧写法把两百次 `resolveIdentifier` 首尾相接，
  选中项再逐个 `createDoc`；目录确实限流，所以不是整批 `Promise.all`，而是
  与 PDF 页遍历同级的小泳道。答案写进预分配槽位再按粘贴顺序折回，`qi:ci`
  不会因后发先至挪到别的 DOI 上；`shouldStop` 在每次领新下标前问一次，
  在飞的请求照旧落地，未碰过的后缀以 `attempted` 报回，继续当精确重试；
  回调拿的是单调递增的完成数而不是下标，进度条不会倒退。逃逸的拒绝会
  停止新工作并等已发请求 settle 后重抛，与 `parallelInOrder` 同形，
  不交出带洞的答案。逐条失败仍落成可见错误行 / 重试键，`onAdded` 在
  关窗后照旧交付，`finally` 解锁与 `stopRef` 语义逐字不变。
- **标识符进度条在接收端也有一道台阶**：`src/lib/catalogProgress.ts` 的
  `catalogProgressShouldPublish` / `createCatalogProgressPublisher` 在
  `runProgressShouldPublish` 之上只多一条规则：`resolve` 与 `add` 可能都从
  `0 / n` 起步，换相位就是新答案。两百次完成原先写两百个对象并重画面板、
  停止按钮与两个按钮标签；现在按二十级台阶放行，总数变化、首个正数、
  最后一拍与换相位照旧，`restart` 与退休时的 `reset` 让两次运行不共用
  基线。发布器只回答「写不写状态」，生命周期与停止按钮仍在调用方。
- **第十八批 coarse 触控**：`.cand-row` 在第三批已有 44px 行高，但行内
  原生复选框仍是 13px，而开始这批的「查询」是共用的 29px 基准。只在触屏
  给动作按钮 44px 高、给复选框 24px（WCAG 2.5.8，与第十二、十三批同尺度）；
  label 已经是按压面，动作按钮的标签在两种语言里都长于 44px 故不加
  `min-width`，避免把提示挤出换行行。鼠标窗口量到的矩形不变。
- **笔记表的迟到读取不再盖掉刚写下的笔记**：`src/lib/notesAnswer.ts` 的
  `createNotesAnswerEpoch` / `notesReadShouldStart` / `notesReadDecision`
  接进 `src/lib/documentNotes.ts`。`DocumentNotes` 的三个写入口是首次读、
  窗口聚焦时的重读、以及云端写入确认后本机立刻合并的已落盘快照；
  `notes:load` 没有取消机制，一次慢的重读会在保存之后落回写之前的表，
  让读者刚存的笔记从检索、导出与跨文献笔记窗格里一起消失，而磁盘上
  其实已经有它。读开始时 `claim()`，本机写入落地时 `observe()`，
  只有当代答案能换快照、改 `status` 或 `notify()`；旧读失败也不再挂
  错误横幅与重试按钮。第二个规则管的是「要不要再发一次」：一次读还在
  飞时，又一次聚焦重读只会多一次 IPC 往返并把第一次的答案作废，
  `readInFlight` 让它直接返回。`sameNotes` 仍是同形状去重的唯一判据，
  `save()` 只在同篇没有在途写入时才与已确认快照比较并跳写。改回原文或清空也要
  排在已提交的中间稿后，其他文献不必等待。
- **第十九批 coarse 触控**：设置页与批量修改框里的按钮、下拉框和输入
  仍是通用 29px 基准，而同一张设置卡里的两个开关与底部按钮早已是
  44px。主题、星空、语言、字号、PDF 目录、命名模板、引文样式、重新同步
  与检查更新都是无人照看时决定应用行为的落点，触屏上按偏几像素就是
  静默保留旧偏好。只在触屏给 44px 高；下拉框与页数输入框不加
  `min-width`，免得撑破长样式名的省略与 88px 的数字框，字号加减的
  `+` / `-` 两个字形按钮另给 44px 宽。鼠标窗口量到的矩形不变。
- **最后一条串行页遍历改走泳道，参考文献的决定仍倒序**：`src/lib/refListLanes.ts`
  的 `REF_LIST_BACK` / `REF_LIST_LANES` / `refListPages` / `refListBatches` /
  `createRefListDecider` / `readRefListBatch` 接进 `pdfrefs.ts` 的
  `findRefList`。旧写法从末页倒着走最多 60 页，每页一次 `getPage` +
  `getTextContent` 再加一次 `setTimeout(0)`，是上百次 worker 往返首尾相接；
  而这条链又压着 `usePdfRefs` 的 `lastPage`，列表没答出来之前一个 `[n]`
  标记都不能给。现在四页一批并发读，`createRefListDecider` 仍按倒序把每批
  的行喂进同一份 `later` 累积，并只认第一个能给出三条连续条目的标题，
  命中的页与条目逐值同旧模型。`createPageWalk`、`findLanes` 与主进程
  `refsindex.ts` 的尾部页早已是泳道，这是渲染器最后补齐的一处。
- **pdf.js 的页读取终于有一道命名上限**：`src/lib/pdfPageCeiling.ts` 的
  `boundedPdfPageRead` / `readBoundedPageBatch` 与 `timing.ts` 的
  `PDF_PAGE_READ_TIMEOUT_MS` 接进 `findRefList` 的批次、`marksOnPage` 与
  `pdflinks.ts` 的 `linksOf`。`getPage`、`getTextContent`、`getAnnotations`
  与每个内部链接的 `destPage` 都是 worker 往返，坏文本层或没起来的 worker
  会让其中一个永远 pending；`createLazyPages` 要等它 settle 才放掉 `busy`
  槽，`createPageWalk` 的 `finally` 要等整批才放掉 claim，于是那一页的
  链接与引文标记整场会话都不出现，关掉重开也不会重试，因为它仍被记作忙。
  超时不能取消 worker，所以只把「永远」变成 `createLazyPages` 的空 fallback、
  `createPageWalk` 的 `[]` 与参考文献批次的空行表；迟到答案仍由
  `Promise.race` 挂着处理器，中性错误不把本地 worker 卡死说成网络问题。
- **第二十批 coarse 触控**：列选择卡与筛选卡共用 `.col-row label`，第一批
  已给 44px 行高，但真正接收按压的原生复选框仍是约 16px。只在触屏给它
  WCAG 2.5.8 的 24px（与第十二、十三、十八批同尺度），label 仍是按压面，
  包含禁用框在内的行几何与鼠标窗口量到的矩形不变。
- **三个更新入口各有具名上限**：`src/lib/updateAnswer.ts` 的
  `updateCheckAnswer` / `updateDownloadAnswer` / `updateInstallAnswer` 与
  `timing.ts` 的三个时长接进 `App.tsx` 的两处设置页按钮和 `Toolbar` 的菜单项。
  主进程 `updater.ts` 已给 `checkForUpdates()` 与 `downloadUpdate()` 各自的
  `raceWithTimeout`，且两个 handler 一律以判定对象答复、从不 reject；但
  Electron 的 `invoke` 本身没有时钟，丢通道时设置页的 `actionGuard.attempt`
  与工具栏的 `.catch` 都拿不到 rejection，既不落地失败行也不解锁按钮。
  两个网络语义的超时带 ASCII `timeout` 标记走「检查连接」，本地安装语义用
  中性错误；时长各比主进程自己的上限多一点余量，让更具体的原因先说出口。
- **`available` 阶段不再提供一个按下去什么都不做的按钮**：
  `src/lib/updateAction.ts` 的 `updateActionFor` 同时给出意图、词典键、占位
  变量与禁用态，设置页与工具栏共用。主进程在 `update-available` 事件里已经
  `void startDownload()`，此时 `updater:download` 因 `downloadInFlight` 立刻
  答 `{ ok: true }`；而设置页仍把启用的「重试下载」放在写着「正在后台下载」
  的状态行旁边，工具栏的注释只得解释为何自己不能单独禁用。现在第三个相位
  也进禁用态、按钮改说「正在后台下载」，`updateBusy` 原有的两相位枚举与
  冒烟在静止状态量到的「检查更新」按钮都不变。
- **一页里的内部链接目标改走小泳道**：`src/lib/linkDestLanes.ts` 的
  `LINK_DEST_LANES` / `foldLinkPages` 接进 `pdflinks.ts` 的 `readLinksOf`。
  目录页或密集参考文献页有几十个 `dest`，每个 `getDestination` +
  `getPageIndex` 都是 worker 往返，原来首尾相接挤在同一个
  `PDF_PAGE_READ_TIMEOUT_MS` 里；健康的论文也可能把十五秒花在前几个链接上，
  其余按空 fallback 消失且整场不重试。`parallelInOrder` 按注释顺序折回槽位，
  `foldLinkPages` 丢掉未解析的项并带回原下标，外部地址仍与内部链接交错，
  `out.push({ ...box, page })` 与页级上限都不动。
- **第二十一批 coarse 触控**：多选批量栏 `.batch-bar` 的按钮与文件夹下拉框
  仍是通用约 29px 基准，而同栏的 `mini-btn` 停止按钮第一批就是 44px；移入
  回收站、导出、复制引文、下载 PDF、改字段与破坏性动作都挤在这一行。只在
  触屏给 44px 高度，不加 `min-width`，让中文长标签与 220px 的下拉框仍按
  8px 栅格换行；鼠标窗口量到的矩形不变。
- **重选 PDF 目录的答案只认它自己改过的那一个字段**：`src/lib/reattachAnswer.ts`
  的 `applyReattachAnswer` 接进 `pickDir` 的 `pdf:reattach` 落点。主进程在写
  队列头部读到的整库快照里清空并重新匹配 `localPdf`，一路结构化克隆回渲染器；
  旧写法用 `docs: reattached` 整表替换，在这三十秒里加的星标、标签、文件夹
  归属、刚恢复的文献或刚下载完的 PDF 全被一份没见过它们的快照抹掉。这是
  `librarySnapshot.ts` 记下的第四条「读回整个库」链路，但没有 `started` 表可
  做三路合并，所以答案的业务范围收到 `localPdf`：按 id 只覆盖这个字段，行序、
  行对象与其余字段一律取当前表，答案里没有的行不动，没有任何变化时交回同一
  个数组让 `setLib` 直接跳过。
- **星标的迟到整行答复不再盖掉较新的字段**：`App.tsx` 的 `setFlags` 原来先把
  云端整行答复合进按压时捕获的 `d`，再替换当前表中的那一行。云端 PATCH 回的
  是整篇文献而不是刚改的那个 flag，六十秒窗口里字段保存、文件夹归属或恢复
  操作写进同一行的值因此被回滚；现在复用 `shared/patchedRow.ts` 把答案合进
  state updater 里的当前行，相同的行还能原样交回省一次表格重绘。
- **`全文` 按钮的第五道状态读也认代际**：`Toolbar.tsx` 补 `statusReadEpoch`，
  在 `ftStatus()` 之前 `claim()`、答案落地前用 `isCurrent()` 再问一次。
  `useFullText` 的 `publishFtStat` 是真正的状态发布口，每次发布都 `observe()`
  代际；旧写法只有 `belongsHere()` 看视图与切换代数，按完 `全文` 立刻按
  `建索引` 时，八秒后才到的「还没有索引」会被当成权威发布，覆盖正在跑的进度
  并把二十级进度预算的基线退回旧值。
- **两处忙标志与一次单行删除回到既有规则**：`DetailsPanel` 的 `[doc]` effect
  切文献时补 `setFlagsBusy(false)`；`setFlags` 与文件夹 PATCH 都在 `finally`
  里按发起它的文献判代际，旧答案故意不清新文献的门，而重置清单里恰好漏了
  这一项，星标、已读、标签与「保存中…」此后整场禁用。`doc:trash` 改用
  `shared/libraryWriteDraft.ts` 早已备好的 `draft.removeDoc(id)`，IPC 层最后一
  次 `lib.docs.filter` 全表扫描和随之而来的逐行变化比较一并消失。
- **第二十二批 coarse 触控**：首启引导的两枚凭据框、详情页可编辑字段、笔记
  窗格与回收站/侧栏的两枚筛选框、以及文件夹重命名输入框仍是通用约 29px
  （重命名只有约 19px），而它们旁边的按钮早是 44px。只在触屏给 44px 高度，
  不加 `min-width`，长句与 flex 收缩规则、鼠标窗口量到的矩形都不变。
- **详情表单的迟到整行答复也只合进当前行**：`shared/detailsAnswer.ts` 的
  `applyDetailsAnswer` 接进 `App.tsx` 的 `detailsSaved`，`DetailsPanel` 的三处
  `onSaved` 改为交回云端 PATCH 的答复本身。`doc:patch` 回的是整篇文献，主进程
  用 `patchedRow` 把它合进磁盘上的当前行；旧写法把答复合进按压时捕获的 `doc`
  再整行替换 state，云端最长一分钟的窗口里加的星标、标签、文件夹归属或刚落地
  的 PDF 会被快照回滚，且渲染层与刚写好的缓存说法不一。现在两侧共用一条规则，
  行序与未点名的行不动，没有变化时交回同一个 `docs` 数组让 `setLib` 省掉整窗渲染。
- **文件夹归属只认同一对文献与文件夹的最后一次按压**：`src/lib/folderAnswer.ts`
  的 `createFolderPressEpoch` 接进 `detailsToggleFolder`。面板自己有 60 秒上限和
  忙标志，到点就解锁芯片并给可重试的失败行，但 App 里的 invoke 无法取消；再按
  同一枚芯片会发出相反的请求，若第一次的迟到答案最后落地，旧写法把第一次的
  归属写回行里，芯片与文件夹树说的就不是一回事。这里刻意不给 App 补第二道天花板，
  也不拿 `selScope` 的代际当门：文献改动在磁盘上是真的，切走再切回来仍该看见它，
  只有同一对 `(文献, 文件夹)` 的新按压才作废旧答案；没有 claim 过的键一律不写行。
- **两道本地忙门拒绝按压时给一行说明**：`src/lib/busyRefusal.ts` 的
  `pressRefusal` 接进 `DetailsPanel` 的 `setFlags` 与 `folderActionLive.current`，
  两句中文进 `src/lib/i18n.ts` 词典。星标、已读与文件夹芯片在 PATCH 期间禁用，
  但标签输入框的失焦/回车和文件夹下拉框仍能按下并走到 `if (busy) return`：
  输入的新标签留在框里、下一帧弹回原值，既没有失败行也没有重试入口。与
  `actionGuard` 的窗口级规则一致，重复按压同一行不再写 state，避免每次按键
  重画这个有九个局部状态的面板。
- **第二十三批 coarse 触控**：工具栏自己的按钮、`cite-box` 里的「复制引文」
  与列选择卡底部的两枚按钮仍继承通用约 29px 的 `button` padding，而旁边的
  `.cite-box select`、`button.mini` 与菜单项早是 44px。只在触屏给 44px 高度，
  不加 `min-width`：工具栏是固定 46px 且 `overflow-y: hidden` 的一行，
  卡片底部的中文标签仍按 8px 栅格排，鼠标窗口量到的矩形不变。
- **合并重复文献的迟到答复只合进当前行**：`src/lib/mergeAnswer.ts` 的
  `applyMergeDupesAnswer` 接进 `mergeDupesLive.current` 的 `setLib` 落点。合并先跑
  一次 keeper 的 `doc:patch`，再跑一组 loser 的 `doc:trash`，每条各自带
  `IPC_CLOUD_ACTION_TIMEOUT_MS`，整段最长一分钟。旧写法把 PATCH 回的整行答复——
  或在根本没有 patch 时把按确认框时捕获的 `keeper` 快照——铺到当前行上，再过滤掉
  loser；无 patch 时这份快照就是权威，窗口里加的星标、标签、文件夹归属或刚下载完的
  PDF 会被一份没见过它们的旧行整行盖掉，连一份云端答复都没有却照样回滚。现在与 `setFlags` /
  `detailsSaved` / 主进程 `docs.ts` 共用 `shared/patchedRow.ts`，无 patch 用 `null`
  表示「没有答复」并完全不动 keeper；有答复时只由它点名的字段说话，其余字段取当前行。
  行序与未点名的行不动，只有移除项与真正变化的行才交回新数组让 `setLib` 跳过整窗渲染。
- **最后三个安装更新按压与两个短通道各有具名上限**：`updateInstallAnswer`
  （`src/lib/updateAnswer.ts`，中性本地错误）接进 `App.tsx` 三处 `installUpdate()`；
  `src/lib/localAckAnswer.ts` 的 `localAckAnswer` / `runBoundAcknowledgedAction`
  把 `IPC_STATUS_TIMEOUT_MS` 加到 `runAcknowledgedAction` 之外，接进 `Toolbar` 的
  「项目主页 ↗」与 `SetupGuide` 的「复制 Redirect URL」。主进程这些 handler 一律
  以判定对象答复、从不 reject，所以 `runAcknowledgedAction` 能说清 `ok:false`，
  却说不清一个永不答复的通道：失败行、重试入口与 `copyingRef` 忙门一起关到会话结束。
  超时用中性错误，不把本地剪贴板或安装说成网络问题；`Promise.race` 仍给迟到答案
  挂处理器。设置页与工具栏已有的检查/下载/安装上限、冒烟静止态量到的按钮都不变。
- **第二十四批 coarse 触控**：空态动作 `.ft-empty-action` 与全字段表里的
  `.all-fields-input` 是最后两个仍停在通用约 29px 基准的按压面。重试、建索引、
  清筛选、再显示下一窗、用这个词搜 PDF 正文等所有恢复路径都结束在前者上，
  空窗格里唯一的一枚按钮不该还要鼠标精度；后者是第二十二批唯一漏掉的可编辑框，
  处在已经会省略长标签的 9rem / 4rem 栅格里。只在触屏给 44px 高度、不加宽度下限，
  整句标签的换行节奏与鼠标窗口量到的矩形不变。
- **授权窗口是最后一扇没有具名上限的原生对话框**：`src/lib/authorizeAnswer.ts` 的
  `authorizeDecision` / `authorizeShouldSync` / `authorizeShouldShowLine` 与
  `userDialogAnswer` 一起接进 `App.tsx` 的 `onAuthorize`。`auth:authorize` 会弹出
  BrowserWindow，主进程 `auth.ts` 的十分钟时钟只保护自己的 promise，handler 又一律
  以判定对象答复、从不 reject；丢通道时 `SetupGuide` 的 `runningRef` 与「授权并接入」
  整会话禁用，字段下面既没有失败行也没有重试。现在 `USER_DIALOG_TIMEOUT_MS`
  的余量让主进程更具体的原因先说出口，天花板本身用中性本地错误。成功答案还要过
  `tokenScope` 的 `mayReport(from)` 才允许 `syncAfterAuthorization()`：授权窗口还开着
  时读者可以关掉引导，迟到成功不该在别的视图背后启动整库同步或切走视图；取消窗口
  仍是静默，主进程的超时哨兵仍说「授权等待超时，请再试一次。」
- **回收站的单条恢复答复只合进当前行**：`src/lib/restoreAnswer.ts` 的
  `applyRestoreAnswer` 接进 `restoreTrashed` 的 `setLib` 落点。`trash:restore` 在主进程
  写队列里读新鲜快照并回整篇文献，最长三十秒；旧写法 `some` / `map` 把它铺到当前行，
  成功分支没有归属门，离开回收站后到点的答复仍会改当前库与换上来的视图，而且即便答复
  与当前行完全相同也重建 `docs`，重跑 id 索引、检索 haystack、排序与整窗渲染。现在与
  `applyRestoredDocs`、`patchedRow` 同规则，当前行的字段只在答复给出不同值时才让位，
  无变化交回同一数组，一次 `findIndex` 代替两次全表遍历；答复、回收站视图与固定行一起
  由 `trashAnswerScope.mayReport(from)` 挡住，与失败行同门。
- **两条页遍历的批间等待也走小泳道**：`src/lib/orderedBatchLanes.ts` 的
  `ORDERED_BATCH_LANES` / `orderedBatchWorkers` / `consumeOrderedBatches` 接进
  `pdfrefs.ts` 的 `findRefList` 与 `usePdfFind` 的 `runFind`。两者批内早已是四条
  泳道，但批与批之间仍是 `for ... await`：百页论文的查找与末六十页的参考文献倒走
  仍要付每一批的 worker 往返之和。现在用两格环形队列，正在读取和已完成但未消费的批次
  共用这两个槽位，消费完成才补下一批，首批慢时不会预读整本。按计划顺序交给消费端；`createRefListDecider` 的 `later` 累积与 `publish` 的上升节奏
  逐字不变，`alive()` 在发起与消费前各问一次，在飞读照旧落地、不取消也不重抛，
  坏批只丢自己那一份命中。`findRefList` 仍每批让出一个事件循环回合。
- **第二十五批 coarse 触控**：第二十四批长高了所有 `.ft-empty-action`，但主库空态卡片
  与全局错误横幅用的是裸 `button`。空库首屏的四个入口（重新读取本地库、导入 PDF、
  按标识符添加、接入账号）和同步失败后仅有的两条出路（重新授权、重试同步）在触屏上
  反而是窗格里最小的按压面，旁边的 `.err-close` 早已 44px。只在触屏给 44px 高度、
  不加宽度下限，`.err` 的整句理由继续换行，鼠标窗口量到的矩形不变。
- **最后一批本地按压与阅读位置写入各有具名上限**：`runBoundAcknowledgedAction`
  （`IPC_STATUS_TIMEOUT_MS` 的中性 `unresponsiveIpcError`）接进 App 的稍后安装、
  行菜单五个复制/外链/显示文件入口、复制引文与更新日志，以及 `DetailsPanel`、
  `PdfViewer`、`TrashedDocPanel` 的另外七处；已有自己上限的
  `updateInstallAnswer` 与 `NotesView` 两处保持原样。旧写法只把
  `ok:false` 与 rejection 变成可见失败行，丢通道时「按了没反应」，
  `deferUpdate` 还会先收起提示卡而主进程没记下稍后安装，macOS 关窗再开又弹一次。
  `PdfViewer` 的 `savePosition` 收敛到 `flushReadingPosition`：乐观改写
  `resumeRef` 之后的 `reading:set` 用 `localAckAnswer` 包同一道短上限，
  `ok:false` 与超时都走 `reportFailure(FAILURE.readingPosition)`，
  迟到答案由 `raceWithTimeout` 留着处理器；不再出现「界面以为记住了页码、
  磁盘没落地、也没有一行说明」。
- **全文阅读器故障态不再把英文异常上屏**：`src/lib/readerFailureLine.ts` 的
  `readerFailureKind` / `readerFailureLine` 复用主进程的 `isReaderFailure`
  把 `FtStatus.reader` 分成缺组件与没能启动两类，结论是词典键、随界面语言走，
  原始 pdf.js 异常只留在结论段的 `title` 供报障；`.ft-err` 等宽小字样式随之退休。
  这个空态此前一个按钮都没有，却写着「重装或升级到修复后的版本即可」，
  头部只有会删掉整份索引的 `重建`；现补 `.ft-empty-action` 的「重试建索引」
  走 `onBuild(false)`，与 `ftBuild` 开头清 `reader` 的相位对齐。
- **参考文献进度接收端也记住自己画过的那一拍**：`refsBuildAnswer.ts` 新增
  `createRefsProgressPublisher`，接进 `App` 的 `onRefsProgress`，`buildRefs`
  起跑 `reset()`。旧 `refsProgressShouldRender` 是无状态阈值，新一轮的前
  `step-1` 拍不发布，进度条停在上一轮末尾或 0；换总数、重启、首个正数、
  最后一拍与二十级台阶仍是同一套规则，`refsBeatRef` 的心跳照旧在门外看每一拍。
  这也让 `runProgressPush.ts` 注释里「refs:progress 早有接收端发布器」与实际一致。
- **第二十六批 coarse 触控**：单行对话框输入框、详情面板的「类型」下拉、
  笔记读/写失败后仅有的两枚恢复按钮仍是通用 29px 基准，而同框确定/取消
  与旁边的 `.field input` 早已 44px。只在触屏给 44px 高度、不加宽度下限，
  整句按钮标签与省略号栅格的换行节奏、鼠标窗口量到的矩形不变。
- **最后三条没有时钟的本地等待共用一道中性天花板**：`src/lib/boundedLocalRead.ts`
  的 `boundedLocalRead` / `readImportBytes` / `runBoundCancel` 都用
  `unresponsiveIpcError`，不把本地读说成网络故障。`boundedLocalRead` 接
  `useLibrary` 的 `app:version`、`useConfig` 的系统外观与 `TitleBar` 的最大化状态：
  丢通道时前者留空版本号、深色系统上停在浅色、字形与实际状态不符，且两处
  `.catch(() => undefined)` 连一次具名记录都没有；现在超时回答 fallback，
  `dead` 门与 `createThemeAnswer` 照旧。`readImportBytes` 用
  `IMPORT_READ_BYTES_TIMEOUT_MS = IPC_LOCAL_WRITE_TIMEOUT_MS` 包住导入池里
  `f.arrayBuffer()` 这个唯一无时钟的 await，超时落进 worker 已有的 `catch`，
  `summarizeImportAnswers` 与精确重试照旧给失败行和三泳道之外的文件一条出路。
  `runBoundCancel` 接 `buildRefs` 的 stall cancel 与 `renameStep` 的超时后 cancel：
  渲染器已收进度条，主进程长跑只靠这条补发的 stop flag 收尾，丢通道不再是
  「进度条没了、磁盘还在读、也没有第二次补发」；`ignoreFailure` 与 console
  具名门仍留在原来的调用点。
- **文件夹徽标与保存搜索徽标共用行级身份缓存**：`src/lib/folderCounts.ts` 的
  `createFolderCountCounter` 按 `Doc` 对象缓存一行的 `folder_uuids` 贡献，
  `folderCountReference` 是旧 `useMemo` 体的逐字对照。`App` 的 `folderCount`
  仍按 `[docs, folders, tree]` 重算，但答案不变时交回**同一个 Map 引用**，
  `memo(FolderTree)` 不再因一次星标、已读、标签、下载 flush 或文件夹批量
  而整棵重画；重复文件夹 id、孤儿文件夹、subtree 里的重复项都与参考实现同值。
- **隐藏的原生菜单跟随界面语言**：`installAppMenu(language)` 用 `translate`
  包住每个 `label`，`index.ts` 在 `whenReady` 传 `loadConfig().language`，
  `config:set` 只在 `language` 真变化时重建菜单。role 与快捷键一律不动，
  中文模式逐字不变；English 不再在按 Alt 时露出「文件 / 编辑 / 视图 / 窗口」。
- **两处空态与键盘态补齐可操作的下一步**：`RefsView` 搜不到时在
  `status.indexed < status.total` 给 `.ft-empty-action` 的「继续索引」；
  `AddByIdView` 的单个标识符组没查到时复用面板级稳定的 `onBackToInput`
  给「回到输入框」，省掉几百行结果里往回滚。候选来源徽标的 `title`
  改走 `candidateSourceLabel`，中文界面不再悬停出 `catalog` / `crossref-doi`。
  `.cand-row` 的 focus/active 与 hover 同用 `--fg`，`.pdf-link` 的
  `:focus-visible` 与 hover 同显 ↗ / `--own-label`，键盘和指针得到同一条提示。
- **两份 id 答案也交回同一个 Map 引用**：`src/lib/documentIndexes.ts` 的
  `createDocumentIndexCache` / `docsByIdReference` / `rowNumbersReference` /
  `sameAnswerMap` 接进 `App` 的 `docsById` 与 `filteredIndex`。新数组但逐行
  对象身份与顺序不变、或重建后逐项同值，都交回上一份 Map，三个 pane 与两个
  窗口化列表不再因一次没有改变答案的排序或搜索推送整片重画；真换了行对象时
  仍建新答案，绝不把旧 `Doc` 交给 pane。两份参考实现是旧 `useMemo` 体逐字对照，
  重复 id、乱序与空库都同值。同一规则下 `onRowSelect` 改读 `filteredRef.current`，
  依赖缩到 `[openPaper]`，每行不再随筛选/排序拿到新的 `onSelect`。
- **两处「没有可索引的 PDF」终态有出口且会播报**：`FullTextView` 与
  `RefsView` 的空态补 `role="status"` 与 `.ft-empty-action` 的「打开设置」；
  后者新增 `onOpenSettings`，`App` 传既有的 `toggleSettings`，进设置页的
  默认节（本地 PDF 目录所在）。文案要求去设 PDF 目录，却把唯一按压面留在
  四屏之外的滚动设置表里，是这两个 pane 里唯一没有动作的终态。
- **更新行不再把原始异常读给屏幕阅读器**：`updateText.ts` 的
  `updateDetailKey` 只给 `unsupported` 相位一句词典里的说明，`StatusBar` 的
  `sr-only` / `aria-describedby` 改播 `t(updateDetailKey(upd))`。原始
  `upd.message`（`ENOTFOUND`、堆栈片段、安装路径）仍留在 `title` 供报障，
  `error` 相位不再重复播一遍已由 `UPDATE_ERROR_LINE` 分好类的可见句。
- **窗口控制命令也有一道本地上限**：`TitleBar` 的 `windowCommand` 用
  `localAckAnswer` 包住四个原生窗口命令，丢通道时超时落进原来那条具名的
  console 行而不是无限期挂着没人等、也没人记录的 invoke；中性本地错误
  不冒充网络故障，`.catch` 与浏览器预览无 preload 的行为照旧。
- **第二十七批 coarse 触控**：`.ann-hit` 是最后一块尺寸由 PDF 页面而不是
  界面决定的 `role="button"`，缩放后常不足 12px 高；与 `.cite-hot` 同用
  不可见 `::after` 撑到 44px，继承标注时的 `pointer-events: none`，
  半透明色块、纸面焦点环与鼠标窗口量到的矩形都不动。
- **两份大数组答案也按行级身份交回同一个数组**：`src/lib/libraryOrder.ts` 的
  `createLibraryOrderCache` 接进 `App` 的 `sortedAll` 与 `filtered`。原先一次
  星标、一行元数据 patch、或答案不变的搜索推送都给 `docs` 新数组身份，于是
  整库重排 O(N log N) 加一次全库筛选，再把新数组交给每个 `memo(...)` pane；
  `documentIndexes.ts` 的两份 Map 早已会原地不动，两个数组没有跟上。规则只认
  行对象身份与顺序，换了行对象必给新答案，绝不把旧 `Doc` 递给 pane；
  `sortedLibrary` / `filterSortedLibrary` 仍是缓存必须逐值对照的参考实现。
- **三个局部筛选框与两条阅读器输入共用同一套上限与清空键**：
  `src/lib/paneFilterInput.ts` 的 `shouldClearPaneFilter` / `clipPaneFilterText` /
  `PANE_FILTER_CAP`（即 `MAX_SEARCH_QUERY`）接进 `FolderTree` / `TrashView` /
  `NotesView` 的筛选框，Escape 只在框里真有内容时清空并 `stopPropagation`，
  空框仍把按键交给既有的浮层与视图链，一次按压不做两件事；`maxLength` 与纯
  规则双层补上本地扫描的 needle 上限。`PdfViewer` 的 PDF 内查找框用
  `MAX_SEARCH_QUERY`、标注笔记框用 `MAX_NOTE_TEXT`，都经 `clipInputText` 与
  `atInputCap`，上限说明是 `sr-only` 的 `role="status"` 并经 `aria-describedby`
  接回输入框，查找行与标注行的 nowrap 滚动几何不变；原本这两条通道分别喂
  `findLayerRects` 的整层 `indexOf` 与 `annotationEdit` 的写入门，超长值要么在
  主线程扫全本、要么到失焦才被通用失败句拒掉。
- **两条可选失败各有具名理由**：`FAILURE.readingPositionReadOptional` 接
  `PdfViewer.loadReading` 的 `.catch`，`FAILURE.refListOptional` 接
  `usePdfRefs` 的 `findRefList(...).catch`；都走 `ignoreFailure` 而不是
  `reportFailure`，因为「本来没有记住的位置」与「这篇没有可读的参考文献段」
  是合法答案，写成云端失败行是错的文案，但静默吞掉让审计分不清超时与空答案。
  `dead` 门、`resumeRef` 回退、`setList(null)` 与写回路径逐字不变。
- **第二十八批 coarse 触控与几处无障碍收尾**：`.setup-auth button[type="submit"]`
  是首启引导唯一推进流程的按压面，第九批的祖先选择器和第二十二批的两个凭据框
  都覆盖不到它，只在触屏给 44px 高，不加宽度下限；`NotesView` 与 `AddByIdView`
  的动态 `.pane-head-stat` 补 `role="status"`，`RefsView` 那句会被省略号截断的
  状态改为 `headStat` 一份答案同时喂可见文本与 `title`；`BatchEdit` 与
  `DetailsPanel` 三处 `cap-hint` 补唯一 `id` 与输入框的 `aria-describedby`，
  焦点回到输入框时上限原因仍可被读屏播报，与 `AskDialog` / `Toolbar` 同形。
- **最后一份大数组派生答案也按行级身份交回同一个对象**：`src/lib/refIndexCache.ts` 的
  `createRefIndexCache` / `sameRefIndex` 接进 App 的 `refIx`。`docs` 只要换了数组身份，
  原先就重走整库 DOI/arXiv 索引并由 `idIndexVersion` 再哈希两张 Map，尽管一行都没换；
  `documentIndexes.ts` 与 `libraryOrder.ts` 早已按行身份不动。规则只认行对象身份，
  重建后的两张 Map 必须键、插入顺序与所指向的 `Doc` 对象逐项相同才允许交回旧答案，
  否则首篇带标识符的文献换成新行对象时会把旧 `Doc` 递给悬停与链接按钮；
  `idIndex` 仍是缓存必须逐值对照的参考实现，`idIndexVersion(refIx)` 与代际门逐字不变。
- **三处可选失败各有具名理由**：`FAILURE.bitmapPrefetchOptional` /
  `pdfOutlineOptional` / `pdfMetaIdsOptional` 分别接 `warmAround` 的整条预热链、
  `getOutline()` 与 `readPdfIds` 的兜底 `return {}`。都走 `ignoreFailure` 而不是
  `reportFailure`，因为位图没预热、这篇没有目录、导入的 PDF 没有标识符都是合法答案，
  但空 catch 会让卡在 15 秒上限的 worker 和「本来就没有」在审计里长得一样；
  三处回答、销毁与释放语义逐字不变。
- **剩下的动态状态行与截断说明都能被读屏读到**：全文、回收站、导入、合并重复四块
  pane 的 `.pane-head-stat` 早有全句 `title`，但计数/进度/状态变化不播报；
  与 `NotesView` / `AddByIdView` 同形补 `role="status"`，不改变省略号几何。
  `RefsView` 建索引条里被 `max-width: 40%` 截断的 `.ft-current` 用一份 `currentHint`
  同时喂可见文本与 `title`，和 `FullTextView` 的处理对齐。
- **最后两处无上限的 pdf.js 页读取也各有一道命名上限**：`src/lib/findLanes.ts` 的
  `readFindBatch` 用 `boundedPdfPageRead`（`PDF_PAGE_READ_TIMEOUT_MS`）包住每条泳道的
  `read(n)`，`src/lib/pdftext.ts` 的 `drawTextLayer` 同样包住 `pg.getTextContent()`。
  查找遍历的 `parallelInOrder` 会等在飞泳道、有序批消费者会等这一批，坏页不答时查找条
  整场转圈且没有能伸到 worker 的取消；文本层的 `still()` 只在 await 之后检查，单页
  渲染代次或连续页的 paint 记录同样被永久占住。上限把「永不答复」变成已有 catch
  路径会退休并重试的一页空命中或一次错误，迟到答案仍由 `Promise.race` 挂着处理器，
  其余三条页遍历早已共用这道上限。
- **恢复文献的空答复不再整写库**：`electron/main/ipc/docs.ts` 的 `trash:restore` 改用
  `shared/patchedRow.ts` 的 `patchedRow` 把云端整行答复合进写队列自己的新鲜快照。
  云端答复通常只是回显快照已有的值，无条件展开会让 `replaceDoc` 记一次写，
  `libraryWriteChanged` 随后 stringify 并原子改名整份十二兆字节的 `library.json`，
  只为一次什么都没改的恢复；真有差异仍合进新鲜快照，标题匹配本地 PDF 的路径不变。
- **剩下几条动态行与一处死胡同空态**：全文与参考文献两处「正在…」、标识符查询的失败行、
  多选计数、设置页更新行分别补 `role="status"` / `role="alert"`（错误相位另给
  `aria-live="assertive"`）；回收站筛选到空时，读屏与触屏的落点是那句「没有匹配的文献」，
  出路却只有窗格的 ×，因此同处补 `.ft-empty-action` 的「清空搜索」走同一个 `setQ('')`。
- **第二十九批 coarse 触控**：`.search-wrap > .search` 是主界面最后一个仍按约 29px
  输入基准回答的按压面，而它所在的行早已是 44px（范围下拉、清除 ×、工具栏按钮与菜单项）。
  只在触屏给 `min-height: 44px`，不加宽度下限，`.has-clear` 的省略号节奏与
  `flex: 1 1 auto; min-width: 0` 不动，鼠标窗口量到的矩形不变。
- **批量恢复的空答复也交回同一份行数组**：`src/lib/restoreBatch.ts` 的
  `applyRestoredDocs` 改用 `shared/patchedRow.ts`，`App` 的单条撤销与八条一刷的
  收尾都在 state updater 内比对 `rows === l.docs` 才提交。`trash:restore` 回的是整行
  且通常只是回显屏幕已有的值，无条件展开会让每八条答复都给出新的行对象与新的 `docs`
  数组，重跑 id 索引、检索 haystack、排序与整窗渲染；单条路径早有 `applyRestoreAnswer`
  的同规则。真有差异仍合进当前行，新文献仍按 Map 插入顺序追加，逐值答案与旧
  `some` / `map` 逐条模型一致，输入数组从不被改写。
- **四个本地天花板不再说「连不上网络」**：`useExport.cancelLeave`、`App.cancelRename`、
  `App.readFtStatus` 与 `Toolbar` 的全文入口都给 `raceWithTimeout` 显式传
  `() => unresponsiveIpcError(ms)`。四个通道分别只抬高主进程的停止标志或读本地索引
  状态，默认 `IpcTimeoutError` 的 `timeout` 标记会被 `actionFailure` 归进 network，
  于是丢通道时给读者一句「检查连接」的错方向建议；中性错误落到「操作没能完成，请稍后
  重试」，时长、`finally`、代际门与那条失败横幅逐字不变。
- **最后三条动态状态行都能被读屏播报**：主文献窗格的 `.pane-head-stat` 会随「改目录」
  换掉 PDF 目录，`DetailsPanel` 的 flags 行会在云端 PATCH 期间从说明切成「保存中…」，
  `PdfViewer` 的高亮回执是几秒内带着「撤销」的唯一反馈；分别补 `role="status"` 与
  一条 `sr-only role="status"`。回执里的按钮仍是真按钮，`.pdf-hint` 的 `title`、
  省略号几何与 `.pdf-bar span` 的冒烟选择器都不动。
- **参考文献搜不到时的最后一条出路**：`RefsView` 的「继续索引」按 `status.indexed <
  status.total` 只在索引没建完时出现，而建完才是常见稳态；那支原来只有一段解释检索
  范围的文字，没有任何按钮。现在同一处二选一给出「清空搜索」，复用已有词典键与
  `.ft-empty-action`，走 `panes.onRefsClearSearch` → `paneLive.current.clearSearch()`
  （与搜索框 × 同一条路径，含聚焦回输入框）再 `onScope('all')` 把文献表还给读者。
  `paneLive` 的初始值与每帧刷新都带着 `clearSearch`，`RefsView` 仍只收固定 delegate，
  没有内联箭头；`status && status.indexed < status.total` 与「继续索引」两条旧判据不变。
- **PDF 打开失败的原因也要被播报**：`PdfViewer` 的 `if (err)` 分支早有「重试打开」按钮，
  却是阅读器四条故障行里唯一没有 `role="alert"` 的一条，`<p className="sub">{err}</p>`
  里的原因读屏用户完全听不到。只给外层 `.empty` 补 `role="alert"`，`<p>{t('PDF 打开失败。')}</p>`
  逐字不变（界面语言一致性护栏按整串断言），鼠标窗口与冒烟量到的按钮矩形不变。
- **阅读器里最后七处 worker 往返各有一道命名上限**：`src/lib/pageSizeCeiling.ts` 的
  `boundedPageSize` 与既有的 `boundedPdfPageRead`（`PDF_PAGE_READ_TIMEOUT_MS`）接进
  `PdfViewer.measurePage`、打开文档后的 `getOutline`、`renderTo` 的整条离屏预热链、
  `render` 的可见页读取、`goTo` 的 `getDestination` + `getPageIndex` 两步，以及
  `useContinuousPages.paintPage` 的 `getPage`。这些读取没有能伸到 worker 的取消：尺寸
  不答会占住 `measurePage` 后面的 `posFor` 与 `usePdfAnnotations` 的写队列，让
  `syncHeld` 整场为真、高亮不再落盘；离屏 `render` 不答会让 `PrefetchCache.busy`
  的条目永不退休，读者翻到该页时 `await flight` 也跟着不答；连续列的 `getPage` 不答
  则 `contBusy` 尚未认领、`repaintVisible` 的那对回调不到，于是「第 N 页没能显示」与
  「重试绘制」永远不会出现。尺寸走 `boundedPageSize` 答 `null`，沿用了
  `mergeMeasuredSizes` / `sizeOf` 本就认的空尺寸，其余六处答中性错误，落进各自
  已有的 catch、`p.catch` 清理与失败横幅；迟到答案仍由 `Promise.race` 挂着处理器。
  可见页的 `pg.render(...).promise` 那一轮不改：`pending.current?.cancel()` 在每次翻页与
  缩放时是能到达 worker 的取消；后来补的自动天花板见下面「最后三条 worker 往返」一条。
- **全部标注面板不再吃迟到的整表答案**：`src/lib/notesPaneAnswer.ts` 的
  `createNotesPaneSnapshot` / `notesPaneAnswer` 接进 `App.openNotes`，四处
  `setAnns` 统一先 `annsLive.current.publish(...)`。四条门（挂载读、写入后的合并读、
  打开面板、删除失败后的重读）仍由 `annEpoch` 判定谁能写导出菜单的浅快照，但旧写法
  无论代际都把本次读捕获的 `all` 交给 `setView`，读面板的八秒窗口里画的一条高亮会
  先从新答案落进菜单，随后又被旧表打开面板，面板与菜单说法不一且一直保留到下次打开。
  现在当代答案同时拥有两处，迟到答案仍让面板打开但取 `annsLive` 里最新发布的数组。
  快照在 React 提交顺序之外，避免新答案的 `setAnns` 还没提交就到点的旧答案读到旧行。
- **最后三条 worker 往返也各有一道命名上限**：`src/lib/renderTaskCeiling.ts` 的
  `boundedRenderTask`（复用 `boundedPdfPageRead` 与 `PDF_PAGE_READ_TIMEOUT_MS`）和
  `isRenderCancelled` 接进 `PdfViewer` 的 `getDocument` 加载任务、可见页 render 任务，
  以及 `useContinuousPages.paintPage` 的连续列 render 任务；`render().catch` 与两处
  catch 里的裸 `name === 'RenderingCancelledException'` 统一走纯规则。上一轮刻意留着
  可见页任务，因为 `pending.current?.cancel()` 能在翻页与缩放时到达 worker，但那要读者
  先做出一个动作：加载任务不答会永远停在「正在打开 PDF…」，可见任务不答则
  `render().catch` 拿不到失败行与「重试打开」，连续列任务不答则 `finally` 释放不了
  `contBusy` / `contPending`，`repaintVisible` 也永远画不出「第 N 页没能显示」与
  「重试绘制」。天花板不能取消 worker，迟到答案仍由 `Promise.race` 挂着处理器，
  代际门原样决定谁能落墨；三处答中性本地错误，走各自已有的失败路径。
- **连续列的一页在第一个 await 之前就被认领**：`src/lib/continuousPaintClaim.ts` 的
  `claimPaintPage` / `releasePaintPage` / `releaseClaimedRenderTask` 接进
  `useContinuousPages.paintPage`，`contBusy` 从 `Set` 换成带认领令牌的 `Map`。
  旧写法在 `getPage` 回答之后才 `contBusy.add(n)`，而 `repaintVisible` 的几何、窗口、
  缩放、滚动四个入口可能落在同一次提交里：两次调用都过了 `has(n)` 这道闸，随后都对
  同一个 canvas 调 `pg.render`，pdf.js 拒绝在已有绘制的 canvas 上再开一次，第二个绘制
  失败并留下空页与「第 N 页没能显示」。现在认领发生在 `getPage` 之前，整个绘制体包在
  `try/finally` 里，取消、代际失效、文本层失败与天花板错误都会归还认领；
  `forgetPaints()` 清空簿记后，迟到答案凭令牌既不会释放新绘制的认领，也不会从
  `contPending` 删掉新绘制的任务，`forEach(t => t.cancel())` 仍能取消它。
  `mayCommitPaint` 与两处 `if (!current()) return` 不变。
- **没有本地 PDF 时的失败行可以收起，触屏也有 44px**：下载失败与导入授权文件失败的
  那条 `.pdf-msg` 原来既不能关也不能用键盘收起，只在切换文献时被清掉，而下载失败时
  读者正没有理由切换文献；它还是窗格里唯一没有按到第 15 批 coarse 规则的按压面。
  现在与阅读器里另一条可关闭状态行同形：`tabIndex={0}`、`aria-label={msg}`、
  `onClick`、`isActivationKey(e) || Escape` 且 `stopPropagation`，因此自动命中已有的
  `.pdf-msg[tabindex]` 指针、聚焦环与触屏 `min-height: 44px`。这一分支在 `.pdf-pane`
  挂载前提前 return，所以刻意不把焦点交回 `paneRef`；`role="alert"` 仍是四条故障行之一。
- **更新失败行自带「重试」**：`StatusBar` 新增可选 `onRetryUpdate`，`error` 相位在
  `.status-restart` 上给出 `t('重试')`，复用已在第 1 批 coarse 里拿到 44px 的按钮样式。
  `updateIdleDelayMs` 一直刻意让错误行留到读者动手，四句错误文案又都在叫人重试，
  但行内原本只有 `downloaded` 相位的「重启并安装」，真正的重试藏在「更多 ▸ 检查更新」
  或设置页。App 抽出一个稳定的 `retryUpdate` 给状态行与设置页共用，仍是
  `actionGuard.attempt('检查更新', …)` + `updateCheckAnswer(window.api.checkUpdate())`
  那条链，错误仍进 `setErr`；`restartUpdate` 与 `onRestartUpdate` 的接线逐字不变。
- **两次「什么都没改」的整窗重绘被挡在答案对象之外**：`src/lib/haystacks.ts` 新增
  `sameHayDerived`（三张 id Map 用 `documentIndexes.sameAnswerMap` 逐项带插入序比对，
  词集按成员比，`corpusVersion` 单独比），`createHayCache().build` 在逐值相同的时候交回
  上一份 `HayDerived`，并让 `lastWords` 继续指这份答案自己的词集以保住版本门。
  `src/lib/savedCounts.ts` 用同一个 `sameAnswerMap` 在徽标数不变时交回上一份 Map。
  一次复制了 `docs` 数组却没换任何行对象的写、`folderBatch` 的 `movedSet` 为空、
  或一次只回显已有值的整行答复，原先会给 `search` / `savedCounts` 的四个依赖换新身份，
  于是重跑两次 O(N) 派生并重画整窗；现在 `computeLibrarySearch`、`savedCounter` 的徽标
  遍历与 `memo(FolderTree)` 的 `savedCounts` prop 都按身份跳过。
  逐值答案与旧「总是新建」模型一致，行对象真被替换或词集真变了仍给新答案。
  版本门、逐行 `formsFor` 与 `WeakMap` 缓存的形状都不动。
- **PDF 协议守卫与 perf 计时环不再按秒整库重建**：`electron/main/index.ts` 的
  `knownLocalPdfs()` 原来靠一秒 TTL 记住 `localPdf` 路径集，pdf.js 每页几次 range
  请求里只要隔了一秒，第一个请求就在主进程同步走完整份库快照、对几千条路径做
  `path.resolve` 与大小写折叠，还让刚挂上的 PDF 最长一秒被判 `403`。现在
  `shared/pdfGuardCache.ts` 的 `identityCacheHit` 按 `loadLibrarySnapshot()` 的对象身份
  复用答案：快照带纳秒戳检查、每次写库都换身份，所以身份既是更便宜也是更新鲜的规则。
  `knownPdfRoot()` 去掉同一道 TTL，直接读已带戳检查的 `loadConfig()`，改 PDF 目录后
  下一次请求就生效；`roots: [knownPdfRoot()]` 与 `knownSet: knownLocalPdfs()` 的接线不变。
  `electron/main/ipc/timing.ts` 的 `--perf` 记录改用 `shared/timingRing.ts` 的定长槽位环，
  满环后每次 `push` 覆盖最旧槽并移动 head，不再做 `slice(-MAX_RECORDS)` 的四千元素复制；
  那次复制恰好发生在量 `totalMs` 的 `.then` 里，既抬高读数又压住同轮 IPC。
  `getIpcTimings()` 仍按最旧到最新给数组，`summariseIpcTimings()` 的显式列表口径不动。
- **三处 StrictMode 清理后复用的存活标志会复活**：`usePdfAnnotations`、`AddByIdView`
  与 `ImportView` 原来都只有 cleanup-only 的 effect，React 18 StrictMode 首次挂载
  随即清理、第二次挂载复用同一批 ref，`alive` 便永久为 `false`。高亮写回的答复与
  失败重试行、两百条标识符整批查询、导入进度与完成横幅和忙碌复位全部被静默丢掉，
  而主进程那边的写照样发生。三处改成 setup 里 `alive.current = true`（两处另把
  `stopRef.current` 复位），与 `useFullText` 和 `exportRunLife.revive()` 同一形状；
  真正的卸载仍按原规则置 `false` 并抬起停止位。
- **导入预览的两个批量选择答案**：`src/lib/importSelection.ts` 的 `allImportable` 与
  `sameImportSelection` 接进 `ImportView` 的「全选」/「取消选择」两枚 `mini-btn`。
  几千条 BibTeX 里只想导入两条，原先必须逐页逐行取消勾选；`全选` 沿用初始选择的
  规则，已判重复与已落盘的条目不进选择，返回数组保持索引顺序，导入池的顺序语义与
  「只有失败项留在选择里」的收尾都不变。两个 delegate 与 `toggle` 一样只建一次，
  答案没变时交回同一个 `picked`，不惹整窗重绘。词典键 `全选不会勾选已判为重复的条目`
  只进 tooltip，屏幕阅读器听到的按钮名仍是短词。
- **两个检索面板首屏各有一次可点的出路**：`FullTextView` 与 `RefsView` 的
  `输入要找的词` 是进入面板后的默认屏幕，却说的是工具栏里的输入框；现在各补一枚
  `聚焦搜索框` 按钮，接 `panes.onFocusSearch` 把焦点与选区交给 `searchRef`。
  `AddByIdView` 的「回到输入框」是既有范式，其余终态本来都以按钮收尾。新按钮用
  `ft-empty-action`，与 `mini-btn` 一样已由第二十四/二十五批 coarse 触控规则给到
  44px 触屏高度，鼠标窗口测到的矩形不变。
- **下拉菜单有名字，排序列头留得住焦点环**：`MenuButton` 的 `role="menu"` 补
  `aria-label={label}`，`label` 本来就是不含 `▾` 的纯词典词，五个使用点都不用改。
  `DocTable` 排序下划线由内联 `boxShadow` 换成 `table.css` 的 `.col-sorted`；内联值
  的优先级压过 `base.css` 的 `[tabindex]:focus-visible` 环，键盘落到可排序列头时只剩
  与 hover 相同的低对比底色，而组件注释还写着「CSS 已经给了焦点环」。
  `.col-head > div.col-sorted[tabindex]:focus-visible` 同时保留 2px 环与下划线，
  高对比模式下 `base.css` 的 `outline: Highlight` 仍接管。
- **第三条页遍历的批间等待也走小泳道**：`src/lib/pageWalk.ts` 的 `createPageWalk`
  用 `orderedBatchLanes.ts` 的 `consumeOrderedBatches` 让读取中和等待消费的结果合计不超过两批，
  复用环形槽位、按批序消费。连续页的链接与引文标记原本一批八个页读完才起下一批，
  每页两三次 pdf.js worker 往返首尾相接；批内四泳道、一批一次 publish、保序发布、
  坏页回空数组与 `isDead` 门都不变。另两条页遍历（参考文献列表、在 PDF 里查找）
  早已用同一条小泳道。claim 放在 worker 真正起批时、而不是做计划时，另一路 `ensure`
  仍能在该页被读前拿走它；死门或失败泳道同样在 `finally` 里释放自己认领的页。
- **窗口最大化的一次性读不再盖掉更新的推送**：`TitleBar.tsx` 的
  `onWindowMaximized` 是活答案、`windowMaximized()` 是八秒的一次性读，原先只有
  `dead` 一道门；启动那几秒里按了最大化，迟到读会把旧的 `false` 写回，字形直到
  下一次切换才对。改用 `themeAnswer.ts` 的 `createThemeAnswer<boolean>`，与
  `useConfig` 处理系统外观同形；`false` 是合法答案，落地必须用 `!== null` 判。
- **启动标注同步的最后一条无上限通道**：`src/lib/startupMarksAnswer.ts` 的
  `startupMarksAnswer` 与 `timing.ts` 的 `STARTUP_MARKS_ANSWER_MS` 接进
  `useLibrary` 的 `syncAnnotationsAtStart()`。主进程的 `STARTUP_MARKS_DEADLINE_MS`
  只管自己的整段 pass，renderer 的 invoke 没有时钟；丢通道时这条 fire-and-forget
  链既不落地也不失败，连 `skippedTotal` 的具名诊断都拿不到。多出的 30 秒余量让
  主进程先说出更具体的原因，中性 `unresponsiveIpcError` 不把本地通道说成网络故障；
  `Promise.race` 仍给迟到答案挂处理器，`ignoreFailure(FAILURE.startupAnnotationSync)`
  与冒烟依赖的那一次调用点逐字不变。
- **三个本地筛选框也有上限说明**：`paneFilterInput.ts` 早导出 `paneFilterAtCap`，
  却只有纯单测没有调用者；`FolderTree`、`NotesView`、`TrashView` 三处输入框现在用
  它接 `aria-describedby` 与 `role="status"` 的 `.cap-hint`，复用工具栏与单行对话框
  的整句词典键和新增的「筛选词」。粘贴到 `PANE_FILTER_CAP` 的尾巴原先静默丢失。
  三处 `.pane-head-stat` 补与可见文本同源的 `title`，省略号里被切掉的句子仍可读。
- **文献编号与本地路径各有一键复制**：`DetailsPanel` 的「文献编号与本地文件」区
  原先只有「在文件夹中显示」「用系统程序打开」，UUID 与绝对路径这两串最难手抄、
  又最常被拿到别处用的值只能靠选中复制。新增两枚 `mini-btn` 走
  `runBoundAcknowledgedAction` + `window.api.copyText`，与行菜单的「复制文件路径」
  共用词典键和失败键，丢通道时同样有短上限与可操作的失败行。
- **第三十批 coarse 触控**：印刷页上的 `.pdf-link` 只有一行文字高，第十批让 `↗`
  与「库内」徽标在触屏常显，却没放大按压面；`::after` 已被徽标占用，隐形回答区
  放 `::before`，沿用第十六批 `.cite-hot` 的 `inset` 并继承标注时层的
  `pointer-events: none`。`.technical-details .mini-btn` 是最后一组约 29px 的小命令，
  只给 44px 高度，不加宽度下限，`.technical-body` 的换行与鼠标矩形不变。
- **看得见却拿不到的值统一走一枚有界复制按钮**：`src/components/CopyValueButton.tsx`
  把 `runBoundAcknowledgedAction`、`window.api.copyText`、`sr-only role="status"` 的
  「已复制」回执与卸载时清掉的回执定时器收成一处，接进来源链接、引用键徽标、
  全窗阅读标题、回收站详情的 DOI / arXiv / 路径 / 编号、设置页的 PDF 目录 /
  命名模板 / 版本号。这些值都被省略号裁过，全文只在 `title` 里；原先要拿走它们
  只能手抄，或从回收站先恢复一篇再回库里右键。翻译器取自 context，失败键与
  `label` 都是词典键，英文界面不会冒中文；按钮是 `button.mini-btn`，第一批 coarse
  的 44 × 44 与 `base.css` 的 `:focus-visible` 环天然覆盖，不新增触控批次。
  来源链接的复制是 `<a>` 的兄弟而不是子节点，避免嵌套交互元素吞掉打开动作。
- **标签栏与配置校验收在同一道具名上限下**：`shared/pathPolicy.ts` 导出
  `MAX_OPEN_PAPERS`，`openPapers.ts` 的 `upsertPaper` 只留最近的 cap 个标签、
  `restoreOpenPapers` 取前 cap 个 id、`openPaperConfigFor` 也按同一后缀写盘并让
  `activePaperId` 只从真正写出的 id 里挑。此前 `upsertPaper` 无限追加，而
  `safeConfigPatch` 对超过 50 个的 `openPaperIds` 整键丢弃，第 51 个标签在屏上
  看着正常、下次启动整条标签栏消失；现在画出来的与存下来的永远是同一份答案，
  标签 DOM 节点数也有上界。
- **PDF 查找的文本缓存有两道具名预算**：`src/lib/pageTextCache.ts` 的
  `BoundedPageTextCache` 以 `FIND_TEXT_CACHE_PAGES=64` 与
  `FIND_TEXT_CACHE_CHARS=2000000` 做 LRU，`textRunChars` 注入字符代价；
  `pdffind.findInPage` 的第二个参数改为 `PageTextStore<TextRun[]>` 接口（普通 Map
  仍满足），`usePdfFind` 用新缓存替掉裸 `new Map()`。一次 Ctrl+F 走的是按页序的
  一趟扫描，旧 Map 却把整本书每一页的 `TextRun[]` 留在渲染进程直到换文献；
  `scan.cancel()` 语义、命中答案与 `smoke` 的 `findHits` / `findPages` 判据不变。
  单页成本超过整个预算时该页不缓存、下次重读，不会为了一页挤掉其余全部页。
- **阅读模式的状态不靠颜色说，进度行的整句不靠播报说**：`Toolbar` 的
  `reading-button` 补 `aria-pressed={p.view.kind === 'reader'}`，与 `全文`、
  `详情` / `PDF` 两处模式开关同形；按钮标签恒为「阅读」，`title` 只是描述，
  读屏用户此前听不出整窗已进入或退出阅读模式。`AddByIdView` 的查询进度
  `.pane-head-stat` 补与可见文本同源的 `title`，窄中栏把 `200 / 200` 切成
  `200 / …` 后，鼠标与 `TouchTooltip` 的 `:focus-visible` 提示仍能读到整句。
- **连续模式的逐页答案有一道命名窗口**：`src/lib/lazyPageValues.ts` 的
  `LAZY_PAGE_VALUE_SPAN=24` / `pruneLazyPageValues` / `setLazyPageValue` 接进
  `useLazyPdfPages` 的两条写入口，`pageRef` 让窗口跟着当前页走而不把 `page`
  加进 walk 的依赖。链接与引文标记原本把每一页的答案铺进同一个对象，只有换文献
  才清空：500 页论文要 63 次 O(N) 展开、留 500 个键与两份常驻 ReactNode 树，
  而实际挂载窗口只有邻页几页。现在批答案按窗口覆盖、窗口内页沿用同一数组引用
  （`PdfViewer` 两个 layer memo 的命中规则不变），无变化时交回同一对象省一次重绘；
  连续模式的 `ensure(page)` 让离开窗口的页在滚回来时重新读一次，`ensure` 原有的
  known / busy / lazy 三重门仍挡住与 walk 或自己重复的读。
- **文件夹按压代际的 Map 也有预算**：`folderAnswer.ts` 的
  `FOLDER_PRESS_EPOCH_KEYS=256` 给 App 全生命周期唯一的 `latest` 一张按最近
  claim 排序的表，超出时删最旧的一对文献与文件夹；被删的键 `isCurrent` 自然为假，
  迟到答复本就不该写行，重复按同一枚芯片会把该键移到表尾。
- **行菜单标题的全值终于到了提示里**：`App.menuHead` 现在交整句标题，
  `headLabel` 只裁可见的那 40 字，`RowMenu` 的 `title={head}` 与触屏长按提示
  因此不再重复省略号；208px 卡片、`.row-menu-head` 的省略号样式与读屏用的
  `aria-label` 都不变。详情页 `id {doc.id}` 与回收站 `文献 id：{id}` 统一改为
  `文献编号：{id}` 的词典键，英文界面不再冒出两个不同写法的内部字段名。
- **每一条失败横幅都有一个可操作的下一步**：全局 `.err` 的字符串分支多数是
  「读取本地文献库失败」「导入 PDF 失败」一类没有专属重试入口的错误，此前只有
  一个 `×`。现补 `CopyValueButton` 用短上限复制整句原因，`onErr={setErr}` 给出
  可重试的失败行，词典键 `复制这条提示` 随界面语言走；`.err .copy-value` 只固定
  宽度，`.err-text` 的整句换行与 coarse 的 44px 规则照旧。
- **最后两处上限说明与输入框接上了**：`SetupGuide` 两枚凭据框与 `AddByIdView`
  的粘贴框原本只画出一句 `.setup-err` / `.cand-hint`，却没让 `aria-describedby`
  指到它。现补 id 与 `inputCapMessage` 的 `sr-only` 数字说明，凭据框的 `onChange`
  另走 `clipInputText` 挡住绕过 `maxLength` 的输入法；可见文案、禁用态、按钮与
  词典键完全不变。
- **保存的搜索名称进了提示，候选元数据也补上了整句**：`savedSearchTip` 把
+  `s.name` 放在检索条件之前，`FolderTree` 的行 `title` 与触屏长按提示因此同时
+  说出读者自己起的名字和被裁掉的条件；`DetailsPanel` 的 `CandidateRow` 给
+  `.cand-row .n` 补 `title={meta}`，与 `AddByIdView` 同名规则对齐，年份与期刊名
+  不再只能看到省略号。两处都复用已有词典键与样式，不改按压面。
- **没有本地 PDF 的那一屏终于有设置入口**：`PdfViewer` 收 `onOpenSettings`，
+  `App` 把原来只给工具栏的稳定 `toggleSettings` 提前声明并同时交给阅读器；
+  `!doc.file_attached` 分支的文案两次叫读者去设置重选 PDF 目录，却一枚按钮都没有，
+  现补 `.ft-empty-action` 的「打开设置」。云端有附件与需要凭据的两条分支仍各只有
+  一枚动作，`.empty` 的换行与 coarse 规则不变。
- **两处动态读数现在会被读屏说出来**：`Settings` 的字号 `.set-val` 补
+  `role="status" aria-live="polite"`，`FullTextView` 阅读器故障态的 `.empty` 补
+  `role="status"`；前者按 A−/A+ 后能听到实际字号，后者索引刷新后能听到随界面
+  语言走的具体原因，原始英文异常仍只在 `title` 里。
- **第三十一批 coarse 触控**：印刷页上的 `.cite-hot::after` 与 `.pdf-link::before`
+  由 `inset: -10px -8px` 改为 `-16px -8px`，与 `.ann-hit::after` 同形；缩小到
+  一行文字 10–14px 时回答区约 30–34px，现在到 44px。两枚伪元素仍在标注时层里
+  继承 `pointer-events: none`，键盘焦点环、hover 与鼠标窗口量到的矩形不变。
- **一次捏合不再换一百次整窗重绘**：`src/lib/zoomWheelSchedule.ts` 的
  `ZOOM_WHEEL_RATE` / `ZOOM_WHEEL_FRAME_MS` / `zoomWheelFactor` /
  `createZoomWheelSchedule` 接进 `PdfViewer` 的 Ctrl + 滚轮监听。触控板捏合在
  Chromium 里是一秒上百个 `wheel` 事件，旧写法每个事件都 `setScale` 一次，于是整窗
  重绘、`useContinuousPages` 的 `forgetPaints()` 与把锚点放回光标下的
  `getBoundingClientRect()` 也各来一次。合并宿主用 16ms 定时器而不是
  `requestAnimationFrame`：窗口被遮挡时 Chromium 不再投 BeginFrame，待跑的那一段
  手势会一直压在累加器里；定时器是同一档预算且卸载时清掉。缩放本就是指数，一帧内
  累加 delta 后按 `Math.exp(-sum * rate)` 只写一次；整帧轨迹不撞 `MIN_SCALE` /
  `MAX_SCALE` 时与逐事件连乘等价，撞到边界时以整帧净手势为准，不再因中途截断丢掉
  反向那一段；`anchor.current` 仍取该帧最后一个事件，布局效果仍只在
  一次 scale 变化后跑。`createFrameSchedule` 是同形但丢事件不丢载荷，不能复用。
  `dispose()` 在卸载时取消待跑帧并清掉累加值，迟到回调由 token 挡住。
- **总页数不再只是看得见的一个数**：页码框补 `aria-describedby="pdf-total-pages"`，
  `/ {numPages || '…'}` 的 `<span>` 补 `id` 与 `role="status" aria-live="polite"`；
  与同一工具条的 `.pdf-zoom-val`、设置页的 `.set-val` 同形。冷解析完成时总页数从
  `…` 变成实数，此前读屏用户既听不到「/ 120」，也听不到这一变化。只加属性，
  几何、页码框的 Enter/Escape 与冒烟计数不变。
- **两条真机纯判据跟上两批预读**：`electron/main/smoke.ts` 的「死亡页遍历丢弃待发布批」
  与「中途杀掉的页遍历不再发布」原先断言恰好八次读且没有 `read:9`，是单批串行时代的
  形状；`pageWalk` 改走 `consumeOrderedBatches` 后第二批会在死门抬起前已经读走自己的页。
  两条判据改为「至少一批读、至多 `PAGE_BATCH_SIZE * ORDERED_BATCH_LANES` 批读、零发布、
  零遗留 claim」，仍不是可以空过的断言；另补一条捏合合并规则与取消帧的真机纯判据，
  逐值对照旧的逐事件连乘。

- **全库词集判定不再先展开成大数组**：`src/lib/haystacks.ts` 的
  `corpusWordsChanged` 接进 `createHayCache().build` 的版本门。旧写法
  `[...corpusWords].some(...)` 每次 `docs` 换身份就分配一份与语料词集等大的
  数组再全走一遍，只为问「有没有旧答案没见过的词」，而星标、单行 patch、
  导入 flush 都走这条最热的路径；新规则先比大小，`for...of` 遇到第一个新词
  就停。大小不同仍要升版本（词消失也会改变近配门），`sameHayDerived` 的
  四表逐值比对与「答案不变交回同一对象」逐字不变。
- **参考文献尾部的累积改按页分块**：`createRefListDecider` 的 `later`
  换成 `laterPages: string[][]`。旧写法每走一页 `unshift(...rows)`，把此前
  六十页累积的每一行整体后移，倒着找 `References` 这条门禁路径因此是
  O(页数² × 行数) 的纯数组搬移；现每页只复制自己的行，遇到标题才把分块
  按倒序展平一次交给 `parse`，`parse` 看到的行序列、首个可信标题、命中页
  与条目逐值同旧模型。`findRefList` 的泳道批读、两批预读与 `alive()` 不变。
- **整条参考文献页遍历有具名上限**：`timing.ts` 的
  `REF_LIST_WALK_TIMEOUT_MS`（四个 `PDF_PAGE_READ_TIMEOUT_MS`）经
  `raceWithTimeout` 包住 `pdfrefs.ts` 的 `consumeOrderedBatches` 整条链。此前
  只有每页 15 秒与每批泳道有钟，一条慢慢答而非不答的 worker 链可以让
  `lastPage` 一直为 0、所有 `[n]` 标记静默不出且没有任何可查的失败行；
  到点由 `usePdfRefs` 既有的 `FAILURE.refListOptional` 具名忽略，天花板不
  取消在飞读取，`Promise.race` 仍给迟到答案挂处理器。
- **文件夹子树集合只跟着自己的输入走**：`App` 的 `folderIds` 从
  `computeLibrarySearch` 的 `useMemo` 里提到自己的 `useMemo([folderId, tree])`。
  选中根文件夹时这是几百个 id，原先每个按键、每次筛选与每次进度推送都重建
  一次；搜索答案与门控逐值不变，依赖表里由 `folderIds` 顶替 `folderId` 与
  `tree`。同源收口还有两处：`paneDelegates.onNotesCopy` 自己用
  `localAckAnswer` 带上那道短上限，`NotesView` 的失败行与剪贴板门照旧；
  `usePdfAnnotations` 与 `PdfViewer` 删掉早已被 `annsByPageNumber` 取代的
  `annsOn` 全表过滤闭包，免得后来者把按页索引退化回 O(页数 × 标注数)。
- **查找栏记住刚关掉的那个词**：`usePdfFind` 用
  `rememberRecentSearch` 在 `closeFind` 与换文献的 effect 里把当前词收进
  一份至多 12 条、大小写不敏感、超过 120 字不收的会话历史，`findTerm` ref
  让 `closeFind` 不必把 `findQ` 加进依赖而重装全局键盘监听；`PdfViewer`
  补 `<datalist id="pdf-find-history">` 与 `list`，与主搜索框同用原生建议
  表，不进 Esc 栈、不加浮层。`setFindQ('')` 与「不留无主蓝框」的理由不变；
  输入框的 `title` 复用同一句「聚焦后按 ↓ 选最近用过的搜索词」。命中计数
  抽成一份 `findCountLine` 同时喂可见文本与 `title`，`DupesView` 的
  `.pane-head-stat` 与其余 pane 同形补 `title={rowStat}`。
- **单条引文与四处快捷键**：引用卡 `.cite-row` 补 `CopyValueButton`，`value`
  走 `citeCardCopyText([it])`，与整卡复制同一个 `[n]` 前缀、同一道短上限、
  失败行与「已复制」回执；`.cite-tx` 补全句 `title`，`.cite-row .copy-value`
  只居中不换几何，触屏仍由第一批 `button.mini-btn` 的 44px 回答区覆盖。
  `shortcutHelp.ts` 的 `SHORTCUT_ACCESSIBLE_KEYS` 是快捷键表的机器可读副本，
  `Toolbar` 的搜索框与复制引文、`Settings` 的字号加减各补
  `aria-keyshortcuts`；`cite.ts` 的 `citeStyleHint` 把当前样式的 label 与
  `sample` 放进 `<select>` 的 `title`，`aria-label` 仍是短名，原生
  `<option title>` 保留不动。列头的 24px 宽轨道不动：触屏已有 44px 高，
  借右侧 20px 会盖住相邻列头的排序命中区。
- **全文语料有一道空闲退场钟**：`shared/corpusIdle.ts` 的
  `CORPUS_IDLE_MS`（十分钟）、`corpusIdleShouldEvict` 与 `createCorpusIdle`
  接进 `fulltext.ts`。`blob` 是一整串、没有字节预算，实测首次 `ft:search`
  后 728 MB V8 堆一直留到关窗或重建索引。现在主机只有一枚定时器：
  `keepCorpusAlive()` 在同步 / 异步读命中、异步读填满与重新装甲时都重设
  同一枚 `unref` 钟，`invalidateCorpus()` 仍是唯一的作废门并 `retire()`；
  钟到点时先问 `expired(busy, reading !== null)`，建索引或在飞读只重装甲，
  不碰读者已经捕获的 `corpusGeneration`。下一次查询走原样的
  `fsp.readFile` 异步读，不改搜索算法、不改偏移表，也不拿首次搜索延迟换峰值。
  `tests/key-ownership-and-corpus-surfaces.test.ts` 的 `invalidateCorpus()`
  字面调用计数随这第八处调用改为 8。
- **参考文献只存一份正文，归一化按行对象算一次**：`shared/refHay.ts` 的
  `createRefHay(normalise)` 接进 `refsindex.ts`。此前每条 entry 同时写
  `text` 与 `hay = normaliseQuery(text)`，常驻内存和每次 checkpoint 的
  `references.json` 都翻倍。现在写入只留 `text`，精确扫描与近似兜底两处
  共用 `const hay = refHay(e)`，WeakMap 以 entry 对象为键：build 整对象替换
  天然就是失效规则，旧缓存里带 `hay` 的行按原值读回，`isEntry` 的可选判定
  与 `version: 1` 都不动，所以旧索引无需重建。别把 `normaliseQuery` 换成
  别的实现或改成按 `entriesVersion` 清表，否则行对象复用时会拿到过期副本。
- **查找边界只在答案变了的时候提交**：`src/lib/findPublishBeat.ts` 的
  `createFindPublishBeat` 与 `countFindPublishes` 接进 `usePdfFind.runFind`。
  `shouldPublishFindHits` 每八页开一个发布槽，旧写法不管这八页有没有新命中
  都复制整份 `all` 并让整个阅读器重渲染；千页论文里只在三页出现的词也要
  付 124 次相同答案。`beat.note(hits.length)` 记脏、`shouldPublish(boundary)`
  消费一次，边界规则、首个命中开栏与 `finish` 的最终答案逐字不变，密集词
  仍是 124 次，稀疏词降到实际有变化的拍数。
  `countFindPublishes` 是同一规则的无 pdf.js 对照，三份发布链源码串护栏
  已同步到新形状。
- **六张位图除条目数外还有一道字节预算**：`src/lib/bitmapBudget.ts` 的
  `BITMAP_CACHE_MAX_BYTES`（256 MB）、`bitmapBytes`、`bitmapCacheDecision`
  与 `bitmapBudgetDropCount` 以可选的 `PrefetchBudget<T>` 接进
  `pdfcache.ts`，`PdfViewer` 只传 `costOf: (c) => bitmapBytes(c)`。
  `MAX_SCALE = 6` 配高 dpr 时一张信纸页约 279 MB RGBA，六张接近 1.6 GB；
  现在单张超过整份预算的画布不占槽，但 `warm` 仍把画布交给等在 flight
  上的翻页，所以 refusing to cache 不会让页面空白；总额超预算先淘汰最旧
  条目。`fits()`、`bitmapKey`、`pfSize/pfKeys/pfWarm`、两次 `.stamp()` 与
  不传预算的泛型缓存逐字不变，冒烟与 `renderer-pure` 的旧断言无需改。
- **保存搜索徽标的近匹配门只按 haystack 身份重扫**：
  `src/lib/allowNearCache.ts` 的 `distinctQueries` / `allowNearShape` /
  `scanPendingQueries` / `createAllowNearCache` 接进 `savedCounts.ts` 的
  `prepareRules(input, pendingFor = scanPendingQueries)`，counter 传
  `nearGate.pendingFor`。此前改文件夹名、增删保存搜索、切 scope 都会让
  `haystack` 身份不变却重跑全语料的 `String.includes` 以得到同一个布尔向量；
  现在只有 haystack 换了 Map 对象或去重后的查询集变了才重扫。
  `countSavedSearches` 仍走原样参考实现，行级 WeakMap 答案与
  `sameAnswerMap` 逐字不变；两份过期源码串护栏改指新模块。
- **五处短复制按压成功时给一句回执**：`src/lib/copyReceipt.ts` 的
  `copyReceiptLine` 与 `copyReceiptAfter` 接进 App 的三条右键菜单与
  `DetailsPanel` 的两枚按钮。菜单按完即关、屏幕无变化，原先只有失败行，
  用户得切到别处粘贴才能确认剪贴板；现在成功答案在 `.pdf-msg
  role="status"` 或详情的 `.meta-note role="status"` 上说一句整句词典键，
  计数是真正写进去的值数而不是选区大小（路径按压本来就知道只有部分行
  有本地 PDF）。`runBoundAcknowledgedAction` 的九处与五处调用、失败行、
  短上限与忙碌门逐字不变，`copyReceiptAfter` 只加一层 `.then`，迟到答案
  仍有处理器；`tests/i18n.test.ts` 的整句键与 `translatedKeys()` 同步。
- **笔记失败态播报、标注空态以按压收尾**：`src/lib/notesStatusLine.ts` 的
  `notesStatusAnnouncement(status, failed, t)` 让 `DetailsPanel` 的 `.field`
  多一条 `.sr-only role="status"`；读失败优先于待保存、再优于正在读取，
  恢复按钮留在 live region 外，避免一次变化播两遍。`PdfViewer` 标注侧栏
  的「这篇还没有标注」补一枚 `.ft-empty-action` 的「回到页面，拖选文字
  即可高亮」，接已有的 `setSide('none')` 与 `paneRef.current?.focus()`；
  两处都沿用第二十四/二十五批 coarse 的 44px 回答区，未加触控批次。
- **篇内查找的命中数组有一道上界，计数行也照实说**：`src/lib/findHitCap.ts` 的
  `MAX_FIND_HITS`（2000）、`appendFindHits` 与 `findCountLine` 接进
  `usePdfFind.runFind` 的一次追加和 `PdfViewer` 的 `findCountLine`。此前高频词在千页
  PDF 里让 `all` 无界增长，每八页复制一次 `[...all]`，并连带重建 `findHitsByPage`
  与逐页蓝框；现在遍历、批次预读、`beat.note(hits.length)`、`s.publish([...all])`、
  `s.finish(all)` 与首个命中开栏逐字不变，只是数组不再长过 2000。到顶时计数行改说
  「只显示前 2000 个」，不把截断的答案报成全篇总数；整句是词典键，`title`
  与 `role="status"` 仍能读到全句。真机冒烟有两条纯判据分别按固定输入核对
  这两道上限，不靠回读产品源码串。
- **十处「显示更多」共用一道硬上限，分页末尾有一句解释**：
  `src/lib/resultCap.ts` 的 `RESULT_MAX_SHOWN`（512）/`capShownLimit`/
  `resultCapReached`/`resultCapLine` 接进 `resultPaging.ts` 的 `shownLimit`、
  `nextPage`、`remainingCount`，十个调用组件一行都不用改。到达上限时 `nextPage`
  返回 `null`、`remainingCount` 归零，新增的 `ResultCapHint` 在十个 pane 的分页器
  旁各补一条 `.cap-hint role="status"`，说明收窄条件能看得更全；按钮数量、
  44px 回答区与 `.ft-more-pager` 的形状不变。文件夹树的两扇窗口与树内
  F2 改名框也共用这条规则。
- **F2 改名框与命名对话框共用上限**：`src/lib/folderNameCap.ts` 的
  `FOLDER_NAME_CAP`（`MAX_DIALOG_TEXT`）、`clipFolderName`、`folderNameAtCap`、
  `folderNameCapMessage` 接进 `FolderTree` 的 `<input className="rename">`，
  补 `maxLength`、`aria-describedby` 与一条 `.cap-hint sr-only role="status"`。
  此前长粘贴到 `folder:patch` 才被 `isCloudPatchAllowed` 拒掉，只剩一句通用
  失败行而名字静默不变；筛选框的 `capMessage`、树行栅格与触控热区逐字不变。
- **Ctrl/⌘+Enter 的可访问名归真正接它的控件**：`shortcutHelp.ts` 的
  `SHORTCUT_ACCESSIBLE_KEYS.runIdentifier`（`Control+Enter`）接到
  `AddByIdView` 的 textarea 的 `aria-keyshortcuts`。此前只有「查询」按钮的
  `title` 提到这个键，而 handler 挂在输入框上；按钮 `title`、键盘门、
  `MAX_ID_PASTE_TEXT` 与设置页快捷键表逐字不变。
- **排序键之外不认计数地图的新身份**：`src/lib/libraryOrder.ts` 新增
  `countsAffectSort(sort)`（只有 `citation_count` 为真），`sorted()` 的缓存快路
  由无条件的 `order.counts === citationCounts` 改为
  `(!countsAffectSort(sort) || order.counts === citationCounts)`。全库补查每篇
  推一次 `citationCounts:changed`，`citationCountValues` 因而最多换 6000 次身份；
  旧接线在按标题、年份或作者排序时也每次付一次整库 `map + sort + map`。
  按被引排序列仍逐值重排，`sortedLibrary`、`sameOrder`、`filtered` 与 `order.counts`
  的记录方式逐字不变。
- **被引次数表的重复答案不落盘**：`shared/citationCountsRow.ts` 的
  `sameCitationCountEntry` / `mergeCitationCountRow` 比较 `count` / `source` /
  `doi` / `fetchedAt` 四个可见字段，接进 `recordCitationCounts()` 的
  `queueJsonTransform` 链头；无变化时答 `SKIP_JSON_WRITE`，与 `store.ts` 四处
  读改写门同形。补查期间在详情面板重复问同一 DOI 不再把整张表
  `JSON.stringify` 一遍再 rename；`fetchedAt` 进比较式，所以「读取于」照旧更新。
  返回值 `[...accepted.values()]` 与推送载荷不变；把整轮写合并成一次仍属未做的
  存储形状改动。
- **忙提示报的是真正在跑的动作**：`src/lib/actionGuard.ts` 的 `running` 由布尔
  换成装名字的盒子（`{ what: W } | null`），`run()` 收到第二次按压报
  `busy(running.what)`。一次几分钟的「全量同步」期间按「新建文件夹」，
  旧文案说「「新建文件夹」还在进行中」，对自己刚按的动作给了假状态；现在说
  真正在跑的那一条。全局闸门、`attempt`、失败文案与 `finally` 释放都不变，
  盒子让 `W` 含 `null` 时 `isBusy()` 也不会误判。
- **第四个窗格筛选走 deferred**：`FolderTree` 的 `rows` / `visibleSaved` 与两扇
  分页器的 `pagingKey` 改读 `useDeferredValue(filter)`，输入框 `value`、
  `atCap`、清除 ×、Esc 与上限提示仍读即时的 `filter`。此前 256 行分页只限制绘制，
  每次按键仍同步遍历整棵文件夹树与全部保存搜索；与 `NotesView`、`TrashView`
  和库搜索框的规则一致，空格子的句子与触控热区不变。
- **全部字段输入框知道云端 PATCH 的上限**：`DetailsPanel` 的
  `.all-fields-input` 补 `maxLength={MAX_CLOUD_BODY_STRING}`、
  `aria-describedby` 与 `setFieldEdit` 里的 `clipInputText` 第二道防线，
  整张展开表共用一条 `id="all-fields-cap-hint"` 的 `.cap-hint role="status"`。
  这是唯一直接喂云端 PATCH body 却不知道上限的可编辑框：长粘贴原先被
  `isCloudPatchAllowed` 拒掉，只留一句泛化的「保存失败：操作没能完成」。
  抽象、笔记与批量编辑的三套上限和词典句逐字不变。
- **导入失败横幅与成功横幅不再同形，且自带重试**：`ImportView` 的失败行改
  `.pdf-msg import-error`，用 `var(--err)` 8% 洗色，包一条 `<span>` 与
  `.mini-btn` 的「重试」，仍在 `role="alert"` 容器内；`first-run.css` 新增的
  `.import-error` 变体仿 `.pdf-msg.paint-fail`。失败项在 `run()` 里本就留在
  `picked`，按钮只是把它放到解释句旁边。保留 `.pdf-msg` 类名，冒烟的两处
  `querySelector(".pdf-msg")` 与成功横幅的 `role="status"` 都不动。
- **看得见却拿不到的 PDF 目录、会变的信息条与机读查找键**：主窗格头被
  `clampTail` 裁掉的 `pdfDir` 补 `CopyValueButton`（复用设置页同一条
  `label` 词典键），两处 `.setup-hint` 补 `role="status"`，
  `SHORTCUT_ACCESSIBLE_KEYS.pdfFind`（现为 `Control+F F3 Shift+F3 Enter Shift+Enter`）接到
  `PdfViewer` 的 PDF 内查找框——`usePdfFind` 的 capture 阶段处理器与 F3 跳转
  本来就在那里，快捷键表却只给了人读版。三者都不新增词典键、按钮数量或
  触控批次。
- **被引次数最后一次「答案没变却重画整窗」**：`shared/citationCountsTable.ts` 的
  `mergeCitationCountTable` 把 `onCitationCountsChanged` 的 updater 改成逐值比对后
  交回同一张表（复用 `sameCitationCountEntry` 的四个字段）；`createCitationCountValuesCache`
  （`src/lib/citationCountValues.ts`）用 `sameAnswerMap` 稳住 `citationCountValues` 的
  Map 身份，非首选来源的新 entry 不再令 `libraryOrder.sorted` 重走整库。启动那次
  `loadCitationCounts()` 改走 `boundedLocalRead`（第四个具名上限的启动读）与
  `createThemeAnswer`：同步期间到达的实时推送比整表读新，旧答案落回时不再把它抹掉。
  主进程 `SKIP_JSON_WRITE` 与推送载荷形状逐字不变。
- **右栏空态、PDF 目录失败与机读快捷键**：未选中文献时的 `.empty` 补
  `.ft-empty-action` 的「聚焦搜索框」，复用 `panes.onFocusSearch` 与既有词典键；
  `pickDir` 读不出目录时把整句存进 `reattachErrLine`，只有同一句还挂在 `.err` 上才
  显示「改目录」按钮直接重跑 `pickDir()`，关掉横幅或重选成功即清位，其余错误不会
  继承这枚按钮。`Splitter` 与 `ConfirmDialog` / `AskDialog` / `BatchEdit` 按
  `UpdatePrompt` 的写法补 `aria-keyshortcuts`（`ArrowLeft ArrowRight Home Enter`
  与 `Escape`），这些控件本就有键盘处理，只是无障碍树不知道。
- **文件夹栏两枚被裁掉的分页句补完整文本**：`FolderTree` 的 `folderMoreLabel` /
  `savedMoreLabel` 同时喂给按钮文本与 `title`，`tree.css` 的
  `.folders .ft-more-pager .ft-empty-action` 省略号规则不变，窄栏下英文整句仍可读。
- **六千篇补查不再写六千次整表**：`src/lib/citationCountBatch.ts` 的
  `CITATION_WRITE_BATCH_SIZE = 24` 与 `createCitationCountWriteBatch` 把三泳道
  的答案按到达顺序攒成一批，`electron/main/citationCounts.ts` 新增
  `recordCitationCountsBatch` 共用 `mergeCitationCountRow` 一次读改写；
  单篇 `recordCitationCounts` 改为它的单条目委托，形状与答复不变。批尾
  `writeBatch.flush()` 保底，`result.done === result.total` 的最后一拍挪到
  落盘之后发，进度条退休时记的是已上屏的数字；主进程仍是每篇一次
  `onChange` 推送、二十拍进度、一个停止位。
- **最后一个无钟长 invoke 与补查进度接收门**：`src/lib/citationRefreshBudget.ts`
  的 `citationRefreshBudgetMs(documents)` 按 `CITATION_REFRESH_LANES` 波数、
  `BATCH_ITEM_TIMEOUT_MS` 每波一份余量、手动同步下限与
  `CITATION_REFRESH_MAX_TIMEOUT_MS` 一小时上限给 `refreshCitationCounts()`
  一道钟；到点走 `runBoundCancel(() => window.api.stopCitationRefresh())` 抬
  主进程的单槽，失败进 `FAILURE.citationRefreshStopAfterTimeout`。
  `citationCounts:progress` 补 `createRunProgressPublisher`，起跑 `reset()` /
  `accept()`，与其余五条进度订阅同形。
- **发送端也认得五点步**：`electron/main/updater.ts` 的 `download-progress`
  用 `updateStateShouldPublish(currentState, next)` 挡住每个 chunk 的跨进程
  send；`next` 带 `send` 本来就会加的 `current`，否则纯规则会因版本字段
  不同而恒真。安静周期短路、终端相位与整态回放逐字不变。
- **状态行的省略号只是版式，机读快捷键与空态收尾**：`.pdf-msg` 补
  `min-width: 0` / `text-overflow: ellipsis` / `white-space: nowrap`，
  `.paint-fail` 与 `.import-error` 两个带命令的变体显式复位为可换行；
  三处消息 DOM 补全值 `title`，`aria-label` 与内容保持整句。两处会变的
  `.empty` 补 `role="status"`，排序列头与两处接 Enter / Escape 的输入框补
  `aria-keyshortcuts`，快捷键表新增「Enter / Shift + Enter」行并同步
  `SHORTCUT_ACCESSIBLE_KEYS.pdfFind`，设置页快捷键表间距回到 4px / 8px。
- **推送不是答案的一部分**：`shared/safeSend.ts` 的 `safeSend(send)` 把
  「webContents 已销毁」留在通知这一侧。`ipc/citationCounts.ts` 的
  `citationCounts:progress` / `citationCounts:changed` 两个 sink 和
  `citationRefresh.ts` 里位于写批 `try` 内、worker `finally` 内的三处推送
  共用它。补查能跑数十分钟，关窗时还在推送是常态；原先 `onChange` 抛错
  会让已经落盘的一整批被计进 `failed`，`recorded` 也少算。
  `tests/citation-refresh-run.test.ts` 有抛错 sink 下 `failed === 0` 的真文件用例。
- **搜索的三个答案是逐值身份缓存**：`src/lib/librarySearchAnswer.ts` 的
  `createLibrarySearchAnswerCache().compute(input)` 包住 `computeLibrarySearch`，
  按元素身份比 `matched`、按键比 `counts`、按词值比 `nearTerms`，逐值不变就
  交回同一个 result。`libraryOrder` / 文件夹计数 / 四张 hay 表早就这么做，
  这里补上最后一处，避免输入身份抖动作废 `memo(Toolbar)` 的计数对象与
  `memo(SearchResults)` 的 `matchAt` 卡片缓存。参考实现与差分测试不动。
- **文件夹行也有一份答案**：`shared/folderPatchAnswer.ts` 的
  `patchedFolder` / `applyFolderAnswer` / `libraryWithFolderAnswer` 与文档行的
  `patchedRow` / `applyDetailsAnswer` 同形：`folder:patch` 与 App 的改名、移动
  都把云端答复折进状态更新器里的当前行，无变化交回同一数组，缺 id 才追加。
  云端原样回显不再触发 12.47 MB 整表写，迟到的答复也不回退 `document_count`。
- **一棵树、一次算，卸载不丢焦点**：App 把 `tree` 传给 `memo(FolderTree)`，
  pane 内不再 `buildTree(folders)`；`paperTabFocusId` 给关闭后的标签定邻居，
  `FolderTree` 用 `renameReturnId` + `shouldHandoffFocus` 把 F2 改名框的焦点
  交回该行，两者都只在没有别的控件持有焦点时接管。三处单行省略的
  `.pdf-msg` 状态行补与可见文本同源的整句 `title`。
- **英文界面的工具栏用间距付单词的账**：`layout.css` 的 `.toolbar` 改读
  `--toolbar-gap`（默认 10px），`html[lang='en']` 给 6px，`@media
  (max-width: 1180px)` 给 6px、`@media (max-width: 1040px)` 给 4px。英文标签
  比中文净宽约 106px，`search-wrap` 已让到 140px 下限，其余子项被
  `flex: 0 0 auto` 钉死，剩下的 45px 变成 6px 滚动条并把内容盒从 45px 压到
  39px，于是按钮中心与固定 46px 的窗口按钮错开、读成两行。十四道间距省
  56px，中文会话逐字不变；`useConfig` 已让 `html lang` 跟随界面语言。
- **冒烟开局先归一语言**：`smoke.ts` 在 `cfgSnapshot` 之后若发现
  `language !== 'zh'` 就写一次 zh，收尾仍由 `restoreSmokeConfig()` 整份还原。
  所有判据按中文标签找控件，上一轮崩溃前没还原就会留下英文配置，下一轮
  从英文开局、菜单按压全找不到按钮，看起来像布局回归而不是配置残留。
- **文件夹移出的无变化答案也不写盘**：`shared/folderMembership.ts` 的
  `addFolderId` / `removeFolderId` 接进 `folder:add` 与 `folder:remove`，与
  `patchedRow` / `patchedFolder` 同形，逐值不变交回同一行对象，让
  `replaceDoc` 的身份门决定整批是否落盘。原先只有 add 有内联门，云端成功
  而本地已不含该文件夹时仍整写 12.47 MB 并作废整条派生链。
- **最后三处推送也走 `safeSend`**：`store.ts` 的标注变更定时器、
  `ipc/docs.ts` 的被引计数落盘后推送、`ftops.ts` 的 `indexAddedMany` 链，
  分别挡住定时器回调里的主进程未捕获异常、把已写盘误记成写盘失败的警告，
  以及让 `startBuild()` 被 `.catch` 跳过。推送是通知，不改变调用方的答案。
- **工具栏两处文案与状态对齐**：`全文` 按钮在 `aria-pressed` 为真时改说
  「退出全文搜索，回到书目字段」（复用已有词典键），`同步云端` 补一条说明
  增量拉取与「重新全量同步」分工的 `title` 及 EN 词条，与 `阅读` 按钮的
  状态相关 `title` 同规约。
- **「保存为视图…」有落点**：`ColumnPicker` 在 `views` 为空时仍渲染
  `视图` 标题与 `.col-views-hint` 的整句引导（`role="status"`、`overflow-wrap:
  anywhere`），词典与 `columnPickerLabels` 的 `emptyViews` 共用一条键。
  原先整段不渲染，读者存完视图看不到结果会落在哪里；`.col-views .ol-row`
  的两条冒烟判据不变。
- **补查的数据推送与落盘共用一道批边界**：`CitationRefreshSinks` 新增
  `onChanges(changes)`，`createCitationCountWriteBatch` 的一个 drain 只发一次
  `citationCounts:changed { changes }`；`shared/citationCountsChanged.ts` 的
  `applyCitationCountChanges` 在渲染层按到达顺序复用 `mergeCitationCountTable`，
  整批无变化交回同一张表。`meta:lookup` 的单篇 `{ docId, entries }` 形状不变，
  两种形状经同一个 IPC 契约 `CitationCountsChanged` 到同一个 per-paper 规则。
  6000 篇由 6000 次 send / setState / 整表 spread 降到 250 次；进度条仍是 20 拍，
  落盘仍是每 24 行一次，`recorded` / `failed` 与 `safeSend` 的口径逐字不变。
  没有 `onChanges` 的调用方仍可只给 `onChange`，走原来的逐篇回退。
- **禁用菜单项把原因放进可访问性树**：`MenuItem.disabledHint` 与
  `src/lib/menuDisabledHint.ts`（整句词典键 + `menuItemTitle`）接进 `更多` 的
  五处禁用项；`MenuButton` 在禁用项内补 `sr-only` 的同一句，并让 `title`
  在禁用时优先取原因。`menuNav.selectableMenuIndices` 仍跳过禁用项，所以
  禁用按钮的 `title` 既拿不到焦点也进不了读屏，只有按钮自己的可访问名能。
  导出卡已有的忙态整句因此也第一次被说出来。
- **`全文` 的等待看得见**：`src/lib/fullTextToggle.ts` 的 `fullTextToggleView`
  在 `statusPending` 时把承诺动作的 `title` 换成已有的「正在读取索引状态…」，
  并在标签前挂共享 `.busy-dot`；`aria-busy` / `aria-pressed`、视图先切换的顺序、
  八秒 `IPC_STATUS_TIMEOUT_MS` 与 `statusReadEpoch` 逐字不变，词典不新增键。
- **回收站被闸门按住的行有原因**：`trashRowLabels.ts` 的
  `trashRestoreHoldHint(restoringId, id, hint)` 与 `restoreHoldHint` 词条只给
  其余 N−1 行补 `title` 和 `sr-only` 的整句；正在恢复的那行仍由 `恢复中…`
  标签与 `aria-busy` 说话，空闲 pane 不补字。
- **渲染层的整库答复也认「没变」**：`shared/libraryAnswer.ts` 的
  `libraryAnswerChanged` / `libraryAnswerOrCurrent` 用逐值 `sameJsonValue` 比对两张表，
  接进 `useLibrary` 的 `applyPull` 与 `refreshLibraryFromCache`。主进程的
  `syncAnswerChanged` 对文献比引用，结构化克隆后的文献行恒为「变了」，所以渲染端对文献也逐值比；
  三段 `reconcileSyncWrite` 仍走在门前，本地编辑的地位不变。无变化时跳过 `setLib`，
  `setFolders` 仍拿自己的答复（文件夹列表由 App 就地编辑，可以领先 `lib.folders` 一格，
  下一节的 `folderAnswerOrCurrent` 再给它同一道值相等门），
  `refreshLibraryFromCache` 仍返回 `true`。省掉的是 `lib` 身份抖动作废的十余个派生 memo。
- **星标的云端回显与详情面板共用一条身份门**：`setFlags` 改走已有的
  `applyDetailsAnswer(l.docs, updated)`，答回同一数组时交回同一个 `l`；
  `App.tsx` 不再直接导入 `patchedRow`，`smoke.ts` 与
  `reattach-answer-epoch-flags...` 两处过期源码串判据同步到新串。
- **空搜索框不再承诺它不会查的字段**：`recentSearches.ts` 的
  `SEARCH_PLACEHOLDER_KEY` / `searchPlaceholderKey(viewKind, scope)` 与 `searchFieldTitle`
  共用 `body` 优先规则，接进 `Toolbar` 的 `placeholder`。五个中文键都以「搜索」开头，
  守住冒烟里十处 `input[placeholder^='搜索']` 的稳定选择器；新增三条英文整句键。
- **右键菜单与共享复制按钮补上机读解释与等待**：`RowMenu` 的 `role="menu"` 补
  `aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}`，禁用项内的 `sr-only` 复用 App 已经翻好的
  原因句，`smoke.ts` 的 `NO_PDF_MENU` 照 `itemsOf` 已有做法把 `.sr-only` 子节点排除出可见
  标签；`CopyValueButton` 的八秒 `localAckAnswer` 等待补 `aria-busy`、`.busy-dot`
  与同一条 `role="status"` 的「正在复制…」，`if (busy) return` 与 `RECEIPT_MS` 不变。
- **工具栏更新项与设置页说同一句话**：`Toolbar` 的 `setup` 在 `downloaded` 之外改读
  `updateActionFor(p.upd).labelKey / labelVars`，禁用时由 `MENU_DISABLED_HINT.updateBusy`
  的整句替换承诺性 `title` 并进入可访问名；`disabled`、`run` 与 `p.upd` 依赖逐字不变。
- **文件夹列表自己的答案也认「没变」**：`shared/libraryAnswer.ts` 复用同一条
  `rowsChanged` 与 `FOLDER_ROW_DEPTH`，导出 `folderAnswerChanged` /
  `folderAnswerOrCurrent`，接进 `useLibrary` 的三处 `setFolders`（本地缓存首读、
  `applyPull`、`refreshLibraryFromCache`）。原先只给 `lib` 加了门，而 `folders` 是
  第二个 React 状态，安静启动、手动同步、改名与撤销后的整库回读都会交出一个值相同的
  新数组，作废 App 里八个依赖 `folders` / `tree` 的 memo，含两次 O(5,700) 全库计数。
  现在用函数式 updater 交回 React 手里那个数组来跳过渲染；三段 `reconcileSyncWrite`
  与 `App` 的 `setFolders((fs) => applyFolderAnswer(fs, f))` 就地编辑路径逐字不变。
- **标注表答复的渲染层身份门**：`src/lib/annotationRowsAnswer.ts` 的
  `annotationRowsOrCurrent` / `scopedAnnotationRowsOrCurrent` 复用主进程的
  `annotationTableChanged` 逐值规则，分别接进 `notesPaneAnswer` 的
  `createNotesPaneSnapshot.publish`（App 四处 `publish` 与 epoch 规则不动）和
  `usePdfAnnotations` 的三处 `setAnnotationsAnswer`。主进程早已不写值相同的
  `annotations.json`，渲染层是同一条链缺的另一半：安静启动的四次整表读、
  `annotations:sync` / `annotations:edit` 的克隆答复不再重画 App 的导出可用性、
  阅读器连续页、文本层与高亮矩形。函数式 updater 交回同一对象即 bail out，
  `alive` / `docIdRef` / `loader.cancel()` 的门全部保留。
- **法律文献类型不再上屏内部标识符**：`src/lib/extraTypeLabels.ts` 的
  `EXTRA_TYPE_LABELS` / `UNKNOWN_TYPE_LABEL` / `docTypeLabel` 接进
  `candidateLabels` 的 `candidateTypeLabel`。`safeType` 放行的 `statute` / `case` /
  `bill` / `hearing` 是云端合法类型但不在 `DOC_TYPES` 的十三项下拉里，旧写法
  `t(DOC_TYPE_LABELS[type] ?? type)` 会把 `statute` 直接印在回收站详情行与 badge 上，
  英文界面同样不翻。现在与 `candidateSourceLabel` 同规则：有名字就叫名字，
  不认识的将来值说「其他类型」。五个中文键进词典与 `i18n.test.ts` 的动态键清单；
  `DOC_TYPES` / `DOC_TYPE_LABELS` / 下拉选项未动，避免读者误把云端已有类型 PATCH 掉。
- **禁用的菜单 opener 也说原因**：`MenuButton` 新增 `disabledHint`，opener 的
  `title` 走已有的 `menuItemTitle`，禁用时把整句放进 `sr-only` 的可访问名，
  并补 `aria-keyshortcuts={MENU_ACCESSIBLE_KEYS}`（此前只挂在使用时才有焦点的
  `.menu-pop` 上，菜单关着时辅助技术无从得知 ↓ 能打开）。`MENU_DISABLED_HINT`
  新增 `noDocsToExport` / `noSelectionToCopy` 两条整句键；`Toolbar` 的 `导出`
  传原因，`复制引文` 用 `aria-describedby` + 同窗格内的 `sr-only` 句，不动按钮的
  可见文本，守住冒烟里 `openMenu` 的 `startsWith` 与 `复制引文` 的精确标签匹配。

- **成功批次给一条出路，禁用原因进可访问名**：`src/lib/importDoneAction.ts` 的
  `importDoneAllowsBackToList` 只认「有新增、零失败、非停止」的终态，`ImportView` 的
  `done` 与 `AddByIdView` 的 `addedRun` 共用它，在 `.pdf-msg` 状态行**外**补
  `.ft-more-pager` + `.ft-empty-action` 的「返回列表」（复用已有词典键与 44px 触控规则），
  不动 `IMPORT_FINISHED_MESSAGE_VISIBLE_MS` 的两个调用点，也不把被读屏播报的句子变成按钮。
  `PdfViewer` 的「目录」按钮禁用时把「这个 PDF 没有目录」放进 `sr-only`，因为禁用按钮
  的 `title` 拿不到焦点；`BatchEdit` 用 `selectRef` 让改到有 `options` 的操作时焦点真的落到
  「值」下拉；`.modal-acts` 补 `flex-wrap: wrap` 兑现第十七批 coarse 注释里承诺的窄窗换行。
- **同一概念只用一个名字**：搜索框默认范围的 tooltip 把中文里残留的 `citation key`
  改成与详情面板一致的「引用键」，英文整句译文逐字不变；三份过期的源码串判据同步。
- **冷启动那份十二兆表不再压在主线程上**：`shared/librarySnapshotRead.ts` 的
  `librarySnapshotFromRaw` / `snapshotStampStillCurrent` 由同步门与 libuv 门共用，
  `store.ts` 新增 `loadLibrarySnapshotAsync` / `readLibraryForUpdateAsync`（一枚
  `libraryReadInFlight` 合并并发冷读，落缓存前再比一次 stamp，写赢了就不回填），
  `ipc/library.ts` 的 `library:load` 与 `index.ts` 的 `mendeley://pdf` 守卫改走它。
  同步门、`readLibraryForUpdate()` 的报错句、`identityCacheHit` 与 `canServePdf`
  的信任边界逐字不变；`libCache` 仍是同一份，`ft:status` 等其余同步读者未动。
- **最后六处跨进程推送共用一条规则**：`refs:progress`、`updater:state`、
  `rename:progress`、`leave:progress`、`sync:status` 全接 `safeSend`；原先两个靠
  别的模块里的 `try/catch` 兜底、四个是同一规则的本地拷贝且静默吞异常。现在失败
  只进 `console.warn`，已建好的索引、已落盘的导出与同步进度都不会被误报成失败。
- **设置面板、三个输入框与两处截断值进无障碍树**：`Settings` 的 `aria-modal`
  补 `aria-keyshortcuts="Escape"`；`SHORTCUT_ACCESSIBLE_KEYS` 新增
  `dialogField` / `dialogSubmit`，`AskDialog`、`BatchEdit` 的单行框与
  `SetupGuide` 两个凭据框按自己真正处理的键名声明；`.dupe-head` 的查询词接
  `CopyValueButton`（失败行进 AddByIdView 自己的 `msg` 状态行），两处 `.cand-row`
  把「标题 · 年份 · 来源」整句放到可聚焦行上，`DetailsPanel` 另用 `useId` +
  `aria-describedby` 的 `sr-only` 句补上被 `aria-label` 盖掉的元数据。
- **冒烟里的源码串护栏要跟着实现走**：下载池的 `await Promise.all(...)` 改为
  `const pool = Promise.all(...)` 后，`scoped-annotation-edits-...` 的切片终点也跟着改，
  判据仍锁 `raceWithTimeout(` 与单文件上限；`tests/title-bar-theme.test.ts` 的 CRLF
  护栏不允许 `toContain` 参数里出现 `\\n`，跨行断言要拆成两个单行断言。
- **长跑通道的发送端与接收端共用一条规则**：`shared/progressSender.ts` 的
  `createProgressSender(shouldPublish)` 提供 `shouldSend` / `accept` / `reset`，只记住
  真正发出去的那一拍。`window.ts` 的 `status()` 接 `syncStatusShouldPublish`，新窗口在
  `createWindow()` 里 `reset()`（启动拉取可以早于窗口存在）；`ftops.ts` 的 `startBuild`
  接 `ftProgressShouldPublish`，`indexAddedMany` 的另一道门用 `accept()` 对齐基线。
  57 页拉取约 12 次 send、六分钟建索引约 20 次 send，阶段切换、`done` / `error`、
  `building` 边、答案字段变化与最终 idle 仍逐拍放行。`refs:progress` **故意不接**：
  `App` 的 `refsBeatRef` 心跳必须看每一拍，发送端设门会把保护这条长跑的钟饿死。
- **后台建索引失败要补终态**：`ftBuild` 的 `try` 抛错时 `finally` 把 `building` 置假但
  不会走到末尾的 `publish(s)`，进度条会永久挂着、空结果不会再查一次。`startBuild` 的
  `.catch` 现在先记具名 `console.error('[ft] build failed', …)`，再经同一个 `sendFtProgress`
  发 `ftStatus(ftDocs())`；idle 答案必过发送端门。整条 sink 改走 `safeSend`，
  `fulltext.ts` 的 `ping` / `publish` 与 `useFullText` 的命令 epoch 逐字不动。
- **故障横幅给同一条重试路径**：`DupesView` 的 `attemptMerge(g, keeper)` 由组内按钮与
  失败行共用，`mergeError` 多带一个可选 `retry` 闭包，横幅补「重试」并保留「忽略」、
  `role="alert"`、原始异常的 `title` 与 `console.warn`。其余 pane 的同类横幅早有重试，
  查重这处之前只能滚回去重新找已滚出窗口的那一组。
- **最后几处静默与误导的状态行**：`DetailsPanel` 的 `.meta-note` 按 `kind` 切
  `role="alert"` / `role="status"`，用 `useId` + `aria-describedby` 的 `sr-only` 整句补上被
  单行省略号截掉的失败原因；`FolderTree` 的空态保留 `role="presentation"` 以守住树的
  owned-children 契约，另加一条 `sr-only role="status"` 播报；`ImportView` 的 checkbox
  用 `aria-describedby` 接住作者/年份/来源与三个 badge，因为 `aria-label` 会盖掉整行；
  `Settings` 的更新按钮禁用时 `title` 与可访问名都换成 `menuDisabledHint(t, 'updateBusy')`。
- **上限句不承诺面板没有的控件，只读值要拿得走**：`resultCapNeutralLine(t)` 新增
  「一次最多显示 {n} 条」整句与英文译文，`ResultCapHint` 的可选 `advice="none"` 只在
  阅读器侧栏与导入预览两处传（那两处没有筛选条件），其余八处逐字不变；
  `TrashedDocPanel` 给标题与摘要各补一枚 `CopyValueButton`，复用 `.trash-doc-actions`
  的 8px 节奏与已有「复制失败」键，不动 `.trash-doc-title` / `.trash-doc-abs` 的换行规则。
- **本地写门的键与值都设界**：`reading:set` 只查 `isDocIdAllowed(docId)`，`page` 是
  未经检查的结构化克隆值；`Infinity` 经过 `Math.floor` / `Math.max` 仍是 `Infinity`，
  `JSON.stringify` 写成 `null`，下一次 `assertReadingRaw` 读到 `Number(null) === 0`
  就永久拒绝所有后续写入，读侧还会丢掉这一行。`shared/readingPage.ts` 的
  `normalizeReadingPage(page)` 与 `MAX_READING_PAGE` 接在 `setReadingAsync` 这一扇
  写门上（未来任何调用者都必经），非有限值落到第 1 页、天文数字落到上限；
  `clampToRange` 刻意保留不处理非有限输入的语义，`assertReadingRaw` 与
  `readingFromRaw` 的宽容读侧逐字不动。
- **冷状态读也走异步快照门**：`ft:status` 的 `ftStatusAsync` 已把偏移表挪上 libuv，
  但参数 `ftDocs()` 在进 async 前同步解析十二兆库快照。`shared/ftDocsPlan.ts` 的
  `ftDocsPlan(all, limit)` 是同步门与新 `ftDocsAsync()` 共用的同一份答案（含
  `MENDELEY_FT_LIMIT` 的非数值输入语义），`ft:status` 改 `await ftDocsAsync()`；
  同步 `ftDocs()` 仍供 `ft:cancel` / `ft:clear` / 建索引终态 / 冒烟轮询使用，不能删。
- **文档作用域的标量答案也认值相等**：`src/lib/documentScope.ts` 增
  `forDocumentOrCurrent`，`usePdfAnnotations` 五处 `loadFailed` / `sel` /
  `justMade` 写入改函数式 updater，与数组答案的
  `scopedAnnotationRowsOrCurrent` 同形；epoch 与 `cancel` 仍是唯一决定
  「哪次读可以写」的规则，值相等只管 React 的身份。
- **查重行的元数据三路可达，空态会播报**：`dupeRowLabels.ts` 的 `dupeRowMeta`
  与 `whole` 按读者自己的字段拼出整句（不新增词典键、不新增按行查表），
  `.n` 补同源 `title`，按钮 `aria-describedby` 指向按钮外的 `sr-only`，
  不塞进按钮以免改其 `textContent`；随开关切换的空态补 `role="status"`。
- **上限提示的 id 与引用同源，等待态说自己在忙**：`DetailsPanel` 的
  `allFieldsAtCap` 改按 `fieldRowValue` 逐行判定，未编辑但云端原值已顶格的字段
  不再留下悬空 `aria-describedby`；`.pdf-opening` 复用 `.busy-dot` 与
  `aria-busy="true"`，冷盘几秒等待与其它等待态视觉一致。
- **换 PDF 目录不再克隆整库、也不再无变化整写**：`shared/reattachPlan.ts` 的
  `reattachProjection()` 只投影 id / title / year / localPdf 四个字段给
  `matchPdfFiles()`（其参数放宽为 `ReattachMatchRow[]`，`Doc[]` 调用方逐字不变），
  `reattachChanges()` 按位置与 id 只回报值不同的格子；`pdf:reattach` 改由
  `draft.replaceDoc()` 逐格替换并回 `lib.docs`。新目录匹配到同一批文件时
  `libraryWriteChanged()` 为假，十二兆字节的 stringify 与 rename 整批跳过；
  读缓存的行不再被原地改写，`applyReattachAnswer` 的窄答案形状不变。
- **阅读器卸载时位图邻页缓存跟着退场**：`PdfViewer` 的 `prefetchAlive` 与独立
  的 `[]` effect 在卸载时 `prefetch.current.clear()`，令在途渲染按
  `StaleFlight` 退休；`warmAround` 两环之间的 `await` 后检查 alive，不再为
  已离开的窗格发起第二对 worker 渲染。换文档的 `clear()` 与
  `ignoreFailure(FAILURE.bitmapPrefetchOptional, e)` 逐字不动。
- **授权窗口的第四条出路不再抛未处理拒绝**：`auth.ts` 的
  `void swap(code).then(finish)` 补与 `loadURL` 同形的 `.catch`，`finish` 的
  `settled` 幂等保证窗口销毁竞态只兑现一次终端答案，不会弹与授权无关的失败行。
- **回收站的作者与年份行也拿得走**：`TrashedDocPanel` 的 `authors` 与
  `bitsLine` 复用 `.trash-doc-value` + `CopyValueButton`，同源 `title` 补整值；
  两条新 EN 整句与 `复制失败` 共用。查找栏的 ↑/↓/× 补
  `aria-keyshortcuts`（`SHORTCUT_ACCESSIBLE_KEYS` 三条新机读键），全文与参考
  文献检索的故障空态改 `role="alert"`；`DetailsPanel` 的只读值改用
  `title={f.value}`，不可编辑的解释收成折叠头里一条 `sr-only`。
- **本轮护栏**：`tests/reattach-plan-prefetch-exit-and-readable-surfaces.test.ts`
  逐值核对投影与变更集、四处接线与文案，冒烟另加一条纯判据读同一份纯答案；
  `pdfindex.ts` 的结构化参数、`store.ts` 的写门与 `smoke.ts` 的稳定选择器
  均不在改动范围内。
- **换目录的答案不再是整张库表**：`shared/reattachAnswerPlan.ts` 的
  `reattachAnswerRows()` 把队列头算出的变更集变成 `{ id, localPdf }[]`，
  `pdf:reattach` 回 `rows = reattachAnswerRows(changes)` 而不再回 `lib.docs`；
  `src/global.d.ts` / `electron/preload/index.ts` 的 `reattachPdfs` 与
  `applyReattachAnswer` 的 `proposed` 同改 `ReattachAnswerRow[]`。写侧窄化后，
  读侧原本仍要把十二兆字节结构化克隆一次、且落在
  `IPC_LOCAL_WRITE_TIMEOUT_MS` 的预算里，而渲染层只读 id 与 localPdf；现在
  无变化重匹配回空数组，下载期间落地的附件也不会被旧快照抹掉。
- **后台增量索引只算一次状态答案**：`shared/ftAddedAnswer.ts` 的
  `ftAddedAnswer(status, total, wasVoid)` 把发送、baseline 与建索引判定收成
  一个答案；`ftops.ts` 的 `safeSend` 与 `ftProgressSender.accept` 共用
  `answer.publish`。此前两次 `ftStatus(current)` 各跑一次 `sortedEntries`、
  造两个对象，发送端门的基准与窗口真正收到的状态不是同一份；注释所说的
  「一次答案」此前只共享了 `Doc[]`。阈值 `total > 1` 与 `wasVoid` 逐值不变。
- **四处窗格故障横幅的诊断拿得走**：`FullTextView` / `RefsView` / `DupesView` /
  `AddByIdView` 的 `.refs-error` 与 `.err` 各补一枚 `CopyValueButton`，取
  `errorDetail` 或可见句；`onErr` 由 App 的 `setErr`（`AddByIdView` 沿用组内
  `setMsg`）接住八秒剪贴板钟的失败，`results.css` 给 `.refs-error .copy-value`
  与 `.err` 同形的 `flex: 0 0 auto`。弱网与索引损坏时，报障不再只能靠 hover
  抄 tooltip。全文面板的「清空」「重建」改用既有 `button.danger`，与「停止」
  及「清空回收站」同级，避免五个等重小按钮里的破坏性 CTA 被误触。
- **命中行、提交按钮与零命中终态的机读语义**：`SHORTCUT_ACCESSIBLE_KEYS`
  新增 `activation: 'Enter Space'`，全文与参考文献各两处回答
  `isActivationKey` 的命中行挂 `aria-keyshortcuts`；`AskDialog` 的「确定」
  挂已定义但未接线的 `dialogSubmit`；两处「没找到」空态补 `role="status"`，
  「正在查找…」的精确 live-region 判据逐字不动。全程零新增词典键。
- **本轮护栏**：`tests/narrow-reattach-answer-single-ft-answer-and-fault-copy.test.ts`
  的 19 条断言逐值对照变更集窄答案与旧整库答案、单一状态答案与旧内联表达式，
  并锁住四处复制接线、`danger` 语言、机读键与播报；五份过期源码串护栏与
  一条冒烟纯判据同步到新接线。
- **八处本地编辑共用一个身份答案**：`shared/documentAnswers.ts` 的
  `mapDocumentAnswer()` / `mapDocumentSetAnswer()` / `filterDocumentAnswer()`
  / `libraryDocsAnswer()` 接进 `App.tsx` 的 chip 回显、字段恢复、两处文件夹
  批量、下载 flush、阅读器 localPdf 与两处删除。原先六处 `l.docs.map`
  与两处 `filter` 无条件造新数组新 `Library`，`commitLib` 的 `Object.is`
  门形同虚设；以 `docs` 身份为键的 `docsById`、四张 haystack、
  `libraryOrder.sorted` 与 `refIx` 会在重复 chip、落到同一路径的附件、
  已在目标文件夹的行上整库重排重扫。文件夹两处改走 `addFolderId` /
  `removeFolderId`，逐格 identity 规则与主进程同形；行序、`restored`
  合并、epoch 门与批次进度逐字不动。
- **被引写批只回真正写下的 slot**：`shared/citationCountsRow.ts` 新增
  `changedCitationSlots(row, accepted)`，`mergeCitationCountRow` 改为它的
  布尔形式；`recordCitationCountsBatch` 在队列头用同一条规则填 `recorded`
  map 并据此决定 `SKIP_JSON_WRITE`。此前写门已有逐格比较却只留一个布尔，
  调用方仍拿全量 `accepted` 构造 24 个 change 跨进程推送、在渲染层再
  merge 一遍、把没落盘的答案计进「已记录 N 条」。`fetchedAt` 仍参与比较，
  详情面板「读取于 {time}」不会冻住；`meta:lookup` 与 `citationRefresh.ts`
  一行未改即受益，`result.recorded` 现在只数真正写下的条目。
- **主搜索框也认 Esc，被截掉的范围写进 tooltip**：`shouldClearSearchBox`
  复用三处筛选框的 `shouldClearPaneFilter`（含 repeat 与 IME 守卫），只在
  框内有词时清词并 `stopPropagation`，空框仍把 Esc 留给 overlayStack；
  `SHORTCUT_ACCESSIBLE_KEYS.searchBox` 把 `Control+F Escape` 挂到输入框，
  Esc 行整句改为「在筛选框或搜索框内清空输入」并补 EN 译文。
  `scopeSelectHint(t, scope)` 与 `citeStyleHint` 同形，把当前 label 写进
  `<select title>`，英文窄窗下被 84px 裁掉的 `Abstract only` 不再只能
  读到控件说明；`aria-label` 仍是短名，冒烟的五选项与单输入框判据不变。
- **后台增量索引失败也有终态**：`ftops.ts` 的 `.catch` 在具名日志后经
  `sendFtProgress(await ftStatusAsync(await ftDocsAsync()))` 补一次 idle
  答案，与 `startBuild` 的失败终态同形。此前失败只落控制台，窗口收不到
  任何终态、`ftProgressSender` 的 baseline 停在失败前的拍；现在 idle 必过
  发送端门，且状态读取走 libuv 门，不新增第五处 `ftDocs()` 同步冷读。
- **本轮护栏**：`tests/document-answer-identity-changed-slots-search-keys-and-idle-exit.test.ts`
  的 21 条断言逐值对照身份答案、slot 变更集、真文件写批与两处 UI 规则，
  并锁住八处接线、机读键、词典与失败终态；六份过期源码串护栏同步到新
  接线，冒烟另加一条纯判据读同一份纯答案。
- **一篇文献一次在飞补全，候选答案短缓存**：`shared/lookupFlights.ts` 的
  `lookupAnswerKey(docId, doi, title)` / `createLookupFlights<T>()` 接进
  `meta:lookup`。键带 DOI 与标题，`doc:patch` 改任一字段自然 miss，无需给
  写队列加作废接线；在飞同键合并，不同键按 `LOOKUP_FLIGHT_LANES=3` 排队，
  答案走 `LOOKUP_ANSWER_CACHE_LIMIT=24` 的删除-重插 LRU，失败即删条目以便
  重试。此前反复开合详情面板、连点短名单每次都发三条 Crossref/arXiv 与
  两条匿名被引请求，撞匿名池 429，并重复走被引写表与 `citationCounts:changed`
  推送。只缓存 `MetaCandidate[]`：`fetchedAt`、匿名被引、落盘与推送全部留在
  真实查询路径上，`fetchedAt` 参与 `changedCitationSlots` 的相等比较，详情面板
  「读取于 {time}」不会被冻住。冒烟整体替换 `meta:lookup` handler，门放在
  handler 体内，换桩语义与屏障不变。
- **导出条发送端认同一条二十步规则**：`ipc/system.ts` 的 `say` 接
  `createProgressSender<LeaveProgress>(runProgressShouldPublish)`，与渲染层
  `createRunProgressPublisher` 共用谓词。五千份 PDF 原先每 50 份发一次
  `leave:progress`，接收端再把约 80 次结构化克隆扔掉；现在只有二十步会被
  送出。`files` 与 `done` 相位拍强制放行并 `accept` 成基线：它们决定进度条
  的文案与退休，取消时 `done < total` 若被量化掉，条会永远挂在屏上。
  `safeSend` 串、`export:leaveCancel` 与保序复制池逐字不动。
- **机读语义最后一公里**：`SHORTCUT_ACCESSIBLE_KEYS.find` 从「已定义却零接线」
  挂到 PDF 查找按钮，批量条「复制引文」挂 `copyCitation` 与 Toolbar 同形；
  Toolbar 两个 `<select>` 各用静态 id 的 `sr-only` 整句承载 `citeHint` /
  `scopeHint`，`NotesView` 与 `TrashView` 的行按钮用 `useId()` +
  `aria-describedby` 的 `sr-only` 承载高亮原文与作者/年份/PDF 行。被
  `aria-label` 盖掉的元数据现在进可访问树，`title` 仍只服务 hover。
  零新增词典键，既有精确串判据逐字不动。
- **本轮护栏**：`tests/lookup-flights-leave-sender-and-readable-metadata.test.ts`
  的 11 组断言用延迟 Promise 实测合并、泳道上界与 FIFO、失败重试、LRU 命中
  与退场、导出条相位拍与取消终态，并锁住四处接线、词典键与机读键；八份
  既有源码串护栏各补新增接线断言，冒烟另加一条纯判据读同一份纯答案。
- **补全答案的键要认第三个字段，粘贴也要合并在飞**：`lookupAnswerKey` 补
  `year` 末位参数，Crossref 的题名查询按出版年过滤，只改年份的 `doc:patch`
  不再命中旧年份的候选；JSON 序列化使旧两字段调用仍得稳定形状。新增
  `shared/resolveFlights.ts` 的 `resolveAnswerKey(value, hasBearer)` 与
  `createResolveFlights<T>()`，接进 `meta:resolve`：同值同凭据态合并在飞、
  三条泳道排队、**答案缓存为 0**。`resolveIdentifier` 的 `[]` 既是查无也是
  断网或拒绝，缓存它会把首次离线的答案冻到会话结束、拿走重试；失败由共享
  规则删条目，下一次粘贴仍可重试。凭据态进键，匿名答案不污染授权答案。
- **模态边界、相位身份与请求取消**：全局键盘处理器在 Escape 分支之后、
  `const claimed` 之前统一 `if (modalOwnsKeys(document)) return`，设置面板把
  焦点放在无声明 tag / role 的对话框容器上，此前 ↓ / Home / Delete 会穿透到
  遮罩后的表，Delete 甚至叠出第二个确认框；内层 Ctrl+F 守卫保留作冗余。
  `RunProgress.phase` 可选，`runProgressShouldPublish` 把相位变化当答案；
  `ipc/files.ts` 的发送端接 `createProgressSender<RenameProgress>` 并在每轮
  `reset()`，与接收端共用谓词。`mendeley://pdf` 的 `net.fetch` 用
  `AbortSignal.any([req.signal, timeout])`，关文档 / 跳页取消 range 请求时
  主进程不再空等到超时。
- **冷标注读也只解析一次**：`store.ts` 的 `annotationRowsAsync()` 加
  `annotationReadInFlight`，与 `libraryReadInFlight` 同形；落 `annCache` 前再
  比一次 stamp，读输给写时答案仍交回 caller 但不回填缓存。文件不存在时
  `stamp === null` 无争用，照旧缓存空行。`rememberAnnotationRows` 的 byId /
  byDocId 索引与同步门逐字不动。
- **设置面板的层级与机读键**：六个 `.set-sec` 补 `role="heading"`
  `aria-level={2}` 与字重 / 字距 / 主色，快捷键表补 `role="list"` /
  `listitem`；`MenuItem.keyshortcuts` 通道把 `undo` 与两枚字号键挂到「更多」
  菜单项。`SHORTCUTS` 与词典零新增行，英文列头 tooltip 去掉中文角括号与
  全角空格，同步按钮的 `references` 统一成 `papers`，SetupGuide 的凭据文件
  统一叫「授权文件」。`settings.css` 的 3/6/10/2px 收进 4/8 节奏。
- **一次快照只重建一次 PDF 白名单**：`shared/pdfGuardFlights.ts` 的
  `createIdentityAnswerFlights<A>()` 以快照对象身份合并在飞的 `answer(lib, build)`，
  接进 `index.ts` 的 `knownLocalPdfsAsync()`。此前 `loadLibrarySnapshotAsync()`
  只合并冷解析，pdf.js 同一拍醒来的多个 range 请求各跑一遍 5763 次
  `pdfPathKey`；无 TTL、无答案缓存，失败即释放航班可重试。
- **候选答案缓存不能拿走被引重试**：`shared/lookupCountsAnswer.ts` 的
  `createLookupCountsAnswers<A>()` 另存一次查得的 count 行（含原 `fetchedAt`），
  `meta:lookup` 的 `publishLookupCounts` 移到 `lookupFlights.answer()` 之外，
  缓存命中与合并在飞的答案都要经过它。首次写盘失败或匿名源 429 后，
  详情的「未查询」不再被候选 LRU 冻住；`changedCitationSlots` 让普通重复
  仍是 `SKIP_JSON_WRITE`，零新增网络请求。
- **按钮拿到它声明的键，模态拦住捕获阶段**：`keyboardScope.ts` 增
  `isTypingFocus`，Ctrl+Z / Ctrl+Shift+C 只让文本输入焦点保留自己的撤销与复制，
  焦点在菜单项或工具栏按钮时窗口仍答这两个 `aria-keyshortcuts`；
  `usePdfFind` 的捕获处理器补 `if (modalOwnsKeys(document)) return`，
  查找条开着时 Ctrl+F / Esc 不再穿透到遮罩后的控件。
- **只宣告生效的键，按下态够黑，键名与术语统一**：`paneAccessibleKeys(continuous)`
  与 `panePageForKey` 共用一张规则，连续列不再宣告四个浏览器滚动用的方向键；
  阅读按钮补 `aria-keyshortcuts="Escape"`；`.source-link:active` 及两个子元素
  改 `--fg`（浅色 11.85:1、深色 7.50:1），原 `--fg-dim` 只有 3.83 / 4.17:1；
  快捷键表与字号 tooltip 改用 ASCII `-`，授权文件统一美式拼写，
  `dialog:importToken` 的文件类型名改成 `Authorization file (JSON)`。

---

## 9. 当前的取舍与边界

这些是当下成立的限制，写下来免得被误读成 bug：

- token 以明文 JSON 存在 `<userData>`，没有用 `safeStorage`。改它要同时处理
  `scripts/get-token.mjs` 写的旧文件、导入的 `token.json` 与回退路径；没有迁移就改，
  结果是「莫名要求重新授权」。
- `shared/atomicJson.ts` 的临时名固定为 `<file>.tmp`。本进程内所有 JSON 写都在主线程
  串行，且自检会拒绝第二份程序共写同一份 config；这不是并发安全的实现，不要把它
  拿去给多进程场景用。
- 每次打星 / 标已读 / 改标签仍会经 `doc:patch` → `queueLibraryWrite` 原子重写整份
  `library.json`。正常读与写后的第一次读都被缓存挡掉，深拷贝与同步写盘都已去掉，
  写队列让磁盘等待不再占住主线程（见 §4）；但十二兆字节的 `JSON.stringify` 与整份
  替换仍在，批处理里仍是一次一篇地写。值相同的本地编辑答复已经交回同一个
  `Library`（§8.9），省掉的是无变化时的整窗重绘，不是这份整写。要去掉它得换存储
  形状，不是改一次接线的事。
- 启动时的静默补齐 PDF 不弹结果横幅，但进度条会写明「启动时按设置自动补齐」并给出
  「停止并去设置」，后者停下本次下载并打开「同步」分区，让读者能直接找到那个开关；
  手动触发的下载仍是原来的进度条加「停止」。
- `src/App.tsx` 只组装业务 hooks 和视图。全窗快捷键、表格导航、列表派生分别在
  `useWindowShortcuts`、`useRowNavigation`、`useCatalog`；工具栏仍有较多 props，
  由 `useToolbarActions` 统一委托。跨域接线检查通过 `tests/appSource.ts` 枚举模块，
  单域行为测试直接定位对应模块，新增入口时同步核对冒烟驱动。
- `smoke.ts` 只抽走了六个不碰窗口、不碰真实库、不读自身源码的纯断言块，入口、
  `cfgSnapshot`、`restoreSmokeConfig`、共享 `expect`/`fails` 与末尾汇总都没动。
  剩下两段 UI 驱动链、读真实库的块、读 smoke.ts 自身源码的块、以及配置收尾块
  都还留在入口：它们共享闭包状态或依赖源码串计数，拆之前要先给这些依赖解耦。
  新增子模块只能用静态 import，且必须与 `smoke.ts` 同级，否则产物里多一层目录
  会让 `__dirname` 定位的 preload / renderer / 仓库根全部失效。
- 每次启动桌面应用自动补查缺失的被引来源，日常手动同步不重复触发。除详情面板「查 Crossref 与
  arXiv 补全」的按篇取回外，启动补查、「更多 → 刷新被引次数」与 `npm run citation:refresh`
  共用一次有界、可停的全库补查（规则见 §8.3、命令见 §2）；没点过补全也没被补查
  到的文献，列表显示「—」、详情三行显示「未查询」并不是故障。三家匿名来源统计
  范围不同，数值并列展示而不合并，列表只按优先级取其中一个；要更高额度、
  cursor paging 或稳定的批量能力需要用户自带 OpenAlex / Semantic Scholar API key，
  目前没有配置项。Google Scholar 无官方 API 且禁止自动抓取，不在可接入范围内。
- `src/styles.css` 只按顺序列出 `src/styles/` 全部分片的 `@import`，规则逐字留在分片里。
  顺序就是层叠顺序：改动时先按顺序拼接与 `HEAD` 逐字节比对，别为了归类去重排。
  `starfield.css` 用库视图 `.body:not(.reading)` 的局部堆叠上下文，将唯一的
  `.library-sky` 放到面板后面。不要在 `#root` 上恢复全屏覆盖层：它会给 PDF、
  菜单和输入框染色。面板与列表仅在显示星空时使用半透明底色，PDF 区域始终不透明。
  全窗阅读不挂载星空；关闭星空、强制颜色或打印时不绘制，恢复面板原色。
  `scripts/make-starfield.mjs` 以固定种子生成四种构图 × 两套配色。两套配色同坐标，
  暗星按亮度与星色合并为圆端点路径，亮星保留独立的星核、渐变光晕和夜间星芒。
  同一亮度决定大小与不透明度；越界星点舍弃，避免在边缘挤成一条线。银河团块的
  星点与光晕共享旋转轴，旋涡核主要靠渐变发光。不使用尘埃暗纹、滤镜或逐星动画。
  `npm run starfield` 重建八张 SVG；`npm run starfield -- --check` 只校验不写文件。
  `src/main.tsx` 在 React 挂载前随机选构图与八个方位之一。大星图保持静止，
  `.library-sky::after` 的近景星点平铺；每轮 transform 恰好移动一个纹理周期，
  两端画面相同。只在来向扩一格留足边缘，呼吸也只调近景 opacity。
  外观设置 `skyMode` 存 animated / still / off，缺失或无效时使用 animated。
  只有完成配置读取、选择动态、系统允许动效时才启用动画；隐藏窗口暂停。
  `npm run demo` 把构图固定为 horizontal（可用 `MENDELEY_DEMO_SKY` 指定），
  用独立的 `data-sky-motion=off` 停止动效，不改用户偏好。
- 主进程侧 `system`、PDF 写入、同步 pull、标注与阅读位置四类都有行为单测；
  渲染层浮层优先级有纯规则单测（Esc 逐层关闭的 UI 行为仍由 smoke 实测）。
  `export.ts` / `importText.ts` / `updateText.ts` / `doctypes.ts` 的纯规则在
  `tests/pure-modules.test.ts` 里有纯 Node 用例。
  `fulltext.ts` 的表形状、偏移定位、页码与 worker 故障判定已下沉到
  `shared/fulltextRules.ts` 并配固定输入单测；两个索引共用的文件判定、片段
  与进度在 `shared/indexedFileRules.ts`。仍只靠 smoke 源码串断言与真实库自检
  守着的是 `fulltext.ts` 的写入状态机（`busy` / `deferred` / `pending`）与
  `App.tsx` 剩余状态簇。
- 主窗口 `sandbox: false`（授权窗口是 `true`）：preload 只用 Electron API，
  统一沙箱前要确认没有依赖 Node 的 preload 路径。
- `store.ts` 里五个 JSON 没有 schema 版本与迁移：结构校验失败一律当成「无缓存」，
  随后一次写入会覆盖它。改动存储结构时要自己补迁移或损坏保留。
- 三平台都打包，但 macOS 只有 x64（Apple Silicon 走 Rosetta 2），Linux 只有
  AppImage；`mac.notarize` 已打开，只有 Apple 开发者账号的三个 `APPLE_*` secret 齐备
  才能闭环公证，fork 由打包脚本显式关掉它。
- macOS / Linux 上 Mendeley Desktop 的默认 PDF 目录未在真实安装上核对：
  `store.ts` 的候选路径只在存在时采用，都找不到就退到自己的文档目录。
- `net.fetch('file://')` 在 POSIX 路径、macOS 大小写不敏感文件系统与
  `pathPolicy.fold` 的组合都尚未实测；`ci.yml` 只覆盖纯 Node 的类型、单测、构建
  与产物校验，不启动窗口，也不跑 smoke。`release.yml` 的三个 package job 会启动
  打包版窗口做离线验收（Windows 另有更新调度验收），但都不碰真实库与网络；
  真实库冒烟仍只在本地跑。
- `shared/workQueueCeiling.ts` 是两处 lane pool 背后 FIFO 的唯一上界
  （`DEFAULT_WORK_QUEUE_LIMIT = 24`）。`createLookupFlights` 第三参、
  `createDownloadLimiter` 第二参默认接它，接线处都不命名常量。到顶时
  `answer` / `acquire` 直接拒绝，不进 `flights`、不进 `waiting`，所以重试
  是一次真请求；错误文案不带 `timeout`，避免被归类成网络故障。
- 冷库快照只剩写门、`libraryDocById`、`ftDocs`、`citationRefresh`、CLI 与
  测试用同步读者。`refsindex.candidatesAsync`、`system.libraryPdfGuard`、
  `ipc/files.ts` 的模板改名都改走 `loadLibrarySnapshotAsync()`，四个调用者
  本来就是 async handler；`candidateCache` 与 `pdfGuardCache` 的 identity
  规则不变，因为异步门填的是同一个 `libCache`。
- `Mendeley.send()` 只负责整次钟（`wholeRequestCeiling`，上界
  `CLOUD_DOWNLOAD_TIMEOUT_MS + CLOUD_REQUEST_TIMEOUT_MS`），`sendOnce()`
  保留每次 attempt 各自的 `AbortSignal.timeout` 与 401 刷新；外层
  `raceWithTimeout` 的败者已有 handler，不会变成未处理拒绝。
- `StatusBar` 的 `online` 是两个 window 事件驱动的正常状态，不是错误：
  hook 全部在 bailout 之前，卸载时成对移除。冷读空态用共享 `.busy-dot`
  说「仍在读」，空库主按钮给零门槛的「按标识符添加…」。`.err-close`、
  `.menu-item`、`.row-menu-item` 补 `var(--t)` 过渡与按下态，reduced-motion
  的全局降级已覆盖它们。
- `ftops.ts` 的 `ftDocs()` 只剩冒烟轮询与测试这一条同步门。`ft:build`、
  `ft:cancel`、`ft:clear`、后台 `indexAddedMany` 链和建索引失败的终态答案
  统一走 `ftStatusAnswerAsync()`：先 `ftDocsAsync()` 读 libuv 快照，再由
  `createIdentityAnswerFlights` 按数组身份合并 `ftStatusAsync`，同一快照只造
  一个状态对象，无缓存、无 TTL、失败即释放航班可重试。`startBuildAsync`
  返回的是开始前的状态，构建本身仍不可等待；`ftProgressSender.accept`
  与窗口收到的 `answer.publish` 仍是同一对象。
- `shared/savedSearchScope.ts` 是保存搜索范围的唯一规则：五个值与
  `SEARCH_SCOPES` 一致，旧配置缺字段或手改非法值都回 `all`，
  `savedSearchScopeOwnsFullText` 决定恢复时是否把全文面板一起带回。
  `pathPolicy.validSavedSearch` 用同一白名单，非法值整行丢弃而不是抹平字段。
  `applySearch` 在 body 范围复用 `onScope` 的三步副作用（带词、读状态、
  epoch 门），依赖只有三个稳定函数，不给 memo 化的 `FolderTree` 加抖动。
- `src/lib/failureCopyValue.ts` 让两种失败横幅共用一次有界复制：纯字符串
  抄原句，结构化同步故障抄屏幕上的友好句，没生成描述时退回原始 `reason`。
  `aria-keyshortcuts="Escape"` 归到真正被 Esc 激活的「← 回到列表」，
  `复制引文` 的禁用原因与 `MenuButton` 同形放进按钮内的 `sr-only`。
  全文切换忙态与计数徽章各补一条 `sr-only` 整句，按钮矩形与 `select` 宽度不变。
- `FAILURE.findScanOptional` 是篇内查找防抖定时器的具名失败出口：
  `runFind` 的派生链拒绝不再变成全局未处理拒绝与误导性横幅，
  失败时 `scan.current?.cancel()` 给这次扫描一个终态。
  每个被吞掉的失败依旧要有名字，`shared/failures.ts` 的常量集是唯一来源。

---

## 10. 长期目标：内存占用

状态：部分完成。下表保留历史基线；已落地的限制与待测项分别列出。历史读数不代表当前进程的内存占用。

### 10.1 实测基线（本机，2026-12-18）

| 对象 | 实测值 | 来源 |
| --- | --- | --- |
| `fulltext.dat` | 367.6 MB | `<userData>/library/fulltext.dat` |
| `blob` 字符串 | 381,855,168 code units | Node 读同一文件为 utf8 |
| 该字符串的堆开销 | `heapUsed` 5.0 → 733.4 MB（+728.3）；`rss` 103.5 → 831.9 MB（+728.4）；`external` 不变 | `process.memoryUsage()` 前后 |
| `library.json` | 12.47 MB，5763 docs / 131 folders | 解析实测 |
| `fulltext.json`（偏移/元数据） | 2.56 MB | 文件 |

语料含非 ASCII，V8 用双字节串，367.6 MB UTF-8 约合 728 MB 堆。`electron/main/fulltext.ts` 的 `blob` 由 `text()` / `textAsync()` 一次装入，没有字节上限也没有 LRU；现在有一道 `CORPUS_IDLE_MS` 空闲退场钟（见 §8.11），十分钟内没有查询就经唯一的 `invalidateCorpus()` 门释放，下次查询再异步读回，其余作废点不变。默认 `DEFAULT_FT_PAGES = FULL_TEXT_ALL_PAGES = 0`（`shared/types.ts`），即全文而非有限页。

### 10.2 两个结构性缺口

- 现有命名预算全是时间、并发、结果数、输入字节：`src/lib/budgets.ts`、`shared/ipcInputCaps.ts`、`fulltext.ts` 的 `MAX_*`。没有一条是常驻内存上限。
- `npm run perf` 除长任务、帧间隔和 IPC 用时外，还输出 `[perf] memory` JSON，分别采样空闲、翻页后（有 PDF 时）、全文查询前后。`mainBytes` 来自 `process.memoryUsage()`；`processes` 是各进程工作集，已从 KiB 换成字节，因存在共享页不可直接相加。`renderer` 包含可选的 Chromium 堆估计与文本 span、页面容器、画布计数。不可用的样本为 `null`。这些是阶段快照，不是峰值或 GC 后存活量，CI 不设内存阈值。

### 10.3 常驻与瞬时项（按收益排序）

| 项 | 位置 | 上界 | 状态 |
| --- | --- | --- | --- |
| `blob` 全文语料 | `fulltext.ts:176` | 无 | 活跃，728 MB 实测 |
| 参考文献表 `text` + `hay` 双份 | `refsindex.ts:98-104, 581-587` | 无 | 潜在；`references.json`（`:95`）当前未建 |
| `libCache` + `byId` Map | `store.ts:214-225, 287-321` | 按文件大小 | 活跃；渲染层经 `ipc/library.ts:12-18` 再克隆一份 |
| 四张 haystack 表 + 每行 `words[]` | `src/lib/haystacks.ts:93-112`、`App.tsx:1405-1409` | 无 | 活跃，O(N) |
| `usePdfFind.textCache` 全本 `TextRun[]` | `usePdfFind.ts:74`、`pdffind.ts:86-95` | 64 页 / 200 万字符 LRU（`pageTextCache.ts`） | 已封顶；超出预算的单页不缓存 |
| 逐页链接与引文标记的 `values` + 两份 `ReactNode` 树 | `useLazyPdfPages.ts:34`、`PdfViewer.tsx:1687,1939` | 当前页 ±24 页窗口（`lazyPageValues.ts`） | 已封顶；离开窗口的页由 `ensure` 重读 |
| `annCache` + `annHeadCache` 两份解析 | `store.ts:654-701, 1047-1086` | IPC 2 万行 | 活跃 |
| 位图缓存 6 个 canvas | `pdfcache.ts:44-58`、`PdfViewer.tsx:1037` | 6 条目 + 256 MB 字节预算（`bitmapBudget.ts`） | 已封顶；超预算的画布不入缓存，飞行中的翻页仍拿到画布 |
| 瞬时 `doc:importPdf` Buffer | `ipc/docs.ts:253-268`、`ipcInputCaps.ts:126` | 256 MB × `IMPORT_LANES=3` | 峰值 |

已有硬上界的项不优先：库表 `overscan: 24`（`DocTable.tsx:287-292`）、结果卡 `overscan: 12`（`SearchResults.tsx:248-253`）、连续列窗口 ±3（`pageWindow.ts:18`）、位图 LRU 6。

### 10.4 阶段路线

**阶段 0，先测量**：`perf.ts` 已加入 §10.2 所述采样与页面元素计数。渲染进程堆估计不依赖调试器，不能替代 CDP 堆快照。真实库的前后对照与 GC 后回落仍待测量。

**阶段 1，低风险且收益可证**：
- ~~`blob` 空闲淘汰~~ 已落地：`shared/corpusIdle.ts` 的十分钟钟接进 `fulltext.ts`，主机只持一枚 `unref` 定时器，读命中与填满都重新装甲，作废仍走唯一的 `invalidateCorpus()` 门；建索引或在飞读只重装甲，不碰 `corpusGeneration`。不动搜索算法；代价是空闲后首次搜索重读 367 MB（libuv 异步，数百 ms 量级）。
- ~~`refsindex.ts` 只存 `text`~~ 已落地：`shared/refHay.ts` 的 `createRefHay(normaliseQuery)` 以 entry 对象为键算一次归一化副本，精确与近似两条扫描共用；`hay?: string` 的可选判定保留，旧缓存照常加载，常驻文本与每次 checkpoint 的写入量都减半。
- ~~`usePdfFind.textCache` 加页级/字节上限~~ 已落地：`pageTextCache.ts` 的 LRU 双预算，`findInPage` 签名改为 `PageTextStore`，`scan.cancel()` 语义与 smoke 的 `findHits` / `findPages` 断言不变。
- ~~位图缓存从 6 条目改字节预算~~ 已落地：`src/lib/bitmapBudget.ts` 的 `BITMAP_CACHE_MAX_BYTES` 以可选 `PrefetchBudget<T>` 接进 `pdfcache.ts`，`PdfViewer` 传 `costOf`。选字节预算而不是给 `dpr` 封顶，正好避开改动 `fits()`、`bitmapKey` 与 smoke 的 `pfSize/pfKeys/pfWarm`；代价是极高缩放下邻居位图立刻被淘汰，翻页走普通 render。

**阶段 2，需产品决策或改动面大**：
- 默认有限页：`DEFAULT_FT_PAGES` 由 0 改 3（约 60 MB，`fulltext.ts:108`）会作废已有索引并限制全文搜索答案，属产品决策。
- 不缓存整串、按 `sortedEntries` 分段读：要重写 `ftSearchSteps` 的 `indexOf`（`:1296, 1322, 1354`）与 `snippetAroundWithOffset`（`:1223`）；`shared/fulltextRules.ts:38-41` 明确偏移是 UTF-16 code unit 而文件是 UTF-8 字节，不可换算，`docAt` / `pageOf` 依赖前者。
- ~~篇内查找命中数组封顶~~ 已落地：`src/lib/findHitCap.ts` 的 `MAX_FIND_HITS` 与 `appendFindHits` 接进 `usePdfFind`，`s.publish([...all])` 原文保留、复制成本从 O(N) 变 O(cap)，`findCountLine` 把到顶的答案如实说成「只显示前 2000 个」。密集词仍每八页发布一次，但发布的是同一份短数组。
- ~~「显示更多」加硬上限~~ 已落地：`src/lib/resultCap.ts` 的 `RESULT_MAX_SHOWN` 接进 `resultPaging`，`ResultCapHint` 在十个 pane 末尾各补一句上限说明；代价是极宽的答案停在 512 行，要看更后面得收窄条件。
- 其余：精简 `haystacks.ts` 的 3 个 O(N) Map 与每行词数组、合并两份标注解析（会碰到 `store.ts:1040-1045` 刻意保持的纯度契约）、`library:load` / `annotations:load` 改分页或按 doc 窄门。

### 10.5 验收口径与 caveat

- 不改变搜索答案（阶段 2 的产品决策项除外），不牺牲离网可用，不以首次搜索延迟换取峰值数字；每项改动配行为单测与前后内存读数。
- 待实测才能断言：V8 堆在 GC 后是否回落、pdf.js worker 的原生堆、GPU 位图内存、一次全同步时 12 MB 等价物的峰值份数、`references.json` 建成后的实际大小与单条长度分布、`textCache` 在真实 PDF 上的 run 总数。
- 反向提醒：位图缓存键不含文档 id（`pdfgeom.ts:158`），`clear()` 只挂 `doc.localPdf`（`PdfViewer.tsx:1050-1052`）；任何按文档共享缓存的改造要先把 id 纳入键，`StaleFlight` 只保护在途、不保护 `done`。
