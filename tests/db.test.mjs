import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  openDatabase,
  closeDatabase,
  insertQuestion,
  getQuestion,
  getQuestionImagePath,
  getQuestionSourcePath,
  updateQuestionImage,
  listQuestions,
  getJudgments,
  saveJudgment,
  saveError,
  listErrorCards,
  deleteErrorCard,
  appendChatExchange,
  listChatMessages,
  getCurrentQuestionId,
  setCurrentQuestionId,
  listSubjects,
  createSubject,
  renameSubject,
  deleteSubject,
  listKnowledgeNodes,
  createKnowledgeNode,
  renameKnowledgeNode,
  deleteKnowledgeNode,
  moveKnowledgeNode,
  listKnowledgeCards,
  createKnowledgeCard,
  updateKnowledgeCard,
  deleteKnowledgeCard,
  reviewKnowledgeCard,
  listMarkedKnowledgeCards,
  setQuestionOrganization,
  listMaterials,
  createMaterial,
  updateMaterial,
  listMaterialPages,
  listMaterialQuestions,
  addMaterialPage,
  updateMaterialPage,
  createDistilledQuestion,
  getDistillQuestion,
  updateDistillQuestionClassification,
  completeDistillQuestion,
  failDistillQuestion,
  mergeDistilledQuestions,
  splitDistilledQuestion,
  moveMaterialPage,
  updateDistillQuestionGeometry,
  appendQuestionSegment,
  saveDistillAiResult,
  setDistillReviewed,
  deleteDistilledQuestion,
  deleteMaterialPage,
  splitMaterialPage,
  deleteMaterial,
  getMaterialSnapshot,
  getWorkspaceState,
  setWorkspaceState,
  listMaterialQuestionImagePaths,
  listPageQuestionImagePaths,
  getMaterialPageImagePath
} from '../src/main/db.ts'

