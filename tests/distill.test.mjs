import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import AdmZip from 'adm-zip'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeMinimalPng } from '../scripts/minimal-png.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const mockElectronUrl = pathToFileURL(path.join(__dirname, 'mock-electron.mjs')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return { url: mockElectronUrl, shortCircuit: true }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && context.parentURL && context.parentURL.endsWith('.ts')) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-distill-main-'))
process.env.PORTABLE_EXECUTABLE_DIR = tempRoot

const electronMock = await import(mockElectronUrl)
const { initPaths } = await import('../src/main/paths.ts')
const { saveConfig, readApiKey } = await import('../src/main/config.ts')
const { openDatabase, closeDatabase, getQuestionImagePath } = await import('../src/main/db.ts')
const { registerIpc } = await import('../src/main/ipc.ts')
const { IPC } = await import('../src/shared/types.ts')

function decodeDataUrl(dataUrl) {
  const base64 = String(dataUrl).split(',')[1] || ''
  return Buffer.from(base64, 'base64')
}

function pageDataUrl(width, height) {
  return `data:image/png;base64,${makeMinimalPng(width, height).toString('base64')}`
}

function startMockAiServer() {
  const state = {
    requests: [],
    failAnalyzeNext: false,
    continuationCalls: 0,
    nextContinuationFalse: false,
    extractKnowledgeCalls: 0
  }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {
        body = {}
      }
      const system = typeof body.messages?.[0]?.content === 'string' ? body.messages[0].content : ''
      const userParts = Array.isArray(body.messages?.[1]?.content) ? body.messages[1].content : []
      const userText = userParts[0]?.text || ''
      const images = userParts.filter((part) => part.type === 'image_url')
      state.requests.push({
        system,
        userText,
        imageCount: images.length,
        model: body.model,
        stream: body.stream,
        headers: req.headers
      })
      if (body.stream === false && system.includes('整页切题助手')) {
        const pageNumber = Number((/这是第 (\d+) 页/.exec(userText) || [])[1] || 1)
        let payload
        if (pageNumber === 3) {
          payload = { pageType: 'knowledge', note: '本页为知识讲解', questions: [] }
        } else if (pageNumber === 1) {
          payload = {
            pageType: 'question',
            note: '页面底部题目可能延续到下一页',
            questions: [
              {
                number: '1',
                bbox: [40, 40, 960, 420],
                subject: '化学',
                knowledgePoint: '原电池',
                questionType: '选择题',
                difficulty: 2,
                confidence: 0.9
              },
              {
                number: '2',
                bbox: [40, 460, 960, 970],
                subject: '化学',
                knowledgePoint: '电极反应',
                questionType: '选择题',
                difficulty: 3,
                confidence: 0.85
              }
            ]
          }
        } else {
          payload = {
            pageType: 'question',
            note: '',
            questions: [
              {
                number: '2',
                bbox: [40, 40, 960, 360],
                subject: '化学',
                knowledgePoint: '电极反应',
                questionType: '选择题',
                difficulty: 3,
                confidence: 0.8
              },
              {
                number: '3',
                bbox: [40, 420, 960, 950],
                subject: '化学',
                knowledgePoint: '电解池',
                questionType: '填空题',
                difficulty: 3,
                confidence: 0.8
              }
            ]
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '```json\n' + JSON.stringify(payload) + '\n```' } }]
          })
        )
        return
      }
      if (body.stream === false && system.includes('解题与知识整理助手')) {
        if (state.failAnalyzeNext) {
          state.failAnalyzeNext = false
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('模拟的 AI 分析失败')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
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
                  })
                }
              }
            ]
          })
        )
        return
      }
      if (body.stream === false && system.includes('跨页续题判定助手')) {
        state.continuationCalls += 1
        const fromPage = Number((/图1是第 (\d+) 页的整页照片/.exec(userText) || [])[1] || 1)
        const payload =
          fromPage === 1 && !state.nextContinuationFalse
            ? {
                sameQuestion: true,
                confidence: 0.88,
                reason: '第 2 页顶部没有新题号，选项接续上一页底部',
                suggestedKnowledgePoint: '电极反应'
              }
            : {
                sameQuestion: false,
                confidence: 0.9,
                reason: '第 3 页顶部出现新的题号，属于另一道题'
              }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }))
        return
      }
      if (body.stream === false && system.includes('知识提炼助手')) {
        state.extractKnowledgeCalls += 1
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: '原电池知识梳理',
                    summary: '本页讲解原电池构成、电极反应与电子流向。',
                    cards: [
                      { title: '原电池构成', content: '### 适用信号\n判断题。\n\n### 核心内容\n负极失电子。' },
                      { title: '电极反应书写', content: '### 做法\n先判断装置类型。\n\n### 易错点\n注意介质。' }
                    ],
                    confidence: 0.9
                  })
                }
              }
            ]
          })
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }))
  })
}

