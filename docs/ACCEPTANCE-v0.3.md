# v0.3「第一梯队」功能交付与验收记录

日期：2026-12-26
版本：0.3.0（Electron 44.7.0）
基础：[ACCEPTANCE-v0.2.md](ACCEPTANCE-v0.2.md)（v0.2 全部功能继续保留）

## 一、本次新增范围

| # | 功能 | 实现要点 |
|---|---|---|
| 1 | 题目历史与切换 | `question:list` / `question:detail` / `app:getCurrentQuestionId` / `app:setCurrentQuestionId`；工具栏「历史题目」弹窗；启动恢复上次题目；切换恢复判断/错因/对话 |
| 2 | 对话历史持久化 | 迁移 v2 新建 `chat_messages`；主进程在对话完成/停止且有内容时写入 user+assistant（含 `guidance_level`）；`question:detail` 返回消息 |
| 3 | 停止生成 / 重试 | `chat:stop` + 活动请求表 + AbortController；停止且有部分内容时保存部分回复；无内容时移除消息并恢复输入；`chat:done` 增加 `aborted`；UI 停止按钮/错误与停止提示下的重试按钮 |
| 4 | 错因卡片编辑 / 删除 | 编辑复用 `error:save` upsert（弹窗回填标签与备注）；删除 `error:delete` 清空标签备注但保留判断；UI 二次确认 |
| 5 | 卡片筛选 / 搜索 | 知识区：关键词搜索（备注/标签/选项/题号）、标签筛选、选项筛选、「仅当前题/全部题目」、清除筛选、结果计数 |
| 6 | 重新裁剪可编辑旧题 | `question:updateImage`；`questions.source_image_path` 保存原始页面图；新题同时保存裁剪图与原图；旧题无原图时重新选图后更新；更新不新建题、保留判断/对话/错因 |
| 7 | 模型设置增强 | 常用 API 地址 datalist、超时时间（10–600 秒，默认 120）、引导强度、测试连接 `config:test`（文本最小请求，20 秒超时）、最近 20 条消息裁剪、设置说明 |
| 8 | 引导强度切换 | `GuidanceLevel = hint / step / full`；三套 system prompt；交互区头部快捷切换并写入配置；对话记录保存级别；设置里也可改 |
| 9 | 数据导出 / 导入 / 备份 | `adm-zip`；导出 ZIP：`manifest.json`、`data/app.db`、`data/images/**`、`config.json`（不含 `secret.dat`）；导入前校验条目、二次确认、WAL checkpoint、关闭/重开数据库、阻止路径穿越、覆盖后重新加载页面 |
| 10 | 图片查看增强 | 点击做题区图片打开全屏查看器：按钮/滚轮缩放（40%–600%）、拖拽平移、旋转 90°、重置、Esc/遮罩关闭 |
| 11 | 快捷键与体验 | `Ctrl+O` 选择图片、`Ctrl+H` 历史题目、`Ctrl+,` 设置；Enter 发送 / Shift+Enter 换行 / Esc 关闭弹窗；原有收起知识区等保留 |
| 12 | 操作日志 / 错误日志 | `src/main/log.ts` 写 `data/logs/app.log`，2MB 轮转为 `app.old.log`；记录启动、配置保存、连接测试、题目创建/更新、对话完成/停止/失败、备份导入导出、未捕获异常 |

配套改动：
- **数据库迁移 v2**：`questions` 增加 `source_image_path`、`updated_at`；新增 `chat_messages`（question_id、role、content、guidance_level、created_at）与索引；新增 `app_state`（key/value）；`questions` 旧数据自动升级。
- 版本号升至 `0.3.0`；`APP_VERSION` 常量同步。
- `dist` 脚本、打包配置沿用 Electron 44.7.0；新增生产依赖 `adm-zip`（纯 JS，无原生模块）。

## 二、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | 12/12 通过 |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | 60/60 通过（详见 `tests/artifacts/` 截图） |
| 生产构建 | `npm run build` | 通过 |
| 打包 · ZIP | 手动以 Electron 44.7.0 dist + `@electron/asar` 生成 `app.asar`，7za 打成 `StudyWorkbench-0.3.0-win64.zip` | 通过；从 ASCII 路径启动 ZIP 包，主窗口标题「学习工作台」、Responding=True |
| 打包 · 安装版 | `electron-builder --win nsis --config.electronDist=D:/ElectronDist44`（指向本地 Electron 44，避免联网下载卡住） | 通过；静默安装到 ASCII 目录后启动窗口正常，事件日志无崩溃 |
| 真实 Electron 自动化 | `npm run test:electron` | 受自动化会话限制仍未能运行（`--inspect`/调试参数导致 Electron 崩溃）；真实窗口启动已用 PowerShell 手工验证 |

### 关键测试覆盖（不变量）

- 旧 v1 数据库升级到 v2 后，原题目与错因数据保留，新表/新列可用。
- 删除错因卡片后，该选项判断状态仍保留；重复删除返回 false。
- 正常对话：请求含正确 system prompt（步骤级）、题目图片 data URL；完成后对话落盘，`question:detail` 返回两条消息。
- 讲解级：system prompt 切到讲解级；对话落盘 4 条。
- 停止生成：mock 服务在发送第一段后保持连接；调用 `stop:chat` 后收到 `chat:done { aborted: true }`，已生成部分落盘（6 条消息）。
- 备份导出：ZIP 包含 manifest、app.db、config.json、images，不包含 secret.dat；导入后回滚到导出时状态，API Key 不受影响。
- 设置「测试连接」成功/失败；已配置状态下 API Key 不回显且留空可保存。
- 纵向长图完整显示、选项区压缩；图片查看器缩放与旋转。
- 切换题目与刷新后，题目、判断、对话、错因卡片均恢复。
- 重新裁剪只更新当前题（题号不变），判断与对话保留。

## 三、已知限制

1. 「图片查看增强」中的多图切换未做（当前每题一张裁剪图）；如需一题多图需后续增加 `question_images` 表。
2. 未实现按 A/B/C/D 的键盘快捷判断（当前快捷键覆盖打开图片/历史/设置等）。
3. 未实现温度等额外模型参数；超时、引导强度、测试连接已实现。
4. 「模型设置增强」中的上下文长度提示以「最多携带最近 20 条消息」体现，未做 token 级估算。
5. 便携版（portable）打包目标仍保留在 `electron-builder.yml` 中，但本次交付为 ZIP 与安装版。
6. **打包环境备注**：本次 `electron-builder` 从网络下载 Electron 44 时卡住；安装版改用 `--config.electronDist=<本地 Electron 44 dist 目录>` 成功生成。ZIP 包由 `node_modules/electron/dist` + `resources/app.asar`（out、package.json、adm-zip）手动组装并压缩。`scripts/dist.mjs` 仍保留，正常网络环境下可直接 `npm run dist`。
7. 升级时用户已有数据位于 `%APPDATA%\学习工作台`，首次启动 v0.3.0 会自动执行 v1→v2 迁移；实测迁移后旧题目与错因保留。
