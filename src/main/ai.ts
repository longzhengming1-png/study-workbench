import type {
  ChatMessage,
  ContinuationCheckResult,
  DistillBox,
  DistillCardDraft,
  DistillPageResult,
  DistillPageType,
  GuidanceLevel,
  KnowledgeExtractResult,
  NormalizedBBox
} from '../shared/types'

const COMMON_RULES = `通用要求：
1. 只围绕当前题目和用户的问题作答，不编造题目中没有的信息；
2. 如果用户答错或卡住，指出卡住的地方，给出一小步提示或问题，而不是直接替用户完成；
3. 语气简洁、耐心、鼓励，使用中文；
4. 适当使用 Markdown 排版；公式使用 LaTeX，行内公式用 $...$，独立公式用 $$...$$；
5. 每次只聚焦一个关键点，避免一次性输出大段无关内容。`

const GUIDANCE_PROMPTS: Record<GuidanceLevel, string> = {
  hint: `你是一位高中学习引导助手，用户是一名高二学生。当前引导强度是【提示级】。
请尽量少给信息：只给方向性提示或提出关键问题，不直接给出最终答案、完整解题步骤、公式代入过程或最终选项；每次只给一个提示或一个问题，等学生思考并回应后再继续。
${COMMON_RULES}`,
  step: `你是一位高中学习引导助手，用户是一名高二学生。当前引导强度是【步骤级】。
请从零开始一步步引导，每次只推进一小步：可以给出当前这一小步需要的知识点或思路，但把结论留给学生；不直接给出最终答案、最终选项或完整解答；每次只问一个关键问题，提问确认学生理解后再继续。
${COMMON_RULES}`,
  full: `你是一位高中学习引导助手，用户是一名高二学生。当前引导强度是【讲解级】。
学生需要完整讲解时，请把本题涉及的知识点、关键推理步骤、每个选项的判断与理由讲清楚，并指出易错点；最后用一小段话总结方法。讲解要清晰、分点、便于理解。
${COMMON_RULES}`
}

export function buildSystemPrompt(level: GuidanceLevel = 'step', extraContext?: string): string {
  const base = GUIDANCE_PROMPTS[level] ?? GUIDANCE_PROMPTS.step
  const extra = (extraContext ?? '').trim()
  if (!extra) return base
  return `${base}

用户重点标记的知识卡（代表他的薄弱点或重点关注内容）。请结合当前题目，在不偏离当前问题的前提下优先讲解这些点，必要时主动提醒：
${extra}`
}

/** 兼容旧引用：默认步骤级引导提示词 */
export const SYSTEM_PROMPT = buildSystemPrompt('step')

interface ChatCompletionContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string }
}

interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatCompletionContentPart[]
}

export interface StreamChatOptions {
  baseUrl: string
  apiKey: string
  model: string
  messages: ChatMessage[]
  imageDataUrl: string
  guidanceLevel?: GuidanceLevel
  extraContext?: string
  temperature?: number
  onDelta: (delta: string) => void
  signal?: AbortSignal
}

/** 拼接 OpenAI 兼容的 chat/completions 地址 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  try {
    const url = new URL(trimmed)
    if (!url.pathname || url.pathname === '/') {
      return `${trimmed}/v1/chat/completions`
    }
  } catch {
    // 交给后面的拼接逻辑，让请求阶段报出明确错误
  }
  return `${trimmed}/chat/completions`
}

export function buildOpenAiMessages(
  messages: ChatMessage[],
  imageDataUrl: string,
  guidanceLevel: GuidanceLevel = 'step',
  extraContext?: string
): ChatCompletionMessage[] {
  const result: ChatCompletionMessage[] = [
    { role: 'system', content: buildSystemPrompt(guidanceLevel, extraContext) }
  ]
  const lastIndex = messages.length - 1
  messages.forEach((message, index) => {
    if (index === lastIndex && message.role === 'user') {
      result.push({
        role: 'user',
        content: [
          { type: 'text', text: message.content },
          { type: 'image_url', image_url: { url: imageDataUrl } }
        ]
      })
    } else {
      result.push({ role: message.role, content: message.content })
    }
  })
  return result
}

function extractContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && 'text' in part) {
          const text = (part as { text?: unknown }).text
          return typeof text === 'string' ? text : ''
        }
        return ''
      })
      .join('')
  }
  return ''
}

function extractDeltaFromEvent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const choice = choices[0] as {
    delta?: { content?: unknown }
    message?: { content?: unknown }
    text?: unknown
  }
  if (choice.delta && choice.delta.content !== undefined) return extractContent(choice.delta.content)
  if (choice.message && choice.message.content !== undefined) return extractContent(choice.message.content)
  if (typeof choice.text === 'string') return choice.text
  return ''
}

/**
 * 发起 OpenAI 兼容的流式对话请求，逐段回调 onDelta，返回完整文本。
 * 同时兼容少数忽略 stream=true 而直接返回 JSON 的服务。
 */
