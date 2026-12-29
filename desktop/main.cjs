const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} = require('electron')
const { appendFileSync, existsSync, mkdirSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const {
  ensureRuntime,
  readJsonSafe,
  writeJsonSafe,
  resetRuntimeToBaseline,
  checkHealth,
  hasPendingUpdate,
  hasRollbackTarget,
  resolvePort,
  startSupervisor,
  requestShutdown,
  waitForExit,
  runNodeScript,
} = require('./runtime.cjs')

const devRoot = resolve(__dirname, '..')
const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
}

let mainWindow = null
let tray = null
let runtimeInfo = null
let serverPort = null
let serverChild = null
let ownsServer = false
let isQuitting = false
let isBooting = false
let lastBootState = { message: '正在启动本地工作台…' }

function resolveIconPath() {
  const candidates = [
    join(__dirname, 'assets', 'OpenLife.ico'),
    join(devRoot, 'OpenLife.ico'),
  ]
  return candidates.find((p) => existsSync(p)) || ''
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function sendBootState(payload) {
  lastBootState = payload
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:boot-state', payload)
  }
}

function notifyUser(title, body, onClick) {
  if (!Notification.isSupported()) return
  const iconPath = resolveIconPath()
  const notice = new Notification({
    title,
    body,
    icon: iconPath || undefined,
  })
  if (onClick) notice.on('click', onClick)
  notice.show()
}

function saveWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !runtimeInfo?.windowStatePath) return
  const bounds = mainWindow.getNormalBounds()
  writeJsonSafe(runtimeInfo.windowStatePath, {
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    maximized: mainWindow.isMaximized(),
  })
}

function setupApplicationMenu() {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'OpenLife',
          submenu: [
            { role: 'about', label: '关于 OpenLife' },
            { type: 'separator' },
            { role: 'hide', label: '隐藏 OpenLife' },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '全部显示' },
            { type: 'separator' },
            {
              label: '退出 OpenLife',
              accelerator: 'Command+Q',
              click: () => void quitGracefully(),
            },
          ],
        },
        {
          label: '编辑',
          submenu: [
            { role: 'undo', label: '撤销' },
            { role: 'redo', label: '重做' },
            { type: 'separator' },
            { role: 'cut', label: '剪切' },
            { role: 'copy', label: '复制' },
            { role: 'paste', label: '粘贴' },
            { role: 'selectAll', label: '全选' },
          ],
        },
        {
          label: '视图',
          submenu: [
            { role: 'reload', label: '刷新' },
            { role: 'toggleDevTools', label: '开发者工具' },
            { type: 'separator' },
            { role: 'resetZoom', label: '实际大小' },
            { role: 'zoomIn', label: '放大' },
            { role: 'zoomOut', label: '缩小' },
          ],
        },
      ]),
    )
  } else {
    Menu.setApplicationMenu(null)
  }
}

