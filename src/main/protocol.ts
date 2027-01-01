import fs from 'node:fs'
import path from 'node:path'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8'
}

export function mimeTypeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * 在一个根目录内解析静态文件请求，禁止路径穿越。
 * 传入的 urlPath 可以是 "/assets/index.js" 或 "assets/index.js"。
 */
export function resolveStaticFile(rootDir: string, urlPath: string): string | null {
  let relative: string
  try {
    relative = decodeURIComponent(urlPath).replace(/^\/+/, '')
  } catch {
    return null
  }
  if (!relative || relative.endsWith('/')) relative = `${relative}index.html`
  const root = path.resolve(rootDir)
  const target = path.resolve(root, relative)
  if (target !== root && !target.startsWith(root + path.sep)) return null
  try {
    if (!fs.statSync(target).isFile()) return null
  } catch {
    return null
  }
  return target
}

/**
 * 把 URL 解析为同目录下的文件名，只取 basename，用于 wb-media:// 只读图片服务。
 */
export function resolveMediaFile(imagesDir: string, urlPath: string): string | null {
  let requested: string
  try {
    requested = decodeURIComponent(urlPath).replace(/^\/+/, '')
  } catch {
    return null
  }
  const safeName = path.basename(requested)
  if (!safeName || safeName === '.' || safeName === '..') return null
  const target = path.resolve(imagesDir, safeName)
  if (!target.startsWith(path.resolve(imagesDir) + path.sep)) return null
  try {
    if (!fs.statSync(target).isFile()) return null
  } catch {
    return null
  }
  return target
}
