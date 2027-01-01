import { useEffect, useRef, useState } from 'react'
import type {
  DistillAiResult,
  DistillClassification,
  DistillExportResult,
  DistillPageType,
  DistillQuestion,
  DistillSegment,
  DistillSegmentInput,
  MaterialPage,
  MaterialSnapshot,
  MaterialSummary,
  NormalizedBBox,
  PublicConfig,
  StateExportResult
} from '../../../shared/types'
import { errorMessage, formatTime } from '../lib/utils'
import Markdown from './Markdown'

interface Props {
  config: PublicConfig | null
  onOpenSettings: () => void
  onOpenQuestion: (questionId: number) => Promise<void> | void
  onToast: (message: string) => void
}

interface AiTask {
  kind: 'segment' | 'merge' | 'analyze'
  total: number
  done: number
  label: string
  currentId: number | null
}

interface AutoMergeReport {
  checked: number
  skipped: number
  merged: Array<{
    prevQuestionId: number
    nextQuestionId: number
    fromPageNumber: number
    toPageNumber: number
    confidence: number
    reason: string
    knowledgePoint: string
  }>
  ambiguous: Array<{ fromPageNumber: number; toPageNumber: number; confidence: number; reason: string }>
  errors: Array<{ fromPageNumber: number; toPageNumber: number; message: string }>
}

interface DrawPreview {
  left: number
  top: number
  width: number
  height: number
}

interface DrawSession {
  rect: DOMRect
  startX: number
  startY: number
  pointerId: number
}

interface BoxEditSession {
  questionId: number
  segmentIndex: number
  mode: 'move' | 'resize'
  handle: string
  rect: DOMRect
  startX: number
  startY: number
  origBbox: NormalizedBBox
}

interface BoxPreviewState {
  questionId: number
  segmentIndex: number
  bbox: NormalizedBBox
}

interface AiEditState {
  questionId: number
  answer: string
  strategy: string
  stepsText: string
  pitfallsText: string
  cards: Array<{ title: string; content: string }>
  error: string
}

interface KnowledgeExtractEditState {
  pageId: number
  pageNumber: number
  title: string
  summary: string
  cards: Array<{ title: string; content: string }>
  confidence: number
  error: string
}

type QuestionFilter = 'all' | 'pending' | 'done' | 'error' | 'cross' | 'review' | 'reviewed'

const QUESTION_TYPES = ['选择题', '填空题', '解答题', '实验题', '计算题', '证明题', '其他']
const DIFFICULTY_LABELS: Record<number, string> = { 1: '基础', 2: '较易', 3: '中档', 4: '较难', 5: '压轴' }
const MAX_CROP_DIM = 2200
/** 自动跨页合并参数：位置预筛 + AI 置信度阈值 */
const AUTO_MERGE_PREV_BOTTOM_MIN = 0.58
const AUTO_MERGE_NEXT_TOP_MAX = 0.45
const AUTO_MERGE_MIN_CONFIDENCE = 0.7
const BOX_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const

function difficultyLabel(value: number | null): string {
  if (value == null) return '未填'
  return DIFFICULTY_LABELS[value] ? `${value} · ${DIFFICULTY_LABELS[value]}` : String(value)
}

function pageTypeLabel(type: DistillPageType | null): string {
  if (type === 'question') return '题目页'
  if (type === 'knowledge') return '知识讲解页'
  if (type === 'answer') return '答案页'
  if (type === 'other') return '其他页面'
  return '未判断'
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败，请刷新或重试'))
    img.src = src
  })
}