export async function streamChat(options: StreamChatOptions): Promise<string> {
  const { baseUrl, apiKey, model, messages, imageDataUrl, guidanceLevel, extraContext, temperature, onDelta, signal } =
    options
  const url = buildChatCompletionsUrl(baseUrl)

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: buildOpenAiMessages(messages, imageDataUrl, guidanceLevel, extraContext),
        stream: true,
        ...(temperature !== undefined ? { temperature } : {})
      }),
      signal
    })
  } catch (error) {
    if (signal?.aborted) {
      const aborted = new Error('请求已取消')
      aborted.name = 'AbortError'
      throw aborted
    }
    throw new Error(`无法连接 AI 服务：${error instanceof Error ? error.message : String(error)}`)
  }

  if (!response.ok) {
    let detail = ''
    try {
      detail = (await response.text()).slice(0, 400)
    } catch {
      detail = ''
    }
    throw new Error(`AI 接口返回错误（${response.status}）${detail ? `：${detail}` : ''}`)
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const json = (await response.json()) as unknown
    const text = extractDeltaFromEvent(json)
    if (text) onDelta(text)
    return text
  }

  if (!response.body) throw new Error('AI 返回了空的响应体')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let fullText = ''
  let finished = false

  const handleEventBlock = (rawBlock: string): void => {
    const block = rawBlock.replace(/\r\n/g, '\n')
    const dataLines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
    if (dataLines.length === 0) return
    const payload = dataLines.join('\n').trim()
    if (!payload) return
    if (payload === '[DONE]') {
      finished = true
      return
    }
    try {
      const parsed = JSON.parse(payload) as { error?: { message?: string } }
      if (parsed.error) {
        throw new Error(parsed.error.message ?? 'AI 服务返回错误')
      }
      const delta = extractDeltaFromEvent(parsed)
      if (delta) {
        fullText += delta
        onDelta(delta)
      }
    } catch (error) {
      if (error instanceof SyntaxError) return
      throw error
    }
  }

  try {
    while (!finished) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = buffer.replace(/\r\n/g, '\n')
      let separatorIndex = buffer.indexOf('\n\n')
      while (separatorIndex !== -1 && !finished) {
        const block = buffer.slice(0, separatorIndex)
        buffer = buffer.slice(separatorIndex + 2)
        handleEventBlock(block)
        separatorIndex = buffer.indexOf('\n\n')
      }
    }
    if (!finished && buffer.trim()) {
      handleEventBlock(buffer)
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      // 忽略取消时的异常
    }
  }

  if (!fullText.trim()) {
    throw new Error('AI 没有返回任何内容，请检查模型是否支持图片输入')
  }
  return fullText
}

export interface TestConnectionOptions {
  baseUrl: string
  apiKey: string
  model: string
  signal?: AbortSignal
}

/** 用一条最小文本请求验证 API 地址、模型与密钥是否可用 */
export async function testConnection(options: TestConnectionOptions): Promise<number> {
  const startedAt = Date.now()
  const url = buildChatCompletionsUrl(options.baseUrl)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey}`
      },
      body: JSON.stringify({
        model: options.model,
        messages: [{ role: 'user', content: '请只回复：OK' }],
        stream: false
      }),
      signal: options.signal
    })
  } catch (error) {
    if (options.signal?.aborted) throw new Error('连接测试超时')
    throw new Error(`无法连接 AI 服务：${error instanceof Error ? error.message : String(error)}`)
  }

  if (!response.ok) {
    let detail = ''
    try {
      detail = (await response.text()).slice(0, 300)
    } catch {
      detail = ''
    }
    throw new Error(`连接失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
  }

  let text = ''
  try {
    const json = (await response.json()) as unknown
    text = extractDeltaFromEvent(json)
  } catch {
    // 某些服务返回非 JSON，只要状态码 200 也认为连通
  }
  if (!text.trim()) throw new Error('接口返回成功，但没有返回任何内容，请确认模型是否可用')
  return Date.now() - startedAt
}

