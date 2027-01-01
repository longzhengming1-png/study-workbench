# v0.2 第一版交付与验收记录

日期：2026-12-25
应用：学习工作台（`<项目目录>`）
版本：0.2.0

## 一、交付物

| 文件 | 说明 |
|---|---|
| `release/StudyWorkbench-0.2.0-setup.exe` | NSIS 安装版（122 MB），可选安装目录、创建桌面/开始菜单快捷方式、带卸载程序 |
| `release/StudyWorkbench-0.2.0-portable.exe` | 绿色便携版（111 MB），双击运行，数据写在 exe 同级 `data/` |
| `release/` 下同名 `.blockmap` | 安装包差分更新用（第一版未启用自动更新） |

打包时项目路径含中文，NSIS 中间安装包在非中文代码页下无法从中文路径运行，
因此实际构建输出在 `C:\Users\Public\StudyWorkbench-release`（ASCII 路径），
随后复制回项目 `release/`。安装器如在该中文路径下无法启动，请从
`C:\Users\Public\StudyWorkbench-release` 运行。`npm run dist` 已内置同样的自动切换逻辑。

## 二、已实现功能（对照 v0.2 第一版范围）

- [x] 首次启动无配置时自动弹出「首次配置」，填写 API 地址、模型、API Key
- [x] API Key 使用 Electron `safeStorage` 加密存入 `secret.dat`；`config.json` 只有非敏感项；密钥不回显
- [x] 选择本地 PNG/JPG/WebP 图片，拖拽框选（遮罩 + 选框），确认裁剪，保存到 `data/images/`
- [x] 支持「重新裁剪」
- [x] 做题区展示当前题目；A/B/C/D 每个选项三个互斥判断：正确 / 错误 / 不懂
- [x] 每个选项可记录错因：概念不清 / 计算失误 / 审题偏差 / 方法不会 / 粗心 + 可选说明
- [x] 知识区展示错因卡片：缩略图、选项、判断、标签、备注、时间；可收起/展开
- [x] 交互区流式 AI 引导对话；每次请求附带当前题目图片；system prompt 禁止直接给答案、逐步引导
- [x] AI 调用失败时在对话区显示错误，不崩溃；输入恢复
- [x] SQLite 持久化（`questions`、`option_judgments` + 预留 `subjects`、`knowledge_nodes`、`knowledge_cards`、`distillation_state`）
- [x] `PRAGMA user_version` 迁移机制
- [x] 重启后知识区卡片仍在、配置仍在
- [x] 打包：NSIS 安装版 + portable 绿色版

## 三、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | 6/6 通过 |
| 渲染层 UI 测试 | `npm run test:ui` | 19/19 通过 |
| 生产构建 | `npm run build` | 通过 |
| NSIS 安装版打包 | `electron-builder` | 通过，并做过静默安装测试（安装/卸载均成功） |
| 绿色版打包 | `electron-builder` | 通过 |
| 真实 Electron 全链路 | `npm run test:electron` | **未能在本自动化会话跑通**：Electron 窗口在该宿主中无法稳定启动（带调试参数必崩；普通启动时好时坏） |
| 真实 AI 接口 | — | 未配置真实 API Key，使用本地 mock 服务验证请求格式 |

> 打包产物启动情况：在一次带 `--no-sandbox --disable-gpu` 的启动中，打包后的应用存活到超时并成功创建了
> `%APPDATA%/学习工作台/data/app.db`（SQLite 文件头正确），说明主进程路径、SQLite 初始化正常。
> 但随后的普通启动在自动化宿主里均未稳定存活，无法作为「窗口正常显示」的证据。

## 四、已知限制与偏离

1. **SQLite 驱动**：由 `better-sqlite3` 改为 Electron 45 内置 Node 24 的 `node:sqlite`（本机无 C++ 工具链）。DB 访问全部集中在 `src/main/db.ts`。
2. **生产页面加载**：用自定义 `wb-app://` 协议提供打包后的界面，避免 `file://` 下 Vite 模块脚本被 CORS 拦截。`wb-media://` 只读提供 `data/images/` 图片。
3. **安装器与中文路径**：见第一节。
4. **AI 多模态**：仅支持 OpenAI 兼容 Chat Completions 的 `image_url` data URL 形式；真实服务需支持图片输入。
5. **第一版不做**（沿用 v0.2）：蒸馏流水线、状态文件、知识树、文件夹、知识卡、分数预估、多页拼接、OCR、账号体系、对话持久化、插件系统。

