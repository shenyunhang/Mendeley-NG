import { Menu, app } from 'electron'

/**
 * The menu bar is hidden (autoHideMenuBar) but not removed: Electron's role
 * accelerators -- copy, paste, select all, reload, dev tools -- live on the
 * application menu, so `setApplicationMenu(null)` would quietly take them
 * away from every text box in the reader.  Labels are Chinese rather than
 * Electron's English defaults because Alt can still reveal the bar.
 *
 * macOS draws this in the global menu bar and expects an application menu
 * first: without it there is no About, no Services and no Cmd+H, and the
 * first visible item would be a second '文件' menu. The other three groups
 * stay the same on all three platforms.
 */
export function installAppMenu() {
  const template: Electron.MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') {
    template.push({
      label: app.getName(),
      submenu: [
        { role: 'about', label: '关于' },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    })
  } else {
    template.push({
      label: '文件',
      submenu: [{ role: 'quit', label: '退出' }]
    })
  }
  template.push(
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'close', label: '关闭' },
        ...(process.platform === 'darwin'
          ? [{ role: 'front' as const, label: '前置全部窗口' }]
          : [])
      ]
    }
  )
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
