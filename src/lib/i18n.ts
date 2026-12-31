import { DEFAULT_LANGUAGE, type Language, type SkyMode } from '../../shared/types'

/**
 * Interface translation, with the Chinese text already in the UI as the key.
 *
 * That choice is deliberate. Chinese mode returns the key byte-for-byte, so
 * the whole existing interface and the smoke run's Chinese DOM assertions
 * keep working without a second set of labels. English mode looks the string
 * up; a label not translated yet stays Chinese instead of turning into a
 * blank button, which lets the dictionary grow one screen at a time.
 *
 * Only the interface is translated. Paper titles, authors, notes, folder
 * names and everything else that came from the library are the reader's data
 * and never pass through here.
 */
export const LANGUAGES: readonly Language[] = ['zh', 'en']

/** Language names are written in their own language, so the choice is legible
 *  even when the rest of the sheet is in the language being left behind. */
export const LANGUAGE_LABEL: Record<Language, string> = {
  zh: '中文',
  en: 'English'
}

// 此处的「关闭」表示 Off，不是关闭窗口的 Close。
export const SKY_MODE_LABEL: Record<Language, Record<SkyMode, string>> = {
  zh: { animated: '动态', still: '静态', off: '关闭' },
  en: { animated: 'Animated', still: 'Static', off: 'Off' }
}

export type Translator = (
  text: string,
  vars?: Record<string, string | number>
) => string

/** `{name}` placeholders keep dynamic sentences in the dictionary too, rather
 *  than splitting them into fragments that cannot be translated as a whole. */
function interpolate(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
  )
}