const KNOWLEDGE_CARD_SYSTEM_PROMPT = `你是一位高中学习知识卡整理助手。请根据提供的题目图片与题目背景（选项判断、错因记录、对话片段），整理出 1 到 2 张结构化知识卡。

每张知识卡包含：
- title：简短标题（15 字以内，指向具体知识点、方法或易错点）
- content：Markdown 文本，至少包含「适用信号」「做法」「易错点」三个小标题；内容具体、可复习，不要空泛。

只输出 JSON，不要使用代码围栏，也不要输出额外解释。格式：
{"cards":[{"title":"...","content":"..."}]}

要求：只整理与当前题目相关的知识，不要编造题目中不存在的信息；如果题目信息不足，可只输出 1 张知识卡。`

export interface GenerateCardsOptions {
  baseUrl: string
  apiKey: string
  model: string
  imageDataUrl: string
  contextText: string
  signal?: AbortSignal
}

function parseCardsFromContent(text: string): Array<{ title: string; content: string }> {
  let cleaned = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(cleaned)
  if (fence) cleaned = fence[1].trim()
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first !== -1 && last > first) cleaned = cleaned.slice(first, last + 1)

  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    throw new Error('AI 返回的知识卡不是有效 JSON，请重试')
  }
  const rawCards = (parsed as { cards?: unknown })?.cards
  if (!Array.isArray(rawCards) || rawCards.length === 0) {
    throw new Error('AI 没有返回知识卡内容，请重试')
  }
  const cards = rawCards
    .map((item) => {
      const record = item as { title?: unknown; content?: unknown }
      return {
        title: String(record?.title ?? '').trim(),
        content: String(record?.content ?? '').trim()
      }
    })
    .filter((card) => card.title && card.content)
    .slice(0, 3)
  if (cards.length === 0) throw new Error('AI 返回的知识卡缺少标题或内容，请重试')
  return cards
}

export async function generateKnowledgeCards(
  options: GenerateCardsOptions
): Promise<Array<{ title: string; content: string }>> {
  const url = buildChatCompletionsUrl(options.baseUrl)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey}`
      },
      body: JSON.stringify({
        model: options.model,
        stream: false,
        messages: [
          { role: 'system', content: KNOWLEDGE_CARD_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `请为下面这道题整理知识卡。题目背景：\n${options.contextText || '（暂无额外背景）'}`
              },
              { type: 'image_url', image_url: { url: options.imageDataUrl } }
            ]
          }
        ]
      }),
      signal: options.signal
    })
  } catch (error) {
    if (options.signal?.aborted) throw new Error('生成知识卡超时，请稍后重试')
    throw new Error(`无法连接 AI 服务：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    let detail = ''
    try {
      detail = (await response.text()).slice(0, 300)
    } catch {
      detail = ''
    }
    throw new Error(`AI 接口返回错误（${response.status}）${detail ? `：${detail}` : ''}`)
  }
  let json: unknown
  try {
    json = await response.json()
  } catch {
    throw new Error('AI 返回了无法解析的响应')
  }
  const content = extractDeltaFromEvent(json)
  if (!content.trim()) throw new Error('AI 没有返回知识卡内容，请重试')
  return parseCardsFromContent(content)
}

// ===== 蒸馏台：整页切题与 AI 做题/分类 =====