test('主进程：蒸馏台全链路（资料/整页/切题/真实裁剪/合并/做题/导出/备份/删除）', async (t) => {
  const paths = initPaths()
  openDatabase(paths.dbFile)
  registerIpc()
  const handlers = electronMock.state.handlers
  const { server, state: aiState, port } = await startMockAiServer()
  t.after(() => {
    server.close()
    closeDatabase()
    fs.rmSync(tempRoot, { recursive: true, force: true })
  })

  const fakeEvent = { sender: { isDestroyed: () => false, send: () => {} } }
  const call = (channel, ...args) => handlers.get(channel)(fakeEvent, ...args)

  for (const channel of [
    IPC.getWorkspaceState,
    IPC.setWorkspaceState,
    IPC.listMaterials,
    IPC.createMaterial,
    IPC.updateMaterial,
    IPC.deleteMaterial,
    IPC.getMaterialSnapshot,
    IPC.distillAddPage,
    IPC.distillUpdatePage,
    IPC.distillDeletePage,
    IPC.distillCreateQuestion,
    IPC.distillUpdateQuestion,
    IPC.distillDeleteQuestion,
    IPC.distillMergeQuestions,
    IPC.distillSplitQuestion,
    IPC.distillMovePage,
    IPC.distillUpdateGeometry,
    IPC.distillAppendSegment,
    IPC.distillSaveAiResult,
    IPC.distillMarkReviewed,
    IPC.distillSplitPage,
    IPC.distillExtractKnowledge,
    IPC.moveKnowledgeNode,
    IPC.distillSegmentPage,
    IPC.distillAnalyzeQuestion,
    IPC.distillCheckContinuation,
    IPC.distillExport,
    IPC.distillOpenExport,
    IPC.distillExportStateFile
  ]) {
    assert.ok(handlers.has(channel), `缺少 IPC 处理器 ${channel}`)
  }

  // 初始工作区状态 & 模型配置
  assert.deepEqual(await call(IPC.getWorkspaceState), { mode: 'workbench', materialId: null, pageId: null })
  await call(IPC.saveConfig, {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-vision-model',
    apiKey: 'secret-key-distill',
    timeoutSec: 20
  })

  // 资料
  const material = await call(IPC.createMaterial, { name: '化学必修一练习册', subject: '化学' })
  assert.equal(material.name, '化学必修一练习册')
  assert.equal(material.subject, '化学')
  const renamed = await call(IPC.updateMaterial, { id: material.id, name: '化学必修一·练习册' })
  assert.equal(renamed.name, '化学必修一·练习册')
  assert.equal((await call(IPC.listMaterials)).length, 1)

  // 整页上传：落盘到 data/pages/
  const png700x1000 = pageDataUrl(700, 1000)
  const page1 = await call(IPC.distillAddPage, {
    materialId: material.id,
    dataUrl: png700x1000,
    originalName: 'page1.png',
    width: 700,
    height: 1000
  })
  const page2 = await call(IPC.distillAddPage, {
    materialId: material.id,
    dataUrl: png700x1000,
    originalName: 'page2.png',
    width: 700,
    height: 1000
  })
  assert.equal(page1.imageUrl.startsWith('wb-page://local/'), true)
  assert.equal(fs.existsSync(path.join(paths.pagesDir, decodeURIComponent(page1.imageUrl.split('/').pop()))), true)
  assert.equal(fs.readdirSync(paths.pagesDir).length, 2)

  // AI 切题第 1 页（未配置错误分支也校验一下：临时缺少 key 难模拟，跳过）
  const seg1 = await call(IPC.distillSegmentPage, {
    materialId: material.id,
    pageId: page1.id,
    imageDataUrl: png700x1000,
    pageNumber: 1,
    subjectHint: '化学 化学必修一·练习册'
  })
  assert.equal(seg1.pageType, 'question')
  assert.equal(seg1.questions.length, 2)
  assert.equal(seg1.note, '页面底部题目可能延续到下一页')
  assert.equal(seg1.questions[0].knowledgePoint, '原电池')
  assert.equal(seg1.questions[1].knowledgePoint, '电极反应')
  let req = aiState.requests[aiState.requests.length - 1]
  assert.equal(req.model, 'mock-vision-model')
  assert.equal(req.stream, false)
  assert.equal(req.imageCount, 1)
  assert.equal(req.headers.authorization, 'Bearer secret-key-distill')
  assert.match(req.system, /整页切题助手/)
  // 仅返回结果，尚未入库
  assert.equal((await call(IPC.getMaterialSnapshot, material.id)).questions.length, 0)

  // 真实裁剪：渲染层用 Canvas 从原图裁剪后提交，主进程保存并记录片段
  const crop1 = pageDataUrl(640, 380)
  const q1 = await call(IPC.distillCreateQuestion, {
    materialId: material.id,
    segments: [{ pageId: page1.id, bbox: seg1.questions[0].bbox }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: {
      subject: seg1.questions[0].subject,
      knowledgePoint: seg1.questions[0].knowledgePoint,
      questionType: seg1.questions[0].questionType,
      difficulty: seg1.questions[0].difficulty
    }
  })
  const q2 = await call(IPC.distillCreateQuestion, {
    materialId: material.id,
    segments: [{ pageId: page1.id, bbox: seg1.questions[1].bbox }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: {
      subject: seg1.questions[1].subject,
      knowledgePoint: seg1.questions[1].knowledgePoint,
      questionType: seg1.questions[1].questionType,
      difficulty: seg1.questions[1].difficulty
    }
  })
  assert.equal(q1.materialId, material.id)
  assert.equal(q1.subject, '化学')
  assert.equal(q1.knowledgePoint, '原电池')
  assert.equal(q1.segments.length, 1)
  assert.equal(q1.segments[0].pageNumber, 1)
  assert.equal(fs.existsSync(path.join(paths.imagesDir, getQuestionImagePath(q1.id).split('/').pop())), true)
  const p1Updated = await call(IPC.distillUpdatePage, {
    materialId: material.id,
    pageId: page1.id,
    processedAt: '2026-12-31T10:00:00.000Z',
    pageType: 'question',
    note: seg1.note,
    lastError: null
  })
  assert.equal(p1Updated.processedAt, '2026-12-31T10:00:00.000Z')
  assert.equal(p1Updated.note, '页面底部题目可能延续到下一页')

  // 第 2 页切题 + 2 题
  const seg2 = await call(IPC.distillSegmentPage, {
    materialId: material.id,
    pageId: page2.id,
    imageDataUrl: png700x1000,
    pageNumber: 2
  })
  assert.equal(seg2.questions.length, 2)
  const q3 = await call(IPC.distillCreateQuestion, {
    materialId: material.id,
    segments: [{ pageId: page2.id, bbox: seg2.questions[0].bbox }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: seg2.questions[0]
  })
  const q4 = await call(IPC.distillCreateQuestion, {
    materialId: material.id,
    segments: [{ pageId: page2.id, bbox: seg2.questions[1].bbox }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: seg2.questions[1]
  })
  await call(IPC.distillUpdatePage, {
    materialId: material.id,
    pageId: page2.id,
    processedAt: '2026-12-31T10:01:00.000Z',
    pageType: 'question',
    note: '',
    lastError: null
  })
  let snapshot = await call(IPC.getMaterialSnapshot, material.id)
  assert.equal(snapshot.pages.length, 2)
  assert.equal(snapshot.questions.length, 4)
  assert.deepEqual(
    snapshot.questions.map((q) => q.id),
    [q1.id, q2.id, q3.id, q4.id],
    '题目按页面顺序和 y 坐标排序'
  )
  assert.equal(snapshot.questions[2].segments[0].pageNumber, 2)
  assert.equal(snapshot.material.questionCount, 4)
  assert.equal(snapshot.material.pageCount, 2)

  // 页面顺序调整：第 2 页上移与第 1 页交换，片段 pageNumber 随之变化；再下移恢复
  const movedUp = await call(IPC.distillMovePage, { materialId: material.id, pageId: page2.id, direction: -1 })
  assert.deepEqual(movedUp.map((page) => page.id), [page2.id, page1.id])
  const movedSnapshot = await call(IPC.getMaterialSnapshot, material.id)
  assert.equal(movedSnapshot.pages[0].id, page2.id)
  assert.equal(movedSnapshot.questions.find((q) => q.id === q1.id).segments[0].pageNumber, 2)
  assert.equal(movedSnapshot.questions.find((q) => q.id === q3.id).segments[0].pageNumber, 1)
  const movedBack = await call(IPC.distillMovePage, { materialId: material.id, pageId: page2.id, direction: 1 })
  assert.deepEqual(movedBack.map((page) => page.id), [page1.id, page2.id])
  assert.equal(
    (await call(IPC.getMaterialSnapshot, material.id)).questions.find((q) => q.id === q1.id).segments[0]
      .pageNumber,
    1
  )

  // 资料不匹配保护：用第 2 页的片段创建到第 1 页的题所在资料以外的 materialId 应报错
  const other = await call(IPC.createMaterial, { name: '其他资料', subject: '' })
  await assert.rejects(
    async () =>
      call(IPC.distillCreateQuestion, {
        materialId: other.id,
        segments: [{ pageId: page1.id, bbox: [0.1, 0.1, 0.9, 0.5] }],
        dataUrl: crop1
      }),
    /题目片段与资料不匹配/
  )
  assert.equal((await call(IPC.listMaterials)).length, 2)
  await call(IPC.deleteMaterial, other.id)
  assert.equal((await call(IPC.listMaterials)).length, 1)

  // 手动修改分类
  const reclassified = await call(IPC.distillUpdateQuestion, {
    questionId: q1.id,
    patch: { knowledgePoint: '电化学·原电池', difficulty: 4 }
  })
  assert.equal(reclassified.knowledgePoint, '电化学·原电池')
  assert.equal(reclassified.difficulty, 4)

  // 自动合并跨页续题：AI 看相邻两页整页图判定（这里先只验证判定 IPC；自动合并编排在渲染层 UI 测试覆盖）
  const pagePairCheck = await call(IPC.distillCheckContinuation, {
    materialId: material.id,
    fromPageNumber: 1,
    prevQuestionId: q2.id,
    nextQuestionId: q3.id,
    prevImageDataUrl: png700x1000,
    nextImageDataUrl: png700x1000,
    prevKnowledgePoint: '电极反应',
    nextKnowledgePoint: '电极反应',
    prevPageNote: '页面底部题目可能延续到下一页',
    nextPageNote: ''
  })
  assert.equal(pagePairCheck.sameQuestion, true)
  assert.equal(pagePairCheck.confidence, 0.88)
  assert.match(pagePairCheck.reason, /没有新题号/)
  assert.equal(pagePairCheck.suggestedKnowledgePoint, '电极反应')
  req = aiState.requests[aiState.requests.length - 1]
  assert.equal(req.stream, false)
  assert.equal(req.imageCount, 2, '续题判定需要同时看相邻两页整页图')
  assert.match(req.userText, /图1是第 1 页的整页照片；图2是第 2 页的整页照片/)
  assert.match(req.userText, /上一页切题备注：页面底部题目可能延续到下一页/)
  assert.match(req.userText, /上一页最后一题的初步考点：电极反应/)
  aiState.nextContinuationFalse = true
  const separateCheck = await call(IPC.distillCheckContinuation, {
    materialId: material.id,
    fromPageNumber: 1,
    prevQuestionId: q2.id,
    nextQuestionId: q3.id,
    prevImageDataUrl: png700x1000,
    nextImageDataUrl: png700x1000
  })
  assert.equal(separateCheck.sameQuestion, false)
  assert.equal(separateCheck.confidence, 0.9)
  assert.equal(separateCheck.suggestedKnowledgePoint, '')
  assert.equal(aiState.continuationCalls, 2)
  aiState.nextContinuationFalse = false
  // 资料/题目校验：不属于该资料或页码不存在时报错
  await assert.rejects(
    async () =>
      call(IPC.distillCheckContinuation, {
        materialId: material.id,
        fromPageNumber: 9,
        prevQuestionId: q2.id,
        nextQuestionId: q3.id,
        prevImageDataUrl: png700x1000,
        nextImageDataUrl: png700x1000
      }),
    /相邻页面不存在/
  )

  // 跨页合并：q2（第 1 页底部）+ q3（第 2 页顶部）
  const oldQ2Image = getQuestionImagePath(q2.id)
  const oldQ3Image = getQuestionImagePath(q3.id)
  const mergedImage = pageDataUrl(700, 760)
  const merged = await call(IPC.distillMergeQuestions, {
    materialId: material.id,
    currentQuestionId: q2.id,
    targetQuestionId: q3.id,
    dataUrl: mergedImage,
    width: 700,
    height: 760
  })
  assert.equal(merged.id, q2.id)
  assert.equal(merged.segments.length, 2)
  assert.equal(merged.segments[0].pageNumber, 1)
  assert.equal(merged.segments[1].pageNumber, 2)
  assert.equal(fs.existsSync(path.join(paths.imagesDir, path.basename(oldQ2Image))), false, '旧裁剪图已清理')
  assert.equal(fs.existsSync(path.join(paths.imagesDir, path.basename(oldQ3Image))), false, '被合并题旧裁剪图已清理')
  assert.equal(fs.existsSync(path.join(paths.dataDir, getQuestionImagePath(merged.id))), true)
  // 涉及跨页合并题时禁止移动页面（需先拆分或删除合并题）
  await assert.rejects(
    async () => call(IPC.distillMovePage, { materialId: material.id, pageId: page1.id, direction: 1 }),
    /跨页合并题/
  )
  await assert.rejects(
    async () => call(IPC.distillMovePage, { materialId: material.id, pageId: page2.id, direction: -1 }),
    /跨页合并题/
  )
  snapshot = await call(IPC.getMaterialSnapshot, material.id)
  assert.equal(snapshot.questions.length, 3)
  assert.equal(snapshot.questions.some((q) => q.id === q3.id), false)

  // 未运行 AI 时导出：标注未运行
  const pendingExport = await call(IPC.distillExport, material.id)
  assert.equal(pendingExport.count, 3)
  assert.equal(pendingExport.unprocessed, 3)
  const pendingMd = fs.readFileSync(pendingExport.markdownPath, 'utf8')
  assert.match(pendingMd, /还有 3 道题尚未成功运行「AI 做题\+分类」/)
  assert.match(pendingMd, /跨页合并/)
  assert.match(pendingMd, /第 1 页 \+ 第 2 页/)

  // AI 做题 + 分类（单题）：main 接收渲染层压缩 JPEG data URL
  const compressed = pageDataUrl(640, 380)
  const analyzed1 = await call(IPC.distillAnalyzeQuestion, {
    questionId: q1.id,
    imageDataUrl: compressed
  })
  assert.equal(analyzed1.distillStatus, 'done')
  assert.equal(analyzed1.distillResult.answer, 'B')
  assert.equal(analyzed1.distillResult.strategy, '先判断装置类型，再写出电极反应。')
  assert.equal(analyzed1.distillResult.steps.length, 2)
  assert.deepEqual(analyzed1.distillResult.pitfalls, ['容易忽略介质参与反应。'])
  assert.equal(analyzed1.distillResult.knowledgeCards.length, 1)
  assert.equal(analyzed1.distillResult.knowledgeCards[0].title, '原电池解题步骤')
  assert.equal(analyzed1.distillResult.model, 'mock-vision-model')
  assert.ok(analyzed1.distillResult.solvedAt)
  assert.equal(analyzed1.knowledgePoint, '原电池')
  req = aiState.requests[aiState.requests.length - 1]
  assert.match(req.system, /解题与知识整理助手/)
  assert.equal(req.imageCount, 1)
  assert.match(req.userText, /题目编号：#/)

  // 跨页题：不传 imageDataUrl 时主进程读取合并后的真实裁剪图
  const analyzedMerged = await call(IPC.distillAnalyzeQuestion, { questionId: merged.id })
  assert.equal(analyzedMerged.distillStatus, 'done')
  assert.equal(analyzedMerged.distillResult.answer, 'B')
  req = aiState.requests[aiState.requests.length - 1]
  assert.equal(req.imageCount, 1)

  // AI 失败：记录错误状态与原因，重试可恢复
  aiState.failAnalyzeNext = true
  await assert.rejects(
    async () =>
      call(IPC.distillAnalyzeQuestion, { questionId: q4.id }), /AI 接口返回错误（500）/)
  let afterFail = (await call(IPC.getMaterialSnapshot, material.id)).questions.find((q) => q.id === q4.id)
  assert.equal(afterFail.distillStatus, 'error')
  assert.match(afterFail.distillError, /AI 接口返回错误（500）/)
  assert.equal(afterFail.distillResult, null)
  const analyzed4 = await call(IPC.distillAnalyzeQuestion, { questionId: q4.id })
  assert.equal(analyzed4.distillStatus, 'done')
  assert.equal(analyzed4.distillError, null)

  // AI 运行会更新分类；运行完成后仍可手动修正分类并进入导出
  const finalReclassify = await call(IPC.distillUpdateQuestion, {
    questionId: q1.id,
    patch: { knowledgePoint: '电化学·原电池' }
  })
  assert.equal(finalReclassify.knowledgePoint, '电化学·原电池')
  assert.equal(finalReclassify.distillResult.answer, 'B', '手动改分类不影响已有 AI 结果')

  // 完成状态后导出
  const exported = await call(IPC.distillExport, material.id)
  assert.equal(exported.count, 3)
  assert.equal(exported.unprocessed, 0)
  assert.ok(exported.folder.startsWith(paths.exportsDir))
  assert.equal(fs.existsSync(exported.markdownPath), true)
  assert.equal(fs.existsSync(exported.jsonPath), true)
  const md = fs.readFileSync(exported.markdownPath, 'utf8')
  assert.match(md, /# 化学必修一·练习册 · 蒸馏思路过程/)
  assert.match(md, /## 分类概览/)
  assert.match(md, /!\[题目 1（#\d+）\]\(images\/q-01\.png\)/)
  assert.match(md, /### 答案/)
  assert.match(md, /先判断装置类型，再写出电极反应。/)
  assert.match(md, /判断装置类型为原电池。/)
  assert.match(md, /容易忽略介质参与反应。/)
  assert.match(md, /原电池解题步骤/)
  assert.match(md, /电化学·原电池/)
  assert.match(md, /跨页合并/)
  assert.match(md, /第 1 页 \+ 第 2 页/)
  assert.ok(!md.includes('secret-key-distill'), '导出文件不含 API Key')
  const exportedJson = JSON.parse(fs.readFileSync(exported.jsonPath, 'utf8'))
  assert.equal(exportedJson.app, '学习工作台')
  assert.equal(exportedJson.appVersion, '1.0.1')
  assert.equal(exportedJson.material.name, '化学必修一·练习册')
  assert.equal(exportedJson.pages.length, 2)
  assert.equal(exportedJson.questions.length, 3)
  assert.equal(exportedJson.questions[1].segments.length, 2)
  assert.equal(exportedJson.questions[0].ai.answer, 'B')
  const exportedImages = fs.readdirSync(path.join(exported.folder, 'images'))
  assert.equal(exportedImages.length, 3)
  assert.deepEqual(exportedImages.sort(), ['q-01.png', 'q-02.png', 'q-03.png'])
  assert.ok(!JSON.stringify(exportedJson).includes('secret-key-distill'))

  // ===== V1.0：学科状态文件（按学科聚合全部资料/题目/AI 结果/知识卡，输出 Markdown + JSON） =====
  const stateExport = await call(IPC.distillExportStateFile, '化学')
  assert.equal(stateExport.subject, '化学')
  assert.equal(stateExport.materialCount, 1)
  assert.equal(stateExport.pageCount, 2)
  assert.equal(stateExport.questionCount, 3)
  assert.equal(stateExport.doneCount, 3)
  assert.equal(stateExport.reviewedCount, 0)
  assert.equal(stateExport.cardCount, 3)
  assert.equal(fs.existsSync(stateExport.path), true)
  assert.equal(fs.existsSync(stateExport.jsonPath), true)
  const stateMd = fs.readFileSync(stateExport.path, 'utf8')
  assert.match(stateMd, /# 学科状态文件 · 化学/)
  assert.match(stateMd, /## 一、知识地图（按考点聚合）/)
  assert.match(stateMd, /### 原电池（2 题）/)
  assert.match(stateMd, /### 电化学·原电池（1 题）/)
  assert.match(stateMd, /## 二、逐题记忆/)
  assert.match(stateMd, /## 三、AI 知识卡索引/)
  assert.match(stateMd, /待核对/)
  assert.match(stateMd, /原电池解题步骤/)
  assert.ok(!stateMd.includes('secret-key-distill'))
  const stateJson = JSON.parse(fs.readFileSync(stateExport.jsonPath, 'utf8'))
  assert.equal(stateJson.appVersion, '1.0.1')
  assert.equal(stateJson.subject, '化学')
  assert.equal(stateJson.stats.questionCount, 3)
  assert.equal(stateJson.questions.length, 3)
  assert.equal(stateJson.questions[0].ai.answer, 'B')
  await assert.rejects(async () => call(IPC.distillExportStateFile, '不存在的学科'), /还没有蒸馏资料/)

  // 打开导出文件夹：仅允许 exports 目录内
  electronMock.state.openedPaths.length = 0
  await call(IPC.distillOpenExport, exported.folder)
  assert.equal(electronMock.state.openedPaths.length, 1)
  assert.equal(path.resolve(electronMock.state.openedPaths[0]), path.resolve(exported.folder))
  await assert.rejects(
    async () =>
      call(IPC.distillOpenExport, tempRoot), /只能打开导出的文件夹/)
  await assert.rejects(
    async () =>
      call(IPC.distillOpenExport, path.dirname(exported.folder)), /只能打开导出的文件夹/)

  // 备份：包含 data/pages 与 data/images；导入恢复资料/整页/片段/AI 结果
  const backupPath = path.join(tempRoot, 'distill-backup.zip')
  electronMock.state.saveDialogResult = { canceled: false, filePath: backupPath }
  const backup = await call(IPC.exportBackup)
  assert.equal(backup.path, backupPath)
  const zip = new AdmZip(backupPath)
  const names = zip.getEntries().map((entry) => entry.entryName.replace(/\\/g, '/'))
  assert.ok(names.includes('data/app.db'))
  assert.ok(names.some((name) => name.startsWith('data/pages/')))
  assert.equal(names.filter((name) => name.startsWith('data/pages/')).length, 2)
  assert.ok(names.some((name) => name.startsWith('data/images/')))
  assert.ok(!names.includes('secret.dat'))

  // 修改当前数据：新增一道题（删除后再导入看回滚）
  const extraPage = await call(IPC.distillAddPage, {
    materialId: material.id,
    dataUrl: png700x1000,
    originalName: 'extra.png',
    width: 700,
    height: 1000
  })
  const extraQ = await call(IPC.distillCreateQuestion, {
    materialId: material.id,
    segments: [{ pageId: extraPage.id, bbox: [0.1, 0.1, 0.9, 0.5] }],
    dataUrl: crop1
  })
  assert.equal((await call(IPC.getMaterialSnapshot, material.id)).pages.length, 3)

  electronMock.state.openDialogResult = { canceled: false, filePaths: [backupPath] }
  electronMock.state.messageBoxResult = { response: 1, checkboxChecked: false }
  const imported = await call(IPC.importBackup)
  assert.equal(imported.restored, true)
  const restored = await call(IPC.getMaterialSnapshot, material.id)
  assert.equal(restored.pages.length, 2, '导入备份后页面恢复为导出时状态')
  assert.equal(restored.questions.length, 3)
  assert.equal(restored.questions.some((q) => q.id === extraQ.id), false)
  assert.equal(restored.questions[0].distillStatus, 'done')
  assert.equal(restored.questions[0].distillResult.answer, 'B')
  assert.equal(restored.questions[1].segments.length, 2)
  assert.equal(fs.readdirSync(paths.pagesDir).length, 2)
  assert.equal(fs.readdirSync(paths.imagesDir).filter((name) => name.startsWith('q-')).length >= 3, true)
  assert.equal(readApiKey(), 'secret-key-distill', '导入备份不应影响 API Key')

  // 删除页面 1：级联删除 q1 与跨页合并题（含第 2 页片段），保留第 2 页的 q4
  const q1Image = getQuestionImagePath(q1.id)
  const mergedImagePath = getQuestionImagePath(merged.id)
  const page1Path = fs.readdirSync(paths.pagesDir).sort((a, b) => {
    const sa = fs.statSync(path.join(paths.pagesDir, a)).mtimeMs
    const sb = fs.statSync(path.join(paths.pagesDir, b)).mtimeMs
    return sa - sb
  })
  // 直接用 snapshot 的页面 id 定位文件（page1 是最先创建的）
  const firstPageRel = restored.pages[0].imageUrl.split('/').pop()
  const firstPageFile = path.join(paths.pagesDir, decodeURIComponent(firstPageRel))
  assert.equal(fs.existsSync(firstPageFile), true)
  const deletion = await call(IPC.distillDeletePage, { materialId: material.id, pageId: restored.pages[0].id })
  assert.equal(deletion.deletedQuestions, 2)
  const afterDelete = await call(IPC.getMaterialSnapshot, material.id)
  assert.equal(afterDelete.pages.length, 1)
  assert.equal(afterDelete.questions.length, 1)
  assert.equal(afterDelete.questions[0].id, q4.id)
  assert.equal(fs.existsSync(firstPageFile), false)
  assert.equal(fs.existsSync(path.join(paths.dataDir, q1Image)), false)
  assert.equal(fs.existsSync(path.join(paths.dataDir, mergedImagePath)), false)
  assert.ok(page1Path.length === 2)

  // 删除资料：清理剩余页面/题目文件
  const remainingPageFile = path.join(paths.pagesDir, decodeURIComponent(afterDelete.pages[0].imageUrl.split('/').pop()))
  const remainingQImage = getQuestionImagePath(q4.id)
  assert.equal(fs.existsSync(remainingPageFile), true)
  assert.equal(await call(IPC.deleteMaterial, material.id), true)
  assert.equal(fs.existsSync(remainingPageFile), false)
  assert.equal(fs.existsSync(path.join(paths.dataDir, remainingQImage)), false)
  assert.equal((await call(IPC.listMaterials)).length, 0)
  assert.equal((await call(IPC.getWorkspaceState)).materialId, null)

  // 工作区状态持久化
  const m2 = await call(IPC.createMaterial, { name: '物理错题本', subject: '物理' })
  const p = await call(IPC.distillAddPage, { materialId: m2.id, dataUrl: png700x1000, originalName: 'p.png' })
  const ws = await call(IPC.setWorkspaceState, { mode: 'distill', materialId: m2.id, pageId: p.id })
  assert.deepEqual(ws, { mode: 'distill', materialId: m2.id, pageId: p.id })
  assert.deepEqual(await call(IPC.getWorkspaceState), ws)
  // 完成该页（空题）后导出应报错
  await call(IPC.distillUpdatePage, {
    materialId: m2.id,
    pageId: p.id,
    processedAt: '2026-12-31T10:10:00.000Z',
    pageType: 'knowledge',
    note: '知识讲解页',
    lastError: null
  })
  await assert.rejects(
    async () =>
      call(IPC.distillExport, m2.id), /还没有题目，无法导出/)

  // ===== v0.9：知识讲解页提炼（渲染层传压缩图 / 不传图时主进程读取整页原图） =====
  const extracted = await call(IPC.distillExtractKnowledge, {
    materialId: m2.id,
    pageId: p.id,
    imageDataUrl: png700x1000
  })
  assert.equal(extracted.title, '原电池知识梳理')
  assert.match(extracted.summary, /原电池构成/)
  assert.equal(extracted.cards.length, 2)
  assert.equal(extracted.cards[0].title, '原电池构成')
  assert.equal(extracted.cards[1].title, '电极反应书写')
  assert.equal(extracted.confidence, 0.9)
  let extractReq = aiState.requests[aiState.requests.length - 1]
  assert.equal(extractReq.stream, false)
  assert.equal(extractReq.imageCount, 1)
  assert.match(extractReq.system, /知识提炼助手/)
  assert.match(extractReq.userText, /这是第 1 页知识讲解\/笔记页/)
  assert.match(extractReq.userText, /资料\/学科提示：物理 物理错题本/)
  // 不传 imageDataUrl：主进程读取 data/pages 里的整页原图
  const extractedFallback = await call(IPC.distillExtractKnowledge, { materialId: m2.id, pageId: p.id })
  assert.equal(extractedFallback.cards.length, 2)
  assert.equal(aiState.extractKnowledgeCalls, 2)
  extractReq = aiState.requests[aiState.requests.length - 1]
  assert.equal(extractReq.imageCount, 1)

  // ===== v0.9：知识树节点同级上移/下移（主进程 IPC） =====
  const nodeSubject = await call(IPC.createSubject, '化学')
  const root1 = await call(IPC.createKnowledgeNode, { subjectId: nodeSubject.id, title: '电化学' })
  const root2 = await call(IPC.createKnowledgeNode, { subjectId: nodeSubject.id, title: '电解池' })
  const movedNodes = await call(IPC.moveKnowledgeNode, { id: root2.id, direction: -1 })
  assert.deepEqual(
    movedNodes.filter((node) => node.subjectId === nodeSubject.id && node.parentId == null).map((node) => node.id),
    [root2.id, root1.id]
  )
  await assert.rejects(
    async () => call(IPC.moveKnowledgeNode, { id: 999999, direction: -1 }),
    /节点不存在/
  )
  await call(IPC.deleteSubject, nodeSubject.id)

  // ===== v0.7：拆分跨页合并题（主进程真实保存拆分图、删除旧合并题图、清空 AI 结果） =====
  const m3 = await call(IPC.createMaterial, { name: '拆分测试资料', subject: '化学' })
  const sPage1 = await call(IPC.distillAddPage, { materialId: m3.id, dataUrl: png700x1000, originalName: 's1.png' })
  const sPage2 = await call(IPC.distillAddPage, { materialId: m3.id, dataUrl: png700x1000, originalName: 's2.png' })
  const sA = await call(IPC.distillCreateQuestion, {
    materialId: m3.id,
    segments: [{ pageId: sPage1.id, bbox: [0.1, 0.7, 0.9, 0.96] }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: { knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 }
  })
  const sB = await call(IPC.distillCreateQuestion, {
    materialId: m3.id,
    segments: [{ pageId: sPage2.id, bbox: [0.1, 0.02, 0.9, 0.3] }],
    dataUrl: crop1,
    width: 640,
    height: 380,
    classification: { knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 }
  })
  await call(IPC.distillMergeQuestions, {
    materialId: m3.id,
    currentQuestionId: sA.id,
    targetQuestionId: sB.id,
    dataUrl: pageDataUrl(700, 760),
    width: 700,
    height: 760
  })
  const oldSplitSourceImage = getQuestionImagePath(sA.id)
  const analyzedForSplit = await call(IPC.distillAnalyzeQuestion, { questionId: sA.id })
  assert.equal(analyzedForSplit.distillStatus, 'done')
  assert.equal(analyzedForSplit.segments.length, 2)
  await assert.rejects(
    async () => call(IPC.distillMovePage, { materialId: m3.id, pageId: sPage1.id, direction: 1 }),
    /跨页合并题/
  )

  const splitResult = await call(IPC.distillSplitQuestion, {
    questionId: sA.id,
    pieces: [
      { dataUrl: pageDataUrl(640, 380), width: 640, height: 380 },
      { dataUrl: pageDataUrl(640, 380), width: 640, height: 380 }
    ]
  })
  assert.equal(splitResult.kept.id, sA.id)
  assert.equal(splitResult.kept.segments.length, 1)
  assert.equal(splitResult.kept.segments[0].pageId, sPage1.id)
  assert.equal(splitResult.kept.distillResult, null)
  assert.equal(splitResult.kept.distillStatus, 'idle')
  assert.equal(splitResult.created.length, 1)
  assert.equal(splitResult.created[0].segments.length, 1)
  assert.equal(splitResult.created[0].segments[0].pageId, sPage2.id)
  assert.equal(splitResult.created[0].knowledgePoint, '原电池')
  assert.equal(splitResult.created[0].questionType, '选择题')
  assert.equal(splitResult.created[0].distillResult, null)
  const keptAfterSplit = getQuestionImagePath(sA.id)
  const createdAfterSplit = getQuestionImagePath(splitResult.created[0].id)
  assert.notEqual(keptAfterSplit, oldSplitSourceImage)
  assert.equal(fs.existsSync(path.join(paths.dataDir, oldSplitSourceImage)), false, '旧合并题图已删除')
  assert.equal(fs.existsSync(path.join(paths.dataDir, keptAfterSplit)), true)
  assert.equal(fs.existsSync(path.join(paths.dataDir, createdAfterSplit)), true)
  assert.equal((await call(IPC.getMaterialSnapshot, m3.id)).questions.length, 2)
  // 拆分后不再有跨页合并题：页面可移动
  const movedAfterSplit = await call(IPC.distillMovePage, { materialId: m3.id, pageId: sPage2.id, direction: -1 })
  assert.deepEqual(movedAfterSplit.map((page) => page.id), [sPage2.id, sPage1.id])
  const restoredOrder = await call(IPC.distillMovePage, { materialId: m3.id, pageId: sPage2.id, direction: 1 })
  assert.deepEqual(restoredOrder.map((page) => page.id), [sPage1.id, sPage2.id])

  // ===== v0.8：题目框调整、补充选区、AI 结果人工编辑与核对 =====
  const analyzedKept = await call(IPC.distillAnalyzeQuestion, { questionId: sA.id })
  assert.equal(analyzedKept.distillReviewed, false, 'AI 新结果默认待核对')
  const reviewedOn = await call(IPC.distillMarkReviewed, { questionId: sA.id, reviewed: true })
  assert.equal(reviewedOn.distillReviewed, true)
  const reviewedOff = await call(IPC.distillMarkReviewed, { questionId: sA.id, reviewed: false })
  assert.equal(reviewedOff.distillReviewed, false)
  const editedAi = await call(IPC.distillSaveAiResult, {
    questionId: sA.id,
    patch: {
      answer: 'C（人工修正）',
      steps: ['新步骤 1', '新步骤 2'],
      knowledgeCards: [{ title: '人工修正知识卡', content: '### 要点\n人工整理内容' }]
    }
  })
  assert.equal(editedAi.distillResult.answer, 'C（人工修正）')
  assert.equal(editedAi.distillResult.strategy, '先判断装置类型，再写出电极反应。', '未编辑字段保持不变')
  assert.equal(editedAi.distillResult.model, 'mock-vision-model')
  assert.equal(editedAi.distillResult.knowledgeCards[0].title, '人工修正知识卡')
  assert.equal(editedAi.distillReviewed, true, '保存人工编辑后自动标记已核对')
  assert.equal(editedAi.distillStatus, 'done')

  const imageBeforeGeometry = getQuestionImagePath(sA.id)
  const geometryUpdated = await call(IPC.distillUpdateGeometry, {
    questionId: sA.id,
    segmentIndex: 0,
    bbox: [0.2, 0.72, 0.82, 0.95],
    dataUrl: pageDataUrl(640, 380),
    width: 640,
    height: 380
  })
  assert.deepEqual(geometryUpdated.segments[0].bbox, [0.2, 0.72, 0.82, 0.95])
  assert.equal(geometryUpdated.distillStatus, 'idle')
  assert.equal(geometryUpdated.distillResult, null)
  assert.equal(geometryUpdated.distillReviewed, false)
  const imageAfterGeometry = getQuestionImagePath(sA.id)
  assert.notEqual(imageAfterGeometry, imageBeforeGeometry)
  assert.equal(fs.existsSync(path.join(paths.dataDir, imageBeforeGeometry)), false, '旧题图已清理')
  assert.equal(fs.existsSync(path.join(paths.dataDir, imageAfterGeometry)), true)

  const imageBeforeAppend = imageAfterGeometry
  const appended = await call(IPC.distillAppendSegment, {
    questionId: sA.id,
    pageId: sPage2.id,
    bbox: [0.1, 0.05, 0.9, 0.3],
    dataUrl: pageDataUrl(700, 600),
    width: 700,
    height: 600
  })
  assert.equal(appended.segments.length, 2)
  assert.equal(appended.segments[1].pageId, sPage2.id)
  assert.equal(appended.segments[1].pageNumber, 2)
  assert.equal(appended.knowledgePoint, '原电池')
  assert.equal(appended.distillStatus, 'idle')
  assert.equal(appended.distillResult, null)
  assert.equal(appended.distillReviewed, false)
  const imageAfterAppend = getQuestionImagePath(sA.id)
  assert.notEqual(imageAfterAppend, imageBeforeAppend)
  assert.equal(fs.existsSync(path.join(paths.dataDir, imageBeforeAppend)), false, '追加选区前的题图已清理')
  assert.equal(fs.existsSync(path.join(paths.dataDir, imageAfterAppend)), true)
  // 无 AI 结果时不能编辑/核对
  await assert.rejects(
    async () => call(IPC.distillSaveAiResult, { questionId: sA.id, patch: { answer: 'X' } }),
    /还没有 AI 结果可编辑/
  )
  await assert.rejects(
    async () => call(IPC.distillMarkReviewed, { questionId: sA.id, reviewed: true }),
    /还没有 AI 结果可核对/
  )
  // 非法拆分：单片段题不能再拆；多片段题图片数量不匹配报错
  await assert.rejects(
    async () =>
      call(IPC.distillSplitQuestion, {
        questionId: splitResult.created[0].id,
        pieces: [{ dataUrl: pageDataUrl(640, 380) }]
      }),
    /只有合并过的跨页题才能拆分/
  )
  await assert.rejects(
    async () => call(IPC.distillSplitQuestion, { questionId: sA.id, pieces: [{ dataUrl: pageDataUrl(640, 380) }] }),
    /拆分图片数量与题目片段数量不一致/
  )
  // 清理 m3：删除资料同时清理页面/题目图（sA 当前图为 append 后的图）
  assert.equal(await call(IPC.deleteMaterial, m3.id), true)
  assert.equal(fs.existsSync(path.join(paths.dataDir, imageAfterAppend)), false)
  assert.equal(fs.existsSync(path.join(paths.dataDir, createdAfterSplit)), false)
  assert.equal(fs.existsSync(path.join(paths.dataDir, keptAfterSplit)), false, '拆分时的图已在调整框时清理')

  // ===== v0.9：双页摊开照片左右拆成两页（主进程保存左右半图、原页题目级联删除） =====
  const m4 = await call(IPC.createMaterial, { name: '双页拆页测试', subject: '化学' })
  const spread = await call(IPC.distillAddPage, {
    materialId: m4.id,
    dataUrl: png700x1000,
    originalName: 'spread.png'
  })
  const next = await call(IPC.distillAddPage, { materialId: m4.id, dataUrl: png700x1000, originalName: 'next.png' })
  const sq = await call(IPC.distillCreateQuestion, {
    materialId: m4.id,
    segments: [{ pageId: spread.id, bbox: [0.1, 0.1, 0.9, 0.5] }],
    dataUrl: crop1
  })
  const spreadFile = path.join(paths.pagesDir, decodeURIComponent(spread.imageUrl.split('/').pop()))
  const sqImageBefore = getQuestionImagePath(sq.id)
  assert.equal(fs.existsSync(spreadFile), true)
  const splitPageResult = await call(IPC.distillSplitPage, {
    materialId: m4.id,
    pageId: spread.id,
    left: { dataUrl: pageDataUrl(350, 1000), width: 350, height: 1000 },
    right: { dataUrl: pageDataUrl(350, 1000), width: 350, height: 1000 }
  })
  assert.equal(splitPageResult.deletedQuestions, 1)
  assert.deepEqual(
    splitPageResult.pages.map((page) => page.id),
    [splitPageResult.leftPageId, splitPageResult.rightPageId, next.id]
  )
  assert.equal(splitPageResult.pages[0].originalName, 'spread.png（左半）')
  assert.equal(splitPageResult.pages[1].originalName, 'spread.png（右半）')
  assert.equal(splitPageResult.pages[0].imageUrl.startsWith('wb-page://local/'), true)
  assert.equal(splitPageResult.pages[1].imageUrl.startsWith('wb-page://local/'), true)
  assert.equal((await call(IPC.getMaterialSnapshot, m4.id)).questions.length, 0)
  assert.equal(fs.existsSync(spreadFile), false, '原整页图已删除')
  assert.equal(fs.existsSync(path.join(paths.dataDir, sqImageBefore)), false, '原页题目图已删除')
  const splitLeftFile = path.join(paths.pagesDir, decodeURIComponent(splitPageResult.pages[0].imageUrl.split('/').pop()))
  const splitRightFile = path.join(paths.pagesDir, decodeURIComponent(splitPageResult.pages[1].imageUrl.split('/').pop()))
  assert.equal(fs.existsSync(splitLeftFile), true)
  assert.equal(fs.existsSync(splitRightFile), true)
  assert.equal(await call(IPC.deleteMaterial, m4.id), true)
  assert.equal(fs.existsSync(splitLeftFile), false)
  assert.equal(fs.existsSync(splitRightFile), false)
})
