# v0.10「模型参数 · Token 估算 · Markdown 导出 · 复习计划」交付与验收记录

日期：2026-12-31
版本：0.10.0（Electron 44.7.0，数据库仍为 `user_version = 5`，无新增迁移）
基础：[ACCEPTANCE-v0.9.md](ACCEPTANCE-v0.9.md)（v0.2–v0.9 功能继续保留）
开发前备份：`D:\StudyWorkbench-backups\v0.8.0-20261231-193710`（v0.9.0 备份）；v0.10 为增量小步，v0.9 发布物在 `release/` 与 `D:\StudyWorkbench-release` 更新前保留

## 一、本次范围

| # | 功能 | 实现落点 |
|---|---|---|
| 1 | 温度（0–2） | `PublicConfig.temperature` / `ConfigSaveInput.temperature`；`config.ts` 默认 0.7、读取/保存时限制 0–2（两位小数），非数字报错「温度必须是数字」；设置窗口新增数字输入（step 0.1，`data-setting="temperature"`）；`streamChat` 增加 `temperature` 选项并写入聊天请求体；`IPC.sendChat` 传 `config.temperature`；蒸馏 AI（切题/续题/做题/知识页提炼）仍固定 0.2 |
| 2 | 上下文历史消息上限（4–100） | `PublicConfig.maxHistoryMessages` / `ConfigSaveInput.maxHistoryMessages`；默认 20、限制 4–100 整数，非数字报错；设置窗口新增数字输入（`data-setting="maxHistoryMessages"`）；`ChatPane` 新增 `maxHistoryMessages` prop，发送时 `slice(-max(4, maxHistoryMessages))`（原固定 20）；`App` 传配置值；设置说明动态显示当前条数 |
| 3 | 粗略 token 估算 | `src/renderer/src/lib/utils.ts` 新增 `estimateTokens(text)`：CJK 字符（含全角标点）按 1 token/字、其他字符按 4 字符/token，向上取整；`ChatPane` 输入区新增 `.chat-token-hint` 显示「上下文 N 条 · 约 X tokens」，随消息与输入实时变化；`title` 说明粗略估算、不含题目图片、非精确计费 |
| 4 | 知识库/错题 Markdown 导出 | 新增 `StudyExportResult`、`IPC.exportStudyMarkdown`、`window.api.exportStudyMarkdown()`；主进程 handler 汇总 `listKnowledgeCards/listErrorCards/listSubjects/listKnowledgeNodes/listQuestions`，在 `data/exports/学习总结-<时间戳>/知识库与错题.md` 写入：标题、导出时间、统计、知识树与知识卡（按「学科 / 节点路径」分组；★重点、来源题、复习次数、下次复习日期、Markdown 正文）、错因卡片（题目 #id、选项、判断、错因标签、备注、更新时间）；返回 `{path, folder, cardCount, errorCount, questionCount}`；不含 API Key；知识库顶部新增「导出 Markdown」按钮，成功后显示 `.kb-export-message`（路径 + 计数）与「打开导出文件夹」（`distillOpenExport` 白名单） |
| 5 | 复习计划视图 | `KnowledgeBaseDialog` 新增 `reviewPlanOpen` 与 `reviewPlanGroups`：按 `nextReviewAt` 的本地日期分组（逾期标注「已逾期」、今天标注「今天」）；`nextReviewAt` 为空归「未安排复习（新卡）」并排在最后；每组显示卡片数与卡片标题（★重点、复习次数）；弹窗底部显示总卡数与待复习数；「只看待复习」关闭弹窗并设置 `reviewFilter='due'`；无卡片时显示空状态；顶部新增「复习计划」按钮 |
| 6 | 兼容与测试 | 无数据库迁移（仍 v5）；v0.9 数据/功能保持；新增/更新单元与 UI 测试、README/运行说明/ACCEPTANCE-v0.10 |

