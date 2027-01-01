import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildChatCompletionsUrl,
  buildOpenAiMessages,
  buildSystemPrompt,
  normalizeBbox,
  segmentDistillPage,
  analyzeDistilledQuestion,
  checkDistillContinuation,
  extractKnowledgeFromPage,
  streamChat,
  testConnection
} from '../src/main/ai.ts'

test('buildChatCompletionsUrl 处理常见 baseUrl 形态', () => {
  assert.equal(
    buildChatCompletionsUrl('https://api.openai.com/v1'),
    'https://api.openai.com/v1/chat/completions'
  )
  assert.equal(
    buildChatCompletionsUrl('https://api.openai.com/v1/'),
    'https://api.openai.com/v1/chat/completions'
  )
  assert.equal(
    buildChatCompletionsUrl('https://api.openai.com'),
    'https://api.openai.com/v1/chat/completions'
  )
  assert.equal(
    buildChatCompletionsUrl('https://example.com/v1/chat/completions'),
    'https://example.com/v1/chat/completions'
  )
  assert.equal(
    buildChatCompletionsUrl('https://example.com/api/v1'),
    'https://example.com/api/v1/chat/completions'
  )
})

test('buildOpenAiMessages 注入引导 system prompt，并只在最后一条用户消息上附带题目图片', () => {
  const messages = buildOpenAiMessages(
    [
      { role: 'user', content: '这题我不会' },
      { role: 'assistant', content: '我们先看题干' },
      { role: 'user', content: '选项 A 为什么不对？' }
    ],
    'data:image/png;base64,AAAA'
  )
  assert.equal(messages[0].role, 'system')
  assert.match(String(messages[0].content), /不直接给出最终答案/)
  assert.equal(messages.length, 4)
  assert.equal(typeof messages[1].content, 'string')
  assert.ok(Array.isArray(messages[3].content))
  assert.equal(messages[3].content[0].type, 'text')
  assert.equal(messages[3].content[1].type, 'image_url')
  assert.equal(messages[3].content[1].image_url.url, 'data:image/png;base64,AAAA')
})

test('streamChat 解析 SSE 并在 JSON 回退模式下工作', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  // SSE 流式
  globalThis.fetch = async () => {
    const encoder = new TextEncoder()
    const chunks = [
      'data: {"choices":[{"delta":{"content":"先看"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"题干"}}]}\r\n\r\n',
      'data: [DONE]\n\n'
    ]
    let index = 0
    const body = new ReadableStream({
      pull(controller) {
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index++]))
        } else {
          controller.close()
        }
      }
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }

  const deltas = []
  const text = await streamChat({
    baseUrl: 'https://example.com/v1',
    apiKey: 'test-key',
    model: 'test-model',
    messages: [{ role: 'user', content: '这题我不会' }],
    imageDataUrl: 'data:image/png;base64,AAAA',
    onDelta: (delta) => deltas.push(delta)
  })
  assert.equal(text, '先看题干')
  assert.deepEqual(deltas, ['先看', '题干'])

  // 忽略 stream 的 JSON 返回
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '直接返回的内容' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })

  const text2 = await streamChat({
    baseUrl: 'https://example.com/v1',
    apiKey: 'test-key',
    model: 'test-model',
    messages: [{ role: 'user', content: '继续' }],
    imageDataUrl: 'data:image/png;base64,AAAA',
    onDelta: () => {}
  })
  assert.equal(text2, '直接返回的内容')
})

test('buildSystemPrompt 按引导强度生成不同的 system prompt', () => {
  assert.match(buildSystemPrompt('hint'), /提示级/)
  assert.match(buildSystemPrompt('step'), /步骤级/)
  assert.match(buildSystemPrompt('full'), /讲解级/)
  assert.match(buildSystemPrompt('full'), /每个选项的判断与理由/)
  // 未知强度回退到步骤级
  assert.match(buildSystemPrompt('unknown'), /步骤级/)
  const fullMessages = buildOpenAiMessages(
    [{ role: 'user', content: '详细讲讲' }],
    'data:image/png;base64,AAAA',
    'full'
  )
  assert.match(String(fullMessages[0].content), /讲解级/)
  // 重点知识卡注入
  assert.match(buildSystemPrompt('step', '【电极反应】先判断装置类型'), /重点标记的知识卡/)
  assert.match(buildSystemPrompt('step', '【电极反应】先判断装置类型'), /电极反应/)
  assert.doesNotMatch(buildSystemPrompt('step', '   '), /重点标记的知识卡/)
})

