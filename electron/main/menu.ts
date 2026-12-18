import { Menu, app } from 'electron'
import { translate } from '../../src/lib/i18n'
import { DEFAULT_LANGUAGE, type Language } from '../../shared/types'

/**
 * The menu bar is hidden (autoHideMenuBar) but not removed: Electron's role
 * accelerators -- copy, paste, select all, reload, dev tools -- live on the
 * application menu, so `setApplicationMenu(null)` would quietly take them
 * away from every text box in the reader. Alt can still reveal the bar, so
 * its labels follow the interface language like every other visible word:
 * Chinese stays byte-for-byte identical, English goes through the same
 * dictionary as the panes. A language write rebuilds the bar with the roles
 * and accelerators untouched (see `config:set`).
 *
 * macOS draws this in the global menu bar and expects an application menu
 * first: without it there is no About, no Services and no Cmd+H, and the
 * first visible item would be a second '文件' menu. The other three groups
 * stay the same on all three platforms.
 */
export function installAppMenu(language: Language = DEFAULT_LANGUAGE) {
  const label = (text: string) => translate(language, text)
  const template: Electron.MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') {
    template.push({
      label: app.getName(),
      submenu: [
        { role: 'about', label: label('关于') },
        { type: 'separator' },
        { role: 'services', label: label('服务') },
        { type: 'separator' },
        { role: 'hide', label: label('隐藏') },
        { role: 'hideOthers', label: label('隐藏其他') },
        { role: 'unhide', label: label('显示全部') },
        { type: 'separator' },
        { role: 'quit', label: label('退出') }
      ]
    })
  } else {
    template.push({
      label: label('文件'),
      submenu: [{ role: 'quit', label: label('退出') }]
    })
  }
  template.push(
    {
      label: label('编辑'),
      submenu: [
        { role: 'undo', label: label('撤销') },
        { role: 'redo', label: label('重做') },
        { type: 'separator' },
        { role: 'cut', label: label('剪切') },
        { role: 'copy', label: label('复制') },
        { role: 'paste', label: label('粘贴') },
        { role: 'selectAll', label: label('全选') }
      ]
    },
    {
      label: label('视图'),
      submenu: [
        { role: 'reload', label: label('重新加载') },
        { role: 'forceReload', label: label('强制重新加载') },
        { role: 'toggleDevTools', label: label('开发者工具') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: label('全屏') }
      ]
    },
    {
      label: label('窗口'),
      submenu: [
        { role: 'minimize', label: label('最小化') },
        { role: 'close', label: label('关闭') },
        ...(process.platform === 'darwin'
          ? [{ role: 'front' as const, label: label('前置全部窗口') }]
          : [])
      ]
    }
  )
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
