import fs from 'node:fs'
import path from 'node:path'
import { initPaths } from './paths'

const MAX_LOG_BYTES = 2 * 1024 * 1024

function writeLine(level: 'INFO' | 'WARN' | 'ERROR', message: string, detail?: unknown): void {
  try {
    const { dataDir } = initPaths()
    const logDir = path.join(dataDir, 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logFile = path.join(logDir, 'app.log')
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > MAX_LOG_BYTES) {
        fs.renameSync(logFile, path.join(logDir, 'app.old.log'))
      }
    } catch {
      // 轮转失败时直接追加
    }
    let suffix = ''
    if (detail !== undefined) {
      if (detail instanceof Error) suffix = ` | ${detail.name}: ${detail.message}`
      else if (typeof detail === 'string') suffix = ` | ${detail}`
      else {
        try {
          suffix = ` | ${JSON.stringify(detail)}`
        } catch {
          suffix = ''
        }
      }
    }
    fs.appendFileSync(logFile, `${new Date().toISOString()} [${level}] ${message}${suffix}\n`, 'utf8')
  } catch {
    // 日志失败不影响主流程
  }
}

export function logInfo(message: string, detail?: unknown): void {
  writeLine('INFO', message, detail)
}

export function logWarn(message: string, detail?: unknown): void {
  writeLine('WARN', message, detail)
}

export function logError(message: string, detail?: unknown): void {
  writeLine('ERROR', message, detail)
}
