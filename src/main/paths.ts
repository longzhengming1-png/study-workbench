import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export interface AppPaths {
  /** 运行数据根目录（data/ 的父目录） */
  baseDir: string
  dataDir: string
  imagesDir: string
  pagesDir: string
  exportsDir: string
  dbFile: string
  configFile: string
  secretFile: string
}

let cached: AppPaths | null = null

/**
 * 数据位置约定：
 * - 绿色便携版：PORTABLE_EXECUTABLE_DIR（exe 同级）
 * - 安装版：app.getPath('userData')
 * - 开发模式：项目根目录
 */
export function isPortableRuntime(): boolean {
  return Boolean(process.env.PORTABLE_EXECUTABLE_DIR)
}

export function initPaths(): AppPaths {
  if (cached) return cached

  let baseDir: string
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    baseDir = process.env.PORTABLE_EXECUTABLE_DIR
  } else if (app.isPackaged) {
    baseDir = app.getPath('userData')
  } else {
    baseDir = app.getAppPath()
  }

  const dataDir = path.join(baseDir, 'data')
  const imagesDir = path.join(dataDir, 'images')
  const pagesDir = path.join(dataDir, 'pages')
  const exportsDir = path.join(dataDir, 'exports')
  fs.mkdirSync(imagesDir, { recursive: true })
  fs.mkdirSync(pagesDir, { recursive: true })
  fs.mkdirSync(exportsDir, { recursive: true })

  cached = {
    baseDir,
    dataDir,
    imagesDir,
    pagesDir,
    exportsDir,
    dbFile: path.join(dataDir, 'app.db'),
    configFile: path.join(baseDir, 'config.json'),
    secretFile: path.join(baseDir, 'secret.dat')
  }
  return cached
}

/** 把数据库里的相对路径（images/xxx.png）解析为磁盘绝对路径 */
export function resolveDataFile(relativePath: string): string {
  const paths = initPaths()
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return path.join(paths.dataDir, normalized)
}
