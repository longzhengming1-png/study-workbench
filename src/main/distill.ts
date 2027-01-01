import { ipcMain, shell } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getPublicConfig, readApiKey } from './config'
import {
  addMaterialPage,
  appendQuestionSegment,
  completeDistillQuestion,
  createDistilledQuestion,
  createMaterial,
  deleteDistilledQuestion,
  deleteMaterial,
  deleteMaterialPage,
  failDistillQuestion,
  getDistillQuestion,
  getMaterialPageImagePath,
  getMaterialSnapshot,
  getMaterialSummary,
  getQuestionImagePath,
  getWorkspaceState,
  listMaterialPageImagePaths,
  listMaterialQuestionImagePaths,
  listMaterials,
  listPageQuestionImagePaths,
  mergeDistilledQuestions,
  moveMaterialPage,
  saveDistillAiResult,
  setWorkspaceState,
  setDistillReviewed,
  splitMaterialPage,
  splitDistilledQuestion,
  updateDistillQuestionClassification,
  updateDistillQuestionGeometry,
  updateMaterial,
  updateMaterialPage
} from './db'
import {
  analyzeDistilledQuestion,
  checkDistillContinuation,
  extractKnowledgeFromPage,
  segmentDistillPage,
  type AnalyzeDistillResult
} from './ai'
import { initPaths, resolveDataFile } from './paths'
import { logError, logInfo } from './log'
import { APP_VERSION } from '../shared/version'
import {
  IPC,
  type ContinuationCheckInput,
  type ContinuationCheckResult,
  type DistillAiResultUpdate,
  type DistillAppendSegmentInput,
  type DistillAiResult,
  type DistillAnalyzeInput,
  type DistillCreateQuestionInput,
  type DistillExportResult,
  type DistillMergeInput,
  type DistillMovePageInput,
  type DistillPageResult,
  type DistillPageType,
  type DistillQuestion,
  type DistillSplitInput,
  type DistillSplitPageInput,
  type DistillSplitPageResult,
  type DistillSplitResult,
  type DistillUpdateGeometryInput,
  type DistillUpdateQuestionInput,
  type MaterialPage,
  type MaterialSnapshot,
  type MaterialSummary,
  type KnowledgeExtractInput,
  type KnowledgeExtractResult,
  type StateExportResult,
  type WorkspaceMode,
  type WorkspaceState
} from '../shared/types'

const MAX_DISTILL_IMAGE_BYTES = 30 * 1024 * 1024

function normalizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(String(dataUrl ?? ''))
  if (!match) throw new Error('无效的图片数据')
  const mime = match[1].toLowerCase()
  if (!/^image\/(png|jpeg|jpg|webp)$/.test(mime)) throw new Error('仅支持 PNG / JPG / WebP 图片')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.length === 0) throw new Error('图片数据为空')
  if (buffer.length > MAX_DISTILL_IMAGE_BYTES) throw new Error('图片超过 30MB 上限，请压缩后再试')
  return { mime, buffer }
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

function saveDataUrlToDir(dataUrl: string, dir: 'pages' | 'images'): string {
  const { mime, buffer } = parseDataUrl(dataUrl)
  const paths = initPaths()
  const dirPath = dir === 'pages' ? paths.pagesDir : paths.imagesDir
  fs.mkdirSync(dirPath, { recursive: true })
  const filename = `${dir === 'pages' ? 'page' : 'q'}-${Date.now()}-${crypto.randomUUID()}${extFromMime(mime)}`
  fs.writeFileSync(path.join(dirPath, filename), buffer)
  return `${dir}/${filename}`
}

function readRelativeImageAsDataUrl(relativePath: string): string {
  const absolute = resolveDataFile(relativePath)
  const paths = initPaths()
  if (!absolute.startsWith(path.resolve(paths.dataDir) + path.sep)) throw new Error('图片路径不合法')
  const buffer = fs.readFileSync(absolute)
  if (buffer.length > MAX_DISTILL_IMAGE_BYTES) throw new Error('题目图片过大，无法发送给 AI')
  return `data:${mimeFromExtension(absolute)};base64,${buffer.toString('base64')}`
}

function removeRelativeFile(relativePath: string | null | undefined): void {
  if (!relativePath) return
  try {
    const absolute = resolveDataFile(relativePath)
    const paths = initPaths()
    if (!absolute.startsWith(path.resolve(paths.dataDir) + path.sep)) return
    fs.rmSync(absolute, { force: true })
  } catch {
    // 清理旧文件失败不影响主流程
  }
}

function getAiRuntimeConfig(): { baseUrl: string; apiKey: string; model: string; timeoutSec: number } {
  const config = getPublicConfig()
  if (!config.configured) throw new Error('尚未配置模型，请先在设置中填写 API 地址、模型和 API Key')
  const apiKey = readApiKey()
  if (!apiKey) throw new Error('未找到可用的 API Key，请重新在设置中填写')
  return { baseUrl: config.baseUrl, apiKey, model: config.model, timeoutSec: config.timeoutSec }
}

async function withTimeout<T>(
  timeoutSec: number,
  label: string,
  task: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  const timeoutMs = Math.max(10, timeoutSec) * 1000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await task(controller.signal)
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`${label}超时（${Math.max(10, timeoutSec)} 秒），请稍后重试或在设置中调大超时时间`)
    }
    throw new Error(normalizeErrorMessage(error))
  } finally {
    clearTimeout(timer)
  }
}

function normalizeAiDifficulty(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.max(1, Math.min(5, Math.round(num)))
}

function normalizePageType(value: unknown): DistillPageType | null {
  return value === 'question' || value === 'knowledge' || value === 'answer' || value === 'other' ? value : null
}

// ===== 导出思路文件 =====

function safeFilePart(text: string): string {
  return (
    String(text || '未命名')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || '未命名'
  )
}

function escapeMdCell(text: unknown): string {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
}

function timestampStamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes()
  )}${pad(date.getSeconds())}`
}

function buildExportMarkdown(snapshot: MaterialSnapshot): { markdown: string; images: Array<{ questionId: number; ext: string }>; unprocessed: number } {
  const { material, pages, questions } = snapshot
  const processedQuestions = questions.filter((q) => q.distillStatus === 'done' && q.distillResult)
  const unprocessed = questions.length - processedQuestions.length
  const lines: string[] = []
  lines.push(`# ${material.name} · 蒸馏思路过程`)
  lines.push('')
  lines.push(`- 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
  lines.push(`- 资料学科：${material.subject || '未填写'}`)
  lines.push(`- 页面数：${pages.length} ｜ 题目数：${questions.length} ｜ 已运行 AI：${processedQuestions.length}`)
  lines.push(
    `- 说明：本文件由「学习工作台 v${APP_VERSION}」的蒸馏台整理。题目图片是从上传整页原图裁剪的真实像素，AI 的答案与思路为可读草稿，请自行核对；未完成 AI 的题目会在下方标注。`
  )
  lines.push('')

  if (unprocessed > 0) {
    lines.push(`> 注意：还有 ${unprocessed} 道题尚未成功运行「AI 做题+分类」。`)
    lines.push('')
  }

  const group = (getter: (q: DistillQuestion) => string): string => {
    const map = new Map<string, number>()
    for (const q of questions) {
      const key = getter(q) || '未分类'
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => `${key}(${count})`)
      .join('、')
  }
  lines.push('## 分类概览')
  lines.push('')
  lines.push(`- 学科：${group((q) => q.subject) || '未分类'}`)
  lines.push(`- 知识点：${group((q) => q.knowledgePoint) || '未分类'}`)
  lines.push(`- 题型：${group((q) => q.questionType) || '未分类'}`)
  lines.push('')
  lines.push('| 题号 | 来源 | 学科 | 知识点 | 题型 | 难度 | AI 状态 |')
  lines.push('|---|---|---|---|---|---|---|')
  questions.forEach((q, index) => {
    const source = q.segments.map((seg) => `第 ${seg.pageNumber} 页`).join(' + ')
    const status = q.distillStatus === 'done' && q.distillResult ? '已蒸馏' : q.distillStatus === 'error' ? '失败' : '未运行'
    lines.push(
      `| ${index + 1}（#${q.id}） | ${source} | ${escapeMdCell(q.subject)} | ${escapeMdCell(q.knowledgePoint)} | ${escapeMdCell(q.questionType)} | ${q.difficulty ?? ''} | ${status} |`
    )
  })
  lines.push('')

  const images: Array<{ questionId: number; ext: string }> = []
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]
    const num = i + 1
    const relativeImage = getQuestionImagePath(q.id)
    const ext = relativeImage ? path.extname(relativeImage).toLowerCase() || '.png' : '.png'
    const imgName = `q-${String(num).padStart(2, '0')}${ext}`
    images.push({ questionId: q.id, ext })
    const sourcePages = q.segments.map((seg) => `第 ${seg.pageNumber} 页`)
    const crossPage = new Set(q.segments.map((seg) => seg.pageId)).size > 1
    lines.push(`## 题目 ${num}（#${q.id}）${q.knowledgePoint ? ` · ${q.knowledgePoint}` : ''}`)
    lines.push('')
    lines.push(`![题目 ${num}（#${q.id}）](images/${imgName})`)
    lines.push('')
    lines.push(`- 来源：${sourcePages.join(' + ')}${crossPage ? '（跨页合并）' : ''}`)
    lines.push(
      `- 分类：学科 ${q.subject || '未填'} ｜ 知识点 ${q.knowledgePoint || '未填'} ｜ 题型 ${q.questionType || '未填'} ｜ 难度 ${q.difficulty ?? '未填'}`
    )
    if (q.distillStatus === 'done' && q.distillResult) {
      const ai = q.distillResult
      lines.push(`- AI 置信度：${Math.round((ai.confidence ?? 0) * 100)}%${ai.model ? ` ｜ 模型 ${ai.model}` : ''}`)
      lines.push('')
      lines.push('### 答案')
      lines.push('')
      lines.push(ai.answer || '（未给出）')
      lines.push('')
      lines.push('### 解题思路')
      lines.push('')
      lines.push(ai.strategy || '（未给出）')
      lines.push('')
      if (ai.steps.length > 0) {
        lines.push('### 解题步骤')
        lines.push('')
        ai.steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`))
        lines.push('')
      }
      if (ai.pitfalls.length > 0) {
        lines.push('### 易错点')
        lines.push('')
        ai.pitfalls.forEach((item) => lines.push(`- ${item}`))
        lines.push('')
      }
      if (ai.knowledgeCards.length > 0) {
        lines.push('### 知识卡')
        lines.push('')
        ai.knowledgeCards.forEach((card, idx) => {
          lines.push(`#### 知识卡 ${idx + 1}：${card.title || '未命名'}`)
          lines.push('')
          lines.push(card.content || '')
          lines.push('')
        })
      }
    } else {
      lines.push('')
      lines.push(
        q.distillStatus === 'error' && q.distillError
          ? `> 尚未成功运行 AI 做题+分类（上次失败原因：${q.distillError}）。`
          : '> 尚未运行 AI 做题+分类。'
      )
      lines.push('')
    }
  }
  return { markdown: lines.join('\n'), images, unprocessed }
}

