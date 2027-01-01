import { useMemo, useState } from 'react'
import {
  ERROR_TAGS,
  OPTION_LABELS,
  type ErrorCard,
  type OptionLabel
} from '../../../shared/types'
import { errorMessage, formatTime, judgmentLabel } from '../lib/utils'

interface Props {
  cards: ErrorCard[]
  currentQuestionId: number | null
  onCollapse: () => void
  onEdit: (card: ErrorCard) => void
  onDelete: (card: ErrorCard) => Promise<boolean>
}

export default function KnowledgePane({
  cards,
  currentQuestionId,
  onCollapse,
  onEdit,
  onDelete
}: Props): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [optionFilter, setOptionFilter] = useState<'' | OptionLabel>('')
  const [scope, setScope] = useState<'all' | 'current'>('all')
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [actionError, setActionError] = useState('')

  const filteredCards = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return cards.filter((card) => {
      if (scope === 'current' && card.questionId !== currentQuestionId) return false
      if (tagFilter && !card.tags.includes(tagFilter)) return false
      if (optionFilter && card.optionLabel !== optionFilter) return false
      if (!keyword) return true
      const haystack = [
        card.note,
        card.tags.join(' '),
        `选项${card.optionLabel}`,
        `题目${card.questionId}`,
        String(card.questionId),
        card.optionLabel
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(keyword)
    })
  }, [cards, query, tagFilter, optionFilter, scope, currentQuestionId])

  const hasActiveFilter = Boolean(query.trim() || tagFilter || optionFilter || scope === 'current')

  const resetFilters = (): void => {
    setQuery('')
    setTagFilter('')
    setOptionFilter('')
    setScope('all')
  }

  const handleDeleteClick = async (card: ErrorCard): Promise<void> => {
    if (deletingId !== null) return
    setActionError('')
    setDeletingId(card.id)
    try {
      const ok = await onDelete(card)
      if (ok) setConfirmId(null)
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <aside className="pane pane-knowledge">
      <div className="pane-header">
        <div className="pane-title-group">
          <span className="pane-title">知识区</span>
          <span className="pane-subtitle">错因卡片</span>
          {filteredCards.length > 0 ? <span className="count-badge">{filteredCards.length}</span> : null}
        </div>
        <button type="button" className="btn btn-ghost btn-small" onClick={onCollapse}>
          收起
        </button>
      </div>

      {cards.length > 0 ? (
        <div className="knowledge-filters">
          <input
            className="filter-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索备注 / 标签 / 选项…"
            aria-label="搜索错因卡片"
          />
          <div className="filter-row">
            <select
              className="filter-select"
              value={tagFilter}
              onChange={(event) => setTagFilter(event.target.value)}
              aria-label="按错因标签筛选"
            >
              <option value="">全部标签</option>
              {ERROR_TAGS.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
            <select
              className="filter-select"
              value={optionFilter}
              onChange={(event) => setOptionFilter(event.target.value as '' | OptionLabel)}
              aria-label="按选项筛选"
            >
              <option value="">全部选项</option>
              {OPTION_LABELS.map((label) => (
                <option key={label} value={label}>
                  选项 {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`btn btn-small filter-scope ${scope === 'current' ? 'active' : ''}`}
              onClick={() => setScope(scope === 'current' ? 'all' : 'current')}
              title="只看当前题目的错因卡片"
            >
              {scope === 'current' ? '仅当前题' : '全部题目'}
            </button>
          </div>
          {hasActiveFilter ? (
            <div className="filter-meta">
              <span>
                显示 {filteredCards.length} / {cards.length} 条
              </span>
              <button type="button" className="link-btn" onClick={resetFilters}>
                清除筛选
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="pane-body knowledge-body">
        {actionError ? <div className="inline-error">{actionError}</div> : null}
        {cards.length === 0 ? (
          <div className="empty-state knowledge-empty">
            <p>错因记录会出现在这里。</p>
            <p className="muted">做错或不懂时，点击选项旁的「记录错因」并选择原因。</p>
          </div>
        ) : filteredCards.length === 0 ? (
          <div className="empty-state knowledge-empty">
            <p>没有符合筛选条件的错因卡片。</p>
            <button type="button" className="btn btn-small" onClick={resetFilters}>
              清除筛选
            </button>
          </div>
        ) : (
          filteredCards.map((card) => (
            <article className="error-card" key={card.id} data-card-id={card.id}>
              <div className="error-card-thumb">
                <img src={card.questionImageUrl} alt={`选项 ${card.optionLabel} 对应题目`} draggable={false} />
              </div>
              <div className="error-card-main">
                <div className="error-card-top">
                  <span className="option-pill">选项 {card.optionLabel}</span>
                  <span className={`judgment-pill judgment-${card.judgment}`}>
                    {judgmentLabel(card.judgment)}
                  </span>
                  <span className="error-card-time">{formatTime(card.updatedAt ?? card.createdAt)}</span>
                </div>
                {card.tags.length > 0 ? (
                  <div className="tag-list">
                    {card.tags.map((tag) => (
                      <span className="tag-chip" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}
                {card.note ? <p className="error-note">{card.note}</p> : null}
                <div className="error-card-actions">
                  {confirmId === card.id ? (
                    <>
                      <span className="delete-hint">删除这张卡片？</span>
                      <button
                        type="button"
                        className="btn btn-small btn-danger"
                        disabled={deletingId !== null}
                        onClick={() => void handleDeleteClick(card)}
                      >
                        {deletingId === card.id ? '删除中…' : '确认删除'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={deletingId !== null}
                        onClick={() => setConfirmId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="action-link"
                        onClick={() => onEdit(card)}
                        title="编辑错因标签与说明"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="action-link action-link-danger"
                        onClick={() => {
                          setActionError('')
                          setConfirmId(card.id)
                        }}
                        title="删除这张错因卡片"
                      >
                        删除
                      </button>
                    </>
                  )}
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </aside>
  )
}
