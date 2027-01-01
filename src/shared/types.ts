export type OptionLabel = 'A' | 'B' | 'C' | 'D'

export type Judgment = 'correct' | 'wrong' | 'unknown'

export const OPTION_LABELS: OptionLabel[] = ['A', 'B', 'C', 'D']

export const ERROR_TAGS = ['概念不清', '计算失误', '审题偏差', '方法不会', '粗心'] as const

export type ErrorTag = (typeof ERROR_TAGS)[number]

export const GUIDANCE_LEVELS = ['hint', 'step', 'full'] as const

export type GuidanceLevel = (typeof GUIDANCE_LEVELS)[number]

export const GUIDANCE_LABELS: Record<GuidanceLevel, string> = {
  hint: '提示级',
  step: '步骤级',
  full: '讲解级'
}

export interface PublicConfig {
  baseUrl: string
  model: string
  hasApiKey: boolean
  configured: boolean
  timeoutSec: number
  guidanceLevel: GuidanceLevel
  /** 对话采样温度 0–2（默认 0.7） */
  temperature: number
  /** 每次对话最多携带的最近历史消息条数（4–100，默认 20） */
  maxHistoryMessages: number
}

export interface ConfigSaveInput {
  baseUrl: string
  model: string
  apiKey?: string
  timeoutSec?: number
  guidanceLevel?: GuidanceLevel
  temperature?: number
  maxHistoryMessages?: number
}

export interface ImagePickResult {
  name: string
  dataUrl: string
}

export interface QuestionPublic {
  id: number
  imageUrl: string
  createdAt: string
  hasSourceImage: boolean
  subject: string | null
  nodeId: number | null
  /** 是否由整页切题/蒸馏台创建（带来源片段） */
  distilled: boolean
}

export interface QuestionSummary {
  id: number
  imageUrl: string
  createdAt: string
  judgmentCount: number
  errorCount: number
  subject: string | null
  nodeId: number | null
  distilled: boolean
  questionType: string | null
}

// ===== 蒸馏台（整页资料 → 切题 → 分类 → AI 做题 → 思路文件） =====

export type WorkspaceMode = 'workbench' | 'distill'

export interface WorkspaceState {
  mode: WorkspaceMode
  materialId: number | null
  pageId: number | null
}

export type DistillPageType = 'question' | 'knowledge' | 'answer' | 'other'

export interface MaterialSummary {
  id: number
  name: string
  subject: string
  createdAt: string
  updatedAt: string
  pageCount: number
  questionCount: number
  doneCount: number
}

export interface MaterialPage {
  id: number
  materialId: number
  imageUrl: string
  originalName: string
  width: number | null
  height: number | null
  createdAt: string
  processedAt: string | null
  pageType: DistillPageType | null
  note: string | null
  lastError: string | null
  sortOrder: number
}

export type NormalizedBBox = [number, number, number, number]

export interface DistillSegment {
  pageId: number
  /** 1-based page number within the material */
  pageNumber: number
  bbox: NormalizedBBox
}

export interface DistillClassification {
  subject: string
  knowledgePoint: string
  questionType: string
  difficulty: number | null
}

export interface DistillCardDraft {
  title: string
  content: string
}

export interface DistillAiResult {
  answer: string
  strategy: string
  steps: string[]
  pitfalls: string[]
  knowledgeCards: DistillCardDraft[]
  confidence: number
  model: string
  solvedAt: string
}

export type DistillStatus = 'idle' | 'done' | 'error'

export interface DistillQuestion {
  id: number
  imageUrl: string
  createdAt: string
  subject: string
  nodeId: number | null
  questionType: string
  difficulty: number | null
  knowledgePoint: string
  distillStatus: DistillStatus
  distillError: string | null
  distillResult: DistillAiResult | null
  /** 人工是否已核对 AI 结果（编辑保存或点击标记已核对） */
  distillReviewed: boolean
  materialId: number
  segments: DistillSegment[]
}

export interface MaterialSnapshot {
  material: MaterialSummary
  pages: MaterialPage[]
  questions: DistillQuestion[]
}

export interface DistillSegmentInput {
  pageId: number
  bbox: NormalizedBBox
}

