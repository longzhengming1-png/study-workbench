import type { Judgment } from '../../../shared/types'

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

export function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function judgmentLabel(judgment: Judgment): string {
  switch (judgment) {
    case 'correct':
      return '判断：正确'
    case 'wrong':
      return '判断：错误'
    default:
      return '判断：不懂'
  }
}

/** 粗略 token 估算：CJK 字符约 1 token/字，其余字符约 4 字符/token（仅用于界面提示，非精确计费） */
export function estimateTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of String(text ?? '')) {
    if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) cjk += 1
    else other += 1
  }
  return Math.max(1, Math.ceil(cjk + other / 4))
}