function createWindow() {
  const saved = runtimeInfo?.windowStatePath ? readJsonSafe(runtimeInfo.windowStatePath, null) : null
  const iconPath = resolveIconPath()

  mainWindow = new BrowserWindow({
    width: saved?.width && saved.width >= 900 ? saved.width : 1280,
    height: saved?.height && saved.height >= 620 ? saved.height : 840,
    x: typeof saved?.x === 'number' ? saved.x : undefined,
    y: typeof saved?.y === 'number' ? saved.y : undefined,
    minWidth: 900,
    minHeight: 620,
    title: 'OpenLife',
    icon: iconPath || undefined,
    backgroundColor: '#f7f6f2',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  if (saved?.maximized) mainWindow.maximize()

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL()
    const isLocalOpenLife = serverPort && url.startsWith(`http://127.0.0.1:${serverPort}`)
    if (isLocalOpenLife && ['clipboard-read', 'clipboard-sanitized-write'].includes(permission)) {
      return callback(true)
    }
    return callback(false)
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isLocal = serverPort && url.startsWith(`http://127.0.0.1:${serverPort}`)
    const isSplash = url.startsWith('file://')
    if (!isLocal && !isSplash && /^https?:\/\//i.test(url)) {
      event.preventDefault()
      shell.openExternal(url)
    }
  })

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow.webContents.toggleDevTools()
      event.preventDefault()
    } else if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      mainWindow.webContents.reload()
      event.preventDefault()
    }
  })

  let saveTimer = null
  const scheduleSave = () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveWindowBounds, 300)
  }
  mainWindow.on('resize', scheduleSave)
  mainWindow.on('move', scheduleSave)

  mainWindow.on('close', (event) => {
    saveWindowBounds()
    if (isQuitting) return
    event.preventDefault()
    mainWindow.hide()

    if (runtimeInfo?.prefsPath) {
      const prefs = readJsonSafe(runtimeInfo.prefsPath, {})
      if (!prefs.trayHintShown) {
        writeJsonSafe(runtimeInfo.prefsPath, { ...prefs, trayHintShown: true })
        notifyUser(
          'OpenLife 已转入后台运行',
          '定时任务与助手主动跟进将继续工作。点击右下角托盘图标可随时恢复窗口。',
          showMainWindow,
        )
      }
    }
  })

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL().startsWith('file://')) {
      mainWindow.webContents.send('desktop:boot-state', lastBootState)
    }
  })

  mainWindow.loadFile(join(__dirname, 'loading.html'))
}

function updateTrayMenu() {
  if (!tray) return
  const loginEnabled = app.isPackaged ? app.getLoginItemSettings().openAtLogin : false
  const statusLabel = serverPort
    ? ownsServer
      ? `运行中 · 127.0.0.1:${serverPort}`
      : `已连接现有服务 · 127.0.0.1:${serverPort}`
    : isBooting
      ? '正在启动…'
      : '未连接'

  const menu = Menu.buildFromTemplate([
    { label: '打开 OpenLife', click: showMainWindow },
    { label: statusLabel, enabled: false },
    {
      label: '刷新界面',
      enabled: Boolean(serverPort),
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(`http://127.0.0.1:${serverPort}`)
          showMainWindow()
        }
      },
    },
    { type: 'separator' },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: loginEnabled,
      enabled: app.isPackaged,
      click: (item) => {
        if (!app.isPackaged) return
        app.setLoginItemSettings({ openAtLogin: item.checked })
        updateTrayMenu()
      },
    },
    {
      label: '打开数据目录',
      click: () => runtimeInfo && shell.openPath(runtimeInfo.dataDir),
    },
    {
      label: '查看运行日志',
      click: () => runtimeInfo && shell.openPath(runtimeInfo.logPath),
    },
    { type: 'separator' },
    {
      label: '撤销上次源码修改（回滚稳定版）',
      click: () => void handleUndoSource(),
    },
    {
      label: '重置程序到出厂基线（保留数据）',
      enabled: app.isPackaged,
      click: () => void handleResetRuntime(),
    },
    { type: 'separator' },
    {
      label: '退出 OpenLife',
      click: () => void quitGracefully(),
    },
  ])
  tray.setContextMenu(menu)
}

function createTray() {
  const iconPath = resolveIconPath()
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  tray = new Tray(icon)
  tray.setToolTip('OpenLife 个人工作台')
  tray.on('click', showMainWindow)
  tray.on('double-click', showMainWindow)
  updateTrayMenu()
}

