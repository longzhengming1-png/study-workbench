import {
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
  type SaveDialogOptions
} from 'electron'
import AdmZip from 'adm-zip'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getPublicConfig, readApiKey, saveConfig } from './config'
import {
  appendChatExchange,
  checkpointDatabase,
  closeDatabase,
  createKnowledgeCard,
  createKnowledgeNode,
  createSubject,
  deleteErrorCard as dbDeleteErrorCard,
  deleteKnowledgeCard,
  deleteKnowledgeNode,
  deleteSubject,
  getCurrentQuestionId,
  getJudgments,
  getQuestion,
  getQuestionImagePath,
  getQuestionSourcePath,
  insertQuestion,
  listChatMessages,
  listErrorCards,
  listKnowledgeCards,
  listKnowledgeNodes,
  listMarkedKnowledgeCards,
  listQuestions,
  listSubjects,
  moveKnowledgeNode,
  openDatabase,
  renameKnowledgeNode,
  renameSubject,
  reviewKnowledgeCard,
  saveError,
  saveJudgment,
  setCurrentQuestionId,
  setQuestionOrganization,
  updateKnowledgeCard,
  updateQuestionImage
} from './db'
import { initPaths, resolveDataFile } from './paths'
import { generateKnowledgeCards, streamChat, testConnection } from './ai'
import { logError, logInfo, logWarn } from './log'
import { registerDistillIpc } from './distill'
import { APP_VERSION } from '../shared/version'
import {
  GUIDANCE_LEVELS,
  IPC,
  type BackupExportResult,
  type BackupImportResult,
  type ChatMessage,
  type ChatSendPayload,
  type ConfigSaveInput,
  type CreateQuestionInput,
  type ErrorSaveInput,
  type GuidanceLevel,
  type ImagePickResult,
  type KnowledgeCardInput,
  type KnowledgeCardUpdate,
  type KnowledgeSnapshot,
  type QuestionDetail,
  type QuestionPublic,
  type SaveJudgmentInput,
  type SetQuestionOrganizationInput,
  type StudyExportResult,
  type TestConnectionInput,
  type TestConnectionResult,
  type UpdateQuestionImageInput
} from '../shared/types'

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const TEST_TIMEOUT_MS = 20_000

interface ActiveRequest {
  controller: AbortController
  stopRequested: boolean
  timedOut: boolean
}

const activeRequests = new Map<string, ActiveRequest>()

function mimeFromExtension(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.png':
    default:
      return 'image/png'
  }
}

function extFromMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/png':
    default:
      return '.png'
  }
}

function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl)
  if (!match) throw new Error('无效的图片数据')
  const mime = match[1]
  if (!/^image\/(png|jpeg|jpg|webp)$/i.test(mime)) throw new Error('仅支持 PNG / JPG / WebP 图片')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.length === 0) throw new Error('图片数据为空')
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('图片超过 20MB 上限')
  return { mime, buffer }
}

function saveImageDataUrl(dataUrl: string): string {
  const { mime, buffer } = parseDataUrl(dataUrl)
  const paths = initPaths()
  const filename = `${Date.now()}-${crypto.randomUUID()}${extFromMime(mime)}`
  fs.writeFileSync(path.join(paths.imagesDir, filename), buffer)
  return `images/${filename}`
}

function readImageAsDataUrl(relativePath: string): string {
  const filePath = resolveDataFile(relativePath)
  const buffer = fs.readFileSync(filePath)
  const mime = mimeFromExtension(filePath)
  return `data:${mime};base64,${buffer.toString('base64')}`
}

function validateChatMessages(messages: ChatMessage[]): ChatMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('消息不能为空')
  const cleaned = messages.map((message) => ({
    role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
    content: String(message.content ?? '')
  }))
  const last = cleaned[cleaned.length - 1]
  if (last.role !== 'user' || !last.content.trim()) throw new Error('最后一条消息必须是用户的提问')
  return cleaned
}

function normalizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