export const SEGMENT_SYSTEM_PROMPT = `你是高中学习资料的整页切题助手。请仔细阅读整页图片，找出页面上的每一道题，并只返回严格 JSON（不要 Markdown 代码围栏、不要任何额外解释）。

规则：
1. 只框真正的题目。忽略页眉、页脚、页码、栏目广告、纯答案栏；如果整页是知识讲解/目录/答案页，questions 返回空数组。
2. 每道题只返回一个 bbox：[x0, y0, x1, y1]，使用归一化坐标 0–1000（左上角 0,0，右下角 1000,1000）。框要覆盖该题的题干、所有选项以及题图/图表/装置图，不要截断文字，四周留少量空白；不要把两道不同的题合进一个框。
3. 按阅读顺序排列：从上到下，双栏页面先左栏后右栏。每道题都要有框，包括跨页残题（只框本页上实际存在的部分，不要补全缺失内容）。
4. 如果页面最下方或最上方有被拆分到相邻页的残题，也要单独给框，并在 note 中说明（例如“第 2 题可能延续到下一页”）。
5. 给出你的初步分类：subject（学科）、knowledgePoint（具体考点，如“原电池”“沉淀溶解平衡”）、questionType（选择题/填空题/解答题/实验题/计算题/证明题/其他）、difficulty（1–5，1 最易，5 最难）、confidence（0–1）。
6. 最多 20 题。不确定的题也要给框，但 confidence 调低。
7. pageType 只能是 question | knowledge | answer | other。

只输出以下结构：
{"pageType":"question","questions":[{"number":"12","bbox":[x0,y0,x1,y1],"subject":"化学","knowledgePoint":"原电池","questionType":"选择题","difficulty":3,"confidence":0.85}],"note":""}`

export const DISTILL_ANALYZE_SYSTEM_PROMPT = `你是一位高中学科解题与知识整理助手。请阅读题目图片，完成下面四件事，并只返回严格 JSON（不要 Markdown 代码围栏、不要额外解释）。

1. 分类：subject（学科）、knowledgePoint（具体考点）、questionType（选择题/填空题/解答题/实验题/计算题/证明题/其他）、difficulty（1–5）。
2. 认真把这道题做一遍：给出最终答案 answer；给出可读的解题思路 strategy（说明“这道题应该怎么想、关键突破口是什么”，不要写空泛套话）；分步解答 steps（字符串数组，每步写清推理或计算）；易错点 pitfalls（字符串数组）。
3. 提炼 1–2 张知识卡 knowledgeCards：[{"title":"...","content":"..."}]，content 使用 Markdown，包含「适用信号」「做法」「易错点」，要具体、可复习。
4. 题目含图表/装置图时，必须结合图中信息作答；如果图片看不清或信息不足，降低 confidence，并在 pitfalls 中说明不确定处；严禁编造图中不存在的细节。

如果题目涉及跨页残片，请把可见部分当作完整题意来推理；若题意明显不完整，请降低 confidence 并指出缺失部分。

只输出以下 JSON：
{"subject":"化学","knowledgePoint":"原电池","questionType":"选择题","difficulty":3,"answer":"B","strategy":"先判断装置类型，再比较电极反应……","steps":["第一步……","第二步……"],"pitfalls":["容易忽略……"],"knowledgeCards":[{"title":"原电池正负极判断","content":"### 适用信号\\n……"}],"confidence":0.85}`

interface JsonCompletionOptions {
  baseUrl: string
  apiKey: string
  model: string
  system: string
  userContent: string | Array<Record<string, unknown>>
  signal?: AbortSignal
  label: string
}