export interface DistillCreateQuestionInput {
  materialId: number
  segments: DistillSegmentInput[]
  dataUrl: string
  width?: number
  height?: number
  classification?: Partial<DistillClassification>
}

export interface DistillUpdateQuestionInput {
  questionId: number
  patch: Partial<DistillClassification>
}

export interface DistillAnalyzeInput {
  questionId: number
  /** 渲染层压缩后的题目 JPEG data URL；缺省时主进程读取题图原文件 */
  imageDataUrl?: string
}

export interface DistillMergeInput {
  materialId: number
  currentQuestionId: number
  targetQuestionId: number
  dataUrl: string
  width?: number
  height?: number
}

/** 拆分跨页合并题：按来源片段重新裁剪，pieces 数量必须等于该题的片段数（≥2） */
export interface DistillSplitPiece {
  dataUrl: string
  width?: number
  height?: number
}

export interface DistillSplitInput {
  questionId: number
  pieces: DistillSplitPiece[]
}

export interface DistillSplitResult {
  /** 保留原题号的那一道（第一个来源片段；已有判断/错因/对话保留） */
  kept: DistillQuestion
  /** 其余片段新建的独立题（无 AI 结果、无判断） */
  created: DistillQuestion[]
}

export interface DistillMovePageInput {
  materialId: number
  pageId: number
  /** -1 与上一页交换；+1 与下一页交换 */
  direction: -1 | 1
}

export interface DistillSplitPageHalf {
  dataUrl: string
  width?: number
  height?: number
}

/** 把一张双页摊开照片按左右拆成两页（当前页及其中题目会被替换；左页占原位置，右页紧随其后） */
export interface DistillSplitPageInput {
  materialId: number
  pageId: number
  left: DistillSplitPageHalf
  right: DistillSplitPageHalf
}

export interface DistillSplitPageResult {
  pages: MaterialPage[]
  deletedQuestions: number
  leftPageId: number
  rightPageId: number
}

/** 知识讲解页提炼：返回可编辑草稿，不自动入库 */
export interface KnowledgeExtractInput {
  materialId: number
  pageId: number
  imageDataUrl?: string
}

export interface KnowledgeExtractResult {
  title: string
  summary: string
  cards: DistillCardDraft[]
  confidence: number
}

/** 调整已生成题目框：修改其中一个片段的 bbox，并用重新裁剪/拼接后的真实题图替换 */
export interface DistillUpdateGeometryInput {
  questionId: number
  /** 片段下标（从 0 开始） */
  segmentIndex: number
  bbox: NormalizedBBox
  dataUrl: string
  width?: number
  height?: number
}

/** 给已有题目追加一个额外选区（同一页的另一个区域或另一页的图区），并替换为重新拼接后的真实题图 */
export interface DistillAppendSegmentInput {
  questionId: number
  pageId: number
  bbox: NormalizedBBox
  dataUrl: string
  width?: number
  height?: number
}

export interface DistillAiResultUpdate {
  answer?: string
  strategy?: string
  steps?: string[]
  pitfalls?: string[]
  knowledgeCards?: DistillCardDraft[]
}

export interface DistillBox {
  number: string
  bbox: NormalizedBBox
  subject: string
  knowledgePoint: string
  questionType: string
  difficulty: number | null
  confidence: number
}

export interface DistillPageResult {
  pageType: DistillPageType
  note: string
  questions: DistillBox[]
}

/** 自动合并跨页续题：相邻两页边界的一次 AI 判定请求 */
export interface ContinuationCheckInput {
  materialId: number
  /** 前一页的页码（1-based） */
  fromPageNumber: number
  prevQuestionId: number
  nextQuestionId: number
  /** 前一页整页图 / 后一页整页图（渲染层压缩后的 JPEG data URL） */
  prevImageDataUrl: string
  nextImageDataUrl: string
  prevKnowledgePoint?: string
  nextKnowledgePoint?: string
  prevPageNote?: string | null
  nextPageNote?: string | null
}

export interface ContinuationCheckResult {
  sameQuestion: boolean
  confidence: number
  reason: string
  suggestedKnowledgePoint: string
}

export interface DistillExportResult {
  folder: string
  markdownPath: string
  jsonPath: string
  count: number
  unprocessed: number
}