test('数据库迁移、题目、判断、错因卡片与保留表', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-db-'))
  const dbFile = path.join(tempDir, 'app.db')

  try {
    const db = openDatabase(dbFile)

    // 迁移版本
    const version = db.prepare('PRAGMA user_version').get().user_version
    assert.equal(version, 5)

    // 表存在
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name)
    for (const expected of [
      'questions',
      'option_judgments',
      'subjects',
      'knowledge_nodes',
      'knowledge_cards',
      'distillation_state',
      'chat_messages',
      'app_state',
      'materials',
      'material_pages',
      'question_segments'
    ]) {
      assert.ok(tables.includes(expected), `缺少表 ${expected}`)
    }

    // v2 列存在
    const questionColumns = db
      .prepare('PRAGMA table_info(questions)')
      .all()
      .map((row) => row.name)
    assert.ok(questionColumns.includes('source_image_path'))
    assert.ok(questionColumns.includes('updated_at'))
    assert.ok(questionColumns.includes('knowledge_node_id'))
    assert.ok(questionColumns.includes('question_type'))
    assert.ok(questionColumns.includes('difficulty'))
    assert.ok(questionColumns.includes('knowledge_point'))
    assert.ok(questionColumns.includes('distill_status'))
    assert.ok(questionColumns.includes('distill_error'))
    assert.ok(questionColumns.includes('distill_result'))
    assert.ok(questionColumns.includes('image_width'))
    assert.ok(questionColumns.includes('image_height'))
    assert.ok(questionColumns.includes('distill_reviewed'))

    // 题目写入（带原始页面图）
    const q1 = insertQuestion('images/q1.png', 'images/q1-source.png')
    assert.ok(q1.id > 0)
    assert.equal(q1.hasSourceImage, true)
    assert.equal(q1.imageUrl, 'wb-media://local/q1.png')
    assert.equal(getQuestionImagePath(q1.id), 'images/q1.png')
    assert.equal(getQuestionSourcePath(q1.id), 'images/q1-source.png')

    // 更新题目图片，保留原图字段（未传新原图时）
    const updated = updateQuestionImage(q1.id, 'images/q1-v2.png')
    assert.equal(updated.imageUrl, 'wb-media://local/q1-v2.png')
    assert.equal(updated.hasSourceImage, true)
    assert.equal(getQuestionSourcePath(q1.id), 'images/q1-source.png')

    // 同一选项重复判断应覆盖而非新增
    saveJudgment({ questionId: q1.id, optionLabel: 'A', judgment: 'correct' })
    saveJudgment({ questionId: q1.id, optionLabel: 'A', judgment: 'wrong' })
    const judgmentRows = db
      .prepare('SELECT * FROM option_judgments WHERE question_id = ? AND option_label = ?')
      .all(q1.id, 'A')
    assert.equal(judgmentRows.length, 1)
    assert.equal(judgmentRows[0].judgment, 'wrong')

    // 记录错因（带标签 + 备注）
    const card = saveError({
      questionId: q1.id,
      optionLabel: 'B',
      tags: ['概念不清', '审题偏差', '概念不清'],
      note: '沉淀溶解平衡没有先写方程式'
    })
    assert.equal(card.optionLabel, 'B')
    assert.deepEqual(card.tags, ['概念不清', '审题偏差'])
    assert.equal(card.note, '沉淀溶解平衡没有先写方程式')
    assert.equal(card.questionImageUrl, 'wb-media://local/q1-v2.png')
    // 没有先选判断时，按错误记录
    assert.equal(card.judgment, 'wrong')

    // 空标签且空备注应拒绝
    assert.throws(
      () => saveError({ questionId: q1.id, optionLabel: 'C', tags: [], note: '   ' }),
      /至少选择一个错因标签/
    )

    // 只有判断、没有错因的选项不出现在知识区
    saveJudgment({ questionId: q1.id, optionLabel: 'D', judgment: 'unknown' })
    let cards = listErrorCards()
    assert.equal(cards.length, 1)
    assert.equal(cards[0].id, card.id)

    // 第二次保存同一选项错因：更新而不是新增卡片
    saveError({ questionId: q1.id, optionLabel: 'B', tags: ['粗心'], note: '' })
    cards = listErrorCards()
    assert.equal(cards.length, 1)
    assert.deepEqual(cards[0].tags, ['粗心'])
    assert.equal(cards[0].note, '')

    // 删除错因卡片：清除标签备注，判断状态保留
    assert.equal(deleteErrorCard(card.id), true)
    cards = listErrorCards()
    assert.equal(cards.length, 0)
    const bJudgment = getJudgments(q1.id)
    assert.equal(bJudgment.B, 'wrong')
    // 重复删除返回 false
    assert.equal(deleteErrorCard(card.id), false)
    // 重新添加错因卡片
    const cardAgain = saveError({ questionId: q1.id, optionLabel: 'B', tags: ['方法不会'], note: '不会构造' })
    assert.ok(cardAgain.id > 0)

    // 新增另一道题与错因，列表按更新时间倒序
    const q2 = insertQuestion('images/q2.png')
    assert.equal(q2.hasSourceImage, false)
    const card2 = saveError({ questionId: q2.id, optionLabel: 'A', tags: ['方法不会'], note: '不会构造' })
    cards = listErrorCards()
    assert.equal(cards.length, 2)
    assert.equal(cards[0].id, card2.id)

    // 题目历史列表与统计
    const questions = listQuestions()
    assert.equal(questions.length, 2)
    assert.equal(questions[0].id, q2.id)
    assert.equal(questions[0].judgmentCount, 1)
    assert.equal(questions[0].errorCount, 1)
    assert.equal(questions[1].id, q1.id)
    assert.equal(questions[1].judgmentCount, 3)
    assert.equal(questions[1].errorCount, 1)

    // 对话记录
    appendChatExchange(q1.id, '这题我不会', '先看题干。', 'step')
    appendChatExchange(q1.id, '下一步呢', '先写方程式。', 'hint')
    const chat = listChatMessages(q1.id)
    assert.equal(chat.length, 4)
    assert.equal(chat[0].role, 'user')
    assert.equal(chat[0].content, '这题我不会')
    assert.equal(chat[0].guidanceLevel, 'step')
    assert.equal(chat[1].role, 'assistant')
    assert.equal(chat[1].content, '先看题干。')
    assert.equal(chat[3].guidanceLevel, 'hint')
    assert.equal(listChatMessages(q2.id).length, 0)

    // 当前题目状态
    assert.equal(getCurrentQuestionId(), null)
    setCurrentQuestionId(q1.id)
    assert.equal(getCurrentQuestionId(), q1.id)
    setCurrentQuestionId(null)
    assert.equal(getCurrentQuestionId(), null)
    // 不存在的题目会被忽略
    setCurrentQuestionId(99999)
    assert.equal(getCurrentQuestionId(), null)

    // ===== 学科、知识树、知识卡、复习与归类 =====
    const subject = createSubject('化学')
    assert.equal(subject.name, '化学')
    assert.equal(listSubjects().length, 1)
    assert.throws(() => createSubject('化学'), /同名学科/)

    const node = createKnowledgeNode({ subjectId: subject.id, title: '电化学' })
    const child = createKnowledgeNode({ subjectId: subject.id, parentId: node.id, title: '电极反应' })
    assert.equal(listKnowledgeNodes().length, 2)
    assert.equal(child.parentId, node.id)
    const renamedNode = renameKnowledgeNode(child.id, '电极反应式')
    assert.equal(renamedNode.title, '电极反应式')

    const knowledgeCard = createKnowledgeCard({
      nodeId: child.id,
      title: '电极反应书写',
      content: '### 做法\n先判断装置类型。',
      sourceQuestionId: q1.id,
      isMarked: false
    })
    assert.equal(knowledgeCard.nodeId, child.id)
    assert.equal(knowledgeCard.isMarked, false)
    assert.equal(knowledgeCard.sourceQuestionId, q1.id)
    assert.equal(knowledgeCard.sourceQuestionImageUrl, 'wb-media://local/q1-v2.png')
    assert.equal(knowledgeCard.reviewCount, 0)
    assert.equal(listKnowledgeCards().length, 1)
    assert.equal(listMarkedKnowledgeCards().length, 0)

    const marked = updateKnowledgeCard(knowledgeCard.id, { isMarked: true, title: '电极反应书写步骤' })
    assert.equal(marked.isMarked, true)
    assert.equal(marked.title, '电极反应书写步骤')
    assert.equal(listMarkedKnowledgeCards().length, 1)

    const reviewed = reviewKnowledgeCard(knowledgeCard.id, true)
    assert.equal(reviewed.reviewCount, 1)
    assert.ok(reviewed.lastReviewedAt)
    assert.ok(reviewed.nextReviewAt)
    const reviewedAgain = reviewKnowledgeCard(knowledgeCard.id, false)
    assert.equal(reviewedAgain.reviewCount, 2)

    setQuestionOrganization(q1.id, '化学', child.id)
    assert.equal(getQuestion(q1.id).subject, '化学')
    assert.equal(getQuestion(q1.id).nodeId, child.id)
    assert.equal(listQuestions().find((item) => item.id === q1.id).subject, '化学')

    renameSubject(subject.id, '化学竞赛')
    assert.equal(getQuestion(q1.id).subject, '化学竞赛')

    // 删除父节点：子节点一并删除，题目与知识卡保留但解除关联
    assert.equal(deleteKnowledgeNode(node.id), true)
    assert.equal(listKnowledgeNodes().length, 0)
    assert.equal(getQuestion(q1.id).nodeId, null)
    assert.equal(getQuestion(q1.id).subject, '化学竞赛')
    assert.equal(listKnowledgeCards()[0].nodeId, null)

    // 编辑知识卡并删除
    updateKnowledgeCard(knowledgeCard.id, { content: '### 做法\n更新后的内容。', nodeId: null })
    assert.equal(listKnowledgeCards()[0].content.includes('更新后的内容'), true)
    assert.equal(deleteKnowledgeCard(knowledgeCard.id), true)
    assert.equal(listKnowledgeCards().length, 0)

    // 删除学科：题目科目清空
    assert.equal(deleteSubject(subject.id), true)
    assert.equal(listSubjects().length, 0)
    assert.equal(getQuestion(q1.id).subject, null)

    // 关闭后重新打开，数据仍在且不会重复迁移
    closeDatabase()
    const dbAgain = openDatabase(dbFile)
    assert.equal(dbAgain.prepare('PRAGMA user_version').get().user_version, 5)
    assert.equal(dbAgain.prepare('SELECT COUNT(*) AS c FROM option_judgments').get().c, 4)
    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('从 v1 数据库升级到 v5：旧数据保留，新表与新列可用', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-migrate-'))
  const dbFile = path.join(tempDir, 'app.db')

  try {
    // 构造一个 v1 结构并写入旧数据
    const raw = new DatabaseSync(dbFile)
    raw.exec(`
      CREATE TABLE questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        image_path TEXT NOT NULL,
        subject TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE option_judgments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_id INTEGER NOT NULL,
        option_label TEXT NOT NULL,
        judgment TEXT NOT NULL,
        error_tags TEXT,
        error_note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        UNIQUE (question_id, option_label),
        FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
      );
      CREATE TABLE knowledge_nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_id INTEGER,
        parent_id INTEGER,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'knowledge',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE knowledge_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        is_marked INTEGER NOT NULL DEFAULT 0,
        source_question_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT
      );
      INSERT INTO questions (image_path, subject, created_at) VALUES ('images/old.png', NULL, '2026-12-25T00:00:00.000Z');
      INSERT INTO option_judgments (question_id, option_label, judgment, error_tags, error_note, created_at, updated_at)
        VALUES (1, 'A', 'wrong', '["粗心"]', '旧数据', '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z');
      PRAGMA user_version = 1;
    `)
    raw.close()

    const db = openDatabase(dbFile)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5)
    // 旧数据保留
    const question = getQuestion(1)
    assert.ok(question)
    assert.equal(question.imageUrl, 'wb-media://local/old.png')
    assert.equal(question.hasSourceImage, false)
    const cards = listErrorCards()
    assert.equal(cards.length, 1)
    assert.equal(cards[0].note, '旧数据')
    // 新功能可用
    assert.equal(listChatMessages(1).length, 0)
    appendChatExchange(1, '你好', '你好呀', 'step')
    assert.equal(listChatMessages(1).length, 2)
    assert.equal(getCurrentQuestionId(), null)
    setCurrentQuestionId(1)
    assert.equal(getCurrentQuestionId(), 1)
    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('蒸馏台数据层：资料、整页、真实片段、分类、AI 结果、跨页合并、删除级联与工作区状态', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-distill-db-'))
  const dbFile = path.join(tempDir, 'app.db')
  try {
    openDatabase(dbFile)
    assert.equal(getWorkspaceState().mode, 'workbench')

    const material = createMaterial('化学必修一练习册', '化学')
    assert.equal(material.name, '化学必修一练习册')
    assert.equal(material.subject, '化学')
    const updatedMaterial = updateMaterial(material.id, { name: '化学必修一·练习册' })
    assert.equal(updatedMaterial.name, '化学必修一·练习册')

    const page1 = addMaterialPage(material.id, { imagePath: 'pages/p1.png', originalName: 'p1.png', width: 700, height: 1000 })
    const page2 = addMaterialPage(material.id, { imagePath: 'pages/p2.png', originalName: 'p2.png', width: 700, height: 1050 })
    assert.equal(listMaterialPages(material.id).length, 2)
    assert.equal(page1.imageUrl, 'wb-page://local/p1.png')
    assert.equal(page2.sortOrder, 2)

    const processed = updateMaterialPage(material.id, page1.id, {
      processedAt: '2026-12-31T10:00:00.000Z',
      pageType: 'question',
      note: '底部可能续页'
    })
    assert.equal(processed.pageType, 'question')
    assert.equal(processed.note, '底部可能续页')

    const q1 = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q1.png',
      width: 700,
      height: 350,
      segments: [{ pageId: page1.id, bbox: [0.05, 0.05, 0.95, 0.35] }],
      classification: { subject: '', knowledgePoint: '原电池', questionType: '选择题', difficulty: 2 }
    })
    assert.equal(q1.materialId, material.id)
    assert.equal(q1.subject, '化学', '未给学科时应继承资料学科')
    assert.equal(q1.knowledgePoint, '原电池')
    assert.equal(q1.difficulty, 2)
    assert.equal(q1.distillStatus, 'idle')
    assert.equal(q1.segments.length, 1)
    assert.equal(q1.segments[0].pageNumber, 1)
    assert.deepEqual(q1.segments[0].bbox, [0.05, 0.05, 0.95, 0.35])

    const q2 = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q2.png',
      segments: [{ pageId: page1.id, bbox: [0.05, 0.5, 0.95, 0.96] }],
      classification: { knowledgePoint: '电极反应', questionType: '选择题', difficulty: 3 }
    })
    const q3 = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q3.png',
      segments: [{ pageId: page2.id, bbox: [0.05, 0.03, 0.95, 0.34] }],
      classification: { knowledgePoint: '电极反应', questionType: '选择题', difficulty: 3 }
    })
    assert.equal(q2.materialId, material.id)
    assert.equal(q3.materialId, material.id)
    assert.equal(listQuestions().filter((q) => q.distilled).length, 3)
    assert.equal(getQuestion(q1.id).distilled, true)

    // 分类手动更新
    const reclassified = updateDistillQuestionClassification(q1.id, { knowledgePoint: '原电池原理', difficulty: 4 })
    assert.equal(reclassified.knowledgePoint, '原电池原理')
    assert.equal(reclassified.difficulty, 4)

    // AI 结果完成与失败保留旧结果
    const aiResult = {
      answer: 'B',
      strategy: '先判断装置类型',
      steps: ['判断装置类型', '写出电极反应'],
      pitfalls: ['忽略介质'],
      knowledgeCards: [{ title: '原电池解题步骤', content: '### 做法\n先判断装置类型。' }],
      confidence: 0.86,
      model: 'mock-vision-model',
      solvedAt: '2026-12-31T10:01:00.000Z'
    }
    const done = completeDistillQuestion(
      q1.id,
      aiResult,
      { subject: '化学', knowledgePoint: '原电池原理', questionType: '选择题', difficulty: 4 }
    )
    assert.equal(done.distillStatus, 'done')
    assert.equal(done.distillResult.answer, 'B')
    assert.equal(done.distillResult.steps.length, 2)
    assert.equal(done.distillResult.knowledgeCards[0].title, '原电池解题步骤')
    assert.equal(done.distillResult.confidence, 0.86)
    const failed = failDistillQuestion(q1.id, '模拟网络错误')
    assert.equal(failed.distillStatus, 'error')
    assert.equal(failed.distillError, '模拟网络错误')
    assert.equal(failed.distillResult.answer, 'B', '重跑失败时保留上一版结果')

    // 跨页合并：合并 q2 + q3，保留两页片段，删除 q3，清空 AI
    const merged = mergeDistilledQuestions({
      currentQuestionId: q2.id,
      targetQuestionId: q3.id,
      imagePath: 'images/q2-merged.png',
      width: 700,
      height: 700
    })
    assert.equal(merged.segments.length, 2)
    assert.equal(merged.segments[0].pageNumber, 1)
    assert.equal(merged.segments[1].pageNumber, 2)
    assert.equal(getDistillQuestion(q3.id), null)
    assert.equal(listMaterialQuestions(material.id).length, 2)
    assert.equal(merged.distillResult, null)
    assert.equal(merged.distillStatus, 'idle')

    const snapshot = getMaterialSnapshot(material.id)
    assert.equal(snapshot.material.questionCount, 2)
    assert.equal(snapshot.material.doneCount, 0)
    assert.equal(snapshot.questions[0].id, q1.id)
    assert.equal(snapshot.questions[1].id, q2.id)

    assert.deepEqual(listMaterialQuestionImagePaths(material.id).sort(), ['images/q1.png', 'images/q2-merged.png'])
    assert.equal(getMaterialPageImagePath(page1.id), 'pages/p1.png')
    assert.deepEqual(listPageQuestionImagePaths(material.id, page2.id), ['images/q2-merged.png'])

    // 工作区状态
    const ws1 = setWorkspaceState({ mode: 'distill', materialId: material.id, pageId: page2.id })
    assert.equal(ws1.mode, 'distill')
    assert.equal(ws1.materialId, material.id)
    assert.equal(ws1.pageId, page2.id)
    assert.equal(getWorkspaceState().pageId, page2.id)
    const ws2 = setWorkspaceState({ pageId: 99999 })
    assert.equal(ws2.pageId, null)
    setWorkspaceState({ mode: 'workbench' })
    assert.equal(getWorkspaceState().mode, 'workbench')
    assert.equal(getWorkspaceState().materialId, material.id)

    // 删除第 1 页会删除所有在 p1 有片段的题（含合并的 q2），p2 与 q1 不受影响
    const deletion = deleteMaterialPage(material.id, page1.id)
    assert.equal(deletion.deletedQuestions, 2)
    assert.equal(getDistillQuestion(q1.id), null)
    assert.equal(getDistillQuestion(q2.id), null)
    assert.equal(listMaterialPages(material.id).length, 1)
    assert.equal(listMaterials().length, 1)
    assert.equal(getMaterialSnapshot(material.id).questions.length, 0)

    // 删除剩余题目与资料
    const q4 = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q4.png',
      segments: [{ pageId: page2.id, bbox: [0.05, 0.05, 0.9, 0.4] }]
    })
    assert.equal(deleteDistilledQuestion(q4.id), true)
    assert.equal(deleteDistilledQuestion(q4.id), false)
    assert.equal(deleteMaterial(material.id), true)
    assert.equal(listMaterials().length, 0)
    assert.equal(getWorkspaceState().materialId, null)
    assert.equal(getWorkspaceState().mode, 'workbench')

    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('蒸馏台 v0.7 数据层：整页上移/下移、跨页题拆分、AI 结果清空与跨页题移动保护', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-v07-db-'))
  const dbFile = path.join(tempDir, 'app.db')
  try {
    openDatabase(dbFile)
    const material = createMaterial('拆分测试资料', '化学')
    const page1 = addMaterialPage(material.id, { imagePath: 'pages/a.png', originalName: 'a.png' })
    const page2 = addMaterialPage(material.id, { imagePath: 'pages/b.png', originalName: 'b.png' })
    const qA = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/qa.png',
      segments: [{ pageId: page1.id, bbox: [0.1, 0.7, 0.9, 0.98] }],
      classification: { subject: '化学', knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 }
    })
    const qB = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/qb.png',
      segments: [{ pageId: page2.id, bbox: [0.1, 0.02, 0.9, 0.3] }],
      classification: { subject: '', knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 }
    })

    // 无跨页题时：上移第 2 页 → 与第 1 页交换；再下移恢复
    const movedUp = moveMaterialPage(material.id, page2.id, -1)
    assert.deepEqual(movedUp.map((p) => p.id), [page2.id, page1.id])
    assert.equal(getDistillQuestion(qA.id).segments[0].pageNumber, 2)
    assert.equal(getDistillQuestion(qB.id).segments[0].pageNumber, 1)
    assert.equal(moveMaterialPage(material.id, page1.id, 1)[0].id, page2.id, '再下移恢复顺序')
    assert.deepEqual(moveMaterialPage(material.id, page2.id, 1).map((p) => p.id), [page1.id, page2.id], '已在末尾时移动无效')
    assert.deepEqual(moveMaterialPage(material.id, page1.id, -1).map((p) => p.id), [page1.id, page2.id], '已在开头时移动无效')

    // 合并后：涉及跨页合并题的两页不可移动
    const merged = mergeDistilledQuestions({
      currentQuestionId: qA.id,
      targetQuestionId: qB.id,
      imagePath: 'images/qa-merged.png',
      width: 700,
      height: 900
    })
    assert.throws(() => moveMaterialPage(material.id, page1.id, 1), /跨页合并题/)
    assert.throws(() => moveMaterialPage(material.id, page2.id, -1), /跨页合并题/)

    // 合并题做 AI 并手改分类；拆分后第 1 道保留原题号/分类/判断，AI 结果全部清空，其余片段成为新题并复制分类
    saveJudgment({ questionId: merged.id, optionLabel: 'A', judgment: 'correct' })
    const mergedDone = completeDistillQuestion(
      merged.id,
      {
        answer: 'B',
        strategy: '先判断装置类型',
        steps: ['步骤 1'],
        pitfalls: [],
        knowledgeCards: [{ title: '原电池', content: '内容' }],
        confidence: 0.8,
        model: 'm',
        solvedAt: '2026-12-31T10:00:00.000Z'
      },
      { subject: '化学', knowledgePoint: '原电池原理', questionType: '选择题', difficulty: 4 }
    )
    assert.equal(mergedDone.distillStatus, 'done')

    const split = splitDistilledQuestion({
      questionId: merged.id,
      images: [
        { imagePath: 'images/split-1.png', width: 700, height: 400 },
        { imagePath: 'images/split-2.png', width: 700, height: 400 }
      ]
    })
    assert.equal(split.kept.id, merged.id)
    assert.equal(split.kept.segments.length, 1)
    assert.equal(split.kept.segments[0].pageId, page1.id)
    assert.equal(split.kept.imageUrl, 'wb-media://local/split-1.png')
    assert.equal(split.kept.distillStatus, 'idle')
    assert.equal(split.kept.distillResult, null)
    assert.equal(split.kept.knowledgePoint, '原电池原理')
    assert.equal(split.kept.difficulty, 4)
    assert.equal(getJudgments(merged.id).A, 'correct', '第 1 道保留原有判断')
    assert.equal(split.created.length, 1)
    const piece = split.created[0]
    assert.equal(piece.segments.length, 1)
    assert.equal(piece.segments[0].pageId, page2.id)
    assert.equal(piece.imageUrl, 'wb-media://local/split-2.png')
    assert.equal(piece.knowledgePoint, '原电池原理')
    assert.equal(piece.questionType, '选择题')
    assert.equal(piece.difficulty, 4)
    assert.equal(piece.subject, '化学')
    assert.equal(piece.distillStatus, 'idle')
    assert.equal(piece.distillResult, null)
    assert.equal(piece.materialId, material.id)
    assert.equal(piece.id !== merged.id, true)
    assert.equal(listMaterialQuestions(material.id).length, 2)
    assert.equal(listMaterialSnapshotQuestionCount(material.id), 2)

    // 拆分后不存在多片段题：页面可以再次移动，片段页码随页序更新
    const movedAfterSplit = moveMaterialPage(material.id, page2.id, -1)
    assert.deepEqual(movedAfterSplit.map((p) => p.id), [page2.id, page1.id])
    assert.equal(getDistillQuestion(merged.id).segments[0].pageNumber, 2)
    assert.equal(getDistillQuestion(piece.id).segments[0].pageNumber, 1)

    // 单片段题不可拆分；图片数量不匹配报错
    assert.throws(
      () => splitDistilledQuestion({ questionId: merged.id, images: [{ imagePath: 'images/x.png' }] }),
      /只有合并过的跨页题才能拆分/
    )
    assert.equal(deleteMaterial(material.id), true)
    assert.equal(listMaterials().length, 0)
    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

