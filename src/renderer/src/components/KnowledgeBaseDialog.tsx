import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  KnowledgeCard,
  KnowledgeNode,
  KnowledgeSnapshot,
  QuestionSummary,
  StudyExportResult,
  Subject
} from '../../../shared/types'
import { errorMessage, formatTime } from '../lib/utils'
import Markdown from './Markdown'

interface Props {
  currentQuestionId: number | null
  onClose: () => void
  onOpenQuestion: (questionId: number) => Promise<void> | void
  onToast: (message: string) => void
}

interface CardForm {
  id?: number
  title: string
  content: string
  nodeId: number | null
  isMarked: boolean
}

interface DraftItem {
  title: string
  content: string
  nodeId: number | null
}

type RenameState = { type: 'subject' | 'node'; id: number; value: string } | null
type PendingDelete = { type: 'subject' | 'node'; id: number } | null

export default function KnowledgeBaseDialog({
  currentQuestionId,
  onClose,
  onOpenQuestion,
  onToast
}: Props): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<KnowledgeSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null)
  const [subjectInput, setSubjectInput] = useState('')
  const [showSubjectForm, setShowSubjectForm] = useState(false)
  const [nodeForm, setNodeForm] = useState<{ parentId: number | null; title: string } | null>(null)
  const [renameState, setRenameState] = useState<RenameState>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null)
  const [confirmCardId, setConfirmCardId] = useState<number | null>(null)
  const [cardForm, setCardForm] = useState<CardForm | null>(null)
  const [reviewFilter, setReviewFilter] = useState<'all' | 'due' | 'week' | 'marked'>('all')
  const [exportInfo, setExportInfo] = useState<StudyExportResult | null>(null)
  const [exporting, setExporting] = useState(false)
  const [reviewPlanOpen, setReviewPlanOpen] = useState(false)
  const [draftOpen, setDraftOpen] = useState(false)
  const [drafts, setDrafts] = useState<DraftItem[]>([])
  const [generating, setGenerating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')

  const reload = useCallback(async (): Promise<void> => {
    const data = await window.api.getKnowledgeSnapshot()
    setSnapshot(data)
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const data = await window.api.getKnowledgeSnapshot()
        if (cancelled) return
        setSnapshot(data)
      } catch (err) {
        if (!cancelled) setError(errorMessage(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (cardForm || draftOpen) return
      onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [cardForm, draftOpen, onClose])

  const subjects: Subject[] = snapshot?.subjects ?? []
  const nodes: KnowledgeNode[] = snapshot?.nodes ?? []
  const cards: KnowledgeCard[] = snapshot?.cards ?? []
  const questions: QuestionSummary[] = snapshot?.questions ?? []

  const nodeMap = useMemo(() => {
    const map = new Map<number, KnowledgeNode>()
    for (const node of nodes) map.set(node.id, node)
    return map
  }, [nodes])

  const subjectMap = useMemo(() => {
    const map = new Map<number, Subject>()
    for (const subject of subjects) map.set(subject.id, subject)
    return map
  }, [subjects])

  const nodePath = useCallback(
    (nodeId: number | null): string => {
      if (nodeId == null) return ''
      const parts: string[] = []
      let current = nodeMap.get(nodeId)
      let guard = 0
      while (current && guard < 20) {
        parts.unshift(current.title)
        current = current.parentId != null ? nodeMap.get(current.parentId) : undefined
        guard += 1
      }
      return parts.join(' / ')
    },
    [nodeMap]
  )

  const nodeLabel = useCallback(
    (nodeId: number | null): string => {
      if (nodeId == null) return '未归类'
      const node = nodeMap.get(nodeId)
      if (!node) return '未归类'
      const subject = subjectMap.get(node.subjectId)
      return `${subject ? `${subject.name} · ` : ''}${nodePath(nodeId)}`
    },
    [nodeMap, subjectMap, nodePath]
  )

  const cardsForNode = useCallback(
    (nodeId: number): number => cards.filter((card) => card.nodeId === nodeId).length,
    [cards]
  )

  const nodesForSubject = useMemo(
    () => nodes.filter((node) => node.subjectId === selectedSubjectId),
    [nodes, selectedSubjectId]
  )

  const scopeCards = useMemo(() => {
    if (selectedNodeId != null) return cards.filter((card) => card.nodeId === selectedNodeId)
    if (selectedSubjectId != null) {
      const subjectNodeIds = new Set(nodes.filter((node) => node.subjectId === selectedSubjectId).map((node) => node.id))
      return cards.filter((card) => card.nodeId != null && subjectNodeIds.has(card.nodeId))
    }
    return cards
  }, [cards, nodes, selectedNodeId, selectedSubjectId])

  const dueCardCount = useMemo(() => {
    const nowMs = Date.now()
    return scopeCards.filter((card) => card.nextReviewAt == null || new Date(card.nextReviewAt).getTime() <= nowMs).length
  }, [scopeCards])

  const visibleCards = useMemo(() => {
    const nowMs = Date.now()
    const weekEnd = nowMs + 7 * 24 * 60 * 60 * 1000
    return scopeCards.filter((card) => {
      if (reviewFilter === 'marked') return card.isMarked
      if (reviewFilter === 'due') {
        return card.nextReviewAt == null || new Date(card.nextReviewAt).getTime() <= nowMs
      }
      if (reviewFilter === 'week') {
        return card.nextReviewAt == null || new Date(card.nextReviewAt).getTime() <= weekEnd
      }
      return true
    })
  }, [scopeCards, reviewFilter])

  const selectedSubject = selectedSubjectId != null ? subjectMap.get(selectedSubjectId) ?? null : null
  const selectedNode = selectedNodeId != null ? nodeMap.get(selectedNodeId) ?? null : null
  const linkedQuestions = useMemo(
    () => (selectedNodeId != null ? questions.filter((question) => question.nodeId === selectedNodeId) : []),
    [questions, selectedNodeId]
  )
  const markedCount = scopeCards.filter((card) => card.isMarked).length
  const reviewPlanGroups = useMemo(() => {
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const map = new Map<string, { key: string; label: string; sortKey: number; cards: KnowledgeCard[] }>()
    for (const card of cards) {
      let key: string
      let label: string
      let sortKey: number
      if (!card.nextReviewAt) {
        key = 'unscheduled'
        label = '未安排复习（新卡）'
        sortKey = Number.MAX_SAFE_INTEGER
      } else {
        const date = new Date(card.nextReviewAt)
        if (Number.isNaN(date.getTime())) continue
        const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
        key = String(dayStart)
        sortKey = dayStart
        const pad = (value: number): string => String(value).padStart(2, '0')
        label = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}${
          dayStart < todayStart ? '（已逾期）' : dayStart === todayStart ? '（今天）' : ''
        }`
      }
      const group = map.get(key) ?? { key, label, sortKey, cards: [] }
      group.cards.push(card)
      map.set(key, group)
    }
    return [...map.values()].sort((a, b) => a.sortKey - b.sortKey)
  }, [cards])
  const nodeSiblings = selectedNode
    ? nodesForSubject
        .filter((node) => node.parentId === selectedNode.parentId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    : []
  const nodeSiblingIndex = selectedNode ? nodeSiblings.findIndex((node) => node.id === selectedNode.id) : -1

  const selectSubject = (subjectId: number | null): void => {
    setSelectedSubjectId(subjectId)
    setSelectedNodeId(null)
    setError('')
    setPendingDelete(null)
    setRenameState(null)
    setNodeForm(null)
  }

  const selectNode = (node: KnowledgeNode): void => {
    setSelectedSubjectId(node.subjectId)
    setSelectedNodeId(node.id)
    setError('')
    setPendingDelete(null)
    setRenameState(null)
    setNodeForm(null)
  }

  const renderNodeTree = (parentId: number | null, depth: number): React.ReactNode => {
    const children = nodesForSubject
      .filter((node) => node.parentId === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    return children.map((node) => (
      <div key={node.id} className="kb-tree-item">
        <button
          type="button"
          className={`kb-node ${selectedNodeId === node.id ? 'active' : ''}`}
          style={{ paddingLeft: `${10 + depth * 14}px` }}
          data-node-id={node.id}
          onClick={() => selectNode(node)}
          title={nodePath(node.id)}
        >
          <span className="kb-node-title">{node.title}</span>
          <span className="kb-node-count">{cardsForNode(node.id)}</span>
        </button>
        {renderNodeTree(node.id, depth + 1)}
      </div>
    ))
  }

  const handleCreateSubject = async (): Promise<void> => {
    const name = subjectInput.trim()
    if (!name) {
      setError('请输入学科名称')
      return
    }
    setBusy(true)
    setError('')
    try {
      const subject = await window.api.createSubject(name)
      setSubjectInput('')
      setShowSubjectForm(false)
      await reload()
      selectSubject(subject.id)
      onToast(`已创建学科「${subject.name}」`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveRename = async (): Promise<void> => {
    if (!renameState) return
    const value = renameState.value.trim()
    if (!value) {
      setError('名称不能为空')
      return
    }
    setBusy(true)
    setError('')
    try {
      if (renameState.type === 'subject') await window.api.renameSubject(renameState.id, value)
      else await window.api.renameKnowledgeNode(renameState.id, value)
      setRenameState(null)
      await reload()
      onToast('名称已更新')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCreateNode = async (): Promise<void> => {
    if (!nodeForm || selectedSubjectId == null) return
    const title = nodeForm.title.trim()
    if (!title) {
      setError('节点名称不能为空')
      return
    }
    setBusy(true)
    setError('')
    try {
      const node = await window.api.createKnowledgeNode({
        subjectId: selectedSubjectId,
        parentId: nodeForm.parentId,
        title
      })
      setNodeForm(null)
      await reload()
      selectNode(node)
      onToast(`已添加节点「${node.title}」`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteConfirmed = async (): Promise<void> => {
    if (!pendingDelete) return
    setBusy(true)
    setError('')
    try {
      if (pendingDelete.type === 'subject') {
        await window.api.deleteSubject(pendingDelete.id)
        setPendingDelete(null)
        selectSubject(null)
        await reload()
        onToast('已删除学科（其中知识卡保留为未归类）')
      } else {
        await window.api.deleteKnowledgeNode(pendingDelete.id)
        setPendingDelete(null)
        setSelectedNodeId(null)
        await reload()
        onToast('已删除节点（子节点与关联关系一并解除，知识卡保留）')
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleMoveNode = async (direction: -1 | 1): Promise<void> => {
    if (!selectedNode || busy) return
    try {
      setBusy(true)
      setError('')
      await window.api.moveKnowledgeNode(selectedNode.id, direction)
      await reload()
      onToast(direction < 0 ? '节点已上移' : '节点已下移')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleExportStudy = async (): Promise<void> => {
    if (exporting) return
    try {
      setExporting(true)
      setError('')
      const result = await window.api.exportStudyMarkdown()
      setExportInfo(result)
      onToast(`已导出知识库与错题 Markdown（${result.cardCount} 张知识卡 / ${result.errorCount} 张错因卡）`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setExporting(false)
    }
  }

  const handleOpenStudyExport = async (): Promise<void> => {
    if (!exportInfo) return
    try {
      await window.api.distillOpenExport(exportInfo.folder)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleToggleMarked = async (card: KnowledgeCard): Promise<void> => {
    try {
      await window.api.updateKnowledgeCard(card.id, { isMarked: !card.isMarked })
      await reload()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleDeleteCard = async (card: KnowledgeCard): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await window.api.deleteKnowledgeCard(card.id)
      setConfirmCardId(null)
      await reload()
      onToast('已删除知识卡')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReview = async (card: KnowledgeCard, remembered: boolean): Promise<void> => {
    try {
      const updated = await window.api.reviewKnowledgeCard({ cardId: card.id, remembered })
      await reload()
      onToast(
        `已记录复习：${remembered ? '记住了' : '还没掌握'}，下次复习 ${updated.nextReviewAt ? formatTime(updated.nextReviewAt) : ''}`
      )
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleLinkCurrent = async (): Promise<void> => {
    if (currentQuestionId == null || selectedSubject == null || selectedNodeId == null) return
    setBusy(true)
    setError('')
    try {
      await window.api.setQuestionOrganization({
        questionId: currentQuestionId,
        subject: selectedSubject.name,
        nodeId: selectedNodeId
      })
      await reload()
      onToast(`已把题目 #${currentQuestionId} 归入「${nodePath(selectedNodeId)}」`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleUnlinkQuestion = async (questionId: number): Promise<void> => {
    try {
      await window.api.setQuestionOrganization({ questionId, subject: null, nodeId: null })
      await reload()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const handleGenerate = async (): Promise<void> => {
    if (currentQuestionId == null) {
      setError('请先打开一道题目，再生成知识卡')
      return
    }
    setGenerating(true)
    setError('')
    try {
      const result = await window.api.generateKnowledgeCards(currentQuestionId)
      setDrafts(result.cards.map((card) => ({ ...card, nodeId: selectedNodeId })))
      setDraftOpen(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setGenerating(false)
    }
  }

  const updateDraft = (index: number, patch: Partial<DraftItem>): void => {
    setDrafts((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const handleSaveDrafts = async (): Promise<void> => {
    if (currentQuestionId == null) return
    for (const draft of drafts) {
      if (!draft.title.trim() || !draft.content.trim()) {
        setFormError('每张知识卡都需要标题和内容')
        return
      }
    }
    setBusy(true)
    setFormError('')
    try {
      for (const draft of drafts) {
        await window.api.createKnowledgeCard({
          nodeId: draft.nodeId,
          title: draft.title.trim(),
          content: draft.content.trim(),
          sourceQuestionId: currentQuestionId,
          isMarked: false
        })
      }
      setDraftOpen(false)
      setDrafts([])
      await reload()
      onToast(`已保存 ${drafts.length} 张知识卡`)
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveCardForm = async (): Promise<void> => {
    if (!cardForm) return
    const title = cardForm.title.trim()
    const content = cardForm.content.trim()
    if (!title || !content) {
      setFormError('知识卡标题和内容都不能为空')
      return
    }
    setBusy(true)
    setFormError('')
    try {
      if (cardForm.id != null) {
        await window.api.updateKnowledgeCard(cardForm.id, {
          title,
          content,
          nodeId: cardForm.nodeId,
          isMarked: cardForm.isMarked
        })
      } else {
        await window.api.createKnowledgeCard({
          nodeId: cardForm.nodeId,
          title,
          content,
          sourceQuestionId: currentQuestionId,
          isMarked: cardForm.isMarked
        })
      }
      setCardForm(null)
      await reload()
      onToast('知识卡已保存')
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const renderNodeSelect = (
    value: number | null,
    onChange: (value: number | null) => void,
    label?: string
  ): React.JSX.Element => (
    <select
      className="text-input"
      value={value == null ? '' : String(value)}
      onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}
      aria-label={label ?? '所属知识节点'}
    >
      <option value="">未归类</option>
      {nodes.map((node) => (
        <option key={node.id} value={node.id}>
          {nodeLabel(node.id)}
        </option>
      ))}
    </select>
  )

  const currentLinked = linkedQuestions.some((question) => question.id === currentQuestionId)

  return (
    <div className="modal-backdrop">
      <div className="modal kb-modal" role="dialog" aria-modal="true" aria-label="知识库">
        <div className="modal-header">
          <div>
            <h2>知识库 · 知识树与知识卡</h2>
            <p className="modal-hint">按学科和考点管理知识卡；把题目归入节点；标记重点的内容会进入 AI 的引导上下文。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭知识库" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="kb-body">
          <aside className="kb-sidebar">
            <div className="kb-sidebar-head">
              <span className="kb-sidebar-title">学科与考点</span>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  setShowSubjectForm((value) => !value)
                  setError('')
                }}
              >
                添加学科
              </button>
            </div>
            {showSubjectForm ? (
              <div className="kb-inline-form">
                <input
                  className="filter-input"
                  value={subjectInput}
                  onChange={(event) => setSubjectInput(event.target.value)}
                  placeholder="例如：化学、物理、生物"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleCreateSubject()
                  }}
                />
                <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void handleCreateSubject()}>
                  添加
                </button>
              </div>
            ) : null}

            <button
              type="button"
              className={`kb-subject ${selectedSubjectId == null ? 'active' : ''}`}
              onClick={() => selectSubject(null)}
            >
              <span>全部知识卡</span>
              <span className="kb-node-count">{cards.length}</span>
            </button>

            {subjects.map((subject) => (
              <div key={subject.id} className="kb-subject-group">
                <div className="kb-subject-row">
                  <button
                    type="button"
                    className={`kb-subject ${selectedSubjectId === subject.id ? 'active' : ''}`}
                    onClick={() => selectSubject(subject.id)}
                    data-subject-id={subject.id}
                  >
                    <span>{subject.name}</span>
                    <span className="kb-node-count">
                      {nodes.filter((node) => node.subjectId === subject.id).length}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="kb-mini-btn"
                    title="在该学科下添加根节点"
                    onClick={() => {
                      selectSubject(subject.id)
                      setNodeForm({ parentId: null, title: '' })
                      setError('')
                    }}
                  >
                    ＋
                  </button>
                </div>
                {selectedSubjectId === subject.id ? (
                  <div className="kb-tree">{renderNodeTree(null, 0)}</div>
                ) : null}
              </div>
            ))}
            {loading ? <div className="kb-empty">正在加载…</div> : null}
            {!loading && subjects.length === 0 ? (
              <div className="kb-empty">还没有学科，先点「添加学科」创建一个（例如“化学”）。</div>
            ) : null}
          </aside>

          <section className="kb-main">
            <div className="kb-main-head">
              <div>
                <div className="kb-main-title">
                  {selectedNode
                    ? nodePath(selectedNode.id)
                    : selectedSubject
                      ? `${selectedSubject.name} · 全部知识卡`
                      : '全部知识卡'}
                </div>
                <div className="kb-stats">
                  显示 {visibleCards.length} / {scopeCards.length} · 重点 {markedCount} · 待复习 {dueCardCount}
                  {selectedNodeId != null ? ` · 关联题 ${linkedQuestions.length}` : ''}
                </div>
              </div>
              <div className="kb-main-actions">
                <select
                  className="filter-select kb-review-filter"
                  data-kb-filter="review"
                  aria-label="按复习情况筛选知识卡"
                  value={reviewFilter}
                  onChange={(event) => setReviewFilter(event.target.value as 'all' | 'due' | 'week' | 'marked')}
                >
                  <option value="all">全部卡片</option>
                  <option value="due">待复习（{dueCardCount}）</option>
                  <option value="week">7 天内到期</option>
                  <option value="marked">仅重点</option>
                </select>
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  onClick={() => {
                    setFormError('')
                    setCardForm({
                      title: '',
                      content: '',
                      nodeId: selectedNodeId,
                      isMarked: false
                    })
                  }}
                >
                  ＋ 新建知识卡
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => void handleGenerate()}
                  disabled={generating || currentQuestionId == null}
                  title={currentQuestionId == null ? '请先打开一道题目' : '让 AI 根据当前题目整理 1–2 张知识卡'}
                >
                  {generating ? 'AI 生成中…' : 'AI 生成知识卡'}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="export-study"
                  disabled={exporting || busy}
                  title="把知识树/知识卡与错因卡片导出为 Markdown 文件（保存在 data/exports 下）"
                  onClick={() => void handleExportStudy()}
                >
                  {exporting ? '导出中…' : '导出 Markdown'}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  data-action="review-plan"
                  title="按下次复习日期查看全部知识卡的复习计划"
                  onClick={() => setReviewPlanOpen(true)}
                >
                  复习计划
                </button>
              </div>
            </div>

            {error ? <div className="kb-error">{error}</div> : null}
            {exportInfo ? (
              <div className="kb-export-message" data-kb-export>
                <span>
                  已导出：{exportInfo.path}（知识卡 {exportInfo.cardCount} · 错因卡 {exportInfo.errorCount}）
                </span>
                <button type="button" className="link-btn" data-action="open-study-export" onClick={() => void handleOpenStudyExport()}>
                  打开导出文件夹
                </button>
              </div>
            ) : null}

            {selectedSubject ? (
              <div className="kb-context-actions">
                {selectedNode ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => {
                        setNodeForm({ parentId: selectedNode.id, title: '' })
                        setError('')
                      }}
                    >
                      添加子节点
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => setRenameState({ type: 'node', id: selectedNode.id, value: selectedNode.title })}
                    >
                      重命名节点
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      data-action="move-node-up"
                      disabled={busy || nodeSiblingIndex <= 0}
                      title="在同级节点中上移"
                      onClick={() => void handleMoveNode(-1)}
                    >
                      ↑ 上移
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      data-action="move-node-down"
                      disabled={busy || nodeSiblingIndex < 0 || nodeSiblingIndex >= nodeSiblings.length - 1}
                      title="在同级节点中下移"
                      onClick={() => void handleMoveNode(1)}
                    >
                      ↓ 下移
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => {
                        setNodeForm({ parentId: null, title: '' })
                        setError('')
                      }}
                    >
                      添加根节点
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => setRenameState({ type: 'subject', id: selectedSubject.id, value: selectedSubject.name })}
                    >
                      重命名学科
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() =>
                    setPendingDelete(
                      selectedNode
                        ? { type: 'node', id: selectedNode.id }
                        : { type: 'subject', id: selectedSubject.id }
                    )
                  }
                >
                  删除{selectedNode ? '节点' : '学科'}
                </button>
              </div>
            ) : null}

            {renameState ? (
              <div className="kb-inline-form kb-inline-wide">
                <input
                  className="filter-input"
                  value={renameState.value}
                  onChange={(event) => setRenameState({ ...renameState, value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleSaveRename()
                  }}
                />
                <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void handleSaveRename()}>
                  保存
                </button>
                <button type="button" className="btn btn-small" onClick={() => setRenameState(null)}>
                  取消
                </button>
              </div>
            ) : null}

            {nodeForm ? (
              <div className="kb-inline-form kb-inline-wide">
                <input
                  className="filter-input"
                  value={nodeForm.title}
                  onChange={(event) => setNodeForm({ ...nodeForm, title: event.target.value })}
                  placeholder={nodeForm.parentId != null ? '新子节点名称（如：电化学）' : '新节点名称（如：化学）'}
                  autoFocus
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleCreateNode()
                  }}
                />
                <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void handleCreateNode()}>
                  添加
                </button>
                <button type="button" className="btn btn-small" onClick={() => setNodeForm(null)}>
                  取消
                </button>
              </div>
            ) : null}

            {pendingDelete ? (
              <div className="kb-danger-bar">
                <span>
                  确认删除{pendingDelete.type === 'subject' ? '该学科（其下节点与关联关系会解除，知识卡保留为未归类）' : '该节点（子节点与关联关系会解除，知识卡保留为未归类）'}？
                </span>
                <button type="button" className="btn btn-small btn-danger" disabled={busy} onClick={() => void handleDeleteConfirmed()}>
                  确认删除
                </button>
                <button type="button" className="btn btn-small" onClick={() => setPendingDelete(null)}>
                  取消
                </button>
              </div>
            ) : null}

            {selectedNode ? (
              <div className="kb-linked-questions">
                <div className="kb-section-head">
                  <span>关联题目</span>
                  {currentQuestionId != null ? (
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={busy || currentLinked}
                      onClick={() => void handleLinkCurrent()}
                    >
                      {currentLinked ? `当前题 #${currentQuestionId} 已关联` : `把当前题 #${currentQuestionId} 归入此节点`}
                    </button>
                  ) : null}
                </div>
                {linkedQuestions.length === 0 ? (
                  <div className="kb-muted">还没有题目归入此节点。打开一道题后点上方按钮即可关联。</div>
                ) : (
                  <div className="kb-question-list">
                    {linkedQuestions.map((question) => (
                      <div key={question.id} className="kb-question-item">
                        <button
                          type="button"
                          className="kb-question-link"
                          onClick={() => void onOpenQuestion(question.id)}
                          title="打开这道题"
                        >
                          <img src={question.imageUrl} alt={`题目 #${question.id}`} />
                          <span>题目 #{question.id}</span>
                        </button>
                        <button
                          type="button"
                          className="action-link"
                          onClick={() => void handleUnlinkQuestion(question.id)}
                        >
                          取消关联
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            <div className="kb-cards">
              {visibleCards.length === 0 ? (
                <div className="kb-empty kb-empty-main">
                  <p>这里还没有知识卡。</p>
                  <p className="muted">可以点「新建知识卡」手动添加，或打开一道题后点「AI 生成知识卡」。</p>
                </div>
              ) : (
                visibleCards.map((card) => (
                  <article key={card.id} className="kb-card" data-card-id={card.id}>
                    <div className="kb-card-head">
                      <div className="kb-card-title-row">
                        <button
                          type="button"
                          className={`kb-star ${card.isMarked ? 'marked' : ''}`}
                          onClick={() => void handleToggleMarked(card)}
                          title={card.isMarked ? '取消重点标记' : '标记为重点（AI 会更关注）'}
                        >
                          {card.isMarked ? '★' : '☆'}
                        </button>
                        <span className="kb-card-title">{card.title}</span>
                        {card.isMarked ? <span className="marked-pill">重点</span> : null}
                      </div>
                      <div className="kb-card-meta">
                        <span className="kb-node-pill">{nodeLabel(card.nodeId)}</span>
                        {card.sourceQuestionId != null ? (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => void onOpenQuestion(card.sourceQuestionId as number)}
                          >
                            回原题 #{card.sourceQuestionId}
                          </button>
                        ) : null}
                        <span className="kb-card-time">{formatTime(card.updatedAt ?? card.createdAt)}</span>
                      </div>
                    </div>
                    <div className="kb-card-content">
                      <Markdown content={card.content} />
                    </div>
                    <div className="kb-card-foot">
                      <span className="kb-review-info">
                        复习 {card.reviewCount} 次
                        {card.nextReviewAt ? ` · 下次 ${formatTime(card.nextReviewAt)}` : ' · 尚未复习'}
                      </span>
                      <div className="kb-card-actions">
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => void handleReview(card, false)}
                          title="还没掌握：1 天后再复习"
                        >
                          还没掌握
                        </button>
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => void handleReview(card, true)}
                          title="记住了：按 1/3/7/15/30/60 天间隔安排下次复习"
                        >
                          记住了
                        </button>
                        <button
                          type="button"
                          className="action-link"
                          onClick={() => {
                            setFormError('')
                            setCardForm({
                              id: card.id,
                              title: card.title,
                              content: card.content,
                              nodeId: card.nodeId,
                              isMarked: card.isMarked
                            })
                          }}
                        >
                          编辑
                        </button>
                        {confirmCardId === card.id ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-small btn-danger"
                              disabled={busy}
                              onClick={() => void handleDeleteCard(card)}
                            >
                              确认删除
                            </button>
                            <button type="button" className="btn btn-small" onClick={() => setConfirmCardId(null)}>
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="action-link action-link-danger"
                            onClick={() => setConfirmCardId(card.id)}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>
        </div>

        <div className="modal-footer">
          <span className="footer-tip">节点：{nodes.length} · 知识卡：{cards.length}</span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>

      {cardForm ? (
        <div className="modal-backdrop kb-submodal">
          <div className="modal kb-card-modal" role="dialog" aria-modal="true" aria-label="编辑知识卡">
            <div className="modal-header">
              <div>
                <h2>{cardForm.id != null ? '编辑知识卡' : '新建知识卡'}</h2>
                <p className="modal-hint">内容支持 Markdown 与 LaTeX；保存后可在知识树中查看和复习。</p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setCardForm(null)} disabled={busy}>
                ×
              </button>
            </div>
            <div className="modal-body form-body">
              <label className="field">
                <span className="field-label">标题</span>
                <input
                  className="text-input"
                  value={cardForm.title}
                  onChange={(event) => setCardForm({ ...cardForm, title: event.target.value })}
                  placeholder="例如：沉淀溶解平衡的书写步骤"
                  autoFocus
                />
              </label>
              <label className="field">
                <span className="field-label">内容（Markdown）</span>
                <textarea
                  className="text-area kb-content-input"
                  rows={10}
                  value={cardForm.content}
                  onChange={(event) => setCardForm({ ...cardForm, content: event.target.value })}
                  placeholder={'### 适用信号\n看到……时使用\n\n### 做法\n1. ……\n\n### 易错点\n- ……'}
                />
                <div className="kb-content-preview">
                  <div className="kb-preview-label">实时预览（Markdown / LaTeX）</div>
                  {cardForm.content.trim() ? (
                    <Markdown content={cardForm.content} />
                  ) : (
                    <div className="kb-preview-empty">输入内容后这里会实时渲染预览。</div>
                  )}
                </div>
              </label>
              <div className="field-row">
                <label className="field">
                  <span className="field-label">所属知识节点</span>
                  {renderNodeSelect(cardForm.nodeId, (value) => setCardForm({ ...cardForm, nodeId: value }))}
                </label>
                <label className="field kb-checkbox-field">
                  <span className="field-label">重点标记</span>
                  <label className="kb-checkbox-label">
                    <input
                      type="checkbox"
                      checked={cardForm.isMarked}
                      onChange={(event) => setCardForm({ ...cardForm, isMarked: event.target.checked })}
                    />
                    <span>标记为重点（AI 会更关注）</span>
                  </label>
                </label>
              </div>
              {formError ? <span className="inline-error">{formError}</span> : null}
            </div>
            <div className="modal-footer">
              <span className="footer-tip">卡片可随时修改、删除；标记重点后会在 AI 引导中被优先关注。</span>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setCardForm(null)} disabled={busy}>
                取消
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSaveCardForm()}>
                {busy ? '保存中…' : '保存知识卡'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {draftOpen ? (
        <div className="modal-backdrop kb-submodal">
          <div className="modal kb-card-modal" role="dialog" aria-modal="true" aria-label="AI 知识卡草稿">
            <div className="modal-header">
              <div>
                <h2>AI 知识卡草稿</h2>
                <p className="modal-hint">AI 根据当前题目、判断、错因与最近对话整理。请检查、修改后再保存（草稿不会自动入库）。</p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setDraftOpen(false)} disabled={busy}>
                ×
              </button>
            </div>
            <div className="modal-body form-body kb-drafts">
              {drafts.map((draft, index) => (
                <div key={index} className="kb-draft-item">
                  <div className="kb-draft-head">
                    <span className="kb-draft-index">草稿 {index + 1}</span>
                    <button
                      type="button"
                      className="action-link action-link-danger"
                      onClick={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
                    >
                      移除
                    </button>
                  </div>
                  <label className="field">
                    <span className="field-label">标题</span>
                    <input
                      className="text-input"
                      value={draft.title}
                      onChange={(event) => updateDraft(index, { title: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">内容（Markdown，可修改）</span>
                    <textarea
                      className="text-area"
                      rows={8}
                      value={draft.content}
                      onChange={(event) => updateDraft(index, { content: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">所属知识节点</span>
                    {renderNodeSelect(draft.nodeId, (value) => updateDraft(index, { nodeId: value }))}
                  </label>
                </div>
              ))}
              {drafts.length === 0 ? <div className="kb-empty">草稿已全部移除。</div> : null}
              {formError ? <span className="inline-error">{formError}</span> : null}
            </div>
            <div className="modal-footer">
              <span className="footer-tip">保存后可在知识树中查看；稍后可在卡片上标记重点。</span>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setDraftOpen(false)} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || drafts.length === 0}
                onClick={() => void handleSaveDrafts()}
              >
                {busy ? '保存中…' : `保存全部（${drafts.length}）`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {reviewPlanOpen ? (
        <div className="modal-backdrop kb-submodal">
          <div className="modal kb-card-modal" role="dialog" aria-modal="true" aria-label="复习计划">
            <div className="modal-header">
              <div>
                <h2>复习计划</h2>
                <p className="modal-hint">按下次复习日期汇总全部知识卡；「未安排复习（新卡）」是从未复习过的卡片。</p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭复习计划" onClick={() => setReviewPlanOpen(false)}>
                ×
              </button>
            </div>
            <div className="modal-body form-body kb-drafts">
              {reviewPlanGroups.length === 0 ? (
                <div className="kb-empty">还没有知识卡，先去创建或让 AI 生成知识卡。</div>
              ) : (
                reviewPlanGroups.map((group) => (
                  <div key={group.key} className="kb-plan-group" data-plan-group={group.key}>
                    <div className="kb-plan-date">
                      {group.label} <span>{group.cards.length} 张</span>
                    </div>
                    {group.cards.map((card) => (
                      <div key={card.id} className="kb-plan-card">
                        <span>{card.isMarked ? '★ ' : ''}{card.title}</span>
                        <span>{card.reviewCount > 0 ? `已复习 ${card.reviewCount} 次` : '尚未复习'}</span>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
            <div className="modal-footer">
              <span className="footer-tip">共 {cards.length} 张知识卡 · 待复习 {dueCardCount} 张</span>
              <div className="spacer" />
              <button type="button" className="btn" onClick={() => setReviewPlanOpen(false)}>
                关闭
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-action="go-due-review"
                onClick={() => {
                  setReviewFilter('due')
                  setReviewPlanOpen(false)
                }}
              >
                只看待复习
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
