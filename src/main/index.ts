import { app, BrowserWindow, Menu, protocol } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { initPaths } from './paths'
import { openDatabase, closeDatabase } from './db'
import { registerIpc } from './ipc'
import { mimeTypeFor, resolveMediaFile, resolveStaticFile } from './protocol'
import { logError, logInfo } from './log'

process.on('uncaughtException', (error) => {
  logError('uncaughtException', error)
})
process.on('unhandledRejection', (reason) => {
  logError('unhandledRejection', reason)
})

const APP_SCHEME = 'wb-app'
const MEDIA_SCHEME = 'wb-media'
const PAGE_SCHEME = 'wb-page'

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true
    }
  },
  {
    scheme: MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  },
  {
    scheme: PAGE_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  }
])

let mainWindow: BrowserWindow | null = null

function rendererRoot(): string {
  // 开发模式下这个目录不用于加载页面（走 Vite dev server），保留给生产构建使用
  return path.join(__dirname, '../renderer')
}

function registerProtocols(): void {
  // 生产环境通过 wb-app:// 提供打包后的界面，避免 file:// 下 Vite 模块脚本被 CORS 拦截
  protocol.handle(APP_SCHEME, (request) => {
    try {
      const url = new URL(request.url)
      const filePath = resolveStaticFile(rendererRoot(), url.pathname)
      if (!filePath) return new Response('Not Found', { status: 404 })
      return new Response(fs.readFileSync(filePath), {
        status: 200,
        headers: {
          'Content-Type': mimeTypeFor(filePath),
          'Cache-Control': 'no-cache'
        }
      })
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })

  protocol.handle(MEDIA_SCHEME, (request) => {
    try {
      const url = new URL(request.url)
      const filePath = resolveMediaFile(initPaths().imagesDir, url.pathname)
      if (!filePath) return new Response('Not Found', { status: 404 })
      return new Response(fs.readFileSync(filePath), {
        status: 200,
        headers: {
          'Content-Type': mimeTypeFor(filePath),
          'Cache-Control': 'no-store'
        }
      })
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })

  // 整页原始照片（data/pages/）只读提供，供蒸馏台预览与前端裁剪
  protocol.handle(PAGE_SCHEME, (request) => {
    try {
      const url = new URL(request.url)
      const filePath = resolveMediaFile(initPaths().pagesDir, url.pathname)
      if (!filePath) return new Response('Not Found', { status: 404 })
      return new Response(fs.readFileSync(filePath), {
        status: 200,
        headers: {
          'Content-Type': mimeTypeFor(filePath),
          'Cache-Control': 'no-store'
        }
      })
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1080,
    minHeight: 680,
    title: '学习工作台',
    backgroundColor: '#f4f6f9',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        mainWindow?.webContents.toggleDevTools()
      }
    })
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadURL(`${APP_SCHEME}://local/index.html`)
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    const paths = initPaths()
    openDatabase(paths.dbFile)
    logInfo('应用启动', { version: app.getVersion(), packaged: app.isPackaged, baseDir: paths.baseDir })
    registerProtocols()
    registerIpc()
    createMainWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    closeDatabase()
  })
}
