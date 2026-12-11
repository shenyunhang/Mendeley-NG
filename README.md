# Mendeley NG

**本地优先的 Mendeley 客户端。** 文献、PDF、正文索引、高亮和笔记都落在你自己的
磁盘上，读和搜都不需要联网。Electron + React + pdf.js。

> 要接手开发，看 [HANDOFF.md](HANDOFF.md)：当前架构、分层约定、API 的坑和改代码前要读的规则都在里面。改动过程看 git 历史。

## 它为什么存在

你的库存在 Elsevier 的服务器上，而**能完整打开它的那个桌面客户端正在被冻结**：

- Mendeley Desktop 停在 1.19.8。官方 2025 年 7 月写明它「不会再有新功能开发」，
  只保留关键安全维护，并且「不保证与未来操作系统的兼容性」；
- 更早的安排是彻底停止 1.19.8 的登录，官方暂时收回了这个决定，但长期计划仍在；
- 官方指定的接班人是 Mendeley Reference Manager——另一个产品，账号与云端优先，
  与 1.19.8 并不是同一套用法。

NG 不替代其中任何一个，它换掉的是**依赖关系**：云端是同步源，不是宿主。
同步下来的东西全部落在本地——文献、PDF、正文索引、高亮、笔记——
所以读、搜、标注、导出都不经过网络，也不取决于哪个客户端还活着。

仍然需要联网的只有三件事：同步条目、下载 PDF、把高亮推回 `/annotations`。
这一点不粉饰：**它让你不必依赖 Mendeley 的客户端，但暂时仍要依赖它的 API。**

这个依赖断掉时会发生什么，也一并说在前面：**API 关掉、token 过期，或者只是断了网，
屏幕上的库都照常能用**——它是磁盘上的一份，不是每次打开都要去取一次的。这时不工作的
只有同步和下载 PDF 两件，「带走整个库…」也仍然完整可用（它做的全是本地文件的拷贝）。
同步失败时那条提示会分清是哪一种、你能做什么，不会一律让你去补 token。

所以离开的路也是做好了的：**「导出 → 带走整个库…」**一次把书目（BibTeX / RIS /
EndNote XML）、笔记、标注和 PDF 写进一个文件夹，附一份说明。其中笔记和高亮
**没有通用导入格式**，那上面写明了——它们只存在本机，也正因如此必须能带走。

### 为什么不是 1.19.8

1.19.8 是 Qt 5.10.1 编译的，它向系统声明自己感知 DPI 但支持不完整——
按物理像素渲染、不吃系统缩放倍率，所以在 4K 屏上字只有别的程序一半大；
改注册表强制 `DPIUNAWARE` 又会换来整窗模糊。Chromium 则是按系统 scale factor
缩放 CSS 像素的，天然就是清晰的，不需要任何 DPI 补丁。

这是"为什么不用旧的"，不是"为什么用这个"。前者只是后者碰巧也解决了的一条症状。

## 界面

下面四张图都截自一份**虚构的库**：标题、作者、DOI、甚至 PDF 本身，都是
`scripts/demo.mjs` 生成出来的，不是任何人的真实文献——截图不该把谁在读什么
贴到公共仓库里。每次演示都在新建的临时目录里运行，不读取个人账号和文献库，
不检查更新。测试结束后只清理本次的临时数据，保留指定目录里的截图。

想重新生成就跑 `npm run demo`（会覆盖 `docs/screenshots/` 下的四张图）。

背景那层星图**每次启动随机选一种**：横向银河带、斜向银河带、旋涡星系、深空星野，
深浅主题各一套，共 8 张。所以下面四张图里看到的是其中一种，下次启动未必相同。
星云在文献库面板后面保持静止，少量近景星点沿启动时选定的方位缓慢漂移，首尾无缝衔接。
PDF、表单输入框和弹窗保持原底色。可以在**设置 → 外观 → 星空背景**选择动态、静态或关闭；
系统开启「减少动态效果」时只显示静态星空，强制颜色模式下不显示星空。
`npm run demo` 截图时也会临时关掉动效，四张图不随拍摄时刻变化。
想看另一种构图，用 `MENDELEY_DEMO_SKY=spiral npm run demo -- --out <目录>`。

**文献列表与详情**——左边文件夹树、中间虚拟滚动的列表、右边元数据面板：
作者、发表处、citation key、DOI、标签、只存本地的笔记，以及文件夹勾选。

![文献列表与详情面板](docs/screenshots/01-library-dark.png)

**读 PDF**——pdf.js 按 `devicePixelRatio` 出后备缓冲，高 DPI 下不虚；
高亮落在正文上，目录与标注分别在侧栏。

![PDF 阅读与标注](docs/screenshots/02-reader-dark.png)

**全文检索**——搜的是 PDF 正文而不是书目字段。命中按篇分组，带页码和上下文，
点一条直接翻到那一页。多词查询把整短语命中排在最前，后面追加「词散落在同一篇」
与一次编辑距离的近似命中；两字母前缀只按词首匹配，不会单独缩小结果，想精确找某个
版本请输完整版本号（`qwen3.5`，而不是 `qwen3.5 te`）。

![全文检索](docs/screenshots/03-fulltext-dark.png)

**浅色主题**——同一份库。默认跟着系统的深浅色与强调色走，也可以在设置里固定深色 / 浅色，或用工具栏 ☾ / ☀ 切换；原生滚动条、表单和窗口控制按钮也跟着变。

![浅色主题](docs/screenshots/04-library-light.png)

## 安装与运行