/** 学科状态文件（V1.0）：按学科汇总全部资料/题目/AI 结果/知识卡，供 AI 或复习使用 */
export interface StateExportResult {
  path: string
  jsonPath: string
  folder: string
  subject: string
  materialCount: number
  pageCount: number
  questionCount: number
  doneCount: number
  reviewedCount: number
  cardCount: number
}

export interface JudgmentRecord {
  questionId: number
  optionLabel: OptionLabel
  judgment: Judgment
  updatedAt: string | null
}

export interface ErrorCard {
  id: number
  questionId: number
  optionLabel: OptionLabel
  judgment: Judgment
  tags: string[]
  note: string
  questionImageUrl: string
  createdAt: string
  updatedAt: string | null
}

export interface ErrorSaveInput {
  questionId: number
  optionLabel: OptionLabel
  tags: string[]
  note: string
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatMessageRecord extends ChatMessage {
  id: number
  guidanceLevel: GuidanceLevel | null
  createdAt: string
}

export interface QuestionDetail {
  question: QuestionPublic
  judgments: Partial<Record<OptionLabel, Judgment>>
  messages: ChatMessageRecord[]
}

export interface ChatSendPayload {
  requestId: string
  questionId: number
  messages: ChatMessage[]
  guidanceLevel?: GuidanceLevel
}

export interface ChatChunkEvent {
  requestId: string
  delta: string
}

export interface ChatDoneEvent {
  requestId: string
  aborted?: boolean
}

export interface ChatErrorEvent {
  requestId: string
  message: string
}

export interface CreateQuestionInput {
  dataUrl: string
  sourceDataUrl?: string
  originalName?: string
}

export interface UpdateQuestionImageInput {
  questionId: number
  dataUrl: string
  sourceDataUrl?: string
}

export interface SaveJudgmentInput {
  questionId: number
  optionLabel: OptionLabel
  judgment: Judgment
}

export interface Subject {
  id: number
  name: string
  createdAt: string
}

export interface KnowledgeNode {
  id: number
  subjectId: number
  parentId: number | null
  title: string
  kind: string
  sortOrder: number
  createdAt: string
}

export interface KnowledgeCard {
  id: number
  nodeId: number | null
  title: string
  content: string
  isMarked: boolean
  sourceQuestionId: number | null
  sourceQuestionImageUrl: string | null
  reviewCount: number
  lastReviewedAt: string | null
  nextReviewAt: string | null
  createdAt: string
  updatedAt: string | null
}

export interface KnowledgeCardInput {
  nodeId?: number | null
  title: string
  content: string
  sourceQuestionId?: number | null
  isMarked?: boolean
}

export interface KnowledgeCardUpdate {
  title?: string
  content?: string
  nodeId?: number | null
  isMarked?: boolean
}

export interface KnowledgeSnapshot {
  subjects: Subject[]
  nodes: KnowledgeNode[]
  cards: KnowledgeCard[]
  questions: QuestionSummary[]
}

export interface KnowledgeCardDraft {
  title: string
  content: string
}

export interface GenerateCardsResult {
  cards: KnowledgeCardDraft[]
}

export interface SetQuestionOrganizationInput {
  questionId: number
  subject: string | null
  nodeId: number | null
}

export interface ReviewKnowledgeCardInput {
  cardId: number
  remembered: boolean
}

export interface TestConnectionInput {
  baseUrl: string
  model: string
  apiKey?: string
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  latencyMs?: number
}

export interface BackupExportResult {
  path: string
  size: number
}

export interface BackupImportResult {
  restored: boolean
  message: string
}

export interface StudyExportResult {
  path: string
  folder: string
  cardCount: number
  errorCount: number
  questionCount: number
}

export const IPC = {
  getConfig: 'config:get',
  saveConfig: 'config:save',
  testConfig: 'config:test',
  pickImage: 'dialog:pickImage',
  createQuestion: 'question:create',
  updateQuestionImage: 'question:updateImage',
  listQuestions: 'question:list',
  getQuestionDetail: 'question:detail',
  getSourceImage: 'question:getSourceImage',
  getCurrentQuestionId: 'app:getCurrentQuestionId',
  setCurrentQuestionId: 'app:setCurrentQuestionId',
  saveJudgment: 'judgment:save',
  saveError: 'error:save',
  deleteErrorCard: 'error:delete',
  listErrorCards: 'cards:list',
  openExternal: 'shell:openExternal',
  openDataDir: 'data:openDir',
  exportBackup: 'backup:export',
  importBackup: 'backup:import',
  exportStudyMarkdown: 'knowledge:exportMarkdown',
  getKnowledgeSnapshot: 'knowledge:snapshot',
  createSubject: 'subject:create',
  renameSubject: 'subject:rename',
  deleteSubject: 'subject:delete',
  createKnowledgeNode: 'node:create',
  renameKnowledgeNode: 'node:rename',
  deleteKnowledgeNode: 'node:delete',
  moveKnowledgeNode: 'node:move',
  createKnowledgeCard: 'card:create',
  updateKnowledgeCard: 'card:update',
  deleteKnowledgeCard: 'card:delete',
  generateKnowledgeCards: 'knowledge:generateCards',
  setQuestionOrganization: 'question:setOrganization',
  reviewKnowledgeCard: 'knowledge:review',
  getWorkspaceState: 'app:getWorkspaceState',
  setWorkspaceState: 'app:setWorkspaceState',
  listMaterials: 'material:list',
  createMaterial: 'material:create',
  updateMaterial: 'material:update',
  deleteMaterial: 'material:delete',
  getMaterialSnapshot: 'material:snapshot',
  distillAddPage: 'distill:addPage',
  distillUpdatePage: 'distill:updatePage',
  distillDeletePage: 'distill:deletePage',
  distillCreateQuestion: 'distill:createQuestion',
  distillUpdateQuestion: 'distill:updateQuestion',
  distillDeleteQuestion: 'distill:deleteQuestion',
  distillMergeQuestions: 'distill:mergeQuestions',
  distillSplitQuestion: 'distill:splitQuestion',
  distillMovePage: 'distill:movePage',
  distillUpdateGeometry: 'distill:updateGeometry',
  distillAppendSegment: 'distill:appendSegment',
  distillSaveAiResult: 'distill:saveAiResult',
  distillMarkReviewed: 'distill:markReviewed',
  distillSplitPage: 'distill:splitPage',
  distillExtractKnowledge: 'distill:extractKnowledge',
  distillSegmentPage: 'distill:segmentPage',
  distillAnalyzeQuestion: 'distill:analyzeQuestion',
  distillCheckContinuation: 'distill:checkContinuation',
  distillExport: 'distill:export',
  distillOpenExport: 'distill:openExport',
  distillExportStateFile: 'distill:exportStateFile',
  sendChat: 'chat:send',
  stopChat: 'chat:stop',
  chatChunk: 'chat:chunk',
  chatDone: 'chat:done',
  chatError: 'chat:error'
} as const

export interface Api {
  getConfig(): Promise<PublicConfig>
  saveConfig(input: ConfigSaveInput): Promise<PublicConfig>
  testConnection(input: TestConnectionInput): Promise<TestConnectionResult>
  pickImage(): Promise<ImagePickResult | null>
  createQuestion(input: CreateQuestionInput): Promise<QuestionPublic>
  updateQuestionImage(input: UpdateQuestionImageInput): Promise<QuestionPublic>
  listQuestions(): Promise<QuestionSummary[]>
  getQuestionDetail(questionId: number): Promise<QuestionDetail>
  getSourceImage(questionId: number): Promise<ImagePickResult | null>
  getCurrentQuestionId(): Promise<number | null>
  setCurrentQuestionId(questionId: number | null): Promise<void>
  saveJudgment(input: SaveJudgmentInput): Promise<JudgmentRecord>
  saveError(input: ErrorSaveInput): Promise<ErrorCard>
  deleteErrorCard(cardId: number): Promise<boolean>
  listErrorCards(): Promise<ErrorCard[]>
  openExternal(url: string): Promise<void>
  openDataDir(): Promise<void>
  exportBackup(): Promise<BackupExportResult | null>
  importBackup(): Promise<BackupImportResult>
  exportStudyMarkdown(): Promise<StudyExportResult>
  getKnowledgeSnapshot(): Promise<KnowledgeSnapshot>
  createSubject(name: string): Promise<Subject>
  renameSubject(id: number, name: string): Promise<Subject>
  deleteSubject(id: number): Promise<boolean>
  createKnowledgeNode(input: { subjectId: number; parentId?: number | null; title: string }): Promise<KnowledgeNode>
  renameKnowledgeNode(id: number, title: string): Promise<KnowledgeNode>
  deleteKnowledgeNode(id: number): Promise<boolean>
  moveKnowledgeNode(id: number, direction: -1 | 1): Promise<KnowledgeNode[]>
  createKnowledgeCard(input: KnowledgeCardInput): Promise<KnowledgeCard>
  updateKnowledgeCard(id: number, patch: KnowledgeCardUpdate): Promise<KnowledgeCard>
  deleteKnowledgeCard(id: number): Promise<boolean>
  generateKnowledgeCards(questionId: number): Promise<GenerateCardsResult>
  setQuestionOrganization(input: SetQuestionOrganizationInput): Promise<void>
  reviewKnowledgeCard(input: ReviewKnowledgeCardInput): Promise<KnowledgeCard>
  getWorkspaceState(): Promise<WorkspaceState>
  setWorkspaceState(patch: Partial<WorkspaceState>): Promise<WorkspaceState>
  listMaterials(): Promise<MaterialSummary[]>
  createMaterial(input: { name: string; subject?: string }): Promise<MaterialSummary>
  updateMaterial(input: { id: number; name?: string; subject?: string }): Promise<MaterialSummary>
  deleteMaterial(materialId: number): Promise<boolean>
  getMaterialSnapshot(materialId: number): Promise<MaterialSnapshot>
  distillAddPage(input: {
    materialId: number
    dataUrl: string
    originalName?: string
    width?: number
    height?: number
  }): Promise<MaterialPage>
  distillUpdatePage(input: {
    materialId: number
    pageId: number
    processedAt?: string | null
    pageType?: DistillPageType | null
    note?: string | null
    lastError?: string | null
  }): Promise<MaterialPage>
  distillDeletePage(input: { materialId: number; pageId: number }): Promise<{ deletedQuestions: number }>
  distillCreateQuestion(input: DistillCreateQuestionInput): Promise<DistillQuestion>
  distillUpdateQuestion(input: DistillUpdateQuestionInput): Promise<DistillQuestion>
  distillDeleteQuestion(questionId: number): Promise<boolean>
  distillMergeQuestions(input: DistillMergeInput): Promise<DistillQuestion>
  distillSplitQuestion(input: DistillSplitInput): Promise<DistillSplitResult>
  distillMovePage(input: DistillMovePageInput): Promise<MaterialPage[]>
  distillUpdateGeometry(input: DistillUpdateGeometryInput): Promise<DistillQuestion>
  distillAppendSegment(input: DistillAppendSegmentInput): Promise<DistillQuestion>
  distillSaveAiResult(input: { questionId: number; patch: DistillAiResultUpdate }): Promise<DistillQuestion>
  distillMarkReviewed(input: { questionId: number; reviewed: boolean }): Promise<DistillQuestion>
  distillSplitPage(input: DistillSplitPageInput): Promise<DistillSplitPageResult>
  distillExtractKnowledge(input: KnowledgeExtractInput): Promise<KnowledgeExtractResult>
  distillSegmentPage(input: {
    materialId: number
    pageId: number
    imageDataUrl: string
    pageNumber: number
    subjectHint?: string
  }): Promise<DistillPageResult>
  distillAnalyzeQuestion(input: DistillAnalyzeInput): Promise<DistillQuestion>
  distillCheckContinuation(input: ContinuationCheckInput): Promise<ContinuationCheckResult>
  distillExport(materialId: number): Promise<DistillExportResult>
  distillOpenExport(folder: string): Promise<void>
  distillExportStateFile(subject?: string): Promise<StateExportResult>
  sendChat(payload: ChatSendPayload): Promise<{ accepted: boolean }>
  stopChat(requestId: string): Promise<boolean>
  onChatChunk(cb: (event: ChatChunkEvent) => void): () => void
  onChatDone(cb: (event: ChatDoneEvent) => void): () => void
  onChatError(cb: (event: ChatErrorEvent) => void): () => void
}