function exportMaterial(materialId: number): DistillExportResult {
  const snapshot = getMaterialSnapshot(materialId)
  if (snapshot.questions.length === 0) {
    throw new Error('还没有题目，无法导出。请先上传整页并切题。')
  }
  const { material, pages, questions } = snapshot
  const paths = initPaths()
  const stamp = timestampStamp()
  const baseName = `蒸馏结果-${safeFilePart(material.name)}-${stamp}`
  let folder = path.join(paths.exportsDir, baseName)
  let suffix = 2
  while (fs.existsSync(folder)) {
    folder = path.join(paths.exportsDir, `${baseName}-${suffix}`)
    suffix += 1
  }
  const imagesDir = path.join(folder, 'images')
  fs.mkdirSync(imagesDir, { recursive: true })

  const { markdown, images, unprocessed } = buildExportMarkdown(snapshot)
  images.forEach((item, index) => {
    const relative = getQuestionImagePath(item.questionId)
    if (!relative) return
    const source = resolveDataFile(relative)
    if (!fs.existsSync(source)) return
    const fileName = `q-${String(index + 1).padStart(2, '0')}${item.ext}`
    fs.copyFileSync(source, path.join(imagesDir, fileName))
  })

  const markdownPath = path.join(folder, '思路过程.md')
  fs.writeFileSync(markdownPath, markdown, 'utf8')
  const jsonPath = path.join(folder, '思路过程.json')
  const json = {
    exportedAt: new Date().toISOString(),
    app: '学习工作台',
    appVersion: APP_VERSION,
    material: {
      id: material.id,
      name: material.name,
      subject: material.subject
    },
    pages: pages.map((page, index) => ({
      id: page.id,
      number: index + 1,
      originalName: page.originalName,
      pageType: page.pageType,
      note: page.note,
      processedAt: page.processedAt
    })),
    questions: questions.map((q, index) => ({
      number: index + 1,
      id: q.id,
      image: `images/q-${String(index + 1).padStart(2, '0')}${path.extname(getQuestionImagePath(q.id) ?? '.png').toLowerCase() || '.png'}`,
      segments: q.segments.map((seg) => ({ pageId: seg.pageId, pageNumber: seg.pageNumber, bbox: seg.bbox })),
      classification: {
        subject: q.subject,
        knowledgePoint: q.knowledgePoint,
        questionType: q.questionType,
        difficulty: q.difficulty
      },
      ai: q.distillResult,
      distillStatus: q.distillStatus,
      distillError: q.distillError
    }))
  }
  fs.writeFileSync(jsonPath, JSON.stringify(json, null, 2), 'utf8')
  return { folder, markdownPath, jsonPath, count: questions.length, unprocessed }
}