async function bootBackend({ forceEnsure = false, restore = false } = {}) {
  if (isBooting) return false
  isBooting = true
  updateTrayMenu()
  try {
    if (!runtimeInfo || forceEnsure) {
      sendBootState({ message: '正在准备运行环境…' })
      runtimeInfo = ensureRuntime({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        devRoot,
      })
    }

    sendBootState({ message: restore ? '正在恢复上一个稳定版本…' : '正在检测本机服务…' })
    const resolved = await resolvePort(runtimeInfo.dataDir)
    serverPort = resolved.port

    if (resolved.existing && !restore) {
      ownsServer = false
      serverChild = null
    } else {
      if (resolved.existing && restore) {
        await stopOwnedServer(false)
      }
      ownsServer = true
      sendBootState({
        message: restore ? '正在启动已恢复的稳定版本…' : '正在启动 OpenLife 本地服务…',
      })
      const started = await startSupervisor({
        nodeExec: runtimeInfo.nodeExec,
        runtimeDir: runtimeInfo.runtimeDir,
        dataDir: runtimeInfo.dataDir,
        port: serverPort,
        logPath: runtimeInfo.logPath,
        restore,
        onNotify: (payload) => {
          notifyUser(payload.title || 'OpenLife', payload.body || '有新的动态或事项。', showMainWindow)
        },
        onExit: ({ stderr }) => {
          serverChild = null
          ownsServer = false
          serverPort = null
          if (isQuitting) return
          updateTrayMenu()
          if (mainWindow && !mainWindow.isDestroyed()) {
            const detail = stderr?.trim() || '后台服务意外停止，请重试启动或查看运行日志。'
            mainWindow.loadFile(join(__dirname, 'loading.html')).then(() => {
              sendBootState({
                message: 'OpenLife 本地服务已停止运行',
                error: detail,
                canRollback: hasRollbackTarget(runtimeInfo),
                canReset: app.isPackaged,
              })
              showMainWindow()
            })
          }
        },
      })
      serverChild = started.child
    }

    updateTrayMenu()
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${serverPort}`)
    }
    return true
  } catch (error) {
    serverPort = null
    ownsServer = false
    updateTrayMenu()
    if (runtimeInfo?.logPath) {
      try {
        mkdirSync(dirname(runtimeInfo.logPath), { recursive: true })
        appendFileSync(
          runtimeInfo.logPath,
          `\n[${new Date().toISOString()}] Desktop boot error: ${error.stack || error.message || String(error)}\n`,
        )
      } catch {}
    }
    sendBootState({
      message: restore ? '未能恢复到上一个稳定版本' : '未能启动 OpenLife 本地工作台',
      error: error.message || String(error),
      canRollback: hasRollbackTarget(runtimeInfo),
      canReset: app.isPackaged,
    })
    return false
  } finally {
    isBooting = false
    updateTrayMenu()
  }
}

async function stopOwnedServer(interactive = false) {
  if (!ownsServer || !serverChild || serverChild.exitCode !== null) return true
  try {
    const res = await requestShutdown(serverPort)
    if (res.stopping) {
      const exited = await waitForExit(serverChild, 10000)
      if (exited) return true
    } else if (res.busy && interactive) {
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: 'OpenLife 仍有任务正在运行',
        message: res.error || '当前仍有助手任务在执行中。',
        detail: '建议取消退出，让任务在托盘后台完成；也可以强制立即退出。',
        buttons: ['保持运行', '强制退出'],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice.response === 0) return false
    }
  } catch {}

  try {
    serverChild.kill()
  } catch {}
  await waitForExit(serverChild, 3000)
  return true
}

async function quitGracefully() {
  if (isQuitting) return
  const stopped = await stopOwnedServer(true)
  if (!stopped) return
  isQuitting = true
  saveWindowBounds()
  tray?.destroy()
  app.quit()
}

async function handleUndoSource() {
  if (!runtimeInfo) return
  const liveHealth = serverPort ? await checkHealth(serverPort, 1200) : null
  if (!liveHealth && !hasRollbackTarget(runtimeInfo)) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '暂无可恢复的版本',
      message: '当前没有可回滚的历史稳定版本。',
      detail: app.isPackaged
        ? '如果程序文件异常，可以选择「重置程序到出厂基线（保留数据）」。'
        : '你可以先重试启动，或查看运行日志排查原因。',
      buttons: ['知道了'],
    })
    return
  }

  const confirm = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: '恢复上一个稳定版本',
    message: '确定要恢复到上一个已通过检查的稳定版本吗？',
    detail: '只会恢复程序代码，你的所有卡片、记录、目标和个人数据都会完整保留。',
    buttons: ['取消', '确认恢复'],
    defaultId: 0,
    cancelId: 0,
  })
  if (confirm.response !== 1) return

  try {
    if (liveHealth) {
      const res = await runNodeScript({
        nodeExec: runtimeInfo.nodeExec,
        runtimeDir: runtimeInfo.runtimeDir,
        script: 'launcher.mjs',
        args: ['--undo'],
        dataDir: runtimeInfo.dataDir,
        port: serverPort,
      })
      notifyUser('OpenLife 版本已恢复', res.out || '已恢复到上一个稳定版本。', showMainWindow)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(`http://127.0.0.1:${serverPort}`)
        showMainWindow()
      }
      return
    }

    // Offline / crash-page recovery: never spawn an unmanaged detached supervisor via launcher.mjs.
    // Let bootBackend() start and own supervisor.mjs (with OPENLIFE_DESKTOP=1 and piped stdout).
    await stopOwnedServer(false)
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.getURL().startsWith('file://')) {
      await mainWindow.loadFile(join(__dirname, 'loading.html'))
    }
    sendBootState({ message: '正在恢复上一个稳定版本并重新启动…' })
    const useRestoreFlag = !hasPendingUpdate(runtimeInfo.dataDir)
    const ok = await bootBackend({ restore: useRestoreFlag })
    if (ok) {
      notifyUser('OpenLife 版本已恢复', '已恢复到上一个稳定版本。', showMainWindow)
      showMainWindow()
    }
  } catch (error) {
    dialog.showErrorBox('恢复失败', error.message || String(error))
  }
}

