import { safeStorage } from 'electron'
import fs from 'node:fs'
import { initPaths } from './paths'
import { GUIDANCE_LEVELS, type ConfigSaveInput, type GuidanceLevel, type PublicConfig } from '../shared/types'

interface StoredConfig {
  version: number
  baseUrl: string
  model: string
  timeoutSec: number
  guidanceLevel: GuidanceLevel
  temperature: number
  maxHistoryMessages: number
}

const DEFAULT_CONFIG: StoredConfig = {
  version: 1,
  baseUrl: '',
  model: '',
  timeoutSec: 120,
  guidanceLevel: 'step',
  temperature: 0.7,
  maxHistoryMessages: 20
}

function readStoredConfig(): StoredConfig {
  const { configFile } = initPaths()
  try {
    if (!fs.existsSync(configFile)) return { ...DEFAULT_CONFIG }
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Partial<StoredConfig>
    const timeoutSec =
      typeof parsed.timeoutSec === 'number' && Number.isFinite(parsed.timeoutSec)
        ? Math.min(600, Math.max(10, Math.round(parsed.timeoutSec)))
        : DEFAULT_CONFIG.timeoutSec
    const guidanceLevel =
      typeof parsed.guidanceLevel === 'string' && (GUIDANCE_LEVELS as readonly string[]).includes(parsed.guidanceLevel)
        ? (parsed.guidanceLevel as GuidanceLevel)
        : DEFAULT_CONFIG.guidanceLevel
    const temperature =
      typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
        ? Math.round(Math.min(2, Math.max(0, parsed.temperature)) * 100) / 100
        : DEFAULT_CONFIG.temperature
    const maxHistoryMessages =
      typeof parsed.maxHistoryMessages === 'number' && Number.isFinite(parsed.maxHistoryMessages)
        ? Math.min(100, Math.max(4, Math.round(parsed.maxHistoryMessages)))
        : DEFAULT_CONFIG.maxHistoryMessages
    return {
      version: 1,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      timeoutSec,
      guidanceLevel,
      temperature,
      maxHistoryMessages
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function writeStoredConfig(config: StoredConfig): void {
  const { configFile } = initPaths()
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8')
}

/**
 * API Key 使用 Electron safeStorage（Windows 下为 DPAPI）加密后写入 secret.dat。
 * 若系统不支持加密，则退化为 base64 保存并在 README 中说明。
 */
export function readApiKey(): string | null {
  const { secretFile } = initPaths()
  try {
    if (!fs.existsSync(secretFile)) return null
    const raw = fs.readFileSync(secretFile)
    const head = raw.subarray(0, 4).toString('ascii')
    const body = raw.subarray(4).toString('ascii')
    if (head === 'enc:') {
      if (!safeStorage.isEncryptionAvailable()) return null
      return safeStorage.decryptString(Buffer.from(body, 'base64'))
    }
    if (head === 'raw:') {
      return Buffer.from(body, 'base64').toString('utf8')
    }
    return null
  } catch {
    return null
  }
}

function writeApiKey(apiKey: string): void {
  const { secretFile } = initPaths()
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(apiKey)
    fs.writeFileSync(secretFile, Buffer.concat([Buffer.from('enc:'), Buffer.from(encrypted.toString('base64'))]))
  } else {
    const raw = Buffer.from(apiKey, 'utf8').toString('base64')
    fs.writeFileSync(secretFile, Buffer.concat([Buffer.from('raw:'), Buffer.from(raw)]))
  }
}

export function getPublicConfig(): PublicConfig {
  const stored = readStoredConfig()
  const hasApiKey = Boolean(readApiKey())
  return {
    baseUrl: stored.baseUrl,
    model: stored.model,
    hasApiKey,
    configured: Boolean(stored.baseUrl && stored.model && hasApiKey),
    timeoutSec: stored.timeoutSec,
    guidanceLevel: stored.guidanceLevel,
    temperature: stored.temperature,
    maxHistoryMessages: stored.maxHistoryMessages
  }
}

export function saveConfig(input: ConfigSaveInput): PublicConfig {
  const baseUrl = (input.baseUrl ?? '').trim()
  const model = (input.model ?? '').trim()

  if (!baseUrl) throw new Error('请填写 API 地址')
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('API 地址需要以 http:// 或 https:// 开头')
  if (!model) throw new Error('请填写模型名称')

  const current = readStoredConfig()

  let timeoutSec = current.timeoutSec
  if (input.timeoutSec !== undefined) {
    const parsedTimeout = Number(input.timeoutSec)
    if (!Number.isFinite(parsedTimeout)) throw new Error('超时时间必须是数字')
    timeoutSec = Math.min(600, Math.max(10, Math.round(parsedTimeout)))
  }

  let guidanceLevel = current.guidanceLevel
  if (input.guidanceLevel !== undefined) {
    if (!(GUIDANCE_LEVELS as readonly string[]).includes(input.guidanceLevel)) {
      throw new Error('无效的引导强度')
    }
    guidanceLevel = input.guidanceLevel
  }

  let temperature = current.temperature
  if (input.temperature !== undefined) {
    const parsedTemperature = Number(input.temperature)
    if (!Number.isFinite(parsedTemperature)) throw new Error('温度必须是数字')
    temperature = Math.round(Math.min(2, Math.max(0, parsedTemperature)) * 100) / 100
  }

  let maxHistoryMessages = current.maxHistoryMessages
  if (input.maxHistoryMessages !== undefined) {
    const parsedHistory = Number(input.maxHistoryMessages)
    if (!Number.isFinite(parsedHistory)) throw new Error('历史消息条数必须是数字')
    maxHistoryMessages = Math.min(100, Math.max(4, Math.round(parsedHistory)))
  }

  const apiKey = (input.apiKey ?? '').trim()
  if (apiKey) writeApiKey(apiKey)

  writeStoredConfig({ version: 1, baseUrl, model, timeoutSec, guidanceLevel, temperature, maxHistoryMessages })
  return getPublicConfig()
}