function normalizeGuidanceLevel(value: unknown, fallback: GuidanceLevel): GuidanceLevel {
  return typeof value === 'string' && (GUIDANCE_LEVELS as readonly string[]).includes(value)
    ? (value as GuidanceLevel)
    : fallback
}

function windowForEvent(event: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

async function showOpenDialogFor(
  event: IpcMainInvokeEvent,
  options: OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const window = windowForEvent(event)
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options)
}

async function showSaveDialogFor(
  event: IpcMainInvokeEvent,
  options: SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const window = windowForEvent(event)
  return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options)
}

async function showMessageBoxFor(
  event: IpcMainInvokeEvent,
  options: Electron.MessageBoxOptions
): Promise<Electron.MessageBoxReturnValue> {
  const window = windowForEvent(event)
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
}

function timestampForFile(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function collectDataEntries(
  root: string,
  zipRoot: string,
  relativePrefix = ''
): Array<{ absPath: string; zipPath: string }> {
  const result: Array<{ absPath: string; zipPath: string }> = []
  if (!fs.existsSync(root)) return result
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const absPath = path.join(root, entry.name)
    const rel = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      result.push(...collectDataEntries(absPath, zipRoot, rel))
    } else if (entry.isFile()) {
      result.push({ absPath, zipPath: `${zipRoot}/${rel}` })
    }
  }
  return result
}

function safeZipTarget(rootDir: string, prefix: string, entryName: string): string | null {
  if (!entryName.startsWith(prefix)) return null
  const rel = entryName.slice(prefix.length)
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null
  const target = path.resolve(rootDir, rel)
  if (!target.startsWith(path.resolve(rootDir) + path.sep)) return null
  return target
}