export function registerDistillIpc(): void {
  // ===== 工作区状态 =====
  ipcMain.handle(IPC.getWorkspaceState, (): WorkspaceState => getWorkspaceState())

  ipcMain.handle(
    IPC.setWorkspaceState,
    (
      _event,
      patch: { mode?: WorkspaceMode; materialId?: number | null; pageId?: number | null }
    ): WorkspaceState => {
      const next = setWorkspaceState({
        mode: patch?.mode === 'distill' || patch?.mode === 'workbench' ? patch.mode : undefined,
        materialId: patch?.materialId,
        pageId: patch?.pageId
      })
      return next
    }
  )

  // ===== 资料（材料） =====
  ipcMain.handle(IPC.listMaterials, (): MaterialSummary[] => listMaterials())

  ipcMain.handle(IPC.createMaterial, (_event, input: { name?: string; subject?: string }): MaterialSummary => {
    const material = createMaterial(String(input?.name ?? ''), String(input?.subject ?? ''))
    logInfo('创建蒸馏资料', { id: material.id, name: material.name })
    return material
  })

  ipcMain.handle(
    IPC.updateMaterial,
    (_event, input: { id: number; name?: string; subject?: string }): MaterialSummary => {
      if (!input || !Number.isInteger(input.id)) throw new Error('资料不存在')
      return updateMaterial(input.id, {
        name: input.name !== undefined ? String(input.name) : undefined,
        subject: input.subject !== undefined ? String(input.subject) : undefined
      })
    }
  )

  ipcMain.handle(IPC.deleteMaterial, (_event, materialId: number): boolean => {
    if (!Number.isInteger(materialId)) return false
    if (!getMaterialSummary(materialId)) return false
    const questionImages = listMaterialQuestionImagePaths(materialId)
    const pageImages = listMaterialPageImagePaths(materialId)
    const deleted = deleteMaterial(materialId)
    if (deleted) {
      questionImages.forEach(removeRelativeFile)
      pageImages.forEach(removeRelativeFile)
      logInfo('删除蒸馏资料', { id: materialId, removedQuestions: questionImages.length, removedPages: pageImages.length })
    }
    return deleted
  })

  ipcMain.handle(IPC.getMaterialSnapshot, (_event, materialId: number): MaterialSnapshot => {
    if (!Number.isInteger(materialId)) throw new Error('资料不存在')
    return getMaterialSnapshot(materialId)
  })

  // ===== 整页 =====
  ipcMain.handle(
    IPC.distillAddPage,
    (
      _event,
      input: {
        materialId: number
        dataUrl: string
        originalName?: string
        width?: number
        height?: number
      }
    ): MaterialPage => {
      if (!input || !Number.isInteger(input.materialId)) throw new Error('资料不存在')
      if (!getMaterialSummary(input.materialId)) throw new Error('资料不存在')
      const imagePath = saveDataUrlToDir(input.dataUrl, 'pages')
      try {
        const page = addMaterialPage(input.materialId, {
          imagePath,
          originalName: String(input.originalName ?? '').slice(0, 255),
          width: Number.isFinite(Number(input.width)) ? Number(input.width) : null,
          height: Number.isFinite(Number(input.height)) ? Number(input.height) : null
        })
        logInfo('添加整页照片', { materialId: input.materialId, pageId: page.id, order: page.sortOrder })
        return page
      } catch (error) {
        removeRelativeFile(imagePath)
        throw error
      }
    }
  )

  ipcMain.handle(
    IPC.distillUpdatePage,
    (
      _event,
      input: {
        materialId: number
        pageId: number
        processedAt?: string | null
        pageType?: DistillPageType | null
        note?: string | null
        lastError?: string | null
      }
    ): MaterialPage => {
      if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
        throw new Error('页面不存在')
      }
      return updateMaterialPage(input.materialId, input.pageId, {
        processedAt: input.processedAt,
        pageType: input.pageType !== undefined ? normalizePageType(input.pageType) : undefined,
        note: input.note !== undefined ? (input.note === null ? null : String(input.note)) : undefined,
        lastError: input.lastError !== undefined ? (input.lastError === null ? null : String(input.lastError)) : undefined
      })
    }
  )

  ipcMain.handle(
    IPC.distillDeletePage,
    (_event, input: { materialId: number; pageId: number }): { deletedQuestions: number } => {
      if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
        throw new Error('页面不存在')
      }
      const questionImages = listPageQuestionImagePaths(input.materialId, input.pageId)
      const pageImage = getMaterialPageImagePath(input.pageId)
      const result = deleteMaterialPage(input.materialId, input.pageId)
      questionImages.forEach(removeRelativeFile)
      removeRelativeFile(pageImage)
      logInfo('删除蒸馏页面', { materialId: input.materialId, pageId: input.pageId, deletedQuestions: result.deletedQuestions })
      return result
    }
  )

  // ===== 蒸馏题目 =====
  ipcMain.handle(
    IPC.distillCreateQuestion,
    (_event, input: DistillCreateQuestionInput): DistillQuestion => {
      if (!input || !Number.isInteger(input.materialId)) throw new Error('资料不存在')
      if (!Array.isArray(input.segments) || input.segments.length === 0) throw new Error('缺少题目来源区域')
      const imagePath = saveDataUrlToDir(input.dataUrl, 'images')
      try {
        const question = createDistilledQuestion({
          materialId: input.materialId,
          imagePath,
          width: Number.isFinite(Number(input.width)) ? Number(input.width) : null,
          height: Number.isFinite(Number(input.height)) ? Number(input.height) : null,
          segments: input.segments,
          classification: input.classification ?? {}
        })
        logInfo('创建蒸馏题目', { id: question.id, materialId: input.materialId, segments: question.segments.length })
        return question
      } catch (error) {
        removeRelativeFile(imagePath)
        throw error
      }
    }
  )

  ipcMain.handle(
    IPC.distillUpdateQuestion,
    (_event, input: DistillUpdateQuestionInput): DistillQuestion => {
      if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
      const patch = input.patch ?? {}
      return updateDistillQuestionClassification(input.questionId, {
        subject: patch.subject !== undefined ? String(patch.subject) : undefined,
        knowledgePoint: patch.knowledgePoint !== undefined ? String(patch.knowledgePoint) : undefined,
        questionType: patch.questionType !== undefined ? String(patch.questionType) : undefined,
        difficulty:
          patch.difficulty !== undefined ? normalizeAiDifficulty(patch.difficulty) : undefined
      })
    }
  )

  ipcMain.handle(IPC.distillDeleteQuestion, (_event, questionId: number): boolean => {
    if (!Number.isInteger(questionId)) return false
    const existing = getDistillQuestion(questionId)
    if (!existing) return false
    const imagePath = getQuestionImagePath(questionId)
    const deleted = deleteDistilledQuestion(questionId)
    if (deleted) {
      removeRelativeFile(imagePath)
      logInfo('删除蒸馏题目', { id: questionId })
    }
    return deleted
  })

  ipcMain.handle(IPC.distillMergeQuestions, (_event, input: DistillMergeInput): DistillQuestion => {
    if (!input || !Number.isInteger(input.materialId)) throw new Error('资料不存在')
    if (!Number.isInteger(input.currentQuestionId) || !Number.isInteger(input.targetQuestionId)) {
      throw new Error('要合并的题目不存在')
    }
    const current = getDistillQuestion(input.currentQuestionId)
    const target = getDistillQuestion(input.targetQuestionId)
    if (!current || !target) throw new Error('要合并的题目不存在')
    if (current.materialId !== input.materialId || target.materialId !== input.materialId) {
      throw new Error('只能合并同一份资料里的题目')
    }
    const oldCurrentImage = getQuestionImagePath(current.id)
    const oldTargetImage = getQuestionImagePath(target.id)
    const imagePath = saveDataUrlToDir(input.dataUrl, 'images')
    try {
      const merged = mergeDistilledQuestions({
        currentQuestionId: current.id,
        targetQuestionId: target.id,
        imagePath,
        width: Number.isFinite(Number(input.width)) ? Number(input.width) : null,
        height: Number.isFinite(Number(input.height)) ? Number(input.height) : null
      })
      removeRelativeFile(oldCurrentImage)
      removeRelativeFile(oldTargetImage)
      logInfo('合并跨页题目', { currentId: current.id, targetId: target.id, segments: merged.segments.length })
      return merged
    } catch (error) {
      removeRelativeFile(imagePath)
      throw error
    }
  })

  ipcMain.handle(IPC.distillSplitQuestion, (_event, input: DistillSplitInput): DistillSplitResult => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    const question = getDistillQuestion(input.questionId)
    if (!question) throw new Error('题目不存在或不是蒸馏题')
    if (question.segments.length < 2) throw new Error('只有合并过的跨页题才能拆分')
    if (!Array.isArray(input.pieces) || input.pieces.length !== question.segments.length) {
      throw new Error('拆分图片数量与题目片段数量不一致')
    }
    const oldImage = getQuestionImagePath(question.id)
    const savedPaths: string[] = []
    try {
      for (const piece of input.pieces) {
        savedPaths.push(saveDataUrlToDir(piece.dataUrl, 'images'))
      }
      const result = splitDistilledQuestion({
        questionId: question.id,
        images: savedPaths.map((imagePath, index) => ({
          imagePath,
          width: Number.isFinite(Number(input.pieces[index].width)) ? Number(input.pieces[index].width) : null,
          height: Number.isFinite(Number(input.pieces[index].height)) ? Number(input.pieces[index].height) : null
        }))
      })
      removeRelativeFile(oldImage)
      logInfo('拆分跨页题', { questionId: question.id, pieces: savedPaths.length, created: result.created.length })
      return result
    } catch (error) {
      savedPaths.forEach(removeRelativeFile)
      throw error
    }
  })

  ipcMain.handle(IPC.distillMovePage, (_event, input: DistillMovePageInput): MaterialPage[] => {
    if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
      throw new Error('页面不存在')
    }
    if (input.direction !== -1 && input.direction !== 1) throw new Error('移动方向无效')
    const pages = moveMaterialPage(input.materialId, input.pageId, input.direction)
    logInfo('调整页面顺序', { materialId: input.materialId, pageId: input.pageId, direction: input.direction })
    return pages
  })

  ipcMain.handle(IPC.distillUpdateGeometry, (_event, input: DistillUpdateGeometryInput): DistillQuestion => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    const question = getDistillQuestion(input.questionId)
    if (!question) throw new Error('题目不存在或不是蒸馏题')
    if (!Number.isInteger(input.segmentIndex) || input.segmentIndex < 0 || input.segmentIndex >= question.segments.length) {
      throw new Error('题目片段不存在')
    }
    if (!Array.isArray(input.bbox) || input.bbox.length !== 4) throw new Error('题目区域坐标不合法')
    const oldImage = getQuestionImagePath(question.id)
    const imagePath = saveDataUrlToDir(input.dataUrl, 'images')
    try {
      const updated = updateDistillQuestionGeometry({
        questionId: question.id,
        segmentIndex: input.segmentIndex,
        bbox: input.bbox,
        imagePath,
        width: Number.isFinite(Number(input.width)) ? Number(input.width) : null,
        height: Number.isFinite(Number(input.height)) ? Number(input.height) : null
      })
      removeRelativeFile(oldImage)
      logInfo('调整题目框', { questionId: question.id, segmentIndex: input.segmentIndex, segments: updated.segments.length })
      return updated
    } catch (error) {
      removeRelativeFile(imagePath)
      throw error
    }
  })

  ipcMain.handle(IPC.distillAppendSegment, (_event, input: DistillAppendSegmentInput): DistillQuestion => {
    if (!input || !Number.isInteger(input.questionId) || !Number.isInteger(input.pageId)) {
      throw new Error('题目或页面不存在')
    }
    const question = getDistillQuestion(input.questionId)
    if (!question) throw new Error('题目不存在或不是蒸馏题')
    if (!Array.isArray(input.bbox) || input.bbox.length !== 4) throw new Error('题目区域坐标不合法')
    const oldImage = getQuestionImagePath(question.id)
    const imagePath = saveDataUrlToDir(input.dataUrl, 'images')
    try {
      const updated = appendQuestionSegment({
        questionId: question.id,
        pageId: input.pageId,
        bbox: input.bbox,
        imagePath,
        width: Number.isFinite(Number(input.width)) ? Number(input.width) : null,
        height: Number.isFinite(Number(input.height)) ? Number(input.height) : null
      })
      removeRelativeFile(oldImage)
      logInfo('为题目补充选区', { questionId: question.id, pageId: input.pageId, segments: updated.segments.length })
      return updated
    } catch (error) {
      removeRelativeFile(imagePath)
      throw error
    }
  })

  ipcMain.handle(
    IPC.distillSaveAiResult,
    (_event, input: { questionId: number; patch: DistillAiResultUpdate }): DistillQuestion => {
      if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
      const patch = input.patch ?? {}
      const updated = saveDistillAiResult(input.questionId, {
        answer: patch.answer !== undefined ? String(patch.answer) : undefined,
        strategy: patch.strategy !== undefined ? String(patch.strategy) : undefined,
        steps: Array.isArray(patch.steps) ? patch.steps.map((item) => String(item ?? '')) : undefined,
        pitfalls: Array.isArray(patch.pitfalls) ? patch.pitfalls.map((item) => String(item ?? '')) : undefined,
        knowledgeCards: Array.isArray(patch.knowledgeCards)
          ? patch.knowledgeCards.map((card) => ({
              title: String(card?.title ?? ''),
              content: String(card?.content ?? '')
            }))
          : undefined
      })
      logInfo('人工编辑 AI 结果', { questionId: updated.id })
      return updated
    }
  )

  ipcMain.handle(IPC.distillMarkReviewed, (_event, input: { questionId: number; reviewed: boolean }): DistillQuestion => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    const updated = setDistillReviewed(input.questionId, Boolean(input.reviewed))
    logInfo('AI 结果核对标记', { questionId: updated.id, reviewed: updated.distillReviewed })
    return updated
  })

  // ===== 双页摊开照片：左右拆成两页 =====
  ipcMain.handle(IPC.distillSplitPage, (_event, input: DistillSplitPageInput): DistillSplitPageResult => {
    if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
      throw new Error('页面不存在')
    }
    const snapshot = getMaterialSnapshot(input.materialId)
    const page = snapshot.pages.find((item) => item.id === input.pageId)
    if (!page) throw new Error('页面不存在')
    if (!input.left?.dataUrl || !input.right?.dataUrl) throw new Error('缺少拆分后的左右页图片')
    const oldPageImage = getMaterialPageImagePath(input.pageId)
    const oldQuestionImages = listPageQuestionImagePaths(input.materialId, input.pageId)
    const leftPath = saveDataUrlToDir(input.left.dataUrl, 'pages')
    let rightPath: string | null = null
    try {
      rightPath = saveDataUrlToDir(input.right.dataUrl, 'pages')
      const result = splitMaterialPage({
        materialId: input.materialId,
        pageId: input.pageId,
        leftImagePath: leftPath,
        rightImagePath: rightPath,
        width: Number.isFinite(Number(input.left.width)) ? Number(input.left.width) : null,
        height: Number.isFinite(Number(input.left.height)) ? Number(input.left.height) : null
      })
      removeRelativeFile(oldPageImage)
      oldQuestionImages.forEach(removeRelativeFile)
      logInfo('双页照片左右拆页', {
        materialId: input.materialId,
        pageId: input.pageId,
        leftPageId: result.leftPageId,
        rightPageId: result.rightPageId,
        deletedQuestions: result.deletedQuestions
      })
      return result
    } catch (error) {
      removeRelativeFile(leftPath)
      removeRelativeFile(rightPath)
      throw error
    }
  })

  // ===== 知识讲解页提炼（返回草稿，不自动入库） =====
  ipcMain.handle(IPC.distillExtractKnowledge, async (_event, input: KnowledgeExtractInput): Promise<KnowledgeExtractResult> => {
    if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
      throw new Error('页面不存在')
    }
    const snapshot = getMaterialSnapshot(input.materialId)
    const pageIndex = snapshot.pages.findIndex((item) => item.id === input.pageId)
    if (pageIndex === -1) throw new Error('页面不存在')
    const config = getAiRuntimeConfig()
    let imageDataUrl = input.imageDataUrl
    if (imageDataUrl) {
      parseDataUrl(imageDataUrl)
    } else {
      const pageImage = getMaterialPageImagePath(input.pageId)
      if (!pageImage) throw new Error('页面图片不存在')
      imageDataUrl = readRelativeImageAsDataUrl(pageImage)
    }
    try {
      const result = await withTimeout(config.timeoutSec, '知识页提炼', (signal) =>
        extractKnowledgeFromPage({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.model,
          imageDataUrl: imageDataUrl as string,
          pageNumber: pageIndex + 1,
          subjectHint: [snapshot.material.subject, snapshot.material.name].filter(Boolean).join(' '),
          signal
        })
      )
      logInfo('知识讲解页提炼', {
        materialId: input.materialId,
        pageId: input.pageId,
        cards: result.cards.length,
        confidence: result.confidence
      })
      return result
    } catch (error) {
      const message = normalizeErrorMessage(error)
      logError('知识讲解页提炼失败', { materialId: input.materialId, pageId: input.pageId, message })
      throw new Error(message)
    }
  })

  // ===== AI 切题 / AI 做题 =====
  ipcMain.handle(
    IPC.distillSegmentPage,
    async (
      _event,
      input: {
        materialId: number
        pageId: number
        imageDataUrl: string
        pageNumber: number
        subjectHint?: string
      }
    ): Promise<DistillPageResult> => {
      const config = getAiRuntimeConfig()
      if (!input || !Number.isInteger(input.materialId) || !Number.isInteger(input.pageId)) {
        throw new Error('页面不存在')
      }
      const snapshot = getMaterialSnapshot(input.materialId)
      const page = snapshot.pages.find((item) => item.id === input.pageId)
      if (!page) throw new Error('页面不存在')
      if (typeof input.imageDataUrl !== 'string' || !input.imageDataUrl.startsWith('data:image/')) {
        throw new Error('缺少页面图片')
      }
      // 校验图片数据可用且不超过上限
      parseDataUrl(input.imageDataUrl)
      const pageNumber = Number.isInteger(input.pageNumber) && input.pageNumber > 0 ? input.pageNumber : 1
      const subjectHint = String(input.subjectHint ?? '').trim() || snapshot.material.subject || snapshot.material.name
      try {
        const result = await withTimeout(config.timeoutSec, 'AI 切题', (signal) =>
          segmentDistillPage({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model: config.model,
            imageDataUrl: input.imageDataUrl,
            pageNumber,
            subjectHint,
            signal
          })
        )
        logInfo('AI 整页切题', { materialId: input.materialId, pageId: input.pageId, count: result.questions.length, pageType: result.pageType })
        return result
      } catch (error) {
        const message = normalizeErrorMessage(error)
        logError('AI 整页切题失败', { materialId: input.materialId, pageId: input.pageId, message })
        throw new Error(message)
      }
    }
  )

  ipcMain.handle(IPC.distillAnalyzeQuestion, async (_event, input: DistillAnalyzeInput): Promise<DistillQuestion> => {
    if (!input || !Number.isInteger(input.questionId)) throw new Error('题目不存在')
    const question = getDistillQuestion(input.questionId)
    if (!question) throw new Error('题目不存在或不是蒸馏题')
    const config = getAiRuntimeConfig()
    let imageDataUrl = input.imageDataUrl
    if (imageDataUrl) {
      parseDataUrl(imageDataUrl)
    } else {
      const relative = getQuestionImagePath(question.id)
      if (!relative) throw new Error('题目图片不存在')
      imageDataUrl = readRelativeImageAsDataUrl(relative)
    }
    const material = getMaterialSummary(question.materialId)
    try {
      const result: AnalyzeDistillResult = await withTimeout(config.timeoutSec, 'AI 做题', (signal) =>
        analyzeDistilledQuestion({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          model: config.model,
          imageDataUrls: [imageDataUrl as string],
          subjectHint: material?.subject || question.subject,
          questionNo: `#${question.id}`,
          signal
        })
      )
      const classification = {
        subject: result.subject || question.subject || material?.subject || '',
        knowledgePoint: result.knowledgePoint || question.knowledgePoint,
        questionType: result.questionType || question.questionType,
        difficulty: result.difficulty ?? question.difficulty
      }
      const aiResult: DistillAiResult = {
        answer: result.answer,
        strategy: result.strategy,
        steps: result.steps,
        pitfalls: result.pitfalls,
        knowledgeCards: result.knowledgeCards,
        confidence: result.confidence,
        model: config.model,
        solvedAt: new Date().toISOString()
      }
      const updated = completeDistillQuestion(question.id, aiResult, classification)
      logInfo('AI 蒸馏题目完成', { questionId: question.id, model: config.model, cards: result.knowledgeCards.length })
      return updated
    } catch (error) {
      const message = normalizeErrorMessage(error)
      failDistillQuestion(question.id, message)
      logError('AI 蒸馏题目失败', { questionId: question.id, message })
      throw new Error(message)
    }
  })

  // ===== 自动跨页合并：相邻两页边界续题判定 =====
  ipcMain.handle(
    IPC.distillCheckContinuation,
    async (_event, input: ContinuationCheckInput): Promise<ContinuationCheckResult> => {
      if (!input || !Number.isInteger(input.materialId)) throw new Error('资料不存在')
      if (!Number.isInteger(input.fromPageNumber) || input.fromPageNumber < 1) throw new Error('页码无效')
      if (!Number.isInteger(input.prevQuestionId) || !Number.isInteger(input.nextQuestionId)) {
        throw new Error('待判定的题目不存在')
      }
      const snapshot = getMaterialSnapshot(input.materialId)
      if (snapshot.pages.length < input.fromPageNumber + 1) throw new Error('相邻页面不存在，无法判断续题')
      const prevQuestion = getDistillQuestion(input.prevQuestionId)
      const nextQuestion = getDistillQuestion(input.nextQuestionId)
      if (!prevQuestion || !nextQuestion || prevQuestion.materialId !== input.materialId || nextQuestion.materialId !== input.materialId) {
        throw new Error('待判定的题目不存在或不属于当前资料')
      }
      if (typeof input.prevImageDataUrl !== 'string' || !input.prevImageDataUrl.startsWith('data:image/')) {
        throw new Error('缺少上一页图片')
      }
      if (typeof input.nextImageDataUrl !== 'string' || !input.nextImageDataUrl.startsWith('data:image/')) {
        throw new Error('缺少下一页图片')
      }
      parseDataUrl(input.prevImageDataUrl)
      parseDataUrl(input.nextImageDataUrl)
      const config = getAiRuntimeConfig()
      try {
        const result = await withTimeout(config.timeoutSec, '跨页续题判定', (signal) =>
          checkDistillContinuation({
            baseUrl: config.baseUrl,
            apiKey: config.apiKey,
            model: config.model,
            fromPageNumber: input.fromPageNumber,
            prevImageDataUrl: input.prevImageDataUrl,
            nextImageDataUrl: input.nextImageDataUrl,
            prevKnowledgePoint: input.prevKnowledgePoint || prevQuestion.knowledgePoint,
            nextKnowledgePoint: input.nextKnowledgePoint || nextQuestion.knowledgePoint,
            prevPageNote: input.prevPageNote ?? null,
            nextPageNote: input.nextPageNote ?? null,
            signal
          })
        )
        logInfo('跨页续题判定', {
          materialId: input.materialId,
          fromPageNumber: input.fromPageNumber,
          prevQuestionId: input.prevQuestionId,
          nextQuestionId: input.nextQuestionId,
          sameQuestion: result.sameQuestion,
          confidence: result.confidence
        })
        return result
      } catch (error) {
        const message = normalizeErrorMessage(error)
        logError('跨页续题判定失败', {
          materialId: input.materialId,
          fromPageNumber: input.fromPageNumber,
          message
        })
        throw new Error(message)
      }
    }
  )

  // ===== 导出思路文件 =====
  ipcMain.handle(IPC.distillExport, (_event, materialId: number): DistillExportResult => {
    if (!Number.isInteger(materialId)) throw new Error('资料不存在')
    try {
      const result = exportMaterial(materialId)
      logInfo('导出思路文件', { materialId, count: result.count, unprocessed: result.unprocessed, folder: result.folder })
      return result
    } catch (error) {
      const message = normalizeErrorMessage(error)
      logError('导出思路文件失败', { materialId, message })
      throw new Error(message)
    }
  })

  ipcMain.handle(IPC.distillOpenExport, async (_event, folder: string): Promise<void> => {
    if (typeof folder !== 'string' || !folder.trim()) throw new Error('导出文件夹不存在')
    const paths = initPaths()
    const target = path.resolve(folder)
    const root = path.resolve(paths.exportsDir)
    if (!target.startsWith(root + path.sep)) throw new Error('只能打开导出的文件夹')
    if (!fs.existsSync(target)) throw new Error('导出文件夹不存在，可能已被移动或删除')
    const error = await shell.openPath(target)
    if (error) throw new Error(error)
  })

  // ===== V1.0：学科状态文件（按学科聚合全部资料/题目/AI 结果/知识卡，输出 Markdown + JSON） =====
  ipcMain.handle(IPC.distillExportStateFile, (_event, subject?: string): StateExportResult => {
    const cleanSubject = String(subject ?? '').trim()
    let materials = listMaterials()
    if (cleanSubject) materials = materials.filter((material) => material.subject === cleanSubject)
    if (materials.length === 0) {
      throw new Error(cleanSubject ? `学科「${cleanSubject}」下还没有蒸馏资料` : '还没有蒸馏资料')
    }
    const snapshots = materials.map((material) => getMaterialSnapshot(material.id))
    const allQuestions = snapshots.flatMap((snapshot) =>
      snapshot.questions.map((question) => ({ material: snapshot.material, question }))
    )
    if (allQuestions.length === 0) throw new Error('还没有题目，无法生成学科状态文件')
    const doneItems = allQuestions.filter(
      (item) => item.question.distillResult && item.question.distillStatus === 'done'
    )
    const reviewedCount = doneItems.filter((item) => item.question.distillReviewed).length
    const cardCount = doneItems.reduce(
      (sum, item) => sum + (item.question.distillResult?.knowledgeCards.length ?? 0),
      0
    )
    const pageCount = snapshots.reduce((sum, snapshot) => sum + snapshot.pages.length, 0)
    const paths = initPaths()
    const folderBase = `学科状态-${safeFilePart(cleanSubject || '全部学科')}-${timestampStamp()}`
    let folder = path.join(paths.exportsDir, folderBase)
    let suffix = 2
    while (fs.existsSync(folder)) {
      folder = path.join(paths.exportsDir, `${folderBase}-${suffix}`)
      suffix += 1
    }
    fs.mkdirSync(folder, { recursive: true })
    const lines: string[] = []
    lines.push(`# 学科状态文件 · ${cleanSubject || '全部学科'}`)
    lines.push('')
    lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`)
    lines.push(
      `- 范围：资料 ${materials.length} 份 ｜ 整页 ${pageCount} 页 ｜ 题目 ${allQuestions.length} 道 ｜ 已蒸馏 ${doneItems.length} 道 ｜ 已核对 ${reviewedCount} 道 ｜ AI 知识卡 ${cardCount} 张`
    )
    lines.push(
      `- 说明：本文件由「学习工作台 V${APP_VERSION}」按学科汇总蒸馏资料、题目分类、AI 答案/思路/步骤/易错点与知识卡生成，可用于复习或作为 AI 的学科背景材料；AI 结果请以人工核对为准。`
    )
    lines.push('')
    lines.push('## 一、知识地图（按考点聚合）')
    lines.push('')
    const kpMap = new Map<string, typeof allQuestions>()
    for (const item of allQuestions) {
      const key = item.question.knowledgePoint.trim() || '未分类'
      const list = kpMap.get(key) ?? []
      list.push(item)
      kpMap.set(key, list)
    }
    for (const [knowledgePoint, items] of [...kpMap.entries()].sort((a, b) => b[1].length - a[1].length)) {
      lines.push(`### ${knowledgePoint}（${items.length} 题）`)
      lines.push('')
      for (const { material, question } of items) {
        lines.push(
          `- 题 #${question.id}（${material.name}）· 难度 ${question.difficulty ?? '未填'} · ${question.questionType || '未分类'} · ${
            question.distillReviewed ? '已核对' : question.distillResult ? '待核对' : question.distillStatus === 'error' ? 'AI 失败' : '未蒸馏'
          }`
        )
      }
      lines.push('')
    }
    lines.push('## 二、逐题记忆')
    lines.push('')
    for (const { material, question } of allQuestions) {
      lines.push(`### 题 #${question.id} · ${question.knowledgePoint || '未分类'}（${material.name}）`)
      lines.push('')
      const crossPage = new Set(question.segments.map((seg) => seg.pageId)).size > 1
      lines.push(
        `- 来源：${question.segments.map((seg) => `第 ${seg.pageNumber} 页`).join(' + ')}${crossPage ? '（跨页合并）' : ''} ｜ 学科：${question.subject || '未填'} ｜ 题型：${question.questionType || '未填'} ｜ 难度：${question.difficulty ?? '未填'}`
      )
      const ai = question.distillResult
      if (ai) {
        lines.push(
          `- AI 置信度：${Math.round((ai.confidence ?? 0) * 100)}%${ai.model ? ` ｜ 模型 ${ai.model}` : ''} ｜ 核对：${question.distillReviewed ? '已核对' : '待核对'}`
        )
        lines.push('')
        lines.push(`**答案**：${ai.answer || '（未给出）'}`)
        lines.push('')
        if (ai.strategy) {
          lines.push('**解题思路**：')
          lines.push('')
          lines.push(ai.strategy)
          lines.push('')
        }
        if (ai.steps.length > 0) {
          lines.push('**解题步骤**：')
          lines.push('')
          ai.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`))
          lines.push('')
        }
        if (ai.pitfalls.length > 0) {
          lines.push('**易错点**：')
          lines.push('')
          ai.pitfalls.forEach((item) => lines.push(`- ${item}`))
          lines.push('')
        }
        if (ai.knowledgeCards.length > 0) {
          lines.push('**知识卡**：')
          lines.push('')
          ai.knowledgeCards.forEach((card, index) => {
            lines.push(`#### 知识卡 ${index + 1}：${card.title || '未命名'}`)
            lines.push('')
            lines.push(card.content || '')
            lines.push('')
          })
        }
      } else {
        lines.push(
          `- 状态：${
            question.distillStatus === 'error'
              ? `AI 处理失败（${question.distillError || '未知错误'}）`
              : '尚未运行 AI 做题+分类'
          }`
        )
        lines.push('')
      }
    }
    lines.push('## 三、AI 知识卡索引')
    lines.push('')
    if (cardCount === 0) {
      lines.push('（暂无 AI 知识卡）')
    } else {
      let index = 1
      for (const { question } of doneItems) {
        for (const card of question.distillResult?.knowledgeCards ?? []) {
          lines.push(`${index}. **${card.title || '未命名'}**（来源题 #${question.id}）`)
          index += 1
        }
      }
    }
    const markdownPath = path.join(folder, '学科状态.md')
    fs.writeFileSync(markdownPath, lines.join('\n'), 'utf8')
    const jsonPath = path.join(folder, '学科状态.json')
    fs.writeFileSync(
      jsonPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          appVersion: APP_VERSION,
          subject: cleanSubject || '全部学科',
          stats: {
            materialCount: materials.length,
            pageCount,
            questionCount: allQuestions.length,
            doneCount: doneItems.length,
            reviewedCount,
            cardCount
          },
          materials: snapshots.map((snapshot) => ({
            material: snapshot.material,
            pages: snapshot.pages.map((page, index) => ({
              id: page.id,
              pageNumber: index + 1,
              originalName: page.originalName,
              pageType: page.pageType,
              note: page.note
            }))
          })),
          questions: allQuestions.map(({ material, question }) => ({
            id: question.id,
            materialId: material.id,
            materialName: material.name,
            subject: question.subject,
            knowledgePoint: question.knowledgePoint,
            questionType: question.questionType,
            difficulty: question.difficulty,
            segments: question.segments,
            distillStatus: question.distillStatus,
            distillReviewed: question.distillReviewed,
            ai: question.distillResult
          }))
        },
        null,
        2
      ),
      'utf8'
    )
    logInfo('导出学科状态文件', {
      subject: cleanSubject || '全部',
      materials: materials.length,
      questions: allQuestions.length,
      folder
    })
    return {
      path: markdownPath,
      jsonPath,
      folder,
      subject: cleanSubject || '全部学科',
      materialCount: materials.length,
      pageCount,
      questionCount: allQuestions.length,
      doneCount: doneItems.length,
      reviewedCount,
      cardCount
    }
  })
}
