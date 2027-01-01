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
    if (specifier === 'electron') {
      return { url: mockElectronUrl, shortCircuit: true }
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      // 源码里的相对导入没有写 .ts 后缀（由打包器解析），这里补上以便 Node 直接运行测试
      if (specifier.startsWith('.') && context.parentURL && context.parentURL.endsWith('.ts')) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-main-'))
process.env.PORTABLE_EXECUTABLE_DIR = tempRoot

const electronMock = await import(mockElectronUrl)
const { initPaths } = await import('../src/main/paths.ts')
const { saveConfig, readApiKey } = await import('../src/main/config.ts')
const { openDatabase, closeDatabase } = await import('../src/main/db.ts')
const { registerIpc } = await import('../src/main/ipc.ts')
const { IPC } = await import('../src/shared/types.ts')
const { resolveStaticFile, resolveMediaFile, mimeTypeFor } = await import('../src/main/protocol.ts')

function startMockAiServer() {
  const state = { requests: [] }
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
      state.requests.push({ headers: req.headers, body })

      if (body.stream === false) {
        const systemContent = typeof body.messages?.[0]?.content === 'string' ? body.messages[0].content : ''
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (systemContent.includes('知识卡整理助手')) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      cards: [
                        {
                          title: '电化学解题步骤',
                          content: '### 适用信号\n遇到电化学选择题时使用。\n\n### 做法\n先判断装置类型。'
                        }
                      ]
                    })
                  }
                }
              ]
            })
          )
        } else {
          res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
        }
        return
      }

      const lastMessage = body.messages?.[body.messages.length - 1]
      const lastText = Array.isArray(lastMessage?.content)
        ? lastMessage.content[0]?.text
        : lastMessage?.content

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      if (lastText === 'STOP_TEST') {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '部分' } }] })}\n\n`)
        const timer = setTimeout(() => {
          try {
            if (!res.writableEnded) {
              res.write('data: [DONE]\n\n')
              res.end()
            }
          } catch {
            // ignore
          }
        }, 5000)
        res.on('close', () => clearTimeout(timer))
        return
      }

      for (const piece of ['先别急，', '我们一起看题干。']) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }))
  })
}

test('主进程：配置、题目历史、对话持久化、停止生成、备份与 IPC 全链路', async (t) => {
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
  const makeSender = (events) => ({
    isDestroyed: () => false,
    send: (channel, payload) => events.push({ channel, payload })
  })

  const chatWith = (payload, stopAfterMs = null) =>
    new Promise((resolve, reject) => {
      const events = []
      const sender = makeSender(events)
      const timer = setTimeout(() => reject(new Error(`等待对话结束超时: ${payload.requestId}`)), 10_000)
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      Promise.resolve()
        .then(() => handlers.get(IPC.sendChat)({ sender }, payload))
        .catch((error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(error)
        })
      // 收集事件：每次事件到来检查是否终结
      const originalSend = sender.send
      sender.send = (channel, event) => {
        originalSend(channel, event)
        if (channel === IPC.chatDone || channel === IPC.chatError) finish(events)
      }
      if (stopAfterMs != null) {
        setTimeout(() => {
          handlers.get(IPC.stopChat)({}, payload.requestId)
        }, stopAfterMs)
      }
    })

  for (const channel of [
    IPC.getConfig,
    IPC.saveConfig,
    IPC.testConfig,
    IPC.pickImage,
    IPC.createQuestion,
    IPC.updateQuestionImage,
    IPC.listQuestions,
    IPC.getQuestionDetail,
    IPC.getSourceImage,
    IPC.getCurrentQuestionId,
    IPC.setCurrentQuestionId,
    IPC.saveJudgment,
    IPC.saveError,
    IPC.deleteErrorCard,
    IPC.listErrorCards,
    IPC.openExternal,
    IPC.openDataDir,
    IPC.exportBackup,
    IPC.importBackup,
    IPC.exportStudyMarkdown,
    IPC.getKnowledgeSnapshot,
    IPC.createSubject,
    IPC.renameSubject,
    IPC.deleteSubject,
    IPC.createKnowledgeNode,
    IPC.renameKnowledgeNode,
    IPC.deleteKnowledgeNode,
    IPC.createKnowledgeCard,
    IPC.updateKnowledgeCard,
    IPC.deleteKnowledgeCard,
    IPC.generateKnowledgeCards,
    IPC.setQuestionOrganization,
    IPC.reviewKnowledgeCard,
    IPC.sendChat,
    IPC.stopChat
  ]) {
    assert.ok(handlers.has(channel), `缺少 IPC 处理器 ${channel}`)
  }

  // ===== 配置 =====
  const initial = await handlers.get(IPC.getConfig)()
  assert.equal(initial.configured, false)
  assert.equal(initial.hasApiKey, false)
  assert.equal(initial.timeoutSec, 120)
  assert.equal(initial.guidanceLevel, 'step')
  assert.equal(initial.temperature, 0.7)
  assert.equal(initial.maxHistoryMessages, 20)

  const saved = await handlers.get(IPC.saveConfig)({}, {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-vision-model',
    apiKey: 'secret-key-xyz',
    timeoutSec: 5,
    guidanceLevel: 'full',
    temperature: 1.2,
    maxHistoryMessages: 12
  })
  assert.equal(saved.configured, true)
  assert.equal(saved.hasApiKey, true)
  assert.equal(saved.model, 'mock-vision-model')
  assert.equal(saved.timeoutSec, 10, '超时时间应被限制在 10–600 秒')
  assert.equal(saved.guidanceLevel, 'full')
  assert.equal(saved.temperature, 1.2)
  assert.equal(saved.maxHistoryMessages, 12)
  const configText = fs.readFileSync(paths.configFile, 'utf8')
  assert.ok(!configText.includes('secret-key-xyz'), 'config.json 不应包含明文密钥')
  assert.equal(readApiKey(), 'secret-key-xyz')
  assert.ok(fs.existsSync(paths.secretFile))

  // 留空 apiKey 保存时保留原密钥；恢复默认强度/超时
  await handlers.get(IPC.saveConfig)({}, {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-vision-model',
    timeoutSec: 120,
    guidanceLevel: 'step',
    temperature: 0.7,
    maxHistoryMessages: 20
  })
  assert.equal(readApiKey(), 'secret-key-xyz')
  assert.ok(configText.length >= 0)
  const configAfterReset = await handlers.get(IPC.getConfig)()
  assert.equal(configAfterReset.temperature, 0.7)
  assert.equal(configAfterReset.maxHistoryMessages, 20)

  // 校验非法输入
  await assert.rejects(async () => handlers.get(IPC.saveConfig)({}, { baseUrl: '', model: 'x' }), /API 地址/)
  await assert.rejects(
    async () => handlers.get(IPC.saveConfig)({}, { baseUrl: 'ftp://x', model: 'x' }),
    /http/
  )
  await assert.rejects(
    async () => handlers.get(IPC.saveConfig)({}, { baseUrl: 'http://x', model: '' }),
    /模型名称/
  )
  await assert.rejects(
    async () =>
      handlers.get(IPC.saveConfig)({}, { baseUrl: 'http://x', model: 'x', guidanceLevel: 'bogus' }),
    /引导强度/
  )
  await assert.rejects(
    async () => handlers.get(IPC.saveConfig)({}, { baseUrl: 'http://x', model: 'x', temperature: 'abc' }),
    /温度/
  )
  await assert.rejects(
    async () => handlers.get(IPC.saveConfig)({}, { baseUrl: 'http://x', model: 'x', maxHistoryMessages: 'abc' }),
    /历史消息条数/
  )

  // ===== 测试连接 =====
  const testOk = await handlers.get(IPC.testConfig)({}, {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-vision-model'
  })
  assert.equal(testOk.ok, true)
  assert.equal(typeof testOk.latencyMs, 'number')
  assert.match(testOk.message, /连接成功/)
  const testReq = aiState.requests[aiState.requests.length - 1]
  assert.equal(testReq.body.stream, false)
  assert.equal(testReq.headers.authorization, 'Bearer secret-key-xyz')
  const testBad = await handlers.get(IPC.testConfig)({}, { baseUrl: 'ftp://x', model: 'm' })
  assert.equal(testBad.ok, false)
  assert.match(testBad.message, /http/)

  // ===== 选择图片、创建题目（含原始页面图） =====
  const sourceImage = path.join(tempRoot, 'source.png')
  fs.writeFileSync(sourceImage, makeMinimalPng(320, 240))
  electronMock.state.openDialogResult = { canceled: false, filePaths: [sourceImage] }
  const picked = await handlers.get(IPC.pickImage)(fakeEvent)
  assert.equal(picked.name, 'source.png')
  assert.ok(picked.dataUrl.startsWith('data:image/png;base64,'))
  electronMock.state.openDialogResult = { canceled: true, filePaths: [] }
  assert.equal(await handlers.get(IPC.pickImage)(fakeEvent), null)

  const created = await handlers.get(IPC.createQuestion)({}, {
    dataUrl: picked.dataUrl,
    sourceDataUrl: picked.dataUrl,
    originalName: 'source.png'
  })
  assert.ok(created.id > 0)
  assert.equal(created.hasSourceImage, true)
  assert.equal(created.imageUrl.startsWith('wb-media://local/'), true)
  const savedFile = path.join(paths.imagesDir, decodeURIComponent(created.imageUrl.replace('wb-media://local/', '')))
  assert.ok(fs.existsSync(savedFile), '裁剪后的题目图片应保存到 data/images')
  const sourceData = await handlers.get(IPC.getSourceImage)({}, created.id)
  assert.ok(sourceData && sourceData.dataUrl.startsWith('data:image/png;base64,'), '应能取回原始页面图')

  // 更新题目图片（重新裁剪）：同一题保留判断与对话
  const updatedQuestion = await handlers.get(IPC.updateQuestionImage)({}, {
    questionId: created.id,
    dataUrl: picked.dataUrl,
    sourceDataUrl: picked.dataUrl
  })
  assert.equal(updatedQuestion.id, created.id)
  assert.notEqual(updatedQuestion.imageUrl, created.imageUrl)
  assert.equal(updatedQuestion.hasSourceImage, true)

  // ===== 判断与错因 =====
  await handlers.get(IPC.saveJudgment)({}, { questionId: created.id, optionLabel: 'A', judgment: 'correct' })
  await handlers.get(IPC.saveJudgment)({}, { questionId: created.id, optionLabel: 'B', judgment: 'wrong' })
  const card = await handlers.get(IPC.saveError)({}, {
    questionId: created.id,
    optionLabel: 'B',
    tags: ['概念不清'],
    note: '方程式没写对'
  })
  assert.equal(card.questionId, created.id)
  assert.equal(card.judgment, 'wrong')
  assert.equal(card.questionImageUrl, updatedQuestion.imageUrl)
  let cards = await handlers.get(IPC.listErrorCards)()
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0].tags, ['概念不清'])

  // 编辑错因：复用 saveError 的 upsert
  await handlers.get(IPC.saveError)({}, {
    questionId: created.id,
    optionLabel: 'B',
    tags: ['概念不清', '粗心'],
    note: '编辑后的备注'
  })
  cards = await handlers.get(IPC.listErrorCards)()
  assert.equal(cards.length, 1)
  assert.equal(cards[0].note, '编辑后的备注')
  assert.deepEqual(cards[0].tags, ['概念不清', '粗心'])

  // 删除错因卡片：判断仍保留；再重新添加用于后续备份
  const cardId = cards[0].id
  assert.equal(await handlers.get(IPC.deleteErrorCard)({}, cardId), true)
  assert.equal((await handlers.get(IPC.listErrorCards)()).length, 0)
  const detailAfterDelete = await handlers.get(IPC.getQuestionDetail)({}, created.id)
  assert.equal(detailAfterDelete.judgments.A, 'correct')
  assert.equal(detailAfterDelete.judgments.B, 'wrong')
  assert.equal(await handlers.get(IPC.deleteErrorCard)({}, cardId), false)
  await handlers.get(IPC.saveError)({}, {
    questionId: created.id,
    optionLabel: 'B',
    tags: ['方法不会'],
    note: '恢复后的错因'
  })

  // ===== 知识库：学科、节点、知识卡、重点标记、复习、归类 =====
  const subject = await handlers.get(IPC.createSubject)({}, '化学')
  assert.equal(subject.name, '化学')
  const node = await handlers.get(IPC.createKnowledgeNode)({}, {
    subjectId: subject.id,
    title: '电化学'
  })
  const childNode = await handlers.get(IPC.createKnowledgeNode)({}, {
    subjectId: subject.id,
    parentId: node.id,
    title: '电极反应'
  })
  const knowledgeCard = await handlers.get(IPC.createKnowledgeCard)({}, {
    nodeId: childNode.id,
    title: '电极反应书写',
    content: '### 适用信号\n电化学选择题。\n\n### 做法\n先判断装置类型。',
    sourceQuestionId: created.id,
    isMarked: true
  })
  assert.equal(knowledgeCard.nodeId, childNode.id)
  assert.equal(knowledgeCard.isMarked, true)
  assert.equal(knowledgeCard.sourceQuestionId, created.id)
  assert.equal(knowledgeCard.sourceQuestionImageUrl, updatedQuestion.imageUrl)

  // 更新标题与内容
  const updatedCard = await handlers.get(IPC.updateKnowledgeCard)({}, {
    id: knowledgeCard.id,
    patch: { title: '电极反应书写步骤', content: '### 做法\n先判断装置类型，再写电极反应。' }
  })
  assert.equal(updatedCard.title, '电极反应书写步骤')

  // 复习调度
  const reviewedCard = await handlers.get(IPC.reviewKnowledgeCard)({}, {
    cardId: knowledgeCard.id,
    remembered: true
  })
  assert.equal(reviewedCard.reviewCount, 1)
  assert.ok(reviewedCard.nextReviewAt)

  // 把题目归入知识树节点（同时设置科目）
  await handlers.get(IPC.setQuestionOrganization)({}, {
    questionId: created.id,
    subject: '化学',
    nodeId: childNode.id
  })
  const organized = await handlers.get(IPC.getQuestionDetail)({}, created.id)
  assert.equal(organized.question.subject, '化学')
  assert.equal(organized.question.nodeId, childNode.id)

  // 快照
  const snapshot1 = await handlers.get(IPC.getKnowledgeSnapshot)()
  assert.equal(snapshot1.subjects.length, 1)
  assert.equal(snapshot1.nodes.length, 2)
  assert.equal(snapshot1.cards.length, 1)
  assert.equal(snapshot1.cards[0].title, '电极反应书写步骤')
  assert.equal(snapshot1.questions.find((item) => item.id === created.id).subject, '化学')

  // AI 生成知识卡草稿（不自动入库）
  const generated = await handlers.get(IPC.generateKnowledgeCards)({}, created.id)
  assert.equal(generated.cards.length, 1)
  assert.equal(generated.cards[0].title, '电化学解题步骤')
  const genReq = aiState.requests[aiState.requests.length - 1]
  assert.equal(genReq.body.stream, false)
  assert.match(genReq.body.messages[0].content, /知识卡整理助手/)
  const genUser = genReq.body.messages[1]
  assert.ok(Array.isArray(genUser.content))
  const genImage = genUser.content.find((part) => part.type === 'image_url')
  assert.ok(genImage && genImage.image_url.url.startsWith('data:image/png;base64,'))
  assert.ok(genUser.content[0].text.includes('错因记录'))
  assert.equal((await handlers.get(IPC.getKnowledgeSnapshot)()).cards.length, 1, '生成草稿不应自动入库')

  // ===== 题目历史与当前题 =====
  const list1 = await handlers.get(IPC.listQuestions)()
  assert.equal(list1.length, 1)
  assert.equal(list1[0].id, created.id)
  assert.equal(list1[0].judgmentCount, 2)
  assert.equal(list1[0].errorCount, 1)
  await handlers.get(IPC.setCurrentQuestionId)({}, created.id)
  assert.equal(await handlers.get(IPC.getCurrentQuestionId)(), created.id)
  await handlers.get(IPC.setCurrentQuestionId)({}, null)
  assert.equal(await handlers.get(IPC.getCurrentQuestionId)(), null)

  // ===== 对话：步骤级、讲解级、停止生成、持久化 =====
  const first = await chatWith({
    requestId: 'req-1',
    questionId: created.id,
    messages: [{ role: 'user', content: '这题我不会' }]
  })
  let request = aiState.requests[aiState.requests.length - 1]
  assert.equal(request.body.model, 'mock-vision-model')
  assert.equal(request.body.stream, true)
  assert.equal(request.body.messages[0].role, 'system')
  assert.match(request.body.messages[0].content, /步骤级/)
  assert.match(request.body.messages[0].content, /不直接给出最终答案/)
  // 重点标记的知识卡应注入 system prompt，让 AI 更关注薄弱点
  assert.match(request.body.messages[0].content, /重点标记的知识卡/)
  assert.match(request.body.messages[0].content, /电极反应书写步骤/)
  assert.match(request.body.messages[0].content, /先判断装置类型/)
  const lastUser = request.body.messages[request.body.messages.length - 1]
  assert.ok(Array.isArray(lastUser.content))
  const imagePart = lastUser.content.find((part) => part.type === 'image_url')
  assert.ok(imagePart && imagePart.image_url.url.startsWith('data:image/png;base64,'))
  const chunks = first
    .filter((event) => event.channel === IPC.chatChunk)
    .map((event) => event.payload.delta)
    .join('')
  assert.equal(chunks, '先别急，我们一起看题干。')
  assert.ok(first.some((event) => event.channel === IPC.chatDone))

  const afterFirst = await handlers.get(IPC.getQuestionDetail)({}, created.id)
  assert.equal(afterFirst.messages.length, 2)
  assert.equal(afterFirst.messages[0].role, 'user')
  assert.equal(afterFirst.messages[0].content, '这题我不会')
  assert.equal(afterFirst.messages[0].guidanceLevel, 'step')
  assert.equal(afterFirst.messages[1].role, 'assistant')
  assert.equal(afterFirst.messages[1].content, '先别急，我们一起看题干。')

  // 讲解级
  const second = await chatWith({
    requestId: 'req-2',
    questionId: created.id,
    messages: [{ role: 'user', content: '请完整讲讲' }],
    guidanceLevel: 'full'
  })
  request = aiState.requests[aiState.requests.length - 1]
  assert.match(request.body.messages[0].content, /讲解级/)
  assert.ok(second.some((event) => event.channel === IPC.chatDone))
  assert.equal((await handlers.get(IPC.getQuestionDetail)({}, created.id)).messages.length, 4)

  // 停止生成：保留已生成的部分并落盘
  const stopped = await chatWith(
    {
      requestId: 'req-3',
      questionId: created.id,
      messages: [{ role: 'user', content: 'STOP_TEST' }],
      guidanceLevel: 'hint'
    },
    300
  )
  request = aiState.requests[aiState.requests.length - 1]
  assert.match(request.body.messages[0].content, /提示级/)
  const stoppedDone = stopped.find((event) => event.channel === IPC.chatDone)
  assert.ok(stoppedDone && stoppedDone.payload.aborted === true, '停止后应收到 aborted 的 chat:done')
  assert.ok(!stopped.some((event) => event.channel === IPC.chatError))
  const partialText = stopped
    .filter((event) => event.channel === IPC.chatChunk)
    .map((event) => event.payload.delta)
    .join('')
  assert.equal(partialText, '部分')
  const afterStop = await handlers.get(IPC.getQuestionDetail)({}, created.id)
  assert.equal(afterStop.messages.length, 6)
  assert.equal(afterStop.messages[5].role, 'assistant')
  assert.equal(afterStop.messages[5].content, '部分')

  // stopChat 对不存在的请求返回 false
  assert.equal(await handlers.get(IPC.stopChat)({}, 'no-such-request'), false)

  // ===== 外部链接、数据目录 =====
  await handlers.get(IPC.openExternal)({}, 'https://example.com/article')
  assert.deepEqual(electronMock.state.openedUrls, ['https://example.com/article'])
  await assert.rejects(
    async () => handlers.get(IPC.openExternal)({}, 'file:///C:/Windows/win.ini'),
    /http/
  )
  await handlers.get(IPC.openDataDir)(fakeEvent)
  assert.ok(electronMock.state.openedPaths.includes(paths.dataDir))

  // ===== v0.10：知识库与错题 Markdown 导出 =====
  const studyExport = await handlers.get(IPC.exportStudyMarkdown)()
  assert.ok(studyExport.path.endsWith('知识库与错题.md') && fs.existsSync(studyExport.path))
  assert.equal(studyExport.cardCount, 1)
  assert.equal(studyExport.errorCount, 1)
  assert.equal(studyExport.questionCount, 1)
  const studyMd = fs.readFileSync(studyExport.path, 'utf8')
  assert.match(studyMd, /# 学习工作台 · 知识库与错题导出/)
  assert.match(studyMd, /## 知识树与知识卡/)
  assert.match(studyMd, /### 化学 \/ 电化学 \/ 电极反应/)
  assert.match(studyMd, /#### .*电极反应书写步骤/)
  assert.match(studyMd, /## 错因卡片/)
  assert.match(studyMd, /方法不会/)
  assert.match(studyMd, /恢复后的错因/)

  // ===== 备份导出、导入 =====
  const backupPath = path.join(tempRoot, 'backup.zip')
  electronMock.state.saveDialogResult = { canceled: false, filePath: backupPath }
  const exported = await handlers.get(IPC.exportBackup)(fakeEvent)
  assert.ok(exported && exported.path === backupPath && fs.existsSync(backupPath))
  const zip = new AdmZip(backupPath)
  const entryNames = zip.getEntries().map((entry) => entry.entryName.replace(/\\/g, '/'))
  assert.ok(entryNames.includes('manifest.json'))
  assert.ok(entryNames.includes('data/app.db'))
  assert.ok(entryNames.includes('config.json'))
  assert.ok(entryNames.some((name) => name.startsWith('data/images/')))
  assert.ok(!entryNames.includes('secret.dat'), '备份不应包含 secret.dat')

  // 导入前新增一道题；导入后应回到备份时的状态
  const q2 = await handlers.get(IPC.createQuestion)({}, { dataUrl: picked.dataUrl })
  assert.ok(q2.id > created.id)
  assert.equal((await handlers.get(IPC.listQuestions)()).length, 2)

  electronMock.state.openDialogResult = { canceled: false, filePaths: [backupPath] }
  electronMock.state.messageBoxResult = { response: 1, checkboxChecked: false }
  const imported = await handlers.get(IPC.importBackup)(fakeEvent)
  assert.equal(imported.restored, true)
  const listAfterImport = await handlers.get(IPC.listQuestions)()
  assert.equal(listAfterImport.length, 1)
  assert.equal(listAfterImport[0].id, created.id)
  assert.equal(listAfterImport[0].subject, '化学')
  assert.equal((await handlers.get(IPC.listErrorCards)()).length, 1)
  assert.equal((await handlers.get(IPC.getQuestionDetail)({}, created.id)).messages.length, 6)
  const snapshotAfterImport = await handlers.get(IPC.getKnowledgeSnapshot)()
  assert.equal(snapshotAfterImport.subjects.length, 1)
  assert.equal(snapshotAfterImport.nodes.length, 2)
  assert.equal(snapshotAfterImport.cards.length, 1)
  assert.equal(snapshotAfterImport.cards[0].title, '电极反应书写步骤')
  assert.equal(readApiKey(), 'secret-key-xyz', '导入备份不应影响已保存的 API Key')

  // 取消导入
  electronMock.state.messageBoxResult = { response: 0, checkboxChecked: false }
  const cancelledImport = await handlers.get(IPC.importBackup)(fakeEvent)
  assert.equal(cancelledImport.restored, false)
  electronMock.state.openDialogResult = { canceled: true, filePaths: [] }
  const abortedImport = await handlers.get(IPC.importBackup)(fakeEvent)
  assert.equal(abortedImport.restored, false)

  // 导出取消
  electronMock.state.saveDialogResult = { canceled: true, filePath: '' }
  assert.equal(await handlers.get(IPC.exportBackup)(fakeEvent), null)
})

test('协议静态文件解析：防路径穿越与 MIME', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-protocol-'))
  try {
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(root, 'index.html'), '<html></html>')
    fs.writeFileSync(path.join(root, 'assets', 'app.js'), 'console.log(1)')
    const outside = path.join(os.tmpdir(), 'outside-secret.txt')
    fs.writeFileSync(outside, 'secret')

    assert.equal(resolveStaticFile(root, '/'), path.join(root, 'index.html'))
    assert.equal(resolveStaticFile(root, '/index.html'), path.join(root, 'index.html'))
    assert.equal(resolveStaticFile(root, '/assets/app.js'), path.join(root, 'assets', 'app.js'))
    assert.equal(resolveStaticFile(root, '/assets/../index.html'), path.join(root, 'index.html'))
    assert.equal(resolveStaticFile(root, '/../outside-secret.txt'), null)
    assert.equal(resolveStaticFile(root, '/missing.js'), null)
    assert.equal(mimeTypeFor('x.js'), 'text/javascript; charset=utf-8')
    assert.equal(mimeTypeFor('x.css'), 'text/css; charset=utf-8')
    assert.equal(mimeTypeFor('x.png'), 'image/png')
    assert.equal(mimeTypeFor('x.unknown'), 'application/octet-stream')

    const images = path.join(root, 'images')
    fs.mkdirSync(images)
    fs.writeFileSync(path.join(images, 'a.png'), 'fake')
    assert.equal(resolveMediaFile(images, '/a.png'), path.join(images, 'a.png'))
    assert.equal(resolveMediaFile(images, '/sub/../a.png'), path.join(images, 'a.png'))
    assert.equal(resolveMediaFile(images, '/missing.png'), null)
    assert.equal(resolveMediaFile(images, '/../outside-secret.txt'), null)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
