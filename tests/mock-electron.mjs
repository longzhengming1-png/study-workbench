/**
 * 主进程集成测试用的 electron 模块替身。
 * 通过 tests/main.test.mjs 里的 module.registerHooks 把 'electron' 映射到本文件。
 */
export const state = {
  handlers: new Map(),
  openDialogResult: { canceled: true, filePaths: [] },
  saveDialogResult: { canceled: true, filePath: '' },
  messageBoxResult: { response: 0, checkboxChecked: false },
  openedUrls: [],
  openedPaths: []
}

export const app = {
  isPackaged: false,
  getVersion: () => '1.0.1',
  getPath: () => process.env.MOCK_USER_DATA || '',
  getAppPath: () => process.cwd()
}

export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
  decryptString: (buffer) => {
    const text = buffer.toString('utf8')
    if (!text.startsWith('enc:')) throw new Error('mock decrypt failed')
    return text.slice(4)
  }
}

export class BrowserWindow {
  static fromWebContents() {
    return null
  }
}

export const dialog = {
  showOpenDialog: async () => state.openDialogResult,
  showSaveDialog: async () => state.saveDialogResult,
  showMessageBox: async () => state.messageBoxResult
}

export const ipcMain = {
  handle: (channel, handler) => {
    state.handlers.set(channel, handler)
  }
}

export const protocol = {
  registerSchemesAsPrivileged: () => {},
  handle: () => {}
}

export const Menu = {
  setApplicationMenu: () => {}
}

export const net = {}

export const shell = {
  openExternal: async (url) => {
    state.openedUrls.push(url)
  },
  openPath: async (path) => {
    state.openedPaths.push(path)
    return ''
  }
}