test('testConnection 成功与失败分支', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  const latency = await testConnection({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'm'
  })
  assert.equal(typeof latency, 'number')

  globalThis.fetch = async () =>
    new Response('invalid api key', { status: 401, headers: { 'content-type': 'text/plain' } })
  await assert.rejects(
    () => testConnection({ baseUrl: 'https://example.com/v1', apiKey: 'bad', model: 'm' }),
    /连接失败（HTTP 401）/
  )

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  await assert.rejects(
    () => testConnection({ baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'm' }),
    /没有返回任何内容/
  )
})

test('normalizeBbox 兼容数组/对象/0–1 与 0–1000 坐标并过滤过小区域', () => {
  assert.deepEqual(normalizeBbox([100, 200, 900, 800]), [0.1, 0.2, 0.9, 0.8])
  assert.deepEqual(normalizeBbox([0.1, 0.2, 0.9, 0.8]), [0.1, 0.2, 0.9, 0.8])
  assert.deepEqual(normalizeBbox({ x: 100, y: 100, w: 400, h: 300 }), [0.1, 0.1, 0.5, 0.4])
  assert.deepEqual(normalizeBbox({ x: 100, y: 100, width: 400, height: 300 }), [0.1, 0.1, 0.5, 0.4])
  assert.deepEqual(normalizeBbox({ x0: 800, y0: 500, x1: 200, y1: 100 }), [0.2, 0.1, 0.8, 0.5])
  assert.equal(normalizeBbox([10, 10, 15, 15]), null)
  assert.deepEqual(normalizeBbox([0, 0, 1000, 1000]), [0, 0, 1, 1])
  assert.equal(normalizeBbox('bad'), null)
})

test('segmentDistillPage 请求整页图片、解析 JSON、归一化并排序题目框', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, body: JSON.parse(String(init.body)), auth: init.headers.Authorization }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '```json\n' +
                JSON.stringify({
                  pageType: 'question',
                  note: '底部题目可能续页',
                  questions: [
                    {
                      number: '2',
                      bbox: [100, 500, 900, 950],
                      subject: '化学',
                      knowledgePoint: '电极反应',
                      questionType: '选择题',
                      difficulty: 9,
                      confidence: 0.8
                    },
                    { number: 'x', bbox: [10, 10, 12, 12] },
                    {
                      number: '1',
                      bbox: { x0: 100, y0: 80, x1: 900, y1: 420 },
                      subject: '化学',
                      knowledgePoint: '原电池',
                      questionType: '选择题',
                      difficulty: 2,
                      confidence: 0.92
                    }
                  ]
                }) +
                '\n```'
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }
  const result = await segmentDistillPage({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'vision-model',
    imageDataUrl: 'data:image/jpeg;base64,AAAA',
    pageNumber: 3,
    subjectHint: '化学 练习册'
  })
  assert.equal(captured.url, 'https://example.com/v1/chat/completions')
  assert.equal(captured.auth, 'Bearer k')
  assert.equal(captured.body.model, 'vision-model')
  assert.equal(captured.body.stream, false)
  assert.match(captured.body.messages[0].content, /整页切题助手/)
  assert.equal(captured.body.messages[1].content[1].type, 'image_url')
  assert.equal(captured.body.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,AAAA')
  assert.equal(result.pageType, 'question')
  assert.equal(result.note, '底部题目可能续页')
  assert.equal(result.questions.length, 2)
  assert.equal(result.questions[0].number, '1')
  assert.equal(result.questions[1].number, '2')
  assert.deepEqual(result.questions[0].bbox, [0.1, 0.08, 0.9, 0.42])
  assert.equal(result.questions[0].difficulty, 2)
  assert.equal(result.questions[1].difficulty, 5, '难度夹在 1–5')
  assert.equal(result.questions[1].confidence, 0.8)
})

