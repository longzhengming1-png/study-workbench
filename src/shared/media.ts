/** 把数据库里的图片相对路径转成渲染层可用的自定义协议 URL（只取文件名） */
export function mediaUrlForImagePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const name = normalized.split('/').pop() ?? ''
  return `wb-media://local/${encodeURIComponent(name)}`
}

/** 整页原始照片放在 data/pages/，通过独立的 wb-page:// 协议只读提供 */
export function pageUrlForImagePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const name = normalized.split('/').pop() ?? ''
  return `wb-page://local/${encodeURIComponent(name)}`
}
