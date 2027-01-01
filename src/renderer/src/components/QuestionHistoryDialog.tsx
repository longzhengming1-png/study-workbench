import { useEffect, useState } from 'react'
import type { QuestionSummary } from '../../../shared/types'
import { formatTime } from '../lib/utils'

interface Props {
  items: QuestionSummary[]
  currentQuestionId: number | null
  loading: boolean
  onSelect: (questionId: number) => void
  onClose: () => void
}

export default function QuestionHistoryDialog({
  items,
  currentQuestionId,
  loading,
  onSelect,
  onClose
}: Props): React.JSX.Element {
  const [subjectFilter, setSubjectFilter] = useState('')
  const subjects = Array.from(new Set(items.map((item) => item.subject).filter((value): value is string => Boolean(value))))
  const visibleItems = items.filter((item) => {
    if (!subjectFilter) return true
    if (subjectFilter === '__none__') return !item.subject
    return item.subject === subjectFilter
  })

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  return (
    <div className="modal-backdrop">
      <div className="modal history-modal" role="dialog" aria-modal="true" aria-label="历史题目">
        <div className="modal-header">
          <div>
            <h2>历史题目</h2>
            <p className="modal-hint">点击一道题继续做；该题的判断、错因和对话记录都会恢复。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </div>

        {subjects.length > 0 ? (
          <div className="history-filter">
            <select
              className="filter-select"
              value={subjectFilter}
              onChange={(event) => setSubjectFilter(event.target.value)}
              aria-label="按学科筛选历史题目"
            >
              <option value="">全部学科</option>
              {subjects.map((subject) => (
                <option key={subject} value={subject}>
                  {subject}
                </option>
              ))}
              <option value="__none__">未分类</option>
            </select>
          </div>
        ) : null}

        <div className="history-body">
          {loading ? (
            <div className="history-empty">正在加载…</div>
          ) : visibleItems.length === 0 ? (
            <div className="history-empty">
              <p>{items.length === 0 ? '还没有做过的题目。' : '该学科下还没有题目。'}</p>
              <p className="muted">
                {items.length === 0 ? '选择一张题目图片并完成裁剪后，题目会出现在这里。' : '可以切换学科筛选或先去「知识库」把题目归入节点。'}
              </p>
            </div>
          ) : (
            visibleItems.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`history-item ${item.id === currentQuestionId ? 'current' : ''}`}
                data-question-id={item.id}
                onClick={() => onSelect(item.id)}
              >
                <span className="history-thumb">
                  <img src={item.imageUrl} alt={`题目 #${item.id}`} draggable={false} />
                </span>
                <span className="history-info">
                  <span className="history-title-row">
                    <span className="history-title">题目 #{item.id}</span>
                    {item.id === currentQuestionId ? <span className="current-pill">当前</span> : null}
                    {item.distilled ? (
                      <span className="distilled-pill" title="由蒸馏台整页切题创建">
                        蒸馏
                      </span>
                    ) : null}
                  </span>
                  <span className="history-meta">
                    {item.subject ? `${item.subject} · ` : ''}
                    {item.questionType ? `${item.questionType} · ` : ''}创建于 {formatTime(item.createdAt)} · 已判断{' '}
                    {item.judgmentCount}/4 · 错因 {item.errorCount}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>

        <div className="modal-footer">
          <span className="footer-tip">共 {items.length} 道题</span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
