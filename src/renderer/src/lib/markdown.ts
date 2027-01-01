/**
 * 把模型常用的 LaTeX 分隔符 \( ... \) 和 \[ ... \] 转成 remark-math 认识的 $ ... $ / $$ ... $$。
 * 代码块和行内代码里的内容保持原样。
 */
export function normalizeMathDelimiters(source: string): string {
  const parts = source.split(/(```[\s\S]*?```|`[^`\n]*`)/g)
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part
      return part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expression: string) => {
          return `\n$$\n${expression.trim()}\n$$\n`
        })
        .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expression: string) => {
          const singleLine = expression.trim().replace(/\s*\n\s*/g, ' ')
          return `$${singleLine}$`
        })
    })
    .join('')
}
