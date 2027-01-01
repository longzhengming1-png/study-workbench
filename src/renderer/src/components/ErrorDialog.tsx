import { useEffect, useState } from 'react'
import { ERROR_TAGS, type OptionLabel } from '../../../shared/types'
import { errorMessage } from '../lib/utils'

interface Props {
  optionLabel: OptionLabel
  onClose: () => void
  onSave: (tags: string[], note: string) => Promise<void>
  initialTags?: string[]
  initialNote?: string
  mode?: 'create' | 'edit'
}

export default function ErrorDialog({
  optionLabel,
  onClose,
  onSave,
  initialTags = [],
  initialNote = '',
  mode = 'create'
}: Props): React.JSX.Element {
  const [selected, setSelected] = useState<string[]>(initialTags.filter((tag) => (ERROR_TAGS as readonly string[]).includes(tag)))
  const [note, setNote] = useState(initialNote)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, onClose])

  const toggleTag = (tag: string): void => {
    setSelected((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]))
  }

  const canSave = selected.length > 0 || note.trim().length > 0

  const handleSave = async (): Promise<void> => {
    if (!canSave || busy) return
    setBusy(true)
    setError('')
    try {
      await onSave(selected, note.trim())
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal error-modal" role="dialog" aria-modal="true" aria-label={mode === 'edit' ? '编辑错因' : '记录错因'}>
        <div className="modal-header">
          <div>
            <h2>
              {mode === 'edit' ? '编辑错因' : '记录错因'} · 选项 {optionLabel}
            </h2>
            <p className="modal-hint">
              {mode === 'edit'
                ? '修改这张错因卡片的标签与说明。'
                : '写下你出错的地方，帮助 AI 了解你真实的薄弱点。'}
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>

        <div className="modal-body">
          <div className="field">
            <span className="field-label">错因标签（可多选）</span>
            <div className="tag-options">
              {ERROR_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`tag-option ${selected.includes(tag) ? 'selected' : ''}`}
                  onClick={() => toggleTag(tag)}
                  aria-pressed={selected.includes(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>

          <label className="field">
            <span className="field-label">补充说明（可选）</span>
            <textarea
              className="text-area"
              rows={4}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="例如：看到沉淀溶解平衡就不知道从哪下手，忘了要先写方程式。"
            />
          </label>
        </div>

        <div className="modal-footer">
          {error ? (
            <span className="inline-error">{error}</span>
          ) : (
            <span className="footer-tip">{canSave ? '保存后会出现在右侧知识区。' : '请至少选择一个标签或填写说明。'}</span>
          )}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!canSave || busy}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  )
}