async function requestJsonCompletion(options: JsonCompletionOptions): Promise<string> {
  const url = buildChatCompletionsUrl(options.baseUrl)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey}`
      },
      body: JSON.stringify({
        model: options.model,
        stream: false,
        temperature: 0.2,
        messages: [
          { role: 'system', content: options.system },
          {
            role: 'user',
            content:
              typeof options.userContent === 'string'
                ? options.userContent
                : [
                    { type: 'text', text: options.userContent[0]?.text ?? '' },
                    ...options.userContent.slice(1)
                  ]
          }
        ]
      }),
      signal: options.signal
    })
  } catch (error) {
    if (options.signal?.aborted) {
      const aborted = new Error('请求已取消')
      aborted.name = 'AbortError'
      throw aborted
    }
    const cause = (error as { cause?: { code?: string } })?.cause?.code
    throw new Error(`无法连接 AI 服务：${cause || (error instanceof Error ? error.message : String(error))}`)
  }

  if (!response.ok) {
    let detail = ''
    try {
      detail = (await response.text()).slice(0, 500)
    } catch {
      detail = ''
    }
    throw new Error(`AI 接口返回错误（${response.status}）${detail ? `：${detail}` : ''}`)
  }
  let json: unknown
  try {
    json = await response.json()
  } catch {
    throw new Error('AI 返回了无法解析的响应')
  }
  const text = extractDeltaFromEvent(json)
  if (!text.trim()) throw new Error(`${options.label}：AI 返回成功，但内容为空，请确认模型是否可用`)
  return text
}

function parseJsonLoose(text: string, label: string): unknown {
  let cleaned = String(text || '').trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(cleaned)
  if (fence) cleaned = fence[1].trim()
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first !== -1 && last > first) cleaned = cleaned.slice(first, last + 1)
  try {
    return JSON.parse(cleaned)
  } catch {
    throw new Error(`${label}：AI 返回的不是合法 JSON，请重试（或换一个更擅长结构化输出的模型）`)
  }
}

/** 将模型返回的坐标归一化到 0–1；支持 [x0,y0,x1,y1]、[x0,y0,x1,y1] 的 0–1000 坐标或对象形式 */
export function normalizeBbox(raw: unknown): NormalizedBBox | null {
  let x0: number
  let y0: number
  let x1: number
  let y1: number
  if (Array.isArray(raw) && raw.length === 4) {
    ;[x0, y0, x1, y1] = raw.map((value) => Number(value))
  } else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    if ('x0' in record && 'y0' in record && 'x1' in record && 'y1' in record) {
      x0 = Number(record.x0)
      y0 = Number(record.y0)
      x1 = Number(record.x1)
      y1 = Number(record.y1)
    } else if ('x' in record && 'y' in record && 'w' in record && 'h' in record) {
      x0 = Number(record.x)
      y0 = Number(record.y)
      x1 = x0 + Number(record.w)
      y1 = y0 + Number(record.h)
    } else if ('x' in record && 'y' in record && 'width' in record && 'height' in record) {
      x0 = Number(record.x)
      y0 = Number(record.y)
      x1 = x0 + Number(record.width)
      y1 = y0 + Number(record.height)
    } else {
      return null
    }
  } else {
    return null
  }
  if (![x0, y0, x1, y1].every((value) => Number.isFinite(value))) return null
  // 同时兼容 0–1 与 0–1000 两种归一化写法
  if (Math.max(x0, y0, x1, y1) <= 1.5) {
    x0 *= 1000
    y0 *= 1000
    x1 *= 1000
    y1 *= 1000
  }
  if (x1 < x0) [x0, x1] = [x1, x0]
  if (y1 < y0) [y0, y1] = [y1, y0]
  x0 = Math.max(0, Math.min(1000, x0))
  y0 = Math.max(0, Math.min(1000, y0))
  x1 = Math.max(0, Math.min(1000, x1))
  y1 = Math.max(0, Math.min(1000, y1))
  if (x1 - x0 < 30 || y1 - y0 < 20) return null
  return [x0 / 1000, y0 / 1000, x1 / 1000, y1 / 1000]
}

function normalizeAiDifficulty(value: unknown): number | null {
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  return Math.max(1, Math.min(5, Math.round(num)))
}

function toTextList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean)
  if (typeof value === 'string' && value.trim()) return [value.trim()]
  return []
}

export interface SegmentPageOptions {
  baseUrl: string
  apiKey: string
  model: string
  imageDataUrl: string
  pageNumber: number
  subjectHint?: string
  signal?: AbortSignal
}

export async function segmentDistillPage(options: SegmentPageOptions): Promise<DistillPageResult> {
  const pageNumber = Number(options.pageNumber) || 1
  const subjectHint = String(options.subjectHint ?? '').trim()
  const content = await requestJsonCompletion({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    model: options.model,
    system: SEGMENT_SYSTEM_PROMPT,
    userContent: [
      {
        type: 'text',
        text: `这是第 ${pageNumber} 页。${subjectHint ? `资料/学科提示：${subjectHint}。` : ''}请识别整页的题目、给出真实裁剪框，并输出 JSON。`
      },
      { type: 'image_url', image_url: { url: options.imageDataUrl } }
    ],
    signal: options.signal,
    label: '切题'
  })
  const parsed = parseJsonLoose(content, '切题') as Record<string, unknown>
  const rawPageType = String(parsed?.pageType ?? 'other')
  const pageType: DistillPageType =
    rawPageType === 'question' || rawPageType === 'knowledge' || rawPageType === 'answer' || rawPageType === 'other'
      ? rawPageType
      : 'other'
  const rawQuestions = Array.isArray(parsed?.questions) ? (parsed.questions as unknown[]) : []
  const questions: DistillBox[] = []
  for (const item of rawQuestions.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const rawBbox = record.bbox ?? record.bboxes ?? null
    const bboxInput =
      Array.isArray(rawBbox) && rawBbox.length > 0 && Array.isArray(rawBbox[0]) ? rawBbox[0] : rawBbox
    const bbox = normalizeBbox(bboxInput)
    if (!bbox) continue
    const confidenceRaw = Number(record.confidence)
    questions.push({
      number: String(record.number ?? '').trim(),
      bbox,
      subject: String(record.subject ?? '').trim(),
      knowledgePoint: String(record.knowledgePoint ?? '').trim(),
      questionType: String(record.questionType ?? '').trim(),
      difficulty: normalizeAiDifficulty(record.difficulty),
      confidence: Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0.6
    })
  }
  questions.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0])
  return {
    pageType,
    note: String(parsed?.note ?? '').trim(),
    questions
  }
}

export interface AnalyzeDistillOptions {
  baseUrl: string
  apiKey: string
  model: string
  imageDataUrls: string[]
  subjectHint?: string
  questionNo?: string
  signal?: AbortSignal
}

export interface AnalyzeDistillResult {
  subject: string
  knowledgePoint: string
  questionType: string
  difficulty: number | null
  answer: string
  strategy: string
  steps: string[]
  pitfalls: string[]
  knowledgeCards: DistillCardDraft[]
  confidence: number
}

export async function analyzeDistilledQuestion(options: AnalyzeDistillOptions): Promise<AnalyzeDistillResult> {
  const images = (options.imageDataUrls ?? []).filter(
    (url) => typeof url === 'string' && url.startsWith('data:image/')
  )
  if (images.length === 0) throw new Error('缺少题目图片')
  const userContent: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: `资料学科提示：${String(options.subjectHint ?? '').trim() || '未指定'}。题目编号：${String(
        options.questionNo ?? ''
      ).trim() || '未知'}。请完成分类、解题，并输出 JSON。`
    },
    ...images.map((url) => ({ type: 'image_url', image_url: { url } }))
  ]
  const content = await requestJsonCompletion({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    model: options.model,
    system: DISTILL_ANALYZE_SYSTEM_PROMPT,
    userContent,
    signal: options.signal,
    label: 'AI 做题'
  })
  const parsed = parseJsonLoose(content, 'AI 做题') as Record<string, unknown>
  const rawCards = Array.isArray(parsed?.knowledgeCards) ? (parsed.knowledgeCards as unknown[]) : []
  const knowledgeCards: DistillCardDraft[] = rawCards
    .map((item) => {
      const card = (item ?? {}) as Record<string, unknown>
      return { title: String(card.title ?? '').trim(), content: String(card.content ?? '').trim() }
    })
    .filter((card) => card.title || card.content)
    .slice(0, 4)
  const confidenceRaw = Number(parsed?.confidence)
  const result: AnalyzeDistillResult = {
    subject: String(parsed?.subject ?? '').trim(),
    knowledgePoint: String(parsed?.knowledgePoint ?? '').trim(),
    questionType: String(parsed?.questionType ?? '').trim(),
    difficulty: normalizeAiDifficulty(parsed?.difficulty),
    answer: String(parsed?.answer ?? '').trim(),
    strategy: String(parsed?.strategy ?? '').trim(),
    steps: toTextList(parsed?.steps),
    pitfalls: toTextList(parsed?.pitfalls),
    knowledgeCards,
    confidence: Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0.7
  }
  if (!result.answer && result.steps.length === 0) {
    throw new Error('AI 没有给出答案或解题步骤，请重试')
  }
  return result
}

// ===== 自动跨页合并：判断相邻两页的「上一页最后一题」与「下一页第一题」是否为同一题被拆开 =====

export const CONTINUATION_SYSTEM_PROMPT = `你是高中学习资料的跨页续题判定助手。你会收到同一份资料相邻两页的整页照片：图1 = 第 p 页，图2 = 第 p+1 页。

