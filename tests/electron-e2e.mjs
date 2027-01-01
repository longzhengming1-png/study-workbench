import { _electron as electron } from 'playwright-core'
import { createRequire } from 'node:module'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeMinimalPng } from '../scripts/minimal-png.mjs'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(__dirname, '..')
const artifactsDir = path.join(__dirname, 'artifacts')

let passed = 0
function check(name, condition, detail = '') {
  if (!condition) throw new Error(`断言失败: ${name}${detail ? ` — ${detail}` : ''}`)
  passed += 1
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
}

function startMockServer() {
  const state = { requests: [] }
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'not found' } }))
      return
    }
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      let body = null
      try {
        body = JSON.parse(raw)
      } catch {
        body = null
      }
      state.requests.push({ headers: req.headers, body })
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      for (const piece of ['先别急，', '我们一起看题干。', '你能先说说题目问的是什么吗？']) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
      }
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, port: server.address().port })
    })
  })
}

async function launchApp(base) {
  const electronPath = require('electron')
  const env = { ...process.env, PORTABLE_EXECUTABLE_DIR: base, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }
  // 某些宿主环境（例如本应用的开发宿主）设置了 ELECTRON_RUN_AS_NODE，会让 Electron 以 Node 模式启动而崩溃
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.'],
    cwd: projectRoot,
    env,
    timeout: 90_000
  })

  app.process().stderr?.on('data', (data) => {
    const text = String(data)
    if (text.includes('Error') || text.includes('error')) process.stderr.write(`[electron] ${text}`)
  })

  const page = await app.firstWindow()
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`[renderer:error] ${message.text()}`)
  })
  page.on('pageerror', (error) => console.log(`[pageerror] ${error.message}`))
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function stubImageDialog(app, filePath) {
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
  }, filePath)
}

/** 从空状态或已存在题目的状态，走一遍 选择图片 → 拖拽框选 → 确认裁剪 */
async function pickAndCrop(page, screenshotPrefix) {
  await page.getByRole('button', { name: '选择图片' }).click()
  await page.locator('.crop-modal').waitFor({ state: 'visible' })
  await page.waitForFunction(() => {
    const img = document.querySelector('.crop-stage img')
    return Boolean(img && img.complete && img.naturalWidth > 0)
  })
  const stageBox = await page.locator('.crop-stage').boundingBox()
  check('框选弹窗显示原图', Boolean(stageBox && stageBox.width > 100 && stageBox.height > 100), JSON.stringify(stageBox))
  if (screenshotPrefix) await page.screenshot({ path: path.join(artifactsDir, `${screenshotPrefix}-crop-dialog.png`) })

  await page.mouse.move(stageBox.x + 40, stageBox.y + 30)
  await page.mouse.down()
  await page.mouse.move(stageBox.x + stageBox.width - 40, stageBox.y + stageBox.height - 30, { steps: 12 })
  await page.mouse.up()
  if (screenshotPrefix) await page.screenshot({ path: path.join(artifactsDir, `${screenshotPrefix}-crop-selected.png`) })

  await page.getByRole('button', { name: '确认裁剪' }).click()
  await page.locator('.question-image').waitFor({ state: 'visible', timeout: 30_000 })
  await page.locator('.crop-modal').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => {
    const img = document.querySelector('.question-image')
    return Boolean(img && img.complete && img.naturalWidth > 0 && img.src.startsWith('wb-media://'))
  })
  check('裁剪后做题区显示裁剪出的题目图片', (await page.locator('.option-row').count()) === 4)
}

async function sendChatAndWait(page, text) {
  await page.locator('.chat-input').fill(text)
  await page.locator('.chat-send').click()
  await page.locator('.chat-bubble.assistant', { hasText: '我们一起看题干' }).last().waitFor({ state: 'visible', timeout: 30_000 })
  await page.locator('.chat-send', { hasText: '发送' }).waitFor({ timeout: 30_000 })
}