async function handleResetRuntime() {
  if (!runtimeInfo || !app.isPackaged) return
  const confirm = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '重置程序到出厂基线',
    message: '确定要将 OpenLife 程序文件重置为当前安装包的初始版本吗？',
    detail: '所有个人数据（数据库、助手、卡片、日程、目标）都会保留，但助手此前对源码与后端模块的修改会被清除。',
    buttons: ['取消', '重置并重启'],
    defaultId: 0,
    cancelId: 0,
  })
  if (confirm.response !== 1) return

  try {
    const stopped = await stopOwnedServer(true)
    if (!stopped) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadFile(join(__dirname, 'loading.html'))
    }
    sendBootState({ message: '正在重置程序到初始版本…' })
    resetRuntimeToBaseline(runtimeInfo)
    const ok = await bootBackend()
    if (ok) {
      notifyUser('OpenLife 已重置', '程序已恢复到安装包基线版本，个人数据已保留。', showMainWindow)
    }
  } catch (error) {
    dialog.showErrorBox('重置失败', error.message || String(error))
  }
}

if (gotLock) {
  ipcMain.handle('desktop:status', () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    port: serverPort,
    ownsServer,
    dataDir: runtimeInfo?.dataDir || '',
  }))
  ipcMain.handle('desktop:retry', () => bootBackend({ forceEnsure: !runtimeInfo }))
  ipcMain.handle('desktop:open-logs', () => runtimeInfo && shell.openPath(runtimeInfo.logPath))
  ipcMain.handle('desktop:open-data', () => runtimeInfo && shell.openPath(runtimeInfo.dataDir))
  ipcMain.handle('desktop:undo', () => handleUndoSource())
  ipcMain.handle('desktop:reset-runtime', () => handleResetRuntime())

  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('activate', () => {
    showMainWindow()
  })

  app.on('before-quit', () => {
    isQuitting = true
  })

  app.on('will-quit', () => {
    if (ownsServer && serverChild && serverChild.exitCode === null) {
      try {
        serverChild.kill()
      } catch {}
    }
  })

  app.whenReady().then(async () => {
    if (!gotLock || isQuitting) return
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.openlife.desktop')
    }
    setupApplicationMenu()
    try {
      runtimeInfo = ensureRuntime({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        devRoot,
      })
    } catch {}
    createWindow()
    createTray()
    await bootBackend()
  })
}
