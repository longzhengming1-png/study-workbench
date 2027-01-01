# 安全策略（Security Policy）

## 支持的版本

| 版本 | 是否接收安全修复 |
|---|---|
| 1.0.x | ✅ |
| < 1.0.0（v0.2–v0.10 开发版） | ❌ 建议升级到 V1.0.0 |

## 报告安全问题

如果你发现安全漏洞，请不要在公开 Issue 中贴出利用细节、真实 API Key 或个人数据。请通过本仓库的 **GitHub Security Advisories（私密漏洞报告）** 联系维护者；如果该入口不可用，请先开一个不含敏感细节的 Issue，说明希望私下联系。

报告时请尽量包含：受影响的版本/操作系统、复现步骤、影响范围与可能的修复建议。我们会在确认后尽快回复并评估修复与披露时间。

## 安全设计说明（供报告参考）

- API Key 由 Electron `safeStorage` 加密保存在用户目录 `secret.dat`，不写入 `config.json`、备份 ZIP、导出文件或日志；当系统安全存储不可用时退化为 `raw:`+base64（仅编码，不加密）。
- 渲染进程开启 `contextIsolation`、关闭 `nodeIntegration`，只通过 preload 暴露的 `window.api` 访问主进程；不加载远程网页，并设置 CSP。
- 自定义协议 `wb-media://`、`wb-page://` 仅按 basename 读取 `data/images`、`data/pages`；`wb-app://` 仅服务打包后的静态资源并防路径穿越。
- 备份导入拒绝带 `..` 或绝对路径的 ZIP 条目；外链打开仅允许 http/https；导出目录打开仅允许 `data/exports`。
- 应用不会自动上传数据；用户配置的 AI API 会收到当前题目/整页图片与对话/蒸馏上下文。请自行评估所使用 API 服务的数据政策。

## 不属于安全漏洞的已知边界

- 本地 `data/` 与备份 ZIP 包含题目图片与对话，属于本地明文数据；请通过系统账户权限与磁盘加密保护。
- 任何能访问当前 Windows 用户账户与 `secret.dat` 的程序可能解密 Key；这是 Electron `safeStorage`（Windows DPAPI）的威胁模型边界。
- 真实模型输出质量、切题准确率等属于功能/模型效果问题，请按普通 Issue 反馈（勿附真实隐私数据）。