const EN: Record<string, string> = {
  // Settings: appearance
  '设置': 'Settings',
  '外观': 'Appearance',
  '主题': 'Theme',
  '星空背景': 'Starfield background',
  '深色': 'Dark',
  '浅色': 'Light',
  '跟随系统': 'Follow system',
  '语言': 'Language',
  '字号': 'Font size',
  '缩小界面字号': 'Decrease interface font size',
  '放大界面字号': 'Increase interface font size',
  '只影响界面，不影响 PDF 的清晰度': 'Changes the interface only, not how sharp the PDF is',
  // Settings: files
  '文件': 'Files',
  'PDF 目录': 'PDF folder',
  '未设置': 'Not set',
  '选择…': 'Choose…',
  '命名模板': 'Name template',
  '修改…': 'Edit…',
  '引文样式': 'Citation style',
  '作者（年份）': 'Author (year)',
  '全部作者': 'All authors',
  '编号': 'Numbered',
  '完整条目': 'Full entry',
  'BibTeX key': 'BibTeX key',
  'BibTeX 条目': 'BibTeX entry',
  '可用': 'Available',
  // Settings: sync
  '同步': 'Sync',
  '启动时': 'On start-up',
  '打开软件时自动同步一次': 'Sync once when the app opens',
  '只拉增量，失败不出声；关掉就只有点「同步云端」时才同步。':
    'Pulls only changes and stays quiet on failure; with this off, only the Sync button syncs.',
  '同步时': 'When syncing',
  '把云端有、本地没有的 PDF 一起下载下来': 'Also download PDFs the cloud has and this disk does not',
  '点「同步云端」或「重新全量同步」之后在后台三路并发下载；启动时的静默同步也会逐篇下载，占用带宽更小。两种都能随时停止。':
    'A manual or full sync downloads three files at a time in the background; the quiet start-up sync also downloads them one at a time, using less bandwidth. Both can be stopped from the bar.',
  '重新同步': 'Resync',
  '重新全量同步': 'Full resync',
  '忽略上次同步时间，重新拉全库；每次同步都会对账云端回收站':
    'Ignore the last sync time and pull the whole library again; every sync reconciles the cloud trash',
  '忽略上次同步时间，重新拉全库': 'Ignores the last sync time and pulls the whole library again',
  // Settings: full text
  '全文检索': 'Full-text search',
  '每篇索引页数': 'Pages indexed per paper',
  '全部': 'All pages',
  '已索引 {indexed} 篇，每篇全文；改动后需要重建':
    '{indexed} papers indexed, whole document each; changing this rebuilds the index',
  '已索引 {indexed} 篇，每篇前 {pages} 页；改动后需要重建':
    '{indexed} papers indexed, {pages} pages each; changing this rebuilds the index',
  '还没建索引；改动后下次建索引生效': 'No index yet; the change takes effect on the next build',
  '填「全部」索引整篇 PDF；也可以填 1–50 只索引前几页来省空间。前 3 页约 60 MB，全文约 293 MB。':
    'Use "All pages" to index whole PDFs, or a number from 1 to 50 to read only the leading pages and save space. The first 3 pages of each paper take about 60 MB; all pages about 293 MB.',
  // Settings: about
  '关于': 'About',
  'Mendeley Desktop 1.19.8 的替代品，本地优先，高 DPI 原生正常。':
    'A replacement for Mendeley Desktop 1.19.8. Local first, and correct on high-DPI screens.',
  '完成': 'Done',
  '当前 {version}': 'Current {version}',
  '当前 {version}。启动时自动检查并在后台下载新版本，装好后询问是否重启':
    'Current {version}. New versions are checked and downloaded in the background at startup; you will be asked when to restart',
  '下载中 {percent}%': 'Downloading {percent}%',
  '正在后台下载': 'Downloading in the background',
  '重试下载': 'Retry download',
  '重启并安装': 'Restart and install',
  '重启并安装 {version}': 'Restart and install {version}',
  '检查更新': 'Check for updates',
  '检查中…': 'Checking…',
  // Toolbar and menus
  '查重': 'Find duplicates',
  '全部标注': 'All annotations',
  '回收站': 'Trash',
  '保存搜索': 'Save search',
  '撤销': 'Undo',
  '撤销中…': 'Undoing…',
  '撤销：{label}': 'Undo: {label}',
  '撤销：{label}  (Ctrl+Z)': 'Undo: {label}  (Ctrl+Z)',
  '切到深色主题': 'Switch to dark theme',
  '切到浅色主题': 'Switch to light theme',
  '跟随系统主题': 'Follow system theme',
  '{filtered} / {total} 篇': '{filtered} / {total} papers',
  '导入文件…': 'Import files…',
  '按标识符添加…': 'Add by identifier…',
  '设置…': 'Settings…',
  '导入授权文件…': 'Import an authorization file…',
  '启动时自动检查并在后台下载新版本，装好后询问是否重启':
    'New versions are checked and downloaded in the background at startup; you will be asked when to restart',
  '项目主页 ↗': 'Project page ↗',
  '阅读': 'Read',
  'PDF 阅读区': 'PDF reading area',
  '同步中…': 'Syncing…',
  '同步云端': 'Sync',
  '从云端拉取上次同步之后新增和改动的文献；要重新读全库请用设置里的「重新全量同步」':
    'Fetch papers added or changed since the last sync; use Full resync in Settings to read the whole library again',
  '正在读取本地文献库…': 'Reading the local library…',
  '当前没有联网，同步和下载暂不可用；本地文献照常能读。':
    'No internet connection right now; sync and downloads are unavailable, but your local library still works.',
  '本地文献库读取失败。': 'Could not read the local library.',
  '未读到本地文献库。': 'No local library could be loaded.',
  '请检查文献库文件的读取权限或从备份恢复后重试。重新读取不会覆盖文件。':
    'Check read access to the library file or restore it from backup, then retry. Reloading does not overwrite the file.',
  '如果这台设备上已有文献，可以重新读取。这个操作不需要账号，也不会同步云端。':
    'If you already have papers on this device, try reading the library again. This does not require an account or sync with the cloud.',
  '重新读取本地库': 'Reload local library',
  '本地库还没有文献。': 'The local library is empty.',
  '拖入 PDF 或点下面的按钮导入，都不需要账号；只有同步云端需要。':
    'Drag in PDFs or use the button below to import them. Neither needs an account; only syncing with the cloud does.',
  '接入 Mendeley 账号…': 'Connect a Mendeley account…',
  '查看同步选项': 'View sync options',
  '当前没有已加载的本地文献。': 'No local papers are currently loaded.',
  '本地这 {n} 篇照常能用，浏览条目和阅读已下载的 PDF 不经过网络。':
    'Your {n} local papers are still available. Browsing records and reading downloaded PDFs work offline.',
  '账号未授权或授权已失效。请重新授权后再同步。': 'Connect or reauthorize your account before syncing again.',
  '连不上 Mendeley，请检查网络后重试。': 'Could not reach Mendeley. Check your connection and try again.',
  '同步失败：{reason}。': 'Sync failed: {reason}.',
  '重新授权': 'Reauthorize',
  '重试同步': 'Retry sync',
  '导出': 'Export',
  '导入': 'Import',
  '更多': 'More',
  '筛选': 'Filter',
  '排序': 'Sort',
  '列': 'Columns',
  '清空搜索': 'Clear search',
  '全文': 'Full text',
  '复制引文': 'Copy citation',
  '笔记（Markdown）': 'Notes (Markdown)',
  '标注（Markdown）': 'Annotations (Markdown)',
  '导出为 {kind}': 'Export as {kind}',
  '参考文献与 PDF': 'References and PDFs',
  '带走整个库…': 'Take the whole library…',
  '带走这 {n} 篇…': 'Take these {n} papers…',
  'BibTeX': 'BibTeX',
  'RIS': 'RIS',
  'EndNote XML': 'EndNote XML',
  'Markdown': 'Markdown',
  '搜索范围': 'Search scope',
  // Filter, sort and column cards
  '星标': 'Starred',
  '未读': 'Unread',
  '没有本地 PDF': 'No local PDF',
  '云端有本地没有': 'On cloud, not on disk',
  '未归入文件夹': 'Not in a folder',
  '全部清除': 'Clear all',
  '关闭': 'Close',
  '最小化': 'Minimize',
  '最大化': 'Maximize',
  '还原': 'Restore',
  '保存为视图…': 'Save as view…',
  '恢复默认': 'Restore defaults',
  '视图': 'Views',
  '还没有保存的视图；点「保存为视图…」把当前列顺序存下来':
    'No saved views yet; use Save as view… to keep the current column order here',
  '上移': 'Move up',
  '下移': 'Move down',
  '删除这个视图': 'Delete this view',
  '至少保留一列': 'Keep at least one column',
  '最多保存 {n} 个视图，先删掉一个再保存': 'You can save up to {n} views. Delete one first.',
  '最多保存 {n} 个搜索，先删掉一个再保存': 'You can save up to {n} searches. Delete one first.',
  '按{label}排': 'Sort by {label}',
  // Table, tree, search results
  '没有匹配的文献': 'No matching papers',
  '没有匹配的文件夹': 'No matching folders',
  '全部文献': 'All papers',
  '保存的搜索': 'Saved searches',
  '筛选文件夹': 'Filter folders',
  '取消星标': 'Remove star',
  '加星标': 'Add star',
  '相近': 'Near match',
  '取消选择': 'Clear selection',
  // Dialogs and row menu
  '删除': 'Delete',
  '确定': 'OK',
  '取消': 'Cancel',
  '{n} 条选中': '{n} selected',
  // Views: titles, actions and empty states
  '导入选中项': 'Import selected',
  '导入中…': 'Importing…',
  '重复': 'Duplicate',
  '(无标题)': '(Untitled)',
  '没有解析出条目': 'No entries found',
  '返回列表重新选文件': 'Back to the list to choose another file',
  '按标识符添加': 'Add by identifier',
  '添加选中项': 'Add selected',
  '添加中…': 'Adding…',
  '查询': 'Look up',
  '查询中…': 'Looking up…',
  '已在库中': 'Already in library',
  '{n} 条结果': '{n} results',
  '没查到，试试直接粘贴标题': 'Nothing found; try pasting a title',
  '返回库': 'Back to library',
  '恢复': 'Restore',
  '恢复中…': 'Restoring…',
  '恢复文献': 'Restore paper',
  '彻底删除': 'Delete permanently',
  '清空回收站': 'Empty trash',
  '回收站是空的': 'Trash is empty',
  '在回收站里筛选': 'Filter the trash',
  '{shown} / {total} 条 · 点一行看 PDF 或详情 · 恢复后需重新归入文件夹':
    '{shown} / {total} · click a row for the PDF or details · restoring does not put it back in folders',
  '逐条彻底删除回收站里的全部文献，云端记录一并删除，不可恢复；筛选不影响范围':
    'Permanently delete every paper in the trash one by one, including the cloud records. This cannot be undone; filtering does not change the scope.',
  '不可恢复，云端记录也会一并删除':
    'Cannot be undone; the cloud record is deleted too',
  '这条在回收站里。恢复之后才能编辑、归入文件夹或同步。':
    'This paper is in the trash. Restore it before editing, filing or syncing.',
  '文献编号：{id}': 'Paper ID: {id}',
  '返回列表': 'Back to list',
  '复制列表': 'Copy list',
  '复制': 'Copy',
  '没有匹配的标注': 'No matching annotations',
  '还没有任何标注。在阅读器里选中文字即可高亮。':
    'No annotations yet. Select text in the reader to highlight it.',
  '参考文献': 'References',
  '建索引': 'Build index',
  '索引中 {pct}%': 'Indexing {pct}%',
  '建索引进度': 'Indexing progress',
  '正在建立参考文献索引…': 'Building the references index…',
  '输入要找的词': 'Enter a word to find',
  '重建': 'Rebuild',
  '清空': 'Clear',
  '停止': 'Stop',
  '没有可索引的 PDF。': 'No PDFs to index.',
  '批量修改 {n} 条的字段': 'Edit fields of {n} papers',
  // Right pane and drag hint
  '详情': 'Details',
  '松手即导入 PDF': 'Drop to import PDF',
  '本地优先': 'Local first',
  // Shared labels rendered through t() (columns, sort, scope, citations)
  '标题': 'Title',
  '第一作者': 'First author',
  '年份': 'Year',
  '年份须为 -9999 到 9999 的整数，或留空': 'Enter a whole year from -9999 to 9999, or leave it blank.',
  '发表处': 'Source',
  '出处': 'Source',
  '关键词': 'Keywords',
  '引用键': 'Citation key',
  '被引': 'Cited by',
  '被引次数': 'Cited by',
  '少的在前': 'Fewest first',
  '多的在前': 'Most first',
  '未查询': 'Not looked up',
  '三个来源的统计范围不同，数值不能直接比较':
    'The three sources cover different corpora; these numbers are not directly comparable',
  'Crossref 的被引次数，只统计已缴存参考文献的 Crossref 注册文献；读取于 {time}':
    'Crossref cited-by count, covering only Crossref-registered works with deposited references; read {time}',
  'OpenAlex 的被引次数，按其引用图谱统计；读取于 {time}':
    'OpenAlex cited-by count from its citation graph; read {time}',
  'Semantic Scholar 的被引次数，按其语料统计；读取于 {time}':
    'Semantic Scholar cited-by count from its corpus; read {time}',
  '点「查 Crossref 与 arXiv 补全」后会记录这篇的被引次数':
    'Look up this paper with Crossref and arXiv to record its cited-by count',
  '添加时间': 'Date added',
  '作者': 'Authors',
  '标签': 'Tags',
  '已读': 'Read',
  '类型': 'Type',
  '全部字段': 'All fields',
  '仅标题': 'Title only',
  '仅摘要': 'Abstract only',
  'PDF 正文': 'PDF text',
  // Small views and panels
  '字段': 'Field',
  '值': 'Value',
  '请选择…': 'Choose…',
  '应用中…': 'Applying…',
  '年份 / 发表处 / 类型': 'Year / Source / Type',
  '摘要': 'Abstract',
  '本地 PDF': 'Local PDF',
  '在文件夹中显示': 'Show in folder',
  '用系统程序打开': 'Open with default app',
  '打开 PDF': 'Open PDF',
  // App shell: panes, batch bar, right pane
  '文件夹': 'Folders',
  '文献': 'Papers',
  '文献列表': 'Paper list',
  '双行列表': 'Two-line list',
  '切换到双行列表，突出标题和作者': 'Show titles and authors on two lines',
  '切换到表格，恢复自定义列': 'Return to the table with your columns',
  '搜索文献': 'Search papers',
  '{name} 字段': '{name} field',
  '预览标签': 'Preview tab',
  '已选 {n} 条': '{n} selected',
  // The full-width parentheses after 筛选 and 下载 PDF were built with a
  // template literal, so English mode kept the Chinese punctuation. The
  // leading space is part of the translated label, not a layout hack.
  '（{n}）': ' ({n})',
  '＋ 加入文件夹…': '＋ Add to folder…',
  '改目录': 'Change folder',
  '命名': 'Naming',
  '选择目录': 'Choose folder',
  '改字段…': 'Edit fields…',
  '移入回收站': 'Move to trash',
  '移入回收站后仍可在回收站里恢复，会先问一下': 'Papers stay recoverable in the trash. You will be asked to confirm first.',
  '下载 PDF': 'Download PDF',
  '无标题': 'Untitled',
  '未设置 PDF 目录': 'No PDF folder set',
  // The folder's tail is a placeholder: a hard-coded "PDF: " prefix stayed
  // Chinese in the English interface and hid the ellipsis from the reader.
  'PDF：{dir}': 'PDF: {dir}',
  'PDF 目录读不出来，本地 PDF 的对应关系保持原样。请检查目录权限或网络盘连接，再到设置里重选一次目录。':
    'The PDF folder could not be read, so the links to your local PDFs are unchanged. Check the folder permissions or the network drive connection, then choose the folder again in Settings.',
  '关掉这条提示': 'Dismiss this message',
  '复制这条提示': 'Copy this message',
  '复制这条引文': 'Copy this citation',
  // ---- updater status lines: updateLine now returns a key + vars ----
  '检查更新…（当前 {current}）': 'Checking for updates… (current {current})',
  '检查更新…': 'Checking for updates…',
  '新版本 {version}（当前 {current}），正在后台下载':
    'Version {version} available (current {current}); downloading in the background',
  '发现新版本 {version}，正在后台下载':
    'Version {version} found; downloading in the background',
  '已是最新版本（当前 {current}）': 'Already up to date (current {current})',
  '已是最新版本': 'Already up to date',
  '正在后台下载 {version} {percent}%': 'Downloading {version} in the background {percent}%',
  '正在后台下载 {percent}%': 'Downloading in the background {percent}%',
  '{version} 已就绪（当前 {current}），重启安装':
    '{version} is ready (current {current}); restart to install',
  '{version} 已就绪，重启安装': '{version} is ready; restart to install',
  '安装并重启…': 'Installing and restarting…',
  // ---- the foreground restart question ----
  '新版本 {version} 已就绪': 'Version {version} is ready',
  '新版本已就绪': 'A new version is ready',
  '已在后台下载完成。重启后完成安装；选「稍后」则退出时静默安装。':
    'Downloaded in the background. Restart to finish installing; choosing Later installs silently when you quit.',
  '稍后': 'Later',
  '立刻重启': 'Restart now',
  '退出应用时静默安装，不用现在打断阅读':
    'Install silently when you quit, without interrupting what you are reading',
  '关闭应用，静默安装新版本并重新启动':
    'Close the app, install silently and relaunch',
  // ---- shared tooltips, placeholders and short labels ----
  '深浅色与强调色都跟着系统设置变化': 'Light/dark theme and accent colour follow the system',
  '库内': 'In library',
  '按 DOI / arXiv id / 标题找重复条目': 'Find duplicates by DOI / arXiv id / title',
  '列出全部标注，跨所有文献，点一条直接翻到那一页':
    'List every annotation across all papers; click one to jump to its page',
  '浏览回收站并恢复': 'Browse the trash and restore papers',
  '把当前的文件夹 + 搜索词 + 筛选存成一个虚拟文件夹':
    'Save the current folder + search + filters as a virtual folder',
  '撤销上一次批量操作  (Ctrl+Z)': 'Undo the last batch operation  (Ctrl+Z)',
  '当前 {size}px；与 Ctrl+- 相同': 'Current {size}px; same as Ctrl+-',
  '当前 {size}px；与 A+ / Ctrl+= 相同': 'Current {size}px; same as A+ / Ctrl+=',
  '切换界面主题，原生滚动条和窗口控制按钮也跟着变':
    'Switch theme, including native scrollbars and window controls',
  '当前筛选结果 / 库内总数': 'Filtered results / total papers',
  '导入 BibTeX / RIS / EndNote XML / PDF': 'Import BibTeX / RIS / EndNote XML / PDF',
  '按 DOI / arXiv id / 标题添加条目，不需要 PDF':
    'Add an entry by DOI / arXiv id / title, no PDF needed',
  '主题、字号、PDF 目录、命名模板、全文索引':
    'Theme, font size, PDF folder, name template, full-text index',
  '选一份已有的授权文件，用来接入你的 Mendeley 账号':
    'Choose an existing authorization file to connect your Mendeley account',
  '导入 token 失败：': 'Failed to import token: ',
  '未选择文件': 'No file chosen',
  '在默认浏览器里打开 GitHub 仓库：说明、源码、更新日志':
    'Open the GitHub repo in the default browser: docs, source, changelog',
  '回到列表（Esc 也可以）': 'Back to the list (Esc works too)',
  '← 回到列表': '← Back to the list',
  '把这篇 PDF 放到整个窗口里读（Esc 回到列表）':
    'Read this PDF in the whole window (Esc returns to the list)',
  '把当前列表写成 BibTeX / RIS / EndNote XML，或把写在这里的笔记与标注导出成 Markdown；列表为空时导出整库':
    'Write the current list as BibTeX / RIS / EndNote XML, or export the notes and annotations written here as Markdown; when the list is empty, exports the whole library',
  '笔记只存在本机，Mendeley 云端不保存，这是把它们带走的方式':
    'Notes live only on this machine and Mendeley keeps no copy; this is how to take them with you',
  '当前这些文献没有写笔记': 'None of these papers have notes',
  '高亮与批注按篇分组导出，带页码和被划的那句话':
    'Highlights and comments exported grouped by paper, with the page number and the marked sentence',
  '当前这些文献没有任何标注': 'None of these papers have annotations',
  '书目（BibTeX + RIS + EndNote XML）、笔记、标注、PDF，一次写进一个文件夹，附一份说明哪个文件是什么、哪两样别处导入不了':
    'Bibliography (BibTeX + RIS + EndNote XML), notes, annotations and PDFs written to one folder in one go, with a readme saying what each file is and which two cannot be imported elsewhere',
  '上一次导出还在进行，可以在进度条上停止它':
    'The previous export is still running; you can stop it from the progress bar',
  '导出中…': 'Exporting…',
  '上一次导出还在选择保存位置，选好或取消后可以再导出。':
    'The previous export is still asking where to save; choose or cancel there before exporting again.',
  '把当前列表写成 BibTeX 文件，Zotero / JabRef / LaTeX 都能读':
    'Write the current list as a BibTeX file, readable by Zotero / JabRef / LaTeX',
  '把当前列表写成 RIS 文件，EndNote / Papers 一类可以导入':
    'Write the current list as a RIS file, importable by EndNote / Papers and the like',
  '把当前列表写成 EndNote XML 文件':
    'Write the current list as an EndNote XML file',
  '把选中条目的格式化引文复制到剪贴板  (Ctrl+Shift+C)':
    'Copy the formatted citation of the selected papers to the clipboard  (Ctrl+Shift+C)',
  '把条目弄进库里：读一个书目文件，或按 DOI / arXiv id / 标题添加（不需要 PDF）':
    'Bring entries into the library: read a bibliography file, or add by DOI / arXiv id / title (no PDF needed)',
  '主题、字号、PDF 目录、命名模板、全文索引；导入授权文件、检查更新与项目主页也在这里':
    'Theme, font size, PDF folder, name template and full-text index; importing an authorization file, checking for updates and the project page live here too',
  '查重、全部标注、回收站、保存搜索、撤销与字号主题':
    'Find duplicates, all annotations, trash, save search, undo, font size and theme',
  '按星标 / 未读 / 有没有 PDF / 归没归文件夹来收窄列表':
    'Narrow the list by starred / unread / having a PDF / being in a folder',
  '按哪个字段排，以及从哪一头开始读': 'Which field to sort by, and which end to start from',
  '选择要显示哪些列、按什么顺序，并可以存成视图':
    'Choose which columns to show and in what order, and save the layout as a view',
  '选择这次搜索只查哪个范围': 'Choose which field this search is limited to',
  '搜索 PDF 正文（默认读完整篇）  (Ctrl+F)': 'Search PDF text (whole document by default)  (Ctrl+F)',
  '搜索标题 / 作者 / 期刊 / 摘要 / 标签 / 笔记  (Ctrl+F)':
    'Search title / authors / journal / abstract / tags / notes  (Ctrl+F)',
  '搜索标题  (Ctrl+F)': 'Search titles  (Ctrl+F)',
  '搜索摘要  (Ctrl+F)': 'Search abstracts  (Ctrl+F)',
  '搜索参考文献条目  (Ctrl+F)': 'Search reference entries  (Ctrl+F)',
  '标题、作者、期刊、引用键、DOI、摘要、类型、关键词、标签，以及这篇上写的本地笔记':
    'Title, authors, journal, citation key, DOI, abstract, type, keywords, tags, and the local notes written on this paper',
  '聚焦后按 ↓ 选最近用过的搜索词': 'Press ↓ in the box to reuse a recent search term',
  '只搜标题': 'Searches only the title',
  '只搜摘要': 'Searches only the abstract',
  '搜的是 PDF 正文，不查书目字段': 'Searches PDF bodies, not bibliography fields',
  '搜的是参考文献条目，不查书目字段': 'Searches reference entries, not bibliography fields',
  '清空最近的搜索': 'Clear recent searches',
  '不再把用过的搜索词显示成建议': 'Stop offering previously used search terms as suggestions',
  '退出全文搜索，回到书目字段': 'Leave full-text search and return to the bibliographic fields',
  '按 PDF 正文搜索，而不是只搜书目字段': 'Search the PDF text rather than only the bibliographic fields',
  // ---- sort menu ----
  '{dir}　·　点一下反过来': '{dir}　·　click to reverse',
  '旧的在前': 'Oldest first',
  '新的在前': 'Newest first',
  '没星的在前': 'Unstarred first',
  '有星的在前': 'Starred first',
  '最早添加的在前': 'Oldest added first',
  '最近添加的在前': 'Newest added first',
  // ---- column picker / filter menu ----
  '回到默认那几列': 'Back to the default columns',
  '只看打了星的': 'Only starred papers',
  '只看还没标为已读的': 'Only papers not marked as read',
  '本地没有 PDF 的，无论云端有没有': 'No local PDF, whether or not the cloud has one',
  'Mendeley 上有附件，本地还没下载': 'Mendeley has an attachment, not downloaded to this disk',
  '不属于任何文件夹的': 'Papers not in any folder',
  // ---- dialog titles and bodies handed in by App ----
  '给这个搜索起个名字': 'Name this search',
  '给这个视图起个名字': 'Name this view',
  '新文件夹名称': 'New folder name',
  'PDF 文件名模板（可用 {title} {year} {authors} {journal} {key} {type} {doi}）':
    'PDF file name template (available: {title} {year} {authors} {journal} {key} {type} {doi})',
  '把这条文献移入回收站？': 'Move this paper to the trash?',
  '删除这条标注？': 'Delete this annotation?',
  '清空全文索引并从头重建？': 'Clear the full-text index and rebuild from scratch?',
  '删除全文索引？': 'Delete the full-text index?',
  '此操作不可恢复，云端那条记录也会一并删掉。': 'This cannot be undone; the cloud copy is deleted too.',
  '会逐条彻底删除，云端记录一并删掉，不能恢复；当前筛选不影响清空范围。':
    'Every item is deleted permanently along with its cloud record and cannot be restored; the current filter does not limit what is emptied.',
  '保存的搜索没有回收站，删掉就没了。': 'Saved searches have no trash; deleting one is final.',
  '视图只是一套列的排布，删掉不影响文献本身。':
    'A view is only a column layout; deleting it does not touch the papers.',
  '其中的文献不会被删除，只是不再属于这个文件夹。':
    'The papers in it are not deleted; they just leave this folder.',
  '会重新读取全部本地 PDF，几千篇要几分钟。中途可以停，已经读进去的会留着。':
    'All local PDFs are read again; a few thousand take several minutes. You can stop midway and what was read is kept.',
  '搜索正文前需要重建一次。文献本身不受影响。':
    'The index must be rebuilt before searching full text. The papers themselves are unaffected.',
  '删除文件夹': 'Delete folder',
  '删除标注': 'Delete annotation',
  '改名': 'Rename',
  '合并': 'Merge',
  '删除索引': 'Delete index',
  // ---- notes view ----
  '{n} 条 · {m} 篇': '{n} annotations · {m} papers',
  '在标注里筛选（笔记内容、篇名）': 'Filter annotations (note text, paper title)',
  '只看写了笔记的': 'Only ones with notes',
  '把当前筛选出来的标注文本复制到剪贴板': 'Copy the filtered annotation text to the clipboard',
  '(已不在库中)': '(no longer in the library)',
  '打开 {title} 第 {page} 页': 'Open {title} at page {page}',
  '这篇已不在库中': 'This paper is no longer in the library',
  '索引里还有这篇，库里已经没有；重建索引能清掉这些旧结果':
    'The index still has this paper but the library does not; rebuilding the index clears these stale hits',
  '复制这条标注的文本': 'Copy the text of this annotation',
  '删除这条标注': 'Delete this annotation',
  '笔记': 'Note',
  '高亮': 'Highlight',
  // ---- search results, references and full-text panels ----
  '没有完全匹配的结果，这是按词形相近找到的':
    'No exact match; this was found by similar word forms',
  '已索引 {indexed} / {total} 篇': '{indexed} / {total} papers indexed',
  '读取每篇本地 PDF 末尾的参考文献段；已索引且文件未变的会跳过':
    'Read the references section at the end of each local PDF; files already indexed and unchanged are skipped',
  '正在读取参考文献 {done} / {total}（{pct}%）': 'Reading references {done} / {total} ({pct}%)',
  '只读取每篇 PDF 末尾的参考文献段': 'Only the references section at the end of each PDF is read',
  '建索引时出错了。': 'Something went wrong while building the index.',
  '库里还没有带本地 PDF 的文献。参考文献是从 PDF 末尾现读的，先同步或下载 PDF。':
    'No papers in the library have a local PDF yet. References are read from the end of a PDF, so sync or download the PDFs first.',
  '还没有参考文献索引。': 'No references index yet.',
  '建索引会读一遍每篇本地 PDF 的末尾几页，找「References / 参考文献」那一段。':
    'Building the index reads the last few pages of each local PDF looking for the "References" section.',
  '参考文献索引是单独建的，从每篇 PDF 末尾现读，和正文索引互不影响。':
    'The references index is built separately, read live from the end of each PDF, and does not affect the full-text index.',
  '建索引（{n} 篇）': 'Build index ({n} papers)',
  '正在建立索引，稍后就能搜「{query}」…': 'Building the index; you will be able to search for "{query}" shortly…',
  '参考文献里没找到「{query}」。': 'No references mention "{query}".',
  '只搜每篇 PDF 末尾识别出的参考文献段；找不到该段的文献不在这次范围内。':
    'Only the references section recognised at the end of each PDF is searched; papers without such a section are out of scope.',
  '打开这一页': 'Open this page',
  '还有 {n} 处…': '{n} more…',
  '{n} 篇没能进索引，搜不到的词可能就在其中：':
    '{n} papers could not be indexed; the word you cannot find may be among them:',
  '等 {n} 篇': 'and {n} more papers',
  '把还没索引的本地 PDF 补进索引': 'Add local PDFs that are not indexed yet',
  '清空并从头重建（已删文献留下的空洞只有重建能回收）':
    'Clear and rebuild from scratch (only a rebuild reclaims the holes left by deleted papers)',
  '正在读取 PDF 正文 {done} / {total}（{pct}%）': 'Reading PDF text {done} / {total} ({pct}%)',
  '正在建立全文索引…': 'Building the full-text index…',
  '停下。已经读进去的会留着，下次接着读': 'Stop. What has been read is kept and resumes next time',
  '库里还没有带本地 PDF 的文献。设好 PDF 目录、把文件同步或下载下来之后，正文才有东西可读。':
    'No papers in the library have a local PDF yet. Once the PDF folder is set and the files are synced or downloaded, there is text to read.',
  'pdf.js 起不来，不是这些 PDF 的问题。': 'pdf.js cannot start; the PDFs are not the problem.',
  '读的时候 pdf.js 报的是：': 'pdf.js reported: ',
  '读完了，但一篇正文都没读出来。': 'The run finished but not a single page of text was read.',
  '重建索引': 'Rebuild index',
  '索引要重建一次。': 'The index needs to be rebuilt once.',
  '还没有索引。': 'No index yet.',
  '继续索引': 'Continue indexing',
  '正在查找「{query}」…': 'Searching for "{query}"…',
  '正文里没找到「{query}」。': 'No PDF text mentions "{query}".',
  '打开设置': 'Open settings',
  // ---- add-by-id, batch edit, doc table ----
  '每行一个：DOI、doi.org 链接、arXiv id 或标题': 'One per line: DOI, doi.org link, arXiv id or title',
  'DOI 先查 Mendeley 自己的目录，再退到 Crossref':
    'DOIs are looked up in Mendeley first, then Crossref',
  '已添加 {n} 条': 'Added {n} papers',
  '已添加 {n} 条，失败 {m} 条': 'Added {n} papers, {m} failed',
  '追加标签': 'Add tag',
  '移除标签': 'Remove tag',
  '改类型': 'Change type',
  '设星标': 'Set star',
  '设已读': 'Set read',
  '要加的标签，例如 to-read': 'Tag to add, e.g. to-read',
  '要删掉的标签': 'Tag to remove',
  '追加到每条原有的标签之后，不会覆盖': 'Appended after each paper’s existing tags, without overwriting',
  '只删这一个标签，其余保留': 'Removes only this tag; the rest are kept',
  '整条覆盖，不保留原类型': 'Overwrites the type; the old one is not kept',
  '覆盖，不取反': 'Overwrites rather than toggling',
  '加星': 'Star',
  '取消星': 'Unstar',
  '应用到 {n} 条': 'Apply to {n} papers',
  '期刊论文': 'Journal article',
  '会议论文': 'Conference paper',
  '书': 'Book',
  '章节': 'Book section',
  '学位论文': 'Thesis',
  '报告': 'Report',
  '工作论文': 'Working paper',
  '网页': 'Web page',
  '专利': 'Patent',
  '杂志文章': 'Magazine article',
  '报纸文章': 'Newspaper article',
  '程序': 'Computer program',
  '其他': 'Other',
  '按{label}排序　·　': 'Sort by {label} · ',
  '左右拖动可以把「{label}」挪到别的位置': 'Drag left or right to move "{label}" elsewhere',
  '拖动改变「{label}」的宽度，双击复位': 'Drag to resize "{label}", double-click to reset',
  // Action failures: one actionable sentence, no raw Node or API text.
  '账号授权已失效，请重新授权后再试。': 'Your account authorization expired. Sign in again and retry.',
  '连不上网络，请检查连接后重试。': 'Could not reach the network. Check your connection and retry.',
  '文件读写失败，请检查文件权限或磁盘空间后重试。':
    'A file could not be read or written. Check permissions or free disk space and retry.',
  '操作没能完成，请稍后重试。': 'The action could not be completed. Please retry in a moment.',
  '同步没能完成，请稍后重试。': 'Sync could not be completed. Please retry in a moment.',
  '云端操作没有生效，本地改动仍在。': 'The cloud change did not take effect; your local change is still here.',
  // Empty library and filtering.
  '导入 PDF…': 'Import PDFs…',
  '清空这些条件': 'Clear these conditions',
  '{bits} 之下没有文献': 'No papers under {bits}',
  '搜的是书目字段：标题、作者、期刊、摘要、标签和你写的笔记。PDF 正文里的内容要用「全文」搜索{hint}。':
    'This searches record fields: title, authors, journal, abstract, tags and your notes. Words inside the PDFs need Full text search{hint}.',
  '用这个词搜 PDF 正文': 'Search PDFs for this word',
  '只清空筛选': 'Clear only the filters',
  '（要先建一次索引）': ' (build the index first)',
  '云端操作未生效：{reason}，本地改动仍在。':
    'The cloud change did not take effect: {reason}. Your local change is still here.',
  // Import results and guards.
  '已导入 {n} 篇': 'Imported {n} papers',
  '导入完成': 'Import complete',
  '{ok} 篇导入成功，{failed} 篇失败：{names}。可以重新拖入失败的文件再试':
    '{ok} imported, {failed} failed: {names}. Drag the failed files in again to retry',
  '导入没有成功：{names}。请检查文件是否可以读取，然后重新拖入重试':
    'Nothing was imported: {names}. Check that the files can be read, then drag them in again',
  '上一次导入还没完成': 'The previous import is still running',
  '{n} 个 PDF 超过 {size} MB，已跳过：{names}。':
    'Skipped {n} PDFs larger than {size} MB: {names}.',
  '有 {n} 个文件还没导入': '{n} files were not imported',
  '不用重新找文件，直接再试一次': 'Try these same files again without picking them again',
  '重试这些文件': 'Retry these files',
  '选择导入文件失败': 'Could not choose files to import',
  '有 {n} 个文件没能读取，已跳过：{names}。请确认文件还在原处、可以读取后重新选择。':
    '{n} files could not be read and were skipped: {names}. Check that they are still there and readable, then choose them again.',
  '索引操作失败': 'The full-text index command failed',
  '恢复字段失败': 'Could not restore every field',
  '读取本地文献库失败': 'Could not read the local library',
  '导入授权文件失败': 'Could not import the authorization file',
  '打开全部标注失败': 'Could not open the annotation list',
  '读取标注失败': 'Could not read the annotations',
  '删除标注失败': 'Could not delete the highlight',
  '修改高亮颜色失败': 'Could not change the highlight colour',
  '打开回收站失败': 'Could not open the trash',
  // Export menu when a filter leaves nothing on screen.
  '当前筛选结果为空，没有书目可以导出': 'The current filter has no records to export',
  // First-run guide.
  '先接入你的 Mendeley 账号': 'Connect your Mendeley account first',
  '库还是空的': 'Your library is still empty',
  '授权中…': 'Authorizing…',
  '授权并接入': 'Authorize and connect',
  '选择已有的授权文件': 'Choose an existing authorization file',
  '先离线使用（可以导入 PDF）': 'Use offline first (you can import PDFs)',
  '以后再说': 'Later',
  '应用编号': 'Application ID',
  '应用密钥': 'Application secret',
  '输入框只收这两个值本身。如果粘贴了整页内容，请只保留对应的那一串字符。':
    'These fields take just the two values. If you pasted a whole page, keep only the matching string.',
  '注册应用页面上 Client ID 那一行': 'The Client ID line on the application page',
  '注册应用页面上 Secret 那一行': 'The Secret line on the application page',
  '已复制': 'Copied',
  '正在复制…': 'Copying…',
  '点击复制': 'Click to copy',
  '技术细节（不接入账号也可以先看）': 'Technical details (optional)',
  '通常授权后会自动续期。若之前注册过应用，可以使用原来的 Client ID 和 Secret，不需要重新注册。':
    'Authorization renews automatically. If you already registered an application, reuse its Client ID and Secret instead of registering again.',
  '这个程序要一把能读你库的钥匙，而 Mendeley 没有「给某个应用授权」这种按钮：它的做法是让你在 dev.mendeley.com 上登记一个名字。':
    'This app needs a key that can read your library, and Mendeley has no "authorize an app" button: you register a name at dev.mendeley.com instead.',
  '这不是注册开发者账号，也不用写任何代码':
    'This is not a developer account and needs no code',
  '——页面上只有两个框要填，填完它给你两串字符，粘到下面就行。':
    ' — the page has only two fields to fill in, and gives you two strings to paste below.',
  '到 dev.mendeley.com/myapps.html 注册一个应用，Redirect URL 填':
    'Register an application at dev.mendeley.com/myapps.html and set the Redirect URL to',
  '。注册完会拿到应用编号和应用密钥两串字符。':
    '. You will get an application ID and an application secret.',
  '把这两个值填进下面，点「授权并接入」或按 Enter。会弹一个窗口让你登录并同意，同意完就好了——授权文件会自动放好，不用再回命令行。':
    'Paste both values below and press "Authorize and connect", or press Enter. A window opens for you to sign in and agree; the authorization file is then stored for you, with no terminal involved.',
  '为什么非要这一步：Mendeley 的 OAuth 没有 PKCE，implicit 流程又不给 refresh token（access token 约一小时就过期），所以只有这条路能拿到一把不会一小时就失效的钥匙。':
    'Why this step exists: Mendeley OAuth has no PKCE, and its implicit flow gives no refresh token (the access token expires in about an hour), so this is the only way to get a key that lasts.',
  '不想把应用密钥粘进输入框，也可以在项目目录里跑':
    'If you would rather not paste the application secret here, run this in the project directory:',
  '——那条路会写出一个 token.json，用上面的按钮选中它就行。已经放好的 token 不用导入：应用会自动在':
    ' — that writes a token.json you can pick with the button above. An already stored token needs no importing: the app looks in',
  '、': ', ',
  '，以及环境变量': ', and the location named by the environment variable ',
  '指向的位置找。': '.',
  '授权文件已经有了。同步一次，把云端的文献拉到本地缓存——之后每次启动只要几秒，只有第一次要把整个库搬过来。':
    'The authorization file is ready. Sync once to pull your cloud library into the local cache — later starts take only seconds; only the first one moves the whole library.',
  '也可以先拖几个 PDF 进来，或者用「按标识符添加」按 DOI / arXiv id 建条目——这些不需要先同步。':
    'You can also drag in a few PDFs, or use "Add by identifier" to create entries from a DOI or arXiv id — neither needs a sync first.',
  // Shortcut sheet in Settings.
  '快捷键': 'Keyboard shortcuts',
  '聚焦搜索框': 'Focus the search box',
  '全选当前列表': 'Select all papers in the current list',
  '撤销上一步': 'Undo the last action',
  '复制格式化引文': 'Copy the formatted citation',
  '调整界面字号': 'Change interface font size',
  '在文献间移动': 'Move between papers',
  '跳到列表首尾': 'Jump to the first or last paper',
  '打开选中的文献': 'Open the selected paper',
  '重命名选中的文件夹': 'Rename the selected folder',
  '打开选中行的操作菜单': 'Open the actions menu for the selected row',
  '关闭当前面板或回到列表': 'Close the top panel or return to the list',
  '关闭当前面板或回到列表；在筛选框内清空筛选':
    'Close the top panel or return to the list; in a filter box, clear it first',
  '关闭当前面板或回到列表；在筛选框或搜索框内清空输入':
    'Close the top panel or return to the list; in a filter or search box, clear it first',
  '按 Esc 清空筛选': 'Press Esc to clear this filter',
  '分数越接近 1，越可能是同一篇': 'Closer to 1 means a likelier match',
  '双击一条文献': 'Double-click a paper',
  '打开阅读视图': 'Open the reading view',
  // The library list catching up with a fast typist.
  '正在按新关键词筛选…': 'Filtering by the new search term…',
  '正在筛选…': 'Filtering…',
  // Names of the small asynchronous actions, used when one of them fails or
  // is asked for twice. They are passed to the translator through a variable,
  // so the call-site scan cannot see them; they belong in the dictionary too.
  '「{what}」还在进行中，请等它完成后再试。':
    '"{what}" is still running. Wait for it to finish and try again.',
  '新建文件夹': 'Create folder',
  '重命名文件夹': 'Rename folder',
  '移动文件夹': 'Move folder',
  '加入文件夹': 'Add to folder',
  '移出文件夹': 'Remove from folder',
  '选择 PDF 目录': 'Choose PDF folder',
  '修改全文检索页数': 'Change full-text page budget',
  '检查 PDF 文件名': 'Check PDF file names',
  '重命名本地 PDF': 'Rename local PDFs',
  '全量同步': 'Full resync',
  // The name the one action gate reports when a destructive call is refused
  // or fails. Interface wording, not reader data.
  '彻底删除文献': 'Purge paper',
  '下载更新': 'Download update',
  '安装更新': 'Install update',
  // ---- the details pane: labels, hints, outcomes ----
  '作者（姓, 名，分号分隔）': 'Authors (Last, First; separated by semicolons)',
  '加入时间': 'Date added',
  '未知': 'Unknown',
  '这篇还没有摘要': 'This paper has no abstract yet',
  '（未设）': '(Not set)',
  '卷': 'Volume',
  '期': 'Issue',
  '页码': 'Pages',
  '出版社 / 机构': 'Publisher / Institution',
  '关键词（逗号分隔）': 'Keywords (comma separated)',
  '链接': 'Link',
  '暂无来源链接': 'No source links yet',
  '标签（逗号分隔）': 'Tags (comma separated)',
  'to-read, 综述…': 'to-read, survey…',
  '笔记（只存在本机，不会同步到云端）': 'Notes (stored on this computer only, not synced)',
  '笔记读取失败，未改动原文件': 'Notes could not be read; the file was left unchanged',
  '正在读取本地笔记…': 'Reading local notes…',
  '这篇讲了什么、要不要读、和哪篇相关…': 'What it says, whether to read it, what it relates to…',
  '重新读取笔记': 'Read notes again',
  '笔记未保存，重试': 'Note not saved, retry',
  '标签 / 星标 / 已读都存在云端，跟着账号走': 'Tags, stars and read status live in the cloud and follow your account',
  '文件夹归属（点击切换，会同步到云端）': 'Folders (click to change; synced to the cloud)',
  '点击移出': 'Click to remove',
  '文献编号与本地文件': 'Paper ID and local file',
  '本地 PDF：{path}': 'Local PDF: {path}',
  '在文件管理器里选中这个文件，方便改名或挪走': 'Select this file in the file manager to rename or move it',
  '用系统默认的 PDF 程序打开，例如 Edge 或 Acrobat': 'Open with the default PDF app, e.g. Edge or Acrobat',
  '{n} 项 · 可编辑 {m} 项': '{n} fields · {m} editable',
  '可编辑字段与上方表单一起保存；云端不接受的字段保存后会弹回原值':
    'Editable fields are saved with the form above; fields the cloud rejects spring back',
  '由上方表单、专用控件或云端管理，不在这里编辑': 'Managed by the form above, a dedicated control or the cloud',
  '保存中…': 'Saving…',
  '上一次改动还在保存，稍后再试': 'Still saving the previous change, try again in a moment',
  '上一次文件夹修改还在进行，稍后再试': 'Still changing folders, try again in a moment',
  '保存到云端': 'Save to cloud',
  '无改动': 'No changes',
  '查 Crossref 与 arXiv 补全': 'Fill in from Crossref and arXiv',
  '补全元数据': 'Fill in metadata',
  '用候选元数据补全：{title}': 'Fill in metadata from: {title}',
  '查询失败': 'Look-up failed',
  '写入失败': 'Write failed',
  '保存失败': 'Save failed',
  '已保存到云端': 'Saved to the cloud',
  '已按 {from} 补全': 'Filled in from {from}',
  '没找到可信的匹配，宁缺勿错。': 'No confident match found; rather none than a wrong one.',
  '候选元数据 · 点一条写回云端': 'Suggested metadata · click one to write it to the cloud',
  '收起': 'Fold',
  '移入回收站，可在回收站恢复': 'Move to trash; you can restore it there',
  // ---- folder tree tooltips and accessible names ----
  '{name} · 可以把文献拖到这里': '{name} · drop papers here',
  '重命名': 'Rename',
  '删除文件夹（其中的文献不会被删）': 'Delete folder (the papers in it are kept)',
  '删除这个保存的搜索': 'Delete this saved search',
  // ---- right-click menu, including its counted forms ----
  '按工具条上选的样式': 'Using the style chosen on the toolbar',
  '复制 BibTeX 条目': 'Copy BibTeX entry',
  '复制标题': 'Copy title',
  '复制文件路径': 'Copy file path',
  '复制文献编号': 'Copy paper ID',
  '把这篇文献的编号复制到剪贴板': 'Copy this paper ID to the clipboard',
  '把这篇文献的标题复制到剪贴板': 'Copy this paper title to the clipboard',
  '把这篇文献的摘要复制到剪贴板': 'Copy this paper abstract to the clipboard',
  '把这篇文献的作者复制到剪贴板': 'Copy the authors of this paper to the clipboard',
  '把这条文献信息复制到剪贴板': 'Copy this paper details to the clipboard',
  '把这个 PDF 的完整路径复制到剪贴板': 'Copy the full path of this PDF to the clipboard',
  '这些没有本地 PDF': 'None of these has a local PDF',
  '这些都没有 DOI': 'None of these has a DOI',
  '一次只处理一篇，先只选一条': 'One paper at a time; select just one row first',
  '这篇没有本地 PDF': 'This paper has no local PDF',
  // ---- why a command in the 更多 menu is off ----
  '库里还没有文献，先导入或同步后再来查重。':
    'The library is empty. Import or sync papers before looking for duplicates.',
  '先选一个文件夹或输入搜索词，才能存成虚拟文件夹。':
    'Pick a folder or type a search term before saving a virtual folder.',
  '还没有用过的搜索词，输入框里搜一次就会出现在这里。':
    'No searches used yet. Search once and the term will show up here.',
  '上一次补查被引次数还在进行，等它结束或点停止后再来。':
    'The last citation-count refresh is still running. Wait for it or stop it first.',
  '还没有可以撤销的批量操作。': 'There is no batch operation to undo yet.',
  '上一次撤销还在进行，等它结束再来。':
    'The last undo is still running. Wait for it to finish.',
  '更新正在后台进行，等它结束再来。': 'An update is in progress. Wait for it to finish.',
  '正在恢复另一篇，等它完成就可以继续。':
    'Another paper is being restored. Wait for it to finish to continue.',
  '从这个文件夹里去掉，文献本身保留': 'Remove it from this folder; the paper itself is kept',
  '移出「{name}」': 'Remove from "{name}"',
  '移出「{name}」（{n} 条）': 'Remove {n} from "{name}"',
  // The counted labels are built from a base plus a suffix at the call site,
  // so the call-site scan cannot see them. They belong here explicitly.
  '复制引文（{n} 条）': 'Copy citation ({n})',
  '复制文件路径（{n} 条）': 'Copy file paths ({n})',
  '取消星标（{n} 条）': 'Remove star ({n})',
  '加星标（{n} 条）': 'Add star ({n})',
  '标为已读（{n} 条）': 'Mark as read ({n})',
  '标为未读（{n} 条）': 'Mark as unread ({n})',
  '移入回收站（{n} 条）': 'Move to trash ({n})',
  // ---- named failures reported from early effects and small hooks ----
  '设置未能保存': 'Settings could not be saved',
  '撤销失败': 'Undo failed',
  '改星标失败': 'Could not change the star',
  '同步失败': 'Sync failed',
  '建索引失败': 'Could not build the index',
  '建索引停住了': 'Indexing stopped making progress',
  '上一次索引还在收尾，稍后点「重试」再读一次。':
    'The previous indexing run is still winding down. Press Retry once more in a moment.',
  '参考文献索引状态读取失败': 'Could not read the references index status',
  '索引状态读取失败': 'Could not read the full-text index status',
  '参考文献查询失败': 'References search failed',
  '本地索引查询没能完成，请重试一次；仍然没有答复再重建索引。':
    'The local index lookup did not finish. Retry once, and rebuild the index if it still does not answer.',
  '重试': 'Retry',
  // ---- a full-text status read that never answered ----
  '索引状态还没读到': 'Index status not read yet',
  '再读一次索引状态': 'Read the index status again',
  '重试读取状态': 'Retry reading status',
  '还没读到索引状态，先点「重试读取状态」': 'The index status has not been read; retry reading it first',
  '还没读到索引状态。': 'The index status has not been read yet.',
  '这不影响已经建好的索引，点一下重新读状态就行；如果一直读不到，可以重试一次或稍后再来。':
    'This does not affect an index that is already built. Read the status again; if it still does not answer, retry once or come back later.',
  '打开项目主页失败': 'Could not open the project page',
  '复制列表失败': 'Could not copy the list',
  '复制失败': 'Could not copy',
  // ---- add by identifier: progress, limits and retries ----
  '也可以按 Ctrl/⌘+Enter 查询': 'Ctrl/⌘+Enter also looks them up',
  '在按标识符添加里查询': 'Look up the identifiers in the paste box',
  '粘贴的内容太长了，输入框只收下了前面一部分；分几次粘贴就行。':
    'That paste was too long; the box kept only the first part. Paste it in a few batches.',
  '一次最多查 {n} 条，请分批粘贴': 'Look up at most {n} at a time; paste them in batches',
  '这批查完了，还剩 {n} 条留在输入框里。先添加选中项，再点「查询」继续。':
    'This batch is done; {n} still in the box. Add the selected entries, then press Look up again.',
  '还剩 {n} 条没查': '{n} left to look up',
  '停下，已经查到的结果会留着': 'Stop; results found so far are kept',
  '已停止，查到的结果都留着': 'Stopped; results found so far are kept',
  // ---- returning to setup, and what an update brought ----
  '重新打开接入引导：授权并接入、选一个已有的授权文件，或继续离线使用':
    'Open the setup guide again: authorize and connect, choose an existing authorization file, or stay offline',
  '更新日志 ↗': 'What changed ↗',
  '在默认浏览器里看这次更新改了什么': 'See what this update changed in your browser',
  // ---- structured sync status: syncLine returns a key + vars ----
  '正在读取文件夹…': 'Reading folders…',
  '正在拉取文献…': 'Fetching papers…',
  '已拉取 {n} 条文献…': 'Fetched {n} papers…',
  '正在核对 PDF 挂载…': 'Checking PDF attachments…',
  '正在匹配本地 PDF…': 'Matching local PDFs…',
  '同步完成': 'Sync complete',
  '演示模式': 'Demo mode',
  '增量同步：改动 {changed} 条，回收站对账 {trash} 条，共 {docs} 条文献':
    'Incremental sync: {changed} changed, {trash} trash entries reconciled, {docs} papers in total',
  '同步完成：{docs} 条文献，{folders} 个文件夹，本地 PDF 匹配 {matched}/{total}，回收站对账 {trash} 条':
    'Sync complete: {docs} papers, {folders} folders, local PDFs matched {matched}/{total}, {trash} trash entries reconciled',
  // ---- updater failures answer with one thing to try, never the raw error ----
  '更新失败：账号授权已失效，请重新授权后再试。':
    'Update failed: your authorization expired. Re-authorize and try again.',
  '更新失败：连不上网络，请检查连接后重试。':
    'Update failed: no network connection. Check the connection and try again.',
  '更新失败：文件读写失败，请检查磁盘空间或权限后重试。':
    'Update failed: files could not be written. Check disk space or permissions and try again.',
  '更新失败，请稍后重试。': 'Update failed. Please try again later.',
  '当前版本不支持自动更新': 'This version does not support automatic updates',
  '自动更新只在打包安装后的版本可用，开发模式与演示模式不支持。':
    'Automatic updates are available in installed builds only, not in development or demo mode.',
  // ---- full-text panel: header, empty states and the pager ----
  '前 {budget} 页': 'first {budget} pages',
  '已索引 {indexed} / {total} 篇 · 每篇{budget}':
    'Indexed {indexed} / {total} papers · {budget} per paper',
  '「每篇索引页数」从「{from}」改成了「{to}」：按旧范围读出来的索引对不上新的范围，所以作废了。不是更新弄丢的，是你刚改的——把设置改回去，或者重建一遍。':
    '"Pages indexed per paper" changed from "{from}" to "{to}": the index built for the old range no longer matches, so it was discarded. An update did not lose it — the setting was just changed. Restore the old value or rebuild once.',
  '这次更新改进了索引的存放方式，中途停下半次还能接着建，不用从头再来。旧索引读不了，重建一遍就好。':
    'This update stores the index differently, so a stopped build can resume instead of starting over. The old index cannot be read; rebuild it once.',
  '建索引会读一遍本地 PDF 的正文，几千篇要几分钟——中途可以停，下次会接着读。':
    'Building the index reads the text of every local PDF. Several thousand papers take a few minutes; you can stop partway and resume later.',
  '默认读完整篇 PDF，正文、参考文献和附录都在搜索范围内。':
    'By default every page is read, so the body, references and appendices are all searchable.',
  '当前只取每篇的{budget}：标题、作者、摘要和引言开头，正文后面的部分还读不到。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」。':
    'Only the {budget} of each paper are indexed: title, authors, abstract and the start of the introduction. Later pages are not searchable yet. To search the whole paper, open Settings ▸ Full text and set "Pages indexed per paper" to "All".',
  '读不出正文，不是这些 PDF 的问题。': 'The text could not be read; the PDFs are not the problem.',
  '这个安装缺少读取 PDF 正文所需的组件，每一篇都会以同样的方式失败，和 PDF 文件本身无关。':
    'This installation is missing a component needed to read PDF text. Every paper fails the same way, whatever is in the file.',
  '读取 PDF 正文的组件没能正常启动，每一篇都会以同样的方式失败，和 PDF 文件本身无关。':
    'The component that reads PDF text did not start. Every paper fails the same way, whatever is in the file.',
  '重试建索引': 'Retry building the index',
  '通常是安装缺少读取 PDF 正文所需的组件，这种情况下每一篇都会以同一句话失败，跟文件本身无关。重装或升级到修复后的版本即可。':
    'This usually means the installation is missing a component needed to read PDF text. Every paper then fails with the same message, regardless of the file. Reinstall or upgrade to a fixed version.',
  '下面是最前面几篇失败的原因。如果条条都是「文件不在原处」，是 PDF 目录变了、或者文件被挪走了——去设置里重新指一次目录再同步；如果条条都是「PDF 打不开」或「读超时」，多半是安装本身的问题，重跑一遍通常没用。扫描件没有文本层是正常的，不是故障。':
    'Here are the reasons for the first few papers. If every one says the file is missing, the PDF folder changed or the files were moved: point Settings at the folder again and sync. If every one says the PDF cannot be opened or the read timed out, the installation is at fault and rerunning rarely helps. Scans with no text layer are expected, not a fault.',
  '还有 {n} 篇没有索引，它们不在这次的搜索范围内——找不到的词可能就在其中。':
    '{n} papers are not indexed yet and were left out of this search — the word you cannot find may be in one of them.',
  '索引读的是每篇的全部页，所以「这里没找到」不是因为只读了开头。它仍然':
    'Every page of each paper was indexed, so "not found here" is not because only the opening was read. It still ',
  '不等于': 'does not mean',
  '「库里没有」：没有文本层的扫描件读不出正文，还没建进索引的文献也不在搜索范围内。':
    '"not in your library": scans without a text layer yield no body text, and papers not yet indexed are outside the search.',
  '只索引了每篇的{budget}——也就是标题、摘要和引言开头。所以「这里没找到」':
    'Only the {budget} of each paper were indexed — title, abstract and the start of the introduction. So "not found here" ',
  '「这篇里没有」：正文后面的部分还没读过。要搜整篇，去「设置 ▸ 全文检索」把「每篇索引页数」填「全部」，改完重建一次（共 {total} 篇，需要几分钟）。':
    '"not in this paper": the later pages were never read. To search whole papers, open Settings ▸ Full text, set "Pages indexed per paper" to "All", then rebuild once ({total} papers, a few minutes).',
  '再显示 {n} 篇…': 'Show {n} more papers…',
  // ---- the remaining App tooltips and the splitter fallback ----
  '这些本地都已经有 PDF 了': 'These already have local PDFs',
  '拖动改变文件夹栏宽度，双击复位': 'Drag to resize the folder pane, double-click to reset',
  '拖动改变阅读栏宽度，双击复位': 'Drag to resize the reader pane, double-click to reset',
  '拖动改变宽度，双击复位': 'Drag to resize, double-click to reset',
  '设置下载与重命名 PDF 用的文件名模板': 'Set the name template used to download and rename PDFs',
  '把选中的文献加入文件夹': 'Add the selected papers to a folder',
  '把选中的这些写成 BibTeX / RIS / EndNote XML': 'Write the selection as BibTeX / RIS / EndNote XML',
  '给选中的每一条统一加标签、改类型、设星标或已读':
    'Set tags, type, star or read state for every selected paper',
  '停下。已经下载下来的会留着': 'Stop. Downloads that already landed are kept',
  '关闭这篇文献': 'Close this paper',
  '固定这个标签': 'Keep this tab',
  '批量修改失败': 'Batch edit failed',
  '已经改动的部分可以撤销。': 'Changes already made can be undone.',
  // ---- the duplicate browser: whole sentences, so English keeps its word order ----
  '{n} 组 · 合并会保留最完整的一条，其余移入回收站':
    '{n} groups · merging keeps the most complete entry and moves the rest to Trash',
  '被标为「不是重复」的那些组。列出来，就能改回去。':
    'Groups marked as not duplicates. Show them to change your mind.',
  '不是重复 {n} 组': 'Not duplicates · {n}',
  '同一 DOI': 'Same DOI',
  '同一 arXiv id': 'Same arXiv id',
  '标题相同': 'Same title',
  '{n} 条': '{n} entries',
  '仅标题相同，可能是不同文件（如多份 rebuttal）':
    'Only the titles match; these may be different files, such as several rebuttals',
  '撤销：这一组以后还会报': 'Undo: this group will be reported again',
  '这两条不是同一篇，以后别再报了（可以撤销）':
    'These are different papers; stop reporting them (undoable)',
  '撤销「不是重复」': 'Undo "not duplicates"',
  '不是重复': 'Not duplicates',
  '合并中…': 'Merging…',
  '{title}　点一下打开 PDF': '{title}　Click to open the PDF',
  '{title}　没有本地文件，点一下看详情':
    '{title}　No local file; click to see the details',
  ' · 有PDF': ' · PDF on disk',
  ' · 无PDF': ' · no PDF on disk',
  '保留': 'Keep',
  '设为保留': 'Keep this one',
  '没有发现重复': 'No duplicates found',
  // ---- the reader bar, its find box and its empty states ----
  '回到上次读到的第 {n} 页': 'Back to page {n}, where you left off',
  '库内：{title}': 'In your library: {title}',
  '跳到第 {n} 页': 'Go to page {n}',
  '正在从云端下载…': 'Downloading from the cloud…',
  '已保存到 {path}': 'Saved to {path}',
  '下载失败': 'Download failed',
  '这篇还没有本地 PDF。': 'This paper has no local PDF yet.',
  'Mendeley 云端有这篇的附件，可以直接下载。':
    'Mendeley has an attachment for this paper; you can download it directly.',
  'Mendeley 云端没有这篇的附件，得自己找一份。把 PDF 拖进窗口会新建一条文献，不会挂到当前这条；要给这条补上本地文件，请把它放进设置里的 PDF 目录，文件名按「作者 - 年份 - 标题.pdf」，再在设置里重选一次目录按标题匹配。':
    'Mendeley has no attachment for this paper, so you will need to find one. Dropping a PDF into the window creates a new entry rather than attaching it to this one. To give this entry a local file, put the PDF in the folder chosen in Settings, name it "authors - year - title.pdf", then pick that folder in Settings again to match it by title.',
  '下载中…': 'Downloading…',
  '从云端下载 PDF': 'Download PDF from the cloud',
  '导入授权文件后再下载': 'Import the authorization file, then download',
  'PDF 打开失败。': 'The PDF could not be opened.',
  '正在打开 PDF…': 'Opening PDF…',
  '重试打开': 'Retry opening',
  '第 {n} 页没能显示': 'Page {n} could not be displayed',
  '重试绘制': 'Retry drawing',
  '忽略': 'Dismiss',
  '上一页': 'Previous page',
  '页码输入框': 'Page number',
  '下一页': 'Next page',
  '缩小': 'Zoom out',
  '放大': 'Zoom in',
  '缩小（Ctrl + 滚轮也行）': 'Zoom out (Ctrl + scroll also works)',
  '放大（Ctrl + 滚轮也行）': 'Zoom in (Ctrl + scroll also works)',
  '按住 Ctrl 滚动滚轮即可缩放': 'Hold Ctrl and scroll to zoom',
  '适宽': 'Fit width',
  '整页': 'Fit page',
  '缩放到页宽，跟着窗口一起变': 'Fit the page width; follows the window size',
  '缩放让整页完整可见': 'Fit the whole page on screen',
  '连续': 'Continuous',
  '所有页排成一列连续滚动，而不是一次一页':
    'Show every page in one continuous column instead of one page at a time',
  '目录': 'Contents',
  '显示 PDF 目录': 'Show the PDF contents',
  '这个 PDF 没有目录': 'This PDF has no contents',
  '高亮已开启：在页面上拖选即生成高亮。再点一次关掉，拖选就只是选中文字':
    'Highlighting is on: drag over the page to make a highlight. Press again to turn it off, so dragging only selects text',
  '开启后，在页面上拖选即生成高亮。关闭时拖选只是选中文字，可以直接复制':
    'When on, dragging over the page makes a highlight. When off, dragging just selects text you can copy',
  '拖选即高亮 · 本页 {n} 条': 'Drag to highlight · {n} on this page',
  '拖选即选中文字，可以复制 · 本页 {n} 条标注':
    'Drag to select text you can copy · {n} annotations on this page',
  '标注': 'Annotations',
  '列出本篇全部标注，点一条跳到那一页':
    'List every annotation in this paper; click one to jump to its page',
  '查找': 'Find',
  '在这篇 PDF 里查找文字  (Ctrl+F)': 'Find text in this PDF  (Ctrl+F)',
  '云同步标注': 'Sync annotations',
  '把云端标注取回本篇，并上传还没同步的高亮':
    'Bring this paper’s cloud annotations in and upload highlights that are still local',
  '已高亮': 'Highlighted',
  '撤销这条高亮': 'Undo this highlight',
  '颜色': 'Colour',
  '笔记…': 'Note…',
  '在这篇 PDF 里查找…': 'Find in this PDF…',
  '上一个 (Shift+Enter)': 'Previous (Shift+Enter)',
  '下一个 (Enter / F3)': 'Next (Enter / F3)',
  '上一个匹配': 'Previous match',
  '下一个匹配': 'Next match',
  '查找中…': 'Searching…',
  '第 {at} 个匹配 · 共 {total} 个': 'Match {at} of {total}',
  '第 {at} 个匹配 · 只显示前 {n} 个': 'Match {at} · showing the first {n} matches',
  '一次最多显示 {n} 条，收窄条件能看得更全':
    'Showing up to {n} entries at once; narrow the search to see more',
  '一次最多显示 {n} 条': 'Showing up to {n} entries at once',
  '无匹配': 'No matches',
  '关闭 (Esc)': 'Close (Esc)',
  '关闭查找': 'Close find',
  '这篇还没有标注': 'This paper has no annotations yet',
  '回到页面，拖选文字即可高亮': 'Back to the page; drag over text to highlight',
  '标注没读出来': 'Could not read the highlights',
  '重新读取标注': 'Read highlights again',
  '打开': 'Open',
  // ---- whole-sentence confirmations, batch progress and batch results ----
  '彻底删除「{title}」？': 'Delete "{title}" permanently?',
  '清空回收站里的 {n} 条文献？': 'Delete {n} papers in the trash permanently?',
  '「{title}」会移入回收站，可以在回收站里恢复。':
    '"{title}" will move to Trash, where you can restore it.',
  '删除保存的搜索「{name}」？': 'Delete the saved search "{name}"?',
  '删除视图「{name}」？': 'Delete the view "{name}"?',
  '按新模板要改名 {n} 个本地 PDF': '{n} local PDFs will be renamed to the new template',
  '{sample}\n\n同名的会跳过，不会覆盖。':
    '{sample}\n\nFiles with the same name are skipped; nothing is overwritten.',
  '…还有 {n} 个': '…and {n} more',
  '「{text}」\n\n不可恢复，云端那条也会一并删掉。':
    '"{text}"\n\nThis cannot be undone, and the cloud copy is deleted too.',
  '把 {n} 条文献移入回收站？': 'Move {n} papers to Trash?',
  '{subject}会移入回收站，可以在回收站里恢复。':
    '{subject} will move to Trash, where they can be restored.',
  '选中的 {n} 条': 'the {n} selected entries',
  '删除文件夹「{name}」？': 'Delete the folder "{name}"?',
  '删除文件夹「{name}」及其 {n} 个子文件夹？':
    'Delete the folder "{name}" and its {n} subfolders?',
  '合并这 {n} 条？': 'Merge these {n} entries?',
  '留下的那条是「{title}」，它的空字段会用其余几条补上。\n其余 {others} 条会移入回收站，可以在回收站里恢复。':
    'The entry kept is "{title}"; its empty fields are filled from the others.\nThe other {others} entries move to Trash, where they can be restored.',
  '{what} {done}/{total}…': '{what} {done}/{total}…',
  '{what} {n} 条': '{what}: {n} done',
  '{what} {n} 条，{m} 条失败': '{what}: {n} done, {m} failed',
  '{what}时有 {m} 条没成功（其余 {n} 条已生效）：':
    '{what}: {m} failed ({n} succeeded):',
  '{reason}，这条仍在回收站里。': '{reason}; this entry is still in the trash.',
  '{reason}，这条还留在回收站里。': '{reason}; this entry stays in the trash.',
  '{reason}，这条还在库里。': '{reason}; this entry stays in the library.',
  '{reason}，可到回收站里手动恢复。':
    '{reason}; you can restore it by hand from the trash.',
  '{what}。{detail}': '{what}. {detail}',
  '彻底删除失败': 'Permanent delete failed',
  '彻底删除失败：云端没有确认，这条还留在回收站里。':
    'Permanent delete failed: the cloud did not confirm, so this entry stays in the trash.',
  '恢复失败': 'Restore failed',
  '撤销删除失败': 'Undo delete failed',
  '移入回收站失败': 'Move to Trash failed',
  '移入回收站失败：云端没有确认，这条还在库里。':
    'Move to Trash failed: the cloud did not confirm, so this entry stays in the library.',
  '移入回收站失败：云端没有确认，「{title}」可能还在库里。':
    'Move to Trash failed: the cloud did not confirm, so "{title}" may still be in your library.',
  '修改文件夹归属失败': 'Could not change which folders this paper belongs to',
  '正在更新文件夹…': 'Updating folders…',
  '合并没能完成：「{title}」没有被移入回收站。':
    'The merge did not finish: "{title}" was not moved to Trash.',
  '合并没能完成：「{title}」没有被移入回收站。已改动的部分可以撤销。':
    'The merge did not finish: "{title}" was not moved to Trash. You can undo what changed.',
  '合并没能完成：{reason}已改动的部分可以撤销。':
    'The merge did not finish: {reason} You can undo what changed.',
  '撤销未完成的合并': 'Undo the unfinished merge',
  '批量修改 {n} 条的{what}': 'Batch edit of {what} for {n} entries',
  '把 {n} 条{what}文件夹': '{what} {n} entries to or from a folder',
  '{label} {n} 条': '{label} {n} entries',
  '删除 {n} 条': 'Delete {n} entries',
  '合并 {n} 条': 'Merge {n} entries',
  '导入 {done}/{total}：{name}': 'Import {done}/{total}: {name}',
  '已停止，下载了 {n} 篇': 'Stopped; {n} papers downloaded',
  '已停止，导入了 {n} 篇，剩下的可以重新拖入': 'Stopped; {n} papers imported. Drag the rest in again to continue',
  '正在导入 PDF {done} / {total}…': 'Importing PDFs {done} / {total}…',
  '停下这次导入，已经导入的文献会留着': 'Stop this import; papers already imported are kept',
  '已复制 {n} 条引文': '{n} citations copied',
  '已复制引文：{text}': 'Citation copied: {text}',
  '已复制标题': 'Title copied',
  '已复制 {n} 个标题': '{n} titles copied',
  '已复制 DOI': 'DOI copied',
  '已复制 {n} 个 DOI': '{n} DOIs copied',
  '已复制路径': 'Path copied',
  '已复制 {n} 条路径': '{n} paths copied',
  '已复制 {n} 个文献编号': '{n} document IDs copied',
  '已重命名 {n} 个文件{extra}': 'Renamed {n} files{extra}',
  '已停止，重命名了 {n} 个文件': 'Stopped; {n} files renamed',
  '正在按新模板改名本地 PDF…': 'Renaming local PDFs to the new template…',
  '正在按新模板改名本地 PDF {done} / {total}…': 'Renaming local PDFs to the new template {done} / {total}…',
  '正在检查本地 PDF 文件名…': 'Checking local PDF file names…',
  '正在检查本地 PDF 文件名 {done} / {total}…': 'Checking local PDF file names {done} / {total}…',
  '停下。这次只是检查，不会改动文件': 'Stop. This step only checks names; no files are changed',
  '已停止检查文件名': 'Name check stopped',
  '停下。已经改名的文件会留着': 'Stop. Files already renamed are kept',
  '停止改名失败': 'Could not stop the rename',
  '，跳过 {m} 个': ', skipped {m}',
  '这些文献已经在这个文件夹里': 'These papers are already in this folder',
  '这些文献不在这个文件夹里': 'These papers are not in this folder',
  '正在清空回收站': 'Emptying the trash',
  '正在加入文件夹': 'Adding to folder',
  '正在移出文件夹': 'Removing from folder',
  '正在移入回收站': 'Moving to Trash',
  '正在恢复文献': 'Restoring papers',
  '已恢复 {n} 条': 'Restored {n} papers',
  '已恢复 {n} 条，{m} 条没成功': 'Restored {n} papers, {m} failed',
  '恢复时有 {m} 条没成功（其余 {n} 条已生效）：':
    'Restoring did not work for {m} papers (the other {n} were restored):',
  '正在撤销': 'Undoing',
  '已撤销': 'Undone',
  '把每篇索引页数改成 {pages}？': 'Change the page budget to {pages}?',
  '现有的全文索引会丢掉，要重新建一次才能搜到 PDF 正文。书目、笔记和标注不受影响。':
    'The existing full-text index will be discarded and has to be built again before PDF text can be searched. Bibliography entries, notes and annotations are unaffected.',
  '改页数并重建': 'Change and rebuild',
  '先不改': 'Keep the current value',
  '批量修改': 'Batch edit',
  '已彻底删除': 'Permanently deleted',
  '已下载': 'Downloaded',
  '已修改': 'Edited',
  '已移入回收站': 'Moved to Trash',
  '已加入文件夹': 'Added to folder',
  '已移出文件夹': 'Removed from folder',
  '标为已读': 'Mark as read',
  '标为未读': 'Mark as unread',
  '加入': 'Add',
  '移出': 'Remove',
  '没有匹配的文件夹或保存的搜索': 'No matching folders or saved searches',
  '已导入 {n} 条': 'Imported {n} entries',
  '已导入 {n} 条，失败 {m} 条': 'Imported {n} entries, {m} failed',
  '{total} 条 · 已选 {picked} 条 · 跳过 {skipped} 条重复':
    '{total} entries · {picked} selected · {skipped} duplicates skipped',
  '文献 {id} 的笔记未保存。草稿仍在本窗口，可在该文献的详情中重试。':
    'Notes for paper {id} were not saved. The draft is still in this window; retry from that paper’s details.',
  // ---- annotation sync progress and result ----
  '正在与云端同步…': 'Syncing with the cloud…',
  '上一次同步还在收尾，请稍后再试。':
    'The previous sync is still finishing. Please try again in a moment.',
  '正在与云端同步… 已处理 {done}/{total} 条':
    'Syncing with the cloud… {done} of {total} handled',
  '云端 {n} 条 · 新上传 {pushed} 条': '{n} in the cloud · {pushed} newly uploaded',
  '云端 {n} 条 · 新上传 {pushed} 条 · {failed} 条没传上去':
    '{n} in the cloud · {pushed} newly uploaded · {failed} could not be uploaded and will be retried',
  '云端 {n} 条 · 云端没认出这个文件，本地高亮暂未上传':
    '{n} in the cloud · the cloud does not recognise this file, so local highlights were not uploaded yet',
  // ---- index skip reasons: fixed phrases from the indexer ----
  '读超时': 'Reading timed out',
  '没有文本层（扫描件）': 'No text layer (scanned)',
  'PDF 打不开': 'PDF could not be opened',
  '文件不在原处': 'File is no longer there',
  // ---- export feedback: whole sentences, not string fragments ----
  '导出失败': 'Export failed',
  '导出笔记失败': 'Could not export notes',
  '导出标注失败': 'Could not export highlights',
  '已导出 {n} 条到 {path}': 'Exported {n} entries to {path}',
  '已导出 {n} 条笔记到 {path}': 'Exported {n} notes to {path}',
  '已导出 {n} 条标注到 {path}': 'Exported {n} highlights to {path}',
  '已放到 {dir}：{bits}': 'Saved to {dir}: {bits}',
  '复制 PDF {done}/{total}…': 'Copying PDFs {done}/{total}…',
  '正在写入导出文件…': 'Writing the export files…',
  '停下。已经复制的 PDF 会留着': 'Stop. PDFs already copied are kept',
  '正在停止…': 'Stopping…',
  '已停止，复制了 {n} 份 PDF': 'Stopped; {n} PDFs copied',
  '{n} 篇': '{n} papers',
  '{n} 个文件': '{n} files',
  '{n} 份 PDF': '{n} PDFs',
  '{n} 份失败': '{n} failed',
  '再显示 {n} 组…': 'Show {n} more groups…',
  // ---- the note left in the export folder, written in the interface language ----
  '{n} 篇文献': '{n} papers',
  '{n} 条笔记': '{n} notes',
  '{n} 条标注': '{n} annotations',
  'Mendeley NG 导出 · {when}': 'Mendeley NG export · {when}',
  '这个文件夹里是：{held}。': 'This folder holds {held}.',
  'BibTeX，Zotero / JabRef / LaTeX 都能读': 'BibTeX, readable by Zotero / JabRef / LaTeX',
  'RIS，EndNote / Papers 一类': 'RIS, for EndNote / Papers and the like',
  '写在每一篇上的笔记': 'Notes written on each paper',
  '高亮与批注，按篇分组，带页码和被划的那句话':
    'Highlights and comments, grouped by paper, with page numbers and the marked sentence',
  'PDF 原件，文件名是它在本地原来的名字':
    'Original PDF files, named as they were on this disk',
  '怎么拿回去：在要去的地方 import library.bib（或 .ris / .xml），书目就回来了。':
    'To get it back: import library.bib (or .ris / .xml) where you are going, and the bibliography is back.',
  'PDF 是原文件本身，不需要导入；要重新挂回条目，按文件名在 pdf/ 里找。':
    'The PDFs are the originals and need no importing; to attach them again, find them by name in pdf/.',
  '这次没有复制 PDF——它们是你在设置里选的那个目录里的原文件，本来就在你手上。':
    'No PDFs were copied — the originals are in the folder you chose in Settings and were already yours.',
  '两件没有导入格式的事，先说清楚：': 'Two things no other tool can import, said up front:',
  '笔记和标注没有通用格式，哪个工具都不 import 它们。它们是给你读、粘进稿子、':
    'Notes and highlights have no common format, so no tool imports them. They are here to read, paste into a draft,',
  '或者 grep 的——按篇写好了，翻到哪篇都能对上。':
    'or grep — grouped by paper, so whichever one you open lines up.',
  '这次导出没有改动库里的任何东西，也没有联网。':
    'This export changed nothing in the library and used no network.',
  // ---- open/reveal commands that answer with { ok, error } ----
  '打开链接失败': 'Could not open the link',
  '显示文件失败': 'Could not show the file',
  '打开文件失败': 'Could not open the file',
  '把这一库放到哪个文件夹': 'Where should this library go?',
  'PDF 也复制一份？': 'Copy the PDFs too?',
  '只导出数据': 'Export data only',
  '{n} 个文件，{size}。\n\n复制的是原件，库里那些不受影响。不复制也能走：PDF 本来就在你自己选的目录里，而书目、笔记和标注是只有这里有的东西。':
    '{n} files, {size}.\n\nThese are copies of the originals; the library is untouched. You can leave without them: the PDFs are already in the folder you chose, while the bibliography, notes and highlights exist only here.',
  // ---- sync stage tooltips: the main-process label is never printed ----
  '正在核对云端回收站…': 'Checking the online trash…',
  '正在拉取上次同步以来的改动…': 'Fetching changes since the last sync…',
  '正在拉取全部文献…': 'Fetching the whole library…',
  '正在核对哪些文献带有云端 PDF…': 'Checking which papers have online PDFs…',
  '正在匹配本地 PDF 目录里的文件…': 'Matching files in the local PDF folder…',
  // ---- the last untranslated chrome: import, batch bar, dialogs ----
  '导入中 {done}/{total}…': 'Importing {done}/{total}…',
  '再显示 {n} 条…': 'Show {n} more entries…',
  '稍后安装': 'Install later',
  '删除这条笔记？': 'Delete this note?',
  '不可恢复，云端那条也会一并删掉。':
    'This cannot be undone; the cloud copy is deleted too.',
  '还没设 PDF 目录。下载的 PDF 没有地方放，全文检索也只能读磁盘上的文件——这两件事都还不能用。':
    'No PDF folder is set yet. Downloaded PDFs have nowhere to go, and full-text search can only read files on disk — neither works.',
  '把选中的文献从「{name}」里去掉，文献本身保留':
    'Remove the selected papers from "{name}"; the papers themselves are kept',
  '把选中的 {n} 篇里本地还没有的 PDF 从云端下载下来':
    'Download the PDFs missing locally for {n} of the selected papers from the cloud',
  '选中的这些本地都已经有 PDF 了':
    'All of the selected papers already have a local PDF',
  '正在下载 PDF {done} / {total}…': 'Downloading PDFs {done} / {total}…',
  '启动时按设置自动补齐': 'Filled in automatically at launch, as set in Settings',
  '停下这次下载，并打开控制它的设置': 'Stop this download and open the setting that controls it',
  '停止并去设置': 'Stop and open Settings',
  '{n} 列': '{n} columns',
  // Table cells: interface words, not reader data
  '云端有 PDF，本地还没有': 'PDF in the cloud, not on this computer',
  '无 PDF': 'No PDF',
  '{name} 等': '{name} et al.',
  // Empty-state filter chips, built from whole sentences
  '文件夹「{name}」': 'Folder "{name}"',
  '「{query}」': '"{query}"',
  // Keyboard-reachable chrome
  '复制 Redirect URL': 'Copy the Redirect URL',
  '引文 [{nums}]': 'Citation [{nums}]',
  '引文预览': 'Citation preview',
  '关闭引文预览': 'Close citation preview',
  '文件夹栏宽度': 'Folder pane width',
  '阅读栏宽度': 'Reader pane width',
  '把高亮改成 {color}': 'Change the highlight to {color}',
  '这些组都被标为「不是重复」了。': 'All of these groups were marked as not duplicates.',
  '看看被放下的 {n} 组': 'Show the {n} set-aside groups',
  '保存高亮失败': 'Could not save the highlight',
  // Search result cards and exported Markdown
  '等 {n} 人': 'et al., {n} authors',
  '：': ': ',
  '# 笔记导出': '# Notes export',
  '# 标注导出': '# Highlights export',
  '{n} 条 · {when}': '{n} notes · {when}',
  '{n} 条 · {m} 篇 · {when}': '{n} highlights · {m} papers · {when}',
  '（没有记录到文字）': '(no text was captured)',
  '（已不在库中）': '(no longer in the library)',
  // Reference search states
  '正在查找…': 'Searching…',
  '{label} 列宽': '"{label}" column width',
  // Pane-level recovery and a stray rejected promise
  '这一栏没能显示。': 'This pane could not be shown.',
  '文献库本身没有改动。可以重新打开这一栏；如果反复出现，重启窗口即可。':
    'Your library was not changed. Reopen this pane to try again; if it keeps happening, restart the window.',
  '重新打开这一栏': 'Reopen this pane',
  '重新载入窗口': 'Reload the window',
  // Compact recovery card for the toolbar, status strip and dialog row
  '这一行没能显示。': 'This strip could not be shown.',
  '文献库本身没有改动。可以重试这一行；如果反复出现，重新载入窗口即可。':
    'Your library was not changed. Retry this strip; if it keeps happening, reload the window.',
  '有个操作没能完成，文献库没有改动。可以再试一次；如果反复出现，重启窗口即可。':
    'An action could not finish and your library was not changed. Try again; if it keeps happening, restart the window.',
  // Candidate sources, types and scores are labels for a person, not enums.
  'Mendeley 目录': 'Mendeley catalogue',
  'Crossref DOI': 'Crossref DOI',
  'Crossref 标题': 'Crossref title',
  'arXiv': 'arXiv',
  '其他来源': 'Other source',
  '匹配度 {n}': 'Match {n}',
  '已导入': 'Imported',
  // Long imports and reads that never answer
  '停下，还没开始导入的条目会留着': 'Stop; entries not started yet stay in the list',
  '停止导入并关闭': 'Stop the import and close',
  '已停止，导入了 {n} 条，其余还在列表里':
    'Stopped after importing {n}; the rest are still in the list',
  '正在读取索引状态…': 'Reading the index status…',
  '索引状态没读出来。': 'The index status could not be read.',
  '文献和索引都没有改动，点上面的「重试」再读一次即可。':
    'No paper or index was changed. Press Retry above to read it again.',
  '读取需要一点时间，长时间没有结果会给出重试按钮。':
    'This can take a moment; if it takes too long a retry button will appear.',
  '正文检索失败': 'Full-text search failed',
  '这次正文检索没能完成。': 'This full-text search did not finish.',
  '文献和索引都没有改动，点「重试」再查一次即可。':
    'No paper or index was changed. Press Retry to search again.',
  // Empty library and quick actions
  '没有 PDF 也能先建阅读清单：贴一个 DOI 或 arXiv id 就行。':
    'No PDF needed: paste one DOI or arXiv id to start a reading list.',
  '复制 DOI': 'Copy DOI',
  '打开原文 ↗': 'Open the source ↗',
  '复制 DOI 失败': 'Copy DOI failed',
  '复制文件路径失败': 'Copy file path failed',
  '复制文献编号失败': 'Copy paper ID failed',
  '打开原文失败': 'Open the source failed',
  '这篇没有 DOI': 'This paper has no DOI',
  // Shortcut help: the list now matches the handlers in both contexts
  '聚焦搜索框；阅读时在 PDF 里查找': 'Focus the search box; find in the PDF while reading',
  '把选中的文献移入回收站': 'Move the selected papers to the trash',
  '阅读时跳到下一个 / 上一个匹配': 'While reading, jump to the next / previous match',
  '阅读时在查找匹配间前后移动': 'While reading, move between find matches',
  '阅读时翻页': 'Turn the page while reading',
  'DOI': 'DOI',
  '授权等待超时，请再试一次。': 'The sign-in window timed out. Please try again.',
  '给「{name}」改名': 'Rename "{name}"',
  '导入「{title}」': 'Import "{title}"',
  '再显示 {n} 个文件夹…': 'Show {n} more folders…',
  '再显示 {n} 个保存的搜索…': 'Show {n} more saved searches…',
  // A stoppable reference-index run and a retryable identifier lookup
  '停下这次索引，已经读过的会留着': 'Stop this build; references already read are kept',
  '已停止，读过的都留着；下次建索引会接着读。':
    'Stopped. Everything read so far is kept, and the next build continues from there.',
  '继续建索引': 'Continue building',
  '停止索引失败': 'Could not stop the build',
  '重试这一条': 'Retry this one',
  '重试中…': 'Retrying…',
  '只重新查这一个标识符，其它结果和勾选都会保留':
    'Look up only this identifier again; other results and selections are kept',
  '改动还没生效，按 Enter 或点别处应用': 'Not applied yet — press Enter or click away',
  // A picker that selected more than one dialog can carry gets a count and a
  // next action, not a silent truncation.
  '一次最多选 {n} 个文件，另外 {m} 个还没导入，请分批再选一次。':
    'A single selection can hold {n} files. {m} were left out; pick them in another, smaller batch.',
  '一次拖入的文件加起来太大，已跳过 {n} 个：{names}。请分批再拖一次。':
    'These files add up to more than one import can carry. Skipped {n}: {names}. Drag them in smaller batches.',
  '文件夹与保存的搜索': 'Folders and saved searches',
  // Bounded IPC payloads answer with a sentence and a next step instead of
  // quietly writing a prefix of somebody's library.
  '一次最多规划 {n} 份 PDF，另外 {m} 份没能算进来，请分几次导出。':
    'Only {n} PDFs can be planned at once. {m} were left out; export them in several smaller batches.',
  'PDF 文件名模板太长，请缩短后重试':
    'The PDF file name template is too long. Shorten it and try again.',
  '导出内容太大，请缩小导出范围后重试。':
    'This export is too large to write in one file. Choose a smaller selection and try again.',
  '参考文献索引状态暂时读不到': 'References index status is unavailable',
  // An identifier pane that has not been queried yet says what to do next
  // and offers one press back to the paste box, instead of showing blank space.
  '还没有查询结果。把 DOI、arXiv id 或标题粘贴到上面，再点「查询」。':
    'No results yet. Paste a DOI, arXiv id or title above, then press "Search".',
  '回到输入框': 'Back to the input box',
  // A row of 全部字段 with an edit in flight says so in its tooltip and
  // carries a small marker, so 保存到云端 is not the only hint that the
  // value on screen differs from the saved record.
  '此字段有未保存的改动': 'This field has unsaved changes',
  // The renderer half of the IPC input ceilings.
  '搜索词': 'Search term',
  '筛选词': 'Filter term',
  '文件夹名': 'Folder name',
  '这段内容': 'This text',
  '已达上限': 'At the limit',
  '{what}最多 {n} 个字符，超出的部分已省略':
    '{what} is limited to {n} characters; the rest was left out',
  '高亮保存失败': 'Could not save the highlight',
  '导入 PDF 失败': 'Could not import the PDFs',
  '行操作菜单': 'Row actions',
  // Hidden application menu: Alt reveals it, and its labels follow the
  // interface language like the panes do. Roles and accelerators stay put.
  '编辑': 'Edit',
  '窗口': 'Window',
  '退出': 'Quit',
  '服务': 'Services',
  '隐藏': 'Hide',
  '隐藏其他': 'Hide Others',
  '显示全部': 'Show All',
  '重做': 'Redo',
  '剪切': 'Cut',
  '粘贴': 'Paste',
  '全选': 'Select All',
  '重新加载': 'Reload',
  '强制重新加载': 'Force Reload',
  '开发者工具': 'Developer Tools',
  '全屏': 'Full Screen',
  '前置全部窗口': 'Bring All to Front',
  // The import preview's bulk selection tells a touch and screen-reader user
  // why 全选 does not tick every visible row.
  '全选不会勾选已判为重复的条目':
    'Select All does not tick entries already judged duplicates',
  // One press surface for values that were visible but could not be taken:
  // source addresses, BibTeX keys, identifiers, paths and settings values.
  '复制来源链接': 'Copy the source link',
  '把这个来源链接的完整地址复制到剪贴板':
    'Copy the full address of this source link to the clipboard',
  '复制引用键': 'Copy the citation key',
  '把引用键复制到剪贴板': 'Copy the citation key to the clipboard',
  '复制 arXiv 编号': 'Copy the arXiv ID',
  '把这个 arXiv 编号复制到剪贴板': 'Copy this arXiv ID to the clipboard',
  '把这个标识符或标题复制到剪贴板': 'Copy this identifier or title to the clipboard',
  '复制 PDF 目录': 'Copy the PDF folder',
  '把当前 PDF 目录的完整路径复制到剪贴板':
    'Copy the full path of the current PDF folder',
  '复制命名模板': 'Copy the naming template',
  '把当前命名模板复制到剪贴板': 'Copy the current naming template',
  '复制版本号': 'Copy the version number',
  '把版本号复制到剪贴板': 'Copy the version number to the clipboard',
  // One bounded full-library pass over the citation-count sources whose
  // local slots have not answered yet.
  '刷新被引次数': 'Refresh cited-by counts',
  '刷新中…': 'Refreshing…',
  '按 DOI 补查三种来源的被引次数；已查过的来源不会重复请求':
    'Look up the three cited-by sources by DOI; sources already answered are not asked again',
  '正在补查被引次数 {done} / {total}…':
    'Refreshing cited-by counts {done} / {total}…',
  '正在补查被引次数…': 'Refreshing cited-by counts…',
  '停下。已经记录的数字会保留': 'Stop. Counts already recorded stay',
  '记录了 {n} 个来源的被引次数': 'Recorded cited-by counts from {n} sources',
  '已停止，记录了 {n} 个来源的被引次数':
    'Stopped after recording cited-by counts from {n} sources',
  '补查了 {done} 篇，{failed} 篇没查到':
    'Looked up {done} papers; {failed} could not be looked up',
  '刷新被引次数失败': 'Could not refresh cited-by counts',
  // Legal document types the editing dropdown cannot set, read from a
  // cloud record and named on the trash detail line and the badge.
  '法规': 'Statute',
  '判例': 'Court case',
  '法案': 'Bill',
  '听证记录': 'Hearing',
  '其他类型': 'Other type',
  // A disabled opener says why, not what it would do if it were enabled.
  '库里还没有文献，先导入或同步后再导出。':
    'There are no papers yet. Import or sync before exporting.',
  '先选中一条文献，才能复制它的引文。':
    'Select a paper first to copy its citation.',
  // New entries go above this line; a test checks every key is still in the UI.
}

export function makeTranslator(language: Language): Translator {
  return (text, vars) =>
    interpolate(language === 'en' ? (EN[text] ?? text) : text, vars)
}

/** For pure rules that need one translated string without a React context. */
export function translate(
  language: Language,
  text: string,
  vars?: Record<string, string | number>
): string {
  return makeTranslator(language)(text, vars)
}

export function translatedKeys(): string[] {
  return Object.keys(EN)
}

export { DEFAULT_LANGUAGE }