function imageToJpegDataUrl(img: HTMLImageElement, maxDim = 1600): string {
  const naturalW = img.naturalWidth || 1
  const naturalH = img.naturalHeight || 1
  const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH))
  const w = Math.max(1, Math.round(naturalW * scale))
  const h = Math.max(1, Math.round(naturalH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持图片处理')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(img, 0, 0, w, h)
  return canvas.toDataURL('image/jpeg', 0.86)
}

function cropFromImage(img: HTMLImageElement, bbox: NormalizedBBox): { dataUrl: string; width: number; height: number } {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  const x = Math.max(0, Math.min(nw - 1, Math.round(bbox[0] * nw)))
  const y = Math.max(0, Math.min(nh - 1, Math.round(bbox[1] * nh)))
  const w = Math.max(1, Math.min(nw - x, Math.round((bbox[2] - bbox[0]) * nw)))
  const h = Math.max(1, Math.min(nh - y, Math.round((bbox[3] - bbox[1]) * nh)))
  const scale = Math.min(1, MAX_CROP_DIM / Math.max(w, h))
  const outW = Math.max(1, Math.round(w * scale))
  const outH = Math.max(1, Math.round(h * scale))
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持图片处理')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, outW, outH)
  ctx.drawImage(img, x, y, w, h, 0, 0, outW, outH)
  return { dataUrl: canvas.toDataURL('image/png'), width: outW, height: outH }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

/** 把双页摊开的整页照片按中线拆成左右两半（保持原图比例，最大边 2400px） */
function cropHorizontalHalf(
  img: HTMLImageElement,
  side: 'left' | 'right'
): { dataUrl: string; width: number; height: number } {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  const halfW = Math.max(1, Math.floor(nw / 2))
  const sx = side === 'left' ? 0 : nw - halfW
  const scale = Math.min(1, 2400 / Math.max(halfW, nh))
  const outW = Math.max(1, Math.round(halfW * scale))
  const outH = Math.max(1, Math.round(nh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持图片处理')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, outW, outH)
  ctx.drawImage(img, sx, 0, halfW, nh, 0, 0, outW, outH)
  return { dataUrl: canvas.toDataURL('image/png'), width: outW, height: outH }
}

async function composeSegments(
  snapshot: MaterialSnapshot,
  segments: DistillSegment[]
): Promise<{ dataUrl: string; width: number; height: number }> {
  const pieces: Array<{ img: HTMLImageElement; sx: number; sy: number; sw: number; sh: number }> = []
  for (const segment of segments) {
    const page = snapshot.pages.find((item) => item.id === segment.pageId)
    if (!page) throw new Error('题目引用的页面不存在，可能已被删除')
    const img = await loadImage(page.imageUrl)
    const nw = img.naturalWidth
    const nh = img.naturalHeight
    const sx = Math.max(0, Math.min(nw - 1, Math.round(segment.bbox[0] * nw)))
    const sy = Math.max(0, Math.min(nh - 1, Math.round(segment.bbox[1] * nh)))
    const sw = Math.max(1, Math.min(nw - sx, Math.round((segment.bbox[2] - segment.bbox[0]) * nw)))
    const sh = Math.max(1, Math.min(nh - sy, Math.round((segment.bbox[3] - segment.bbox[1]) * nh)))
    pieces.push({ img, sx, sy, sw, sh })
  }
  if (pieces.length === 0) throw new Error('没有可拼接的题目片段')
  const gap = 16
  const capScale = Math.min(1, 2600 / Math.max(...pieces.map((piece) => piece.sw)))
  const scaled = pieces.map((piece) => ({
    ...piece,
    dw: Math.max(1, Math.round(piece.sw * capScale)),
    dh: Math.max(1, Math.round(piece.sh * capScale))
  }))
  const width = Math.max(...scaled.map((piece) => piece.dw))
  const height = scaled.reduce((sum, piece) => sum + piece.dh, 0) + gap * (scaled.length - 1)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持图片处理')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  let y = 0
  scaled.forEach((piece, index) => {
    const x = Math.round((width - piece.dw) / 2)
    ctx.drawImage(piece.img, piece.sx, piece.sy, piece.sw, piece.sh, x, y, piece.dw, piece.dh)
    y += piece.dh
    if (index < scaled.length - 1) {
      ctx.fillStyle = '#cbd5e1'
      ctx.fillRect(0, y + Math.floor(gap / 2) - 1, width, 2)
      y += gap
    }
  })
  return { dataUrl: canvas.toDataURL('image/png'), width, height }
}

const MIN_BOX_SIZE = 0.02

/** 根据移动/缩放会话与当前指针位置计算新的归一化 bbox（限制在 0–1 页内与最小尺寸） */
function computeEditedBbox(session: BoxEditSession, clientX: number, clientY: number): NormalizedBBox {
  const dx = (clientX - session.startX) / Math.max(1, session.rect.width)
  const dy = (clientY - session.startY) / Math.max(1, session.rect.height)
  let [x0, y0, x1, y1] = session.origBbox
  if (session.mode === 'move') {
    const clampedDx = Math.max(-x0, Math.min(1 - x1, dx))
    const clampedDy = Math.max(-y0, Math.min(1 - y1, dy))
    x0 += clampedDx
    x1 += clampedDx
    y0 += clampedDy
    y1 += clampedDy
  } else {
    const handle = session.handle
    if (handle.includes('w')) x0 = Math.max(0, Math.min(x1 - MIN_BOX_SIZE, x0 + dx))
    if (handle.includes('e')) x1 = Math.min(1, Math.max(x0 + MIN_BOX_SIZE, x1 + dx))
    if (handle.includes('n')) y0 = Math.max(0, Math.min(y1 - MIN_BOX_SIZE, y0 + dy))
    if (handle.includes('s')) y1 = Math.min(1, Math.max(y0 + MIN_BOX_SIZE, y1 + dy))
  }
  return [x0, y0, x1, y1].map((value) => Math.round(value * 10000) / 10000) as NormalizedBBox
}

function ClassificationEditor({
  question,
  disabled,
  onCommit
}: {
  question: DistillQuestion
  disabled: boolean
  onCommit: (patch: Partial<DistillClassification>) => void
}): React.JSX.Element {
  const [subject, setSubject] = useState(question.subject || '')
  const [knowledgePoint, setKnowledgePoint] = useState(question.knowledgePoint || '')

  useEffect(() => {
    setSubject(question.subject || '')
    setKnowledgePoint(question.knowledgePoint || '')
  }, [question.id, question.subject, question.knowledgePoint])

  const types = [...QUESTION_TYPES]
  if (question.questionType && !types.includes(question.questionType)) types.unshift(question.questionType)

  const commitText = (field: 'subject' | 'knowledgePoint', value: string): void => {
    const trimmed = value.trim()
    const currentVal = field === 'subject' ? question.subject || '' : question.knowledgePoint || ''
    if (trimmed === currentVal) return
    onCommit({ [field]: trimmed })
  }

  return (
    <div className="distill-class-grid">
      <label className="distill-class-field">
        <span>学科</span>
        <input
          type="text"
          data-class-field="subject"
          value={subject}
          disabled={disabled}
          placeholder="如：化学"
          onChange={(event) => setSubject(event.target.value)}
          onBlur={() => commitText('subject', subject)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
      </label>
      <label className="distill-class-field">
        <span>知识点 / 考点</span>
        <input
          type="text"
          data-class-field="knowledgePoint"
          value={knowledgePoint}
          disabled={disabled}
          placeholder="如：原电池"
          onChange={(event) => setKnowledgePoint(event.target.value)}
          onBlur={() => commitText('knowledgePoint', knowledgePoint)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
      </label>
      <label className="distill-class-field">
        <span>题型</span>
        <select
          data-class-field="questionType"
          value={question.questionType || ''}
          disabled={disabled}
          onChange={(event) => onCommit({ questionType: event.target.value })}
        >
          <option value="">未分类</option>
          {types.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <label className="distill-class-field">
        <span>难度</span>
        <select
          data-class-field="difficulty"
          value={question.difficulty == null ? '' : String(question.difficulty)}
          disabled={disabled}
          onChange={(event) =>
            onCommit({ difficulty: event.target.value === '' ? null : Number(event.target.value) })
          }
        >
          <option value="">未填</option>
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value} value={value}>
              {difficultyLabel(value)}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

function AiResultView({
  question,
  onSaveCards,
  disabled
}: {
  question: DistillQuestion
  onSaveCards: () => void
  disabled: boolean
}): React.JSX.Element {
  const ai: DistillAiResult | null = question.distillResult
  if (!ai) return <></>
  return (
    <div className="distill-ai-result">
      <div className="distill-ai-block">
        <div className="distill-ai-label">AI 答案</div>
        <div className="distill-ai-answer">
          <Markdown content={ai.answer || '（未给出）'} />
        </div>
      </div>
      {ai.strategy ? (
        <div className="distill-ai-block">
          <div className="distill-ai-label">解题思路（怎么想到的）</div>
          <Markdown content={ai.strategy} />
        </div>
      ) : null}
      {ai.steps.length > 0 ? (
        <div className="distill-ai-block">
          <div className="distill-ai-label">解题步骤</div>
          <ol className="distill-ai-list">
            {ai.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </div>
      ) : null}
      {ai.pitfalls.length > 0 ? (
        <div className="distill-ai-block">
          <div className="distill-ai-label">易错点</div>
          <ul className="distill-ai-list">
            {ai.pitfalls.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {ai.knowledgeCards.length > 0 ? (
        <div className="distill-ai-block">
          <div className="distill-ai-label-row">
            <span className="distill-ai-label">知识卡</span>
            <button
              type="button"
              className="link-btn"
              onClick={onSaveCards}
              disabled={disabled}
              title="把这些知识卡保存到知识库（重复的会自动跳过）"
            >
              保存到知识库
            </button>
          </div>
          {ai.knowledgeCards.map((card, index) => (
            <div key={index} className="distill-card-preview">
              <div className="distill-card-preview-title">{card.title || '知识卡'}</div>
              <div className="distill-card-preview-content">
                <Markdown content={card.content || ''} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="distill-ai-meta">
        置信度 {Math.round((ai.confidence ?? 0) * 100)}%{ai.model ? ` · 模型 ${ai.model}` : ''}
        {ai.solvedAt ? ` · ${formatTime(ai.solvedAt)}` : ''}
        {` · ${question.distillReviewed ? '已核对' : '待核对（建议人工核对）'}`}
      </div>
    </div>
  )
}

export default function DistillWorkspace({
  config,
  onOpenSettings,
  onOpenQuestion,
  onToast
}: Props): React.JSX.Element {
  const [materials, setMaterials] = useState<MaterialSummary[]>([])
  const [snapshot, setSnapshot] = useState<MaterialSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [currentPageId, setCurrentPageId] = useState<number | null>(null)
  const [selectedQuestionId, setSelectedQuestionId] = useState<number | null>(null)
  const [drawMode, setDrawMode] = useState(false)
  const [drawPreview, setDrawPreview] = useState<DrawPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number; label?: string } | null>(null)
  const [aiTask, setAiTask] = useState<AiTask | null>(null)
  const [stopRequested, setStopRequested] = useState(false)
  const [autoProcessOnUpload, setAutoProcessOnUpload] = useState(true)
  const [mergeReportText, setMergeReportText] = useState('')
  const [questionFilter, setQuestionFilter] = useState<QuestionFilter>('all')
  const [questionSearch, setQuestionSearch] = useState('')
  const [appendTargetId, setAppendTargetId] = useState<number | null>(null)
  const [boxPreview, setBoxPreview] = useState<BoxPreviewState | null>(null)
  const [aiEdit, setAiEdit] = useState<AiEditState | null>(null)
  const [knowledgeEdit, setKnowledgeEdit] = useState<KnowledgeExtractEditState | null>(null)
  const [groupByKnowledge, setGroupByKnowledge] = useState(false)
  const [mergeTarget, setMergeTarget] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [subjectInput, setSubjectInput] = useState('')
  const [confirmState, setConfirmState] = useState<{ message: string; onConfirm: () => void | Promise<void> } | null>(
    null
  )
  const [exportResult, setExportResult] = useState<DistillExportResult | null>(null)
  const [stateExport, setStateExport] = useState<StateExportResult | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dirInputRef = useRef<HTMLInputElement | null>(null)
  const aiTaskRef = useRef<AiTask | null>(null)
  const stopRef = useRef(false)
  const drawSessionRef = useRef<DrawSession | null>(null)
  const boxEditRef = useRef<BoxEditSession | null>(null)
  const currentPageIdRef = useRef<number | null>(null)
  currentPageIdRef.current = currentPageId

  const applySnapshotData = (
    snap: MaterialSnapshot,
    opts?: { pageId?: number | null; selectQuestionId?: number | null }
  ): void => {
    setSnapshot(snap)
    setCurrentPageId((prev) => {
      const preferred = opts?.pageId !== undefined ? opts.pageId : prev
      return preferred != null && snap.pages.some((page) => page.id === preferred)
        ? preferred
        : (snap.pages[0]?.id ?? null)
    })
    setSelectedQuestionId((prev) => {
      if (opts?.selectQuestionId !== undefined) {
        return opts.selectQuestionId != null && snap.questions.some((q) => q.id === opts.selectQuestionId)
          ? opts.selectQuestionId
          : null
      }
      return prev != null && snap.questions.some((q) => q.id === prev) ? prev : null
    })
  }

  const refreshMaterials = async (): Promise<MaterialSummary[]> => {
    const list = await window.api.listMaterials()
    setMaterials(list)
    return list
  }

  const refreshSnapshot = async (materialId: number, opts?: { pageId?: number | null; selectQuestionId?: number | null }): Promise<MaterialSnapshot> => {
    const fresh = await window.api.getMaterialSnapshot(materialId)
    applySnapshotData(fresh, opts)
    void refreshMaterials().catch(() => {})
    return fresh
  }

  const loadMaterial = async (materialId: number, preferredPageId?: number | null): Promise<void> => {
    const snap = await window.api.getMaterialSnapshot(materialId)
    const pageId =
      preferredPageId != null && snap.pages.some((page) => page.id === preferredPageId)
        ? preferredPageId
        : (snap.pages[0]?.id ?? null)
    applySnapshotData(snap, { pageId, selectQuestionId: null })
    setNameInput(snap.material.name)
    setSubjectInput(snap.material.subject)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setDrawPreview(null)
    drawSessionRef.current = null
    setMergeTarget('')
    await refreshMaterials()
  }

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        let list = await window.api.listMaterials()
        if (list.length === 0) {
          await window.api.createMaterial({ name: '未命名资料', subject: '' })
          list = await window.api.listMaterials()
        }
        const workspace = await window.api.getWorkspaceState()
        const materialId =
          workspace.materialId != null && list.some((item) => item.id === workspace.materialId)
            ? workspace.materialId
            : list[0].id
        const snap = await window.api.getMaterialSnapshot(materialId)
        if (cancelled) return
        setMaterials(list)
        applySnapshotData(snap, {
          pageId: workspace.pageId,
          selectQuestionId: null
        })
        setNameInput(snap.material.name)
        setSubjectInput(snap.material.subject)
        const pageId =
          workspace.pageId != null && snap.pages.some((page) => page.id === workspace.pageId)
            ? workspace.pageId
            : (snap.pages[0]?.id ?? null)
        void window.api
          .setWorkspaceState({ mode: 'distill', materialId, pageId })
          .catch(() => {})
      } catch (error) {
        if (!cancelled) onToast(`加载蒸馏资料失败：${errorMessage(error)}`)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [onToast])

  useEffect(() => {
    if (loading || !snapshot) return
    void window.api
      .setWorkspaceState({ mode: 'distill', materialId: snapshot.material.id, pageId: currentPageId })
      .catch(() => {})
  }, [loading, snapshot, currentPageId])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (confirmState) {
        setConfirmState(null)
        return
      }
      if (exportResult) {
        setExportResult(null)
        return
      }
      if (drawMode) {
        drawSessionRef.current = null
        setDrawPreview(null)
        setDrawMode(false)
        setAppendTargetId(null)
      }
      boxEditRef.current = null
      setBoxPreview(null)
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [confirmState, exportResult, drawMode])

  const ensureConfigured = (): boolean => {
    if (config?.configured) return true
    onToast('请先在「设置」中填写 API 地址、模型和 API Key')
    onOpenSettings()
    return false
  }

  const notifyError = (prefix: string, error: unknown): void => {
    onToast(`${prefix}：${errorMessage(error)}`)
  }

  const setTask = (next: AiTask | null): void => {
    aiTaskRef.current = next
    setAiTask(next)
  }

  const patchTask = (patch: Partial<AiTask>): void => {
    const current = aiTaskRef.current
    if (!current) return
    const next = { ...current, ...patch }
    setTask(next)
  }

  // ===== 资料 =====

  const handleSelectMaterial = async (materialId: number): Promise<void> => {
    if (aiTaskRef.current || busy || !snapshot || materialId === snapshot.material.id) return
    try {
      await loadMaterial(materialId)
      void window.api.setWorkspaceState({ mode: 'distill', materialId, pageId: null }).catch(() => {})
    } catch (error) {
      notifyError('切换资料失败', error)
    }
  }

  const handleNewMaterial = async (): Promise<void> => {
    if (aiTaskRef.current || busy) return
    try {
      setBusy(true)
      const created = await window.api.createMaterial({ name: `资料 ${materials.length + 1}`, subject: '' })
      await loadMaterial(created.id)
      void window.api.setWorkspaceState({ mode: 'distill', materialId: created.id, pageId: null }).catch(() => {})
    } catch (error) {
      notifyError('新建资料失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteMaterial = (): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    const material = snapshot.material
    const pageCount = snapshot.pages.length
    const questionCount = snapshot.questions.length
    setConfirmState({
      message: `删除资料「${material.name}」？\n该资料下的 ${pageCount} 页图片、${questionCount} 道题及全部 AI 结果都会删除；已导出的文件不受影响。`,
      onConfirm: async () => {
        try {
          setBusy(true)
          await window.api.deleteMaterial(material.id)
          let list = await window.api.listMaterials()
          if (list.length === 0) {
            await window.api.createMaterial({ name: '未命名资料', subject: '' })
            list = await window.api.listMaterials()
          }
          setMaterials(list)
          await loadMaterial(list[0].id)
          onToast('已删除资料')
        } catch (error) {
          notifyError('删除资料失败', error)
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const saveMaterialName = async (): Promise<void> => {
    if (!snapshot) return
    const trimmed = nameInput.trim()
    if (!trimmed) {
      setNameInput(snapshot.material.name)
      return
    }
    if (trimmed === snapshot.material.name) return
    try {
      const updated = await window.api.updateMaterial({ id: snapshot.material.id, name: trimmed })
      setSnapshot((prev) => (prev && prev.material.id === updated.id ? { ...prev, material: updated } : prev))
      setNameInput(updated.name)
      void refreshMaterials().catch(() => {})
    } catch (error) {
      setNameInput(snapshot.material.name)
      notifyError('保存资料名称失败', error)
    }
  }

  const saveMaterialSubject = async (): Promise<void> => {
    if (!snapshot) return
    const trimmed = subjectInput.trim()
    if (trimmed === snapshot.material.subject) return
    try {
      const updated = await window.api.updateMaterial({ id: snapshot.material.id, subject: trimmed })
      setSnapshot((prev) => (prev && prev.material.id === updated.id ? { ...prev, material: updated } : prev))
      setSubjectInput(updated.subject)
      void refreshMaterials().catch(() => {})
    } catch (error) {
      setSubjectInput(snapshot.material.subject)
      notifyError('保存学科失败', error)
    }
  }

  // ===== 上传整页 =====

  const handleUploadFiles = async (fileList: FileList | File[]): Promise<void> => {
    if (aiTaskRef.current || busy) {
      onToast('正在处理中，请稍后再导入图片')
      return
    }
    const materialId = snapshot?.material.id
    if (!materialId) return
    const files = [...fileList]
      .filter((file) => /^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name))
      .sort((a, b) =>
        String((a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name).localeCompare(
          String((b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name),
          'zh-CN',
          { numeric: true }
        )
      )
    if (files.length === 0) {
      onToast('没有找到支持的图片（支持 JPG / PNG / WebP）')
      return
    }
    setBusy(true)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setMergeReportText('')
    setUploadProgress({ done: 0, total: files.length })
    const importedPageIds: number[] = []
    let imported = 0
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]
      setUploadProgress({ done: i, total: files.length, label: `正在导入 ${file.name}` })
      try {
        const dataUrl = await fileToDataUrl(file)
        const img = await loadImage(dataUrl)
        const page = await window.api.distillAddPage({
          materialId,
          dataUrl,
          originalName: file.name,
          width: img.naturalWidth,
          height: img.naturalHeight
        })
        importedPageIds.push(page.id)
        imported += 1
      } catch (error) {
        notifyError(`导入 ${file.name} 失败`, error)
      }
    }
    setUploadProgress(null)
    setBusy(false)
    const firstPageId = importedPageIds[0] ?? null
    try {
      const fresh = await refreshSnapshot(materialId, {
        pageId: firstPageId ?? currentPageIdRef.current,
        selectQuestionId: null
      })
      if (firstPageId != null) {
        setCurrentPageId(firstPageId)
        void window.api.setWorkspaceState({ mode: 'distill', materialId, pageId: firstPageId }).catch(() => {})
        setSelectedQuestionId(null)
      }
      void fresh
    } catch (error) {
      notifyError('刷新资料失败', error)
    }
    if (imported > 0) {
      if (autoProcessOnUpload && config?.configured) {
        // 连续上传后自动：逐页切题 → 相邻页续题判定 → 自动合并
        await runSegmentPages(importedPageIds, false, { autoMerge: true })
      } else if (autoProcessOnUpload) {
        onToast(`已导入 ${imported} 张页面；请先在「设置」中配置模型，再点「AI 连续切题 + 自动合并」`)
      } else {
        onToast(`已导入 ${imported} 张页面`)
      }
    }
  }

  // ===== 页面 =====

  const handleSelectPage = (pageId: number): void => {
    if (aiTaskRef.current || busy) return
    if (pageId === currentPageId) return
    if (drawMode && appendTargetId != null) {
      // 补充选区模式：允许切换页面（如把下一页的图区加入当前题），保持选中与框选模式
      setCurrentPageId(pageId)
      setMergeTarget('')
      setDrawPreview(null)
      drawSessionRef.current = null
      void window.api.setWorkspaceState({ pageId }).catch(() => {})
      return
    }
    setCurrentPageId(pageId)
    setSelectedQuestionId(null)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setDrawPreview(null)
    drawSessionRef.current = null
    setMergeTarget('')
    void window.api.setWorkspaceState({ pageId }).catch(() => {})
  }

  const goRelativePage = (delta: number): void => {
    if (!snapshot) return
    const index = snapshot.pages.findIndex((page) => page.id === currentPageId)
    const next = snapshot.pages[index + delta]
    if (next) handleSelectPage(next.id)
  }

  const handleDeletePage = (pageId: number): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    const index = snapshot.pages.findIndex((page) => page.id === pageId)
    if (index === -1) return
    const affected = snapshot.questions.filter((q) => q.segments.some((seg) => seg.pageId === pageId)).length
    setConfirmState({
      message: `删除第 ${index + 1} 页？\n该页上的 ${affected} 道题（包括跨页合并到这些题的内容）会一起删除，其他已生成内容不会受影响。`,
      onConfirm: async () => {
        try {
          setBusy(true)
          await window.api.distillDeletePage({ materialId: snapshot.material.id, pageId })
          const fresh = await refreshSnapshot(snapshot.material.id, { selectQuestionId: null })
          if (currentPageIdRef.current === pageId) {
            const nextPageId = fresh.pages[0]?.id ?? null
            setCurrentPageId(nextPageId)
            void window.api.setWorkspaceState({ materialId: snapshot.material.id, pageId: nextPageId }).catch(() => {})
          }
          onToast('已删除页面')
        } catch (error) {
          notifyError('删除页面失败', error)
        } finally {
          setBusy(false)
        }
      }
    })
  }

  // ===== 选中题目 =====

  // 选中题卡片可能因为列表滚动而只露出下半部分；在切换/拆分/合并后把卡片标题滚回可视区
  const revealQuestionCard = (questionId: number | null): void => {
    if (questionId == null) return
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const head = document.querySelector(
          `.distill-q-card[data-q-id="${questionId}"] .distill-q-card-head`
        )
        if (head instanceof HTMLElement) head.scrollIntoView({ block: 'nearest' })
      })
    })
  }

  const handleSelectQuestion = (questionId: number): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    const question = snapshot.questions.find((q) => q.id === questionId)
    if (!question) return
    setSelectedQuestionId(questionId)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setDrawPreview(null)
    drawSessionRef.current = null
    setMergeTarget('')
    const firstPageId = question.segments[0]?.pageId
    if (firstPageId != null && firstPageId !== currentPageId) {
      setCurrentPageId(firstPageId)
      void window.api.setWorkspaceState({ pageId: firstPageId }).catch(() => {})
    }
    revealQuestionCard(questionId)
  }

  const handleUpdateClassification = async (
    questionId: number,
    patch: Partial<DistillClassification>
  ): Promise<void> => {
    try {
      const updated = await window.api.distillUpdateQuestion({ questionId, patch })
      setSnapshot((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          questions: prev.questions.map((q) => (q.id === updated.id ? updated : q))
        }
      })
    } catch (error) {
      notifyError('保存分类失败', error)
    }
  }

  const saveCardsForQuestions = async (
    questionsToSave: DistillQuestion[]
  ): Promise<{ saved: number; skipped: number }> => {
    const knowledge = await window.api.getKnowledgeSnapshot()
    const existing = new Set(
      knowledge.cards
        .filter((card) => card.sourceQuestionId != null)
        .map((card) => `${card.sourceQuestionId}::${card.title.trim()}::${card.content.trim()}`)
    )
    let saved = 0
    let skipped = 0
    for (const question of questionsToSave) {
      const cards = question.distillResult?.knowledgeCards ?? []
      for (const card of cards) {
        const title = card.title.trim()
        const content = card.content.trim()
        if (!title || !content) continue
        const key = `${question.id}::${title}::${content}`
        if (existing.has(key)) {
          skipped += 1
          continue
        }
        await window.api.createKnowledgeCard({
          title,
          content,
          sourceQuestionId: question.id,
          nodeId: null,
          isMarked: false
        })
        existing.add(key)
        saved += 1
      }
    }
    return { saved, skipped }
  }

  const handleSaveCardsToKnowledgeBase = async (question: DistillQuestion): Promise<void> => {
    if ((question.distillResult?.knowledgeCards ?? []).length === 0) return
    try {
      const { saved, skipped } = await saveCardsForQuestions([question])
      onToast(
        saved > 0
          ? `已保存 ${saved} 张知识卡到知识库${skipped > 0 ? `（跳过 ${skipped} 张已存在）` : ''}`
          : '这些知识卡已经在知识库里了'
      )
    } catch (error) {
      notifyError('保存知识卡失败', error)
    }
  }

  const handleSaveAllCardsToKnowledgeBase = async (): Promise<void> => {
    if (!snapshot || aiTaskRef.current || busy) return
    const withCards = snapshot.questions.filter((q) => (q.distillResult?.knowledgeCards ?? []).length > 0)
    if (withCards.length === 0) {
      onToast('还没有已蒸馏题目的 AI 知识卡可保存；请先运行「AI 做题+分类」')
      return
    }
    try {
      setBusy(true)
      const { saved, skipped } = await saveCardsForQuestions(withCards)
      onToast(
        saved > 0
          ? `已保存 ${saved} 张知识卡到知识库${skipped > 0 ? `（跳过 ${skipped} 张已存在）` : ''}`
          : '这些知识卡已经在知识库里了'
      )
    } catch (error) {
      notifyError('批量保存知识卡失败', error)
    } finally {
      setBusy(false)
    }
  }

  // ===== AI 切题 =====

  const segmentOnePage = async (
    materialId: number,
    pageId: number,
    replaceExisting: boolean
  ): Promise<{ created: number; firstId: number | null }> => {
    const fresh = await window.api.getMaterialSnapshot(materialId)
    const pageIndex = fresh.pages.findIndex((page) => page.id === pageId)
    if (pageIndex === -1) throw new Error('页面不存在，可能已被删除')
    const page = fresh.pages[pageIndex]
    const img = await loadImage(page.imageUrl)
    const pageDataUrl = imageToJpegDataUrl(img, 1600)
    const result = await window.api.distillSegmentPage({
      materialId,
      pageId,
      imageDataUrl: pageDataUrl,
      pageNumber: pageIndex + 1,
      subjectHint: [fresh.material.subject, fresh.material.name].filter(Boolean).join(' ')
    })
    if (replaceExisting) {
      const existing = fresh.questions.filter((q) => q.segments.some((seg) => seg.pageId === pageId))
      for (const question of existing) {
        await window.api.distillDeleteQuestion(question.id)
      }
    }
    let firstId: number | null = null
    for (const box of result.questions) {
      const crop = cropFromImage(img, box.bbox)
      const created = await window.api.distillCreateQuestion({
        materialId,
        segments: [{ pageId, bbox: box.bbox }],
        dataUrl: crop.dataUrl,
        width: crop.width,
        height: crop.height,
        classification: {
          subject: box.subject || fresh.material.subject || '',
          knowledgePoint: box.knowledgePoint,
          questionType: box.questionType,
          difficulty: box.difficulty
        }
      })
      if (firstId == null) firstId = created.id
    }
    await window.api.distillUpdatePage({
      materialId,
      pageId,
      processedAt: new Date().toISOString(),
      pageType: result.pageType,
      note: result.note || null,
      lastError: null
    })
    return { created: result.questions.length, firstId }
  }

  /**
   * 自动跨页合并：逐对检查相邻两页「上一页最后一题」与「下一页第一题」。
   * 位置预筛（上一页题接近页底 + 下一页题接近页顶）→ AI 看两页整页照片判断是否同一续题 → 高置信度才合并。
   */
  const runAutoMergeForMaterial = async (materialId: number): Promise<AutoMergeReport | null> => {
    if (aiTaskRef.current || busy) return null
    if (!ensureConfigured()) return null
    let initial: MaterialSnapshot
    try {
      initial = await window.api.getMaterialSnapshot(materialId)
    } catch (error) {
      notifyError('读取资料失败', error)
      return null
    }
    const totalBoundaries = Math.max(0, initial.pages.length - 1)
    if (totalBoundaries === 0 || initial.questions.length === 0) {
      const text = '自动合并：至少需要 2 页且已有切题结果才能检查跨页续题。'
      setMergeReportText(text)
      onToast(text)
      return null
    }
    stopRef.current = false
    setStopRequested(false)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setMergeReportText('')
    setTask({ kind: 'merge', total: totalBoundaries, done: 0, label: '准备自动合并跨页题…', currentId: null })
    const report: AutoMergeReport = { checked: 0, skipped: 0, merged: [], ambiguous: [], errors: [] }
    const imageCache = new Map<number, HTMLImageElement>()
    const getPageImg = async (page: MaterialPage): Promise<HTMLImageElement> => {
      const cached = imageCache.get(page.id)
      if (cached) return cached
      const img = await loadImage(page.imageUrl)
      imageCache.set(page.id, img)
      return img
    }
    let stopped = false
    try {
      for (let i = 0; i < totalBoundaries; i += 1) {
        if (stopRef.current) break
        let fresh: MaterialSnapshot
        try {
          fresh = await window.api.getMaterialSnapshot(materialId)
        } catch (error) {
          report.errors.push({ fromPageNumber: i + 1, toPageNumber: i + 2, message: errorMessage(error) })
          break
        }
        const prevPage = fresh.pages[i]
        const nextPage = fresh.pages[i + 1]
        if (!prevPage || !nextPage) {
          report.skipped += 1
          patchTask({ done: i + 1 })
          continue
        }
        patchTask({
          label: `检查跨页续题：第 ${i + 1} 页 → 第 ${i + 2} 页（${i + 1}/${totalBoundaries}）`,
          currentId: prevPage.id
        })
        const pageIndexById = new Map(fresh.pages.map((page, index) => [page.id, index]))
        const prevCandidates = fresh.questions
          .map((q) => ({ q, seg: q.segments.find((s) => s.pageId === prevPage.id) }))
          .filter(
            (item): item is { q: DistillQuestion; seg: DistillSegment } =>
              Boolean(item.seg) &&
              Math.max(...item.q.segments.map((s) => pageIndexById.get(s.pageId) ?? -1)) === i
          )
          .sort((a, b) => b.seg.bbox[3] - a.seg.bbox[3] || b.seg.bbox[1] - a.seg.bbox[1])
        const nextCandidates = fresh.questions
          .map((q) => ({ q, seg: q.segments.find((s) => s.pageId === nextPage.id) }))
          .filter(
            (item): item is { q: DistillQuestion; seg: DistillSegment } =>
              Boolean(item.seg) &&
              Math.min(...item.q.segments.map((s) => pageIndexById.get(s.pageId) ?? 999)) === i + 1
          )
          .sort((a, b) => a.seg.bbox[1] - b.seg.bbox[1] || a.seg.bbox[0] - b.seg.bbox[0])
        const prev = prevCandidates[0]
        const next = nextCandidates[0]
        if (!prev || !next) {
          report.skipped += 1
          patchTask({ done: i + 1 })
          continue
        }
        // 位置预筛：上一页的题必须在页底附近、下一页的题必须在页顶附近，才可能是跨页续题
        if (
          prev.seg.bbox[3] < AUTO_MERGE_PREV_BOTTOM_MIN ||
          next.seg.bbox[1] > AUTO_MERGE_NEXT_TOP_MAX
        ) {
          report.skipped += 1
          patchTask({ done: i + 1 })
          continue
        }
        try {
          const prevImg = await getPageImg(prevPage)
          const nextImg = await getPageImg(nextPage)
          const check = await window.api.distillCheckContinuation({
            materialId,
            fromPageNumber: i + 1,
            prevQuestionId: prev.q.id,
            nextQuestionId: next.q.id,
            prevImageDataUrl: imageToJpegDataUrl(prevImg, 1400),
            nextImageDataUrl: imageToJpegDataUrl(nextImg, 1400),
            prevKnowledgePoint: prev.q.knowledgePoint,
            nextKnowledgePoint: next.q.knowledgePoint,
            prevPageNote: prevPage.note,
            nextPageNote: nextPage.note
          })
          report.checked += 1
          if (stopRef.current) break
          if (check.sameQuestion && check.confidence >= AUTO_MERGE_MIN_CONFIDENCE) {
            const composed = await composeSegments(fresh, [...prev.q.segments, ...next.q.segments])
            let merged = await window.api.distillMergeQuestions({
              materialId,
              currentQuestionId: prev.q.id,
              targetQuestionId: next.q.id,
              dataUrl: composed.dataUrl,
              width: composed.width,
              height: composed.height
            })
            if (!merged.knowledgePoint && check.suggestedKnowledgePoint) {
              try {
                merged = await window.api.distillUpdateQuestion({
                  questionId: merged.id,
                  patch: { knowledgePoint: check.suggestedKnowledgePoint }
                })
              } catch {
                // 分类补写失败不影响合并
              }
            }
            report.merged.push({
              prevQuestionId: prev.q.id,
              nextQuestionId: next.q.id,
              fromPageNumber: i + 1,
              toPageNumber: i + 2,
              confidence: check.confidence,
              reason: check.reason,
              knowledgePoint: merged.knowledgePoint
            })
            await refreshSnapshot(materialId, { selectQuestionId: merged.id })
            patchTask({
              label: `已自动合并：第 ${i + 1} 页 + 第 ${i + 2} 页（置信度 ${Math.round(check.confidence * 100)}%）`
            })
          } else if (check.sameQuestion && check.confidence < AUTO_MERGE_MIN_CONFIDENCE) {
            report.ambiguous.push({
              fromPageNumber: i + 1,
              toPageNumber: i + 2,
              confidence: check.confidence,
              reason: check.reason
            })
          }
        } catch (error) {
          report.errors.push({ fromPageNumber: i + 1, toPageNumber: i + 2, message: errorMessage(error) })
          break
        }
        patchTask({ done: i + 1 })
      }
    } finally {
      stopped = stopRef.current
      stopRef.current = false
      setStopRequested(false)
      setTask(null)
      try {
        await refreshSnapshot(materialId)
      } catch {
        // 忽略刷新失败
      }
      const parts: string[] = []
      if (report.merged.length > 0) {
        parts.push(
          `合并 ${report.merged.length} 道跨页题（${report.merged
            .map((item) => `第 ${item.fromPageNumber}+${item.toPageNumber} 页`)
            .join('、')}）`
        )
      } else if (report.checked > 0) {
        parts.push(`检查 ${report.checked} 处相邻页边界，未发现需要合并的续题`)
      } else if (!stopped) {
        parts.push('未发现符合位置条件的跨页候选')
      }
      if (report.ambiguous.length > 0) {
        parts.push(
          `${report.ambiguous.length} 处疑似续题但置信度不足（${report.ambiguous
            .map(
              (item) =>
                `第 ${item.fromPageNumber}→${item.toPageNumber} 页 ${Math.round(item.confidence * 100)}%`
            )
            .join('、')}），未自动合并，可手动检查`
        )
      }
      if (report.errors.length > 0) {
        parts.push(`${report.errors.length} 处判定失败：${report.errors[0].message}`)
      }
      const body = parts.join('；') || (stopped ? '已停止检查' : '未发现可合并的续题')
      const text = `${stopped ? '自动合并已停止：' : '自动合并：'}${body}`
      setMergeReportText(text)
      onToast(text)
    }
    return report
  }

  const runSegmentPages = async (
    pageIds: number[],
    replaceExisting: boolean,
    options?: { autoMerge?: boolean }
  ): Promise<void> => {
    if (aiTaskRef.current || busy) return
    if (!ensureConfigured()) return
    const materialId = snapshot?.material.id
    if (!materialId) return
    let ids = pageIds
    try {
      const fresh = await window.api.getMaterialSnapshot(materialId)
      ids = pageIds.filter((id) => fresh.pages.some((page) => page.id === id))
    } catch (error) {
      notifyError('读取资料失败', error)
      return
    }
    if (ids.length === 0) {
      onToast('没有需要切题的页面')
      return
    }
    stopRef.current = false
    setStopRequested(false)
    setDrawMode(false)
    setAppendTargetId(null)
    setBoxPreview(null)
    boxEditRef.current = null
    setDrawPreview(null)
    drawSessionRef.current = null
    setMergeReportText('')
    setTask({ kind: 'segment', total: ids.length, done: 0, label: '准备切题…', currentId: null })
    let stopped = false
    try {
      for (let i = 0; i < ids.length; i += 1) {
        if (stopRef.current) break
        const pageId = ids[i]
        let pageNumber = i + 1
        try {
          const currentSnap = await window.api.getMaterialSnapshot(materialId)
          const index = currentSnap.pages.findIndex((page) => page.id === pageId)
          if (index === -1) continue
          pageNumber = index + 1
          patchTask({ currentId: pageId, label: `正在识别第 ${pageNumber} 页（${i + 1}/${ids.length}）` })
          const result = await segmentOnePage(materialId, pageId, replaceExisting)
          await refreshSnapshot(materialId, {
            pageId,
            selectQuestionId: result.firstId ?? undefined
          })
          onToast(`第 ${pageNumber} 页切题完成：识别到 ${result.created} 道题`)
        } catch (error) {
          const message = errorMessage(error)
          try {
            await window.api.distillUpdatePage({ materialId, pageId, lastError: message })
          } catch {
            // 忽略状态写入失败
          }
          try {
            await refreshSnapshot(materialId, { pageId, selectQuestionId: null })
          } catch {
            // 忽略刷新失败
          }
          onToast(`第 ${pageNumber} 页切题失败：${message}`)
        }
        patchTask({ done: i + 1 })
      }
    } finally {
      stopped = stopRef.current
      stopRef.current = false
      setStopRequested(false)
      setTask(null)
      try {
        await refreshSnapshot(materialId)
      } catch {
        // 忽略刷新失败
      }
      onToast(stopped ? '已停止切题' : '切题任务结束')
    }
    if (stopped) return
    if (options?.autoMerge) {
      // 切题结束后自动进入跨页续题判定与合并（即使切题过程中有页面失败，也继续检查已成功的部分）
      await runAutoMergeForMaterial(materialId)
    }
  }

  const handleSegmentPage = (): void => {
    if (!snapshot || aiTaskRef.current || busy || currentPageId == null) return
    if (!ensureConfigured()) return
    const pageId = currentPageId
    const existing = snapshot.questions.filter((q) => q.segments.some((seg) => seg.pageId === pageId))
    if (existing.length > 0) {
      const index = snapshot.pages.findIndex((page) => page.id === pageId)
      setConfirmState({
        message: `本页已有 ${existing.length} 道题。重新识别会删除本页已有题目（包括与这些题合并的跨页内容），再按 AI 结果重新生成。继续？`,
        onConfirm: () => runSegmentPages([pageId], true, { autoMerge: true })
      })
    } else {
      void runSegmentPages([pageId], true, { autoMerge: true })
    }
  }

  const handleSegmentAll = (): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    if (!ensureConfigured()) return
    const pending = snapshot.pages
      .filter(
        (page) =>
          !page.processedAt && !snapshot.questions.some((q) => q.segments.some((seg) => seg.pageId === page.id))
      )
      .map((page) => page.id)
    if (pending.length === 0) {
      if (snapshot.questions.length === 0) {
        onToast('所有页面都已经处理过了，但没有识别到题目；可用「画框加题」手动补框')
        return
      }
      // 所有页面都已切题时，直接检查已有题目之间的跨页续题
      void runAutoMergeForMaterial(snapshot.material.id)
      return
    }
    void runSegmentPages(pending, false, { autoMerge: true })
  }

  const handleAutoMerge = (): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    if (snapshot.pages.length < 2 || snapshot.questions.length === 0) {
      onToast('至少需要 2 页且已有切题结果，才能自动合并跨页题')
      return
    }
    void runAutoMergeForMaterial(snapshot.material.id)
  }

  // ===== AI 做题 =====

  const runAnalyze = async (questionIds: number[]): Promise<void> => {
    if (aiTaskRef.current || busy) return
    if (!ensureConfigured()) return
    const materialId = snapshot?.material.id
    if (!materialId) return
    let ids = questionIds
    try {
      const fresh = await window.api.getMaterialSnapshot(materialId)
      ids = questionIds.filter((id) => fresh.questions.some((q) => q.id === id))
    } catch (error) {
      notifyError('读取题目失败', error)
      return
    }
    if (ids.length === 0) {
      onToast('没有需要蒸馏的题目')
      return
    }
    stopRef.current = false
    setStopRequested(false)
    setTask({ kind: 'analyze', total: ids.length, done: 0, label: '准备蒸馏…', currentId: null })
    try {
      for (let i = 0; i < ids.length; i += 1) {
        if (stopRef.current) break
        const questionId = ids[i]
        patchTask({ currentId: questionId, label: `正在做题+分类：题 #${questionId}（${i + 1}/${ids.length}）` })
        try {
          const fresh = await window.api.getMaterialSnapshot(materialId)
          const question = fresh.questions.find((q) => q.id === questionId)
          if (!question) continue
          const img = await loadImage(question.imageUrl)
          const dataUrl = imageToJpegDataUrl(img, 1600)
          await window.api.distillAnalyzeQuestion({ questionId, imageDataUrl: dataUrl })
          await refreshSnapshot(materialId)
        } catch (error) {
          const message = errorMessage(error)
          try {
            await refreshSnapshot(materialId)
          } catch {
            // 忽略刷新失败
          }
          onToast(`题 #${questionId} 蒸馏失败：${message}`)
        }
        patchTask({ done: i + 1 })
      }
    } finally {
      const stopped = stopRef.current
      stopRef.current = false
      setStopRequested(false)
      setTask(null)
      try {
        await refreshSnapshot(materialId)
      } catch {
        // 忽略刷新失败
      }
      onToast(stopped ? '已停止蒸馏' : 'AI 做题+分类任务结束')
    }
  }

  const matchesQuestionFilters = (q: DistillQuestion): boolean => {
    const processed = Boolean(q.distillResult) && q.distillStatus === 'done'
    const pending = !q.distillResult || q.distillStatus !== 'done'
    if (questionFilter === 'pending' && !pending) return false
    if (questionFilter === 'done' && !processed) return false
    if (questionFilter === 'error' && q.distillStatus !== 'error') return false
    if (questionFilter === 'cross' && new Set(q.segments.map((seg) => seg.pageId)).size <= 1) return false
    if (questionFilter === 'review' && (!processed || q.distillReviewed)) return false
    if (questionFilter === 'reviewed' && (!processed || !q.distillReviewed)) return false
    const keyword = questionSearch.trim().toLowerCase()
    if (!keyword) return true
    const haystack = [
      `#${q.id}`,
      String(q.id),
      q.subject,
      q.knowledgePoint,
      q.questionType,
      q.distillResult?.answer ?? '',
      q.distillResult?.strategy ?? '',
      ...(q.distillResult?.steps ?? []),
      ...(q.distillResult?.pitfalls ?? []),
      ...(q.distillResult?.knowledgeCards ?? []).flatMap((card) => [card.title, card.content]),
      ...q.segments.map((seg) => `第 ${seg.pageNumber} 页`)
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(keyword)
  }

  const handleAnalyzeSelected = (): void => {
    if (aiTaskRef.current || busy) return
    if (!selectedQuestionId) {
      onToast('请先选中一道题')
      return
    }
    void runAnalyze([selectedQuestionId])
  }

  const handleAnalyzeAll = (): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    const pending = snapshot.questions.filter(matchesQuestionFilters).filter((q) => !q.distillResult || q.distillStatus !== 'done').map((q) => q.id)
    if (pending.length === 0) {
      onToast('当前筛选下没有待蒸馏的题目')
      return
    }
    void runAnalyze(pending)
  }

  const handleStopAi = (): void => {
    if (!aiTaskRef.current) return
    stopRef.current = true
    setStopRequested(true)
  }

  // ===== 合并 / 删除题目 =====

  const mergeCandidates = (
    question: DistillQuestion | null
  ): { page: MaterialPage | null; candidates: Array<{ q: DistillQuestion; label: string }> } => {
    if (!snapshot || !question || question.segments.length === 0) return { page: null, candidates: [] }
    const pageIndexById = new Map(snapshot.pages.map((page, index) => [page.id, index]))
    const indices = question.segments
      .map((seg) => pageIndexById.get(seg.pageId))
      .filter((value): value is number => value !== undefined)
    if (indices.length === 0) return { page: null, candidates: [] }
    const nextIndex = Math.max(...indices) + 1
    const nextPage = snapshot.pages[nextIndex] ?? null
    if (!nextPage) return { page: null, candidates: [] }
    const candidates = snapshot.questions
      .filter(
        (q) => q.id !== question.id && q.segments.some((seg) => seg.pageId === nextPage.id)
      )
      .sort((a, b) => {
        const ya = a.segments.find((seg) => seg.pageId === nextPage.id)?.bbox[1] ?? 0
        const yb = b.segments.find((seg) => seg.pageId === nextPage.id)?.bbox[1] ?? 0
        return ya - yb
      })
      .map((q) => ({
        q,
        label: `第 ${nextIndex + 1} 页 · 题 #${q.id}${q.knowledgePoint ? ` · ${q.knowledgePoint}` : ''}`
      }))
    return { page: nextPage, candidates }
  }

  const handleMerge = async (): Promise<void> => {
    if (aiTaskRef.current || busy || !snapshot) return
    const current = snapshot.questions.find((q) => q.id === selectedQuestionId) ?? null
    if (!current) return
    const { candidates } = mergeCandidates(current)
    const targetId = mergeTarget ? Number(mergeTarget) : (candidates[0]?.q.id ?? null)
    const target = candidates.find((item) => item.q.id === targetId)?.q ?? null
    if (!target) {
      onToast('请选择要合并的下一页题目')
      return
    }
    setBusy(true)
    try {
      const segments = [...current.segments, ...target.segments]
      const composed = await composeSegments(snapshot, segments)
      const merged = await window.api.distillMergeQuestions({
        materialId: snapshot.material.id,
        currentQuestionId: current.id,
        targetQuestionId: target.id,
        dataUrl: composed.dataUrl,
        width: composed.width,
        height: composed.height
      })
      await refreshSnapshot(snapshot.material.id, { selectQuestionId: merged.id })
      setMergeTarget('')
      revealQuestionCard(merged.id)
      onToast('已合并为跨页题（真实原图拼接），AI 结果已清空，请重新做题')
    } catch (error) {
      notifyError('合并失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteQuestion = (questionId: number): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    setConfirmState({
      message: '删除这道题？对应的裁剪图片与 AI 结果也会一起删除。',
      onConfirm: async () => {
        try {
          setBusy(true)
          await window.api.distillDeleteQuestion(questionId)
          if (selectedQuestionId === questionId) setSelectedQuestionId(null)
          await refreshSnapshot(snapshot.material.id, { selectQuestionId: null })
          setMergeTarget('')
          onToast('已删除题目')
        } catch (error) {
          notifyError('删除题目失败', error)
        } finally {
          setBusy(false)
        }
      }
    })
  }

  // ===== 手动画框 / 题目框调整 / 补充选区 =====

  const commitBoxGeometry = async (
    questionId: number,
    segmentIndex: number,
    bbox: NormalizedBBox
  ): Promise<void> => {
    if (!snapshot || aiTaskRef.current) return
    const materialId = snapshot.material.id
    setBusy(true)
    try {
      const fresh = await window.api.getMaterialSnapshot(materialId)
      const question = fresh.questions.find((q) => q.id === questionId)
      if (!question) throw new Error('题目不存在')
      const newSegments = question.segments.map((seg, index) => (index === segmentIndex ? { ...seg, bbox } : seg))
      const composed = await composeSegments(fresh, newSegments)
      const updated = await window.api.distillUpdateGeometry({
        questionId,
        segmentIndex,
        bbox,
        dataUrl: composed.dataUrl,
        width: composed.width,
        height: composed.height
      })
      await refreshSnapshot(materialId, { pageId: currentPageIdRef.current, selectQuestionId: updated.id })
      onToast(
        question.distillResult
          ? '题目框已更新，AI 结果已清空，请重新运行「AI 做题+分类」'
          : '题目框已更新，已按新框重新裁剪题图'
      )
    } catch (error) {
      notifyError('调整题目框失败', error)
      try {
        await refreshSnapshot(materialId, { selectQuestionId: questionId })
      } catch {
        // 忽略刷新失败
      }
    } finally {
      setBusy(false)
    }
  }

  const handleAppendSegment = async (questionId: number, bbox: NormalizedBBox): Promise<void> => {
    if (!snapshot || aiTaskRef.current) return
    const materialId = snapshot.material.id
    const pageId = currentPageIdRef.current
    if (pageId == null) {
      onToast('请先选择页面再补充选区')
      return
    }
    setBusy(true)
    try {
      const fresh = await window.api.getMaterialSnapshot(materialId)
      const question = fresh.questions.find((q) => q.id === questionId)
      if (!question) throw new Error('题目不存在，可能已被删除')
      const pageIndex = fresh.pages.findIndex((page) => page.id === pageId)
      if (pageIndex === -1) throw new Error('当前页面不存在')
      const newSegments: DistillSegment[] = [...question.segments, { pageId, pageNumber: pageIndex + 1, bbox }]
      const composed = await composeSegments(fresh, newSegments)
      const updated = await window.api.distillAppendSegment({
        questionId,
        pageId,
        bbox,
        dataUrl: composed.dataUrl,
        width: composed.width,
        height: composed.height
      })
      setDrawMode(false)
      setAppendTargetId(null)
      setDrawPreview(null)
      drawSessionRef.current = null
      await refreshSnapshot(materialId, { pageId, selectQuestionId: updated.id })
      onToast(`已为题目补充选区（共 ${updated.segments.length} 个区域），AI 结果已清空，请重新运行「AI 做题+分类」`)
    } catch (error) {
      notifyError('补充选区失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleWrapPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (aiTaskRef.current || busy || event.button !== 0) return
    const wrap = event.currentTarget
    if (drawMode) {
      const rect = wrap.getBoundingClientRect()
      const startX = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
      const startY = Math.max(0, Math.min(rect.height, event.clientY - rect.top))
      drawSessionRef.current = { rect, startX, startY, pointerId: event.pointerId }
      setDrawPreview({ left: startX, top: startY, width: 0, height: 0 })
      try {
        wrap.setPointerCapture(event.pointerId)
      } catch {
        // ignore
      }
      event.preventDefault()
      return
    }
    // 未在画框模式：仅当拖拽的是“已选中题目”的框/手柄时，进入移动或缩放调整
    const targetEl = event.target as Element
    const boxEl = targetEl.closest('.distill-q-box') as HTMLElement | null
    if (!boxEl || selectedQuestionId == null) return
    if (Number(boxEl.dataset.qId) !== selectedQuestionId) return
    const segmentIndex = Number(boxEl.dataset.segIndex)
    const question = snapshot?.questions.find((q) => q.id === selectedQuestionId)
    const seg = question?.segments[segmentIndex]
    if (!question || !seg || seg.pageId !== currentPageId || !Number.isInteger(segmentIndex)) return
    const handleEl = targetEl.closest('[data-handle]') as HTMLElement | null
    const rect = wrap.getBoundingClientRect()
    boxEditRef.current = {
      questionId: question.id,
      segmentIndex,
      mode: handleEl ? 'resize' : 'move',
      handle: handleEl?.dataset.handle ?? '',
      rect,
      startX: event.clientX,
      startY: event.clientY,
      origBbox: [...seg.bbox] as NormalizedBBox
    }
    try {
      wrap.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    event.preventDefault()
  }

  const handleWrapPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (boxEditRef.current) {
      const editSession = boxEditRef.current
      const bbox = computeEditedBbox(editSession, event.clientX, event.clientY)
      setBoxPreview({ questionId: editSession.questionId, segmentIndex: editSession.segmentIndex, bbox })
      return
    }
    const session = drawSessionRef.current
    if (!session) return
    const curX = Math.max(0, Math.min(session.rect.width, event.clientX - session.rect.left))
    const curY = Math.max(0, Math.min(session.rect.height, event.clientY - session.rect.top))
    setDrawPreview({
      left: Math.min(session.startX, curX),
      top: Math.min(session.startY, curY),
      width: Math.abs(curX - session.startX),
      height: Math.abs(curY - session.startY)
    })
  }

  const handleWrapPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (boxEditRef.current) {
      const editSession = boxEditRef.current
      boxEditRef.current = null
      const bbox = computeEditedBbox(editSession, event.clientX, event.clientY)
      setBoxPreview(null)
      const changed = bbox.some((value, index) => Math.abs(value - editSession.origBbox[index]) > 0.002)
      if (changed) void commitBoxGeometry(editSession.questionId, editSession.segmentIndex, bbox)
      return
    }
    const session = drawSessionRef.current
    if (!session) return
    drawSessionRef.current = null
    setDrawPreview(null)
    const curX = Math.max(0, Math.min(session.rect.width, event.clientX - session.rect.left))
    const curY = Math.max(0, Math.min(session.rect.height, event.clientY - session.rect.top))
    const left = Math.min(session.startX, curX)
    const top = Math.min(session.startY, curY)
    const width = Math.abs(curX - session.startX)
    const height = Math.abs(curY - session.startY)
    if (width < 14 || height < 14 || session.rect.width <= 0 || session.rect.height <= 0) {
      onToast('框太小了，请重新拖拽一个更大的区域')
      return
    }
    const bbox: NormalizedBBox = [
      Math.max(0, Math.min(1, left / session.rect.width)),
      Math.max(0, Math.min(1, top / session.rect.height)),
      Math.max(0, Math.min(1, (left + width) / session.rect.width)),
      Math.max(0, Math.min(1, (top + height) / session.rect.height))
    ].map((value) => Math.round(value * 10000) / 10000) as NormalizedBBox
    if (appendTargetId != null) {
      void handleAppendSegment(appendTargetId, bbox)
    } else {
      void createQuestionFromDraw(bbox)
    }
  }

  const createQuestionFromDraw = async (bbox: NormalizedBBox): Promise<void> => {
    if (!snapshot || currentPageId == null) return
    const page = snapshot.pages.find((item) => item.id === currentPageId)
    if (!page) return
    setBusy(true)
    try {
      const img = await loadImage(page.imageUrl)
      const crop = cropFromImage(img, bbox)
      const created = await window.api.distillCreateQuestion({
        materialId: snapshot.material.id,
        segments: [{ pageId: page.id, bbox }],
        dataUrl: crop.dataUrl,
        width: crop.width,
        height: crop.height,
        classification: { subject: snapshot.material.subject || '', knowledgePoint: '', questionType: '', difficulty: null }
      })
      setDrawMode(false)
      setAppendTargetId(null)
      await refreshSnapshot(snapshot.material.id, { pageId: page.id, selectQuestionId: created.id })
      onToast('已添加手动画框题目，可在右侧编辑分类或运行 AI')
    } catch (error) {
      notifyError('添加题目失败', error)
    } finally {
      setBusy(false)
    }
  }

  // ===== 导出 =====

  const handleExport = async (): Promise<void> => {
    if (!snapshot || aiTaskRef.current || busy) return
    if (snapshot.questions.length === 0) {
      onToast('还没有题目，无法导出')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.distillExport(snapshot.material.id)
      setExportResult(result)
    } catch (error) {
      notifyError('导出失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleExportState = async (): Promise<void> => {
    if (!snapshot || aiTaskRef.current || busy) return
    if (snapshot.questions.length === 0) {
      onToast('还没有题目，无法生成学科状态文件')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.distillExportStateFile(snapshot.material.subject || undefined)
      setStateExport(result)
    } catch (error) {
      notifyError('导出学科状态失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleOpenStateFolder = async (): Promise<void> => {
    if (!stateExport) return
    try {
      await window.api.distillOpenExport(stateExport.folder)
    } catch (error) {
      notifyError('打开文件夹失败', error)
    }
  }

  const handleOpenExport = async (): Promise<void> => {
    if (!exportResult) return
    try {
      await window.api.distillOpenExport(exportResult.folder)
    } catch (error) {
      notifyError('打开文件夹失败', error)
    }
  }

  const handleMovePage = async (direction: -1 | 1): Promise<void> => {
    if (!snapshot || aiTaskRef.current || busy || currentPageId == null) return
    const index = snapshot.pages.findIndex((page) => page.id === currentPageId)
    const targetIndex = index + direction
    if (index === -1 || targetIndex < 0 || targetIndex >= snapshot.pages.length) return
    setBusy(true)
    try {
      await window.api.distillMovePage({ materialId: snapshot.material.id, pageId: currentPageId, direction })
      const fresh = await window.api.getMaterialSnapshot(snapshot.material.id)
      applySnapshotData(fresh, { pageId: currentPageId, selectQuestionId: selectedQuestionId })
      onToast(direction < 0 ? '已上移当前页；请按新页序核对跨页题与相邻关系' : '已下移当前页；请按新页序核对跨页题与相邻关系')
    } catch (error) {
      notifyError('移动页面失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleSplitQuestion = (question: DistillQuestion): void => {
    if (!snapshot || aiTaskRef.current || busy || question.segments.length < 2) return
    const count = question.segments.length
    setConfirmState({
      message: `拆分这道跨页题？\n将按 ${count} 个来源片段重新从整页原图裁剪，恢复为 ${count} 道独立题；所有拆分出的题会清空 AI 结果（第 1 道保留原题号及已有的判断/错因/对话，其余为新题），原合并题图删除。`,
      onConfirm: async () => {
        try {
          setBusy(true)
          const pieces: Array<{ dataUrl: string; width: number; height: number }> = []
          for (const seg of question.segments) {
            const page = snapshot.pages.find((item) => item.id === seg.pageId)
            if (!page) throw new Error('来源页面不存在，无法拆分')
            const img = await loadImage(page.imageUrl)
            const crop = cropFromImage(img, seg.bbox)
            pieces.push({ dataUrl: crop.dataUrl, width: crop.width, height: crop.height })
          }
          const result = await window.api.distillSplitQuestion({ questionId: question.id, pieces })
          const fresh = await window.api.getMaterialSnapshot(snapshot.material.id)
          applySnapshotData(fresh, {
            pageId: question.segments[0]?.pageId ?? undefined,
            selectQuestionId: result.kept.id
          })
          setMergeTarget('')
          revealQuestionCard(result.kept.id)
          onToast(`已拆分为 ${1 + result.created.length} 道题（AI 结果已清空，请按需重新运行）`)
        } catch (error) {
          notifyError('拆分失败', error)
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const startAppendSegment = (questionId: number): void => {
    if (!snapshot || aiTaskRef.current || busy) return
    const question = snapshot.questions.find((q) => q.id === questionId)
    if (!question) return
    setSelectedQuestionId(questionId)
    setDrawMode(true)
    setAppendTargetId(questionId)
    setBoxPreview(null)
    boxEditRef.current = null
    drawSessionRef.current = null
    setDrawPreview(null)
    setMergeTarget('')
  }

  const openAiEdit = (question: DistillQuestion): void => {
    const ai = question.distillResult
    if (!ai || aiTaskRef.current || busy) return
    setAiEdit({
      questionId: question.id,
      answer: ai.answer,
      strategy: ai.strategy,
      stepsText: ai.steps.join('\n'),
      pitfallsText: ai.pitfalls.join('\n'),
      cards: ai.knowledgeCards.map((card) => ({ ...card })),
      error: ''
    })
  }

  const handleSaveAiEdit = async (): Promise<void> => {
    if (!aiEdit || !snapshot) return
    const answer = aiEdit.answer.trim()
    const strategy = aiEdit.strategy.trim()
    const steps = aiEdit.stepsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const pitfalls = aiEdit.pitfallsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    if (!answer && steps.length === 0) {
      setAiEdit({ ...aiEdit, error: '答案和解题步骤至少填写一项' })
      return
    }
    const cards: Array<{ title: string; content: string }> = []
    for (const card of aiEdit.cards) {
      const title = card.title.trim()
      const content = card.content.trim()
      if (!title && !content) continue
      if (!title || !content) {
        setAiEdit({ ...aiEdit, error: '知识卡需要同时填写标题和内容（或整张删除）' })
        return
      }
      cards.push({ title, content })
    }
    try {
      setBusy(true)
      const updated = await window.api.distillSaveAiResult({
        questionId: aiEdit.questionId,
        patch: { answer, strategy, steps, pitfalls, knowledgeCards: cards }
      })
      setAiEdit(null)
      await refreshSnapshot(snapshot.material.id, { selectQuestionId: updated.id })
      onToast('AI 结果已保存，并标记为已核对')
    } catch (error) {
      setAiEdit((prev) => (prev ? { ...prev, error: errorMessage(error) } : prev))
    } finally {
      setBusy(false)
    }
  }

  const handleToggleReviewed = async (question: DistillQuestion): Promise<void> => {
    if (aiTaskRef.current || busy) return
    try {
      const updated = await window.api.distillMarkReviewed({
        questionId: question.id,
        reviewed: !question.distillReviewed
      })
      setSnapshot((prev) =>
        prev
          ? { ...prev, questions: prev.questions.map((q) => (q.id === updated.id ? updated : q)) }
          : prev
      )
      onToast(updated.distillReviewed ? '已标记为已核对' : '已改回待核对')
    } catch (error) {
      notifyError('更新核对状态失败', error)
    }
  }

  const handleSplitPage = (): void => {
    if (!snapshot || aiTaskRef.current || busy || currentPageId == null) return
    const page = snapshot.pages.find((item) => item.id === currentPageId)
    if (!page) return
    const pageNumber = snapshot.pages.findIndex((item) => item.id === page.id) + 1
    const affected = snapshot.questions.filter((q) => q.segments.some((seg) => seg.pageId === page.id)).length
    setConfirmState({
      message:
        affected > 0
          ? `把第 ${pageNumber} 页按左右拆成两页？\n将按图片中线拆成「左半页」「右半页」两张新页（左页占原位置，右页紧随其后）；本页上的 ${affected} 道题（包括跨页合并到这些题的内容）会被删除。适合一张照片拍了两页摊开的书。`
          : `把第 ${pageNumber} 页按左右拆成两页？\n将按图片中线拆成「左半页」「右半页」两张新页（左页占原位置，右页紧随其后）。适合一张照片拍了两页摊开的书。`,
      onConfirm: async () => {
        try {
          setBusy(true)
          const img = await loadImage(page.imageUrl)
          const left = cropHorizontalHalf(img, 'left')
          const right = cropHorizontalHalf(img, 'right')
          const result = await window.api.distillSplitPage({
            materialId: snapshot.material.id,
            pageId: page.id,
            left: { dataUrl: left.dataUrl, width: left.width, height: left.height },
            right: { dataUrl: right.dataUrl, width: right.width, height: right.height }
          })
          const fresh = await window.api.getMaterialSnapshot(snapshot.material.id)
          applySnapshotData(fresh, { pageId: result.leftPageId, selectQuestionId: null })
          setMergeReportText('')
          onToast(
            `已把第 ${pageNumber} 页拆成左右两页（新第 ${fresh.pages.findIndex((p) => p.id === result.leftPageId) + 1}、${
              fresh.pages.findIndex((p) => p.id === result.rightPageId) + 1
            } 页）${result.deletedQuestions > 0 ? `；已删除原页 ${result.deletedQuestions} 道题` : ''}`
          )
        } catch (error) {
          notifyError('拆页失败', error)
        } finally {
          setBusy(false)
        }
      }
    })
  }

  const handleExtractKnowledge = async (): Promise<void> => {
    if (!snapshot || aiTaskRef.current || busy || currentPageId == null) return
    if (!ensureConfigured()) return
    const pageIndex = snapshot.pages.findIndex((item) => item.id === currentPageId)
    if (pageIndex === -1) return
    const page = snapshot.pages[pageIndex]
    setBusy(true)
    try {
      const img = await loadImage(page.imageUrl)
      const result = await window.api.distillExtractKnowledge({
        materialId: snapshot.material.id,
        pageId: page.id,
        imageDataUrl: imageToJpegDataUrl(img, 1600)
      })
      setKnowledgeEdit({
        pageId: page.id,
        pageNumber: pageIndex + 1,
        title: result.title,
        summary: result.summary,
        cards: result.cards.map((card) => ({ ...card })),
        confidence: result.confidence,
        error: ''
      })
    } catch (error) {
      notifyError('知识页提炼失败', error)
    } finally {
      setBusy(false)
    }
  }

  const handleSaveKnowledgeExtract = async (): Promise<void> => {
    if (!knowledgeEdit) return
    const title = knowledgeEdit.title.trim()
    const summary = knowledgeEdit.summary.trim()
    const cards: Array<{ title: string; content: string }> = []
    for (const card of knowledgeEdit.cards) {
      const cardTitle = card.title.trim()
      const content = card.content.trim()
      if (!cardTitle && !content) continue
      if (!cardTitle || !content) {
        setKnowledgeEdit({ ...knowledgeEdit, error: '知识卡需要同时填写标题和内容（或整张移除）' })
        return
      }
      cards.push({ title: cardTitle, content })
    }
    const toSave = [...(summary ? [{ title: title || '知识页摘要', content: summary }] : []), ...cards]
    if (toSave.length === 0) {
      setKnowledgeEdit({ ...knowledgeEdit, error: '请至少填写摘要或一张知识卡再保存' })
      return
    }
    try {
      setBusy(true)
      for (const item of toSave) {
        await window.api.createKnowledgeCard({
          title: item.title,
          content: item.content,
          nodeId: null,
          sourceQuestionId: null,
          isMarked: false
        })
      }
      setKnowledgeEdit(null)
      onToast(`已保存 ${toSave.length} 张知识卡到知识库（未归类，可到知识库归入知识树）`)
    } catch (error) {
      setKnowledgeEdit((prev) => (prev ? { ...prev, error: errorMessage(error) } : prev))
    } finally {
      setBusy(false)
    }
  }

  const handleConfirmOk = async (): Promise<void> => {
    const action = confirmState?.onConfirm
    setConfirmState(null)
    if (action) await action()
  }

  // 给文件夹选择输入框设置 webkitdirectory（React 不支持该非标准属性）
  useEffect(() => {
    dirInputRef.current?.setAttribute('webkitdirectory', '')
  }, [])

  // ===== 渲染数据 =====

  const page = snapshot?.pages.find((item) => item.id === currentPageId) ?? null
  const pageIndex = snapshot && page ? snapshot.pages.findIndex((item) => item.id === page.id) : -1
  const selectedQuestion = snapshot?.questions.find((q) => q.id === selectedQuestionId) ?? null
  const visibleQuestions = snapshot ? snapshot.questions.filter(matchesQuestionFilters) : []
  const pendingVisibleCount = visibleQuestions.filter((q) => !q.distillResult || q.distillStatus !== 'done').length
  const doneCount = snapshot ? snapshot.questions.filter((q) => q.distillResult && q.distillStatus === 'done').length : 0
  const pageQuestions = snapshot && page ? snapshot.questions.filter((q) => q.segments.some((seg) => seg.pageId === page.id)) : []
  const mergeInfo = mergeCandidates(selectedQuestion)
  const taskActive = Boolean(aiTask)
  const anyBusy = busy || taskActive

  const renderPageItem = (item: MaterialPage, index: number): React.JSX.Element => {
    const count = snapshot ? snapshot.questions.filter((q) => q.segments.some((seg) => seg.pageId === item.id)).length : 0
    const isActive = item.id === currentPageId
    let statusText = '待切题'
    let statusClass = ''
    if (aiTask?.kind === 'segment' && aiTask.currentId === item.id) {
      statusText = 'AI 切题中…'
      statusClass = 'processing'
    } else if (item.lastError) {
      statusText = `失败：${item.lastError}`
      statusClass = 'error'
    } else if (count > 0) {
      statusText = `已切题 ${count} 题`
      statusClass = 'done'
    } else if (item.processedAt) {
      statusText = item.pageType === 'knowledge' ? '知识页 · 未切题' : '未识别到题目'
      statusClass = 'done'
    }
    return (
      <div
        key={item.id}
        className={`distill-page-item ${isActive ? 'active' : ''}`}
        data-page-id={item.id}
        onClick={() => handleSelectPage(item.id)}
      >
        <img className="distill-page-thumb" src={item.imageUrl} alt={`第 ${index + 1} 页`} loading="lazy" draggable={false} />
        <div className="distill-page-info">
          <div className="distill-page-no">第 {index + 1} 页</div>
          <div className={`distill-page-status ${statusClass}`} title={statusText}>
            {statusText}
          </div>
        </div>
        <button
          type="button"
          className="distill-page-del"
          title="删除此页"
          disabled={anyBusy}
          onClick={(event) => {
            event.stopPropagation()
            handleDeletePage(item.id)
          }}
        >
          ×
        </button>
      </div>
    )
  }

  const renderBoxes = (): React.JSX.Element | null => {
    if (!snapshot || !page) return null
    return (
      <>
        {pageQuestions.map((q) =>
          q.segments
            .map((seg, segIndex) => ({ seg, segIndex }))
            .filter(({ seg }) => seg.pageId === page.id)
            .map(({ seg, segIndex }) => {
              const isPreview =
                boxPreview != null && boxPreview.questionId === q.id && boxPreview.segmentIndex === segIndex
              const [x0, y0, x1, y1] = isPreview && boxPreview ? boxPreview.bbox : seg.bbox
              const crossPage = new Set(q.segments.map((s) => s.pageId)).size > 1
              const firstPageId = q.segments[0]?.pageId
              const isSelected = q.id === selectedQuestionId
              const editable = isSelected && !drawMode && !anyBusy
              const label =
                crossPage && q.segments.length > 0
                  ? page.id === firstPageId
                    ? `#${q.id} · 跨页`
                    : `#${q.id} · 续`
                  : `#${q.id}`
              return (
                <div
                  key={`${q.id}-${seg.pageId}-${segIndex}`}
                  className={`distill-q-box ${isSelected ? 'selected' : ''} ${crossPage ? 'merged' : ''} ${editable ? 'editable' : ''}`}
                  style={{
                    left: `${x0 * 100}%`,
                    top: `${y0 * 100}%`,
                    width: `${(x1 - x0) * 100}%`,
                    height: `${(y1 - y0) * 100}%`
                  }}
                  data-q-id={q.id}
                  data-seg-index={segIndex}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (!drawMode) handleSelectQuestion(q.id)
                  }}
                  title={editable ? '拖动框移动整题；拖动四角/边上的手柄调整大小' : '点击选中这道题'}
                >
                  <span className="distill-q-box-label">{label}</span>
                  {editable
                    ? BOX_HANDLES.map((handle) => (
                        <span
                          key={handle}
                          className={`distill-box-handle handle-${handle}`}
                          data-handle={handle}
                          title="拖动调整题目框"
                        />
                      ))
                    : null}
                </div>
              )
            })
        )}
        {drawPreview ? (
          <div
            className="distill-draw-rect"
            style={{
              left: `${drawPreview.left}px`,
              top: `${drawPreview.top}px`,
              width: `${drawPreview.width}px`,
              height: `${drawPreview.height}px`
            }}
          />
        ) : null}
      </>
    )
  }

  const renderQuestionCard = (q: DistillQuestion): React.JSX.Element => {
    const selected = q.id === selectedQuestionId
    const pageIndices = [...new Set(q.segments.map((seg) => seg.pageId))]
      .map((id) => snapshot?.pages.findIndex((item) => item.id === id) ?? -1)
      .filter((index) => index >= 0)
      .sort((a, b) => a - b)
    const pageText = pageIndices.map((index) => `第 ${index + 1} 页`).join(' + ')
    const processed = Boolean(q.distillResult)
    const processing = aiTask?.kind === 'analyze' && aiTask.currentId === q.id
    let badge
    if (processing) badge = <span className="distill-badge blue">蒸馏中…</span>
    else if (q.distillStatus === 'error') badge = <span className="distill-badge red">失败</span>
    else if (processed && q.distillStatus === 'done') badge = <span className="distill-badge green">已蒸馏</span>
    else badge = <span className="distill-badge gray">待蒸馏</span>

    return (
      <article key={q.id} className={`distill-q-card ${selected ? 'selected' : ''}`} data-q-id={q.id}>
        <div className="distill-q-card-head" data-action="select-question" onClick={() => handleSelectQuestion(q.id)}>
          <img className="distill-q-thumb" src={q.imageUrl} alt={`题 #${q.id}`} loading="lazy" draggable={false} />
          <div className="distill-q-card-info">
            <div className="distill-q-card-title">
              <span>题 #{q.id}</span>
              {badge}
              {processed && q.distillStatus === 'done' ? (
                <span className={`distill-badge ${q.distillReviewed ? 'review-done' : 'review-todo'}`}>
                  {q.distillReviewed ? '已核对' : '待核对'}
                </span>
              ) : null}
              {pageIndices.length > 1 ? <span className="distill-badge amber">跨页</span> : null}
            </div>
            <div className="distill-q-card-sub">
              {pageText}
              {q.knowledgePoint ? ` · ${q.knowledgePoint}` : q.subject ? ` · ${q.subject}` : ' · 未分类'}
            </div>
          </div>
        </div>
        {selected ? (
          <div className="distill-q-card-body">
            <img className="distill-q-preview" src={q.imageUrl} alt={`题 #${q.id} 的裁剪图`} draggable={false} />
            <div>
              <div className="distill-section-title">分类（可手动修改，AI 运行后会更新）</div>
              <ClassificationEditor
                question={q}
                disabled={anyBusy}
                onCommit={(patch) => void handleUpdateClassification(q.id, patch)}
              />
            </div>
            <div>
              <div className="distill-section-title">AI 做题与思路</div>
              {q.distillStatus === 'error' && q.distillError ? (
                <div className="distill-q-error">AI 处理失败：{q.distillError}</div>
              ) : null}
              {q.distillResult ? (
                <AiResultView
                  question={q}
                  disabled={anyBusy}
                  onSaveCards={() => void handleSaveCardsToKnowledgeBase(q)}
                />
              ) : q.distillStatus === 'error' ? null : (
                <div className="distill-ai-meta">
                  尚未运行 AI 做题+分类。点击下方按钮，让 AI 自己做一遍并整理思路。
                </div>
              )}
            </div>
            <div className="distill-q-actions">
              <button
                type="button"
                className="btn btn-primary btn-small"
                data-action="analyze-selected"
                disabled={anyBusy}
                onClick={() => handleAnalyzeSelected()}
              >
                {q.distillResult ? '重新 AI 做题+分类' : 'AI 做题+分类'}
              </button>
              {q.distillResult ? (
                <>
                  <button
                    type="button"
                    className="btn btn-small"
                    data-action="edit-ai-result"
                    disabled={anyBusy}
                    title="人工修改答案、思路、步骤、易错点与知识卡；保存后自动标记为已核对"
                    onClick={(event) => {
                      event.stopPropagation()
                      openAiEdit(q)
                    }}
                  >
                    编辑 AI 结果
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    data-action="toggle-reviewed"
                    disabled={anyBusy}
                    title={q.distillReviewed ? '改回待核对状态' : '确认已人工核对本题 AI 结果'}
                    onClick={(event) => {
                      event.stopPropagation()
                      void handleToggleReviewed(q)
                    }}
                  >
                    {q.distillReviewed ? '改回待核对' : '标记已核对'}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="btn btn-small"
                data-action="append-segment"
                disabled={anyBusy}
                title="在当前页再框选一个区域（如页外的图/图注）加入这道题；会重新拼接真实题图并清空 AI 结果"
                onClick={(event) => {
                  event.stopPropagation()
                  startAppendSegment(q.id)
                }}
              >
                ＋ 补充选区
              </button>
              <button
                type="button"
                className="btn btn-small"
                data-action="open-in-workbench"
                disabled={anyBusy}
                title="在做题工作台打开这道题（可逐选项判断、记错因、与 AI 引导对话）"
                onClick={(event) => {
                  event.stopPropagation()
                  void onOpenQuestion(q.id)
                }}
              >
                在工作台打开
              </button>
              {q.segments.length > 1 ? (
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="split-question"
                  disabled={anyBusy}
                  title="按来源片段把这道跨页合并题拆回多道独立题（真实重新裁剪；拆分后清空 AI 结果）"
                  onClick={(event) => {
                    event.stopPropagation()
                    handleSplitQuestion(q)
                  }}
                >
                  拆分为 {q.segments.length} 道题
                </button>
              ) : null}
              <div className="distill-spacer" />
              <button
                type="button"
                className="link-btn link-danger"
                data-action="delete-question"
                disabled={anyBusy}
                onClick={(event) => {
                  event.stopPropagation()
                  handleDeleteQuestion(q.id)
                }}
              >
                删除题目
              </button>
            </div>
            <div>
              <div className="distill-section-title">跨页合并（自动未合并时可手动）</div>
              {!mergeInfo.page ? (
                <div className="distill-ai-meta">当前题目已经到达最后一页，无法再向后合并。</div>
              ) : mergeInfo.candidates.length === 0 ? (
                <div className="distill-ai-meta">
                  下一页（第 {snapshot ? snapshot.pages.findIndex((item) => item.id === mergeInfo.page?.id) + 1 : ''}{' '}
                  页）还没有题目框，无法合并。请先切下一页或在下一页画框。
                </div>
              ) : (
                <>
                  <div className="distill-merge-row">
                    <select
                      data-merge-select
                      data-q-id={q.id}
                      aria-label="选择下一页要合并的题目"
                      value={
                        mergeInfo.candidates.some((item) => String(item.q.id) === mergeTarget)
                          ? mergeTarget
                          : String(mergeInfo.candidates[0].q.id)
                      }
                      disabled={anyBusy}
                      onChange={(event) => setMergeTarget(event.target.value)}
                    >
                      {mergeInfo.candidates.map((item) => (
                        <option key={item.q.id} value={item.q.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-small"
                      data-action="merge"
                      disabled={anyBusy}
                      onClick={() => void handleMerge()}
                    >
                      合并为跨页题
                    </button>
                  </div>
                  <div className="distill-ai-meta">
                    把本题与下一页选中的题合并成一道题：用两张原图的真实像素上下拼接，保留来源页码；合并后 AI 结果会清空，需要重新做题。
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}
      </article>
    )
  }

  if (loading) {
    return <div className="distill-loading">正在加载蒸馏台…</div>
  }

  return (
    <div
      className="distill-workspace"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        void handleUploadFiles(event.dataTransfer.files)
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        className="distill-file-input"
        multiple
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(event) => {
          const files = event.currentTarget.files
          if (files && files.length > 0) void handleUploadFiles(files)
          event.currentTarget.value = ''
        }}
      />
      <input
        ref={dirInputRef}
        type="file"
        className="distill-dir-input"
        multiple
        hidden
        onChange={(event) => {
          const files = event.currentTarget.files
          if (files && files.length > 0) void handleUploadFiles(files)
          event.currentTarget.value = ''
        }}
      />

      <div className="distill-bar">
        <span className="distill-bar-label">资料</span>
        <select
          className="distill-material-select"
          aria-label="切换资料"
          value={snapshot?.material.id ?? ''}
          disabled={anyBusy}
          onChange={(event) => void handleSelectMaterial(Number(event.target.value))}
        >
          {materials.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}（{item.pageCount} 页）
            </option>
          ))}
        </select>
        <input
          className="distill-material-name"
          aria-label="资料名称"
          title="资料名称（例如：化学必修一练习册）"
          value={nameInput}
          disabled={anyBusy}
          placeholder="资料名称"
          onChange={(event) => setNameInput(event.target.value)}
          onBlur={() => void saveMaterialName()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <input
          className="distill-material-subject"
          aria-label="资料学科"
          value={subjectInput}
          disabled={anyBusy}
          placeholder="学科（如化学）"
          onChange={(event) => setSubjectInput(event.target.value)}
          onBlur={() => void saveMaterialSubject()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <button type="button" className="btn btn-small" disabled={anyBusy} onClick={() => void handleNewMaterial()}>
          ＋ 新资料
        </button>
        <button type="button" className="btn btn-small" disabled={anyBusy} onClick={handleDeleteMaterial}>
          删除资料
        </button>
        <div className="distill-spacer" />
        {aiTask ? (
          <button type="button" className="btn btn-small btn-danger" data-action="stop-ai" onClick={handleStopAi} disabled={stopRequested}>
            {stopRequested ? '正在停止…' : '停止'}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-small btn-primary"
          data-action="export"
          disabled={anyBusy || !snapshot || snapshot.questions.length === 0}
          onClick={() => void handleExport()}
        >
          导出思路文件
        </button>
        <button
          type="button"
          className="btn btn-small"
          data-action="export-state"
          disabled={anyBusy || !snapshot || snapshot.questions.length === 0}
          title="按当前资料的学科汇总全部资料/题目/AI 结果/知识卡，生成学科状态文件（Markdown + JSON，供 AI 或复习使用）"
          onClick={() => void handleExportState()}
        >
          导出学科状态
        </button>
      </div>

      {appErrorBanner()}

      <div className="distill-grid">
        <aside className="pane distill-pages-pane">
          <div className="pane-header">
            <div className="pane-title-group">
              <span className="pane-title">整页</span>
            </div>
            <span className="pane-tip">{snapshot?.pages.length ?? 0} 页</span>
          </div>
          <div className="distill-page-actions">
            <button
              type="button"
              className="btn btn-primary btn-small"
              data-action="open-upload"
              disabled={anyBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              ＋ 上传整页照片
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-action="open-dir"
              disabled={anyBusy}
              onClick={() => dirInputRef.current?.click()}
            >
              导入文件夹
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-action="segment-all"
              disabled={anyBusy || !snapshot || snapshot.pages.length === 0}
              title="依次识别所有还没有题目、也还没有处理过的页面，然后自动判断并合并跨页续题"
              onClick={handleSegmentAll}
            >
              AI 连续切题 + 自动合并
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-action="auto-merge"
              disabled={anyBusy || !snapshot || snapshot.pages.length < 2 || snapshot.questions.length === 0}
              title="对已有切题结果逐对检查相邻两页：上一页最后一题与下一页第一题是否为同一道续题，AI 高置信度时自动合并"
              onClick={handleAutoMerge}
            >
              自动合并跨页题
            </button>
            <button
              type="button"
              className="btn btn-small"
              data-action="split-page"
              disabled={anyBusy || !snapshot || snapshot.pages.length === 0}
              title="把当前页当作双页摊开的照片，按图片中线拆成左右两页（左页占原位置、右页紧随其后）；本页已有题目会被删除"
              onClick={handleSplitPage}
            >
              左右拆成两页
            </button>
            <label
              className="distill-auto-upload"
              title="勾选后：上传完照片会自动逐页 AI 切题，并自动判断合并跨页续题；取消勾选则只导入照片"
            >
              <input
                type="checkbox"
                checked={autoProcessOnUpload}
                disabled={anyBusy}
                onChange={(event) => setAutoProcessOnUpload(event.target.checked)}
              />
              <span>上传后自动切题并合并</span>
            </label>
          </div>
          {uploadProgress ? (
            <div className="distill-progress distill-upload-progress">
              正在导入 {uploadProgress.done + 1}/{uploadProgress.total}：{uploadProgress.label || ''}
            </div>
          ) : null}
          {mergeReportText ? (
            <div className="distill-merge-report" data-merge-report>
              {mergeReportText}
            </div>
          ) : null}
          <div className="distill-pages-list">
            {snapshot?.pages.length ? (
              snapshot.pages.map((item, index) => renderPageItem(item, index))
            ) : (
              <div className="distill-pages-empty">
                还没有页面。
                <br />
                点上方按钮上传整页照片，或直接把图片拖进来。
              </div>
            )}
          </div>
          <div className="distill-pages-tip">支持 JPG / PNG / WebP；整页拍照效果最好</div>
        </aside>

        <section className="distill-stage-pane">
          {!page ? (
            <div className="distill-stage-empty">
              <div className="distill-empty-icon">📄</div>
              <h2>先上传整页照片</h2>
              <p>点左侧「上传整页照片」一次选择多张，或「导入文件夹」选一整本；也可以把图片直接拖进窗口。</p>
              <p>
                上传后点「AI 自动切题本页」，程序会把题目区域框出来，并生成真实裁剪的题图；你可以随时手动画框、跨页合并、删除。
              </p>
              <button
                type="button"
                className="btn btn-primary"
                disabled={anyBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                ＋ 上传整页照片
              </button>
            </div>
          ) : (
            <>
              <div className="distill-stage-toolbar">
                <button type="button" className="btn btn-small" disabled={anyBusy || pageIndex <= 0} onClick={() => goRelativePage(-1)}>
                  ‹ 上一页
                </button>
                <span className="distill-stage-page-title">
                  第 {pageIndex + 1} / {snapshot?.pages.length ?? 0} 页
                </span>
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={anyBusy || pageIndex >= (snapshot?.pages.length ?? 0) - 1}
                  onClick={() => goRelativePage(1)}
                >
                  下一页 ›
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="move-page-up"
                  disabled={anyBusy || pageIndex <= 0}
                  title="与上一页交换顺序；页面涉及跨页合并题时不可移动（需先拆分或删除合并题）"
                  onClick={() => void handleMovePage(-1)}
                >
                  ↑ 上移
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="move-page-down"
                  disabled={anyBusy || pageIndex >= (snapshot?.pages.length ?? 0) - 1}
                  title="与下一页交换顺序；页面涉及跨页合并题时不可移动（需先拆分或删除合并题）"
                  onClick={() => void handleMovePage(1)}
                >
                  ↓ 下移
                </button>
                <div className="distill-spacer" />
                <button
                  type="button"
                  className={`btn btn-small ${drawMode ? 'btn-primary' : ''}`}
                  data-action="toggle-draw"
                  disabled={anyBusy}
                  onClick={() => {
                    if (anyBusy) return
                    setDrawMode((value) => !value)
                    setAppendTargetId(null)
                    setBoxPreview(null)
                    boxEditRef.current = null
                    setDrawPreview(null)
                    drawSessionRef.current = null
                  }}
                >
                  ✎ {drawMode ? '退出画框' : '画框加题'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  data-action="segment-page"
                  disabled={anyBusy}
                  onClick={handleSegmentPage}
                  title="识别本页题目并真实裁剪；完成后会自动检查相邻页续题并合并"
                >
                  AI 自动切题本页
                </button>
                {page.pageType === 'knowledge' || (page.processedAt && pageQuestions.length === 0) ? (
                  <button
                    type="button"
                    className="btn btn-small"
                    data-action="extract-knowledge"
                    disabled={anyBusy}
                    title="让 AI 把本页知识讲解/笔记提炼成知识卡草稿（可编辑后保存到知识库）"
                    onClick={() => void handleExtractKnowledge()}
                  >
                    提炼知识页
                  </button>
                ) : null}
              </div>
              {drawMode ? (
                <div className="distill-banner info">
                  {appendTargetId != null
                    ? `补充选区模式：为题目 #${appendTargetId} 框选额外区域（如页外的图、图注；也可先点左侧其他页面再框选）。框选后加入该题、重新拼接题图并清空 AI 结果。按 Esc 或再点一次退出。`
                    : '画框模式：在页面上按住鼠标拖拽，框出题目区域（尽量包含题干、选项和题图）。按 Esc 或再点一次「退出画框」退出。'}
                </div>
              ) : page.lastError ? (
                <div className="distill-banner error">{page.lastError}</div>
              ) : page.processedAt && pageQuestions.length === 0 ? (
                <div className="distill-banner info">
                  本页未识别到题目（识别为：{pageTypeLabel(page.pageType)}）。
                  {page.note ? `说明：${page.note}` : '如果是题目页，可以「画框加题」手动补框，或重新识别。'}
                </div>
              ) : page.note ? (
                <div className="distill-banner warn">提示：{page.note}</div>
              ) : null}
              <div className="distill-stage-scroll">
                <div
                  className={`distill-page-wrap ${drawMode ? 'draw-mode' : ''} ${selectedQuestionId != null ? 'has-selection' : ''}`}
                  onPointerDown={handleWrapPointerDown}
                  onPointerMove={handleWrapPointerMove}
                  onPointerUp={handleWrapPointerUp}
                  onPointerCancel={handleWrapPointerUp}
                >
                  <img
                    className="distill-page-img"
                    src={page.imageUrl}
                    alt={`第 ${pageIndex + 1} 页整页图片`}
                    draggable={false}
                  />
                  <div className="distill-boxes-layer">{renderBoxes()}</div>
                </div>
              </div>
              <div className="distill-stage-tip">
                <span>点击蓝色/橙色框选中题目；右侧可修改分类、手动跨页合并、运行 AI 做题。</span>
                <span>{pageQuestions.length} 个题目框</span>
              </div>
            </>
          )}
        </section>

        <aside className="pane distill-questions-pane">
          <div className="pane-header">
            <div className="pane-title-group">
              <span className="pane-title">题目与蒸馏</span>
            </div>
            <span className="pane-tip">
              显示 {visibleQuestions.length} / {snapshot?.questions.length ?? 0} 题 · 已蒸馏 {doneCount}
            </span>
          </div>
          <div className="distill-batch-bar">
            <div className="distill-batch-info">
              自动切题与合并后，逐题检查、AI 做题并核对；分类可改。
            </div>
            <div className="distill-q-filters">
              <input
                type="text"
                className="distill-filter-input"
                data-distill-filter="search"
                value={questionSearch}
                onChange={(event) => setQuestionSearch(event.target.value)}
                placeholder="搜索题号/考点/答案/页"
                aria-label="搜索蒸馏题目"
              />
              <select
                className="distill-filter-select"
                data-distill-filter="status"
                value={questionFilter}
                onChange={(event) =>
                  setQuestionFilter(event.target.value as QuestionFilter)
                }
                aria-label="按状态筛选蒸馏题目"
              >
                <option value="all">全部题目</option>
                <option value="pending">待蒸馏</option>
                <option value="done">已蒸馏</option>
                <option value="error">失败</option>
                <option value="cross">跨页题</option>
                <option value="review">待核对</option>
                <option value="reviewed">已核对</option>
              </select>
              <button
                type="button"
                className={`btn btn-small ${groupByKnowledge ? 'btn-primary' : ''}`}
                data-action="toggle-group"
                title="按知识点/考点分组显示当前筛选出的题目"
                onClick={() => setGroupByKnowledge((value) => !value)}
              >
                {groupByKnowledge ? '取消分组' : '按考点分组'}
              </button>
              {questionFilter !== 'all' || questionSearch.trim() ? (
                <button
                  type="button"
                  className="link-btn"
                  data-action="clear-question-filters"
                  onClick={() => {
                    setQuestionFilter('all')
                    setQuestionSearch('')
                  }}
                >
                  清除筛选
                </button>
              ) : null}
            </div>
            <div className="distill-batch-row">
              <button
                type="button"
                className="btn btn-primary btn-small"
                data-action="analyze-all"
                disabled={anyBusy || pendingVisibleCount === 0}
                onClick={handleAnalyzeAll}
              >
                AI 做题+分类（{pendingVisibleCount} 道待处理）
              </button>
              {aiTask ? (
                <button
                  type="button"
                  className="btn btn-small btn-danger"
                  data-action="stop-ai"
                  onClick={handleStopAi}
                  disabled={stopRequested}
                >
                  {stopRequested ? '正在停止…' : '停止'}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-small"
                data-action="save-all-cards"
                disabled={
                  anyBusy ||
                  !snapshot?.questions.some((q) => (q.distillResult?.knowledgeCards ?? []).length > 0)
                }
                title="把本资料所有已蒸馏题的 AI 知识卡保存到知识库（按来源题和标题内容去重）"
                onClick={() => void handleSaveAllCardsToKnowledgeBase()}
              >
                AI 知识卡全部保存
              </button>
            </div>
            {aiTask ? (
              <div className="distill-progress" data-ai-progress>
                {aiTask.label}（{aiTask.done}/{aiTask.total}）
                {stopRequested ? ' · 正在停止，等待当前请求结束…' : ''}
              </div>
            ) : null}
          </div>
          <div className="distill-q-list">
            {snapshot?.questions.length && visibleQuestions.length === 0 ? (
              <div className="distill-q-empty">
                没有符合当前筛选的题目。
                <br />
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setQuestionFilter('all')
                    setQuestionSearch('')
                  }}
                >
                  清除筛选
                </button>
              </div>
            ) : snapshot?.questions.length ? (
              groupByKnowledge ? (
                (() => {
                  const groups = new Map<string, DistillQuestion[]>()
                  for (const q of visibleQuestions) {
                    const key = q.knowledgePoint.trim() || '未分类'
                    const list = groups.get(key) ?? []
                    list.push(q)
                    groups.set(key, list)
                  }
                  return [...groups.entries()].map(([knowledgePoint, groupQuestions]) => (
                    <div key={knowledgePoint} className="distill-q-group" data-knowledge-group={knowledgePoint}>
                      <div className="distill-q-group-title">
                        <span>{knowledgePoint}</span>
                        <span>{groupQuestions.length} 题</span>
                      </div>
                      {groupQuestions.map((q) => renderQuestionCard(q))}
                    </div>
                  ))
                })()
              ) : (
                visibleQuestions.map((q) => renderQuestionCard(q))
              )
            ) : (
              <div className="distill-q-empty">
                还没有题目。
                <br />
                上传页面后点「AI 自动切题本页」，
                <br />
                或点「画框加题」手动拉框。
              </div>
            )}
          </div>
        </aside>
      </div>

      {confirmState ? (
        <div className="modal-backdrop distill-confirm-backdrop">
          <div className="modal distill-confirm-modal" role="dialog" aria-modal="true" aria-label="确认操作">
            <h2>请确认</h2>
            <div className="distill-confirm-text">{confirmState.message}</div>
            <div className="modal-footer">
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setConfirmState(null)}>
                取消
              </button>
              <button type="button" className="btn btn-danger" data-action="confirm-ok" onClick={() => void handleConfirmOk()}>
                确认
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {exportResult ? (
        <div className="modal-backdrop distill-confirm-backdrop">
          <div className="modal distill-export-modal" role="dialog" aria-modal="true" aria-label="导出结果">
            <div className="modal-header">
              <h2>思路文件已导出</h2>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setExportResult(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <p className="modal-hint">
                {exportResult.count} 道题已整理为 Markdown + JSON；题目图片是真实原图裁剪，已一并复制到导出文件夹。
              </p>
              <div className="distill-export-path">{exportResult.folder}</div>
              <ul className="distill-export-list">
                <li>思路过程.md —— 分类概览、每题题图、来源页码、答案、解题思路、步骤、易错点、知识卡</li>
                <li>思路过程.json —— 完整结构化数据（页面、题目坐标、分类、AI 结果）</li>
                <li>images/ —— 每道题的真实裁剪图片</li>
              </ul>
              {exportResult.unprocessed > 0 ? (
                <div className="distill-q-error distill-export-warning">
                  还有 {exportResult.unprocessed} 道题尚未成功运行 AI 做题+分类，它们在文件中已标注为「尚未运行」或「失败」。
                </div>
              ) : null}
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setExportResult(null)}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" data-action="open-folder" onClick={() => void handleOpenExport()}>
                打开导出文件夹
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {stateExport ? (
        <div className="modal-backdrop distill-confirm-backdrop">
          <div className="modal distill-export-modal" role="dialog" aria-modal="true" aria-label="学科状态文件">
            <div className="modal-header">
              <div>
                <h2>学科状态文件已导出</h2>
                <p className="modal-hint">
                  已按学科「{stateExport.subject}」汇总 {stateExport.materialCount} 份资料、{stateExport.questionCount} 道题（已蒸馏 {stateExport.doneCount}、已核对 {stateExport.reviewedCount}）、AI 知识卡 {stateExport.cardCount} 张。
                </p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setStateExport(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="distill-export-path">{stateExport.path}</div>
              <ul className="distill-export-list">
                <li>学科状态.md —— 知识地图（按考点聚合）、逐题记忆（分类、答案、思路、步骤、易错点、知识卡、核对状态）、AI 知识卡索引</li>
                <li>学科状态.json —— 完整结构化数据（资料/页面/题目/AI 结果/核对状态）</li>
              </ul>
              <p className="modal-hint" style={{ marginTop: 8 }}>
                可用于复习或作为 AI 的学科背景材料；AI 结果请以人工核对为准。
              </p>
            </div>
            <div className="modal-footer">
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setStateExport(null)}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" data-action="open-state-folder" onClick={() => void handleOpenStateFolder()}>
                打开导出文件夹
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {aiEdit ? (
        <div className="modal-backdrop distill-confirm-backdrop">
          <div className="modal distill-ai-edit-modal" role="dialog" aria-modal="true" aria-label="编辑 AI 结果">
            <div className="modal-header">
              <div>
                <h2>编辑 AI 结果 · 题 #{aiEdit.questionId}</h2>
                <p className="modal-hint">人工修正答案、思路、步骤、易错点与知识卡；保存后会标记为「已核对」，模型与置信度保留不变。</p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setAiEdit(null)} disabled={busy}>
                ×
              </button>
            </div>
            <div className="modal-body form-body">
              <label className="field">
                <span className="field-label">答案</span>
                <input
                  className="text-input"
                  data-ai-edit="answer"
                  value={aiEdit.answer}
                  onChange={(event) => setAiEdit({ ...aiEdit, answer: event.target.value })}
                  placeholder="例如：B / x = 2"
                />
              </label>
              <label className="field">
                <span className="field-label">解题思路（怎么想到的）</span>
                <textarea
                  className="text-area"
                  data-ai-edit="strategy"
                  rows={4}
                  value={aiEdit.strategy}
                  onChange={(event) => setAiEdit({ ...aiEdit, strategy: event.target.value })}
                />
              </label>
              <label className="field">
                <span className="field-label">解题步骤（每行一步）</span>
                <textarea
                  className="text-area"
                  data-ai-edit="steps"
                  rows={4}
                  value={aiEdit.stepsText}
                  onChange={(event) => setAiEdit({ ...aiEdit, stepsText: event.target.value })}
                />
              </label>
              <label className="field">
                <span className="field-label">易错点（每行一条）</span>
                <textarea
                  className="text-area"
                  data-ai-edit="pitfalls"
                  rows={3}
                  value={aiEdit.pitfallsText}
                  onChange={(event) => setAiEdit({ ...aiEdit, pitfallsText: event.target.value })}
                />
              </label>
              <div className="field">
                <span className="field-label">知识卡（Markdown）</span>
                {aiEdit.cards.map((card, index) => (
                  <div key={index} className="distill-ai-card-edit">
                    <div className="distill-ai-card-edit-head">
                      <span>知识卡 {index + 1}</span>
                      <button
                        type="button"
                        className="link-btn link-danger"
                        data-action="remove-ai-card"
                        onClick={() =>
                          setAiEdit({ ...aiEdit, cards: aiEdit.cards.filter((_, cardIndex) => cardIndex !== index) })
                        }
                      >
                        移除
                      </button>
                    </div>
                    <input
                      className="text-input"
                      data-ai-edit-card-title={index}
                      value={card.title}
                      placeholder="知识卡标题"
                      onChange={(event) =>
                        setAiEdit({
                          ...aiEdit,
                          cards: aiEdit.cards.map((item, cardIndex) =>
                            cardIndex === index ? { ...item, title: event.target.value } : item
                          )
                        })
                      }
                    />
                    <textarea
                      className="text-area"
                      data-ai-edit-card-content={index}
                      rows={3}
                      value={card.content}
                      placeholder="知识卡内容（Markdown）"
                      onChange={(event) =>
                        setAiEdit({
                          ...aiEdit,
                          cards: aiEdit.cards.map((item, cardIndex) =>
                            cardIndex === index ? { ...item, content: event.target.value } : item
                          )
                        })
                      }
                    />
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="add-ai-card"
                  onClick={() => setAiEdit({ ...aiEdit, cards: [...aiEdit.cards, { title: '', content: '' }] })}
                >
                  ＋ 添加知识卡
                </button>
              </div>
              {aiEdit.error ? <div className="distill-q-error">{aiEdit.error}</div> : null}
            </div>
            <div className="modal-footer">
              <span className="footer-tip">保存后自动标记为「已核对」</span>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setAiEdit(null)} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-action="save-ai-edit"
                disabled={busy}
                onClick={() => void handleSaveAiEdit()}
              >
                {busy ? '保存中…' : '保存并标记已核对'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {knowledgeEdit ? (
        <div className="modal-backdrop distill-confirm-backdrop">
          <div className="modal distill-ai-edit-modal distill-kb-extract-modal" role="dialog" aria-modal="true" aria-label="知识页提炼结果">
            <div className="modal-header">
              <div>
                <h2>知识页提炼 · 第 {knowledgeEdit.pageNumber} 页</h2>
                <p className="modal-hint">
                  AI 根据整页知识讲解照片提炼的草稿（置信度 {Math.round((knowledgeEdit.confidence ?? 0) * 100)}%）。请检查、修改后再保存；摘要会作为第一张知识卡保存，草稿不会自动入库。
                </p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setKnowledgeEdit(null)} disabled={busy}>
                ×
              </button>
            </div>
            <div className="modal-body form-body">
              <label className="field">
                <span className="field-label">本页主题</span>
                <input
                  className="text-input"
                  data-kb-extract="title"
                  value={knowledgeEdit.title}
                  onChange={(event) => setKnowledgeEdit({ ...knowledgeEdit, title: event.target.value })}
                />
              </label>
              <label className="field">
                <span className="field-label">本页摘要（非空时会作为第一张知识卡保存）</span>
                <textarea
                  className="text-area"
                  data-kb-extract="summary"
                  rows={3}
                  value={knowledgeEdit.summary}
                  onChange={(event) => setKnowledgeEdit({ ...knowledgeEdit, summary: event.target.value })}
                />
              </label>
              <div className="field">
                <span className="field-label">知识卡（Markdown / LaTeX）</span>
                {knowledgeEdit.cards.map((card, index) => (
                  <div key={index} className="distill-ai-card-edit">
                    <div className="distill-ai-card-edit-head">
                      <span>知识卡 {index + 1}</span>
                      <button
                        type="button"
                        className="link-btn link-danger"
                        onClick={() =>
                          setKnowledgeEdit({
                            ...knowledgeEdit,
                            cards: knowledgeEdit.cards.filter((_, cardIndex) => cardIndex !== index)
                          })
                        }
                      >
                        移除
                      </button>
                    </div>
                    <input
                      className="text-input"
                      data-kb-extract-card-title={index}
                      value={card.title}
                      placeholder="知识卡标题"
                      onChange={(event) =>
                        setKnowledgeEdit({
                          ...knowledgeEdit,
                          cards: knowledgeEdit.cards.map((item, cardIndex) =>
                            cardIndex === index ? { ...item, title: event.target.value } : item
                          )
                        })
                      }
                    />
                    <textarea
                      className="text-area"
                      data-kb-extract-card-content={index}
                      rows={4}
                      value={card.content}
                      placeholder="知识卡内容（Markdown）"
                      onChange={(event) =>
                        setKnowledgeEdit({
                          ...knowledgeEdit,
                          cards: knowledgeEdit.cards.map((item, cardIndex) =>
                            cardIndex === index ? { ...item, content: event.target.value } : item
                          )
                        })
                      }
                    />
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="add-kb-extract-card"
                  onClick={() =>
                    setKnowledgeEdit({ ...knowledgeEdit, cards: [...knowledgeEdit.cards, { title: '', content: '' }] })
                  }
                >
                  ＋ 添加知识卡
                </button>
              </div>
              {knowledgeEdit.error ? <div className="distill-q-error">{knowledgeEdit.error}</div> : null}
            </div>
            <div className="modal-footer">
              <span className="footer-tip">保存后进入知识库（未归类），可再到知识库归入知识树/标重点</span>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setKnowledgeEdit(null)} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-action="save-kb-extract"
                disabled={busy}
                onClick={() => void handleSaveKnowledgeExtract()}
              >
                {busy ? '保存中…' : '保存知识卡到知识库'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )

  function appErrorBanner(): React.JSX.Element | null {
    if (config?.configured !== false) return null
    return (
      <div className="distill-notice">
        尚未配置模型：AI 切题、AI 做题+分类暂不可用。
        <button type="button" className="link-btn" onClick={onOpenSettings}>
          去设置
        </button>
      </div>
    )
  }
}