test('analyzeDistilledQuestion 返回分类、答案、思路、步骤、易错点与知识卡，并拒绝无效 JSON/空答案', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  let body = null
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(String(init.body))
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                subject: '化学',
                knowledgePoint: '原电池',
                questionType: '选择题',
                difficulty: 3,
                answer: 'B',
                strategy: '先判断装置类型，再比较电极反应。',
                steps: ['判断装置类型为原电池。', '写出负极反应并检查介质。'],
                pitfalls: '忽略介质参与反应',
                knowledgeCards: [
                  { title: '原电池解题步骤', content: '### 适用信号\n遇到原电池题。' },
                  { title: '', content: '' }
                ],
                confidence: 0.88
              })
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }
  const result = await analyzeDistilledQuestion({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'vision-model',
    imageDataUrls: ['data:image/jpeg;base64,AAAA'],
    subjectHint: '化学',
    questionNo: '#7'
  })
  assert.equal(body.stream, false)
  assert.match(body.messages[0].content, /解题与知识整理助手/)
  assert.ok(body.messages[1].content.some((part) => part.type === 'image_url'))
  assert.equal(result.subject, '化学')
  assert.equal(result.knowledgePoint, '原电池')
  assert.equal(result.difficulty, 3)
  assert.equal(result.answer, 'B')
  assert.equal(result.strategy, '先判断装置类型，再比较电极反应。')
  assert.equal(result.steps.length, 2)
  assert.deepEqual(result.pitfalls, ['忽略介质参与反应'])
  assert.equal(result.knowledgeCards.length, 1)
  assert.equal(result.knowledgeCards[0].title, '原电池解题步骤')
  assert.equal(result.confidence, 0.88)

  // 空答案与步骤应报错
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ subject: '化学', knowledgePoint: 'x', steps: [] }) } }]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  await assert.rejects(
    () =>
      analyzeDistilledQuestion({
        baseUrl: 'https://example.com/v1',
        apiKey: 'k',
        model: 'm',
        imageDataUrls: ['data:image/jpeg;base64,AAAA']
      }),
    /没有给出答案或解题步骤/
  )

  // 非 JSON 内容应报错
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: '这不是 JSON' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  await assert.rejects(
    () =>
      analyzeDistilledQuestion({
        baseUrl: 'https://example.com/v1',
        apiKey: 'k',
        model: 'm',
        imageDataUrls: ['data:image/jpeg;base64,AAAA']
      }),
    /不是合法 JSON/
  )
})

