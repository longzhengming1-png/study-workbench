import { useCallback, useEffect, useState } from 'react'
import {
  ERROR_TAGS,
  type ChatMessageRecord,
  type ErrorCard,
  type GuidanceLevel,
  type ImagePickResult,
  type Judgment,
  type OptionLabel,
  type PublicConfig,
  type QuestionPublic,
  type QuestionSummary,
  type WorkspaceMode
} from '../../shared/types'
import ChatPane from './components/ChatPane'
import CropDialog from './components/CropDialog'
import DistillWorkspace from './components/DistillWorkspace'
import ErrorDialog from './components/ErrorDialog'
import ImageViewer from './components/ImageViewer'
import KnowledgeBaseDialog from './components/KnowledgeBaseDialog'
import KnowledgePane from './components/KnowledgePane'
import QuestionHistoryDialog from './components/QuestionHistoryDialog'
import QuestionPane from './components/QuestionPane'
import SettingsDialog from './components/SettingsDialog'
import { errorMessage } from './lib/utils'

interface ErrorDialogState {
  optionLabel: OptionLabel
  card?: ErrorCard
}

export default function App(): React.JSX.Element {
  const [config, setConfig] = useState<PublicConfig | null>(null)
  const [mode, setMode] = useState<WorkspaceMode>('workbench')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [question, setQuestion] = useState<QuestionPublic | null>(null)
  const [judgments, setJudgments] = useState<Partial<Record<OptionLabel, Judgment>>>({})
  const [initialMessages, setInitialMessages] = useState<ChatMessageRecord[]>([])
  const [cards, setCards] = useState<ErrorCard[]>([])
  const [errorDialog, setErrorDialog] = useState<ErrorDialogState | null>(null)
  const [knowledgeOpen, setKnowledgeOpen] = useState(true)
  const [kbOpen, setKbOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyItems, setHistoryItems] = useState<QuestionSummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [original, setOriginal] = useState<ImagePickResult | null>(null)
  const [cropOpen, setCropOpen] = useState(false)
  const [cropMode, setCropMode] = useState<'new' | 'update'>('new')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')

  const showToast = useCallback((message: string): void => {
    setToast(message)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 4500)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let cancelled = false

    const load = async (): Promise<void> => {
      try {
        const [loadedConfig, loadedCards] = await Promise.all([
          window.api.getConfig(),
          window.api.listErrorCards()
        ])
        if (cancelled) return
        setConfig(loadedConfig)
        setCards(loadedCards)
        if (!loadedConfig.configured) setSettingsOpen(true)

        try {
          const workspace = await window.api.getWorkspaceState()
          if (!cancelled && workspace.mode === 'distill') setMode('distill')
        } catch {
          // 旧版本数据库/测试环境没有工作区状态时保持默认做题工作台
        }

        let lastId: number | null = null
        try {
          lastId = await window.api.getCurrentQuestionId()
        } catch {
          lastId = null
        }
        if (!cancelled && lastId) {
          try {
            const detail = await window.api.getQuestionDetail(lastId)
            if (cancelled) return
            setQuestion(detail.question)
            setJudgments(detail.judgments)
            setInitialMessages(detail.messages)
          } catch (error) {
            showToast(`恢复上次题目失败：${errorMessage(error)}`)
          }
        }
      } catch (error) {
        if (!cancelled) showToast(`初始化失败：${errorMessage(error)}`)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [showToast])

  const refreshCards = useCallback(async (): Promise<void> => {
    try {
      setCards(await window.api.listErrorCards())
    } catch (error) {
      showToast(`读取知识区失败：${errorMessage(error)}`)
    }
  }, [showToast])

  const handlePick = async (): Promise<void> => {
    try {
      const picked = await window.api.pickImage()
      if (!picked) return
      setOriginal(picked)
      setCropMode('new')
      setCropOpen(true)
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  const handleRequestRecrop = async (): Promise<void> => {
    if (!question) return
    try {
      if (question.hasSourceImage) {
        const source = await window.api.getSourceImage(question.id)
        if (source) {
          setOriginal(source)
          setCropMode('update')
          setCropOpen(true)
          return
        }
      }
      const picked = await window.api.pickImage()
      if (!picked) return
      setOriginal(picked)
      setCropMode('update')
      setCropOpen(true)
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  const handleCropConfirm = async (croppedDataUrl: string): Promise<void> => {
    setBusy(true)
    try {
      if (cropMode === 'update' && question) {
        const updated = await window.api.updateQuestionImage({
          questionId: question.id,
          dataUrl: croppedDataUrl,
          sourceDataUrl: original?.dataUrl
        })
        setQuestion(updated)
        setCropOpen(false)
        showToast('题目图片已更新')
      } else {
        const created = await window.api.createQuestion({
          dataUrl: croppedDataUrl,
          sourceDataUrl: original?.dataUrl,
          originalName: original?.name
        })
        setQuestion(created)
        setJudgments({})
        setInitialMessages([])
        setViewerOpen(false)
        setCropOpen(false)
        void window.api.setCurrentQuestionId(created.id).catch(() => {})
      }
    } finally {
      setBusy(false)
    }
  }

  const switchQuestion = async (questionId: number): Promise<void> => {
    try {
      const detail = await window.api.getQuestionDetail(questionId)
      setQuestion(detail.question)
      setJudgments(detail.judgments)
      setInitialMessages(detail.messages)
      setViewerOpen(false)
      setHistoryOpen(false)
      setMode('workbench')
      void window.api.setCurrentQuestionId(questionId).catch(() => {})
      void window.api.setWorkspaceState({ mode: 'workbench' }).catch(() => {})
    } catch (error) {
      showToast(`打开题目失败：${errorMessage(error)}`)
    }
  }

  const switchMode = async (next: WorkspaceMode): Promise<void> => {
    if (next === mode) return
    setMode(next)
    try {
      await window.api.setWorkspaceState({ mode: next })
    } catch (error) {
      showToast(`切换模式失败：${errorMessage(error)}`)
    }
  }

  const openHistory = async (): Promise<void> => {
    setHistoryOpen(true)
    setHistoryLoading(true)
    try {
      setHistoryItems(await window.api.listQuestions())
    } catch (error) {
      showToast(`读取历史题目失败：${errorMessage(error)}`)
    } finally {
      setHistoryLoading(false)
    }
  }

  const handleJudge = async (label: OptionLabel, judgment: Judgment): Promise<void> => {
    if (!question) return
    const previous = judgments[label]
    setJudgments((current) => ({ ...current, [label]: judgment }))
    try {
      await window.api.saveJudgment({ questionId: question.id, optionLabel: label, judgment })
    } catch (error) {
      setJudgments((current) => {
        const next = { ...current }
        if (previous === undefined) delete next[label]
        else next[label] = previous
        return next
      })
      showToast(`保存判断失败：${errorMessage(error)}`)
    }
  }

  const handleSaveError = async (tags: string[], note: string): Promise<void> => {
    if (!errorDialog) return
    const target = errorDialog.card
      ? { questionId: errorDialog.card.questionId, optionLabel: errorDialog.card.optionLabel }
      : question
        ? { questionId: question.id, optionLabel: errorDialog.optionLabel }
        : null
    if (!target) return
    const allowedTags = tags.filter((tag) => (ERROR_TAGS as readonly string[]).includes(tag))
    await window.api.saveError({
      questionId: target.questionId,
      optionLabel: target.optionLabel,
      tags: allowedTags,
      note
    })
    await refreshCards()
  }

  const handleDeleteCard = async (card: ErrorCard): Promise<boolean> => {
    try {
      const deleted = await window.api.deleteErrorCard(card.id)
      await refreshCards()
      if (!deleted) {
        showToast('这张错因卡片不存在或已被删除')
        return false
      }
      showToast('已删除错因卡片')
      return true
    } catch (error) {
      showToast(`删除失败：${errorMessage(error)}`)
      return false
    }
  }

  const handleGuidanceChange = async (level: GuidanceLevel): Promise<void> => {
    if (!config) return
    const previous = config.guidanceLevel
    setConfig({ ...config, guidanceLevel: level })
    if (!config.configured) return
    try {
      const saved = await window.api.saveConfig({
        baseUrl: config.baseUrl,
        model: config.model,
        guidanceLevel: level
      })
      setConfig(saved)
    } catch (error) {
      setConfig({ ...config, guidanceLevel: previous })
      showToast(`切换引导强度失败：${errorMessage(error)}`)
    }
  }

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      const modalOpen = cropOpen || settingsOpen || historyOpen || kbOpen || errorDialog !== null || viewerOpen
      if (key === 'o' && !modalOpen && mode === 'workbench') {
        event.preventDefault()
        void handlePick()
      } else if (key === 'h' && !modalOpen) {
        event.preventDefault()
        void openHistory()
      } else if (key === 'k' && !modalOpen) {
        event.preventDefault()
        setKbOpen(true)
      } else if (event.key === ',' && !modalOpen) {
        event.preventDefault()
        setSettingsOpen(true)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  })

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            学
          </div>
          <div className="brand-text">
            <div className="brand-title">学习工作台</div>
            <div className="brand-sub">AI 辅助做题 · 蒸馏 · 知识管理</div>
          </div>
        </div>

        <div className="mode-tabs" role="tablist" aria-label="工作模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'workbench'}
            className={`mode-tab ${mode === 'workbench' ? 'active' : ''}`}
            data-mode="workbench"
            onClick={() => void switchMode('workbench')}
          >
            做题工作台
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'distill'}
            className={`mode-tab ${mode === 'distill' ? 'active' : ''}`}
            data-mode="distill"
            onClick={() => void switchMode('distill')}
          >
            蒸馏台
          </button>
        </div>

        <div className="toolbar-actions">
          <span
            className={`model-status ${config?.configured ? 'ok' : 'warn'}`}
            title={
              config?.configured
                ? `当前模型：${config.model}${config.baseUrl ? `\nAPI 地址：${config.baseUrl}` : ''}`
                : '尚未配置模型'
            }
          >
            {config?.configured ? `模型：${config.model}` : '未配置模型'}
          </span>
          <button type="button" className="btn" title="知识库：知识树与知识卡 (Ctrl+K)" onClick={() => setKbOpen(true)}>
            知识库
          </button>
          <button type="button" className="btn" title="历史题目 (Ctrl+H)" onClick={() => void openHistory()}>
            历史题目
          </button>
          {mode === 'workbench' ? (
            <>
              <button type="button" className="btn" title="选择图片 (Ctrl+O)" onClick={() => void handlePick()} disabled={busy}>
                选择图片
              </button>
              <button
                type="button"
                className="btn"
                title="重新裁剪当前题目"
                onClick={() => void handleRequestRecrop()}
                disabled={!question || busy}
              >
                重新裁剪
              </button>
            </>
          ) : null}
          <button type="button" className="btn" title="设置 (Ctrl+,)" onClick={() => setSettingsOpen(true)}>
            设置
          </button>
        </div>
      </header>

      {mode === 'workbench' ? (
        <main className="workspace">
        <QuestionPane
          question={question}
          judgments={judgments}
          onPick={() => void handlePick()}
          onJudge={(label, judgment) => void handleJudge(label, judgment)}
          onRecordError={(label) => setErrorDialog({ optionLabel: label })}
          onOpenImage={() => question && setViewerOpen(true)}
        />

        <ChatPane
          key={question?.id ?? 'none'}
          questionId={question?.id ?? null}
          initialMessages={initialMessages}
          guidanceLevel={config?.guidanceLevel ?? 'step'}
          maxHistoryMessages={config?.maxHistoryMessages ?? 20}
          onGuidanceChange={(level) => void handleGuidanceChange(level)}
        />

        {knowledgeOpen ? (
          <KnowledgePane
            cards={cards}
            currentQuestionId={question?.id ?? null}
            onCollapse={() => setKnowledgeOpen(false)}
            onEdit={(card) => setErrorDialog({ optionLabel: card.optionLabel, card })}
            onDelete={handleDeleteCard}
          />
        ) : (
          <button
            type="button"
            className="knowledge-rail"
            onClick={() => setKnowledgeOpen(true)}
            title="展开知识区"
          >
            知识区
          </button>
        )}
        </main>
      ) : (
        <DistillWorkspace
          config={config}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenQuestion={(questionId) => switchQuestion(questionId)}
          onToast={showToast}
        />
      )}

      {cropOpen && original ? (
        <CropDialog
          dataUrl={original.dataUrl}
          onCancel={() => setCropOpen(false)}
          onConfirm={handleCropConfirm}
        />
      ) : null}

      {kbOpen ? (
        <KnowledgeBaseDialog
          currentQuestionId={question?.id ?? null}
          onClose={() => setKbOpen(false)}
          onOpenQuestion={async (questionId) => {
            await switchQuestion(questionId)
            setKbOpen(false)
          }}
          onToast={showToast}
        />
      ) : null}

      {historyOpen ? (
        <QuestionHistoryDialog
          items={historyItems}
          currentQuestionId={question?.id ?? null}
          loading={historyLoading}
          onSelect={(id) => void switchQuestion(id)}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}

      {viewerOpen && question ? (
        <ImageViewer src={question.imageUrl} onClose={() => setViewerOpen(false)} />
      ) : null}

      {settingsOpen && config ? (
        <SettingsDialog
          config={config}
          onClose={() => setSettingsOpen(false)}
          onSaved={(saved) => setConfig(saved)}
          onDataRestored={() => window.location.reload()}
        />
      ) : null}

      {errorDialog && (errorDialog.card || question) ? (
        <ErrorDialog
          optionLabel={errorDialog.optionLabel}
          initialTags={errorDialog.card?.tags ?? []}
          initialNote={errorDialog.card?.note ?? ''}
          mode={errorDialog.card ? 'edit' : 'create'}
          onClose={() => setErrorDialog(null)}
          onSave={handleSaveError}
        />
      ) : null}

      {toast ? (
        <div className={`toast ${mode === 'distill' ? 'toast-distill' : ''}`} role="alert">
          {toast}
        </div>
      ) : null}
    </div>
  )
}