## 二、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | **22/22 通过**（AI 10、DB 6、蒸馏主进程 1、主进程原有 2、Markdown 3） |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | **139/139 通过**（原 132 + v0.10 新增 7 项） |
| 打包 / 本机升级 | 手动 asar+zip；electron-builder `--config.electronDist=<本地 Electron 44>`；安装版静默覆盖已有安装目录 | **通过**：ZIP 约 157MB、安装版约 121MB；ZIP 从 ASCII 路径用 v0.8 用户数据副本启动，主窗口标题「学习工作台」、Responding=True，日志 `version 0.10.0`；安装版覆盖 `%LOCALAPPDATA%\Programs\study-workbench`，`app.asar` 版本 0.10.0，主窗口标题「学习工作台」正常响应，卸载项显示 0.10.0；桌面与开始菜单快捷方式指向新 exe；启动验证使用临时数据目录，未改动真实用户数据（仍为 v3，首次打开自动升 v5） |
| 真实模型实测 | — | 未进行（无真实 API Key） |

### 新增测试覆盖（v0.10）

- 主进程 `main.test`：初始配置 `temperature=0.7`、`maxHistoryMessages=20`；保存时设置 `temperature:1.2`、`maxHistoryMessages:12` 正确回读；留空 Key 恢复默认后回读 0.7/20；非法温度/历史条数报错；`IPC.exportStudyMarkdown` 生成 `知识库与错题.md`，计数 1/1/1，内容含标题、`## 知识树与知识卡`、`### 化学 / 电化学 / 电极反应`、卡片标题、`## 错因卡片`、标签与备注。
- UI：
  - 首次保存设置：`lastSavedConfig.temperature=0.7`、`maxHistoryMessages=20`；已配置后设置窗口显示引导强度 hint、超时 120、温度 0.7、历史上限 20（通过 `data-setting` 定位）。
  - 交互区 `.chat-token-hint` 文本含「上下文」与「tokens」。
  - 知识库「复习计划」弹窗：2 个分组（1 个日期组 + 最后「未安排复习（新卡）」）；点「只看待复习」后弹窗关闭、筛选切到 due、卡片 1 张；恢复全部后 2 张。
  - 知识库「导出 Markdown」：`.kb-export-message` 含 `知识库与错题.md` 与「知识卡 2」，`studyExportCalls=1`；点「打开导出文件夹」后 `openedDistillExports` 含「学习总结-mock」。

## 三、已知限制（v0.10）

1. **token 为字符级粗略估算**：非模型 tokenizer 精确值，不含题目图片 token；仅作上下文长度提示；蒸馏 AI 固定温度 0.2，设置中的温度只影响聊天引导请求（以及未来复用 streamChat 的调用）。
2. **温度/历史条数保存校验**：温度超出 0–2 或历史超出 4–100 会被夹紧（非报错）；非数字才报错；`maxHistoryMessages` 只在发送时截取最近 N 条，不改变本地保存的完整对话历史。
3. **Markdown 导出**：只导出文字（知识树/知识卡/错因卡片），不复制题目图片；错因卡片以文字记录（题号/选项/标签/备注/时间），不内嵌题目图；导出目录在 `data/exports/学习总结-<时间>`，重复导出会生成新目录；不含 API Key；不包含蒸馏思路文件（另有导出思路文件）。
4. **复习计划**：按本地日期分组；只展示 `nextReviewAt` 与「未安排」新卡，不弹系统通知/不写日历；「待复习」仍以 `nextReviewAt <= now` 或 null 计算；复习计划不修改任何数据。
5. **v0.1–v0.9 遗留不变**：真实模型切题/续题/做题/知识页提炼未实测；自动书缝检测、同类题聚合/代表题/变式题/状态文件、一题多图（单题工作台）、PDF/HEIC、系统提醒、真实 Electron 自动化、portable、代码签名/自动更新仍未做。

## 四、打包与升级

- 升级：v0.9.0 → v0.10.0 无数据库迁移（仍 v5），直接运行新程序；配置文件旧版没有 `temperature`/`maxHistoryMessages` 时自动使用默认 0.7/20。
- 回滚：关闭应用后恢复 v0.9.0 程序即可（数据库结构相同）；v0.9 备份参见 v0.8.0 备份目录与 `D:\StudyWorkbench-backups`。