function listMaterialSnapshotQuestionCount(materialId) {
  return getMaterialSnapshot(materialId).questions.length
}

test('蒸馏台 v0.8 数据层：题目框调整、补充选区、AI 结果人工编辑与核对标记', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-v08-db-'))
  const dbFile = path.join(tempDir, 'app.db')
  try {
    openDatabase(dbFile)
    const material = createMaterial('审核测试资料', '化学')
    const other = createMaterial('其他资料', '化学')
    const page1 = addMaterialPage(material.id, { imagePath: 'pages/a.png', originalName: 'a.png' })
    const page2 = addMaterialPage(material.id, { imagePath: 'pages/b.png', originalName: 'b.png' })
    const otherPage = addMaterialPage(other.id, { imagePath: 'pages/o.png', originalName: 'o.png' })
    const q = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q.png',
      segments: [{ pageId: page1.id, bbox: [0.1, 0.2, 0.9, 0.6] }],
      classification: { subject: '化学', knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 }
    })
    assert.equal(q.distillReviewed, false)

    // 没有 AI 结果时不能编辑/核对
    assert.throws(() => saveDistillAiResult(q.id, { answer: 'X' }), /还没有 AI 结果可编辑/)
    assert.throws(() => setDistillReviewed(q.id, true), /还没有 AI 结果可核对/)

    const ai = {
      answer: 'B',
      strategy: '原思路',
      steps: ['步骤 1'],
      pitfalls: ['易错 1'],
      knowledgeCards: [{ title: '原卡', content: '原内容' }],
      confidence: 0.8,
      model: 'mock-model',
      solvedAt: '2026-12-31T10:00:00.000Z'
    }
    let done = completeDistillQuestion(q.id, ai, {
      subject: '化学',
      knowledgePoint: '原电池',
      questionType: '选择题',
      difficulty: 3
    })
    assert.equal(done.distillReviewed, false, 'AI 新结果默认待核对')

    // 手动核对/改回
    assert.equal(setDistillReviewed(q.id, true).distillReviewed, true)
    assert.equal(setDistillReviewed(q.id, false).distillReviewed, false)

    // 人工编辑 AI 结果：保留模型/置信度/原始时间；保存后 reviewed=true
    const editedAi = saveDistillAiResult(q.id, {
      answer: 'C',
      steps: ['新步骤 1', '新步骤 2'],
      pitfalls: ['新易错'],
      knowledgeCards: [{ title: '新卡', content: '### 新内容\n人工修正' }]
    })
    assert.equal(editedAi.distillReviewed, true)
    assert.equal(editedAi.distillResult.answer, 'C')
    assert.equal(editedAi.distillResult.strategy, '原思路', '未提供的字段保持不变')
    assert.deepEqual(editedAi.distillResult.steps, ['新步骤 1', '新步骤 2'])
    assert.deepEqual(editedAi.distillResult.pitfalls, ['新易错'])
    assert.equal(editedAi.distillResult.knowledgeCards[0].title, '新卡')
    assert.equal(editedAi.distillResult.confidence, 0.8)
    assert.equal(editedAi.distillResult.model, 'mock-model')
    assert.equal(editedAi.distillResult.solvedAt, '2026-12-31T10:00:00.000Z')
    assert.equal(editedAi.distillStatus, 'done')
    assert.equal(editedAi.distillError, null)

    // 调整题目框：bbox 更新、题图替换、AI 结果与核对标记清空
    const newBbox = [0.2, 0.3, 0.85, 0.75]
    const moved = updateDistillQuestionGeometry({
      questionId: q.id,
      segmentIndex: 0,
      bbox: newBbox,
      imagePath: 'images/q-adjusted.png',
      width: 700,
      height: 500
    })
    assert.deepEqual(moved.segments[0].bbox, newBbox)
    assert.equal(moved.imageUrl, 'wb-media://local/q-adjusted.png')
    assert.equal(moved.distillStatus, 'idle')
    assert.equal(moved.distillResult, null)
    assert.equal(moved.distillReviewed, false)
    assert.throws(
      () =>
        updateDistillQuestionGeometry({
          questionId: q.id,
          segmentIndex: 5,
          bbox: newBbox,
          imagePath: 'images/x.png'
        }),
      /题目片段不存在/
    )
    assert.throws(
      () =>
        updateDistillQuestionGeometry({
          questionId: q.id,
          segmentIndex: 0,
          bbox: [0.5, 0.5, 0.505, 0.505],
          imagePath: 'images/x.png'
        }),
      /题目区域太小/
    )

    // 补充选区：追加第 2 页区域；重新拼接题图；清空 AI；片段数 2、页码正确
    completeDistillQuestion(q.id, ai, { subject: '化学', knowledgePoint: '原电池', questionType: '选择题', difficulty: 3 })
    const appended = appendQuestionSegment({
      questionId: q.id,
      pageId: page2.id,
      bbox: [0.1, 0.05, 0.9, 0.3],
      imagePath: 'images/q-appended.png',
      width: 700,
      height: 900
    })
    assert.equal(appended.segments.length, 2)
    assert.equal(appended.segments[1].pageId, page2.id)
    assert.equal(appended.segments[1].pageNumber, 2)
    assert.equal(appended.imageUrl, 'wb-media://local/q-appended.png')
    assert.equal(appended.distillStatus, 'idle')
    assert.equal(appended.distillResult, null)
    assert.equal(appended.distillReviewed, false)
    assert.equal(appended.knowledgePoint, '原电池', '分类保持不变')
    assert.equal(listMaterialQuestions(material.id).length, 1)
    assert.equal(getMaterialSnapshot(material.id).questions[0].segments.length, 2)
    assert.throws(
      () =>
        appendQuestionSegment({
          questionId: q.id,
          pageId: otherPage.id,
          bbox: [0.1, 0.1, 0.5, 0.5],
          imagePath: 'images/x.png'
        }),
      /只能添加同一份资料的页面区域/
    )
    assert.equal(deleteMaterial(material.id), true)
    assert.equal(deleteMaterial(other.id), true)
    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