## 五、运行问题修复记录（20:30 更新）

用户反馈「运行不了」后排查结果：

1. **Electron 45.8.2 在本机启动崩溃**：Windows 事件日志显示 `学习工作台.exe` 以 `0x80000003` 崩溃；最小 Electron 45 空应用同样崩溃，而宿主的 DeepSeek Harness 使用的 Electron 44.7.0 正常。已将 Electron 降级到 **44.7.0**（Node 24.21，`node:sqlite` 仍可用）并重新打包。
2. **含中文路径导致安装器 / 便携版异常**：NSIS 安装器、portable 启动器与 Electron 在 `<项目目录>`、`<工作目录>\...` 这类含中文路径下会失败或卡住。实测：
   - 从 ASCII 路径运行 portable：成功，窗口标题「学习工作台」；
   - 从 ASCII 路径静默安装并启动安装版：成功，窗口标题「学习工作台」、Responding=True；
   - 把 ZIP 解压到 `D:\wbtest-zip-ascii` 后启动：成功，窗口标题「学习工作台」、Responding=True。
3. **最终交付方式**：重新打包后把三个产物另存到纯 ASCII 目录 `D:\StudyWorkbench-release\`：
   - `StudyWorkbench-0.2.0-win64.zip`（推荐：解压到纯英文目录后直接运行）
   - `StudyWorkbench-0.2.0-setup.exe`
   - `StudyWorkbench-0.2.0-portable.exe`
   并附带 `README-运行说明.txt`。项目 `release/` 下仍保留同名副本，但项目路径含中文，建议从 `D:\StudyWorkbench-release\` 运行。
4. **Playwright 真实 Electron e2e 仍无法自动化**：该自动化会话中 Electron 带 `--inspect` / `--remote-debugging-port` 参数时会崩溃；Playwright 的 Electron 驱动依赖这些参数。真实窗口启动已通过 PowerShell 手工验证。

## 五点五、2026-12-25 21:05 功能修补

用户试用后提出两个问题，已修复并重新测试：

1. **长图显示不全**：原 `.question-image-wrap` 作为 flex 子项会被压缩且 `overflow: hidden` 裁切图片。改为图片区 `flex: 1 1 auto; min-height: 0`，图片 `max-width: 100%; max-height: 100%; object-fit: contain`，完整等比显示；底部选项区压缩为紧凑行（行高、内边距、按钮间距均缩小），并限制最大高度为 46%，超出可滚动。
   自动测试用 620×980 纵向长图验证：图片完整落在容器内、选项区高度不超过做题区的 45%。
2. **AI 回复不支持 Markdown**：接入 `react-markdown` + `remark-gfm` + `remark-math` + `remark-breaks` + `rehype-katex` + `katex` 渲染 AI 回复；预处理模型常用的 `\(...\)` / `\[...\]` 分隔符；外部链接经由新增 IPC `shell:openExternal` 用系统浏览器打开。
   自动测试验证：粗体、`\(...\)` 公式、Markdown 链接、点击链接调用 `openExternal` 均正常。
3. 由于 esbuild 处理 >2MB 输出时在本机删除临时文件报 `Access is denied`，渲染层构建设为 `target: 'esnext'` 且 `minify: false`（打包体积增大到约 2MB JS，不影响使用）。
4. 新产物重新打包（Electron 44.7.0）：`StudyWorkbench-0.2.0-win64.zip` 与 `StudyWorkbench-0.2.0-setup.exe` 已更新到 `D:\StudyWorkbench-release\`（并同步到项目 `release\`）。portable 目标本次未重新生成（构建过程中 7z 压缩长时间无进展，且机器 C 盘空间不足）；旧的 portable 已移除，避免误用旧版。

本次回归：`npm run typecheck` 通过；`npm test` 9/9；`npm run test:ui` 25/25。

## 六、建议的下一步

1. 在正常桌面环境运行 `npm run dev` 或安装版，按 `README.md` 的验收清单手工确认窗口与交互。
2. 配置真实（支持图片输入的）OpenAI 兼容模型与 API Key，验证流式回复与引导效果。
3. 第一版稳定两周后，再启动第二版：优先「蒸馏流水线 + 按科状态文件」或「多页上传 / 知识树骨架」，按真实使用体验决定。
