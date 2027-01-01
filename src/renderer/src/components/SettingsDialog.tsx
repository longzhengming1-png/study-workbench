import { useEffect, useState, type FormEvent } from 'react'
import {
  GUIDANCE_LABELS,
  GUIDANCE_LEVELS,
  type GuidanceLevel,
  type PublicConfig,
  type TestConnectionResult
} from '../../../shared/types'
import { APP_VERSION } from '../../../shared/version'
import { errorMessage } from '../lib/utils'

interface Props {
  config: PublicConfig
  onClose: () => void
  onSaved: (config: PublicConfig) => void
  onDataRestored: () => void
}

const API_URL_PRESETS = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { label: '通义千问（兼容模式）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { label: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4' },
  { label: '月之暗面 Kimi', url: 'https://api.moonshot.cn/v1' },
  { label: '硅基流动 SiliconFlow', url: 'https://api.siliconflow.cn/v1' },
  { label: '火山方舟', url: 'https://ark.cn-beijing.volces.com/api/v3' }
]

export default function SettingsDialog({
  config,
  onClose,
  onSaved,
  onDataRestored
}: Props): React.JSX.Element {
  const [baseUrl, setBaseUrl] = useState(config.baseUrl)
  const [model, setModel] = useState(config.model)
  const [apiKey, setApiKey] = useState('')
  const [guidanceLevel, setGuidanceLevel] = useState<GuidanceLevel>(config.guidanceLevel)
  const [timeoutSec, setTimeoutSec] = useState(String(config.timeoutSec))
  const [temperature, setTemperature] = useState(String(config.temperature ?? 0.7))
  const [maxHistoryMessages, setMaxHistoryMessages] = useState(String(config.maxHistoryMessages ?? 20))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [dataBusy, setDataBusy] = useState(false)
  const [dataMessage, setDataMessage] = useState('')

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy && !testing && !dataBusy) onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, testing, dataBusy, onClose])

  const handleSubmit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    if (busy) return
    if (!config.hasApiKey && !apiKey.trim()) {
      setError('请填写 API Key')
      return
    }
    const timeoutNumber = Number(timeoutSec)
    if (!Number.isInteger(timeoutNumber) || timeoutNumber < 10 || timeoutNumber > 600) {
      setError('超时时间需要是 10 到 600 之间的整数（秒）')
      return
    }
    const temperatureNumber = Number(temperature)
    if (!Number.isFinite(temperatureNumber) || temperatureNumber < 0 || temperatureNumber > 2) {
      setError('温度需要是 0 到 2 之间的数字（例如 0.7）')
      return
    }
    const historyNumber = Number(maxHistoryMessages)
    if (!Number.isInteger(historyNumber) || historyNumber < 4 || historyNumber > 100) {
      setError('历史消息条数需要是 4 到 100 之间的整数')
      return
    }
    setBusy(true)
    setError('')
    try {
      const saved = await window.api.saveConfig({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
        timeoutSec: timeoutNumber,
        guidanceLevel,
        temperature: temperatureNumber,
        maxHistoryMessages: historyNumber
      })
      onSaved(saved)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const handleTest = async (): Promise<void> => {
    if (testing) return
    if (!baseUrl.trim() || !model.trim()) {
      setTestResult({ ok: false, message: '请先填写 API 地址和模型名称' })
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await window.api.testConnection({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim() || undefined
      })
      setTestResult(result)
    } catch (err) {
      setTestResult({ ok: false, message: errorMessage(err) })
    } finally {
      setTesting(false)
    }
  }

  const handleExport = async (): Promise<void> => {
    if (dataBusy) return
    setDataBusy(true)
    setDataMessage('')
    try {
      const result = await window.api.exportBackup()
      setDataMessage(result ? `已导出备份：${result.path}` : '已取消导出')
    } catch (err) {
      setDataMessage(`导出失败：${errorMessage(err)}`)
    } finally {
      setDataBusy(false)
    }
  }

  const handleImport = async (): Promise<void> => {
    if (dataBusy) return
    setDataBusy(true)
    setDataMessage('')
    try {
      const result = await window.api.importBackup()
      if (result.restored) {
        setDataMessage(`${result.message}，正在重新加载…`)
        onDataRestored()
      } else {
        setDataMessage(result.message)
      }
    } catch (err) {
      setDataMessage(`导入失败：${errorMessage(err)}`)
    } finally {
      setDataBusy(false)
    }
  }

  const handleOpenDataDir = async (): Promise<void> => {
    try {
      await window.api.openDataDir()
    } catch (err) {
      setDataMessage(`打开数据目录失败：${errorMessage(err)}`)
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal settings-modal" onSubmit={handleSubmit} role="dialog" aria-modal="true" aria-label="设置">
        <div className="modal-header">
          <div>
            <h2>{config.configured ? '模型设置' : '首次配置'}</h2>
            <p className="modal-hint">
              {config.configured
                ? '修改后点击保存立即生效。API Key 留空表示保持不变。'
                : '需要先配置一个支持图片输入的 OpenAI 兼容模型，才能使用 AI 引导。'}
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>

        <div className="modal-body form-body">
          <label className="field">
            <span className="field-label">API 地址</span>
            <input
              className="text-input"
              type="text"
              list="api-url-presets"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder="例如 https://api.openai.com/v1"
              autoFocus
              spellCheck={false}
            />
            <datalist id="api-url-presets">
              {API_URL_PRESETS.map((preset) => (
                <option key={preset.url} value={preset.url} label={preset.label} />
              ))}
            </datalist>
            <span className="field-hint">通常以 /v1 等版本路径结尾；程序会自动拼接 /chat/completions。可在下拉中选择常用服务地址。</span>
          </label>

          <label className="field">
            <span className="field-label">模型名称</span>
            <input
              className="text-input"
              type="text"
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="必须支持图片输入，例如 gpt-4o-mini / qwen-vl-max 等"
              spellCheck={false}
            />
          </label>

          <label className="field">
            <span className="field-label">API Key</span>
            <input
              className="text-input"
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={config.hasApiKey ? '已保存，留空则保持不变' : '请输入 API Key'}
              autoComplete="off"
            />
            <span className="field-hint">API Key 通过系统加密保存在本机，不会回显，也不会提交到代码库。</span>
          </label>

          <div className="field-row">
            <label className="field">
              <span className="field-label">引导强度</span>
              <select
                className="text-input"
                data-setting="guidanceLevel"
                value={guidanceLevel}
                onChange={(event) => setGuidanceLevel(event.target.value as GuidanceLevel)}
              >
                {GUIDANCE_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {GUIDANCE_LABELS[level]}
                  </option>
                ))}
              </select>
              <span className="field-hint">提示级：只提问和小提示；步骤级：每次推进一小步；讲解级：可完整讲思路与选项。</span>
            </label>

            <label className="field field-timeout">
              <span className="field-label">超时时间（秒）</span>
              <input
                className="text-input"
                data-setting="timeoutSec"
                type="number"
                min={10}
                max={600}
                step={1}
                value={timeoutSec}
                onChange={(event) => setTimeoutSec(event.target.value)}
              />
              <span className="field-hint">10–600 秒，默认 120 秒。</span>
            </label>
          </div>

          <div className="field-row">
            <label className="field">
              <span className="field-label">温度（0–2）</span>
              <input
                className="text-input"
                data-setting="temperature"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                onChange={(event) => setTemperature(event.target.value)}
              />
              <span className="field-hint">默认 0.7；越低越稳定，越高越发散。蒸馏切题/做题固定使用 0.2。</span>
            </label>
            <label className="field">
              <span className="field-label">上下文历史消息上限</span>
              <input
                className="text-input"
                data-setting="maxHistoryMessages"
                type="number"
                min={4}
                max={100}
                step={1}
                value={maxHistoryMessages}
                onChange={(event) => setMaxHistoryMessages(event.target.value)}
              />
              <span className="field-hint">4–100 条，默认 20；只携带最近 N 条，避免上下文过长。</span>
            </label>
          </div>

          <div className="test-row">
            <button type="button" className="btn" onClick={() => void handleTest()} disabled={testing || busy}>
              {testing ? '测试中…' : '测试连接'}
            </button>
            {testResult ? (
              <span className={`test-result ${testResult.ok ? 'ok' : 'fail'}`}>{testResult.message}</span>
            ) : (
              <span className="field-hint">用一条最小文本请求验证地址、模型和密钥（需要能联网）。</span>
            )}
          </div>

          <div className="settings-data-section">
            <div className="settings-section-title">数据与备份</div>
            <div className="data-actions">
              <button type="button" className="btn btn-small" onClick={() => void handleExport()} disabled={dataBusy}>
                导出备份
              </button>
              <button type="button" className="btn btn-small" onClick={() => void handleImport()} disabled={dataBusy}>
                导入备份
              </button>
              <button type="button" className="btn btn-small" onClick={() => void handleOpenDataDir()}>
                打开数据目录
              </button>
            </div>
            <span className="field-hint">
              备份 ZIP 包含数据库、题目图片和非敏感配置，不包含 API Key；导入会覆盖当前数据（会再次确认）。
            </span>
            {dataMessage ? <div className="data-message">{dataMessage}</div> : null}
          </div>

          <div className="field-hint">
            每次对话最多携带最近 {maxHistoryMessages || '20'} 条消息与当前题目图片，避免上下文过长；输入框下方会显示粗略 token 估算。
          </div>
        </div>

        <div className="modal-footer">
          {error ? (
            <span className="inline-error">{error}</span>
          ) : (
            <span className="footer-tip">学习工作台 V{APP_VERSION} 正式版 · 运行时调用的模型与写代码用的模型无关。</span>
          )}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? '保存中…' : '保存设置'}
          </button>
        </div>
      </form>
    </div>
  )
}