你的任务：判断【第 p 页最下方的那道题】与【第 p+1 页最上方的那道题】是不是同一道题被分到了两页的两半，而不是两道不同的题。

判断依据（按重要性）：
1. 看第 p+1 页顶部是否出现新的题号（如“3.”“例4”“第5题”“(2)”式的大题号）或完整的新题干：有明确新题号/新题干 → 通常是两道题，sameQuestion=false。
2. 看第 p 页底部那道题是否明显没结束：句子断在半句、选项只列了一部分、设问/计算/图表未完成；而第 p+1 页顶部直接从选项、公式、句子、设问或图表继续写，且没有新题号 → 很可能是同一题，sameQuestion=true。
3. 看内容是否自然衔接：上一页的化学方程式/物理过程/实验装置/设问在下一页继续；同一道大题的多个小问（(1)(2)(3)）与同一个题干延续，属于同一道题（应合并）。
4. 不要把“两道相邻但各自完整的选择题”误合并；不要因为两题考点相同、排版相近或只是靠得近就合并。
5. 不要根据页眉/页脚/页码/水印判断为同一题；如果看不清、被截断、或无法确定，判 sameQuestion=false 并降低 confidence。
6. 只依据图片中能看到的真实内容，不要编造。

只输出严格 JSON（不要 Markdown 代码围栏、不要任何额外解释）：
{"sameQuestion":true,"confidence":0.86,"reason":"简短理由，说明依据：是否有新题号、句子/选项/设问是否接续","suggestedKnowledgePoint":"可选：合并后建议的知识点（10字以内）"}

