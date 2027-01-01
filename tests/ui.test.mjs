import { chromium } from 'playwright-core'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeMinimalPng } from '../scripts/minimal-png.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const rendererDir = path.join(projectRoot, 'out', 'renderer')
const artifactsDir = path.join(__dirname, 'artifacts')

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
]

let passed = 0
function check(name, condition, detail = '') {
  if (!condition) throw new Error(`断言失败: ${name}${detail ? ` — ${detail}` : ''}`)
  passed += 1
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
}

function findBrowser() {
  for (const candidate of EDGE_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('找不到可用的 Edge/Chrome 浏览器（用于无头渲染层测试）')
}

function createStaticServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf'
  }
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0])
      const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '')
      const target = path.join(rendererDir, relative)
      if (!target.startsWith(rendererDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream' })
      fs.createReadStream(target).pipe(res)
    } catch {
      res.writeHead(500)
      res.end('Server Error')
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

/** 在页面里注入一个与 preload 暴露的 window.api 形状一致的 mock 实现 */
function installMockApi(page, imageDataUrl) {
  return page.addInitScript(({ imageDataUrl: imageUrl }) => {
    const STORAGE_KEY = 'study-workbench-ui-mock-state'
    const emptyState = () => ({
      config: null,
      hasApiKey: false,
      nextId: 1,
      nextQuestionId: 1,
      nextCardId: 1,
      nextMessageId: 1,
      questions: {},
      cards: [],
      judgments: {},
      messages: {},
      currentQuestionId: null,
      subjects: [],
      nodes: [],
      knowledgeCards: [],
      nextSubjectId: 1,
      nextNodeId: 1,
      nextKnowledgeCardId: 1,
      materials: [],
      pages: {},
      segments: {},
      nextMaterialId: 1,
      nextPageId: 1,
      workspaceState: { mode: 'workbench', materialId: null, pageId: null }
    })
    const loadState = () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          return { ...emptyState(), ...parsed }
        }
      } catch {
        // ignore
      }
      return emptyState()
    }
    const state = loadState()
    const persist = () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    }

    const listeners = { chunk: new Set(), done: new Set(), error: new Set() }
    window.__mock = {
      lastChatPayload: null,
      requests: [],
      failNext: false,
      slowNext: false,
      pendingStop: null,
      openedUrls: [],
      openedDataDir: false,
      exportCalls: 0,
      lastSavedConfig: null,
      distillSegmentCalls: 0,
      distillAnalyzeCalls: 0,
      distillAnalyzePayloads: [],
      distillSegmentPayloads: [],
      distillContinuationCalls: 0,
      distillContinuationPayloads: [],
      distillSplitCalls: 0,
      distillMoveCalls: 0,
      lastDistillMove: null,
      distillGeometryCalls: 0,
      distillAppendCalls: 0,
      distillSaveAiCalls: 0,
      distillReviewCalls: 0,
      lastGeometry: null,
      lastAppend: null,
      distillSplitPageCalls: 0,
      lastSplitPage: null,
      distillExtractKnowledgeCalls: 0,
      lastExtract: null,
      moveNodeCalls: 0,
      segmentAsKnowledge: false,
      studyExportCalls: 0,
      stateExportCalls: 0,
      noContinuationMerge: false,
      failDistillContinuationNext: false,
      failDistillNext: false,
      failDistillSegmentNext: false,
      lastDistillExport: null,
      openedDistillExports: []
    }

    const materialPages = (materialId) =>
      Object.values(state.pages)
        .filter((page) => page.materialId === materialId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)

    const materialSummary = (material) => {
      const pages = materialPages(material.id)
      const pageIds = new Set(pages.map((page) => page.id))
      const qids = new Set()
      let done = 0
      for (const question of Object.values(state.questions)) {
        const segs = state.segments[question.id] || []
        if (segs.some((seg) => pageIds.has(seg.pageId))) {
          qids.add(question.id)
          if (question.distillStatus === 'done' && question.distillResult) done += 1
        }
      }
      return {
        id: material.id,
        name: material.name,
        subject: material.subject || '',
        createdAt: material.createdAt,
        updatedAt: material.updatedAt || material.createdAt,
        pageCount: pages.length,
        questionCount: qids.size,
        doneCount: done
      }
    }

    const toDistillQuestion = (question) => {
      const segs = (state.segments[question.id] || []).map((seg) => {
        const page = state.pages[seg.pageId]
        const pageNumber = page ? materialPages(question.materialId).findIndex((p) => p.id === page.id) + 1 : 0
        return { pageId: seg.pageId, pageNumber, bbox: [...seg.bbox] }
      })
      return {
        id: question.id,
        imageUrl: question.imageUrl,
        createdAt: question.createdAt,
        subject: question.subject || '',
        nodeId: question.nodeId ?? null,
        questionType: question.questionType || '',
        difficulty: question.difficulty ?? null,
        knowledgePoint: question.knowledgePoint || '',
        distillStatus: question.distillStatus || 'idle',
        distillError: question.distillError ?? null,
        distillResult: question.distillResult ? JSON.parse(JSON.stringify(question.distillResult)) : null,
        distillReviewed: Boolean(question.distillReviewed),
        materialId: question.materialId,
        segments: segs
      }
    }

    const snapshotFor = (materialId) => {
      const material = state.materials.find((item) => item.id === materialId)
      if (!material) throw new Error('资料不存在')
      const pages = materialPages(materialId).map((page) => ({ ...page }))
      const pageIds = new Set(pages.map((page) => page.id))
      const questions = Object.values(state.questions)
        .filter((q) => (state.segments[q.id] || []).some((seg) => pageIds.has(seg.pageId)))
        .map(toDistillQuestion)
      const pageOrder = new Map(pages.map((page, index) => [page.id, index]))
      questions.sort((a, b) => {
        const order = (q) => {
          if (!q.segments.length) return [999, 0, 0]
          const minIndex = Math.min(...q.segments.map((seg) => pageOrder.get(seg.pageId) ?? 999))
          const first = q.segments.find((seg) => pageOrder.get(seg.pageId) === minIndex)
          return [minIndex, first.bbox[1], first.bbox[0]]
        }
        const oa = order(a)
        const ob = order(b)
        return oa[0] - ob[0] || oa[1] - ob[1] || oa[2] - ob[2] || a.id - b.id
      })
      return { material: materialSummary(material), pages, questions }
    }

    const deleteQuestionInternal = (questionId) => {
      delete state.questions[questionId]
      delete state.segments[questionId]
      delete state.messages[questionId]
      for (const key of Object.keys(state.judgments)) {
        if (key.startsWith(`${questionId}:`)) delete state.judgments[key]
      }
      state.cards = state.cards.filter((card) => card.questionId !== questionId)
    }

    const publicConfig = () => ({
      baseUrl: state.config?.baseUrl || '',
      model: state.config?.model || '',
      hasApiKey: state.hasApiKey,
      configured: Boolean(state.config?.baseUrl && state.config?.model && state.hasApiKey),
      timeoutSec: state.config?.timeoutSec ?? 120,
      guidanceLevel: state.config?.guidanceLevel ?? 'step',
      temperature: state.config?.temperature ?? 0.7,
      maxHistoryMessages: state.config?.maxHistoryMessages ?? 20
    })

    window.api = {
      getConfig: async () => publicConfig(),
      saveConfig: async (input) => {
        window.__mock.lastSavedConfig = input
        state.config = {
          baseUrl: input.baseUrl,
          model: input.model,
          timeoutSec: input.timeoutSec ?? state.config?.timeoutSec ?? 120,
          guidanceLevel: input.guidanceLevel ?? state.config?.guidanceLevel ?? 'step',
          temperature: input.temperature ?? state.config?.temperature ?? 0.7,
          maxHistoryMessages: input.maxHistoryMessages ?? state.config?.maxHistoryMessages ?? 20
        }
        if (input.apiKey) state.hasApiKey = true
        persist()
        return publicConfig()
      },
      testConnection: async () => ({ ok: true, message: '连接成功（12 ms）', latencyMs: 12 }),
      pickImage: async () => ({ name: 'question.png', dataUrl: imageUrl }),
      createQuestion: async (input) => {
        const id = state.nextQuestionId++
        const question = {
          id,
          imageUrl: input.dataUrl,
          createdAt: new Date().toISOString(),
          hasSourceImage: Boolean(input.sourceDataUrl),
          subject: null,
          nodeId: null,
          distilled: false,
          questionType: null,
          difficulty: null,
          knowledgePoint: '',
          distillStatus: 'idle',
          distillError: null,
          distillResult: null,
          distillReviewed: false,
          materialId: null
        }
        state.questions[id] = question
        state.currentQuestionId = id
        persist()
        return { ...question }
      },
      updateQuestionImage: async (input) => {
        const question = state.questions[input.questionId]
        if (!question) throw new Error('题目不存在')
        question.imageUrl = input.dataUrl
        question.hasSourceImage = question.hasSourceImage || Boolean(input.sourceDataUrl)
        persist()
        return { ...question }
      },
      listQuestions: async () =>
        Object.values(state.questions)
          .sort((a, b) => b.id - a.id)
          .map((question) => ({
            id: question.id,
            imageUrl: question.imageUrl,
            createdAt: question.createdAt,
            judgmentCount: Object.keys(state.judgments).filter((key) => key.startsWith(`${question.id}:`)).length,
            errorCount: state.cards.filter((card) => card.questionId === question.id).length,
            subject: question.subject || null,
            nodeId: question.nodeId ?? null,
            distilled: Boolean((state.segments[question.id] || []).length),
            questionType: question.questionType ?? null
          })),
      getQuestionDetail: async (questionId) => {
        const question = state.questions[questionId]
        if (!question) throw new Error('题目不存在或已被删除')
        const judgments = {}
        for (const [key, value] of Object.entries(state.judgments)) {
          if (key.startsWith(`${questionId}:`)) judgments[key.split(':')[1]] = value
        }
        return {
          question: { ...question },
          judgments,
          messages: (state.messages[questionId] || []).map((message) => ({ ...message }))
        }
      },
      getSourceImage: async (questionId) => {
        const question = state.questions[questionId]
        if (!question || !question.hasSourceImage) return null
        return { name: 'question.png', dataUrl: imageUrl }
      },
      getCurrentQuestionId: async () => state.currentQuestionId,
      setCurrentQuestionId: async (questionId) => {
        state.currentQuestionId = questionId
        persist()
      },
      saveJudgment: async (input) => {
        state.judgments[`${input.questionId}:${input.optionLabel}`] = input.judgment
        persist()
        return {
          questionId: input.questionId,
          optionLabel: input.optionLabel,
          judgment: input.judgment,
          updatedAt: new Date().toISOString()
        }
      },
      saveError: async (input) => {
        const key = `${input.questionId}:${input.optionLabel}`
        if (!state.judgments[key]) state.judgments[key] = 'wrong'
        const existing = state.cards.find(
          (card) => card.questionId === input.questionId && card.optionLabel === input.optionLabel
        )
        const question = state.questions[input.questionId]
        const now = new Date().toISOString()
        const payload = {
          questionId: input.questionId,
          optionLabel: input.optionLabel,
          judgment: state.judgments[key],
          tags: input.tags,
          note: input.note,
          questionImageUrl: question ? question.imageUrl : '',
          createdAt: existing?.createdAt || now,
          updatedAt: now
        }
        let card
        if (existing) {
          Object.assign(existing, payload)
          card = existing
        } else {
          card = { id: state.nextCardId++, ...payload }
          state.cards.push(card)
        }
        persist()
        return { ...card }
      },
      deleteErrorCard: async (cardId) => {
        const index = state.cards.findIndex((card) => card.id === cardId)
        if (index === -1) return false
        state.cards.splice(index, 1)
        persist()
        return true
      },
      listErrorCards: async () =>
        [...state.cards]
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
          .map((card) => ({ ...card })),
      openExternal: async (url) => {
        window.__mock.openedUrls.push(url)
      },
      openDataDir: async () => {
        window.__mock.openedDataDir = true
      },
      exportBackup: async () => {
        window.__mock.exportCalls += 1
        return { path: 'D:\\StudyWorkbench-backups\\mock-backup.zip', size: 2048 }
      },
      importBackup: async () => ({ restored: false, message: '已取消导入' }),
      exportStudyMarkdown: async () => {
        window.__mock.studyExportCalls += 1
        return {
          path: 'D:\\StudyWorkbench-backups\\mock-exports\\学习总结-mock\\知识库与错题.md',
          folder: 'D:\\StudyWorkbench-backups\\mock-exports\\学习总结-mock',
          cardCount: 2,
          errorCount: 0,
          questionCount: 1
        }
      },
      getKnowledgeSnapshot: async () => ({
        subjects: state.subjects.map((item) => ({ ...item })),
        nodes: state.nodes.map((item) => ({ ...item })),
        cards: state.knowledgeCards
          .slice()
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
          .map((item) => ({ ...item })),
        questions: Object.values(state.questions)
          .sort((a, b) => b.id - a.id)
          .map((question) => ({
            id: question.id,
            imageUrl: question.imageUrl,
            createdAt: question.createdAt,
            judgmentCount: Object.keys(state.judgments).filter((key) => key.startsWith(`${question.id}:`)).length,
            errorCount: state.cards.filter((card) => card.questionId === question.id).length,
            subject: question.subject || null,
            nodeId: question.nodeId ?? null,
            distilled: Boolean((state.segments[question.id] || []).length),
            questionType: question.questionType ?? null
          }))
      }),
      createSubject: async (name) => {
        const subject = { id: state.nextSubjectId++, name, createdAt: new Date().toISOString() }
        state.subjects.push(subject)
        persist()
        return { ...subject }
      },
      renameSubject: async (id, name) => {
        const subject = state.subjects.find((item) => item.id === id)
        if (!subject) throw new Error('学科不存在')
        const oldName = subject.name
        subject.name = name
        for (const question of Object.values(state.questions)) {
          if (question.subject === oldName) question.subject = name
        }
        persist()
        return { ...subject }
      },
      deleteSubject: async (id) => {
        const subject = state.subjects.find((item) => item.id === id)
        if (!subject) return false
        const nodeIds = state.nodes.filter((node) => node.subjectId === id).map((node) => node.id)
        state.subjects = state.subjects.filter((item) => item.id !== id)
        state.nodes = state.nodes.filter((node) => node.subjectId !== id)
        for (const question of Object.values(state.questions)) {
          if (question.subject === subject.name) question.subject = null
          if (nodeIds.includes(question.nodeId)) question.nodeId = null
        }
        for (const card of state.knowledgeCards) {
          if (nodeIds.includes(card.nodeId)) card.nodeId = null
        }
        persist()
        return true
      },
      createKnowledgeNode: async (input) => {
        const node = {
          id: state.nextNodeId++,
          subjectId: input.subjectId,
          parentId: input.parentId ?? null,
          title: input.title,
          kind: 'knowledge',
          sortOrder: 1,
          createdAt: new Date().toISOString()
        }
        state.nodes.push(node)
        persist()
        return { ...node }
      },
      renameKnowledgeNode: async (id, title) => {
        const node = state.nodes.find((item) => item.id === id)
        if (!node) throw new Error('节点不存在')
        node.title = title
        persist()
        return { ...node }
      },
      deleteKnowledgeNode: async (id) => {
        const ids = new Set([id])
        let changed = true
        while (changed) {
          changed = false
          for (const node of state.nodes) {
            if (node.parentId != null && ids.has(node.parentId) && !ids.has(node.id)) {
              ids.add(node.id)
              changed = true
            }
          }
        }
        state.nodes = state.nodes.filter((node) => !ids.has(node.id))
        for (const question of Object.values(state.questions)) {
          if (ids.has(question.nodeId)) question.nodeId = null
        }
        for (const card of state.knowledgeCards) {
          if (ids.has(card.nodeId)) card.nodeId = null
        }
        persist()
        return true
      },
      moveKnowledgeNode: async (id, direction) => {
        window.__mock.moveNodeCalls += 1
        const node = state.nodes.find((item) => item.id === id)
        if (!node) throw new Error('节点不存在')
        if (direction !== -1 && direction !== 1) throw new Error('移动方向无效')
        const siblings = state.nodes
          .filter((item) => item.subjectId === node.subjectId && (item.parentId ?? null) === (node.parentId ?? null))
          .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        const index = siblings.findIndex((item) => item.id === id)
        const targetIndex = index + direction
        if (index === -1 || targetIndex < 0 || targetIndex >= siblings.length) return state.nodes.map((item) => ({ ...item }))
        const order = siblings.map((item) => item.id)
        const moved = order[index]
        order[index] = order[targetIndex]
        order[targetIndex] = moved
        order.forEach((nodeId, idx) => {
          const target = state.nodes.find((item) => item.id === nodeId)
          if (target) target.sortOrder = idx + 1
        })
        persist()
        return state.nodes.map((item) => ({ ...item }))
      },
      createKnowledgeCard: async (input) => {
        const question = state.questions[input.sourceQuestionId]
        const now = new Date().toISOString()
        const card = {
          id: state.nextKnowledgeCardId++,
          nodeId: input.nodeId ?? null,
          title: input.title,
          content: input.content,
          isMarked: Boolean(input.isMarked),
          sourceQuestionId: input.sourceQuestionId ?? null,
          sourceQuestionImageUrl: question ? question.imageUrl : null,
          reviewCount: 0,
          lastReviewedAt: null,
          nextReviewAt: null,
          createdAt: now,
          updatedAt: now
        }
        state.knowledgeCards.push(card)
        persist()
        return { ...card }
      },
      updateKnowledgeCard: async (id, patch) => {
        const card = state.knowledgeCards.find((item) => item.id === id)
        if (!card) throw new Error('知识卡不存在')
        Object.assign(card, patch, { updatedAt: new Date().toISOString() })
        persist()
        return { ...card }
      },
      deleteKnowledgeCard: async (id) => {
        const index = state.knowledgeCards.findIndex((item) => item.id === id)
        if (index === -1) return false
        state.knowledgeCards.splice(index, 1)
        persist()
        return true
      },
      generateKnowledgeCards: async () => {
        window.__mock.generateCalls = (window.__mock.generateCalls || 0) + 1
        return {
          cards: [
            {
              title: '电化学解题步骤',
              content: '### 适用信号\n遇到电化学选择题时使用。\n\n### 做法\n先判断装置类型，再写电极反应。\n\n### 易错点\n忘记写介质。'
            },
            {
              title: '沉淀溶解平衡易错点',
              content: '### 适用信号\n看到沉淀转化问题时使用。\n\n### 易错点\n忽略同离子效应。'
            }
          ]
        }
      },
      setQuestionOrganization: async (input) => {
        const question = state.questions[input.questionId]
        if (!question) throw new Error('题目不存在')
        if (input.nodeId != null) {
          const node = state.nodes.find((item) => item.id === input.nodeId)
          const subject = node ? state.subjects.find((item) => item.id === node.subjectId) : null
          question.subject = subject ? subject.name : input.subject
          question.nodeId = input.nodeId
        } else {
          question.subject = input.subject
          question.nodeId = null
        }
        persist()
      },
      reviewKnowledgeCard: async (input) => {
        const card = state.knowledgeCards.find((item) => item.id === input.cardId)
        if (!card) throw new Error('知识卡不存在')
        card.reviewCount = (card.reviewCount || 0) + 1
        const now = new Date()
        card.lastReviewedAt = now.toISOString()
        card.nextReviewAt = new Date(now.getTime() + 86400000).toISOString()
        card.updatedAt = now.toISOString()
        persist()
        return { ...card }
      },
      getWorkspaceState: async () => ({ ...state.workspaceState }),
      setWorkspaceState: async (patch) => {
        const next = { ...state.workspaceState, ...patch }
        if (patch.materialId !== undefined && patch.pageId === undefined) next.pageId = null
        if (next.materialId != null && !state.materials.some((item) => item.id === next.materialId)) {
          next.materialId = null
          next.pageId = null
        }
        if (next.pageId != null) {
          const page = state.pages[next.pageId]
          if (!page || page.materialId !== next.materialId) next.pageId = null
        }
        state.workspaceState = next
        persist()
        return { ...next }
      },
      listMaterials: async () => state.materials.map(materialSummary),
      createMaterial: async (input) => {
        const now = new Date().toISOString()
        const material = {
          id: state.nextMaterialId++,
          name: input.name,
          subject: input.subject || '',
          createdAt: now,
          updatedAt: now
        }
        state.materials.push(material)
        persist()
        return materialSummary(material)
      },
      updateMaterial: async (input) => {
        const material = state.materials.find((item) => item.id === input.id)
        if (!material) throw new Error('资料不存在')
        if (input.name !== undefined) material.name = input.name
        if (input.subject !== undefined) material.subject = input.subject
        material.updatedAt = new Date().toISOString()
        persist()
        return materialSummary(material)
      },
      deleteMaterial: async (materialId) => {
        const material = state.materials.find((item) => item.id === materialId)
        if (!material) return false
        const pageIds = new Set(Object.values(state.pages).filter((p) => p.materialId === materialId).map((p) => p.id))
        for (const q of Object.values(state.questions)) {
          if ((state.segments[q.id] || []).some((seg) => pageIds.has(seg.pageId))) deleteQuestionInternal(q.id)
        }
        for (const page of Object.values(state.pages)) {
          if (page.materialId === materialId) delete state.pages[page.id]
        }
        state.materials = state.materials.filter((item) => item.id !== materialId)
        if (state.workspaceState.materialId === materialId) {
          state.workspaceState.materialId = null
          state.workspaceState.pageId = null
        }
        persist()
        return true
      },
      getMaterialSnapshot: async (materialId) => snapshotFor(materialId),
      distillAddPage: async (input) => {
        const material = state.materials.find((item) => item.id === input.materialId)
        if (!material) throw new Error('资料不存在')
        const existing = materialPages(input.materialId)
        const page = {
          id: state.nextPageId++,
          materialId: input.materialId,
          imageUrl: input.dataUrl,
          originalName: input.originalName || 'page.png',
          width: input.width ?? null,
          height: input.height ?? null,
          createdAt: new Date().toISOString(),
          processedAt: null,
          pageType: null,
          note: null,
          lastError: null,
          sortOrder: existing.length + 1
        }
        state.pages[page.id] = page
        persist()
        return { ...page }
      },
      distillUpdatePage: async (input) => {
        const page = state.pages[input.pageId]
        if (!page || page.materialId !== input.materialId) throw new Error('页面不存在')
        for (const key of ['processedAt', 'pageType', 'note', 'lastError']) {
          if (input[key] !== undefined) page[key] = input[key]
        }
        persist()
        return { ...page }
      },
      distillDeletePage: async (input) => {
        const page = state.pages[input.pageId]
        if (!page || page.materialId !== input.materialId) throw new Error('页面不存在')
        let deletedQuestions = 0
        for (const q of Object.values(state.questions)) {
          if ((state.segments[q.id] || []).some((seg) => seg.pageId === page.id)) {
            deleteQuestionInternal(q.id)
            deletedQuestions += 1
          }
        }
        delete state.pages[page.id]
        persist()
        return { deletedQuestions }
      },
      distillCreateQuestion: async (input) => {
        const firstPage = state.pages[input.segments[0]?.pageId]
        const material = firstPage ? state.materials.find((item) => item.id === firstPage.materialId) : null
        if (!material || material.id !== input.materialId) throw new Error('题目片段与资料不匹配')
        for (const seg of input.segments) {
          const page = state.pages[seg.pageId]
          if (!page || page.materialId !== input.materialId) throw new Error('题目片段必须来自同一份资料')
        }
        const id = state.nextQuestionId++
        const c = input.classification || {}
        const question = {
          id,
          imageUrl: input.dataUrl,
          createdAt: new Date().toISOString(),
          hasSourceImage: false,
          subject: String(c.subject || '').trim() || material.subject || null,
          nodeId: null,
          distilled: true,
          questionType: c.questionType || null,
          difficulty: c.difficulty ?? null,
          knowledgePoint: c.knowledgePoint || '',
          distillStatus: 'idle',
          distillError: null,
          distillResult: null,
          distillReviewed: false,
          materialId: input.materialId
        }
        state.questions[id] = question
        state.segments[id] = input.segments.map((seg) => ({ pageId: seg.pageId, bbox: [...seg.bbox] }))
        persist()
        return toDistillQuestion(question)
      },
      distillUpdateQuestion: async (input) => {
        const question = state.questions[input.questionId]
        if (!question || !(state.segments[question.id] || []).length) throw new Error('题目不存在或不是蒸馏题')
        const patch = input.patch || {}
        if (patch.subject !== undefined) question.subject = patch.subject || null
        if (patch.knowledgePoint !== undefined) question.knowledgePoint = patch.knowledgePoint
        if (patch.questionType !== undefined) question.questionType = patch.questionType || null
        if (patch.difficulty !== undefined) question.difficulty = patch.difficulty
        persist()
        return toDistillQuestion(question)
      },
      distillDeleteQuestion: async (questionId) => {
        const question = state.questions[questionId]
        if (!question || !(state.segments[questionId] || []).length) return false
        deleteQuestionInternal(questionId)
        persist()
        return true
      },
      distillMergeQuestions: async (input) => {
        const current = state.questions[input.currentQuestionId]
        const target = state.questions[input.targetQuestionId]
        if (!current || !target || !(state.segments[current.id] || []).length || !(state.segments[target.id] || []).length) {
          throw new Error('要合并的题目不存在')
        }
        if (current.materialId !== input.materialId || target.materialId !== input.materialId) {
          throw new Error('只能合并同一份资料里的题目')
        }
        current.imageUrl = input.dataUrl
        current.distillStatus = 'idle'
        current.distillError = null
        current.distillResult = null
        current.distillReviewed = false
        state.segments[current.id] = [...state.segments[current.id], ...state.segments[target.id]]
        deleteQuestionInternal(target.id)
        persist()
        return toDistillQuestion(current)
      },
      distillSplitQuestion: async (input) => {
        window.__mock.distillSplitCalls += 1
        const question = state.questions[input.questionId]
        const segs = question ? state.segments[question.id] || [] : []
        if (!question || !segs.length) throw new Error('题目不存在或不是蒸馏题')
        if (segs.length < 2) throw new Error('只有合并过的跨页题才能拆分')
        if (!Array.isArray(input.pieces) || input.pieces.length !== segs.length) {
          throw new Error('拆分图片数量与题目片段数量不一致')
        }
        const now = new Date().toISOString()
        const copy = {
          subject: question.subject,
          nodeId: question.nodeId,
          questionType: question.questionType,
          difficulty: question.difficulty,
          knowledgePoint: question.knowledgePoint
        }
        question.imageUrl = input.pieces[0].dataUrl
        question.distillStatus = 'idle'
        question.distillError = null
        question.distillResult = null
        question.distillReviewed = false
        state.segments[question.id] = [segs[0]]
        const created = []
        for (let i = 1; i < segs.length; i += 1) {
          const id = state.nextQuestionId++
          const newQuestion = {
            id,
            imageUrl: input.pieces[i].dataUrl,
            createdAt: now,
            hasSourceImage: false,
            subject: copy.subject || null,
            nodeId: copy.nodeId ?? null,
            distilled: true,
            questionType: copy.questionType || null,
            difficulty: copy.difficulty ?? null,
            knowledgePoint: copy.knowledgePoint || '',
            distillStatus: 'idle',
            distillError: null,
            distillResult: null,
            distillReviewed: false,
            materialId: question.materialId
          }
          state.questions[id] = newQuestion
          state.segments[id] = [segs[i]]
          created.push(toDistillQuestion(newQuestion))
        }
        persist()
        return { kept: toDistillQuestion(question), created }
      },
      distillMovePage: async (input) => {
        window.__mock.distillMoveCalls += 1
        window.__mock.lastDistillMove = { ...input }
        const pages = materialPages(input.materialId)
        const index = pages.findIndex((page) => page.id === input.pageId)
        if (index === -1) throw new Error('页面不存在')
        if (input.direction !== -1 && input.direction !== 1) throw new Error('移动方向无效')
        const targetIndex = index + input.direction
        if (targetIndex < 0 || targetIndex >= pages.length) return pages.map((page) => ({ ...page }))
        const targetPageId = pages[targetIndex].id
        const hasCross = Object.values(state.questions).some((q) => {
          const segs = state.segments[q.id] || []
          const pageIds = new Set(segs.map((seg) => seg.pageId))
          return pageIds.size > 1 && (pageIds.has(input.pageId) || pageIds.has(targetPageId))
        })
        if (hasCross) throw new Error('该页上存在跨页合并题，暂不能移动页面；请先拆分跨页题或删除它')
        const order = pages.map((page) => page.id)
        const moved = order[index]
        order[index] = order[targetIndex]
        order[targetIndex] = moved
        order.forEach((id, idx) => {
          state.pages[id].sortOrder = idx + 1
        })
        const material = state.materials.find((item) => item.id === input.materialId)
        if (material) material.updatedAt = new Date().toISOString()
        persist()
        return materialPages(input.materialId).map((page) => ({ ...page }))
      },
      distillSegmentPage: async (input) => {
        window.__mock.distillSegmentCalls += 1
        window.__mock.distillSegmentPayloads.push({
          materialId: input.materialId,
          pageId: input.pageId,
          pageNumber: input.pageNumber,
          subjectHint: input.subjectHint,
          imagePrefix: String(input.imageDataUrl).slice(0, 30)
        })
        if (window.__mock.failDistillSegmentNext) {
          window.__mock.failDistillSegmentNext = false
          throw new Error('模拟的切题失败')
        }
        if (window.__mock.segmentAsKnowledge) {
          window.__mock.segmentAsKnowledge = false
          return { pageType: 'knowledge', note: '本页为知识讲解页', questions: [] }
        }
        if (input.pageNumber === 1) {
          return {
            pageType: 'question',
            note: '页面底部题目可能延续到下一页',
            questions: [
              {
                number: '1',
                bbox: [0.04, 0.04, 0.96, 0.42],
                subject: '化学',
                knowledgePoint: '原电池',
                questionType: '选择题',
                difficulty: 2,
                confidence: 0.9
              },
              {
                number: '2',
                bbox: [0.04, 0.46, 0.96, 0.97],
                subject: '化学',
                knowledgePoint: '电极反应',
                questionType: '选择题',
                difficulty: 3,
                confidence: 0.85
              }
            ]
          }
        }
        if (input.pageNumber === 2) {
          return {
            pageType: 'question',
            note: '',
            questions: [
              {
                number: '2',
                bbox: [0.04, 0.04, 0.96, 0.36],
                subject: '化学',
                knowledgePoint: '电极反应',
                questionType: '选择题',
                difficulty: 3,
                confidence: 0.8
              },
              {
                number: '3',
                bbox: [0.04, 0.42, 0.96, 0.95],
                subject: '化学',
                knowledgePoint: '电解池',
                questionType: '填空题',
                difficulty: 3,
                confidence: 0.8
              }
            ]
          }
        }
        return { pageType: 'knowledge', note: '本页为知识讲解页', questions: [] }
      },
      distillAnalyzeQuestion: async (input) => {
        window.__mock.distillAnalyzeCalls += 1
        window.__mock.distillAnalyzePayloads.push({
          questionId: input.questionId,
          imagePrefix: input.imageDataUrl ? String(input.imageDataUrl).slice(0, 30) : ''
        })
        const question = state.questions[input.questionId]
        if (!question || !(state.segments[question.id] || []).length) throw new Error('题目不存在或不是蒸馏题')
        if (window.__mock.failDistillNext) {
          window.__mock.failDistillNext = false
          question.distillStatus = 'error'
          question.distillError = '模拟的蒸馏失败'
          question.distillReviewed = false
          persist()
          throw new Error('模拟的蒸馏失败')
        }
        const result = {
          subject: '化学',
          knowledgePoint: '原电池',
          questionType: '选择题',
          difficulty: 3,
          answer: 'B',
          strategy: '先判断装置类型，再写出电极反应。',
          steps: ['判断装置类型为原电池。', '写出负极反应并检查介质。'],
          pitfalls: ['容易忽略介质参与反应。'],
          knowledgeCards: [
            {
              title: '原电池解题步骤',
              content: '### 适用信号\n遇到原电池题。\n\n### 做法\n先判断装置类型。'
            }
          ],
          confidence: 0.88
        }
        question.subject = result.subject || question.subject
        question.knowledgePoint = result.knowledgePoint || question.knowledgePoint || ''
        question.questionType = result.questionType || question.questionType
        question.difficulty = result.difficulty
        question.distillStatus = 'done'
        question.distillError = null
        question.distillReviewed = false
        question.distillResult = {
          answer: result.answer,
          strategy: result.strategy,
          steps: result.steps,
          pitfalls: result.pitfalls,
          knowledgeCards: result.knowledgeCards,
          confidence: result.confidence,
          model: state.config?.model || 'mock-vision-model',
          solvedAt: new Date().toISOString()
        }
        persist()
        return toDistillQuestion(question)
      },
      distillCheckContinuation: async (input) => {
        window.__mock.distillContinuationCalls += 1
        window.__mock.distillContinuationPayloads.push({
          materialId: input.materialId,
          fromPageNumber: input.fromPageNumber,
          prevQuestionId: input.prevQuestionId,
          nextQuestionId: input.nextQuestionId,
          prevPrefix: String(input.prevImageDataUrl).slice(0, 30),
          nextPrefix: String(input.nextImageDataUrl).slice(0, 30),
          prevPageNote: input.prevPageNote,
          nextPageNote: input.nextPageNote,
          prevKnowledgePoint: input.prevKnowledgePoint,
          nextKnowledgePoint: input.nextKnowledgePoint
        })
        if (window.__mock.failDistillContinuationNext) {
          window.__mock.failDistillContinuationNext = false
          throw new Error('模拟的续题判定失败')
        }
        if (window.__mock.noContinuationMerge) {
          return {
            sameQuestion: false,
            confidence: 0.9,
            reason: '下一页顶部出现新的题号，属于另一道题',
            suggestedKnowledgePoint: ''
          }
        }
        return {
          sameQuestion: true,
          confidence: 0.88,
          reason: '下一页顶部没有新题号，选项接续上一页底部',
          suggestedKnowledgePoint: '电极反应'
        }
      },
      distillUpdateGeometry: async (input) => {
        window.__mock.distillGeometryCalls += 1
        window.__mock.lastGeometry = {
          questionId: input.questionId,
          segmentIndex: input.segmentIndex,
          bbox: [...input.bbox],
          dataUrlPrefix: String(input.dataUrl).slice(0, 30)
        }
        const question = state.questions[input.questionId]
        const segs = question ? state.segments[question.id] || [] : []
        if (!question || !segs[input.segmentIndex]) throw new Error('题目片段不存在')
        segs[input.segmentIndex].bbox = [...input.bbox]
        question.imageUrl = input.dataUrl
        question.distillStatus = 'idle'
        question.distillError = null
        question.distillResult = null
        question.distillReviewed = false
        persist()
        return toDistillQuestion(question)
      },
      distillAppendSegment: async (input) => {
        window.__mock.distillAppendCalls += 1
        window.__mock.lastAppend = {
          questionId: input.questionId,
          pageId: input.pageId,
          bbox: [...input.bbox],
          dataUrlPrefix: String(input.dataUrl).slice(0, 30)
        }
        const question = state.questions[input.questionId]
        const page = state.pages[input.pageId]
        if (!question || !page) throw new Error('题目或页面不存在')
        if (page.materialId !== question.materialId) throw new Error('只能添加同一份资料的页面区域')
        state.segments[question.id] = [...(state.segments[question.id] || []), { pageId: input.pageId, bbox: [...input.bbox] }]
        question.imageUrl = input.dataUrl
        question.distillStatus = 'idle'
        question.distillError = null
        question.distillResult = null
        question.distillReviewed = false
        persist()
        return toDistillQuestion(question)
      },
      distillSaveAiResult: async (input) => {
        window.__mock.distillSaveAiCalls += 1
        const question = state.questions[input.questionId]
        if (!question || !question.distillResult) {
          throw new Error('这道题还没有 AI 结果可编辑；请先运行「AI 做题+分类」')
        }
        const prev = question.distillResult
        const patch = input.patch || {}
        question.distillResult = {
          ...prev,
          answer: patch.answer !== undefined ? patch.answer : prev.answer,
          strategy: patch.strategy !== undefined ? patch.strategy : prev.strategy,
          steps: patch.steps !== undefined ? patch.steps : prev.steps,
          pitfalls: patch.pitfalls !== undefined ? patch.pitfalls : prev.pitfalls,
          knowledgeCards: patch.knowledgeCards !== undefined ? patch.knowledgeCards : prev.knowledgeCards
        }
        question.distillStatus = 'done'
        question.distillError = null
        question.distillReviewed = true
        persist()
        return toDistillQuestion(question)
      },
      distillMarkReviewed: async (input) => {
        window.__mock.distillReviewCalls += 1
        const question = state.questions[input.questionId]
        if (!question || !question.distillResult) {
          throw new Error('这道题还没有 AI 结果可核对；请先运行「AI 做题+分类」')
        }
        question.distillReviewed = Boolean(input.reviewed)
        persist()
        return toDistillQuestion(question)
      },
      distillSplitPage: async (input) => {
        window.__mock.distillSplitPageCalls += 1
        window.__mock.lastSplitPage = {
          materialId: input.materialId,
          pageId: input.pageId,
          leftPrefix: String(input.left.dataUrl).slice(0, 30),
          rightPrefix: String(input.right.dataUrl).slice(0, 30),
          leftWidth: input.left.width,
          rightWidth: input.right.width
        }
        const pages = materialPages(input.materialId)
        const index = pages.findIndex((page) => page.id === input.pageId)
        if (index === -1) throw new Error('页面不存在')
        let deletedQuestions = 0
        for (const q of Object.values(state.questions)) {
          if ((state.segments[q.id] || []).some((seg) => seg.pageId === input.pageId)) {
            deleteQuestionInternal(q.id)
            deletedQuestions += 1
          }
        }
        const oldPage = pages[index]
        const leftId = state.nextPageId++
        const rightId = state.nextPageId++
        const now = new Date().toISOString()
        state.pages[leftId] = {
          id: leftId,
          materialId: input.materialId,
          imageUrl: input.left.dataUrl,
          originalName: `${oldPage.originalName || 'page'}（左半）`,
          width: input.left.width ?? null,
          height: input.left.height ?? null,
          createdAt: now,
          processedAt: null,
          pageType: null,
          note: null,
          lastError: null,
          sortOrder: 0
        }
        state.pages[rightId] = {
          id: rightId,
          materialId: input.materialId,
          imageUrl: input.right.dataUrl,
          originalName: `${oldPage.originalName || 'page'}（右半）`,
          width: input.right.width ?? null,
          height: input.right.height ?? null,
          createdAt: now,
          processedAt: null,
          pageType: null,
          note: null,
          lastError: null,
          sortOrder: 0
        }
        delete state.pages[oldPage.id]
        const pageIds = materialPages(input.materialId).map((page) => page.id)
        const withoutOld = pageIds.filter((id) => id !== oldPage.id)
        const base = withoutOld.filter((id) => id !== leftId && id !== rightId)
        const insertAt = Math.min(index, base.length)
        const order = [...base.slice(0, insertAt), leftId, rightId, ...base.slice(insertAt)]
        order.forEach((pageId, idx) => {
          state.pages[pageId].sortOrder = idx + 1
        })
        persist()
        return {
          pages: materialPages(input.materialId).map((page) => ({ ...page })),
          deletedQuestions,
          leftPageId: leftId,
          rightPageId: rightId
        }
      },
      distillExtractKnowledge: async (input) => {
        window.__mock.distillExtractKnowledgeCalls += 1
        window.__mock.lastExtract = {
          materialId: input.materialId,
          pageId: input.pageId,
          imagePrefix: String(input.imageDataUrl || '').slice(0, 30)
        }
        return {
          title: '原电池知识梳理',
          summary: '本页讲解原电池的构成、电极反应与电子流向。',
          cards: [
            {
              title: '原电池构成',
              content: '### 适用信号\n遇到原电池判断题。\n\n### 核心内容\n负极失电子，正极得电子。'
            },
            {
              title: '电极反应书写',
              content: '### 做法\n先判断装置类型，再写电极反应。\n\n### 易错点\n注意介质参与。'
            }
          ],
          confidence: 0.9
        }
      },
      distillExport: async (materialId) => {
        const snap = snapshotFor(materialId)
        if (snap.questions.length === 0) throw new Error('还没有题目，无法导出。请先上传整页并切题。')
        const unprocessed = snap.questions.filter((q) => !q.distillResult).length
        const folder = `D:\\StudyWorkbench-backups\\mock-exports\\蒸馏结果-${snap.material.name}-mock`
        window.__mock.lastDistillExport = { materialId, count: snap.questions.length, unprocessed, folder }
        return {
          folder,
          markdownPath: `${folder}\\思路过程.md`,
          jsonPath: `${folder}\\思路过程.json`,
          count: snap.questions.length,
          unprocessed
        }
      },
      distillExportStateFile: async (subject) => {
        window.__mock.stateExportCalls += 1
        const folder = 'D:\\StudyWorkbench-backups\\mock-exports\\学科状态-化学-mock'
        return {
          path: `${folder}\\学科状态.md`,
          jsonPath: `${folder}\\学科状态.json`,
          folder,
          subject: subject || '全部学科',
          materialCount: 1,
          pageCount: 2,
          questionCount: 4,
          doneCount: 4,
          reviewedCount: 1,
          cardCount: 4
        }
      },
      distillOpenExport: async (folder) => {
        window.__mock.openedDistillExports.push(folder)
      },
      sendChat: async (payload) => {
        window.__mock.lastChatPayload = payload
        window.__mock.requests.push(payload)
        if (window.__mock.slowNext) {
          window.__mock.slowNext = false
          window.__mock.pendingStop = { requestId: payload.requestId }
          return { accepted: true }
        }
        setTimeout(() => {
          if (window.__mock.failNext) {
            window.__mock.failNext = false
            listeners.error.forEach((cb) => cb({ requestId: payload.requestId, message: '模拟的 AI 接口错误' }))
            return
          }
          const pieces = [
            '先别急，',
            '我们一起看题干。',
            '你能先说说题目问的是什么吗？',
            '\n\n**A 要判断的是**：\\(c(\\mathrm{OH^-})\\) 是多少？',
            '\n\n参考：[示例链接](https://example.com/guide)'
          ]
          for (const piece of pieces) {
            listeners.chunk.forEach((cb) => cb({ requestId: payload.requestId, delta: piece }))
          }
          const questionId = payload.questionId
          const lastUser = payload.messages[payload.messages.length - 1]
          const now = new Date().toISOString()
          if (!state.messages[questionId]) state.messages[questionId] = []
          state.messages[questionId].push({
            id: state.nextMessageId++,
            role: 'user',
            content: lastUser.content,
            guidanceLevel: payload.guidanceLevel || 'step',
            createdAt: now
          })
          state.messages[questionId].push({
            id: state.nextMessageId++,
            role: 'assistant',
            content: pieces.join(''),
            guidanceLevel: payload.guidanceLevel || 'step',
            createdAt: now
          })
          persist()
          listeners.done.forEach((cb) => cb({ requestId: payload.requestId }))
        }, 20)
        return { accepted: true }
      },
      stopChat: async (requestId) => {
        const pending = window.__mock.pendingStop
        if (!pending || pending.requestId !== requestId) return false
        window.__mock.pendingStop = null
        listeners.done.forEach((cb) => cb({ requestId, aborted: true }))
        return true
      },
      onChatChunk: (cb) => {
        listeners.chunk.add(cb)
        return () => listeners.chunk.delete(cb)
      },
      onChatDone: (cb) => {
        listeners.done.add(cb)
        return () => listeners.done.delete(cb)
      },
      onChatError: (cb) => {
        listeners.error.add(cb)
        return () => listeners.error.delete(cb)
      }
    }
  }, { imageDataUrl })
}

