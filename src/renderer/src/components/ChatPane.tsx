import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  GUIDANCE_LABELS,
  GUIDANCE_LEVELS,
  type ChatMessage,
  type ChatMessageRecord,
  type GuidanceLevel
} from '../../../shared/types'
import { errorMessage, estimateTokens } from '../lib/utils'
import Markdown from './Markdown'

interface Props {
  questionId: number | null
  initialMessages: ChatMessageRecord[]
  guidanceLevel: GuidanceLevel
  maxHistoryMessages: number
  onGuidanceChange: (level: GuidanceLevel) => void
}

interface ChatItem {
  id: string
  role: 'user' | 'assistant'
  content: string
}

export default function ChatPane({
  questionId,
  initialMessages,
  guidanceLevel,
  maxHistoryMessages,
  onGuidanceChange
}: Props): React.JSX.Element {
  const [messages, setMessages] = useState<ChatItem[]>(() =>
    initialMessages.map((message) => ({
      id: `db-${message.id}`,
      role: message.role,
      content: message.content
    }))
  )
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [lastFailedText, setLastFailedText] = useState<string | null>(null)

  const currentRequestRef = useRef<string | null>(null)
  const pendingIdRef = useRef<string | null>(null)
  const pendingContentRef = useRef('')
  const lastUserTextRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const offChunk = window.api.onChatChunk((event) => {
      if (event.requestId !== currentRequestRef.current || !event.delta) return
      const targetId = pendingIdRef.current
      if (!targetId) return
      pendingContentRef.current += event.delta
      setMessages((prev) =>
        prev.map((message) =>
          message.id === targetId ? { ...message, content: message.content + event.delta } : message
        )
      )
    })

    const offDone = window.api.onChatDone((event) => {
      if (event.requestId !== currentRequestRef.current) return
      const pendingId = pendingIdRef.current
      const partial = pendingContentRef.current
      const aborted = Boolean(event.aborted)
      currentRequestRef.current = null
      pendingIdRef.current = null
      pendingContentRef.current = ''
      setStreaming(false)
      setStopping(false)

      if (aborted) {
        setNotice('已停止生成')
        const text = lastUserTextRef.current ?? ''
        if (!partial.trim()) {
          // 没有任何生成内容：移除用户消息与占位气泡，恢复输入框
          setMessages((prev) => {
            let next = prev.filter((message) => message.id !== pendingId)
            const last = next[next.length - 1]
            if (last && last.role === 'user' && last.content === text) next = next.slice(0, -1)
            return next
          })
          setInput(text)
          setLastFailedText(text)
        }
        lastUserTextRef.current = null
        return
      }

      setNotice('')
      setLastFailedText(null)
      lastUserTextRef.current = null
    })

    const offError = window.api.onChatError((event) => {
      if (event.requestId !== currentRequestRef.current) return
      const pendingId = pendingIdRef.current
      const text = lastUserTextRef.current ?? ''
      currentRequestRef.current = null
      pendingIdRef.current = null
      pendingContentRef.current = ''
      lastUserTextRef.current = null
      setStreaming(false)
      setStopping(false)
      setMessages((prev) => {
        let next = prev.filter((message) => message.id !== pendingId)
        const last = next[next.length - 1]
        if (last && last.role === 'user' && last.content === text) next = next.slice(0, -1)
        return next
      })
      setInput(text)
      setError(event.message)
      setNotice('')
      setLastFailedText(text)
    })

    return () => {
      offChunk()
      offDone()
      offError()
    }
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [messages, error, notice])

  // 输入框随内容自动增高（54–140px），避免长问题只能在小框里滚动
  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(140, Math.max(54, element.scrollHeight))}px`
  }, [input])

  const handleSend = async (overrideText?: string): Promise<void> => {
    const text = (overrideText ?? input).trim()
    if (!text || streaming || !questionId) return
    setError('')
    setNotice('')
    setLastFailedText(null)

    const stamp = Date.now()
    const userMessage: ChatItem = { id: `u-${stamp}`, role: 'user', content: text }
    const assistantId = `a-${stamp}`
    const baseMessages = messages
    const nextMessages = [...messages, userMessage]

    setMessages([...nextMessages, { id: assistantId, role: 'assistant', content: '' }])
    setInput('')
    setStreaming(true)
    setStopping(false)

    pendingContentRef.current = ''
    lastUserTextRef.current = text
    pendingIdRef.current = assistantId
    const requestId = crypto.randomUUID()
    currentRequestRef.current = requestId

    const outgoing: ChatMessage[] = nextMessages
      .map((message) => ({ role: message.role, content: message.content }))
      .slice(-Math.max(4, maxHistoryMessages || 20))

    try {
      await window.api.sendChat({ requestId, questionId, messages: outgoing, guidanceLevel })
    } catch (err) {
      currentRequestRef.current = null
      pendingIdRef.current = null
      pendingContentRef.current = ''
      lastUserTextRef.current = null
      setStreaming(false)
      setStopping(false)
      // 请求未被受理（例如未配置模型）：收起这条尚未发送成功的消息，恢复输入
      setMessages(baseMessages)
      setInput(text)
      setError(errorMessage(err))
      setLastFailedText(text)
    }
  }

  const handleStop = async (): Promise<void> => {
    const requestId = currentRequestRef.current
    if (!requestId || !streaming || stopping) return
    setStopping(true)
    try {
      const stopped = await window.api.stopChat(requestId)
      if (!stopped) setStopping(false)
    } catch (err) {
      setStopping(false)
      setError(errorMessage(err))
    }
  }

  const handleRetry = (): void => {
    if (!lastFailedText || streaming) return
    void handleSend(lastFailedText)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void handleSend()
    }
  }

  const disabled = !questionId

  return (
    <section className="pane pane-chat">
      <div className="pane-header">
        <div className="pane-title-group">
          <span className="pane-title">交互区</span>
          <span className="pane-subtitle">AI 引导解题</span>
        </div>
        <label className="guidance-picker" title="引导强度：切换后对下一条消息生效">
          <span className="guidance-label">引导</span>
          <select
            className="guidance-select"
            value={guidanceLevel}
            disabled={disabled || streaming}
            onChange={(event) => onGuidanceChange(event.target.value as GuidanceLevel)}
            aria-label="引导强度"
          >
            {GUIDANCE_LEVELS.map((level) => (
              <option key={level} value={level}>
                {GUIDANCE_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="chat-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-bubble">
              {disabled
                ? '先上传并框选一道题，然后就可以在这里向 AI 提问了。'
                : '遇到不会的地方直接问我。你可以选择提示级、步骤级或讲解级，我会按这个强度帮助你。'}
            </div>
            {!disabled ? (
              <div className="chat-quick-prompts" aria-label="快捷提问">
                {['这题我不会', '给我一点提示', '帮我梳理思路'].map((text) => (
                  <button
                    key={text}
                    type="button"
                    className="chat-quick-prompt"
                    onClick={() => {
                      setInput(text)
                      inputRef.current?.focus()
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          messages.map((message) => {
            const isPending = message.role === 'assistant' && message.content === '' && streaming
            return (
              <div key={message.id} className={`chat-row ${message.role === 'user' ? 'user' : 'assistant'}`}>
                <div className={`chat-bubble ${message.role === 'user' ? 'user' : 'assistant'}`}>
                  {isPending ? (
                    <span className="typing-indicator">
                      正在思考<span className="dots">…</span>
                    </span>
                  ) : message.role === 'assistant' ? (
                    <Markdown content={message.content} />
                  ) : (
                    message.content
                  )}
                </div>
              </div>
            )
          })
        )}
      </div>

      {error ? (
        <div className="chat-error" role="alert">
          <span className="chat-error-text">{error}</span>
          {lastFailedText ? (
            <button type="button" className="btn btn-small chat-retry" onClick={handleRetry} disabled={streaming}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}
      {notice && !error ? (
        <div className="chat-notice">
          <span>{notice}</span>
          {lastFailedText && !streaming ? (
            <button type="button" className="btn btn-small chat-retry" onClick={handleRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="chat-composer">
        <textarea
          ref={inputRef}
          className="chat-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={disabled ? '请先上传题目图片' : '输入你的问题…'}
          title={disabled ? undefined : 'Enter 发送，Shift+Enter 换行'}
          rows={2}
          disabled={disabled || streaming}
          aria-label="向 AI 提问"
        />
        <div className="chat-composer-footer">
          <span
            className="chat-token-hint"
            title="粗略估算：中文约 1 token/字，其他字符约 4 字符/token；不含题目图片，非精确计费"
          >
            上下文 {Math.min(messages.length + (input.trim() ? 1 : 0), Math.max(4, maxHistoryMessages || 20))} 条 · 约{' '}
            {estimateTokens(
              messages
                .slice(-Math.max(4, maxHistoryMessages || 20))
                .map((message) => message.content)
                .join('\n') + (input.trim() ? `\n${input}` : '')
            )}{' '}
            tokens
          </span>
          <div className="chat-composer-actions">
            {streaming ? (
              <button
                type="button"
                className="btn chat-stop"
                onClick={() => void handleStop()}
                disabled={stopping}
                title="停止生成"
              >
                {stopping ? '停止中…' : '停止'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary chat-send"
              onClick={() => void handleSend()}
              disabled={disabled || streaming || !input.trim()}
            >
              {streaming ? '回复中…' : '发送'}
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