字段说明：
- sameQuestion：布尔值 true/false
- confidence：0–1 的数字，表示你对自己判断的把握
- reason：不超过 80 字的中文理由
- suggestedKnowledgePoint：可省略；仅当能明确判断考点时填写`

export interface ContinuationCheckOptions {
  baseUrl: string
  apiKey: string
  model: string
  fromPageNumber: number
  prevImageDataUrl: string
  nextImageDataUrl: string
  prevKnowledgePoint?: string
  nextKnowledgePoint?: string
  prevPageNote?: string | null
  nextPageNote?: string | null
  signal?: AbortSignal
}

export async function checkDistillContinuation(
  options: ContinuationCheckOptions
): Promise<ContinuationCheckResult> {
  const fromPageNumber = Number(options.fromPageNumber) || 1
  const toPageNumber = fromPageNumber + 1
  if (!String(options.prevImageDataUrl || '').startsWith('data:image/')) throw new Error('缺少上一页图片')
  if (!String(options.nextImageDataUrl || '').startsWith('data:image/')) throw new Error('缺少下一页图片')
  const prevNote = String(options.prevPageNote ?? '').trim()
  const nextNote = String(options.nextPageNote ?? '').trim()
  const prevKp = String(options.prevKnowledgePoint ?? '').trim()
  const nextKp = String(options.nextKnowledgePoint ?? '').trim()
  const userText = [
    `图1是第 ${fromPageNumber} 页的整页照片；图2是第 ${toPageNumber} 页的整页照片。`,
    `请重点比较：第 ${fromPageNumber} 页最下方的那道题（上一页的最后一题，可能是没写完的题干/选项/计算/图表）与第 ${toPageNumber} 页最上方的那道题（下一页的第一道题）。`,
    prevNote ? `上一页切题备注：${prevNote}` : '',
    nextNote ? `下一页切题备注：${nextNote}` : '',
    prevKp ? `上一页最后一题的初步考点：${prevKp}` : '',
    nextKp ? `下一页第一题的初步考点：${nextKp}` : '',
    '请判断它们是不是同一道题被分到两页的两半，并输出 JSON。'
  ]
    .filter(Boolean)
    .join('\n')
  const content = await requestJsonCompletion({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    model: options.model,
    system: CONTINUATION_SYSTEM_PROMPT,
    userContent: [
      { type: 'text', text: userText },
      { type: 'image_url', image_url: { url: options.prevImageDataUrl } },
      { type: 'image_url', image_url: { url: options.nextImageDataUrl } }
    ],
    signal: options.signal,
    label: '跨页续题判定'
  })
  const parsed = parseJsonLoose(content, '跨页续题判定') as Record<string, unknown>
  const raw = parsed?.sameQuestion
  if (raw !== true && raw !== false && raw !== 'true' && raw !== 'false') {
    throw new Error('跨页续题判定：AI 返回缺少 sameQuestion 字段，请重试')
  }
  const sameQuestion = raw === true || raw === 'true'
  const rawConfidence = Number(parsed?.confidence)
  const confidence = Number.isFinite(rawConfidence) ? Math.max(0, Math.min(1, rawConfidence)) : 0
  return {
    sameQuestion,
    confidence,
    reason: String(parsed?.reason ?? '').trim().slice(0, 300),
    suggestedKnowledgePoint: String(parsed?.suggestedKnowledgePoint ?? '').trim().slice(0, 100)
  }
}

// ===== 知识讲解页提炼：从整页知识/笔记照片生成可编辑知识卡草稿 =====

export const KNOWLEDGE_EXTRACT_SYSTEM_PROMPT = `你是高中学习资料的知识提炼助手。你会收到一页知识讲解/笔记/教材页的整页照片，请把它提炼成便于复习的知识卡草稿。