async function main() {
  fs.mkdirSync(artifactsDir, { recursive: true })
  const { server, state, port } = await startMockServer()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'study-workbench-e2e-'))
  const imagePath = path.join(base, 'question.png')
  fs.writeFileSync(imagePath, makeMinimalPng(640, 440))

  let handle = null
  try {
    console.log(`临时数据目录: ${base}`)
    console.log(`Mock AI: http://127.0.0.1:${port}/v1`)

    handle = await launchApp(base)
    let { app, page } = handle

    // 1. 首次启动弹出设置窗口
    await page.locator('.settings-modal').waitFor({ state: 'visible', timeout: 20_000 })
    check('首次启动弹出首次配置窗口', true)
    await page.screenshot({ path: path.join(artifactsDir, '01-first-run.png') })

    const settingsInputs = page.locator('.settings-modal input')
    await settingsInputs.nth(0).fill(`http://127.0.0.1:${port}/v1`)
    await settingsInputs.nth(1).fill('mock-vision-model')
    await settingsInputs.nth(2).fill('test-key-123')
    await page.locator('.settings-modal button[type="submit"]').click()
    await page.locator('.settings-modal').waitFor({ state: 'hidden' })
    await page.locator('.model-status.ok').waitFor({ state: 'visible' })
    check(
      '保存设置后进入主界面并显示模型已配置',
      (await page.locator('.model-status').innerText()).includes('mock-vision-model')
    )

    // 2. 选择图片 + 手动框选裁剪
    await stubImageDialog(app, imagePath)
    await pickAndCrop(page, '02')

    // 3. 逐选项判断
    const chooseJudgment = async (label, index) => {
      await page.locator(`.option-row[data-option="${label}"] .seg-btn`).nth(index).click()
    }
    await chooseJudgment('A', 0)
    await chooseJudgment('B', 1)
    await chooseJudgment('C', 2)
    await chooseJudgment('D', 2)
    await page.waitForFunction(() => document.querySelectorAll('.option-row .seg-btn.active').length === 4)
    check('A/B/C/D 均可选择互斥判断状态', (await page.locator('.seg-btn.active').count()) === 4)

    // 4. 记录错因
    await page.locator('.option-row[data-option="B"] .option-error-btn').click()
    await page.locator('.error-modal').waitFor({ state: 'visible' })
    await page.locator('.error-modal .tag-option', { hasText: '概念不清' }).click()
    await page.locator('.error-modal textarea').fill('沉淀溶解平衡的方程式没有写对')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.locator('.error-modal').waitFor({ state: 'hidden' })
    await page.locator('.error-card').first().waitFor({ state: 'visible' })
    const cardText = await page.locator('.error-card').first().innerText()
    check(
      '知识区出现错因卡片（含标签与备注）',
      cardText.includes('概念不清') && cardText.includes('沉淀溶解平衡的方程式没有写对'),
      cardText.replace(/\n/g, ' | ')
    )
    await page.screenshot({ path: path.join(artifactsDir, '03-error-recorded.png') })

    // 5. AI 引导对话
    await sendChatAndWait(page, '这题我不会')
    check('交互区收到 AI 引导性回复', true)

    check('mock AI 收到一次请求', state.requests.length === 1, `实际 ${state.requests.length} 次`)
    const request = state.requests[0]
    check('请求携带 Authorization 密钥', request.headers.authorization === 'Bearer test-key-123')
    check('请求使用配置的模型', request.body?.model === 'mock-vision-model', String(request.body?.model))
    check('请求启用流式输出', request.body?.stream === true)
    const systemMessage = request.body?.messages?.[0]
    check(
      'system prompt 要求引导式、不直接给答案',
      systemMessage?.role === 'system' && /不直接给出最终答案/.test(String(systemMessage?.content)),
      String(systemMessage?.content).slice(0, 40)
    )
    const lastUser = request.body?.messages?.[request.body.messages.length - 1]
    const parts = Array.isArray(lastUser?.content) ? lastUser.content : []
    const imagePart = parts.find((part) => part.type === 'image_url')
    check(
      '最后一条用户消息附带当前题目图片（data URL）',
      Boolean(imagePart && String(imagePart.image_url?.url).startsWith('data:image/')),
      imagePart ? String(imagePart.image_url?.url).slice(0, 42) : 'missing'
    )
    await page.screenshot({ path: path.join(artifactsDir, '04-chat.png') })

    // 6. 重启后数据仍在，且不需要重新配置
    await app.close()
    handle = null

    handle = await launchApp(base)
    app = handle.app
    page = handle.page
    await page.locator('.error-card').first().waitFor({ state: 'visible', timeout: 20_000 })
    check('重启后知识区仍显示之前的错因卡片', (await page.locator('.error-card').first().innerText()).includes('概念不清'))
    check('重启后设置窗口不再自动弹出', (await page.locator('.settings-modal').count()) === 0)
    check('重启后状态仍为已配置', (await page.locator('.model-status.ok').count()) === 1)

    // 7. 重启后重新上传题目并对话，验证密钥在重启后仍能解密使用
    await stubImageDialog(app, imagePath)
    await pickAndCrop(page, '')
    await sendChatAndWait(page, '那第一步该做什么？')
    check('重启后仍能调用 mock AI（密钥解密正常）', state.requests.length === 2, `实际 ${state.requests.length} 次`)
    await page.screenshot({ path: path.join(artifactsDir, '05-after-restart.png') })

    console.log(`\n全部 ${passed} 项 e2e 检查通过。`)
  } finally {
    try {
      if (handle) await handle.app.close()
    } catch {
      // ignore
    }
    server.close()
    try {
      fs.rmSync(base, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

main().catch((error) => {
  console.error('\nE2E 失败:', error)
  try {
    fs.mkdirSync(artifactsDir, { recursive: true })
  } catch {
    // ignore
  }
  process.exitCode = 1
})
