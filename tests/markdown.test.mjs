import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMathDelimiters } from '../src/renderer/src/lib/markdown.ts'

test('normalizeMathDelimiters 转换 \\(...\\) 与 \\[...\\]', () => {
  assert.equal(
    normalizeMathDelimiters('溶液中的 \\(c(\\mathrm{OH^-})\\) 是多少？'),
    '溶液中的 $c(\\mathrm{OH^-})$ 是多少？'
  )
  assert.equal(
    normalizeMathDelimiters('先看公式：\\[K_{sp} = [Fe^{3+}][OH^-]^3\\]\n然后继续'),
    '先看公式：\n$$\nK_{sp} = [Fe^{3+}][OH^-]^3\n$$\n\n然后继续'
  )
  // 原有 $ 语法保持不变
  assert.equal(normalizeMathDelimiters('已有 $x^2$ 公式'), '已有 $x^2$ 公式')
  assert.equal(normalizeMathDelimiters('已有 $$x^2$$ 公式'), '已有 $$x^2$$ 公式')
})

test('normalizeMathDelimiters 不修改代码块与行内代码', () => {
  const fenced = '```\n\\(not math\\)\n```'
  assert.equal(normalizeMathDelimiters(fenced), fenced)
  const inline = '行内代码 `\\(not math\\)` 保持不变'
  assert.equal(normalizeMathDelimiters(inline), inline)
})

test('normalizeMathDelimiters 支持多行行内公式折叠为单行', () => {
  assert.equal(
    normalizeMathDelimiters('\\(a +\n b\\)'),
    '$a + b$'
  )
})