要求：
1. 覆盖本页的主要概念、公式、规律、方法、易错点；公式用 LaTeX（行内 $...$，独立 $$...$$）。
2. 生成 1–4 张知识卡；每张卡 content 使用 Markdown，包含「适用信号」「核心内容」「易错点」等小标题，内容具体、可复习。
3. title 是本页主题（15 字以内）；summary 用 2–4 句话概括本页。
4. 只依据图片中能看到的内容，不要编造；看不清或内容太少时降低 confidence，并在 summary 中说明。

只输出严格 JSON（不要 Markdown 代码围栏、不要额外解释）：
{"title":"本页主题","summary":"本页主要讲了……","cards":[{"title":"知识点标题","content":"### 适用信号\\n……\\n\\n### 核心内容\\n……\\n\\n### 易错点\\n……"}],"confidence":0.85}`

export interface ExtractKnowledgeOptions {
  baseUrl: string
  apiKey: string
  model: string
  imageDataUrl: string
  pageNumber?: number
  subjectHint?: string
  signal?: AbortSignal
}

export async function extractKnowledgeFromPage(options: ExtractKnowledgeOptions): Promise<KnowledgeExtractResult> {
  if (!String(options.imageDataUrl || '').startsWith('data:image/')) throw new Error('缺少知识页图片')
  const pageNumber = Number(options.pageNumber) || 1
  const subjectHint = String(options.subjectHint ?? '').trim()
  const content = await requestJsonCompletion({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    model: options.model,
    system: KNOWLEDGE_EXTRACT_SYSTEM_PROMPT,
    userContent: [
      {
        type: 'text',
        text: `这是第 ${pageNumber} 页知识讲解/笔记页。${subjectHint ? `资料/学科提示：${subjectHint}。` : ''}请提炼本页知识并输出 JSON。`
      },
      { type: 'image_url', image_url: { url: options.imageDataUrl } }
    ],
    signal: options.signal,
    label: '知识页提炼'
  })
  const parsed = parseJsonLoose(content, '知识页提炼') as Record<string, unknown>
  const rawCards = Array.isArray(parsed?.cards) ? (parsed.cards as unknown[]) : []
  const cards = rawCards
    .map((item) => {
      const card = (item ?? {}) as Record<string, unknown>
      return { title: String(card.title ?? '').trim(), content: String(card.content ?? '').trim() }
    })
    .filter((card) => card.title || card.content)
    .slice(0, 6)
  const title = String(parsed?.title ?? '').trim() || `第 ${pageNumber} 页知识提炼`
  const summary = String(parsed?.summary ?? '').trim()
  if (cards.length === 0 && !summary) throw new Error('AI 没有提炼出知识内容，请重试或换更清晰的页面照片')
  const confidenceRaw = Number(parsed?.confidence)
  return {
    title,
    summary,
    cards,
    confidence: Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : 0.7
  }
}