不想自己构建的话，直接下 [Releases](https://github.com/shenyunhang/Mendeley-NG/releases)
里对应平台的安装包：Windows 的 `Mendeley-NG-*-Setup.exe`、macOS 的
`Mendeley-NG-*-macOS.dmg`、Linux 的 `Mendeley-NG-*-linux.AppImage`。

安装版每次启动 4 秒后静默检查更新。持续运行时，每到新的本地自然日检查一次；
如果电脑在休眠中跨日，唤醒后只补查一次，不逐日补查。应用退出后不再检查。
发现新版会在后台下载安装包，下载完成才询问是否立即重启安装；选「稍后」则在下次退出时静默安装。

macOS 包只出 x64，Apple Silicon 经 Rosetta 2 运行。

```bash
npm install
npm run build         # 产出 out/
npm run verify:build  # 校验 out/ 产物（CI 与 release 共用同一份脚本）
npm start             # 启动
npm run dev           # 热重载开发
npm test              # 纯 Node 单元测试
npm run typecheck     # main/preload 与 renderer 双侧类型检查
npm run perf          # 真实库上的按键、滚动与主进程 IPC 耗时，只测不判
npm run dist          # 按当前平台打包
npm run dist:windows  # Windows NSIS 安装包
npm run dist:macos    # macOS dmg + 更新用 zip（x64）
npm run dist:linux    # Linux AppImage
```

`npm start` 走的是 `scripts/start.mjs` 而不是直接 `electron .`：某些 shell
（Electron 系的 IDE 终端就是）会导出 `ELECTRON_RUN_AS_NODE=1`，带着它启动
Electron 二进制会退化成纯 Node，`require('electron')` 返回的是二进制路径字符串，
主进程直接死在 `app.whenReady()`。启动脚本把这个变量剔掉，从哪儿跑都能起来；
二进制位置由 `scripts/_shared.mjs` 读 `node_modules/electron/path.txt` 得到，
三个平台各是各的路径。

## 获取 token（首次使用必读）

**只想阅读已有的本地库，不必授权。** 首次从云端同步时，在文献列表点「接入 Mendeley 账号…」。
正常授权会自动续期。若授权失效，可从同步错误提示点「重新授权」，或先返回本地库继续阅读。

Mendeley 的 API 用 OAuth 2.0，而这个项目没有内置 client credential——
**每个人都要注册自己的应用**，所以没有现成的 token 可下载。
**这不是注册开发者账号，也不用写任何代码**：页面上只有两个框要填，
填完它给你两串字符，粘进应用就行。

<details>
<summary>为什么非要这一步（技术上绕不开）</summary>

Mendeley 的 OAuth **没有 PKCE**，code flow 因此必须带 `client_secret`；
implicit flow 官方写明不返回 refresh token、也不给过期时间，而 access token
约一小时就失效——用它等于每小时重新授权一次，比这一步更糟。

</details>

### 1. 注册应用

打开 <https://dev.mendeley.com/myapps.html> 注册一个应用。Redirect URL 填：

```
http://localhost:8080/
```

注册完会拿到 `client_id` 和 `client_secret`。

### 2. 接入

在「接入 Mendeley 账号…」表单填写 `client_id` 和 `client_secret`，点**授权并接入**。
会弹一个窗口让你登录并同意，同意完就好了——token 会自动写进应用自己找的那个
位置，并开始同步。不用碰命令行，也不用去手抄任何东西。

<details>
<summary>不想把 client_secret 粘进输入框</summary>

也可以走命令行：

```bash
node scripts/get-token.mjs <client_id> <client_secret>
```

脚本会打印一个授权地址。在浏览器里打开、登录后同意授权，浏览器接着会跳到一个
打不开的 `localhost` 地址——**这是正常的**，那个地址根本不需要能访问。
把地址栏里 `?code=` 后面那一段复制下来，粘回命令行。

成功后会在项目根目录写出 `token.json`（已在 `.gitignore` 里，不会被提交），
在接入表单中点**选择已有的 token.json** 选中它即可。

</details>

<details>
<summary>想手动做的话</summary>

授权地址：

```
https://api.mendeley.com/oauth/authorize?client_id=<ID>&redirect_uri=http://localhost:8080/&response_type=code&scope=all
```

拿到 `code` 后：

```bash
curl -X POST https://api.mendeley.com/oauth/token \
  -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36" \
  -u "<client_id>:<client_secret>" \
  -d "grant_type=authorization_code" \
  -d "code=<CODE>" \
  -d "redirect_uri=http://localhost:8080/"
```

`-A` 不能省：`api.mendeley.com` 前面的 Cloudflare 会对不像浏览器的请求返回
error 1010，`/oauth/token` 也一样。把响应里的 `access_token` / `refresh_token`
连同 `client_id` / `client_secret` 一起存成 `token.json`。

</details>

### 3. token 放在哪

不用手动找：应用自己会在下述位置找 token，找到就直接用：

- `<userData>/token.json`
- `<userData>/mendeley-token.json`
- 环境变量 `MENDELEY_TOKEN_PATH` 指向的路径

`<userData>` 按平台分别是 Windows 的 `%APPDATA%\mendeley-ng`、macOS 的
`~/Library/Application Support/mendeley-ng`、Linux 的
`$XDG_CONFIG_HOME/mendeley-ng`（未设 `XDG_CONFIG_HOME` 时是 `~/.config/mendeley-ng`）。

### 4. 本地 PDF

默认 PDF 目录是 Mendeley Desktop 自己的下载目录：Windows 上是
`%LOCALAPPDATA%\Mendeley Ltd\Mendeley Desktop\Downloaded`。macOS 与 Linux 上会先探测
同构的候选目录，只有确实存在才用；都不存在时退到 `文档/Mendeley NG/Downloaded`，
在中间栏**改目录**即可换成真实位置。macOS / Linux 的候选路径尚未在真实安装上核对，
探测不到不等于库不在，只是需要手动指定一次。文件名按 `作者 - 年份 - 标题.pdf` 解析后与云端条目匹配，
中文标题同样参与匹配；改完目录会立刻按新目录重新挂载全部论文，
不需要等云端恰好有改动才生效。导入时若目标文件名已存在，会自动取 ` (2).pdf`，
不会把先到那篇的 PDF 覆盖掉。

重新全量同步需要几分钟，取决于库的规模与 Mendeley 那边的响应速度；入口在「设置 → 同步 → 重新全量同步」。

## 它能做什么

按**三件事**排，不按功能清单排。判据是"离网能不能做"：读和找全部离网可用，
所以它们是主角；守要联网，所以它是把东西搬到本地的**手段**。

### 读（离网可用）

| 功能 | 说明 |
| --- | --- |
| 读 PDF | pdf.js，按 `devicePixelRatio` 出后备缓冲，高 DPI 下不虚；随包带 cMap 与标准字体资源，CID 字体插图的框内文字不会只剩空框；点进阅读区后 PageUp/PageDown/空格/←→/Home/End 翻页 |
| 已打开的文献 | 标签按 VS Code 的固定策略：单击文献列表行、结果卡片或各种命中 → **预览标签（斜体）**，下一次单击会替换它，不会越攒越多；双击文献行、或双击一个预览标签 → **固定标签（非斜体）**，固定标签不会被替换。点标签切回并回到当时打开的那一页（从列表打开的回到上次读到的页），点 × 单独关闭，关掉正在看的会切到相邻那篇；**下次启动自动恢复**上次留下的标签栏与正在看的那一篇（恢复的标签都是固定标签，不会被下一次单击替换），页码仍由 `reading.json` 恢复 |
| 篇内查找 | Ctrl+F 在当前 PDF 里找词，命中标橙、显示 n/N，回车跳下一个；查找栏独占页面上方一行，不盖住正文 |
| 页内链接 | PDF 自带的超链接可点：内部章节跳转翻页，外部地址交给浏览器。**默认不画框**——一篇几十个链接，满屏蓝框让每句话都像能点——悬停才显形；开着拖选高亮时整层让位 |
| 参考文献跳转 | 悬停正文里的引用标记看那条参考文献；在库里的给「打开」，PDF 里指向库内论文的链接也在这里开。**打开时左侧文件夹树定位到它所属的文件夹**，列表筛选和树高亮始终是同一个状态 |
| 连续滚动 | 把所有页排成一列滚着读；单页模式下预取相邻页，翻页不等 |
| 缩放 | 适宽 / 整页，跟着窗口变；点已激活的模式也会按当前窗格重新适配；手动缩放后不再被覆盖 |
| 高亮 | 阅读器里「高亮」开关默认关闭，开启后拖选文字才生成高亮；关闭时拖选只是选中文字、可直接复制。可改色、加笔记、删除；**划下来的那句话会一并存下**——只有矩形的高亮换个地方就没法读了。笔记框始终属于当前选中的那一条：新建高亮后不会还挂着上一条的文字，也就不会把 A 的笔记写到 B 上 |
| PDF 目录 | 读 PDF 自带的 outline，点击跳到对应页 |
| 标注侧栏 | 列出本篇全部标注，点一条跳到那一页并选中 |
| 全部标注 | 跨篇列出整个库的标注，按篇分组，点一条选中那篇并翻到那一页 |
| 笔记 | 每篇一条，**只存本地**：Mendeley 没有 /notes 接口，界面里写明了不同步 |
| 笔记导出 | 「导出 → 笔记（Markdown）」：只带走了写过的那些篇，标题 + 作者 / 年份 / 发表处 / citation key / DOI + 正文 |
| 标注导出 | 「导出 → 标注（Markdown）」：按篇分组、组内按页码，每条是引用下的那句话加页码和批注。**已经不在库里的那篇的标注也会一起出来**——它们没有别的出口 |
| 打开 PDF 位置 | 「在文件夹中显示」调文件管理器，「用系统程序打开」走系统默认 PDF 阅读器 |

### 找（离网可用）

| 功能 | 说明 |
| --- | --- |
| 浏览 | 三栏：文件夹树 / 文献列表 / 详情或 PDF。列表是虚拟滚动，几千行也不卡；**单实例**：再点一次图标只会把已经开着的那个窗口叫回来 |
| 搜索 | Ctrl+F，覆盖标题、作者、发表处、citation key、DOI、摘要、标签，以及这篇上写的本地笔记；范围下拉可收窄到「仅标题 / 仅摘要 / PDF 正文 / 参考文献」。连字符被当成词间分隔，所以 `qwen cua` 能找到 `Qwen-CUA`；完全没有精确结果时，还会按词形相近兜底一次，`qwen cud` 也能找到它，卡片标「相近」并高亮真正命中的词；PDF 正文与参考文献两个范围同样按这套规则兜底 |
| 全文检索 | 「全文」模式下搜 PDF 正文，命中按篇分组、显示页码与上下文，点一条直接翻到那页；长查询（32 个词以上）也照常工作；**搜不到时会说清读了多少页、以及这不等于库里没有**，并给出改页数的入口。建索引途中改页数或清空索引，不会留下半份对不上号的索引。整句没找到时，除了「每个词都在同一篇」的既有结果，后面还会追加词形相近的结果并标「相近」、高亮真正命中的词，两类结果都保留、同一篇只出现一次；片段仍从原索引文本切出，页码和上下文不会错位 |
| 连续阅读 | 恢复上次读到的页、或按全文命中跳到靠后的页时，会等页面高度量齐再滚过去，页码框和滚动位置不会各说各话；翻页位置写入 `reading.json`，切换文献时立即记下刚翻到的那页，关闭窗口前再补一次，下次启动按文献恢复 |
| 筛选 | 按星标 / 未读 / 没有本地 PDF / 云端有本地没有 / 未归文件夹收窄，每档带条数 |
| 排序 | 点列头切换升降序（年份 / 标题 / 作者 / 发表处 / Key / 星标 / 添加时间）。**没有年份的文献在两个方向都排在最后**，不会一翻到升序就把整屏占满。拖过列头的那一下不算点，不会顺手把刚挪好的列排一遍序；排序和列布局一样会记住 |
| 列定制 | 「列」勾选要显示的列、上下调顺序，可存成命名视图 |
| 列头拖动 | 左右拖列头换顺序，拖列头右缘改宽度（双击复位）。顺序和宽度都会记住 |
| 文件夹 | 嵌套树：新建、重命名、删除、拖到别的文件夹改父级、拖回顶层 |
| 归文件夹 | 把文献行拖到左侧文件夹即可加入；详情面板可勾选移出 |
| 保存的搜索 | 把文件夹 + 搜索词 + **全部筛选开关**存成虚拟文件夹，存在本地配置里；名字、侧栏篇数、重新打开时勾上的筛选和列表四者一致 |
| 标记 | 星标 / 已读 / 标签；未读加粗 |
| 分栏拖动 | 两条竖边都能拖；双击复位，也能用 ←/→ 微调。宽度会记住，中间列表有最小宽度兜底 |
| 行右键菜单 | 复制引文 / 复制标题 / 加星 / 标已读 / 在文件夹中显示 / 用系统程序打开 / 移入回收站 |
| 键盘导航 | ↑↓ 选行、Home/End 到首尾、Enter 打开、Delete 入回收站、Ctrl+A 选中当前结果、Esc 关浮层/取消多选、点列表空白处取消选择；焦点在输入框里时不抢键 |

### 守（要联网，是手段不是目的）

| 功能 | 说明 |
| --- | --- |
| 同步 | 默认增量（`modified_since`），没改动时 3 秒；**打开软件时自动同步一次**（默认开，可在设置里关，静默失败不弹红）；每次同步都对账云端回收站与 `/files` 全部分页；点「同步云端」「重新全量同步」之后会把「云端有、本地没有」的 PDF 一起后台下载（三路并发、可随时停止，设置里可关）；启动时的静默同步不下载；一次只允许一个同步在跑，同步期间打星标、改文件夹、下载 PDF、恢复回收站论文都不会在同步结束的瞬间被回退。「重新全量同步」在「设置 → 同步」里，重拉全库，是字段整体校准的手段 |
| 导入 token | 首次使用必读，步骤见上文的「获取 token」 |
| 补 PDF | 云端有附件但本地没有的，一键下载到本地 PDF 目录；同步时也可以自动补，见上 |
| 导入 PDF | 把 PDF 拖进窗口就建条目，元数据交给服务端从文件里抽；也可以走「导入 → 导入文件…」一次选多个 PDF |
| 导入 | 「导入」下两条：读 BibTeX / RIS / EndNote XML 或 PDF 文件（书目先预览、已有的标为重复；PDF 直接建条目，两种可以一起选），或按 DOI / arXiv id / 标题添加——**后者不需要 PDF** |
| 改元数据 | 右侧详情面板直接编辑，PATCH 回 Mendeley 云端；同一面板只读显示 Mendeley 记录的**加入时间**（悬停看完整时间戳），与列表「添加时间」列是同一份规则 |
| 标注同步 | 高亮推到 Mendeley `/annotations`，也能把云端的拉回来；**启动时**跟着文献同步后台补一次，只处理本地已有标注的论文、只上传已有 PDF 点坐标的高亮，不扫全库也不阻塞界面 |
| 导出 | 「导出」下 BibTeX / RIS / EndNote XML 三档，可只导出当前筛选结果或单条；弹保存对话框自己选位置，记住上次目录。期刊 / 会议论文 / 学位论文等会按各自的类型导出，标题里的花括号、反斜杠和换行都经过转义，再导回本应用不会丢字段。**BibTeX 本身没有独立类型名的几种（网页 / 专利 / 程序）只能写成 `@misc`**，导回会变成 `generic` |
| **带走整个库** | 「导出 → 带走整个库…」：书目三种格式 + 笔记 + 标注 + PDF，**一次写进一个文件夹**，附一份说明哪个文件是什么。**笔记和高亮没有通用导入格式，那上面写明了**——别等旧库没了才发现 |
| 复制引文 | 六种样式（作者（年份）/ 全作者 / 编号 / 完整条目 / BibTeX key / BibTeX 条目），Ctrl+Shift+C |
| 检查更新 | 安装版按[安装与运行](#安装与运行)中的规则静默检查 GitHub Releases；发现新版后在后台下载，下载完成才询问是否重启安装。设置与菜单里也能手动检查，或在下载完成后重启安装 |
| 安装包签名 | Windows 与 macOS 的证书在 CI 里按平台分别注入，配上证书即签名；`npm run signcheck` 按平台自查，Linux AppImage 没有系统级签名可查 |
| 提交前检查 | 每次 push / PR 由 `.github/workflows/ci.yml` 在 Windows / macOS / Linux 三个 runner 上依次跑 `npm run typecheck`、`npm test`、`npm run build`、`node scripts/verify-build.mjs`（本地等价 `npm run verify:build`）；打 tag 打包前另有一道同样的类型与单测门禁；两份 workflow 的产物校验共用 `scripts/verify-build.mjs`，不会各写一份而漂移；`npm run smoke` 要真实库和可见窗口，只在本地跑 |

### 附带（保留，但不占工具栏主位）

| 功能 | 说明 |
| --- | --- |
| 查重合并 | 按 DOI / arXiv id / 标题找重复；合并只补缺失字段，落败的进回收站而不是删掉 |
| 批量 | Shift 选范围、Ctrl 加减选、Ctrl+A 选中当前结果全部、Esc 取消多选、点列表空白处清空选择；批量加入文件夹 / 改字段 / 移入回收站 / 导出 |
| 回收站 | 移入回收站、恢复、彻底删除 |
| 补全元数据 | 查 Crossref 与 arXiv，列出候选让你挑，不自动覆盖 |
| 撤销 | Ctrl+Z：覆盖删除、合并、批量加文件夹、批量改字段 |

### 应用本身

| 功能 | 说明 |
| --- | --- |
| 字号 | 「更多 → 缩小 / 放大界面字号」，或 Ctrl+− / Ctrl+=。整站 rem，一个旋钮全跟着变 |
| 窗口顶栏 | Windows 上隐藏系统框，最小化/最大化/关闭由应用自己画在右上角（透明底，不遮顶边渐变线，也不随工具栏横向滚动跑掉）；应用名、图标与「本地优先」标记并入**唯一一行工具栏**的最左侧，右端留出按钮的位置。白底英文菜单已去掉。深浅主题下按钮跟着配色变化，双击身份区或控件空白处最大化/还原 |
| 主题 | 默认跟随系统的深浅色与系统强调色；设置面板可固定深色 / 浅色，「更多 → 跟随系统主题」可回到跟随，工具栏 ☾ / ☀ 在深浅之间切换。选择会记住，旧配置里显式写过的深 / 浅保持不变；原生滚动条、表单与窗口控制按钮也跟着变 |
| 设置 | 主题（深色 / 浅色 / 跟随系统）、界面语言（中文 / English，切换即时生效并记住）、字号、PDF 目录、命名模板、引文样式、全文索引页数集中在一处 |
| 工具栏 | 恒为一行，按钮不挤不折行；身份、命令、窗口按钮都在这一行，不常用的命令收在「更多」里 |
| 状态行 | 同步结果和更新提示排在工具栏下面独占一行，整句换行显示、不截断；「已是最新版本」读过后自动收起 |
| 长文字 | 标题、命中片段和标注句子最多两行，超出的部分悬停看全文；所有单行省略号都带完整内容的提示，不会再静默吞掉尾字 |
| 来源链接 | 详情面板把 `url`、每条 `websites[i]`、`identifiers.doi` / `doi`、`identifiers.arxiv` / `arxiv` 逐条列成可打开的链接，标签直接是字段名；不同字段指向同一地址也各占一条。这组链接只读，不写回云端 |
| 全部字段 | 详情面板底部按字段名逐行列出完整缓存记录，含 `identifiers.*`、`websites[i]`、日期、地点与各项标志；元数据字段可编辑，改动与上方表单一起保存到云端，云端不接受的字段保存后会弹回原值；表单已有字段与系统字段只读，区块可收起 |
| 图标 | Mendeley 官方图形标记（三个圆点 + 两个上瓣 + 中央圆孔），换成 NG 的紫→青渐变；`npm run icon` 从 `scripts/make-icon.mjs` 里的一份多边形环表生成 SVG / ICO / 两种 PNG |
| 视觉 | 蓝黑井底与磨砂面板的深浅两套配色，冰蓝强调色与图标的紫→青渐变；软 wash、焦点环、多选底色这些派生色都由 `--accent` 经 `color-mix()` 生成，跟随系统主题时只覆盖这一处就能整体换色。统一的圆角与浮层阴影，选中行与主命令用柔和的强调色而不是整块亮蓝；列头、字段标签和活动标签有清晰的层级，空状态是安静的虚线卡片；焦点环、细滚动条和 140ms 过渡，系统设为「减少动态效果」时自动关闭；井底是一幅**每次启动随机选择**的生成星图：横向银河带、斜向银河带、旋涡星系、深空星野四种构图，每种深 / 浅两套 SVG 共 8 张。星带由星云团块串成、亮度统一驱动星点的大小与不透明度（大星必是亮星）、亮星带彩色光晕与四芒星、深色版另有气辉与角落星点稀疏化，无尘埃带；两套配色共用坐标，暗星按亮度与色调批绘；`npm run starfield` 重建，`npm run starfield -- --check` 校验。主星图只在库面板后绘制一次，近景星点轻微呼吸并沿随机方位无缝漂移；阅读模式不绘制星空，可在外观设置切为静态或关闭 |

三处值得单独说的设计取舍：

- **补全元数据宁缺勿错**。标题相似度阈值 0.90，短标题还额外关掉"子串包含"的
  兜底。"Object detection" 对 "Lifelong Object Detection" 得分 0.78，是两篇不同的
  文章，必须拒掉；查不到顶多是少补几个字段，查错了会污染引用。
- **全文检索默认读完整篇 PDF**。5245 篇本地 PDF 全页抽取约 293 MB，前 3 页约
  60 MB；文本放内存里用 `indexOf` 扫一遍仍是几十毫秒，省空间的理由不成立，而漏掉
  正文会让「没找到」被误读成「库里没有」。「设置 ▸ 全文检索」的「每篇索引页数」
  默认填「全部」（配置里是 0），也可以填 1–50 只索引前几页——改了会丢索引，因为
  它描述的已经是另一份语料了。配置里显式写过的页数保留，不随默认值一起变。页数的
  边界、全文档位与默认值**只有一份规则**：设置面板、索引构建和开机时的配置恢复
  共用它，不会出现界面说 3 页、索引却按 50 页建这种对不上的情况。
- **合并只补缺失字段，落败的进回收站而不是删掉**。合并是不可逆操作里最容易
  手滑的，让它可恢复比让它快更重要——另有撤销栈兜底。

## 结构

```
electron/main/            主进程：IPC、本地库、全文索引、自更新
  index.ts                入口：单实例、mendeley:// 协议、这次是哪一种启动
  ipc/                    按域拆开的 IPC 注册（library / system / docs / marks / refs / files）
  library.ts / mendeley.ts / store.ts   同步、REST 客户端、本地缓存
  fulltext.ts / ftops.ts  正文索引与驱动层
  refsindex.ts            参考文献索引（mtime+size 增量、checkpoint、prune）
  auth.ts / lookup.ts     OAuth 窗口、Crossref / arXiv 查元数据
  window.ts / instance.ts  窗口记忆、单实例锁
  updateSchedule.ts / updater.ts  自动检查的时机、更新下载与安装
  menu.ts                隐藏的中文角色菜单，保住编辑与开发者工具快捷键
  pdfindex.ts / pdfname.ts  "作者 - 年份 - 标题.pdf" 匹配、命名模板
  smoke.ts / perf.ts / demo.ts  开发期自检、性能测量、虚构库截图
  smoke-*.ts             从冒烟入口抽出的纯断言块与共享类型
electron/preload/index.ts   contextBridge，按 Api 契约暴露白名单方法
src/
  App.tsx                  组装层：把 hooks 解构出来排进 JSX
  global.d.ts              唯一的 IPC 契约 Api
  window.d.ts              Window.api 的 ambient 声明（与 DOM 隔离）
  components/              视图组件（PdfViewer.tsx 是阅读器、TitleBar.tsx 是标题条、StatusBar.tsx 是状态行、UpdatePrompt.tsx 是下载完成后询问是否重启安装的面板）
  lib/hooks/               React 状态簇，按「谁跟谁一起变」切
  lib/                     与 React 无关的纯规则：PDF 几何与文本、导入导出、
                           列与三栏、检索代次、引文、匹配、树、具名延时与批量预算
  lib/searchScope.ts       唯一的检索归一化、范围枚举与篇内查找词长
  lib/mergeFields.ts       查重合并「只补空缺字段」的纯规则
  lib/budgets.ts           下载并发、路径 flush 与批量进度的三份预算
  lib/configWrite.ts       渲染层所有配置写入的统一入口
shared/                    三端共享：类型、规则常量、原子写、安全策略、索引规则
  pathPolicy.ts            协议白名单、导出路径、外链与配置输入的校验规则
  indexedFileRules.ts      两套 PDF 索引共用的文件判定、片段切割与进度节流
  fulltextRules.ts         全文索引表的形状、偏移定位、页码与 worker 故障判定
  titleBarTheme.ts         标题条高度、两套主题色与 resolveTheme，与 CSS 变量逐值对齐
tests/                     Vitest 单测：shared 规则 / 渲染层纯函数 / 安全边界 / 重构差分
scripts/
  _shared.mjs              脚本共用：仓库根、Electron 路径、打包版可执行文件路径、环境清理、UA
  verify-build.mjs         产物校验（ci.yml 与 release.yml 共用这一份）
  package-installer.mjs    唯一打包入口，dist* 与 release.yml 共用，强制 --publish never
  verify-release-tag.mjs / semver.mjs  gate：版本单调性与 tag→commit 绑定
  release-assets.mjs / verify-release-assets.mjs     应上传文件清单 / 附件点名校验
  verify-update-manifest.mjs          安装包 SHA-512 与伴随 .blockmap 字节校验
  packaged-exe.mjs / smoke-update-schedule.mjs  打包版路径 / 更新调度离线验收
  make-icon.mjs            形状表生成 SVG / ICO / PNG；make-starfield.mjs 生成八份星图
  ...                      启动器、token、假库与截图、worker 与字体资源拷贝、签名自查、钩子
docs/screenshots/           README 用的四张图，由 `npm run demo` 生成
analysis/                  三份分析报告（架构实现 / 演化 / 第一性原理与巧思，各含 md + 自包含 html）
.github/workflows/
  ci.yml                   每次 push / PR 在三个 runner 跑 typecheck + test + build + verify:build
  release.yml              gate（类型/单测/版本单调性/tag→commit）+ 三平台打包与离线验收，产物合并发布
vitest.config.ts           单测只收 tests/**/*.test.ts，环境为 node
electron.vite.config.ts    main / preload / renderer 三段构建配置
```

完整的分层说明在 HANDOFF 第 3 节；想读带代码证据的架构、演化史与第一性原理推导，
看 `analysis/` 下的三份报告（各有 Markdown 与可直接双击打开的自包含 HTML）。
这棵树的用途是让人一眼看出
**哪一层能改状态、哪一层只是纯规则**——纯规则层不碰 React / DOM，
所以单测和冒烟都能直接喂假时钟、手控 promise 去测它。

几个约定：类型只在 `shared/types.ts` 改；跨 IPC 的规则（页数预算、位图尺寸、夹取、
延时、静默失败、路径策略）也只留一份，别在调用点手抄；检索归一化只有
`src/lib/searchScope.ts` 的 `normaliseQuery` 一份，书目、参考文献、篇内查找与保存
搜索都走它；两套 PDF 索引的「同一份文件」「片段切割」「进度节流」共用
`shared/indexedFileRules.ts`，全文索引表的形状与只读规则在 `shared/fulltextRules.ts`；
全文检索的分词只在 `src/lib/searchMatch.ts` 的 `fullTextQueryWords` 定义一次，整短语、
词覆盖与近似三条路径各自取它给的词表；合并补字段与批量预算是纯规则，各自带一份旧
表达式逐值差分测试。IPC 契约只在
`src/global.d.ts` 定义一份，preload 编译期照它校验；所有尺寸用 rem，字号旋钮才有效；
`contextIsolation: true`，renderer 拿不到 node，所有能力走 `window.api`。

## 发布

安装包**不进 git**（二进制会让仓库无谓膨胀），走 GitHub Release 分发。

### 自动（推荐）

`.github/workflows/release.yml` 会在推送 `v*` tag 时先在 `gate` job 跑类型检查与单测，
再由三个 `package` job 各自在对应系统的 runner 上编译打包，最后由一个 `publish` job
把三份产物挂到同一个 Release：

| 平台 | runner | 安装包 | 更新清单 |
| --- | --- | --- | --- |
| Windows | `windows-latest` | `Mendeley-NG-<版本>-Setup.exe` | `latest.yml` |
| macOS | `macos-latest` | `Mendeley-NG-<版本>-macOS.dmg` 与同名 `.zip` | `latest-mac.yml` |
| Linux | `ubuntu-latest` | `Mendeley-NG-<版本>-linux.AppImage` | `latest-linux.yml` |

macOS 的 `zip` 不是可选格式：Squirrel.Mac 靠它生成 `latest-mac.yml`，只打 dmg
会静默丢掉自动更新。macOS 包固定 x64，Apple Silicon 经 Rosetta 2 运行。

```bash
npm version X.Y.Z --no-git-tag-version   # package.json 与 package-lock.json 一起改
git add package.json package-lock.json
git commit -m "Release vX.Y.Z"
git tag -a vX.Y.Z -m "Release vX.Y.Z"   # 必须是 annotated tag
git push origin vX.Y.Z
```

**tag 必须是 annotated（`-a`）**：轻量 tag 同样会触发 workflow，只是会被
`release.yml` 的 gate 拒绝（`git cat-file -t` 对轻量 tag 返回 `commit` 而不是
`tag`），结果一样是「Release commit 有了、Release 页面是空的」。
`scripts/verify-release-tag.mjs` 还要求 tag 版本数值上高于线上 latest release，
所以不能拿同一个版本号打第二次 tag、指向另一份代码。`post-commit` 钩子会自动推
`main`，所以上面最后一句只需推 tag。

gate 会把附注 tag 对象的 sha、它指向的 commit sha、checkout 的 HEAD sha 和线上
latest release 打进日志与 job summary，并把 commit sha 作为 `gate` 的 output 传给
三个 `package` job 与 `publish`，各自断言 `git rev-parse HEAD` 等于它；最后 `publish`
在 `gh release create` 之前用 `git ls-remote origin refs/tags/<tag>^{}` 读远端 tag
的 commit（附注 tag 要 peel `^{}`）并断言仍等于 gate 记录的 sha。commit 绑定靠这两个
断言：GitHub 的 Create a release API 在 tag 已存在时忽略 `target_commitish`，所以
`--target` 并不绑定 Release；`--verify-tag` 只检查远端 tag 存在。手动运行
（`workflow_dispatch`）没有 tag，不做这一步绑定；tag 是谁打的、commit 是否经过评审
仍不在门禁范围内。

公开仓库的标准 runner 免费、不限分钟，产物存储也免费。

**版本号要先改 `package.json` 与 `package-lock.json` 的 `version`，提交一个 Release
commit，最后再打 tag**，三者需一致——安装包文件名和三份更新清单都取自它，
不一致会让客户端的自更新判断错乱。功能改动单独一个 commit，版本 bump 单独一个 commit。

Release 附件必须同时包含**三份安装包和三份更新清单**：`electron-updater` 按运行平台
分别读 `latest.yml` / `latest-mac.yml` / `latest-linux.yml`，少一份那个平台点了更新
也找不到东西。Windows 安装包与 macOS 的 `zip`/`dmg` 各有一份伴随的
`.blockmap`，`electron-updater` 靠它做差量下载；缺了不会报错，只是每次更新都退化成
整包下载。Linux AppImage 把块图内嵌在文件里，由 `latest-linux.yml` 的
`blockMapSize` 证明。

每个平台上传前会逐一核对更新清单与安装包的版本、文件名、字节数和 SHA-512，并解压
伴随的 `.blockmap` 确认它的 `sizes` 之和恰好等于安装包大小（防止拿到旧构建的块图）；
`node scripts/verify-release-assets.mjs <平台>` 再按名字点齐应上传的全部文件，因为
`upload-artifact` 的 `if-no-files-found` 只判断「有没有任意 glob 命中」。
`publish` 下载产物后会再跑一次三平台的 `verify-update-manifest.mjs`（核对下载到的字节），
再跑 `all` 模式点齐文件、拒绝重复 URL 与多余安装包，并确认恰好 3 份伴随 `.blockmap`。
`node scripts/verify-release-assets.mjs all --list` 打印这份校验过的精确文件清单，
`gh release create` 的附件列表与 `sha256sum` 的输入都取自它，不再用 `find`/glob；
另附 `SHA256SUMS.txt`，便于核对下载文件。校验和不代替代码签名。

### 手动

不想配 CI 的话，在各自系统上分别跑 `npm run dist:windows` / `dist:macos` / `dist:linux`，
然后到仓库页 Releases → Create a new release，把三份安装包、三份 `latest*.yml` 与三份
伴随 `.blockmap` 一起拖进去发布。

四条 `dist*` 与 `release.yml` 的 Package 步骤都只调
`node scripts/package-installer.mjs <平台>`：它统一加 `--publish never`、清除空的
证书环境变量与 `GH_TOKEN`，并在没有 `APPLE_*` 凭证时替 fork 关掉公证。
`release.yml` 已先跑 `npm run build` 与 `node scripts/verify-build.mjs`，不会在打包时
重复构建、覆盖已校验的字节；本地 `dist*` 仍各自带一次 `npm run build`。

### 在 GitHub 上只编译，不发布

打开 [Build installers](https://github.com/shenyunhang/Mendeley-NG/actions/workflows/release.yml)，选择 **Run workflow → main → Run workflow**。也可以用已有的 Git 推送权限触发同一构建，无需为命令行额外登录 GitHub：

```bash
tag="build-$(git rev-parse --short HEAD)"
git tag -a "$tag" -m "Build desktop installers"
git push origin "refs/tags/$tag"
```

打开本次运行的 **Artifacts**，按系统下载 `Mendeley-NG-windows`、`Mendeley-NG-macos` 或 `Mendeley-NG-linux`，解压后即是上表的安装包。产物保留 30 天。`build-*` 标签和手动运行均不创建 Release，也不向已安装的客户端推送更新。若同一提交已有构建标签，在原运行页面点 **Re-run all jobs**，无需覆盖标签。

### 打包版更新验收入口

`release.yml` 的 Windows `package` job 在 `npm run demo` 之外再跑一次
`node scripts/smoke-update-schedule.mjs windows`：用 `dist/win-unpacked/Mendeley NG.exe`
传 `--smoke-update-schedule --smoke-update-out <临时 JSON>`，并断言退出码 0 与结果文件。
主进程侧负责在打包应用启动后创建隐藏窗口，验证 `startUpdateSchedule` 的 4 秒启动触发、
`resume` 与 `will-quit` 清理，不访问网络、不碰真实库。约定结果 JSON：

```json
{ "ok": true, "startupDelayMs": 4000, "startupTriggered": true,
  "resumeTriggered": true, "cleanupOnWillQuit": true }
```

本地复现（脚本会准备独占的 `--user-data-dir` 与 allowlist 环境，拒绝复用过期的
结果文件）：

```bash
npm run dist:windows
npm run smoke:update-schedule -- windows
node scripts/smoke-update-schedule.mjs --executable "dist/win-unpacked/Mendeley NG.exe" --out /tmp/update-smoke.json
```

macOS / Linux 的打包版运行时验收走 `npm run demo -- --executable <路径> --out <目录>`，
可执行文件路径由 `node scripts/packaged-exe.mjs <平台>` 给出；Ubuntu runner 无显示，
用 `xvfb-run -a` 包一层。

### 代码签名与公证

未签名的 Windows 安装包每次安装都会弹 SmartScreen 的"未知发布者"，
需要点两次"更多信息 → 仍要运行"才能装。消除它只有一个办法：**用代码签名证书签名**，
没有别的取巧途径。未签名或未公证的 macOS 包会被 Gatekeeper 拦下。

`release.yml` 按平台隔离证书，Windows 的 OV 证书不会发给 macOS job（反之亦然），
否则会把错误的签名者用到错误的平台。另有一份 `ci.yml` 在每次 push / PR 于三个 runner
跑类型检查、单测与构建，与发布链互不影响。要启用 Windows 签名：

1. 买一张 Windows 代码签名证书（OV 即可，IV 会更快建立声誉；
   各 CA 价格差异很大，属个人开支）。拿到 `.pfx`/`.p12` 和它的密码。
2. 把 pfx 转成 base64 单行文本：
   ```bash
   base64 -w0 cert.pfx > cert.b64      # Linux / Git Bash
   certutil -encode cert.pfx cert.b64  # Windows cmd
   ```
3. 到仓库 Settings → Secrets and variables → Actions 建两个 secret：
   - `CSC_LINK` = 上面那串 base64
   - `CSC_KEY_PASSWORD` = pfx 的密码

macOS 用的是另一张证书（Apple Developer ID Application），另建五个 secret：
`MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、
`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。前两个用于签名，后三个用于公证。

`package.json` 的 `build.mac.notarize` 是 `true`，上面三个 Apple secret 由 `release.yml`
注入到 macOS job 后才会真正走公证；fork 没有这些凭证时，`scripts/package-installer.mjs`
会临时传 `-c.mac.notarize=false`，构建照常成功。Windows 的
`build.win.signtoolOptions.{rfc3161TimeStampServer,timeStampServer}` 用 HTTPS
(`https://timestamp.digicert.com`)：没有 RFC3161 时间戳，证书一过期签名就失效。

`electron-builder` 读到证书环境变量就会自动签名，读不到就**静默跳过**——
安装包照样能编出来、照样能跑，看不出区别。所以每个打包 job 之后都跑
`npm run signcheck`：Windows 问 `Get-AuthenticodeSignature`（状态、签名者、时间戳
都参与判定），macOS 问 `spctl` 的 Gatekeeper 判定，Linux AppImage 没有系统级签名可查、
只确认产物存在。三种仓库情形分得很清楚：

- **没有证书**：`REQUIRE_SIGNATURE=0`、`EXPECT_SIGNING_SECRETS=0`，未签名只警告；
  打包脚本也不传 `-c.forceCodeSigning=true`。
- **配了证书**：`REQUIRE_SIGNATURE=1`，未签名或缺时间戳直接判失败。
- **设置仓库变量 `RELEASE_SIGNING_REQUIRED=true`**：不论 secret 在不在都强制签名，且
  `EXPECT_SIGNING_SECRETS=1` 会先检查证书/公证 secret 是否齐备。证书过期或 secret
  被删掉时明确报缺少哪些 secret，而不是静默降级成未签名的发布。该变量默认不设置，
  需要签名保障的仓库要自己去 Settings → Secrets and variables → Actions 里打开。

本地自查：`npm run signcheck`（缺证书时是警告），或显式
`REQUIRE_SIGNATURE=1 EXPECT_SIGNING_SECRETS=1 CSC_LINK=… CSC_KEY_PASSWORD=… npm run signcheck`。

新证书的声誉要下载量积累一段时间才会完全消失提示，这是 SmartScreen 的机制，不是配置问题。

## 提交即推送（可选）

仓库里带了一个 `post-commit` 钩子，提交完自动推到远端，任务做完不用再记得 `git push`：

```bash
cp scripts/hooks/post-commit .git/hooks/post-commit && chmod +x .git/hooks/post-commit
```

`.git/hooks` 不进版本库，所以每次 clone 后要装一次。临时不想推就 `GIT_AUTO_PUSH=0 git commit ...`。

## 开发用的自检

```bash
npm run typecheck          # 双侧类型检查
npm test                   # 纯 Node 单元测试：shared 规则、渲染层纯函数、安全边界
npm run build              # 先构建：smoke 不替你构建，跑的是 out/ 里那一版
npm run verify:build       # 校验 out/：主进程/preload/渲染层 chunk、worker、字体、打包接线
node scripts/verify-build.mjs --outDir /path/to/out  # 验一份全新产物，不碰旧 out/
npm run smoke              # 真实库 + 真实 PDF 的端到端自检
npm run smoke -- --no-sync # 用本地缓存，跳过同步
npm run perf               # 真实库上的按键、滚动与主进程 IPC 耗时，只测不判

# 发布链新增的校验，均可本地复现
GH_TOKEN=<只读 token> npm run verify:release-tag -- --tag v0.1.136  # 本地复核指定 tag，不绑定 HEAD
node scripts/verify-update-manifest.mjs windows        # 安装包 SHA-512 与伴随 .blockmap
node scripts/verify-update-manifest.mjs macos dist
npm run verify:release-assets -- all                   # 发布前的完整附件清单
node scripts/verify-release-assets.mjs all --list      # 打印校验通过后的精确文件路径
PACKAGE_INSTALLER_DRY_RUN=1 node scripts/package-installer.mjs windows
node scripts/packaged-exe.mjs windows                 # 打印 windows 未打包目录里的可执行文件
npm run smoke:update-schedule -- windows              # 打包版更新调度离线验收
```

`npm test` 跑的是 `tests/` 下的 Vitest 用例：不开窗口、不碰真实库、不需要 Electron，
所以它能进 CI，也是那些被主进程和渲染层共用的纯规则唯一的自动化回归。
`npm run typecheck` 是唯一真正做类型检查的入口：根 `tsconfig.json` 是 `files: []` +
`references`，`npx tsc --noEmit` 等于跑空。`.github/workflows/ci.yml` 会在每次
push / PR 于 Windows / macOS / Linux 三个 runner 各跑一遍 `typecheck`、`test`、
`build` 和 `verify:build`；`release.yml` 的 `gate` job 在打包前自己再跑一遍
`typecheck`、`test` 和 `scripts/verify-release-tag.mjs`（版本单调性 + tag→commit 绑定），
三个 `package` job 各自跑 `build` 与同一道产物校验，然后调
`node scripts/package-installer.mjs <平台>`（与本地 `dist:*` 同一个脚本，含
`--publish never`），再用 `npm run demo` / `npm run smoke:update-schedule` 做打包版离线验收。
tag 可以指向任意提交，不能假定它走过 CI。产物校验是
`scripts/verify-build.mjs` 一份脚本，两个 workflow 都只调它；它除了 `node --check`
主进程与 smoke chunk，还按 `index.html` 的引用校验渲染层 JS/CSS 存在且 ESM 语法可解析，
并断言两个 workflow 与 `package.json` 的打包入口、`--publish never`、
`build.publish.releaseType`、HTTPS 时间戳与 `mac.notarize` 没有漂移。本地
`npm run verify:build` 跑的是同一段逻辑。**真实库冒烟仍不放进 CI**——它要开真实窗口读
真实库和 PDF，还量按键那一帧的主线程耗时，托管 runner 给不出诚实的答案；打包版离线验收
用的是合成 profile，不碰真实库也不联网。

官方 action 已升到声明 `runs.using: node24` 的主版本（checkout v6、setup-node v6、
upload-artifact v7、download-artifact v8），消除「Node.js 20 is deprecated … forced to
run on Node.js 24」annotation；`node-version` 取 22 而不是 24，因为 22 是本地与 CI
共同验证过的 LTS，`npm ci` / electron-builder 25 / vite 5 不动工具链，action 自身的
runtime 与 `node-version` 是两回事。

`npm run perf` 同时量两侧：渲染进程的 longtask 与帧间隔，以及主进程每个 IPC 通道
在交回结果前占用事件循环的时间。全文检索是在主进程扫本地语料的，渲染进程的
观测器看不到那段阻塞，所以主进程那一份只在 `--perf` 时装，普通启动不受影响。

`--smoke` 跑的是**真实库和真实 PDF**：拉库、开隐藏窗口、逐条断言，日志用
`[smoke] PASS` / `[smoke] FAIL` 打点，最后一行出现 `all checks passed` 才算过。
断言数与口径以 HANDOFF 第 2 节为准，README 不写死会变的数字。

截图落在系统临时目录，共三张：`mendeley-ng-smoke.png`（深色）、
`mendeley-ng-smoke-light.png`（临时把 DOM 切成浅色再拍，拍完还原，不动用户配置）与
点开第一行 PDF 之后的 `mendeley-ng-smoke-pdf.png`。前两张都在点开 PDF **之前**；
点开之后另读 canvas 的后备尺寸与 CSS 尺寸做断言（前者应是后者的 `dpr` 倍）——
**这是验证高 DPI 是否真生效的唯一可靠办法**，比肉眼看截图靠谱。
`npm run build` 不能省：`scripts/start.mjs` 只检查 `out/main/index.js` 在不在，
忘了它跑的是上一版，而新断言根本没被编译进去，屏幕上会安静地全绿。

它还会造一次合成选区，验证文本层能选出文字并算出正确的矩形，然后把配置和
`annotations.json` **按文件快照**恢复回去——自检不能动真实数据。开跑前会查有没有
第二份 Mendeley NG 在跑（两份会写同一个 `config.json`，跑出来的红是随机的），
有就直接拒绝；确需降级用 `SMOKE_ALLOW_OTHER_INSTANCE=1`。

```bash
npm run demo   # 造一份虚构的库，截取 README 里的四张图
```

`--demo` 与自检同源，但方向相反：自检要真实数据才测得准，截图要假数据才敢公开。
脚本新建临时用户目录，生成 18 条虚构书目、12 个 PDF，并在其中建立索引。
验收会打开文献详情与笔记、渲染 PDF 首页、检索 PDF 正文、切换浅色主题，还会在编辑笔记后立即切换文献并从磁盘读回，确认存到了原文献。任一环节失败即返回非零退出码。
打包后也可对实际的 Windows 程序跑同一组检查，不需要账号：

```bash
npm run demo -- --executable "dist/win-unpacked/Mendeley NG.exe" --out dist/acceptance
```

## API 与环境的硬约束

- **`GET /documents` 默认 view 不返回 `citation_key` / `file_attached` / `folder_uuids`**，
  必须带 `?view=all`。
- **Cloudflare error 1010**：`api.mendeley.com` 会拦没有浏览器 UA 的请求，
  连 `/oauth/token` 也拦，所有请求都要带 Chrome UA。
- **`POST /folders` 必须用 `application/vnd.mendeley-folder.1+json`**，
  用默认的 document content-type 会 415。
- **`POST /folders/{id}/documents` 的 body 是 `{"id": did}`**，不是 `document_id`。
- **`DELETE /folders/{id}/documents/{did}`** 成功返回 204；目标本就不在该文件夹时返回 409，
  重复调用会 500。
- **本地库是 SQLCipher 加密的**，文件头不是 `SQLite format 3`，读不了，
  元数据只能走云端 API。1.19.8 自己存在库里的凭据同理取不出来。
- **标注坐标是绝对 PDF 点，而 `top_left` 存的是 y 更小的那个点**，也就是视觉上的
  **左下角**（PDF 用户空间原点在左下）。视觉顶部 = `pageHeight - max(y)`。
  另外 `POST /annotations` 缺 `filehash` 会被静默降级成普通 note 并丢掉 positions。
- **上传文件既不是 JSON 也不是 multipart**：`POST /documents` 带 PDF 裸字节 + 两个头
  （`Content-Type: application/pdf`、`Content-Disposition: attachment; filename="..."`），
  一次建条目并自动附件。multipart 会被拒，且报错是误导性的
  "'Content-Disposition' header is required"。服务端还会自己从 PDF 抽元数据，
  所以别用文件名回填标题，会把抽好的覆盖掉。
- **`doi` / `arxiv` 写在顶层是无效的**（返回 200 但不落库），真字段是 `identifiers`。
- **彻底删除要 `DELETE /trash/{id}`**；`DELETE /documents/{id}` 对已回收的条目是 404。
- **`GET /files/{id}` 不返回字节**，是 303 到 S3 预签名地址，跳过去时别带 Authorization。
- **`/files` 分页的 `marker` 是文件自己的 `id`**，不是 `document_id`；传错了服务器会
  原样返回第一页，几千个附件看起来就只剩前 200 个。
- **主进程产物不能是 ESM**：package.json 里不要写 `"type": "module"`，
  否则 `require('electron')` 的 CJS 互操作会挂。
- **`app.quit()` 不接受参数**，要带退出码用 `app.exit(code)`。
- **`tsconfig.node.json` 是手工白名单**：新增被主进程、冒烟或单测 import 的
  `src/lib` 纯函数时，必须把它列进 `include`，否则 `npm run typecheck` 报 TS6307；
  renderer 那侧由另一个 tsconfig 整目录覆盖，两边别搞混。
- **源码串断言只证明接线，不证明规则**：冒烟里靠 `includes(...)` 的断言要配固定输入
  的行为断言；改动接线时同步校正断言，不要放宽判据。
- **macOS / Linux 上 Mendeley Desktop 的默认 PDF 目录未在真实安装上核对**：
  `store.ts` 的候选路径只在磁盘上确实存在时采用，都找不到就退到自己的文档目录。
  探测不到不等于库不在，需要在设置里手动指定一次。
- **macOS 只出 x64 包**，Apple Silicon 经 Rosetta 2 运行；未打包 arm64 或 universal。
- **`net.fetch('file://')` 在 POSIX 路径上尚未实测**：`mendeley://pdf` 已改用
  `pathToFileURL`，但含空格、`#`、`%` 的路径仍要在真实库上验一次。
- **macOS 默认大小写不敏感文件系统**与 `shared/pathPolicy.ts` 只对 `win32`
  折叠大小写的组合可能误拒合法 PDF，需实测。
- `electron-updater` 锁在 `^6.8.11`，官方文档当前描述的较新版本行为
  （`crossOriginHeaders`、签名 manifest）尚未评估；升级要单独验三份更新清单。
- 仓库没有 `.gitattributes`：源码串护栏靠测试内 CRLF 归一化，三平台 CI 尚未实跑过。
- **渲染层发过来的路径都是不可信输入**：自定义协议、导出目标、外链与配置写入的
  校验集中在 `shared/pathPolicy.ts`，规则见 HANDOFF 第 5 节。
