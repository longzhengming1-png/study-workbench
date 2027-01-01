# v0.4「第二梯队：知识树与知识卡」交付与验收记录

日期：2026-12-26
版本：0.4.0（Electron 44.7.0，数据库 user_version = 3）
基础：[ACCEPTANCE-v0.3.md](ACCEPTANCE-v0.3.md)（v0.2/v0.3 功能继续保留）
开发前备份：`D:\StudyWorkbench-backups\v0.3.0-20261226-230052`（源码 / 用户数据 / v0.3.0 安装包与 ZIP / MANIFEST）

## 一、本次范围（基于预留表的中等改动）

| # | 功能 | 实现要点 |
|---|---|---|
| 1 | 学科与知识树 | 启用预留 `subjects`、`knowledge_nodes`；创建/重命名/删除学科；学科下添加根节点/子节点；重命名/删除节点（递归子节点）；工具栏「知识库」/`Ctrl+K` 弹窗左侧树导航 |
| 2 | 知识卡 CRUD | 启用预留 `knowledge_cards`；手动新建、编辑（标题/Markdown 内容/节点/重点）、删除（二次确认）；卡片显示来源题缩略图并可「回原题」 |
| 3 | AI 生成知识卡 | 基于当前题图片 + 选项判断 + 错因 + 最近 8 条对话，调用 AI 生成 1–2 张结构化知识卡草稿（`title` + Markdown `content`）；草稿不自动入库；逐张可改标题/内容/节点，移除或「保存全部」 |
| 4 | 重点标记 → AI 更在意 | 知识卡标星（`is_marked`）；聊天请求时读取最多 6 张重点卡，把标题与摘要追加进 system prompt；AI 生成知识卡时也会参考重点卡避免重复 |
| 5 | 题目归入知识树 | 在节点下「把当前题 #N 归入此节点」，写 `questions.knowledge_node_id` 与 `questions.subject`；支持取消关联；删除节点/学科时自动解除关联；历史题目显示学科并支持按学科筛选 |
| 6 | 复习调度 | 知识卡「记住了 / 还没掌握」：记住了按 1/3/7/15/30/60 天递增，没记住 1 天后再复习；保存 `review_count`、`last_reviewed_at`、`next_review_at` |
| 7 | 轻量掌握度/统计 | 知识库标题区显示当前范围卡片数、重点数、关联题数；侧栏显示学科节点数与各节点卡片数；卡片显示复习次数与下次复习时间 |
| 8 | 数据库迁移 v3 | `questions` 新增 `knowledge_node_id`；`knowledge_cards` 新增 `review_count`、`last_reviewed_at`、`next_review_at`；新增索引；v1/v2 → v3 自动升级 |

配套改动：
- 新增 IPC：`knowledge:snapshot`、`subject:create/rename/delete`、`node:create/rename/delete`、`card:create/update/delete`、`knowledge:generateCards`、`knowledge:review`、`question:setOrganization`；preload `window.api` 同步。
- AI 模块新增 `generateKnowledgeCards`（非流式 + JSON 解析容错）与 `buildSystemPrompt(level, extraContext)`。
- 新增 `KnowledgeBaseDialog`（知识库弹窗，含卡片编辑与 AI 草稿子弹窗）；历史题目弹窗增加学科显示与筛选。
- 版本号 `0.4.0`；`APP_VERSION` 同步。

## 二、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | **12/12 通过**（v3 迁移、v1→v3 升级、学科/节点/卡片/重点/复习/归类/级联、AI 草稿解析、重点卡注入 system prompt、备份回滚含知识库数据） |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | **68/68 通过**（新增 8 项知识库检查，见 `tests/artifacts/ui-07-knowledge-base.png`） |
| 生产构建 | `npm run build` | 通过 |
| ZIP 启动 | 手动组装 Electron 44 dist + `app.asar` 后压缩，从 ASCII 路径启动 | 主窗口标题「学习工作台」、Responding=True |
| 安装版 | `electron-builder --win nsis --config.electronDist=<本地 Electron 44 dist>` | 通过；静默安装到 ASCII 目录后启动主窗口正常（标题「学习工作台」、Responding=True） |

### 关键不变量

- 旧数据库（v1/v2）升级到 v3 后，题目、判断、错因、对话等旧数据保留；新增列/索引可用。
- AI 生成知识卡只返回草稿，不写入数据库；只有用户点「保存全部」才 `card:create` 入库。
- 重点标记的知识卡摘要进入聊天 system prompt；未标记的卡片不会进入。
- 删除知识树节点：子节点一并删除，相关题目的 `knowledge_node_id` 置空（保留科目），知识卡 `node_id` 置空（保留卡片）；删除学科：题目科目与节点清空，知识卡保留为未归类。
- 知识卡复习：首次「记住了」下次 +1 天，连续「记住了」按 1/3/7/15/30/60 天递增；「还没掌握」固定 1 天；`review_count` 递增。
- 知识卡「回原题」通过切换当前题目实现，判断/对话随题目恢复。
- 备份 ZIP 的 `data/app.db` 包含知识树、知识卡、复习记录；导入后恢复。

## 三、已知限制 / 本批未做

1. 同页多题裁剪、手动多页拼接、OCR/自动切题未做（需要新增题图集合/裁切区域模型与交互）。
2. 题目/知识导出 Markdown 未做。
3. 复习仅做到「卡片级间隔 + 到期时间展示」，未做独立复习日历/提醒推送。
4. AI 生成知识卡草稿的节点由用户选择（默认取当前选中的节点），未让 AI 自动创建节点。
5. 知识卡内容编辑为纯文本 Markdown 编辑（无富文本/预览并排）；保存后在列表中渲染 Markdown/LaTeX。
6. 打包环境里 electron-builder 联网下载 Electron 44 仍会卡住，安装版通过 `--config.electronDist` 指向本地 `node_modules/electron/dist` 构建；ZIP 由手动组装 `app.asar` 生成。

## 四、回滚方式

关闭应用后，将备份 `project/` 复制回项目目录、`userdata/data` 与 `userdata/secret.dat` 复制回 `%APPDATA%\学习工作台\`，即可回到 v0.3.0；数据库迁移为单向，回滚到旧程序前需同时恢复 `app.db`（备份中已含 WAL）。
