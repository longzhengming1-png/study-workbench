import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function runNode(scriptRelativePath, args) {
  const scriptPath = path.join(projectRoot, scriptRelativePath)
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: projectRoot,
    stdio: 'inherit',
    env: process.env
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function isAsciiOnly(value) {
  return /^[\x00-\x7F]*$/.test(value)
}

console.log('[dist] 构建渲染层与主进程…')
runNode('node_modules/electron-vite/bin/electron-vite.js', ['build'])

/**
 * electron-builder 在生成 NSIS 安装器时会运行一个中间安装包来产出卸载程序。
 * 如果项目路径包含中文等非 ASCII 字符，并且系统 ANSI 代码页不是中文，
 * 这个中间安装包会失败。此时自动改用一个纯 ASCII 的输出目录。
 * 也可以用环境变量 STUDY_WORKBENCH_OUTPUT 指定输出目录。
 */
let outputDir = process.env.STUDY_WORKBENCH_OUTPUT || ''
if (!outputDir && !isAsciiOnly(projectRoot)) {
  const publicDir = process.env.PUBLIC || 'C:\\Users\\Public'
  outputDir = path.join(publicDir, 'StudyWorkbench-release')
}

const builderArgs = ['--win']
if (outputDir) {
  fs.mkdirSync(outputDir, { recursive: true })
  builderArgs.push(`--config.directories.output=${outputDir}`)
}

console.log('[dist] 运行 electron-builder…')
runNode('node_modules/electron-builder/cli.js', builderArgs)

if (outputDir) {
  const releaseDir = path.join(projectRoot, 'release')
  fs.mkdirSync(releaseDir, { recursive: true })
  const artifacts = fs.readdirSync(outputDir).filter((name) => name.toLowerCase().endsWith('.exe'))
  for (const artifact of artifacts) {
    const source = path.join(outputDir, artifact)
    const target = path.join(releaseDir, artifact)
    fs.copyFileSync(source, target)
    console.log(`[dist] 已复制 ${artifact}`)
  }
  console.log(`\n安装包输出目录：${outputDir}`)
  console.log(`并已复制到项目目录：${releaseDir}`)
  console.log('提示：如果安装器无法在含中文的路径下直接运行，请从上面的 ASCII 输出目录运行它。')
}