async function main() {
  if (!fs.existsSync(path.join(rendererDir, 'index.html'))) {
    throw new Error('找不到 out/renderer/index.html，请先运行 npm run build')
  }
  fs.mkdirSync(artifactsDir, { recursive: true })
  const uploadTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-ui-distill-'))
  const distillPage1File = path.join(uploadTempDir, 'page-01.png')
  const distillPage2File = path.join(uploadTempDir, 'page-02.png')
  const distillPage3File = path.join(uploadTempDir, 'page-03.png')
  fs.writeFileSync(distillPage1File, makeMinimalPng(700, 1000))
  fs.writeFileSync(distillPage2File, makeMinimalPng(700, 1050))
  fs.writeFileSync(distillPage3File, makeMinimalPng(700, 1000))

  const imageDataUrl = `data:image/png;base64,${makeMinimalPng(620, 980).toString('base64')}`
  const { server, port } = await createStaticServer()
  const browser = await chromium.launch({ executablePath: findBrowser(), headless: true })
  let page = null

  try {
    const [viewportWidth, viewportHeight] = (process.env.UI_VIEWPORT || '1440x900')
      .split('x')
      .map((value) => Number(value) || 0)
    const context = await browser.newContext({
      viewport: {
        width: viewportWidth || 1440,
        height: viewportHeight || 900
      }
    })
    page = await context.newPage()
    // 等待弹窗/Toast 入场动画结束再截图，保证视觉审查产物稳定
    const snap = async (file) => {
      await page.waitForTimeout(280)
      await page.screenshot({ path: path.join(artifactsDir, file) })
    }
    page.on('pageerror', (error) => console.log(`[pageerror] ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') console.log(`[renderer:error] ${message.text()}`)
    })
    await installMockApi(page, imageDataUrl)

    await page.goto(`http://127.0.0.1:${port}/`)

    // 1. 首次启动：设置 + 测试连接
    await page.locator('.settings-modal').waitFor({ state: 'visible', timeout: 15_000 })
    check('首次启动弹出首次配置窗口', true)
    await snap('ui-01-first-run.png')

    const settingsInputs = page.locator('.settings-modal input')
    await settingsInputs.nth(0).fill('https://api.example.com/v1')
    await settingsInputs.nth(1).fill('mock-vision-model')
    await settingsInputs.nth(2).fill('test-key-123')
    await page.getByRole('button', { name: '测试连接' }).click()
    await page.locator('.test-result.ok').waitFor({ state: 'visible', timeout: 10_000 })
    check('设置窗口的「测试连接」可用', (await page.locator('.test-result.ok').innerText()).includes('连接成功'))
    await snap('ui-12-settings.png')
    await page.locator('.settings-modal button[type="submit"]').click()
    await page.locator('.settings-modal').waitFor({ state: 'hidden' })
    await page.locator('.model-status.ok').waitFor({ state: 'visible' })
    check('保存设置后显示模型已配置', (await page.locator('.model-status').innerText()).includes('mock-vision-model'))
    await snap('ui-21-empty-workbench.png')
    const firstSavedConfig = await page.evaluate(() => window.__mock.lastSavedConfig)
    check(
      '保存设置包含温度与历史消息上限默认值',
      firstSavedConfig.temperature === 0.7 && firstSavedConfig.maxHistoryMessages === 20,
      JSON.stringify(firstSavedConfig)
    )

    // 2. 上传 + 框选裁剪
    await page.getByRole('button', { name: '选择图片' }).click()
    await page.locator('.crop-modal').waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const img = document.querySelector('.crop-stage img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    const stageBox = await page.locator('.crop-stage').boundingBox()
    check('框选弹窗显示原图', Boolean(stageBox && stageBox.width > 100 && stageBox.height > 100))
    await snap('ui-02-crop-dialog.png')

    await page.mouse.move(stageBox.x + 40, stageBox.y + 30)
    await page.mouse.down()
    await page.mouse.move(stageBox.x + stageBox.width - 40, stageBox.y + stageBox.height - 30, { steps: 12 })
    await page.mouse.up()
    await page.locator('.crop-selection').waitFor({ state: 'visible' })
    await snap('ui-03-crop-selected.png')

    await page.getByRole('button', { name: '确认裁剪' }).click()
    await page.locator('.question-image').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('.crop-modal').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => {
      const img = document.querySelector('.question-image')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    const croppedSize = await page.locator('.question-image').evaluate((img) => ({
      width: img.naturalWidth,
      height: img.naturalHeight
    }))
    check(
      '裁剪得到纵向长图且尺寸小于原图',
      croppedSize.width > 100 && croppedSize.width < 620 && croppedSize.height > croppedSize.width && croppedSize.height < 980,
      JSON.stringify(croppedSize)
    )
    check('做题区出现 4 个选项', (await page.locator('.option-row').count()) === 4)
    check('裁剪后出现「重新裁剪」可用', await page.getByRole('button', { name: '重新裁剪' }).isEnabled())

    const layout = await page.evaluate(() => {
      const img = document.querySelector('.question-image')
      const wrap = document.querySelector('.question-image-wrap')
      const options = document.querySelector('.options-section')
      const pane = document.querySelector('.pane-question')
      const ir = img.getBoundingClientRect()
      const wr = wrap.getBoundingClientRect()
      const or = options.getBoundingClientRect()
      const pr = pane.getBoundingClientRect()
      return {
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        renderedWidth: Math.round(ir.width),
        renderedHeight: Math.round(ir.height),
        wrapWidth: Math.round(wr.width),
        wrapHeight: Math.round(wr.height),
        fits:
          ir.left >= wr.left - 1 &&
          ir.right <= wr.right + 1 &&
          ir.top >= wr.top - 1 &&
          ir.bottom <= wr.bottom + 1,
        optionsHeight: Math.round(or.height),
        paneHeight: Math.round(pr.height)
      }
    })
    check(
      '纵向长图完整显示、不被裁切',
      layout.fits && layout.naturalHeight > layout.naturalWidth && layout.renderedHeight <= layout.wrapHeight,
      JSON.stringify(layout)
    )
    check('底部选项区高度已压缩', layout.optionsHeight <= layout.paneHeight * 0.45, `${layout.optionsHeight}/${layout.paneHeight}`)

    // 查看大图：缩放 / 旋转 / 关闭
    await page.locator('.question-image-button').click()
    await page.locator('.image-viewer').waitFor({ state: 'visible' })
    await page.locator('.image-viewer-actions button[title="放大"]').click()
    check('图片查看器可放大', (await page.locator('.image-viewer .zoom-label').innerText()).includes('120%'))
    await page.locator('.image-viewer-actions button[title="顺时针旋转 90°"]').click()
    await page.waitForFunction(() => {
      const img = document.querySelector('.image-viewer-stage img')
      return img && img.style.transform.includes('rotate(90deg)')
    })
    check('图片查看器可旋转', true)
    await snap('ui-13-image-viewer.png')
    await page.locator('.image-viewer .icon-btn[aria-label="关闭"]').click()
    await page.locator('.image-viewer').waitFor({ state: 'hidden' })
    check('图片查看器可关闭', true)

    // 3. 逐选项判断
    const chooseJudgment = async (label, index) => {
      await page.locator(`.option-row[data-option="${label}"] .seg-btn`).nth(index).click()
    }
    await chooseJudgment('A', 0)
    await chooseJudgment('B', 1)
    await chooseJudgment('C', 2)
    await chooseJudgment('D', 2)
    await page.waitForFunction(() => document.querySelectorAll('.option-row .seg-btn.active').length === 4)
    check('A/B/C/D 每个选项均可选择互斥判断状态', (await page.locator('.seg-btn.active').count()) === 4)

    // 4. 记录错因
    await page.locator('.option-row[data-option="B"] .option-error-btn').click()
    await page.locator('.error-modal').waitFor({ state: 'visible' })
    await page.locator('.error-modal .tag-option', { hasText: '概念不清' }).click()
    await page.locator('.error-modal textarea').fill('沉淀溶解平衡的方程式没有写对')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.locator('.error-modal').waitFor({ state: 'hidden' })
    await page.locator('.error-card').first().waitFor({ state: 'visible' })
    const cardText = await page.locator('.error-card').first().innerText()
    check(
      '知识区出现错因卡片（含选项、标签、备注与缩略图）',
      cardText.includes('选项 B') &&
        cardText.includes('概念不清') &&
        cardText.includes('沉淀溶解平衡的方程式没有写对') &&
        (await page.locator('.error-card-thumb img').first().evaluate((img) => img.complete && img.naturalWidth > 0)),
      cardText.replace(/\n/g, ' | ')
    )
    await snap('ui-04-error-recorded.png')

    // 5. 编辑错因卡片 + 搜索/筛选 + 收起展开
    await page.locator('.error-card .action-link', { hasText: '编辑' }).first().click()
    await page.locator('.error-modal').waitFor({ state: 'visible' })
    check('编辑错因弹窗标题正确', (await page.locator('.error-modal h2').innerText()).includes('编辑错因'))
    check('编辑错因时回填原有备注', (await page.locator('.error-modal textarea').inputValue()) === '沉淀溶解平衡的方程式没有写对')
    await page.locator('.error-modal .tag-option', { hasText: '粗心' }).click()
    await page.locator('.error-modal textarea').fill('编辑后的错因备注')
    await snap('ui-14-error-dialog.png')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.locator('.error-modal').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => {
      const card = document.querySelector('.error-card')
      return card && card.innerText.includes('编辑后的错因备注') && card.innerText.includes('粗心')
    })
    check('错因卡片可编辑（标签与备注）', (await page.locator('.error-card').first().innerText()).includes('编辑后的错因备注'))

    await page.locator('.filter-input').fill('粗心')
    await page.waitForFunction(() => document.querySelectorAll('.error-card').length === 1)
    check('知识区可按关键词搜索', true)
    await page.locator('.filter-input').fill('不存在的关键词xyz')
    await page.locator('.knowledge-body .empty-state').waitFor({ state: 'visible' })
    check('搜索无结果时显示空状态', (await page.locator('.error-card').count()) === 0)
    await page.locator('.knowledge-filters .link-btn').click()
    await page.locator('.error-card').first().waitFor({ state: 'visible' })
    await page.locator('.filter-scope').click()
    check('知识区可切换「仅当前题」', (await page.locator('.filter-scope').innerText()).includes('仅当前题'))
    await page.locator('.filter-scope').click()

    await page.getByRole('button', { name: '收起' }).click()
    await page.locator('.knowledge-rail').waitFor({ state: 'visible' })
    await page.locator('.knowledge-rail').click()
    await page.locator('.error-card').first().waitFor({ state: 'visible' })
    check('知识区可以收起并重新展开', true)

    // 6. AI 引导对话 + Markdown + 外链
    await page.locator('.chat-input').fill('这题我不会')
    await page.locator('.chat-send').click()
    await page.locator('.chat-bubble.assistant', { hasText: '我们一起看题干' }).waitFor({
      state: 'visible',
      timeout: 15_000
    })
    await page.locator('.chat-send', { hasText: '发送' }).waitFor({ timeout: 15_000 })
    const chatText = await page.locator('.chat-bubble.assistant').last().innerText()
    check('交互区收到流式 AI 引导性回复', chatText.includes('先别急，我们一起看题干。'), chatText)
    const payload = await page.evaluate(() => window.__mock.lastChatPayload)
    check(
      'sendChat 收到当前题目 id、用户消息、引导强度与 requestId',
      payload &&
        typeof payload.questionId === 'number' &&
        typeof payload.requestId === 'string' &&
        payload.guidanceLevel === 'step' &&
        payload.messages.length === 1 &&
        payload.messages[0].role === 'user' &&
        payload.messages[0].content === '这题我不会',
      JSON.stringify(payload)
    )
    check(
      'AI 回复中的 Markdown 粗体被渲染',
      (await page.locator('.chat-bubble.assistant strong').last().innerText()) === 'A 要判断的是' &&
        !chatText.includes('**'),
      chatText
    )
    const katexCount = await page.locator('.chat-bubble.assistant .katex').count()
    check('AI 回复中的 \\(...\\) LaTeX 公式被渲染', katexCount > 0 && !chatText.includes('\\('), `katex=${katexCount}`)
    const link = page.locator('.chat-bubble.assistant a[href="https://example.com/guide"]')
    check('AI 回复中的 Markdown 链接被渲染', (await link.count()) === 1)
    check(
      '交互区显示上下文条数与粗略 token 估算',
      (await page.locator('.chat-token-hint').innerText()).includes('上下文') &&
        (await page.locator('.chat-token-hint').innerText()).includes('tokens')
    )
    await link.click()
    const opened = await page.evaluate(() => window.__mock.openedUrls)
    check(
      '点击外部链接走 openExternal，而不是页面内跳转',
      opened.length === 1 && opened[0] === 'https://example.com/guide',
      JSON.stringify(opened)
    )
    await snap('ui-05-chat.png')

    // 7. 引导强度切换 + 停止生成 + 重试
    await page.locator('.guidance-select').selectOption('hint')
    await page.waitForFunction(() => window.__mock.lastSavedConfig?.guidanceLevel === 'hint')
    check('切换引导强度会保存到配置', true)

    await page.evaluate(() => {
      window.__mock.slowNext = true
    })
    await page.locator('.chat-input').fill('慢一点，先别讲')
    await page.locator('.chat-send').click()
    await page.locator('.chat-stop').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('.chat-stop').click()
    await page.locator('.chat-notice').waitFor({ state: 'visible', timeout: 10_000 })
    check('停止生成后显示「已停止生成」提示', (await page.locator('.chat-notice').innerText()).includes('已停止生成'))
    check('停止生成后恢复输入内容', (await page.locator('.chat-input').inputValue()) === '慢一点，先别讲')
    check('停止后去掉未完成的用户消息与占位回复', (await page.locator('.chat-bubble.assistant').count()) === 1)
    await page.locator('.chat-notice .chat-retry').click()
    await page.locator('.chat-send', { hasText: '发送' }).waitFor({ timeout: 15_000 })
    await page.locator('.chat-notice').waitFor({ state: 'hidden', timeout: 10_000 })
    const retryPayload = await page.evaluate(() => window.__mock.lastChatPayload)
    check('重试时沿用当前引导强度', retryPayload && retryPayload.guidanceLevel === 'hint', JSON.stringify(retryPayload))
    check('重试后得到新的助手回复', (await page.locator('.chat-bubble.assistant').count()) === 2)

    // 8. AI 出错时显示错误提示，可重试
    await page.evaluate(() => {
      window.__mock.failNext = true
    })
    await page.locator('.chat-input').fill('再给我一点提示')
    await page.locator('.chat-send').click()
    await page.locator('.chat-error').waitFor({ state: 'visible', timeout: 15_000 })
    check('AI 调用失败时显示错误提示', (await page.locator('.chat-error').innerText()).includes('模拟的 AI 接口错误'))
    check('AI 调用失败后恢复输入并允许重试', (await page.locator('.chat-input').inputValue()) === '再给我一点提示')
    check('AI 调用失败后输入框恢复可用', await page.locator('.chat-input').isEnabled())
    await page.locator('.chat-error .chat-retry').click()
    await page.locator('.chat-error').waitFor({ state: 'hidden', timeout: 15_000 })
    await page.locator('.chat-send', { hasText: '发送' }).waitFor({ timeout: 15_000 })
    check('AI 调用失败后点击重试可成功', (await page.locator('.chat-bubble.assistant').count()) === 3)

    // 9. 新建第二道题，再通过历史题目切回第一题
    await page.getByRole('button', { name: '选择图片' }).click()
    await page.locator('.crop-modal').waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const img = document.querySelector('.crop-stage img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    const stageBox2 = await page.locator('.crop-stage').boundingBox()
    await page.mouse.move(stageBox2.x + 40, stageBox2.y + 30)
    await page.mouse.down()
    await page.mouse.move(stageBox2.x + stageBox2.width - 40, stageBox2.y + stageBox2.height - 30, { steps: 8 })
    await page.mouse.up()
    await page.getByRole('button', { name: '确认裁剪' }).click()
    await page.locator('.crop-modal').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('.pane-question .pane-subtitle')?.textContent?.includes('题目 #2'))
    check('新建题目后进入题目 #2', true)
    check('新题目的选项判断被清空', (await page.locator('.seg-btn.active').count()) === 0)

    await page.getByRole('button', { name: '历史题目' }).click()
    await page.locator('.history-modal').waitFor({ state: 'visible' })
    await page.locator('.history-item').first().waitFor({ state: 'visible' })
    check('历史题目列表显示两道题', (await page.locator('.history-item').count()) === 2)
    await snap('ui-15-history.png')
    await page.locator('.history-item[data-question-id="1"]').click()
    await page.locator('.history-modal').waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelector('.pane-question .pane-subtitle')?.textContent?.includes('题目 #1'))
    check('切换回题目 #1 会恢复之前的判断状态', (await page.locator('.seg-btn.active').count()) === 4)
    check('切换回题目 #1 会恢复历史对话', (await page.locator('.chat-bubble.assistant').count()) === 3)
    check('切换回题目 #1 会恢复错因卡片', (await page.locator('.error-card').count()) === 1)

    // 10. 刷新页面（模拟重启）后：题目、对话、卡片、配置都恢复
    await page.reload()
    await page.locator('.question-image').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('.error-card').first().waitFor({ state: 'visible', timeout: 15_000 })
    check('刷新后恢复上次打开的题目', (await page.locator('.pane-question .pane-subtitle').innerText()).includes('题目 #1'))
    check('刷新后恢复历史对话', (await page.locator('.chat-bubble.assistant').count()) === 3)
    check('刷新后知识区错因卡片仍显示', (await page.locator('.error-card').first().innerText()).includes('编辑后的错因备注'))
    check('刷新后设置窗口不再自动弹出', (await page.locator('.settings-modal').count()) === 0)
    check('刷新后模型仍为已配置状态', (await page.locator('.model-status.ok').count()) === 1)
    await snap('ui-06-after-reload.png')

    // 11. 已配置后再打开设置：密钥不回显、测试连接、数据管理、留空可保存
    await page.getByRole('button', { name: '设置' }).click()
    await page.locator('.settings-modal').waitFor({ state: 'visible' })
    const keyValue = await page.locator('.settings-modal input').nth(2).inputValue()
    check('设置窗口不回显已保存的 API Key', keyValue === '')
    const keyPlaceholder = await page.locator('.settings-modal input').nth(2).getAttribute('placeholder')
    check('设置窗口提示已保存密钥', String(keyPlaceholder).includes('已保存'))
    check('设置窗口显示当前引导强度', (await page.locator('[data-setting="guidanceLevel"]').inputValue()) === 'hint')
    check('设置窗口显示超时时间', (await page.locator('[data-setting="timeoutSec"]').inputValue()) === '120')
    check(
      '设置窗口显示温度与历史消息上限',
      (await page.locator('[data-setting="temperature"]').inputValue()) === '0.7' &&
        (await page.locator('[data-setting="maxHistoryMessages"]').inputValue()) === '20'
    )
    check(
      '设置窗口显示正式版版本文案',
      (await page.locator('.settings-modal .footer-tip').innerText()).includes('V1.0.2 正式版')
    )
    await page.getByRole('button', { name: '测试连接' }).click()
    await page.locator('.test-result.ok').waitFor({ state: 'visible' })
    check('已配置状态下测试连接成功', true)
    await page.getByRole('button', { name: '导出备份' }).click()
    await page.locator('.data-message').waitFor({ state: 'visible' })
    check('导出备份显示结果', (await page.locator('.data-message').innerText()).includes('已导出备份'))
    await page.getByRole('button', { name: '打开数据目录' }).click()
    await page.waitForFunction(() => window.__mock.openedDataDir === true)
    check('打开数据目录调用成功', true)
    await page.locator('.settings-modal button[type="submit"]').click()
    await page.locator('.settings-modal').waitFor({ state: 'hidden' })
    check('已配置状态下留空密钥仍可保存', (await page.locator('.model-status.ok').count()) === 1)

    // 12. 知识库：学科 → 知识树节点 → AI 生成知识卡 → 重点标记 → 复习 → 归入当前题
    await page.getByRole('button', { name: '知识库' }).click()
    await page.locator('.kb-modal').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: '添加学科' }).click()
    await page.locator('.kb-sidebar .kb-inline-form .filter-input').fill('化学')
    await page.locator('.kb-sidebar .kb-inline-form .btn-primary').click()
    await page.locator('.kb-sidebar .kb-subject', { hasText: '化学' }).first().waitFor({ state: 'visible' })
    check('知识库可创建学科', true)

    await page.getByRole('button', { name: '添加根节点' }).click()
    await page.locator('.kb-main .kb-inline-form .filter-input').fill('电化学')
    await page.locator('.kb-main .kb-inline-form .btn-primary').click()
    await page.locator('.kb-node', { hasText: '电化学' }).waitFor({ state: 'visible' })
    check('学科下可创建知识树节点', true)

    // v0.9：知识树同级节点上移/下移
    await page.locator('.kb-sidebar .kb-subject', { hasText: '化学' }).first().click()
    await page.getByRole('button', { name: '添加根节点' }).click()
    await page.locator('.kb-main .kb-inline-form .filter-input').fill('电解池')
    await page.locator('.kb-main .kb-inline-form .btn-primary').click()
    await page.waitForFunction(() => document.querySelectorAll('.kb-sidebar .kb-node').length === 2)
    const nodeOrderBefore = await page.locator('.kb-sidebar .kb-node .kb-node-title').allInnerTexts()
    check('可创建第二个同级节点', nodeOrderBefore.includes('电化学') && nodeOrderBefore.includes('电解池'))
    await page.locator('[data-action="move-node-up"]').click()
    await page.waitForFunction(
      () => document.querySelector('.kb-sidebar .kb-node .kb-node-title')?.textContent === '电解池'
    )
    check(
      '知识树节点可上移（同级交换顺序）',
      (await page.locator('.kb-sidebar .kb-node .kb-node-title').allInnerTexts())[0] === '电解池' &&
        (await page.evaluate(() => window.__mock.moveNodeCalls)) === 1
    )
    await page.locator('[data-action="move-node-down"]').click()
    await page.waitForFunction(
      () => document.querySelector('.kb-sidebar .kb-node .kb-node-title')?.textContent === '电化学'
    )
    check(
      '知识树节点可下移恢复顺序',
      (await page.locator('.kb-sidebar .kb-node .kb-node-title').allInnerTexts())[0] === '电化学' &&
        (await page.evaluate(() => window.__mock.moveNodeCalls)) === 2
    )
    await page.locator('.kb-node', { hasText: '电化学' }).click()
    await page.locator('.kb-main-title', { hasText: '电化学' }).waitFor({ state: 'visible' })

    await page.getByRole('button', { name: 'AI 生成知识卡' }).click()
    await page.locator('.kb-submodal .kb-card-modal').waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('.kb-draft-item').first().waitFor({ state: 'visible' })
    check('AI 生成知识卡草稿且不自动入库', (await page.locator('.kb-draft-item').count()) === 2)
    await page.getByRole('button', { name: /保存全部/ }).click()
    await page.locator('.kb-submodal').waitFor({ state: 'hidden' })
    await page.locator('.kb-card').first().waitFor({ state: 'visible' })
    check(
      '确认草稿后知识卡保存到所选节点',
      (await page.locator('.kb-card').count()) === 2 && (await page.locator('.kb-card').first().innerText()).includes('电化学')
    )

    await page.locator('.kb-card .kb-star').first().click()
    await page.locator('.marked-pill').first().waitFor({ state: 'visible' })
    check('知识卡可标记为重点', true)

    await page.locator('.kb-card').first().getByRole('button', { name: '记住了' }).click()
    await page.waitForFunction(() => document.querySelector('.kb-review-info')?.textContent?.includes('复习 1 次'))
    check('知识卡可记录复习并安排下次复习时间', true)

    // v0.8：待复习数量、复习筛选与知识卡 Markdown/LaTeX 实时预览
    check('知识库显示待复习数量（新卡计为待复习）', (await page.locator('.kb-stats').innerText()).includes('待复习 1'))
    await page.locator('.kb-review-filter').selectOption('due')
    await page.waitForFunction(() => document.querySelectorAll('.kb-card').length === 1)
    check('知识库可按「待复习」筛选', (await page.locator('.kb-card').count()) === 1)
    await page.locator('.kb-review-filter').selectOption('week')
    await page.waitForFunction(() => document.querySelectorAll('.kb-card').length === 2)
    check('知识库可按「7 天内到期」筛选', (await page.locator('.kb-card').count()) === 2)
    await page.locator('.kb-review-filter').selectOption('all')
    await page.waitForFunction(() => document.querySelectorAll('.kb-card').length === 2)
    await page.locator('.kb-card .action-link', { hasText: '编辑' }).first().click()
    await page.locator('.kb-card-modal').waitFor({ state: 'visible' })
    await page.locator('.kb-content-input').fill('### 实时预览标题\n\n**加粗内容** 与 $x^2$')
    await page.locator('.kb-content-preview .markdown-body strong').waitFor({ state: 'visible', timeout: 5_000 })
    check(
      '知识卡编辑弹窗提供 Markdown / LaTeX 实时预览',
      (await page.locator('.kb-content-preview').innerText()).includes('加粗内容') &&
        (await page.locator('.kb-content-preview .katex').count()) > 0 &&
        (await page.locator('.kb-content-preview strong').innerText()) === '加粗内容'
    )
    await page.locator('.kb-card-modal .icon-btn[aria-label="关闭"]').click()
    await page.locator('.kb-card-modal').waitFor({ state: 'hidden' })

    // v0.10：复习计划视图（按下次复习日期分组，未复习新卡单列）
    await page.locator('[data-action="review-plan"]').click()
    await page.locator('.kb-plan-group').first().waitFor({ state: 'visible' })
    check(
      '知识库提供复习计划视图（按日期分组 + 未安排新卡）',
      (await page.locator('.kb-plan-group').count()) === 2 &&
        (await page.locator('.kb-plan-group').last().innerText()).includes('未安排复习')
    )
    await snap('ui-16-review-plan.png')
    await page.locator('[data-action="go-due-review"]').click()
    await page.locator('.kb-plan-group').first().waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.querySelectorAll('.kb-card').length === 1)
    check(
      '复习计划可一键切到「待复习」筛选',
      (await page.locator('.kb-card').count()) === 1 && (await page.locator('.kb-review-filter').inputValue()) === 'due'
    )
    await page.locator('.kb-review-filter').selectOption('all')
    await page.waitForFunction(() => document.querySelectorAll('.kb-card').length === 2)

    // v0.10：知识库与错题 Markdown 导出
    await page.locator('[data-action="export-study"]').click()
    await page.locator('[data-kb-export]').waitFor({ state: 'visible', timeout: 10_000 })
    check(
      '知识库可导出 Markdown 学习总结（知识库与错题）',
      (await page.locator('[data-kb-export]').innerText()).includes('知识库与错题.md') &&
        (await page.locator('[data-kb-export]').innerText()).includes('知识卡 2') &&
        (await page.evaluate(() => window.__mock.studyExportCalls)) === 1
    )
    await page.locator('[data-action="open-study-export"]').click()
    await page.waitForFunction(() =>
      window.__mock.openedDistillExports.some((folder) => folder.includes('学习总结-mock'))
    )
    check('可打开知识库导出文件夹', true)

    await page.getByRole('button', { name: '把当前题 #1 归入此节点' }).click()
    await page.locator('.kb-question-item').first().waitFor({ state: 'visible' })
    check('可把当前题归入知识树节点', (await page.locator('.kb-question-item').innerText()).includes('题目 #1'))
    await snap('ui-07-knowledge-base.png')

    await page.locator('.kb-modal .icon-btn[aria-label="关闭知识库"]').click()
    await page.locator('.kb-modal').waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '历史题目' }).click()
    await page.locator('.history-modal').waitFor({ state: 'visible' })
    const subjectMeta = await page.locator('.history-item[data-question-id="1"]').innerText()
    check('历史题目显示所属学科', subjectMeta.includes('化学'), subjectMeta.replace(/\n/g, ' | '))
    await page.locator('.history-modal .icon-btn[aria-label="关闭"]').click()
    await page.locator('.history-modal').waitFor({ state: 'hidden' })

    // 13. 重新裁剪当前题目：更新图片而不新建题目，保留判断与历史对话
    await page.getByRole('button', { name: '重新裁剪' }).click()
    await page.locator('.crop-modal').waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const img = document.querySelector('.crop-stage img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    const stageBox3 = await page.locator('.crop-stage').boundingBox()
    await page.mouse.move(stageBox3.x + 30, stageBox3.y + 25)
    await page.mouse.down()
    await page.mouse.move(stageBox3.x + stageBox3.width - 30, stageBox3.y + stageBox3.height - 25, { steps: 8 })
    await page.mouse.up()
    await page.getByRole('button', { name: '确认裁剪' }).click()
    await page.locator('.crop-modal').waitFor({ state: 'hidden' })
    await page.locator('.toast', { hasText: '题目图片已更新' }).waitFor({ state: 'visible', timeout: 10_000 })
    check('重新裁剪只更新当前题（题号不变）', (await page.locator('.pane-question .pane-subtitle').innerText()).includes('题目 #1'))
    check('重新裁剪后判断仍保留', (await page.locator('.seg-btn.active').count()) === 4)
    check('重新裁剪后历史对话仍保留', (await page.locator('.chat-bubble.assistant').count()) === 3)

    // 13. 删除错因卡片（需二次确认）
    await page.locator('.error-card .action-link', { hasText: '删除' }).first().click()
    await page.getByRole('button', { name: '确认删除' }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: '确认删除' }).click()
    await page.locator('.error-card').waitFor({ state: 'hidden', timeout: 10_000 })
    check('错因卡片可删除（需二次确认）', (await page.locator('.error-card').count()) === 0)

    // ===== 14. 蒸馏台（并入主程序）：模式切换、整页上传、AI 切题真实裁剪、手动画框、跨页合并、分类、AI 做题、导出 =====
    await page.locator('.mode-tab[data-mode="distill"]').click()
    await page.locator('.distill-workspace').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('.distill-material-name').waitFor({ state: 'visible', timeout: 15_000 })
    check(
      '顶栏切换到蒸馏台并自动创建默认资料',
      (await page.locator('.mode-tab[data-mode="distill"]').getAttribute('aria-selected')) === 'true' &&
        (await page.locator('.distill-material-name').inputValue()) === '未命名资料'
    )
    await page.locator('.distill-material-name').fill('化学必修一练习册')
    await page.locator('.distill-material-name').press('Tab')
    await page.locator('.distill-material-subject').fill('化学')
    await page.locator('.distill-material-subject').press('Tab')
    await page.waitForFunction(() => JSON.stringify(localStorage).includes('化学必修一练习册'))
    check('资料名称与学科可编辑并保存', (await page.locator('.distill-material-name').inputValue()) === '化学必修一练习册')

    // 连续上传两张整页照片：默认“上传后自动切题并合并”开启 → 自动切题两页 → 自动判定续题 → 自动合并
    check('“上传后自动切题并合并”默认开启', await page.locator('.distill-auto-upload input').isChecked())
    await page.locator('input.distill-file-input').setInputFiles([distillPage1File, distillPage2File])
    await page.locator('.distill-page-item').nth(1).waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 3, null, { timeout: 40_000 })
    await page.locator('[data-ai-progress]').waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {})
    await page.locator('.distill-q-card .distill-badge.amber', { hasText: '跨页' }).first().waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('.distill-page-img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    check('连续上传 2 页后自动切题并自动合并为 3 道题', (await page.locator('.distill-page-item').count()) === 2 && (await page.locator('.distill-q-card').count()) === 3)
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.distill-page-status')].every((el) => el.textContent.includes('已切题 2 题'))
    )
    check('两页均显示“已切题 2 题”（第 2 页含跨页续接）', true)
    check(
      '自动选中的跨页题展示真实裁剪图与跨页标记',
      (await page.locator('.distill-q-card.selected .distill-badge.amber', { hasText: '跨页' }).count()) === 1 &&
        (await page.locator('.distill-q-card.selected .distill-q-preview').count()) === 1
    )
    const distillSegmentPayloads = await page.evaluate(() => window.__mock.distillSegmentPayloads)
    check(
      '两页切题请求携带页码、学科提示与压缩后的整页图片',
      distillSegmentPayloads.length === 2 &&
        distillSegmentPayloads[0].pageNumber === 1 &&
        distillSegmentPayloads[1].pageNumber === 2 &&
        distillSegmentPayloads[0].subjectHint.includes('化学') &&
        distillSegmentPayloads.every((item) => item.imagePrefix.startsWith('data:image/jpeg')),
      JSON.stringify(distillSegmentPayloads)
    )
    const distillContinuationPayloads = await page.evaluate(() => window.__mock.distillContinuationPayloads)
    check(
      '自动跨页合并：上传后触发相邻页续题判定，请求携带两页整页图与切题备注',
      distillContinuationPayloads.length === 1 &&
        distillContinuationPayloads[0].fromPageNumber === 1 &&
        distillContinuationPayloads[0].prevPrefix.startsWith('data:image/jpeg') &&
        distillContinuationPayloads[0].nextPrefix.startsWith('data:image/jpeg') &&
        String(distillContinuationPayloads[0].prevPageNote).includes('底部题目可能延续') &&
        distillContinuationPayloads[0].prevQuestionId !== distillContinuationPayloads[0].nextQuestionId,
      JSON.stringify(distillContinuationPayloads)
    )
    const mergeReport = await page.locator('[data-merge-report]').innerText()
    check('自动合并报告显示合并 1 道跨页题（第 1+2 页）', mergeReport.includes('合并 1 道跨页题') && mergeReport.includes('第 1+2 页'), mergeReport)
    check(
      '自动合并后第 2 页显示跨页续接框与未合并题',
      (await page.locator('.distill-page-item.active .distill-page-no').innerText()).includes('第 2 页') &&
        (await page.locator('.distill-q-box').count()) === 2 &&
        (await page.locator('.distill-q-box.merged').count()) === 1 &&
        (await page.locator('.distill-q-box.merged .distill-q-box-label').innerText()).includes('续')
    )
    await page.locator('.distill-page-item').nth(0).click()
    await page.locator('.distill-page-item.active .distill-page-no', { hasText: '第 1 页' }).waitFor({ state: 'visible' })
    check(
      '第 1 页保留跨页题的起始框与未合并题，被合并走的题框已移除',
      (await page.locator('.distill-q-box').count()) === 2 &&
        (await page.locator('.distill-q-box.merged').count()) === 1 &&
        (await page.locator('.distill-q-box.merged .distill-q-box-label').innerText()).includes('跨页')
    )
    // v0.7：题目筛选/搜索
    await page.locator('[data-distill-filter="search"]').fill('电解池')
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.distill-q-card').length === 1 &&
        document.querySelector('.distill-q-card')?.textContent?.includes('电解池')
    )
    check(
      '蒸馏题可按关键词搜索（考点/答案/页）',
      (await page.locator('.distill-q-card').count()) === 1 &&
        (await page.locator('.distill-questions-pane .pane-tip').innerText()).includes('显示 1 / 3 题')
    )
    await page.locator('[data-distill-filter="search"]').fill('')
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 3)
    await page.locator('[data-distill-filter="status"]').selectOption('cross')
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.distill-q-card').length === 1 &&
        Boolean(document.querySelector('.distill-q-card .distill-badge.amber'))
    )
    check('蒸馏题可按状态筛选（跨页题）', (await page.locator('.distill-q-card .distill-badge.amber').count()) === 1)
    await page.locator('[data-distill-filter="status"]').selectOption('all')
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 3)
    check('清除筛选后恢复全部题目', (await page.locator('.distill-q-card').count()) === 3)
    await snap('ui-08-distill-auto-merge.png')
    await page.locator('.distill-page-item').nth(1).click()
    await page.locator('.distill-page-item.active .distill-page-no', { hasText: '第 2 页' }).waitFor({ state: 'visible' })

    // v0.8：已生成题目框拖动/缩放 + 补充选区（第 2 页的单片段题）
    await page.locator('.distill-q-card').nth(2).locator('.distill-q-card-head').click()
    await page.waitForFunction(() => Boolean(document.querySelector('.distill-q-box.selected')))
    const distillBoxBefore = await page.locator('.distill-q-box.selected').boundingBox()
    await page.mouse.move(distillBoxBefore.x + distillBoxBefore.width / 2, distillBoxBefore.y + distillBoxBefore.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      distillBoxBefore.x + distillBoxBefore.width / 2 + 26,
      distillBoxBefore.y + distillBoxBefore.height / 2 - 12,
      { steps: 8 }
    )
    await page.mouse.up()
    await page.waitForFunction(() => window.__mock.distillGeometryCalls === 1, null, { timeout: 15_000 })
    const geomMoved = await page.evaluate(() => window.__mock.lastGeometry)
    check(
      '已生成题目框可拖动移动并真实重新裁剪',
      geomMoved &&
        geomMoved.bbox[0] > 0.045 &&
        geomMoved.bbox[1] < 0.42 &&
        geomMoved.dataUrlPrefix.startsWith('data:image/png'),
      JSON.stringify(geomMoved)
    )
    await page.waitForFunction(() => Boolean(document.querySelector('.distill-q-box.selected [data-handle="se"]')))
    const seHandleBox = await page.locator('.distill-q-box.selected [data-handle="se"]').boundingBox()
    await page.mouse.move(seHandleBox.x + seHandleBox.width / 2, seHandleBox.y + seHandleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(seHandleBox.x + seHandleBox.width / 2 - 30, seHandleBox.y + seHandleBox.height / 2 - 24, {
      steps: 8
    })
    await page.mouse.up()
    await page.waitForFunction(() => window.__mock.distillGeometryCalls === 2, null, { timeout: 15_000 })
    const geomResized = await page.evaluate(() => window.__mock.lastGeometry)
    check(
      '已生成题目框可拖动四角手柄缩放',
      geomResized &&
        geomResized.bbox[2] < geomMoved.bbox[2] - 0.005 &&
        geomResized.bbox[3] < geomMoved.bbox[3] - 0.005,
      JSON.stringify({ moved: geomMoved.bbox, resized: geomResized.bbox })
    )
    await page.locator('.distill-q-card.selected [data-action="append-segment"]').click()
    await page.locator('.distill-banner.info', { hasText: '补充选区模式' }).waitFor({ state: 'visible' })
    const appendWrapBox = await page.locator('.distill-page-wrap').boundingBox()
    await page.mouse.move(appendWrapBox.x + appendWrapBox.width * 0.1, appendWrapBox.y + appendWrapBox.height * 0.04)
    await page.mouse.down()
    await page.mouse.move(appendWrapBox.x + appendWrapBox.width * 0.46, appendWrapBox.y + appendWrapBox.height * 0.22, {
      steps: 8
    })
    await page.mouse.up()
    await page.waitForFunction(() => window.__mock.distillAppendCalls === 1, null, { timeout: 15_000 })
    const appendInfo = await page.evaluate(() => window.__mock.lastAppend)
    const appendedQuestion = await page.evaluate(
      (qid) => window.api.getMaterialSnapshot(1).then((snap) => snap.questions.find((q) => q.id === qid)),
      appendInfo.questionId
    )
    check(
      '可为已有题目补充选区（同页第二区域）并重新拼接题图',
      appendInfo.pageId != null &&
        appendInfo.dataUrlPrefix.startsWith('data:image/png') &&
        appendedQuestion.segments.length === 2 &&
        appendedQuestion.segments.every((seg) => seg.pageId === appendInfo.pageId),
      JSON.stringify(appendedQuestion?.segments)
    )

    // 手动画框加题（第 2 页）
    await page.locator('[data-action="toggle-draw"]').click()
    await page.locator('.distill-banner.info', { hasText: '画框模式' }).waitFor({ state: 'visible' })
    const distillWrapBox = await page.locator('.distill-page-wrap').boundingBox()
    await page.mouse.move(distillWrapBox.x + distillWrapBox.width * 0.12, distillWrapBox.y + distillWrapBox.height * 0.06)
    await page.mouse.down()
    await page.mouse.move(distillWrapBox.x + distillWrapBox.width * 0.88, distillWrapBox.y + distillWrapBox.height * 0.3, { steps: 8 })
    await page.mouse.up()
    await page.locator('.distill-q-card').nth(3).waitFor({ state: 'visible', timeout: 15_000 })
    check('可手动画框添加题目并自动选中', (await page.locator('.distill-q-card').count()) === 4 && (await page.locator('.distill-q-card.selected').count()) === 1)
    const manualDistillId = Number(await page.locator('.distill-q-card.selected').getAttribute('data-q-id'))
    check('手动加题后第 2 页有 4 个题目框（含补充选区）', (await page.locator('.distill-q-box').count()) === 4)

    // 修改分类（手改，稍后验证持久化）
    await page.locator('.distill-q-card.selected [data-class-field="knowledgePoint"]').fill('手改考点')
    await page.locator('.distill-q-card.selected [data-class-field="knowledgePoint"]').press('Tab')
    await page.waitForFunction(() => JSON.stringify(localStorage).includes('手改考点'))
    check('蒸馏题分类可手动修改并保存', (await page.locator('.distill-q-card.selected [data-class-field="knowledgePoint"]').inputValue()) === '手改考点')

    // AI 做题 + 分类（全部待处理）
    await page.locator('[data-action="analyze-all"]').click()
    await page.locator('.distill-badge.green').nth(3).waitFor({ state: 'visible', timeout: 30_000 })
    await page.locator('[data-ai-progress]').waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {})
    await page.locator('.distill-q-card.selected .distill-ai-result').waitFor({ state: 'visible', timeout: 10_000 })
    const distillAnalyzePayloads = await page.evaluate(() => window.__mock.distillAnalyzePayloads)
    check(
      'AI 把 4 道题都做了一遍并分类',
      (await page.locator('.distill-badge.green').count()) === 4 && distillAnalyzePayloads.length === 4,
      JSON.stringify(distillAnalyzePayloads.map((item) => item.questionId))
    )
    check(
      '发送给 AI 的题图为压缩 JPEG（真实裁剪图）',
      distillAnalyzePayloads.every((item) => item.imagePrefix.startsWith('data:image/jpeg'))
    )
    const distillAiText = await page.locator('.distill-q-card.selected .distill-ai-result').innerText()
    check(
      'AI 结果展示答案、思路、步骤、易错点与知识卡',
      distillAiText.includes('B') &&
        distillAiText.includes('先判断装置类型，再写出电极反应。') &&
        distillAiText.includes('判断装置类型为原电池。') &&
        distillAiText.includes('容易忽略介质参与反应。') &&
        distillAiText.includes('原电池解题步骤'),
      distillAiText.replace(/\n/g, ' | ').slice(0, 240)
    )
    // 手改考点会被 AI 运行结果覆盖（与独立原型一致），再手动改回用于验证
    await page.locator('.distill-q-card.selected [data-class-field="knowledgePoint"]').fill('电化学·原电池')
    await page.locator('.distill-q-card.selected [data-class-field="knowledgePoint"]').press('Tab')
    await page.waitForFunction(() => JSON.stringify(localStorage).includes('电化学·原电池'))
    await snap('ui-09-distill-workspace.png')

    // AI 失败提示 + 重试
    await page.evaluate(() => {
      window.__mock.failDistillNext = true
    })
    await page.locator('.distill-q-card.selected [data-action="analyze-selected"]').click()
    await page.locator('.distill-q-card.selected .distill-q-error').waitFor({ state: 'visible', timeout: 15_000 })
    check('AI 做题失败时显示错误原因', (await page.locator('.distill-q-card.selected .distill-q-error').innerText()).includes('模拟的蒸馏失败'))
    await page.locator('.distill-q-card.selected [data-action="analyze-selected"]').click()
    await page.locator('.distill-q-card.selected .distill-q-error').waitFor({ state: 'hidden', timeout: 15_000 })
    await page.waitForFunction(() => window.__mock.distillAnalyzeCalls === 6)
    check('AI 做题失败后可重试成功', (await page.locator('.distill-badge.green').count()) === 4)

    // v0.8：AI 新结果默认待核对；人工编辑答案/思路/步骤/易错点；保存后自动已核对；可按核对状态筛选
    check(
      'AI 新结果默认标记为待核对',
      (await page.locator('.distill-badge.review-todo').count()) === 4 &&
        (await page.locator('.distill-q-card.selected [data-action="edit-ai-result"]').count()) === 1
    )
    await page.locator('.distill-q-card.selected [data-action="edit-ai-result"]').click()
    await page.locator('.distill-ai-edit-modal').waitFor({ state: 'visible' })
    check(
      '编辑 AI 结果弹窗带出答案/思路/步骤/易错点/知识卡',
      (await page.locator('[data-ai-edit="answer"]').inputValue()) === 'B' &&
        (await page.locator('[data-ai-edit="strategy"]').inputValue()).includes('先判断装置类型') &&
        (await page.locator('.distill-ai-card-edit input').first().inputValue()) === '原电池解题步骤'
    )
    await snap('ui-17-ai-edit.png')
    await page.locator('[data-ai-edit="answer"]').fill('C（人工确认）')
    await page.locator('[data-ai-edit="strategy"]').fill('人工修正思路：先看装置类型，再核对介质。')
    await page.locator('[data-ai-edit="steps"]').fill('判断装置类型为原电池。\n写出负极反应并检查介质。\n人工追加：核对选项 B 的介质。')
    await page.locator('[data-ai-edit="pitfalls"]').fill('容易忽略介质参与反应。\n人工追加：注意选项单位。')
    await page.locator('.distill-ai-edit-modal [data-action="save-ai-edit"]').click()
    await page.locator('.distill-ai-edit-modal').waitFor({ state: 'hidden', timeout: 10_000 })
    await page.locator('.toast', { hasText: 'AI 结果已保存' }).waitFor({ state: 'visible', timeout: 10_000 })
    const editedResultText = await page.locator('.distill-q-card.selected .distill-ai-result').innerText()
    check(
      'AI 结果可人工编辑并保存（答案/思路/步骤/易错点）',
      editedResultText.includes('C（人工确认）') &&
        editedResultText.includes('人工修正思路') &&
        editedResultText.includes('核对选项 B 的介质') &&
        editedResultText.includes('注意选项单位'),
      editedResultText.replace(/\n/g, ' | ').slice(0, 220)
    )
    check(
      '保存人工编辑后自动标记已核对',
      (await page.locator('.distill-q-card.selected .distill-badge.review-done').count()) === 1 &&
        (await page.locator('.distill-badge.review-todo').count()) === 3 &&
        (await page.evaluate(() => window.__mock.distillSaveAiCalls)) === 1
    )
    await page.locator('[data-distill-filter="status"]').selectOption('review')
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 3)
    check(
      '可按「待核对」筛选（已核对的题被隐藏）',
      (await page.locator('.distill-q-card').count()) === 3 &&
        (await page.locator('.distill-q-card .distill-badge.review-todo').count()) === 3
    )
    await page.locator('[data-distill-filter="status"]').selectOption('reviewed')
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 1)
    check(
      '可按「已核对」筛选',
      (await page.locator('.distill-q-card').count()) === 1 &&
        (await page.locator('.distill-q-card').innerText()).includes('C（人工确认）')
    )
    await page.locator('[data-distill-filter="status"]').selectOption('all')
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 4)

    // v0.9：按考点分组
    await page.locator('[data-action="toggle-group"]').click()
    await page.locator('.distill-q-group').first().waitFor({ state: 'visible' })
    check(
      '蒸馏题可按考点分组显示',
      (await page.locator('.distill-q-group').count()) === 1 &&
        (await page.locator('.distill-q-group-title').innerText()).includes('原电池') &&
        (await page.locator('.distill-q-group-title').innerText()).includes('4 题')
    )
    await page.locator('[data-action="toggle-group"]').click()
    await page.waitForFunction(
      () => document.querySelectorAll('.distill-q-group').length === 0 && document.querySelectorAll('.distill-q-card').length === 4
    )
    check('取消分组后恢复普通列表', (await page.locator('.distill-q-group').count()) === 0 && (await page.locator('.distill-q-card').count()) === 4)

    // 把 AI 知识卡保存到知识库（去重）
    await page.locator('.distill-ai-result .link-btn').click()
    await page.locator('.toast', { hasText: '已保存 1 张知识卡' }).waitFor({ state: 'visible', timeout: 10_000 })
    const kbCards = await page.evaluate(() => window.api.getKnowledgeSnapshot().then((snap) => snap.cards))
    check(
      'AI 知识卡可保存到知识库并关联来源题',
      kbCards.some((card) => card.sourceQuestionId === manualDistillId && card.title === '原电池解题步骤'),
      JSON.stringify(kbCards.map((card) => card.sourceQuestionId))
    )
    // v0.7：一键保存本资料全部 AI 知识卡（按来源题去重）
    await page.locator('[data-action="save-all-cards"]').click()
    await page.locator('.toast', { hasText: '已保存 3 张知识卡' }).waitFor({ state: 'visible', timeout: 10_000 })
    const kbCardsAfterAll = await page.evaluate(() => window.api.getKnowledgeSnapshot().then((snap) => snap.cards))
    check(
      'AI 知识卡可一键全部保存到知识库并自动去重',
      kbCardsAfterAll.filter((card) => card.title === '原电池解题步骤').length === 4 && kbCardsAfterAll.length === 6,
      JSON.stringify(kbCardsAfterAll.map((card) => `${card.sourceQuestionId}:${card.title}`))
    )

    // 导出思路文件
    await page.locator('[data-action="export"]').click()
    await page.locator('.distill-export-modal').waitFor({ state: 'visible', timeout: 15_000 })
    const exportPathText = await page.locator('.distill-export-path').innerText()
    const lastDistillExport = await page.evaluate(() => window.__mock.lastDistillExport)
    check(
      '导出弹窗显示路径与 4 道已蒸馏题',
      exportPathText.includes('蒸馏结果-化学必修一练习册') && lastDistillExport.count === 4 && lastDistillExport.unprocessed === 0,
      JSON.stringify(lastDistillExport)
    )
    check('全部已蒸馏时导出无未运行提醒', (await page.locator('.distill-export-warning').count()) === 0)
    await page.locator('.distill-export-modal [data-action="open-folder"]').click()
    await page.waitForFunction(() =>
      window.__mock.openedDistillExports.some((folder) => folder.includes('蒸馏结果-化学必修一练习册'))
    )
    check('可打开导出文件夹', true)
    await snap('ui-10-distill-export.png')
    await page.locator('.distill-export-modal .icon-btn[aria-label="关闭"]').click()
    await page.locator('.distill-export-modal').waitFor({ state: 'hidden' })

    // V1.0：学科状态文件（Markdown + JSON）
    await page.locator('[data-action="export-state"]').click()
    await page.locator('.distill-export-modal', { hasText: '学科状态文件已导出' }).waitFor({ state: 'visible', timeout: 10_000 })
    check(
      '可导出学科状态文件（Markdown + JSON）',
      (await page.locator('.distill-export-modal .distill-export-path').innerText()).includes('学科状态-化学-mock') &&
        (await page.locator('.distill-export-modal').innerText()).includes('学科状态.md') &&
        (await page.locator('.distill-export-modal').innerText()).includes('学科状态.json') &&
        (await page.evaluate(() => window.__mock.stateExportCalls)) === 1
    )
    await snap('ui-20-export-state.png')
    await page.locator('.distill-export-modal [data-action="open-state-folder"]').click()
    await page.waitForFunction(() =>
      window.__mock.openedDistillExports.some((folder) => folder.includes('学科状态-化学-mock'))
    )
    check('可打开学科状态导出文件夹', true)
    await page.locator('.distill-export-modal .icon-btn[aria-label="关闭"]').click()
    await page.locator('.distill-export-modal').waitFor({ state: 'hidden' })

    // 蒸馏题可在做题工作台打开（与单题闭环打通）
    await page.locator('.distill-q-card.selected [data-action="open-in-workbench"]').click()
    await page.locator('.workspace').waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForFunction((id) => document.querySelector('.pane-question .pane-subtitle')?.textContent?.includes(`题目 #${id}`), manualDistillId, { timeout: 10_000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('.question-image')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    check('蒸馏题可在做题工作台打开并显示题目图片', (await page.locator('.mode-tab[data-mode="workbench"]').getAttribute('aria-selected')) === 'true')

    // 切回蒸馏台再刷新：模式、资料、页面、题目、AI 结果均恢复
    await page.locator('.mode-tab[data-mode="distill"]').click()
    await page.locator('.distill-workspace').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('.distill-q-card').nth(3).waitFor({ state: 'visible', timeout: 15_000 })
    check('切回蒸馏台后恢复同一份资料与 4 道题', (await page.locator('.distill-material-name').inputValue()) === '化学必修一练习册' && (await page.locator('.distill-q-card').count()) === 4)
    await page.reload()
    await page.locator('.distill-workspace').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('.distill-q-card').nth(3).waitFor({ state: 'visible', timeout: 15_000 })
    check(
      '刷新后保持蒸馏台模式、资料名与已蒸馏结果',
      (await page.locator('.distill-material-name').inputValue()) === '化学必修一练习册' &&
        (await page.locator('.distill-badge.green').count()) === 4 &&
        (await page.locator('.distill-page-item').count()) === 2,
      `material=${await page.locator('.distill-material-name').inputValue()}`
    )
    await page.locator('.distill-q-card').first().locator('.distill-q-card-head').click()
    await page.locator('.distill-q-card.selected .distill-ai-result').waitFor({ state: 'visible', timeout: 10_000 })
    check('刷新后 AI 结果仍可见', (await page.locator('.distill-q-card.selected .distill-ai-result').innerText()).includes('先判断装置类型'))

    // v0.7：拆分跨页合并题（拆回 2 道独立题；清空 AI；原题号保留）
    const crossCard = page
      .locator('.distill-q-card')
      .filter({ has: page.locator('.distill-badge.amber') })
      .first()
    await crossCard.locator('.distill-q-card-head').click()
    await page.locator('.distill-q-card.selected [data-action="split-question"]').waitFor({ state: 'visible' })
    check(
      '跨页合并题提供「拆分为 2 道题」按钮',
      (await page.locator('.distill-q-card.selected [data-action="split-question"]').innerText()).includes('拆分为 2 道题')
    )
    await page.locator('.distill-q-card.selected [data-action="split-question"]').click()
    await page.locator('.distill-confirm-modal').waitFor({ state: 'visible' })
    const splitConfirmText = await page.locator('.distill-confirm-text').innerText()
    check('拆分前二次确认并说明会清空 AI 结果', splitConfirmText.includes('拆分这道跨页题') && splitConfirmText.includes('清空 AI 结果'))
    await snap('ui-18-split-confirm.png')
    await page.locator('.distill-confirm-modal [data-action="confirm-ok"]').click()
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 5)
    await page.locator('.toast', { hasText: '已拆分为 2 道题' }).waitFor({ state: 'visible', timeout: 10_000 })
    check(
      '拆分跨页题为 2 道独立题：题数 4→5，跨页标记消失',
      (await page.locator('.distill-q-card').count()) === 5 &&
        (await page.locator('.distill-q-card .distill-badge.amber').count()) === 0 &&
        (await page.evaluate(() => window.__mock.distillSplitCalls)) === 1
    )
    check(
      '拆分后 AI 结果清空：仅未参与拆分的 3 道仍为已蒸馏，2 道为待蒸馏',
      (await page.locator('.distill-badge.green').count()) === 3 && (await page.locator('.distill-badge.gray').count()) === 2
    )
    await snap('ui-11-distill-split.png')
    const splitCardLayout = await page.evaluate(() => {
      const list = document.querySelector('.distill-q-list')
      const card = document.querySelector('.distill-q-card.selected')
      const head = card?.querySelector('.distill-q-card-head')
      if (!list || !card || !head) return null
      return {
        cardScrollTop: card.scrollTop,
        headTop: head.getBoundingClientRect().top,
        listTop: list.getBoundingClientRect().top
      }
    })
    check(
      '拆分后选中题卡片标题仍在可视区内（不被卡片内部滚动裁切）',
      Boolean(splitCardLayout) &&
        splitCardLayout.cardScrollTop === 0 &&
        splitCardLayout.headTop >= splitCardLayout.listTop - 1,
      JSON.stringify(splitCardLayout)
    )

    // v0.7：拆分后页面可上移/下移（再恢复原顺序）
    await page.locator('.distill-page-item').nth(1).click()
    await page.locator('.distill-page-item.active .distill-page-no', { hasText: '第 2 页' }).waitFor({ state: 'visible' })
    const pageIdsBeforeMove = await page
      .locator('.distill-page-item')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-page-id')))
    await page.locator('[data-action="move-page-up"]').click()
    await page.waitForFunction(
      (firstId) => document.querySelector('.distill-page-item')?.getAttribute('data-page-id') === firstId,
      pageIdsBeforeMove[1]
    )
    check(
      '页面可上移：第 2 页与第 1 页交换顺序',
      (await page.locator('.distill-page-item').first().getAttribute('data-page-id')) === pageIdsBeforeMove[1] &&
        (await page.locator('.distill-page-item.active').getAttribute('data-page-id')) === pageIdsBeforeMove[1] &&
        (await page.evaluate(() => window.__mock.distillMoveCalls)) === 1
    )
    await page.locator('[data-action="move-page-down"]').click()
    await page.waitForFunction(
      (firstId) => document.querySelector('.distill-page-item')?.getAttribute('data-page-id') === firstId,
      pageIdsBeforeMove[0]
    )
    check(
      '页面可下移恢复原顺序',
      (await page.locator('.distill-page-item').first().getAttribute('data-page-id')) === pageIdsBeforeMove[0] &&
        (await page.evaluate(() => window.__mock.distillMoveCalls)) === 2
    )

    // 删除第 1 页：级联删除其上 2 道题，第 2 页 3 道题保留
    await page.locator('.distill-page-item').nth(0).click()
    await page.locator('.distill-page-item').nth(0).hover()
    await page.locator('.distill-page-item').nth(0).locator('.distill-page-del').click()
    await page.locator('.distill-confirm-modal').waitFor({ state: 'visible' })
    check('删除整页有二次确认', (await page.locator('.distill-confirm-text').innerText()).includes('删除第 1 页'))
    await page.locator('.distill-confirm-modal [data-action="confirm-ok"]').click()
    await page.waitForFunction(() => document.querySelectorAll('.distill-page-item').length === 1)
    await page.waitForFunction(() => document.querySelectorAll('.distill-q-card').length === 3)
    check('删除整页后只保留第 2 页的 3 道题', (await page.locator('.distill-q-card').count()) === 3 && (await page.locator('.distill-page-item').count()) === 1)

    // ===== v0.9：新资料 → 知识讲解页提炼 → 保存知识卡 → 双页摊开照片左右拆成两页 =====
    const cardsBeforeNewMaterial = await page.evaluate(() =>
      window.api.getKnowledgeSnapshot().then((snap) => snap.cards.length)
    )
    await page.getByRole('button', { name: '＋ 新资料' }).click()
    await page.waitForFunction(() => document.querySelector('.distill-material-name')?.value === '资料 2')
    check(
      '可新建第二份资料',
      (await page.locator('.distill-material-name').inputValue()) === '资料 2' &&
        (await page.locator('.distill-page-item').count()) === 0
    )
    await page.locator('.distill-auto-upload input').uncheck()
    await page.evaluate(() => {
      window.__mock.segmentAsKnowledge = true
    })
    await page.locator('input.distill-file-input').setInputFiles([distillPage3File])
    await page.locator('.distill-page-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    await page.waitForFunction(() => {
      const img = document.querySelector('.distill-page-img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    })
    await page.locator('[data-action="segment-page"]').click()
    await page.locator('[data-action="extract-knowledge"]').waitFor({ state: 'visible', timeout: 20_000 })
    check(
      '知识讲解页识别后出现「提炼知识页」按钮',
      (await page.locator('.distill-banner.info').innerText()).includes('知识讲解页') &&
        (await page.locator('.distill-q-card').count()) === 0
    )
    await page.locator('[data-action="extract-knowledge"]').click()
    await page.locator('.distill-kb-extract-modal').waitFor({ state: 'visible', timeout: 10_000 })
    check(
      '知识页提炼弹窗带出主题/摘要/知识卡草稿',
      (await page.locator('[data-kb-extract="title"]').inputValue()) === '原电池知识梳理' &&
        (await page.locator('[data-kb-extract="summary"]').inputValue()).includes('原电池的构成') &&
        (await page.locator('.distill-kb-extract-modal .distill-ai-card-edit').count()) === 2
    )
    await snap('ui-19-knowledge-extract.png')
    await page.locator('[data-kb-extract="title"]').fill('原电池知识梳理（人工）')
    await page.locator('.distill-kb-extract-modal [data-action="save-kb-extract"]').click()
    await page.locator('.distill-kb-extract-modal').waitFor({ state: 'hidden', timeout: 10_000 })
    await page.locator('.toast', { hasText: '已保存 3 张知识卡' }).waitFor({ state: 'visible', timeout: 10_000 })
    const cardsAfterExtract = await page.evaluate(() =>
      window.api.getKnowledgeSnapshot().then((snap) => snap.cards)
    )
    check(
      '知识页提炼草稿可编辑并保存为知识卡（摘要 + 2 张卡）',
      cardsAfterExtract.length === cardsBeforeNewMaterial + 3 &&
        cardsAfterExtract.some((card) => card.title === '原电池知识梳理（人工）') &&
        cardsAfterExtract.some((card) => card.title === '原电池构成') &&
        cardsAfterExtract.some((card) => card.title === '电极反应书写') &&
        (await page.evaluate(() => window.__mock.distillExtractKnowledgeCalls)) === 1,
      JSON.stringify(cardsAfterExtract.slice(-3).map((card) => card.title))
    )
    await page.locator('[data-action="split-page"]').click()
    await page.locator('.distill-confirm-modal').waitFor({ state: 'visible' })
    check('左右拆页前二次确认', (await page.locator('.distill-confirm-text').innerText()).includes('按左右拆成两页'))
    await page.locator('.distill-confirm-modal [data-action="confirm-ok"]').click()
    await page.waitForFunction(() => document.querySelectorAll('.distill-page-item').length === 2)
    await page.locator('.toast', { hasText: '已把第 1 页拆成左右两页' }).waitFor({ state: 'visible', timeout: 10_000 })
    const splitPageInfo = await page.evaluate(() => window.__mock.lastSplitPage)
    check(
      '双页摊开照片左右拆成两页（真实左右半图，左页在前）',
      (await page.locator('.distill-page-item').count()) === 2 &&
        splitPageInfo.leftPrefix.startsWith('data:image/png') &&
        splitPageInfo.rightPrefix.startsWith('data:image/png') &&
        splitPageInfo.leftWidth > 100 &&
        (await page.evaluate(() => window.__mock.distillSplitPageCalls)) === 1,
      JSON.stringify(splitPageInfo)
    )
    const newMaterialPages = await page.evaluate(() =>
      window.api.getMaterialSnapshot(2).then((snap) => snap.pages.map((page) => ({ id: page.id, name: page.originalName })))
    )
    check(
      '拆出的左半页/右半页按顺序插入并命名',
      newMaterialPages.length === 2 &&
        newMaterialPages[0].name.includes('左半') &&
        newMaterialPages[1].name.includes('右半'),
      JSON.stringify(newMaterialPages)
    )

    console.log(`\n全部 ${passed} 项渲染层 UI 检查通过。`)
  } finally {
    try {
      await browser.close()
    } catch {
      // ignore
    }
    server.close()
    try {
      fs.rmSync(uploadTempDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

main().catch((error) => {
  console.error('\nUI 测试失败:', error)
  process.exitCode = 1
})
