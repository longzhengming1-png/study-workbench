import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import type {
  ChatMessageRecord,
  DistillAiResult,
  DistillAiResultUpdate,
  DistillClassification,
  DistillPageType,
  DistillQuestion,
  DistillSegment,
  DistillSegmentInput,
  DistillStatus,
  ErrorCard,
  ErrorSaveInput,
  GuidanceLevel,
  Judgment,
  JudgmentRecord,
  KnowledgeCard,
  KnowledgeCardInput,
  KnowledgeCardUpdate,
  KnowledgeNode,
  MaterialPage,
  MaterialSnapshot,
  MaterialSummary,
  NormalizedBBox,
  OptionLabel,
  QuestionPublic,
  QuestionSummary,
  SaveJudgmentInput,
  Subject,
  WorkspaceMode,
  WorkspaceState
} from '../shared/types.ts'
import { mediaUrlForImagePath, pageUrlForImagePath } from '../shared/media.ts'

type Row = Record<string, unknown>

const MIGRATIONS: Array<(db: DatabaseSync) => void> = [
  (db) => {
    db.exec(`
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

      -- ===== 为完整框架预留的表 =====
      CREATE TABLE subjects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE knowledge_nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_id INTEGER,
        parent_id INTEGER,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'knowledge',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
        FOREIGN KEY (parent_id) REFERENCES knowledge_nodes(id) ON DELETE CASCADE
      );

      CREATE TABLE knowledge_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id INTEGER,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        is_marked INTEGER NOT NULL DEFAULT 0,
        source_question_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT,
        FOREIGN KEY (node_id) REFERENCES knowledge_nodes(id) ON DELETE SET NULL,
        FOREIGN KEY (source_question_id) REFERENCES questions(id) ON DELETE SET NULL
      );

      CREATE TABLE distillation_state (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_id INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
      );
    `)
  },
  (db) => {
    // v2：题目历史、原始页面图、对话持久化、应用状态
    db.exec(`
      ALTER TABLE questions ADD COLUMN source_image_path TEXT;
      ALTER TABLE questions ADD COLUMN updated_at TEXT;

      CREATE INDEX IF NOT EXISTS idx_option_judgments_question ON option_judgments(question_id);

      CREATE TABLE chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        guidance_level TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chat_messages_question ON chat_messages(question_id, id);

      CREATE TABLE app_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
  },
  (db) => {
    // v3：题目归入知识树节点；知识卡复习调度
    db.exec(`
      ALTER TABLE questions ADD COLUMN knowledge_node_id INTEGER;
      ALTER TABLE knowledge_cards ADD COLUMN review_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE knowledge_cards ADD COLUMN last_reviewed_at TEXT;
      ALTER TABLE knowledge_cards ADD COLUMN next_review_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_knowledge_cards_node ON knowledge_cards(node_id);
      CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_subject ON knowledge_nodes(subject_id);
      CREATE INDEX IF NOT EXISTS idx_questions_node ON questions(knowledge_node_id);
    `)
  },
  (db) => {
    // v4：并入蒸馏台（整页资料 → 切题片段 → 分类 / AI 做题 → 导出思路文件）
    db.exec(`
      CREATE TABLE materials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE material_pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        material_id INTEGER NOT NULL,
        image_path TEXT NOT NULL,
        original_name TEXT NOT NULL DEFAULT '',
        width INTEGER,
        height INTEGER,
        page_type TEXT,
        note TEXT,
        processed_at TEXT,
        last_error TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_material_pages_material ON material_pages(material_id, sort_order, id);

      CREATE TABLE question_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_id INTEGER NOT NULL,
        page_id INTEGER NOT NULL,
        bbox_x0 REAL NOT NULL,
        bbox_y0 REAL NOT NULL,
        bbox_x1 REAL NOT NULL,
        bbox_y1 REAL NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
        FOREIGN KEY (page_id) REFERENCES material_pages(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_question_segments_question ON question_segments(question_id, sort_order, id);
      CREATE INDEX IF NOT EXISTS idx_question_segments_page ON question_segments(page_id);

      ALTER TABLE questions ADD COLUMN question_type TEXT;
      ALTER TABLE questions ADD COLUMN difficulty INTEGER;
      ALTER TABLE questions ADD COLUMN knowledge_point TEXT;
      ALTER TABLE questions ADD COLUMN distill_status TEXT NOT NULL DEFAULT 'idle';
      ALTER TABLE questions ADD COLUMN distill_error TEXT;
      ALTER TABLE questions ADD COLUMN distill_result TEXT;
      ALTER TABLE questions ADD COLUMN image_width INTEGER;
      ALTER TABLE questions ADD COLUMN image_height INTEGER;
    `)
  },
  (db) => {
    // v5：蒸馏 AI 结果的人工核对标记（待核对 / 已核对）
    db.exec(`ALTER TABLE questions ADD COLUMN distill_reviewed INTEGER NOT NULL DEFAULT 0;`)
  }
]

let database: DatabaseSync | null = null

export function openDatabase(dbFile: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true })
  const db = new DatabaseSync(dbFile)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')

  const row = db.prepare('PRAGMA user_version').get() as Row
  const current = Number(row?.user_version ?? 0)

  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN;')
    try {
      MIGRATIONS[i](db)
      db.exec(`PRAGMA user_version = ${i + 1};`)
      db.exec('COMMIT;')
    } catch (error) {
      db.exec('ROLLBACK;')
      throw error
    }
  }

  database = db
  return db
}

function requireDb(): DatabaseSync {
  if (!database) throw new Error('数据库尚未初始化')
  return database
}

export function closeDatabase(): void {
  if (!database) return
  try {
    database.close()
  } finally {
    database = null
  }
}

export function checkpointDatabase(): void {
  try {
    requireDb().exec('PRAGMA wal_checkpoint(TRUNCATE);')
  } catch {
    // 检查点失败不阻断导出
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function toQuestion(row: Row): QuestionPublic {
  return {
    id: Number(row.id),
    imageUrl: mediaUrlForImagePath(String(row.image_path)),
    createdAt: String(row.created_at),
    hasSourceImage: Boolean(row.source_image_path),
    subject: row.subject ? String(row.subject) : null,
    nodeId: row.knowledge_node_id != null ? Number(row.knowledge_node_id) : null,
    distilled: Boolean(Number(row.is_distilled ?? 0))
  }
}

function toJudgmentRecord(row: Row): JudgmentRecord {
  return {
    questionId: Number(row.question_id),
    optionLabel: row.option_label as OptionLabel,
    judgment: row.judgment as Judgment,
    updatedAt: (row.updated_at as string | null) ?? null
  }
}

function toErrorCard(row: Row): ErrorCard {
  let tags: string[] = []
  try {
    const parsed = JSON.parse(String(row.error_tags ?? '[]'))
    if (Array.isArray(parsed)) tags = parsed.map(String)
  } catch {
    tags = []
  }
  return {
    id: Number(row.id),
    questionId: Number(row.question_id),
    optionLabel: row.option_label as OptionLabel,
    judgment: row.judgment as Judgment,
    tags,
    note: String(row.error_note ?? ''),
    questionImageUrl: mediaUrlForImagePath(String(row.image_path ?? '')),
    createdAt: String(row.created_at),
    updatedAt: (row.updated_at as string | null) ?? null
  }
}

function toChatMessage(row: Row): ChatMessageRecord {
  return {
    id: Number(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    guidanceLevel: (row.guidance_level as GuidanceLevel | null) ?? null,
    createdAt: String(row.created_at)
  }
}

// ===== 题目 =====

export function insertQuestion(
  relativeImagePath: string,
  sourceRelativePath?: string | null,
  dimensions?: { width?: number | null; height?: number | null }
): QuestionPublic {
  const db = requireDb()
  const createdAt = nowIso()
  const result = db
    .prepare(
      `INSERT INTO questions (image_path, subject, created_at, source_image_path, updated_at, image_width, image_height)
       VALUES (?, NULL, ?, ?, ?, ?, ?)`
    )
    .run(
      relativeImagePath,
      createdAt,
      sourceRelativePath ?? null,
      createdAt,
      dimensions?.width ?? null,
      dimensions?.height ?? null
    )
  const row = db
    .prepare('SELECT q.*, 0 AS is_distilled FROM questions q WHERE q.id = ?')
    .get(Number(result.lastInsertRowid)) as Row
  return toQuestion(row)
}

export function getQuestion(questionId: number): QuestionPublic | null {
  const db = requireDb()
  const row = db
    .prepare(
      `SELECT q.*, EXISTS(SELECT 1 FROM question_segments qs WHERE qs.question_id = q.id) AS is_distilled
       FROM questions q WHERE q.id = ?`
    )
    .get(questionId) as Row | undefined
  return row ? toQuestion(row) : null
}

export function getQuestionImagePath(questionId: number): string | null {
  const db = requireDb()
  const row = db.prepare('SELECT image_path FROM questions WHERE id = ?').get(questionId) as Row | undefined
  return row ? String(row.image_path) : null
}

export function getQuestionSourcePath(questionId: number): string | null {
  const db = requireDb()
  const row = db
    .prepare('SELECT source_image_path FROM questions WHERE id = ?')
    .get(questionId) as Row | undefined
  return row && row.source_image_path ? String(row.source_image_path) : null
}

export function updateQuestionImage(
  questionId: number,
  relativeImagePath: string,
  sourceRelativePath?: string | null,
  dimensions?: { width?: number | null; height?: number | null }
): QuestionPublic {
  const db = requireDb()
  const now = nowIso()
  const result = db
    .prepare(
      `UPDATE questions
       SET image_path = ?, source_image_path = COALESCE(?, source_image_path), updated_at = ?,
           image_width = COALESCE(?, image_width), image_height = COALESCE(?, image_height)
       WHERE id = ?`
    )
    .run(
      relativeImagePath,
      sourceRelativePath ?? null,
      now,
      dimensions?.width ?? null,
      dimensions?.height ?? null,
      questionId
    )
  if (Number(result.changes) === 0) throw new Error('题目不存在')
  const row = db
    .prepare(
      `SELECT q.*, EXISTS(SELECT 1 FROM question_segments qs WHERE qs.question_id = q.id) AS is_distilled
       FROM questions q WHERE q.id = ?`
    )
    .get(questionId) as Row
  return toQuestion(row)
}

export function listQuestions(): QuestionSummary[] {
  const db = requireDb()
  const rows = db
    .prepare(
      `SELECT q.*,
              EXISTS(SELECT 1 FROM question_segments qs WHERE qs.question_id = q.id) AS is_distilled,
              (SELECT COUNT(*) FROM option_judgments oj WHERE oj.question_id = q.id) AS judgment_count,
              (SELECT COUNT(*) FROM option_judgments oj
                WHERE oj.question_id = q.id
                  AND (oj.error_tags IS NOT NULL OR (oj.error_note IS NOT NULL AND oj.error_note <> ''))) AS error_count
       FROM questions q
       ORDER BY q.id DESC`
    )
    .all() as Row[]
  return rows.map((row) => ({
    id: Number(row.id),
    imageUrl: mediaUrlForImagePath(String(row.image_path)),
    createdAt: String(row.created_at),
    judgmentCount: Number(row.judgment_count ?? 0),
    errorCount: Number(row.error_count ?? 0),
    subject: row.subject ? String(row.subject) : null,
    nodeId: row.knowledge_node_id != null ? Number(row.knowledge_node_id) : null,
    distilled: Boolean(Number(row.is_distilled ?? 0)),
    questionType: row.question_type ? String(row.question_type) : null
  }))
}

// ===== 判断与错因 =====

export function getJudgments(questionId: number): Partial<Record<OptionLabel, Judgment>> {
  const db = requireDb()
  const rows = db
    .prepare('SELECT option_label, judgment FROM option_judgments WHERE question_id = ?')
    .all(questionId) as Row[]
  const result: Partial<Record<OptionLabel, Judgment>> = {}
  for (const row of rows) {
    result[row.option_label as OptionLabel] = row.judgment as Judgment
  }
  return result
}

export function saveJudgment(input: SaveJudgmentInput): JudgmentRecord {
  const db = requireDb()
  const now = nowIso()
  const existing = db
    .prepare('SELECT id FROM option_judgments WHERE question_id = ? AND option_label = ?')
    .get(input.questionId, input.optionLabel) as Row | undefined

  if (existing) {
    db.prepare('UPDATE option_judgments SET judgment = ?, updated_at = ? WHERE id = ?').run(
      input.judgment,
      now,
      Number(existing.id)
    )
  } else {
    db.prepare(
      `INSERT INTO option_judgments (question_id, option_label, judgment, error_tags, error_note, created_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, ?, ?)`
    ).run(input.questionId, input.optionLabel, input.judgment, now, now)
  }

  const row = db
    .prepare('SELECT * FROM option_judgments WHERE question_id = ? AND option_label = ?')
    .get(input.questionId, input.optionLabel) as Row
  return toJudgmentRecord(row)
}

export function saveError(input: ErrorSaveInput): ErrorCard {
  const db = requireDb()
  const tags = Array.from(new Set((input.tags ?? []).map((t) => String(t).trim()).filter(Boolean)))
  const note = (input.note ?? '').trim()
  if (tags.length === 0 && !note) throw new Error('请至少选择一个错因标签或填写备注')

  const now = nowIso()
  const existing = db
    .prepare('SELECT id, judgment FROM option_judgments WHERE question_id = ? AND option_label = ?')
    .get(input.questionId, input.optionLabel) as Row | undefined

  const tagsJson = tags.length > 0 ? JSON.stringify(tags) : null
  const noteValue = note ? note : null

  if (existing) {
    db.prepare(
      'UPDATE option_judgments SET error_tags = ?, error_note = ?, updated_at = ? WHERE id = ?'
    ).run(tagsJson, noteValue, now, Number(existing.id))
  } else {
    // 没有先点判断直接记录错因时，按“错误”处理
    db.prepare(
      `INSERT INTO option_judgments (question_id, option_label, judgment, error_tags, error_note, created_at, updated_at)
       VALUES (?, ?, 'wrong', ?, ?, ?, ?)`
    ).run(input.questionId, input.optionLabel, tagsJson, noteValue, now, now)
  }

  const row = db
    .prepare(
      `SELECT oj.*, q.image_path
       FROM option_judgments oj
       JOIN questions q ON q.id = oj.question_id
       WHERE oj.question_id = ? AND oj.option_label = ?`
    )
    .get(input.questionId, input.optionLabel) as Row
  return toErrorCard(row)
}

export function listErrorCards(): ErrorCard[] {
  const db = requireDb()
  const rows = db
    .prepare(
      `SELECT oj.*, q.image_path
       FROM option_judgments oj
       JOIN questions q ON q.id = oj.question_id
       WHERE oj.error_tags IS NOT NULL OR (oj.error_note IS NOT NULL AND oj.error_note <> '')
       ORDER BY oj.updated_at DESC, oj.id DESC`
    )
    .all() as Row[]
  return rows.map(toErrorCard)
}

/** 删除一张错因卡片：清空该选项的错因标签与备注；判断状态保留 */
export function deleteErrorCard(cardId: number): boolean {
  const db = requireDb()
  const existing = db
    .prepare('SELECT id, error_tags, error_note FROM option_judgments WHERE id = ?')
    .get(cardId) as Row | undefined
  if (!existing) return false
  if (!existing.error_tags && !existing.error_note) return false
  db.prepare('UPDATE option_judgments SET error_tags = NULL, error_note = NULL, updated_at = ? WHERE id = ?').run(
    nowIso(),
    cardId
  )
  return true
}

// ===== 对话记录 =====

export function listChatMessages(questionId: number): ChatMessageRecord[] {
  const db = requireDb()
  const rows = db
    .prepare('SELECT * FROM chat_messages WHERE question_id = ? ORDER BY id ASC')
    .all(questionId) as Row[]
  return rows.map(toChatMessage)
}

export function appendChatExchange(
  questionId: number,
  userContent: string,
  assistantContent: string,
  guidanceLevel: GuidanceLevel | null
): void {
  const db = requireDb()
  const now = nowIso()
  db.exec('BEGIN;')
  try {
    const insert = db.prepare(
      'INSERT INTO chat_messages (question_id, role, content, guidance_level, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    insert.run(questionId, 'user', userContent, guidanceLevel, now)
    insert.run(questionId, 'assistant', assistantContent, guidanceLevel, new Date().toISOString())
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
}

// ===== 应用状态 =====

export function getAppState(key: string): string | null {
  const db = requireDb()
  const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as Row | undefined
  return row ? String(row.value) : null
}

export function setAppState(key: string, value: string): void {
  const db = requireDb()
  db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}

export function getCurrentQuestionId(): number | null {
  const raw = getAppState('current_question_id')
  if (!raw) return null
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) return null
  return getQuestion(id) ? id : null
}

export function setCurrentQuestionId(questionId: number | null): void {
  if (questionId == null) {
    setAppState('current_question_id', '')
  } else {
    setAppState('current_question_id', String(questionId))
  }
}

// ===== 学科与知识树 =====

function toSubject(row: Row): Subject {
  return { id: Number(row.id), name: String(row.name), createdAt: String(row.created_at) }
}

function toKnowledgeNode(row: Row): KnowledgeNode {
  return {
    id: Number(row.id),
    subjectId: Number(row.subject_id),
    parentId: row.parent_id != null ? Number(row.parent_id) : null,
    title: String(row.title),
    kind: String(row.kind ?? 'knowledge'),
    sortOrder: Number(row.sort_order ?? 0),
    createdAt: String(row.created_at)
  }
}

function toKnowledgeCard(row: Row): KnowledgeCard {
  return {
    id: Number(row.id),
    nodeId: row.node_id != null ? Number(row.node_id) : null,
    title: String(row.title),
    content: String(row.content),
    isMarked: Number(row.is_marked) === 1,
    sourceQuestionId: row.source_question_id != null ? Number(row.source_question_id) : null,
    sourceQuestionImageUrl: row.source_image_path ? mediaUrlForImagePath(String(row.source_image_path)) : null,
    reviewCount: Number(row.review_count ?? 0),
    lastReviewedAt: (row.last_reviewed_at as string | null) ?? null,
    nextReviewAt: (row.next_review_at as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: (row.updated_at as string | null) ?? null
  }
}

export function listSubjects(): Subject[] {
  const db = requireDb()
  const rows = db.prepare('SELECT * FROM subjects ORDER BY id ASC').all() as Row[]
  return rows.map(toSubject)
}

export function createSubject(name: string): Subject {
  const db = requireDb()
  const clean = name.trim()
  if (!clean) throw new Error('学科名称不能为空')
  const existing = db.prepare('SELECT id FROM subjects WHERE name = ?').get(clean) as Row | undefined
  if (existing) throw new Error('已存在同名学科')
  const createdAt = nowIso()
  const result = db.prepare('INSERT INTO subjects (name, created_at) VALUES (?, ?)').run(clean, createdAt)
  const row = db.prepare('SELECT * FROM subjects WHERE id = ?').get(Number(result.lastInsertRowid)) as Row
  return toSubject(row)
}

export function renameSubject(id: number, name: string): Subject {
  const db = requireDb()
  const clean = name.trim()
  if (!clean) throw new Error('学科名称不能为空')
  const current = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id) as Row | undefined
  if (!current) throw new Error('学科不存在')
  const duplicate = db.prepare('SELECT id FROM subjects WHERE name = ? AND id <> ?').get(clean, id) as Row | undefined
  if (duplicate) throw new Error('已存在同名学科')
  db.exec('BEGIN;')
  try {
    db.prepare('UPDATE subjects SET name = ? WHERE id = ?').run(clean, id)
    db.prepare('UPDATE questions SET subject = ? WHERE subject = ?').run(clean, String(current.name))
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  const row = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id) as Row
  return toSubject(row)
}

export function deleteSubject(id: number): boolean {
  const db = requireDb()
  const current = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id) as Row | undefined
  if (!current) return false
  const nodeRows = db.prepare('SELECT id FROM knowledge_nodes WHERE subject_id = ?').all(id) as Row[]
  db.exec('BEGIN;')
  try {
    for (const node of nodeRows) {
      db.prepare('UPDATE questions SET knowledge_node_id = NULL WHERE knowledge_node_id = ?').run(Number(node.id))
    }
    db.prepare('UPDATE questions SET subject = NULL WHERE subject = ?').run(String(current.name))
    db.prepare('DELETE FROM subjects WHERE id = ?').run(id)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return true
}

export function listKnowledgeNodes(): KnowledgeNode[] {
  const db = requireDb()
  const rows = db
    .prepare('SELECT * FROM knowledge_nodes ORDER BY subject_id ASC, sort_order ASC, id ASC')
    .all() as Row[]
  return rows.map(toKnowledgeNode)
}

export function getKnowledgeNode(id: number): KnowledgeNode | null {
  const db = requireDb()
  const row = db.prepare('SELECT * FROM knowledge_nodes WHERE id = ?').get(id) as Row | undefined
  return row ? toKnowledgeNode(row) : null
}

export function createKnowledgeNode(input: {
  subjectId: number
  parentId?: number | null
  title: string
}): KnowledgeNode {
  const db = requireDb()
  const title = input.title.trim()
  if (!title) throw new Error('节点名称不能为空')
  const subject = db.prepare('SELECT id FROM subjects WHERE id = ?').get(input.subjectId) as Row | undefined
  if (!subject) throw new Error('学科不存在')
  if (input.parentId != null) {
    const parent = getKnowledgeNode(input.parentId)
    if (!parent) throw new Error('父节点不存在')
    if (parent.subjectId !== input.subjectId) throw new Error('父节点不属于当前学科')
  }
  const maxRow = db
    .prepare(
      'SELECT COALESCE(MAX(sort_order), 0) AS m FROM knowledge_nodes WHERE subject_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0)'
    )
    .get(input.subjectId, input.parentId ?? null) as Row
  const sortOrder = Number(maxRow?.m ?? 0) + 1
  const result = db
    .prepare(
      'INSERT INTO knowledge_nodes (subject_id, parent_id, title, kind, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(input.subjectId, input.parentId ?? null, title, 'knowledge', sortOrder, nowIso())
  return getKnowledgeNode(Number(result.lastInsertRowid)) as KnowledgeNode
}

export function renameKnowledgeNode(id: number, title: string): KnowledgeNode {
  const db = requireDb()
  const clean = title.trim()
  if (!clean) throw new Error('节点名称不能为空')
  const result = db.prepare('UPDATE knowledge_nodes SET title = ? WHERE id = ?').run(clean, id)
  if (Number(result.changes) === 0) throw new Error('节点不存在')
  return getKnowledgeNode(id) as KnowledgeNode
}

export function deleteKnowledgeNode(id: number): boolean {
  const db = requireDb()
  const current = db.prepare('SELECT id FROM knowledge_nodes WHERE id = ?').get(id) as Row | undefined
  if (!current) return false
  const descendants = db
    .prepare(
      `WITH RECURSIVE sub(id) AS (
         SELECT id FROM knowledge_nodes WHERE id = ?
         UNION ALL
         SELECT n.id FROM knowledge_nodes n JOIN sub ON n.parent_id = sub.id
       )
       SELECT id FROM sub`
    )
    .all(id) as Row[]
  db.exec('BEGIN;')
  try {
    for (const node of descendants) {
      db.prepare('UPDATE questions SET knowledge_node_id = NULL WHERE knowledge_node_id = ?').run(Number(node.id))
    }
    db.prepare('DELETE FROM knowledge_nodes WHERE id = ?').run(id)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return true
}

/** 同级节点内上移/下移（与相邻兄弟交换 sort_order）；越界返回原顺序 */
export function moveKnowledgeNode(id: number, direction: number): KnowledgeNode[] {
  const db = requireDb()
  const current = db.prepare('SELECT * FROM knowledge_nodes WHERE id = ?').get(id) as Row | undefined
  if (!current) throw new Error('节点不存在')
  if (direction !== -1 && direction !== 1) throw new Error('移动方向无效')
  const siblings = db
    .prepare(
      `SELECT id, sort_order FROM knowledge_nodes
       WHERE subject_id = ? AND COALESCE(parent_id, 0) = COALESCE(?, 0)
       ORDER BY sort_order ASC, id ASC`
    )
    .all(Number(current.subject_id), current.parent_id != null ? Number(current.parent_id) : null) as Row[]
  const index = siblings.findIndex((row) => Number(row.id) === id)
  const targetIndex = index + direction
  if (index === -1 || targetIndex < 0 || targetIndex >= siblings.length) return listKnowledgeNodes()
  const order = siblings.map((row) => Number(row.id))
  const moved = order[index]
  order[index] = order[targetIndex]
  order[targetIndex] = moved
  db.exec('BEGIN;')
  try {
    const update = db.prepare('UPDATE knowledge_nodes SET sort_order = ? WHERE id = ?')
    order.forEach((nodeId, orderIndex) => update.run(orderIndex + 1, nodeId))
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return listKnowledgeNodes()
}

// ===== 知识卡 =====

const KNOWLEDGE_CARD_SELECT = `
  SELECT kc.*, q.image_path AS source_image_path
  FROM knowledge_cards kc
  LEFT JOIN questions q ON q.id = kc.source_question_id
`

export function listKnowledgeCards(): KnowledgeCard[] {
  const db = requireDb()
  const rows = db.prepare(`${KNOWLEDGE_CARD_SELECT} ORDER BY kc.updated_at DESC, kc.id DESC`).all() as Row[]
  return rows.map(toKnowledgeCard)
}

export function getKnowledgeCard(id: number): KnowledgeCard | null {
  const db = requireDb()
  const row = db.prepare(`${KNOWLEDGE_CARD_SELECT} WHERE kc.id = ?`).get(id) as Row | undefined
  return row ? toKnowledgeCard(row) : null
}

export function listMarkedKnowledgeCards(limit = 8): KnowledgeCard[] {
  const db = requireDb()
  const rows = db
    .prepare(`${KNOWLEDGE_CARD_SELECT} WHERE kc.is_marked = 1 ORDER BY kc.updated_at DESC, kc.id DESC LIMIT ?`)
    .all(limit) as Row[]
  return rows.map(toKnowledgeCard)
}

export function createKnowledgeCard(input: KnowledgeCardInput): KnowledgeCard {
  const db = requireDb()
  const title = (input.title ?? '').trim()
  const content = (input.content ?? '').trim()
  if (!title) throw new Error('知识卡标题不能为空')
  if (!content) throw new Error('知识卡内容不能为空')
  let nodeId: number | null = input.nodeId ?? null
  if (nodeId != null) {
    const node = db.prepare('SELECT id FROM knowledge_nodes WHERE id = ?').get(nodeId) as Row | undefined
    if (!node) throw new Error('所选知识节点不存在')
  } else {
    nodeId = null
  }
  let sourceQuestionId: number | null = input.sourceQuestionId ?? null
  if (sourceQuestionId != null) {
    const q = db.prepare('SELECT id FROM questions WHERE id = ?').get(sourceQuestionId) as Row | undefined
    if (!q) sourceQuestionId = null
  }
  const now = nowIso()
  const result = db
    .prepare(
      `INSERT INTO knowledge_cards (node_id, title, content, is_marked, source_question_id, created_at, updated_at, review_count, last_reviewed_at, next_review_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)`
    )
    .run(nodeId, title, content, input.isMarked ? 1 : 0, sourceQuestionId, now, now)
  return getKnowledgeCard(Number(result.lastInsertRowid)) as KnowledgeCard
}

export function updateKnowledgeCard(id: number, patch: KnowledgeCardUpdate): KnowledgeCard {
  const db = requireDb()
  const current = getKnowledgeCard(id)
  if (!current) throw new Error('知识卡不存在')
  const fields: string[] = []
  const values: Array<string | number | null> = []
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    if (!title) throw new Error('知识卡标题不能为空')
    fields.push('title = ?')
    values.push(title)
  }
  if (patch.content !== undefined) {
    const content = patch.content.trim()
    if (!content) throw new Error('知识卡内容不能为空')
    fields.push('content = ?')
    values.push(content)
  }
  if (patch.nodeId !== undefined) {
    if (patch.nodeId !== null) {
      const node = db.prepare('SELECT id FROM knowledge_nodes WHERE id = ?').get(patch.nodeId) as Row | undefined
      if (!node) throw new Error('所选知识节点不存在')
    }
    fields.push('node_id = ?')
    values.push(patch.nodeId)
  }
  if (patch.isMarked !== undefined) {
    fields.push('is_marked = ?')
    values.push(patch.isMarked ? 1 : 0)
  }
  if (fields.length === 0) return current
  fields.push('updated_at = ?')
  values.push(nowIso())
  db.prepare(`UPDATE knowledge_cards SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
  return getKnowledgeCard(id) as KnowledgeCard
}

export function deleteKnowledgeCard(id: number): boolean {
  const db = requireDb()
  const result = db.prepare('DELETE FROM knowledge_cards WHERE id = ?').run(id)
  return Number(result.changes) > 0
}

/** 简单间隔复习：记住了按 1/3/7/15/30/60 天递增，没记住 1 天后再复习 */
export function reviewKnowledgeCard(cardId: number, remembered: boolean): KnowledgeCard {
  const db = requireDb()
  const current = getKnowledgeCard(cardId)
  if (!current) throw new Error('知识卡不存在')
  const reviewCount = current.reviewCount + 1
  const intervals = [1, 3, 7, 15, 30, 60]
  const days = remembered ? intervals[Math.min(reviewCount - 1, intervals.length - 1)] : 1
  const now = new Date()
  const next = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
  db.prepare(
    'UPDATE knowledge_cards SET review_count = ?, last_reviewed_at = ?, next_review_at = ?, updated_at = ? WHERE id = ?'
  ).run(reviewCount, now.toISOString(), next.toISOString(), now.toISOString(), cardId)
  return getKnowledgeCard(cardId) as KnowledgeCard
}

/** 把题目归入知识树节点（同时设置科目）；传 null 表示取消归类 */
export function setQuestionOrganization(questionId: number, subject: string | null, nodeId: number | null): void {
  const db = requireDb()
  const question = db.prepare('SELECT id FROM questions WHERE id = ?').get(questionId) as Row | undefined
  if (!question) throw new Error('题目不存在')
  let finalSubject: string | null = subject ? subject.trim() || null : null
  let finalNodeId: number | null = nodeId
  if (finalNodeId != null) {
    const node = db
      .prepare(
        'SELECT n.id, s.name AS subject_name FROM knowledge_nodes n JOIN subjects s ON s.id = n.subject_id WHERE n.id = ?'
      )
      .get(finalNodeId) as Row | undefined
    if (!node) throw new Error('知识节点不存在')
    finalSubject = String(node.subject_name)
  } else {
    finalNodeId = null
  }
  db.prepare('UPDATE questions SET subject = ?, knowledge_node_id = ?, updated_at = ? WHERE id = ?').run(
    finalSubject,
    finalNodeId,
    nowIso(),
    questionId
  )
}

// ===== 蒸馏台：资料 / 整页 / 题目片段 / AI 结果 / 工作区状态 =====

const MATERIAL_SUMMARY_SELECT = `
  SELECT m.*,
    (SELECT COUNT(*) FROM material_pages p WHERE p.material_id = m.id) AS page_count,
    (SELECT COUNT(DISTINCT qs.question_id)
       FROM question_segments qs
       JOIN material_pages p ON p.id = qs.page_id
       JOIN questions q ON q.id = qs.question_id
      WHERE p.material_id = m.id) AS question_count,
    (SELECT COUNT(DISTINCT qs.question_id)
       FROM question_segments qs
       JOIN material_pages p ON p.id = qs.page_id
       JOIN questions q ON q.id = qs.question_id
      WHERE p.material_id = m.id AND q.distill_status = 'done') AS done_count
  FROM materials m
`

function toMaterialSummary(row: Row): MaterialSummary {
  return {
    id: Number(row.id),
    name: String(row.name),
    subject: String(row.subject ?? ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at ?? row.created_at),
    pageCount: Number(row.page_count ?? 0),
    questionCount: Number(row.question_count ?? 0),
    doneCount: Number(row.done_count ?? 0)
  }
}

function toMaterialPage(row: Row): MaterialPage {
  const rawPageType = row.page_type ? String(row.page_type) : null
  const pageType =
    rawPageType === 'question' || rawPageType === 'knowledge' || rawPageType === 'answer' || rawPageType === 'other'
      ? (rawPageType as DistillPageType)
      : null
  return {
    id: Number(row.id),
    materialId: Number(row.material_id),
    imageUrl: pageUrlForImagePath(String(row.image_path)),
    originalName: String(row.original_name ?? ''),
    width: row.width != null ? Number(row.width) : null,
    height: row.height != null ? Number(row.height) : null,
    createdAt: String(row.created_at),
    processedAt: (row.processed_at as string | null) ?? null,
    pageType,
    note: (row.note as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    sortOrder: Number(row.sort_order ?? 0)
  }
}

function normalizeDifficulty(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.max(1, Math.min(5, Math.round(num)))
}

function normalizeClassification(input: Partial<DistillClassification> | undefined, fallbackSubject = ''): DistillClassification {
  const subject = String(input?.subject ?? '').trim() || String(fallbackSubject ?? '').trim()
  return {
    subject,
    knowledgePoint: String(input?.knowledgePoint ?? '').trim(),
    questionType: String(input?.questionType ?? '').trim(),
    difficulty: normalizeDifficulty(input?.difficulty)
  }
}

export function listMaterials(): MaterialSummary[] {
  const db = requireDb()
  const rows = db.prepare(`${MATERIAL_SUMMARY_SELECT} ORDER BY m.id ASC`).all() as Row[]
  return rows.map(toMaterialSummary)
}

export function getMaterialSummary(id: number): MaterialSummary | null {
  const db = requireDb()
  const row = db.prepare(`${MATERIAL_SUMMARY_SELECT} WHERE m.id = ?`).get(id) as Row | undefined
  return row ? toMaterialSummary(row) : null
}

export function createMaterial(name: string, subject = ''): MaterialSummary {
  const db = requireDb()
  const cleanName = name.trim()
  if (!cleanName) throw new Error('资料名称不能为空')
  const now = nowIso()
  const result = db
    .prepare('INSERT INTO materials (name, subject, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(cleanName, subject.trim(), now, now)
  return getMaterialSummary(Number(result.lastInsertRowid)) as MaterialSummary
}

export function updateMaterial(id: number, patch: { name?: string; subject?: string }): MaterialSummary {
  const db = requireDb()
  const current = getMaterialSummary(id)
  if (!current) throw new Error('资料不存在')
  let name = current.name
  if (patch.name !== undefined) {
    name = patch.name.trim()
    if (!name) throw new Error('资料名称不能为空')
  }
  const subject = patch.subject !== undefined ? patch.subject.trim() : current.subject
  db.prepare('UPDATE materials SET name = ?, subject = ?, updated_at = ? WHERE id = ?').run(
    name,
    subject,
    nowIso(),
    id
  )
  return getMaterialSummary(id) as MaterialSummary
}

export function listMaterialPages(materialId: number): MaterialPage[] {
  const db = requireDb()
  const rows = db
    .prepare('SELECT * FROM material_pages WHERE material_id = ? ORDER BY sort_order ASC, id ASC')
    .all(materialId) as Row[]
  return rows.map(toMaterialPage)
}

export function addMaterialPage(
  materialId: number,
  input: { imagePath: string; originalName?: string; width?: number | null; height?: number | null }
): MaterialPage {
  const db = requireDb()
  if (!getMaterialSummary(materialId)) throw new Error('资料不存在')
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM material_pages WHERE material_id = ?')
    .get(materialId) as Row
  const sortOrder = Number(maxRow?.m ?? 0) + 1
  const result = db
    .prepare(
      `INSERT INTO material_pages (material_id, image_path, original_name, width, height, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      materialId,
      input.imagePath,
      input.originalName ?? '',
      input.width ?? null,
      input.height ?? null,
      sortOrder,
      nowIso()
    )
  const row = db.prepare('SELECT * FROM material_pages WHERE id = ?').get(Number(result.lastInsertRowid)) as Row
  return toMaterialPage(row)
}

export function updateMaterialPage(
  materialId: number,
  pageId: number,
  patch: {
    processedAt?: string | null
    pageType?: DistillPageType | null
    note?: string | null
    lastError?: string | null
  }
): MaterialPage {
  const db = requireDb()
  const existing = db
    .prepare('SELECT id FROM material_pages WHERE id = ? AND material_id = ?')
    .get(pageId, materialId) as Row | undefined
  if (!existing) throw new Error('页面不存在')
  const fields: string[] = []
  const values: Array<string | null> = []
  if (patch.processedAt !== undefined) {
    fields.push('processed_at = ?')
    values.push(patch.processedAt)
  }
  if (patch.pageType !== undefined) {
    fields.push('page_type = ?')
    values.push(patch.pageType)
  }
  if (patch.note !== undefined) {
    fields.push('note = ?')
    values.push(patch.note)
  }
  if (patch.lastError !== undefined) {
    fields.push('last_error = ?')
    values.push(patch.lastError)
  }
  if (fields.length > 0) {
    db.prepare(`UPDATE material_pages SET ${fields.join(', ')} WHERE id = ?`).run(...values, pageId)
  }
  const row = db.prepare('SELECT * FROM material_pages WHERE id = ?').get(pageId) as Row
  return toMaterialPage(row)
}

function parseDistillResult(raw: unknown): DistillAiResult | null {
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') return null
    const p = parsed as Partial<DistillAiResult>
    const toList = (value: unknown): string[] =>
      Array.isArray(value) ? value.map((v) => String(v ?? '').trim()).filter(Boolean) : []
    const cards = Array.isArray(p.knowledgeCards)
      ? p.knowledgeCards
          .map((card) => ({
            title: String(card?.title ?? '').trim(),
            content: String(card?.content ?? '').trim()
          }))
          .filter((card) => card.title || card.content)
      : []
    return {
      answer: String(p.answer ?? '').trim(),
      strategy: String(p.strategy ?? '').trim(),
      steps: toList(p.steps),
      pitfalls: toList(p.pitfalls),
      knowledgeCards: cards,
      confidence: Number.isFinite(Number(p.confidence)) ? Math.max(0, Math.min(1, Number(p.confidence))) : 0,
      model: String(p.model ?? ''),
      solvedAt: String(p.solvedAt ?? '')
    }
  } catch {
    return null
  }
}

function buildSegmentsMap(materialId: number, questionIds: number[]): Map<number, DistillSegment[]> {
  const map = new Map<number, DistillSegment[]>()
  if (questionIds.length === 0) return map
  const db = requireDb()
  const pages = db
    .prepare('SELECT id FROM material_pages WHERE material_id = ? ORDER BY sort_order ASC, id ASC')
    .all(materialId) as Row[]
  const pageNumbers = new Map<number, number>()
  pages.forEach((page, index) => pageNumbers.set(Number(page.id), index + 1))
  const placeholders = questionIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT * FROM question_segments WHERE question_id IN (${placeholders}) ORDER BY question_id ASC, sort_order ASC, id ASC`
    )
    .all(...questionIds) as Row[]
  for (const row of rows) {
    const questionId = Number(row.question_id)
    const pageId = Number(row.page_id)
    const pageNumber = pageNumbers.get(pageId)
    if (!pageNumber) continue
    const bbox: NormalizedBBox = [
      Number(row.bbox_x0),
      Number(row.bbox_y0),
      Number(row.bbox_x1),
      Number(row.bbox_y1)
    ]
    const list = map.get(questionId) ?? []
    list.push({ pageId, pageNumber, bbox })
    map.set(questionId, list)
  }
  return map
}

function toDistillQuestion(row: Row, materialId: number, segments: DistillSegment[]): DistillQuestion {
  const rawStatus = String(row.distill_status ?? 'idle')
  const status: DistillStatus = rawStatus === 'done' || rawStatus === 'error' ? rawStatus : 'idle'
  return {
    id: Number(row.id),
    imageUrl: mediaUrlForImagePath(String(row.image_path)),
    createdAt: String(row.created_at),
    subject: row.subject ? String(row.subject) : '',
    nodeId: row.knowledge_node_id != null ? Number(row.knowledge_node_id) : null,
    questionType: row.question_type ? String(row.question_type) : '',
    difficulty: row.difficulty != null ? Number(row.difficulty) : null,
    knowledgePoint: row.knowledge_point ? String(row.knowledge_point) : '',
    distillStatus: status,
    distillError: row.distill_error ? String(row.distill_error) : null,
    distillResult: parseDistillResult(row.distill_result),
    distillReviewed: Number(row.distill_reviewed ?? 0) === 1,
    materialId,
    segments
  }
}

export function getDistillQuestion(questionId: number): DistillQuestion | null {
  const db = requireDb()
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId) as Row | undefined
  if (!row) return null
  const materialRow = db
    .prepare(
      `SELECT p.material_id AS material_id
       FROM question_segments qs JOIN material_pages p ON p.id = qs.page_id
       WHERE qs.question_id = ? LIMIT 1`
    )
    .get(questionId) as Row | undefined
  if (!materialRow) return null
  const materialId = Number(materialRow.material_id)
  const map = buildSegmentsMap(materialId, [questionId])
  return toDistillQuestion(row, materialId, map.get(questionId) ?? [])
}

export function listMaterialQuestions(materialId: number): DistillQuestion[] {
  const db = requireDb()
  const rows = db
    .prepare(
      `SELECT DISTINCT q.* FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       JOIN material_pages p ON p.id = qs.page_id
       WHERE p.material_id = ?
       ORDER BY q.id ASC`
    )
    .all(materialId) as Row[]
  if (rows.length === 0) return []
  const ids = rows.map((row) => Number(row.id))
  const segmentsMap = buildSegmentsMap(materialId, ids)
  const list = rows.map((row) => toDistillQuestion(row, materialId, segmentsMap.get(Number(row.id)) ?? []))
  const firstOrderKey = (q: DistillQuestion): [number, number, number] => {
    if (q.segments.length === 0) return [999999, 0, 0]
    const minPage = Math.min(...q.segments.map((seg) => seg.pageNumber))
    const first = q.segments.find((seg) => seg.pageNumber === minPage) as DistillSegment
    return [minPage, first.bbox[1], first.bbox[0]]
  }
  list.sort((a, b) => {
    const ka = firstOrderKey(a)
    const kb = firstOrderKey(b)
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || a.id - b.id
  })
  return list
}

export function getMaterialSnapshot(materialId: number): MaterialSnapshot {
  const material = getMaterialSummary(materialId)
  if (!material) throw new Error('资料不存在')
  return {
    material,
    pages: listMaterialPages(materialId),
    questions: listMaterialQuestions(materialId)
  }
}

export function createDistilledQuestion(input: {
  materialId?: number
  imagePath: string
  width?: number | null
  height?: number | null
  segments: DistillSegmentInput[]
  classification?: Partial<DistillClassification>
}): DistillQuestion {
  const db = requireDb()
  if (!Array.isArray(input.segments) || input.segments.length === 0) throw new Error('缺少题目来源区域')
  const pageRows = input.segments.map((segment) => {
    if (!Number.isInteger(segment.pageId) || !Array.isArray(segment.bbox) || segment.bbox.length !== 4) {
      throw new Error('题目区域不合法')
    }
    const row = db.prepare('SELECT id, material_id FROM material_pages WHERE id = ?').get(segment.pageId) as
      | Row
      | undefined
    if (!row) throw new Error('题目引用的页面不存在')
    return { pageId: segment.pageId, materialId: Number(row.material_id) }
  })
  const materialId = pageRows[0].materialId
  if (pageRows.some((page) => page.materialId !== materialId)) throw new Error('题目片段必须来自同一份资料')
  if (input.materialId !== undefined && input.materialId !== materialId) throw new Error('题目片段与资料不匹配')
  const material = getMaterialSummary(materialId)
  if (!material) throw new Error('资料不存在')
  const classification = normalizeClassification(input.classification, material.subject)
  const now = nowIso()
  db.exec('BEGIN;')
  let questionId = 0
  try {
    const result = db
      .prepare(
        `INSERT INTO questions
          (image_path, subject, created_at, updated_at, question_type, difficulty, knowledge_point,
           distill_status, image_width, image_height)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)`
      )
      .run(
        input.imagePath,
        classification.subject || null,
        now,
        now,
        classification.questionType || null,
        classification.difficulty,
        classification.knowledgePoint || null,
        input.width ?? null,
        input.height ?? null
      )
    questionId = Number(result.lastInsertRowid)
    const insertSegment = db.prepare(
      `INSERT INTO question_segments
        (question_id, page_id, bbox_x0, bbox_y0, bbox_x1, bbox_y1, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    input.segments.forEach((segment, index) => {
      const [x0, y0, x1, y1] = segment.bbox.map((value) => Number(value))
      insertSegment.run(
        questionId,
        segment.pageId,
        Math.max(0, Math.min(1, x0)),
        Math.max(0, Math.min(1, y0)),
        Math.max(0, Math.min(1, x1)),
        Math.max(0, Math.min(1, y1)),
        index + 1,
        now
      )
    })
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return getDistillQuestion(questionId) as DistillQuestion
}

export function updateDistillQuestionClassification(
  questionId: number,
  patch: Partial<DistillClassification>
): DistillQuestion {
  const db = requireDb()
  const current = getDistillQuestion(questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  const fields: string[] = []
  const values: Array<string | number | null> = []
  if (patch.subject !== undefined) {
    const subject = String(patch.subject ?? '').trim()
    fields.push('subject = ?')
    values.push(subject || null)
  }
  if (patch.knowledgePoint !== undefined) {
    const kp = String(patch.knowledgePoint ?? '').trim()
    fields.push('knowledge_point = ?')
    values.push(kp || null)
  }
  if (patch.questionType !== undefined) {
    const qt = String(patch.questionType ?? '').trim()
    fields.push('question_type = ?')
    values.push(qt || null)
  }
  if (patch.difficulty !== undefined) {
    fields.push('difficulty = ?')
    values.push(normalizeDifficulty(patch.difficulty))
  }
  if (fields.length > 0) {
    fields.push('updated_at = ?')
    values.push(nowIso())
    db.prepare(`UPDATE questions SET ${fields.join(', ')} WHERE id = ?`).run(...values, questionId)
  }
  return getDistillQuestion(questionId) as DistillQuestion
}

export function completeDistillQuestion(
  questionId: number,
  result: DistillAiResult,
  classification: DistillClassification
): DistillQuestion {
  const db = requireDb()
  if (!getDistillQuestion(questionId)) throw new Error('题目不存在或不是蒸馏题')
  db.prepare(
    `UPDATE questions
     SET subject = ?, knowledge_point = ?, question_type = ?, difficulty = ?,
         distill_status = 'done', distill_error = NULL, distill_result = ?, distill_reviewed = 0, updated_at = ?
     WHERE id = ?`
  ).run(
    classification.subject.trim() || null,
    classification.knowledgePoint.trim() || null,
    classification.questionType.trim() || null,
    normalizeDifficulty(classification.difficulty),
    JSON.stringify(result),
    nowIso(),
    questionId
  )
  return getDistillQuestion(questionId) as DistillQuestion
}

export function failDistillQuestion(questionId: number, message: string): DistillQuestion | null {
  const db = requireDb()
  if (!getDistillQuestion(questionId)) return null
  db.prepare(
    `UPDATE questions SET distill_status = 'error', distill_error = ?, distill_reviewed = 0, updated_at = ? WHERE id = ?`
  ).run(message, nowIso(), questionId)
  return getDistillQuestion(questionId)
}

export function mergeDistilledQuestions(input: {
  currentQuestionId: number
  targetQuestionId: number
  imagePath: string
  width?: number | null
  height?: number | null
}): DistillQuestion {
  const db = requireDb()
  if (input.currentQuestionId === input.targetQuestionId) throw new Error('不能和自己合并')
  const current = getDistillQuestion(input.currentQuestionId)
  const target = getDistillQuestion(input.targetQuestionId)
  if (!current || !target) throw new Error('要合并的题目不存在')
  if (current.materialId !== target.materialId) throw new Error('只能合并同一份资料里的题目')
  if (target.segments.length === 0) throw new Error('目标题目没有来源片段，无法合并')
  db.exec('BEGIN;')
  try {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM question_segments WHERE question_id = ?')
      .get(input.currentQuestionId) as Row
    let order = Number(maxRow?.m ?? 0)
    const insertSegment = db.prepare(
      `INSERT INTO question_segments
        (question_id, page_id, bbox_x0, bbox_y0, bbox_x1, bbox_y1, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const segment of target.segments) {
      order += 1
      insertSegment.run(
        input.currentQuestionId,
        segment.pageId,
        segment.bbox[0],
        segment.bbox[1],
        segment.bbox[2],
        segment.bbox[3],
        order,
        nowIso()
      )
    }
    db.prepare(
      `UPDATE questions
       SET image_path = ?, image_width = COALESCE(?, image_width), image_height = COALESCE(?, image_height),
           distill_status = 'idle', distill_error = NULL, distill_result = NULL, distill_reviewed = 0, updated_at = ?
       WHERE id = ?`
    ).run(input.imagePath, input.width ?? null, input.height ?? null, nowIso(), input.currentQuestionId)
    db.prepare('DELETE FROM questions WHERE id = ?').run(input.targetQuestionId)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return getDistillQuestion(input.currentQuestionId) as DistillQuestion
}

export function deleteDistilledQuestion(questionId: number): boolean {
  const db = requireDb()
  const existing = getDistillQuestion(questionId)
  if (!existing) return false
  const result = db.prepare('DELETE FROM questions WHERE id = ?').run(questionId)
  return Number(result.changes) > 0
}

/** 拆分跨页合并题：第 1 个片段保留原题号（保留判断/错因/对话），其余片段各自新建独立题；所有题清空 AI 结果 */
export function splitDistilledQuestion(input: {
  questionId: number
  images: Array<{ imagePath: string; width?: number | null; height?: number | null }>
}): { kept: DistillQuestion; created: DistillQuestion[] } {
  const db = requireDb()
  const current = getDistillQuestion(input.questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  if (current.segments.length < 2) throw new Error('只有合并过的跨页题才能拆分')
  if (!Array.isArray(input.images) || input.images.length !== current.segments.length) {
    throw new Error('拆分图片数量与题目片段数量不一致')
  }
  const now = nowIso()
  const createdIds: number[] = []
  db.exec('BEGIN;')
  try {
    db.prepare(
      `UPDATE questions
       SET image_path = ?, image_width = ?, image_height = ?, distill_status = 'idle',
           distill_error = NULL, distill_result = NULL, distill_reviewed = 0, updated_at = ?
       WHERE id = ?`
    ).run(
      input.images[0].imagePath,
      input.images[0].width ?? null,
      input.images[0].height ?? null,
      now,
      current.id
    )
    db.prepare('DELETE FROM question_segments WHERE question_id = ?').run(current.id)
    const insertSegment = db.prepare(
      `INSERT INTO question_segments
        (question_id, page_id, bbox_x0, bbox_y0, bbox_x1, bbox_y1, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const first = current.segments[0]
    insertSegment.run(
      current.id,
      first.pageId,
      first.bbox[0],
      first.bbox[1],
      first.bbox[2],
      first.bbox[3],
      1,
      now
    )
    const copyRow = db
      .prepare('SELECT subject, knowledge_node_id, question_type, difficulty, knowledge_point FROM questions WHERE id = ?')
      .get(current.id) as
      | {
          subject: string | null
          knowledge_node_id: number | null
          question_type: string | null
          difficulty: number | null
          knowledge_point: string | null
        }
      | undefined
    if (!copyRow) throw new Error('题目不存在')
    const insertQuestion = db.prepare(
      `INSERT INTO questions
        (image_path, subject, created_at, source_image_path, updated_at, knowledge_node_id,
         question_type, difficulty, knowledge_point, distill_status, distill_error, distill_result,
         image_width, image_height)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'idle', NULL, NULL, ?, ?)`
    )
    for (let i = 1; i < current.segments.length; i += 1) {
      const piece = input.images[i]
      const segment = current.segments[i]
      const result = insertQuestion.run(
        piece.imagePath,
        copyRow.subject ?? null,
        now,
        now,
        copyRow.knowledge_node_id ?? null,
        copyRow.question_type ?? null,
        copyRow.difficulty ?? null,
        copyRow.knowledge_point ?? null,
        piece.width ?? null,
        piece.height ?? null
      )
      const newId = Number(result.lastInsertRowid)
      insertSegment.run(
        newId,
        segment.pageId,
        segment.bbox[0],
        segment.bbox[1],
        segment.bbox[2],
        segment.bbox[3],
        1,
        now
      )
      createdIds.push(newId)
    }
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return {
    kept: getDistillQuestion(current.id) as DistillQuestion,
    created: createdIds.map((id) => getDistillQuestion(id) as DistillQuestion)
  }
}

/** 上移/下移整页：与该页相邻页交换顺序；若这两页涉及跨页合并题则拒绝调整（先拆分或删除合并题） */
export function moveMaterialPage(materialId: number, pageId: number, direction: number): MaterialPage[] {
  const db = requireDb()
  const pages = listMaterialPages(materialId)
  const index = pages.findIndex((page) => page.id === pageId)
  if (index === -1) throw new Error('页面不存在')
  if (direction !== -1 && direction !== 1) throw new Error('移动方向无效')
  const targetIndex = index + direction
  if (targetIndex < 0 || targetIndex >= pages.length) return pages
  const targetPageId = pages[targetIndex].id
  const involved = db
    .prepare(
      `SELECT q.id FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       WHERE qs.page_id IN (?, ?)
       GROUP BY q.id
       HAVING COUNT(DISTINCT qs.page_id) > 1`
    )
    .all(pageId, targetPageId) as Row[]
  if (involved.length > 0) {
    throw new Error('该页上存在跨页合并题，暂不能移动页面；请先拆分跨页题或删除它')
  }
  db.exec('BEGIN;')
  try {
    const order = [...pages]
    const moved = order[index]
    order[index] = order[targetIndex]
    order[targetIndex] = moved
    const update = db.prepare('UPDATE material_pages SET sort_order = ? WHERE id = ?')
    order.forEach((page, orderIndex) => update.run(orderIndex + 1, page.id))
    db.prepare('UPDATE materials SET updated_at = ? WHERE id = ?').run(nowIso(), materialId)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return listMaterialPages(materialId)
}

export function listPageQuestionImagePaths(materialId: number, pageId: number): string[] {
  const db = requireDb()
  const rows = db
    .prepare(
      `SELECT DISTINCT q.image_path
       FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       JOIN material_pages p ON p.id = qs.page_id
       WHERE p.material_id = ? AND qs.page_id = ?`
    )
    .all(materialId, pageId) as Row[]
  return rows.map((row) => String(row.image_path))
}

export function listMaterialQuestionImagePaths(materialId: number): string[] {
  const db = requireDb()
  const rows = db
    .prepare(
      `SELECT DISTINCT q.image_path
       FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       JOIN material_pages p ON p.id = qs.page_id
       WHERE p.material_id = ?`
    )
    .all(materialId) as Row[]
  return rows.map((row) => String(row.image_path))
}

export function listMaterialPageImagePaths(materialId: number): string[] {
  const db = requireDb()
  const rows = db
    .prepare('SELECT image_path FROM material_pages WHERE material_id = ?')
    .all(materialId) as Row[]
  return rows.map((row) => String(row.image_path))
}

export function getMaterialPageImagePath(pageId: number): string | null {
  const db = requireDb()
  const row = db.prepare('SELECT image_path FROM material_pages WHERE id = ?').get(pageId) as Row | undefined
  return row ? String(row.image_path) : null
}

export function deleteMaterialPage(materialId: number, pageId: number): { deletedQuestions: number } {
  const db = requireDb()
  const page = db
    .prepare('SELECT id FROM material_pages WHERE id = ? AND material_id = ?')
    .get(pageId, materialId) as Row | undefined
  if (!page) throw new Error('页面不存在')
  const qRows = db
    .prepare(
      `SELECT DISTINCT q.id FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       WHERE qs.page_id = ? AND EXISTS (
         SELECT 1 FROM question_segments qs2 JOIN material_pages p2 ON p2.id = qs2.page_id
         WHERE qs2.question_id = q.id AND p2.material_id = ?
       )`
    )
    .all(pageId, materialId) as Row[]
  db.exec('BEGIN;')
  try {
    for (const row of qRows) {
      db.prepare('DELETE FROM questions WHERE id = ?').run(Number(row.id))
    }
    db.prepare('DELETE FROM material_pages WHERE id = ?').run(pageId)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return { deletedQuestions: qRows.length }
}

/** 把一张整页（如双页摊开照片）按左右拆成两页：左页占原页位置，右页紧随其后；原页题目一并删除 */
export function splitMaterialPage(input: {
  materialId: number
  pageId: number
  leftImagePath: string
  rightImagePath: string
  width?: number | null
  height?: number | null
}): { pages: MaterialPage[]; deletedQuestions: number; leftPageId: number; rightPageId: number } {
  const db = requireDb()
  const pages = listMaterialPages(input.materialId)
  const index = pages.findIndex((page) => page.id === input.pageId)
  if (index === -1) throw new Error('页面不存在')
  const original = pages[index]
  const qRows = db
    .prepare(
      `SELECT DISTINCT q.id FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       WHERE qs.page_id = ? AND EXISTS (
         SELECT 1 FROM question_segments qs2 JOIN material_pages p2 ON p2.id = qs2.page_id
         WHERE qs2.question_id = q.id AND p2.material_id = ?
       )`
    )
    .all(input.pageId, input.materialId) as Row[]
  const now = nowIso()
  let leftPageId = 0
  let rightPageId = 0
  db.exec('BEGIN;')
  try {
    for (const row of qRows) {
      db.prepare('DELETE FROM questions WHERE id = ?').run(Number(row.id))
    }
    db.prepare('DELETE FROM material_pages WHERE id = ?').run(input.pageId)
    const insertPage = db.prepare(
      `INSERT INTO material_pages
        (material_id, image_path, original_name, width, height, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    )
    const leftResult = insertPage.run(
      input.materialId,
      input.leftImagePath,
      `${original.originalName || 'page'}（左半）`,
      input.width ?? null,
      input.height ?? null,
      now
    )
    leftPageId = Number(leftResult.lastInsertRowid)
    const rightResult = insertPage.run(
      input.materialId,
      input.rightImagePath,
      `${original.originalName || 'page'}（右半）`,
      input.width ?? null,
      input.height ?? null,
      now
    )
    rightPageId = Number(rightResult.lastInsertRowid)
    const desiredOrder = [
      ...pages.slice(0, index).map((page) => page.id),
      leftPageId,
      rightPageId,
      ...pages.slice(index + 1).map((page) => page.id)
    ]
    const updateOrder = db.prepare('UPDATE material_pages SET sort_order = ? WHERE id = ?')
    desiredOrder.forEach((pageId, orderIndex) => updateOrder.run(orderIndex + 1, pageId))
    db.prepare('UPDATE materials SET updated_at = ? WHERE id = ?').run(now, input.materialId)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return {
    pages: listMaterialPages(input.materialId),
    deletedQuestions: qRows.length,
    leftPageId,
    rightPageId
  }
}

export function deleteMaterial(materialId: number): boolean {
  const db = requireDb()
  if (!getMaterialSummary(materialId)) return false
  const qRows = db
    .prepare(
      `SELECT DISTINCT q.id FROM questions q
       JOIN question_segments qs ON qs.question_id = q.id
       JOIN material_pages p ON p.id = qs.page_id
       WHERE p.material_id = ?`
    )
    .all(materialId) as Row[]
  db.exec('BEGIN;')
  try {
    for (const row of qRows) {
      db.prepare('DELETE FROM questions WHERE id = ?').run(Number(row.id))
    }
    db.prepare('DELETE FROM materials WHERE id = ?').run(materialId)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return true
}

function materialExists(id: number): boolean {
  const db = requireDb()
  return Boolean(db.prepare('SELECT id FROM materials WHERE id = ?').get(id))
}

function pageBelongsToMaterial(materialId: number, pageId: number): boolean {
  const db = requireDb()
  return Boolean(
    db.prepare('SELECT id FROM material_pages WHERE id = ? AND material_id = ?').get(pageId, materialId)
  )
}

export function getWorkspaceState(): WorkspaceState {
  const fallback: WorkspaceState = { mode: 'workbench', materialId: null, pageId: null }
  const raw = getAppState('workspace_state')
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>
    const mode: WorkspaceMode = parsed.mode === 'distill' ? 'distill' : 'workbench'
    let materialId: number | null = null
    if (Number.isInteger(parsed.materialId) && materialExists(Number(parsed.materialId))) {
      materialId = Number(parsed.materialId)
    }
    let pageId: number | null = null
    if (
      materialId != null &&
      Number.isInteger(parsed.pageId) &&
      pageBelongsToMaterial(materialId, Number(parsed.pageId))
    ) {
      pageId = Number(parsed.pageId)
    }
    return { mode, materialId, pageId }
  } catch {
    return fallback
  }
}

export function setWorkspaceState(patch: {
  mode?: WorkspaceMode
  materialId?: number | null
  pageId?: number | null
}): WorkspaceState {
  const current = getWorkspaceState()
  const mode: WorkspaceMode =
    patch.mode === 'distill' || patch.mode === 'workbench' ? patch.mode : current.mode
  let materialId: number | null = current.materialId
  if (patch.materialId !== undefined) {
    materialId =
      patch.materialId != null && Number.isInteger(patch.materialId) && materialExists(patch.materialId)
        ? patch.materialId
        : null
  }
  let pageId: number | null
  if (patch.pageId !== undefined) {
    pageId = patch.pageId
  } else if (patch.materialId !== undefined && patch.materialId !== current.materialId) {
    pageId = null
  } else {
    pageId = current.pageId
  }
  if (materialId == null || pageId == null || !pageBelongsToMaterial(materialId, pageId)) {
    pageId = null
  }
  const next: WorkspaceState = { mode, materialId, pageId }
  setAppState('workspace_state', JSON.stringify(next))
  return next
}

// ===== v0.8：题目框调整、补充选区、AI 结果人工编辑与核对 =====

function normalizeBBoxInput(raw: NormalizedBBox): NormalizedBBox {
  if (!Array.isArray(raw) || raw.length !== 4) throw new Error('题目区域坐标不合法')
  const values = raw.map((value) => Number(value))
  if (!values.every((value) => Number.isFinite(value))) throw new Error('题目区域坐标不合法')
  let [x0, y0, x1, y1] = values
  if (x1 < x0) [x0, x1] = [x1, x0]
  if (y1 < y0) [y0, y1] = [y1, y0]
  x0 = Math.max(0, Math.min(1, x0))
  y0 = Math.max(0, Math.min(1, y0))
  x1 = Math.max(0, Math.min(1, x1))
  y1 = Math.max(0, Math.min(1, y1))
  if (x1 - x0 < 0.02 || y1 - y0 < 0.02) throw new Error('题目区域太小，请调整得更大一些')
  return [x0, y0, x1, y1]
}

/** 调整已生成题目框（某个片段）：更新 bbox 与真实题图，清空 AI 结果与核对标记 */
export function updateDistillQuestionGeometry(input: {
  questionId: number
  segmentIndex: number
  bbox: NormalizedBBox
  imagePath: string
  width?: number | null
  height?: number | null
}): DistillQuestion {
  const db = requireDb()
  const current = getDistillQuestion(input.questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  if (!Number.isInteger(input.segmentIndex) || input.segmentIndex < 0 || input.segmentIndex >= current.segments.length) {
    throw new Error('题目片段不存在')
  }
  const bbox = normalizeBBoxInput(input.bbox)
  const segmentRows = db
    .prepare('SELECT id FROM question_segments WHERE question_id = ? ORDER BY sort_order ASC, id ASC')
    .all(current.id) as Row[]
  const targetRow = segmentRows[input.segmentIndex]
  if (!targetRow) throw new Error('题目片段不存在')
  db.exec('BEGIN;')
  try {
    db.prepare(
      'UPDATE question_segments SET bbox_x0 = ?, bbox_y0 = ?, bbox_x1 = ?, bbox_y1 = ? WHERE id = ?'
    ).run(bbox[0], bbox[1], bbox[2], bbox[3], Number(targetRow.id))
    db.prepare(
      `UPDATE questions
       SET image_path = ?, image_width = ?, image_height = ?, distill_status = 'idle',
           distill_error = NULL, distill_result = NULL, distill_reviewed = 0, updated_at = ?
       WHERE id = ?`
    ).run(input.imagePath, input.width ?? null, input.height ?? null, nowIso(), current.id)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return getDistillQuestion(current.id) as DistillQuestion
}

/** 给已有题目追加一个额外选区（同页或多页），替换为重新拼接后的真实题图，清空 AI 结果与核对标记 */
export function appendQuestionSegment(input: {
  questionId: number
  pageId: number
  bbox: NormalizedBBox
  imagePath: string
  width?: number | null
  height?: number | null
}): DistillQuestion {
  const db = requireDb()
  const current = getDistillQuestion(input.questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  if (!Number.isInteger(input.pageId)) throw new Error('页面不存在')
  const pageRow = db.prepare('SELECT id, material_id FROM material_pages WHERE id = ?').get(input.pageId) as
    | { id: number; material_id: number }
    | undefined
  if (!pageRow) throw new Error('页面不存在')
  if (Number(pageRow.material_id) !== current.materialId) throw new Error('只能添加同一份资料的页面区域')
  const bbox = normalizeBBoxInput(input.bbox)
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM question_segments WHERE question_id = ?')
    .get(current.id) as Row
  const sortOrder = Number(maxRow?.m ?? 0) + 1
  db.exec('BEGIN;')
  try {
    db.prepare(
      `INSERT INTO question_segments
        (question_id, page_id, bbox_x0, bbox_y0, bbox_x1, bbox_y1, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(current.id, input.pageId, bbox[0], bbox[1], bbox[2], bbox[3], sortOrder, nowIso())
    db.prepare(
      `UPDATE questions
       SET image_path = ?, image_width = ?, image_height = ?, distill_status = 'idle',
           distill_error = NULL, distill_result = NULL, distill_reviewed = 0, updated_at = ?
       WHERE id = ?`
    ).run(input.imagePath, input.width ?? null, input.height ?? null, nowIso(), current.id)
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  return getDistillQuestion(current.id) as DistillQuestion
}

/** 人工编辑 AI 结果：只允许修改答案/思路/步骤/易错点/知识卡；保留模型、置信度与原始时间；保存后标记已核对 */
export function saveDistillAiResult(questionId: number, patch: DistillAiResultUpdate): DistillQuestion {
  const db = requireDb()
  const current = getDistillQuestion(questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  const prev = current.distillResult
  if (!prev) throw new Error('这道题还没有 AI 结果可编辑；请先运行「AI 做题+分类」')
  const toList = (value: unknown, fallback: string[]): string[] => {
    if (value === undefined) return fallback
    if (!Array.isArray(value)) return fallback
    return value.map((item) => String(item ?? '').trim()).filter(Boolean)
  }
  const cards =
    patch.knowledgeCards === undefined
      ? prev.knowledgeCards
      : patch.knowledgeCards
          .map((card) => ({ title: String(card?.title ?? '').trim(), content: String(card?.content ?? '').trim() }))
          .filter((card) => card.title || card.content)
  const next: DistillAiResult = {
    answer: patch.answer !== undefined ? String(patch.answer).trim() : prev.answer,
    strategy: patch.strategy !== undefined ? String(patch.strategy).trim() : prev.strategy,
    steps: toList(patch.steps, prev.steps),
    pitfalls: toList(patch.pitfalls, prev.pitfalls),
    knowledgeCards: cards,
    confidence: prev.confidence,
    model: prev.model,
    solvedAt: prev.solvedAt
  }
  db.prepare(
    `UPDATE questions
     SET distill_status = 'done', distill_error = NULL, distill_result = ?, distill_reviewed = 1, updated_at = ?
     WHERE id = ?`
  ).run(JSON.stringify(next), nowIso(), questionId)
  return getDistillQuestion(questionId) as DistillQuestion
}

/** 手动标记 AI 结果已核对 / 改回待核对（仅对已有 AI 结果的题有效） */
export function setDistillReviewed(questionId: number, reviewed: boolean): DistillQuestion {
  const db = requireDb()
  const current = getDistillQuestion(questionId)
  if (!current) throw new Error('题目不存在或不是蒸馏题')
  if (!current.distillResult) throw new Error('这道题还没有 AI 结果可核对；请先运行「AI 做题+分类」')
  db.prepare('UPDATE questions SET distill_reviewed = ?, updated_at = ? WHERE id = ?').run(
    reviewed ? 1 : 0,
    nowIso(),
    questionId
  )
  return getDistillQuestion(questionId) as DistillQuestion
}