export function registerIpc(): void {
  ipcMain.handle(IPC.getConfig, () => getPublicConfig())

  ipcMain.handle(IPC.saveConfig, (_event: IpcMainInvokeEvent, input: ConfigSaveInput) => {
    const saved = saveConfig(input)
    logInfo('保存配置', { baseUrl: saved.baseUrl, model: saved.model, timeoutSec: saved.timeoutSec, guidanceLevel: saved.guidanceLevel })
    return saved
  })

  ipcMain.handle(
    IPC.testConfig,
    async (_event, input: TestConnectionInput): Promise<TestConnectionResult> => {
      try {
        const baseUrl = (input?.baseUrl ?? '').trim()
        const model = (input?.model ?? '').trim()
        if (!baseUrl) throw new Error('请填写 API 地址')
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error('API 地址需要以 http:// 或 https:// 开头')
        if (!model) throw new Error('请填写模型名称')
        const apiKey = (input?.apiKey ?? '').trim() || readApiKey()
        if (!apiKey) throw new Error('请填写 API Key')

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS)
        try {
          const latencyMs = await testConnection({ baseUrl, apiKey, model, signal: controller.signal })
          logInfo('连接测试成功', { baseUrl, model, latencyMs })
          return { ok: true, message: `连接成功（${latencyMs} ms）`, latencyMs }
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        const message = normalizeErrorMessage(error)
        logWarn('连接测试失败', message)
        return { ok: false, message }
      }
    }
  )

  ipcMain.handle(IPC.pickImage, async (event): Promise<ImagePickResult | null> => {
    const result = await showOpenDialogFor(event, {
      title: '选择题目图片',
      properties: ['openFile'],
      filters: [{ name: '题目图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const filePath = result.filePaths[0]
    const stat = fs.statSync(filePath)
    if (stat.size > MAX_IMAGE_BYTES) throw new Error('图片超过 20MB 上限，请压缩后再试')
    const buffer = fs.readFileSync(filePath)
    const mime = mimeFromExtension(filePath)
    return {
      name: path.basename(filePath),
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`
    }
  })

  ipcMain.handle(IPC.createQuestion, (_event, input: CreateQuestionInput): QuestionPublic => {
    const relativeImagePath = saveImageDataUrl(input?.dataUrl ?? '')
    let sourceRelativePath: string | null = null
    if (input?.sourceDataUrl) {
      try {
        sourceRelativePath = saveImageDataUrl(input.sourceDataUrl)
      } catch {
        sourceRelativePath = null
      }
    }
    const question = insertQuestion(relativeImagePath, sourceRelativePath)
    logInfo('创建题目', { id: question.id, hasSourceImage: question.hasSourceImage })
    return question
  })

  ipcMain.handle(
    IPC.updateQuestionImage,
    (_event, input: UpdateQuestionImageInput): QuestionPublic => {
      if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
      if (!getQuestionImagePath(input.questionId)) throw new Error('题目不存在')
      const relativeImagePath = saveImageDataUrl(input.dataUrl ?? '')
      let sourceRelativePath: string | null = null
      if (input.sourceDataUrl) {
        try {
          sourceRelativePath = saveImageDataUrl(input.sourceDataUrl)
        } catch {
          sourceRelativePath = null
        }
      }
      const question = updateQuestionImage(input.questionId, relativeImagePath, sourceRelativePath)
      logInfo('更新题目图片', { id: question.id, hasSourceImage: question.hasSourceImage })
      return question
    }
  )

  ipcMain.handle(IPC.listQuestions, () => listQuestions())

  ipcMain.handle(IPC.getQuestionDetail, (_event, questionId: number): QuestionDetail => {
    if (!Number.isInteger(questionId)) throw new Error('题目不存在')
    const question = getQuestion(questionId)
    if (!question) throw new Error('题目不存在或已被删除')
    return {
      question,
      judgments: getJudgments(questionId),
      messages: listChatMessages(questionId)
    }
  })

  ipcMain.handle(IPC.getSourceImage, (_event, questionId: number): ImagePickResult | null => {
    if (!Number.isInteger(questionId)) return null
    const sourcePath = getQuestionSourcePath(questionId)
    if (!sourcePath) return null
    try {
      return {
        name: path.basename(sourcePath),
        dataUrl: readImageAsDataUrl(sourcePath)
      }
    } catch {
      return null
    }
  })

  ipcMain.handle(IPC.getCurrentQuestionId, () => getCurrentQuestionId())

  ipcMain.handle(IPC.setCurrentQuestionId, (_event, questionId: number | null) => {
    if (questionId === null) {
      setCurrentQuestionId(null)
      return
    }
    if (!Number.isInteger(questionId)) throw new Error('无效的题目编号')
    if (!getQuestion(questionId)) throw new Error('题目不存在')
    setCurrentQuestionId(questionId)
  })

  ipcMain.handle(IPC.saveJudgment, (_event, input: SaveJudgmentInput) => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    if (!['A', 'B', 'C', 'D'].includes(input.optionLabel)) throw new Error('无效的选项')
    if (!['correct', 'wrong', 'unknown'].includes(input.judgment)) throw new Error('无效的判断状态')
    return saveJudgment(input)
  })

  ipcMain.handle(IPC.saveError, (_event, input: ErrorSaveInput) => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    if (!['A', 'B', 'C', 'D'].includes(input.optionLabel)) throw new Error('无效的选项')
    return saveError(input)
  })

  ipcMain.handle(IPC.deleteErrorCard, (_event, cardId: number) => {
    if (!Number.isInteger(cardId)) return false
    const deleted = dbDeleteErrorCard(cardId)
    if (deleted) logInfo('删除错因卡片', { cardId })
    return deleted
  })

  ipcMain.handle(IPC.listErrorCards, () => listErrorCards())

  ipcMain.handle(IPC.openExternal, async (_event, url: string) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      throw new Error('只能打开 http/https 链接')
    }
    await shell.openExternal(url)
  })

  ipcMain.handle(IPC.openDataDir, async () => {
    const error = await shell.openPath(initPaths().dataDir)
    if (error) throw new Error(error)
  })

  ipcMain.handle(IPC.exportBackup, async (event): Promise<BackupExportResult | null> => {
    const result = await showSaveDialogFor(event, {
      title: '导出备份',
      defaultPath: `StudyWorkbench-backup-${timestampForFile()}.zip`,
      filters: [{ name: 'ZIP 备份', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePath) return null
    const targetPath = result.filePath.toLowerCase().endsWith('.zip') ? result.filePath : `${result.filePath}.zip`

    try {
      checkpointDatabase()
      const paths = initPaths()
      const zip = new AdmZip()
      zip.addFile(
        'manifest.json',
        Buffer.from(
          JSON.stringify(
            { app: '学习工作台', version: APP_VERSION, createdAt: new Date().toISOString() },
            null,
            2
          ),
          'utf8'
        )
      )
      if (fs.existsSync(paths.dbFile)) {
        zip.addLocalFile(paths.dbFile, 'data', 'app.db')
      }
      if (fs.existsSync(paths.configFile)) {
        zip.addLocalFile(paths.configFile, '', 'config.json')
      }
      for (const entry of collectDataEntries(paths.imagesDir, 'data/images')) {
        zip.addLocalFile(entry.absPath, path.posix.dirname(entry.zipPath), path.posix.basename(entry.zipPath))
      }
      // 蒸馏台整页原图（data/pages/**）一并备份
      for (const entry of collectDataEntries(paths.pagesDir, 'data/pages')) {
        zip.addLocalFile(entry.absPath, path.posix.dirname(entry.zipPath), path.posix.basename(entry.zipPath))
      }
      zip.writeZip(targetPath)
      const size = fs.statSync(targetPath).size
      logInfo('导出备份', { path: targetPath, size })
      return { path: targetPath, size }
    } catch (error) {
      logError('导出备份失败', error)
      throw new Error(`导出备份失败：${normalizeErrorMessage(error)}`)
    }
  })

  ipcMain.handle(IPC.importBackup, async (event): Promise<BackupImportResult> => {
    const picked = await showOpenDialogFor(event, {
      title: '导入备份',
      properties: ['openFile'],
      filters: [{ name: 'ZIP 备份', extensions: ['zip'] }]
    })
    if (picked.canceled || picked.filePaths.length === 0) {
      return { restored: false, message: '已取消' }
    }

    let zip: AdmZip
    try {
      zip = new AdmZip(picked.filePaths[0])
    } catch (error) {
      throw new Error(`无法读取备份文件：${normalizeErrorMessage(error)}`)
    }

    const entries = zip.getEntries().filter((entry) => !entry.isDirectory)
    const normalizedEntries = entries.map((entry) => ({
      entry,
      name: path.posix.normalize(entry.entryName.replace(/\\/g, '/').replace(/^\.?\//, ''))
    }))
    const dbEntry = normalizedEntries.find((item) => item.name === 'data/app.db' || item.name === 'app.db')
    if (!dbEntry) throw new Error('备份文件无效：缺少数据库 app.db')
    for (const item of normalizedEntries) {
      if (item.name.startsWith('/') || item.name.split('/').includes('..')) {
        throw new Error('备份文件包含非法路径，已拒绝导入')
      }
    }

    const confirm = await showMessageBoxFor(event, {
      type: 'warning',
      title: '导入备份',
      message: '导入备份会覆盖当前的题目、判断、错因卡片、对话记录、知识库以及蒸馏资料与整页原图',
      detail: 'API Key 不会被覆盖；建议先导出当前数据作为备份。确认继续吗？',
      buttons: ['取消', '导入并覆盖'],
      defaultId: 0,
      cancelId: 0
    })
    if (confirm.response !== 1) {
      return { restored: false, message: '已取消导入' }
    }

    const paths = initPaths()
    try {
      closeDatabase()
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.rmSync(`${paths.dbFile}${suffix}`, { force: true })
        } catch {
          // ignore
        }
      }
      fs.rmSync(paths.imagesDir, { recursive: true, force: true })
      fs.mkdirSync(paths.imagesDir, { recursive: true })
      fs.rmSync(paths.pagesDir, { recursive: true, force: true })
      fs.mkdirSync(paths.pagesDir, { recursive: true })

      fs.writeFileSync(paths.dbFile, dbEntry.entry.getData())
      for (const item of normalizedEntries) {
        if (item === dbEntry) continue
        if (item.name === 'config.json') {
          const text = item.entry.getData().toString('utf8')
          try {
            JSON.parse(text)
            fs.writeFileSync(paths.configFile, text, 'utf8')
          } catch {
            // 忽略损坏的 config.json
          }
          continue
        }
        const imageTarget = safeZipTarget(paths.imagesDir, 'data/images/', item.name)
        if (imageTarget) {
          fs.mkdirSync(path.dirname(imageTarget), { recursive: true })
          fs.writeFileSync(imageTarget, item.entry.getData())
          continue
        }
        const pageTarget = safeZipTarget(paths.pagesDir, 'data/pages/', item.name)
        if (pageTarget) {
          fs.mkdirSync(path.dirname(pageTarget), { recursive: true })
          fs.writeFileSync(pageTarget, item.entry.getData())
        }
      }

      openDatabase(paths.dbFile)
      logInfo('导入备份成功', { source: picked.filePaths[0] })
      return { restored: true, message: '备份已导入，数据已恢复' }
    } catch (error) {
      logError('导入备份失败', error)
      try {
        openDatabase(paths.dbFile)
      } catch {
        // ignore
      }
      throw new Error(`导入备份失败：${normalizeErrorMessage(error)}`)
    }
  })

  ipcMain.handle(IPC.exportStudyMarkdown, (): StudyExportResult => {
    const paths = initPaths()
    const folder = path.join(paths.exportsDir, `学习总结-${timestampForFile()}`)
    fs.mkdirSync(folder, { recursive: true })
    const cards = listKnowledgeCards()
    const errors = listErrorCards()
    const subjects = listSubjects()
    const nodes = listKnowledgeNodes()
    const questions = listQuestions()
    const nodeMap = new Map(nodes.map((node) => [node.id, node]))
    const subjectMap = new Map(subjects.map((subject) => [subject.id, subject]))
    const nodePath = (nodeId: number | null): string => {
      if (nodeId == null) return '未归类'
      const parts: string[] = []
      let current = nodeMap.get(nodeId)
      let guard = 0
      while (current && guard < 30) {
        parts.unshift(current.title)
        current = current.parentId != null ? nodeMap.get(current.parentId) : undefined
        guard += 1
      }
      const node = nodeMap.get(nodeId)
      const subject = node ? subjectMap.get(node.subjectId) : undefined
      return `${subject ? `${subject.name} / ` : ''}${parts.join(' / ') || '未归类'}`
    }
    const lines: string[] = []
    lines.push('# 学习工作台 · 知识库与错题导出')
    lines.push('')
    lines.push(`- 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
    lines.push(`- 统计：知识卡 ${cards.length} 张 · 错因卡 ${errors.length} 张 · 题目 ${questions.length} 道 · 学科 ${subjects.length} 个`)
    lines.push('')
    lines.push('## 知识树与知识卡')
    lines.push('')
    const grouped = new Map<string, typeof cards>()
    for (const card of cards) {
      const key = nodePath(card.nodeId)
      const list = grouped.get(key) ?? []
      list.push(card)
      grouped.set(key, list)
    }
    if (grouped.size === 0) lines.push('（暂无知识卡）')
    for (const [key, groupCards] of grouped) {
      lines.push(`### ${key}`)
      lines.push('')
      for (const card of groupCards) {
        lines.push(`#### ${card.isMarked ? '★ ' : ''}${card.title}`)
        lines.push('')
        lines.push(
          `- 来源题：${card.sourceQuestionId != null ? `#${card.sourceQuestionId}` : '无'} ｜ 重点：${card.isMarked ? '是' : '否'} ｜ 复习 ${card.reviewCount} 次${
            card.nextReviewAt ? ` ｜ 下次复习 ${card.nextReviewAt.slice(0, 10)}` : ' ｜ 尚未复习'
          }`
        )
        lines.push('')
        lines.push(card.content)
        lines.push('')
      }
    }
    lines.push('## 错因卡片')
    lines.push('')
    if (errors.length === 0) lines.push('（暂无错因记录）')
    for (const card of errors) {
      lines.push(`### 题目 #${card.questionId} · 选项 ${card.optionLabel} · ${card.judgment === 'wrong' ? '判断错误' : card.judgment === 'unknown' ? '不懂' : '判断正确'}`)
      lines.push('')
      lines.push(`- 错因标签：${card.tags.length ? card.tags.join('、') : '（无）'}`)
      lines.push(`- 备注：${card.note || '（无）'}`)
      lines.push(`- 更新时间：${card.updatedAt ?? card.createdAt}`)
      lines.push('')
    }
    const filePath = path.join(folder, '知识库与错题.md')
    fs.writeFileSync(filePath, lines.join('\n'), 'utf8')
    logInfo('导出知识库 Markdown', { path: filePath, cards: cards.length, errors: errors.length })
    return { path: filePath, folder, cardCount: cards.length, errorCount: errors.length, questionCount: questions.length }
  })

  // ===== 知识库：学科、知识树、知识卡、复习 =====

  ipcMain.handle(IPC.getKnowledgeSnapshot, (): KnowledgeSnapshot => ({
    subjects: listSubjects(),
    nodes: listKnowledgeNodes(),
    cards: listKnowledgeCards(),
    questions: listQuestions()
  }))

  ipcMain.handle(IPC.createSubject, (_event, name: string) => {
    const subject = createSubject(String(name ?? ''))
    logInfo('创建学科', { id: subject.id, name: subject.name })
    return subject
  })

  ipcMain.handle(IPC.renameSubject, (_event, payload: { id: number; name: string }) => {
    if (!payload || !Number.isInteger(payload.id)) throw new Error('学科不存在')
    return renameSubject(payload.id, String(payload.name ?? ''))
  })

  ipcMain.handle(IPC.deleteSubject, (_event, id: number) => {
    if (!Number.isInteger(id)) return false
    const deleted = deleteSubject(id)
    if (deleted) logInfo('删除学科', { id })
    return deleted
  })

  ipcMain.handle(
    IPC.createKnowledgeNode,
    (_event, input: { subjectId: number; parentId?: number | null; title: string }) => {
      if (!input || !Number.isInteger(input.subjectId)) throw new Error('学科不存在')
      return createKnowledgeNode({
        subjectId: input.subjectId,
        parentId: input.parentId ?? null,
        title: String(input.title ?? '')
      })
    }
  )

  ipcMain.handle(IPC.renameKnowledgeNode, (_event, payload: { id: number; title: string }) => {
    if (!payload || !Number.isInteger(payload.id)) throw new Error('节点不存在')
    return renameKnowledgeNode(payload.id, String(payload.title ?? ''))
  })

  ipcMain.handle(IPC.deleteKnowledgeNode, (_event, id: number) => {
    if (!Number.isInteger(id)) return false
    return deleteKnowledgeNode(id)
  })

  ipcMain.handle(IPC.moveKnowledgeNode, (_event, payload: { id: number; direction: -1 | 1 }) => {
    if (!payload || !Number.isInteger(payload.id)) throw new Error('节点不存在')
    if (payload.direction !== -1 && payload.direction !== 1) throw new Error('移动方向无效')
    return moveKnowledgeNode(payload.id, payload.direction)
  })

  ipcMain.handle(IPC.createKnowledgeCard, (_event, input: KnowledgeCardInput) => {
    const card = createKnowledgeCard({
      nodeId: input?.nodeId ?? null,
      title: String(input?.title ?? ''),
      content: String(input?.content ?? ''),
      sourceQuestionId: input?.sourceQuestionId ?? null,
      isMarked: Boolean(input?.isMarked)
    })
    logInfo('创建知识卡', { id: card.id, nodeId: card.nodeId })
    return card
  })

  ipcMain.handle(
    IPC.updateKnowledgeCard,
    (_event, payload: { id: number; patch: KnowledgeCardUpdate }) => {
      if (!payload || !Number.isInteger(payload.id)) throw new Error('知识卡不存在')
      return updateKnowledgeCard(payload.id, payload.patch ?? {})
    }
  )

  ipcMain.handle(IPC.deleteKnowledgeCard, (_event, id: number) => {
    if (!Number.isInteger(id)) return false
    return deleteKnowledgeCard(id)
  })

  ipcMain.handle(IPC.reviewKnowledgeCard, (_event, input: { cardId: number; remembered: boolean }) => {
    if (!input || !Number.isInteger(input.cardId)) throw new Error('知识卡不存在')
    const card = reviewKnowledgeCard(input.cardId, Boolean(input.remembered))
    logInfo('复习知识卡', { id: card.id, reviewCount: card.reviewCount, nextReviewAt: card.nextReviewAt })
    return card
  })

  ipcMain.handle(IPC.setQuestionOrganization, (_event, input: SetQuestionOrganizationInput) => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    setQuestionOrganization(input.questionId, input.subject ?? null, input.nodeId ?? null)
  })

  ipcMain.handle(IPC.generateKnowledgeCards, async (_event, questionId: number) => {
    const config = getPublicConfig()
    if (!config.configured) throw new Error('尚未配置模型，请先在设置中填写 API 地址、模型和 API Key')
    const apiKey = readApiKey()
    if (!apiKey) throw new Error('未找到可用的 API Key，请重新在设置中填写')
    if (!Number.isInteger(questionId)) throw new Error('题目不存在')
    const relativeImagePath = getQuestionImagePath(questionId)
    const question = getQuestion(questionId)
    if (!relativeImagePath || !question) throw new Error('当前题目不存在，请先选择一道题')
    let imageDataUrl: string
    try {
      imageDataUrl = readImageAsDataUrl(relativeImagePath)
    } catch {
      throw new Error('读取题目图片失败，请重新上传题目图片')
    }

    const judgments = getJudgments(questionId)
    const errors = listErrorCards().filter((card) => card.questionId === questionId)
    const chat = listChatMessages(questionId).slice(-8)
    const marked = listMarkedKnowledgeCards(6)
    const contextText = [
      `题目 #${questionId}${question.subject ? `（科目：${question.subject}）` : ''}`,
      `选项判断：${
        Object.entries(judgments)
          .map(([label, value]) => `${label}=${value}`)
          .join('，') || '暂无'
      }`,
      errors.length > 0
        ? `错因记录：${errors
            .map((card) => `选项${card.optionLabel} [${card.tags.join('/')}] ${card.note}`)
            .join('；')}`
        : '错因记录：暂无',
      chat.length > 0
        ? `最近对话：\n${chat.map((message) => `${message.role === 'user' ? '学生' : 'AI'}：${message.content}`).join('\n')}`
        : '最近对话：暂无',
      marked.length > 0 ? `学生已标记的重点知识卡（避免重复）：${marked.map((card) => card.title).join('、')}` : ''
    ]
      .filter(Boolean)
      .join('\n')

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(10, config.timeoutSec) * 1000)
    try {
      const cards = await generateKnowledgeCards({
        baseUrl: config.baseUrl,
        apiKey,
        model: config.model,
        imageDataUrl,
        contextText,
        signal: controller.signal
      })
      logInfo('生成知识卡草稿', { questionId, count: cards.length })
      return { cards }
    } catch (error) {
      const message = normalizeErrorMessage(error)
      logError('生成知识卡失败', { questionId, message })
      throw new Error(message)
    } finally {
      clearTimeout(timer)
    }
  })

  ipcMain.handle(IPC.sendChat, async (event, payload: ChatSendPayload) => {
    const config = getPublicConfig()
    if (!config.configured) throw new Error('尚未配置模型，请先在设置中填写 API 地址、模型和 API Key')
    const apiKey = readApiKey()
    if (!apiKey) throw new Error('未找到可用的 API Key，请重新在设置中填写')

    if (!payload?.requestId) throw new Error('缺少请求标识')
    if (activeRequests.has(payload.requestId)) throw new Error('请求标识重复')
    const messages = validateChatMessages(payload.messages)
    const guidanceLevel = normalizeGuidanceLevel(payload.guidanceLevel, config.guidanceLevel)
    const temperature = typeof config.temperature === 'number' ? config.temperature : 0.7

    const relativeImagePath = getQuestionImagePath(payload.questionId)
    if (!relativeImagePath) throw new Error('当前题目不存在，请重新上传题目图片')
    let imageDataUrl: string
    try {
      imageDataUrl = readImageAsDataUrl(relativeImagePath)
    } catch {
      throw new Error('读取题目图片失败，请重新上传题目图片')
    }

    // 把用户重点标记的知识卡摘要注入 system prompt，让 AI 更关注这些薄弱点
    const markedCards = listMarkedKnowledgeCards(6)
    const weakPoints = markedCards
      .map((card) => `【${card.title}】${card.content.replace(/\s+/g, ' ').slice(0, 220)}`)
      .join('\n')

    const requestId = payload.requestId
    const questionId = payload.questionId
    const sender = event.sender
    const controller = new AbortController()
    const active: ActiveRequest = { controller, stopRequested: false, timedOut: false }
    activeRequests.set(requestId, active)

    const timeoutMs = Math.max(10, config.timeoutSec) * 1000
    const timer = setTimeout(() => {
      active.timedOut = true
      controller.abort()
    }, timeoutMs)
    const lastUserContent = messages[messages.length - 1].content

    void (async () => {
      let assistantText = ''
      try {
        await streamChat({
          baseUrl: config.baseUrl,
          apiKey,
          model: config.model,
          messages,
          imageDataUrl,
          guidanceLevel,
          extraContext: weakPoints,
          temperature,
          signal: controller.signal,
          onDelta: (delta) => {
            assistantText += delta
            if (!sender.isDestroyed()) sender.send(IPC.chatChunk, { requestId, delta })
          }
        })
        if (assistantText.trim()) {
          try {
            appendChatExchange(questionId, lastUserContent, assistantText, guidanceLevel)
          } catch (error) {
            logError('保存对话记录失败', error)
          }
        }
        logInfo('AI 对话完成', { questionId, guidanceLevel, chars: assistantText.length })
        if (!sender.isDestroyed()) sender.send(IPC.chatDone, { requestId })
      } catch (error) {
        if (active.stopRequested) {
          if (assistantText.trim()) {
            try {
              appendChatExchange(questionId, lastUserContent, assistantText, guidanceLevel)
            } catch (saveError) {
              logError('保存已停止的对话失败', saveError)
            }
          }
          logInfo('AI 对话已停止', { questionId, chars: assistantText.length })
          if (!sender.isDestroyed()) sender.send(IPC.chatDone, { requestId, aborted: true })
        } else if (active.timedOut) {
          logWarn('AI 对话超时', { questionId, timeoutMs })
          if (!sender.isDestroyed()) {
            sender.send(IPC.chatError, { requestId, message: `AI 请求超时（${config.timeoutSec} 秒），请稍后重试或在设置中调大超时时间` })
          }
        } else {
          const message = normalizeErrorMessage(error)
          logError('AI 对话失败', { questionId, message })
          if (!sender.isDestroyed()) sender.send(IPC.chatError, { requestId, message })
        }
      } finally {
        clearTimeout(timer)
        activeRequests.delete(requestId)
      }
    })()

    return { accepted: true }
  })

  ipcMain.handle(IPC.stopChat, (_event, requestId: string) => {
    if (typeof requestId !== 'string') return false
    const active = activeRequests.get(requestId)
    if (!active) return false
    active.stopRequested = true
    active.controller.abort()
    logInfo('请求停止 AI 对话', { requestId })
    return true
  })

  registerDistillIpc()
}
