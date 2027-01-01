import {
  OPTION_LABELS,
  type Judgment,
  type OptionLabel,
  type QuestionPublic
} from '../../../shared/types'

interface Props {
  question: QuestionPublic | null
  judgments: Partial<Record<OptionLabel, Judgment>>
  onPick: () => void
  onJudge: (label: OptionLabel, judgment: Judgment) => void
  onRecordError: (label: OptionLabel) => void
  onOpenImage: () => void
}

const JUDGMENT_OPTIONS: Array<{ value: Judgment; label: string; className: string }> = [
  { value: 'correct', label: '正确', className: 'seg-correct' },
  { value: 'wrong', label: '错误', className: 'seg-wrong' },
  { value: 'unknown', label: '不懂', className: 'seg-unknown' }
]

export default function QuestionPane({
  question,
  judgments,
  onPick,
  onJudge,
  onRecordError,
  onOpenImage
}: Props): React.JSX.Element {
  return (
    <section className="pane pane-question">
      <div className="pane-header">
        <div className="pane-title-group">
          <span className="pane-title">做题区</span>
          {question ? <span className="pane-subtitle">题目 #{question.id}</span> : null}
        </div>
        {question ? (
          <span className="pane-tip">逐项判断每个选项，答错时记得记录错因</span>
        ) : null}
      </div>

      <div className="pane-body question-body">
        {!question ? (
          <div className="empty-state question-empty">
            <div className="empty-icon" aria-hidden="true">
              <svg viewBox="0 0 64 64" width="64" height="64" fill="none">
                <rect x="10" y="8" width="44" height="48" rx="6" stroke="currentColor" strokeWidth="3" />
                <path d="M22 22h20M22 31h20M22 40h12" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
              </svg>
            </div>
            <h3>还没有题目</h3>
            <p>选择一张题目截图，框选出完整的一道题就能开始。</p>
            <button type="button" className="btn btn-primary btn-lg" onClick={onPick}>
              选择题目图片
            </button>
          </div>
        ) : (
          <>
            <div className="question-image-wrap">
              <button
                type="button"
                className="question-image-button"
                onClick={onOpenImage}
                title="点击查看大图（可缩放、旋转）"
              >
                <img className="question-image" src={question.imageUrl} alt="当前题目" draggable={false} />
              </button>
            </div>

            <div className="options-section">
              <div className="options-heading">请为每个选项选择一个判断</div>
              <div className="option-list">
                {OPTION_LABELS.map((label) => {
                  const active = judgments[label]
                  return (
                    <div className="option-row" key={label} data-option={label}>
                      <span className="option-badge">{label}</span>
                      <div className="segmented" role="group" aria-label={`选项 ${label} 的判断`}>
                        {JUDGMENT_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            className={`seg-btn ${option.className} ${active === option.value ? 'active' : ''}`}
                            aria-pressed={active === option.value}
                            onClick={() => onJudge(label, option.value)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost option-error-btn"
                        onClick={() => onRecordError(label)}
                      >
                        记录错因
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