test('v0.9 数据层：知识树同级节点上移/下移、双页摊开照片左右拆页', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-v09-db-'))
  const dbFile = path.join(tempDir, 'app.db')
  try {
    openDatabase(dbFile)
    // 知识树同级排序
    const subject = createSubject('化学')
    const nodeA = createKnowledgeNode({ subjectId: subject.id, title: '电化学' })
    const nodeB = createKnowledgeNode({ subjectId: subject.id, title: '电解池' })
    const child = createKnowledgeNode({ subjectId: subject.id, parentId: nodeA.id, title: '电极反应' })
    assert.deepEqual(listKnowledgeNodes().filter((n) => n.parentId == null).map((n) => n.id), [nodeA.id, nodeB.id])
    const movedUp = moveKnowledgeNode(nodeB.id, -1)
    assert.deepEqual(
      movedUp.filter((n) => n.parentId == null).map((n) => n.id),
      [nodeB.id, nodeA.id],
      '同级节点上移交换顺序'
    )
    const movedDown = moveKnowledgeNode(nodeB.id, 1)
    assert.deepEqual(movedDown.filter((n) => n.parentId == null).map((n) => n.id), [nodeA.id, nodeB.id])
    assert.deepEqual(moveKnowledgeNode(nodeA.id, -1).filter((n) => n.parentId == null).map((n) => n.id), [nodeA.id, nodeB.id], '已在最前移动无效')
    assert.deepEqual(moveKnowledgeNode(nodeB.id, 1).filter((n) => n.parentId == null).map((n) => n.id), [nodeA.id, nodeB.id], '已在最后移动无效')
    assert.throws(() => moveKnowledgeNode(99999, -1), /节点不存在/)

    // 双页摊开照片左右拆页：原页有题时一并删除；左页占原位置、右页紧随其后
    const material = createMaterial('双页拆页测试', '化学')
    const page1 = addMaterialPage(material.id, { imagePath: 'pages/spread.png', originalName: 'spread.png', width: 1400, height: 1000 })
    const page2 = addMaterialPage(material.id, { imagePath: 'pages/next.png', originalName: 'next.png', width: 700, height: 1000 })
    const q = createDistilledQuestion({
      materialId: material.id,
      imagePath: 'images/q.png',
      segments: [{ pageId: page1.id, bbox: [0.1, 0.1, 0.9, 0.5] }]
    })
    const split = splitMaterialPage({
      materialId: material.id,
      pageId: page1.id,
      leftImagePath: 'pages/left.png',
      rightImagePath: 'pages/right.png',
      width: 700,
      height: 1000
    })
    assert.equal(split.deletedQuestions, 1)
    assert.deepEqual(split.pages.map((p) => p.id), [split.leftPageId, split.rightPageId, page2.id])
    assert.equal(split.pages[0].originalName, 'spread.png（左半）')
    assert.equal(split.pages[1].originalName, 'spread.png（右半）')
    assert.equal(split.pages[0].imageUrl, 'wb-page://local/left.png')
    assert.equal(split.pages[1].imageUrl, 'wb-page://local/right.png')
    assert.equal(split.pages[0].sortOrder, 1)
    assert.equal(split.pages[1].sortOrder, 2)
    assert.equal(split.pages[2].sortOrder, 3)
    assert.equal(getDistillQuestion(q.id), null, '原页上的题目已删除')
    assert.equal(getQuestion(q.id), null)
    // 无题页也可拆
    const split2 = splitMaterialPage({
      materialId: material.id,
      pageId: page2.id,
      leftImagePath: 'pages/left2.png',
      rightImagePath: 'pages/right2.png'
    })
    assert.equal(split2.deletedQuestions, 0)
    assert.deepEqual(split2.pages.map((p) => p.id), [split.leftPageId, split.rightPageId, split2.leftPageId, split2.rightPageId])
    assert.equal(deleteMaterial(material.id), true)
    assert.equal(deleteSubject(subject.id), true)
    closeDatabase()
  } finally {
    closeDatabase()
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})