test('checkDistillContinuation 发送相邻两页整页图片并解析续题判定（true / false / 异常）', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  let captured = null
  globalThis.fetch = async (url, init) => {
    captured = { url, body: JSON.parse(String(init.body)), headers: init.headers }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '```json\n' +
                JSON.stringify({
                  sameQuestion: true,
                  confidence: 0.86,
                  reason: '第 2 页顶部没有新题号，选项 B 接续了第 1 页底部的题干',
                  suggestedKnowledgePoint: '电极反应'
                }) +
                '\n```'
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }
  const result = await checkDistillContinuation({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'vision-model',
    fromPageNumber: 2,
    prevImageDataUrl: 'data:image/jpeg;base64,AAAA',
    nextImageDataUrl: 'data:image/jpeg;base64,BBBB',
    prevKnowledgePoint: '电极反应',
    nextKnowledgePoint: '',
    prevPageNote: '底部题目可能延续到下一页',
    nextPageNote: ''
  })
  assert.equal(captured.url, 'https://example.com/v1/chat/completions')
  assert.equal(captured.headers.Authorization, 'Bearer k')
  assert.equal(captured.body.model, 'vision-model')
  assert.equal(captured.body.stream, false)
  assert.match(captured.body.messages[0].content, /跨页续题判定助手/)
  const parts = captured.body.messages[1].content
  assert.equal(parts.length, 3)
  assert.equal(parts[0].type, 'text')
  assert.match(parts[0].text, /图1是第 2 页的整页照片；图2是第 3 页的整页照片/)
  assert.match(parts[0].text, /上一页切题备注：底部题目可能延续到下一页/)
  assert.equal(parts[1].type, 'image_url')
  assert.equal(parts[1].image_url.url, 'data:image/jpeg;base64,AAAA')
  assert.equal(parts[2].type, 'image_url')
  assert.equal(parts[2].image_url.url, 'data:image/jpeg;base64,BBBB')
  assert.equal(result.sameQuestion, true)
  assert.equal(result.confidence, 0.86)
  assert.match(result.reason, /没有新题号/)
  assert.equal(result.suggestedKnowledgePoint, '电极反应')

  // 明确判为两道题
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                sameQuestion: false,
                confidence: 0.92,
                reason: '第 3 页顶部有新的题号“3.”和独立题干'
              })
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  const separate = await checkDistillContinuation({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'm',
    fromPageNumber: 2,
    prevImageDataUrl: 'data:image/jpeg;base64,AAAA',
    nextImageDataUrl: 'data:image/jpeg;base64,BBBB'
  })
  assert.equal(separate.sameQuestion, false)
  assert.equal(separate.confidence, 0.92)
  assert.equal(separate.suggestedKnowledgePoint, '')

  // 非 JSON 与缺少 sameQuestion
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: '我觉得是同一题' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  await assert.rejects(
    () =>
      checkDistillContinuation({
        baseUrl: 'https://example.com/v1',
        apiKey: 'k',
        model: 'm',
        fromPageNumber: 1,
        prevImageDataUrl: 'data:image/jpeg;base64,AAAA',
        nextImageDataUrl: 'data:image/jpeg;base64,BBBB'
      }),
    /不是合法 JSON/
  )
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ confidence: 0.9, reason: 'x' }) } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  await assert.rejects(
    () =>
      checkDistillContinuation({
        baseUrl: 'https://example.com/v1',
        apiKey: 'k',
        model: 'm',
        fromPageNumber: 1,
        prevImageDataUrl: 'data:image/jpeg;base64,AAAA',
        nextImageDataUrl: 'data:image/jpeg;base64,BBBB'
      }),
    /缺少 sameQuestion/
  )
})

test('extractKnowledgeFromPage 从知识讲解页提炼主题/摘要/知识卡草稿并处理空结果', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })
  let captured = null
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(String(init.body))
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: '原电池知识梳理',
                summary: '本页讲解原电池构成与电极反应。',
                cards: [
                  { title: '原电池构成', content: '### 适用信号\n判断题。' },
                  { title: '', content: '' },
                  { title: '电极反应', content: '### 做法\n写电极反应。' }
                ],
                confidence: 0.9
              })
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }
  const result = await extractKnowledgeFromPage({
    baseUrl: 'https://example.com/v1',
    apiKey: 'k',
    model: 'vision-model',
    imageDataUrl: 'data:image/jpeg;base64,AAAA',
    pageNumber: 5,
    subjectHint: '化学 笔记'
  })
  assert.equal(captured.stream, false)
  assert.match(captured.messages[0].content, /知识提炼助手/)
  const parts = captured.messages[1].content
  assert.equal(parts.length, 2)
  assert.match(parts[0].text, /这是第 5 页知识讲解\/笔记页/)
  assert.match(parts[0].text, /资料\/学科提示：化学 笔记/)
  assert.equal(parts[1].type, 'image_url')
  assert.equal(parts[1].image_url.url, 'data:image/jpeg;base64,AAAA')
  assert.equal(result.title, '原电池知识梳理')
  assert.match(result.summary, /原电池构成/)
  assert.equal(result.cards.length, 2)
  assert.equal(result.cards[0].title, '原电池构成')
  assert.equal(result.cards[1].title, '电极反应')
  assert.equal(result.confidence, 0.9)

  // 无卡片且无摘要时报错
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: '空', summary: '', cards: [] }) } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  await assert.rejects(
    () =>
      extractKnowledgeFromPage({
        baseUrl: 'https://example.com/v1',
        apiKey: 'k',
        model: 'm',
        imageDataUrl: 'data:image/jpeg;base64,AAAA'
      }),
    /没有提炼出知识内容/
  )
})
