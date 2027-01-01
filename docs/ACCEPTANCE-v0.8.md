# v0.8「框调整 · 补充选区 · AI 结果人工审核 · 知识卡预览与待复习」交付与验收记录

日期：2026-12-31
版本：0.8.0（Electron 44.7.0，数据库 `user_version = 5`）
基础：[ACCEPTANCE-v0.7.md](ACCEPTANCE-v0.7.md)（v0.2–v0.7 功能继续保留）
开发前备份：`D:\StudyWorkbench-backups\v0.7.0-20261231-184223`

## 一、本次范围

| # | 功能 | 实现落点 |
|---|---|---|
| 1 | 已生成题目框拖动/缩放 | 渲染层整页舞台：选中的题目框显示 8 个手柄（四角+四边）；`boxEditRef` 在 `.distill-page-wrap` 的 pointerdown/move/up 中处理（非画框模式、仅对已选中题目的框）：拖框内部 = 平移（限制在 0–1 页内），拖手柄 = 缩放（最小 2%×2%）；`boxPreview` 实时预览新 bbox；松手若有变化（>0.002）→ `commitBoxGeometry`：加载最新资料快照 → 用新 bbox 替换该题对应片段 → `composeSegments` 从整页原图按全部片段重新裁剪/拼接 → `IPC.distillUpdateGeometry` → 主进程保存新题图、替换旧题图、更新片段 bbox、清空该题 AI 结果/错误/核对标记 → 刷新选中该题；旧题图清理失败不影响主流程 |
| 2 | 框调整数据层 | 迁移 v5；`db.updateDistillQuestionGeometry`：按 `segmentIndex` 定位 `question_segments` 行并更新 `bbox_x0..y1`；`questions.image_path/image_width/image_height` 更新；`distill_status='idle'`、`distill_error=NULL`、`distill_result=NULL`、`distill_reviewed=0`；bbox 校验（0–1、宽高≥2%）；保留题号、分类、判断/错因/对话；`image_width/height` 是可选 |
| 3 | 补充选区（同页多区域/多图） | 卡片操作区「＋ 补充选区」：`startAppendSegment` 设置 `drawMode=true`、`appendTargetId=questionId`；舞台横幅切换为补充选区模式；框选逻辑与手动画框共用 pointer 处理；松开后 `handleAppendSegment`：取最新资料快照 → `newSegments = [...q.segments, {pageId:当前页, bbox, pageNumber}]` → `composeSegments` 拼接 → `IPC.distillAppendSegment` → 主进程保存新拼接题图（替换旧图）、DB 追加片段（sort_order+1）、更新题图、清空 AI/核对 → 刷新选中该题；支持框选前先点左侧其他页面（补充选区模式下 `handleSelectPage` 只切页、保留选中/画框模式与目标题）；Esc/退出画框/再次点击切换会清除目标；题号与分类保留 |
| 4 | 补充选区数据层 | `db.appendQuestionSegment`：校验题目属于蒸馏题、page 存在且属于同一资料（`material_id` 一致）；追加 `question_segments`；更新 `questions.image_path/width/height` 与清空 AI/核对；`IPC.distillAppendSegment` 先存新图，成功删除旧图，失败清理新图并回滚 |
| 5 | AI 结果人工编辑 | 卡片操作区「编辑 AI 结果」→ 弹窗 `.distill-ai-edit-modal`：答案（input）、解题思路（textarea）、解题步骤（每行一步）、易错点（每行一条）、知识卡列表（每条标题 input + 内容 textarea，可移除/添加）；校验：答案与步骤至少一项；知识卡需标题与内容同时填写（或整张移除）；`IPC.distillSaveAiResult` → `db.saveDistillAiResult`：合并 patch 到现有 `distill_result` JSON（未提供字段保留；`confidence/model/solvedAt` 保留），设置 `distill_status='done'`、`distill_error=NULL`、`distill_reviewed=1`；返回更新后的题；toast 提示；弹窗内显示错误 |
| 6 | 核对标记与筛选 | 迁移 v5：`ALTER TABLE questions ADD COLUMN distill_reviewed INTEGER NOT NULL DEFAULT 0`；`DistillQuestion.distillReviewed`；AI 新结果（`completeDistillQuestion`）、失败（`failDistillQuestion`）、合并、拆分、调整框、补充选区均置 0；`IPC.distillMarkReviewed` → `db.setDistillReviewed(questionId, reviewed)`（需有 AI 结果）；卡片标题新增徽标「待核对 / 已核对」（`.review-todo` 紫 / `.review-done` 青，与绿色「已蒸馏」、琥珀色「跨页」独立）；AI 结果底部显示核对状态；状态筛选新增「待核对」「已核对」：`review` = 已蒸馏结果 && !reviewed；`reviewed` = 已蒸馏结果 && reviewed；批量 AI 的待处理集合不受核对状态影响（已蒸馏即不算待处理） |
| 7 | 知识卡实时预览 | `KnowledgeBaseDialog` 卡片编辑弹窗：内容 textarea 下方 `.kb-content-preview` 实时 `<Markdown content={cardForm.content} />`（Markdown + LaTeX/KaTeX）；空内容显示占位「输入内容后这里会实时渲染预览」；关闭取消不保存；保存逻辑不变 |
| 8 | 待复习 / 7 天内到期 / 仅重点筛选 | `KnowledgeBaseDialog`：`reviewFilter` 状态；`scopeCards` 为当前学科/节点范围；`dueCardCount` = `nextReviewAt == null || nextReviewAt <= now`（新卡/未复习计为待复习）；`visibleCards` 按 all/due/week/marked 过滤；7 天内 = null 或 `<= now+7天`；统计改为「显示 x / y · 重点 N · 待复习 N · 关联题 M」；顶部下拉 `.kb-review-filter` 选项：全部卡片 / 待复习（N）/ 7 天内到期 / 仅重点；删除/归类等原有逻辑不变 |
| 9 | 测试与版本 | 数据库测试更新 v5 迁移 + v0.8 数据层（框调整、补充选区、AI 编辑、核对标记重置/保留、非法输入）；主进程蒸馏测试更新新 IPC（框调整/补选区/保存 AI/核对）与文件清理；UI 测试更新 mock 与流程（新增 13 项）；版本字段/文档同步 |
| 10 | 兼容性 | v0.8 迁移 v5 自动执行；v4 旧数据库升级保留全部题目/片段/资料/AI 结果（旧结果 `distill_reviewed` 默认 0=待核对）；备份导出/导入仍为 v4 结构数据（导入后由当前程序迁移到 v5） |

## 二、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | **20/20 通过**（AI 9、DB 5、蒸馏主进程 1、主进程原有 2、Markdown 3） |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | **120/120 通过**（原 107 + v0.8 新增 13 项） |
| 打包 / 本机升级 | 手动 asar+zip；electron-builder `--config.electronDist=<本地 Electron 44>`；安装版静默覆盖已有安装目录 | **通过**：ZIP 约 157MB、安装版约 121MB；ZIP 从 ASCII 路径用 v0.7 用户数据副本启动，主窗口标题「学习工作台」、Responding=True，日志 `version 0.8.0`；数据库真实迁移到 `user_version=5` 且 `distill_reviewed` 列存在；安装版覆盖 `%LOCALAPPDATA%\Programs\study-workbench`，`app.asar` 版本 0.8.0，主窗口标题「学习工作台」正常响应，卸载项显示 0.8.0；桌面与开始菜单快捷方式已指向新 exe；启动验证使用临时数据目录，未改动真实用户数据（仍为 v3，首次打开自动升 v5） |
| 真实模型实测 | — | 未进行（无真实 API Key） |

### 新增测试覆盖（v0.8）

- DB：`distillReviewed` 初始 false；无 AI 结果时编辑/核对报错；AI 完成默认待核对；`setDistillReviewed(true/false)`；`saveDistillAiResult` 改答案/步骤/易错点/知识卡，策略与模型/置信度/时间保留，reviewed 自动 true；`updateDistillQuestionGeometry` 更新 bbox/题图、清空 AI/核对、非法下标/过小框报错；`appendQuestionSegment` 追加第 2 片段（同资料另一页）并清空 AI/核对、跨资料页面报错。
- 主进程：`IPC.distillMarkReviewed` true/false；`IPC.distillSaveAiResult` 返回人工修改后答案/步骤/知识卡，策略沿用、模型保留、reviewed=true、状态 done；`IPC.distillUpdateGeometry` 更新片段 bbox、旧图删除/新图存在、AI/核对清空；`IPC.distillAppendSegment` 片段变 2（第 2 页 pageNumber=2）、分类保留、题图替换并清理旧图；无 AI 结果时编辑/核对拒绝；删除资料清理当前题图与拆出新题图。
- UI：
  - 知识库：显示「待复习 1」；「待复习」筛选只剩 1 张（已复习的明天到期不算）；「7 天内到期」显示 2 张；知识卡编辑弹窗输入 `### 实时预览标题` + `**加粗内容**` + `$x^2$` 后预览即时出现粗体与 KaTeX。
  - 题目框：选中第 2 页单片段题 q6，拖框中心移动 26px/-12px → `distillGeometryCalls=1`、bbox 左上增大、y 减小、dataUrl 为 PNG；拖右下 `se` 手柄 -30px/-24px → calls=2、bbox 右下缩小；「＋ 补充选区」→ 横幅「补充选区模式」→ 框选顶部区域 → `distillAppendCalls=1`、q6 片段数变 2 且均在 page2、拼接图为 PNG；手动画框后第 2 页共 4 个框。
  - AI：4 题分析后 `review-todo` 徽标 4 个；点「编辑 AI 结果」弹窗回填 B / 策略 / 知识卡标题「原电池解题步骤」；改为 C（人工确认）/ 人工修正思路 / 追加步骤与易错点 → 保存 → 弹窗关闭、toast、结果文本含修改项、选中卡片 `review-done` 1 个、`review-todo` 3 个、`distillSaveAiCalls=1`；按「待核对」筛选剩 3 题、按「已核对」筛选剩 1 题且含 C（人工确认）；恢复全部 4 题；后续单题保存知识卡/全部保存/导出仍通过。

## 三、已知限制 / 风险（v0.8）

1. **框调整/补充选区/拆合/合并都会清空 AI 结果与核对状态**：需重跑或人工编辑；修改框后不会保留之前已人工编辑的答案（避免旧答案对应错题）。AI 编辑不修改置信度、模型、原始 solvedAt。
2. **框调整只针对整题 bbox**，不是 OCR 文本行级；同页多区域题在页面上会显示多个框，但整页题图是这些区域按片段顺序拼接的一张图（可在选中卡片查看）；区域顺序按片段追加/拆分顺序，不能单独调整片段顺序（可拆回重排）。
3. **补充选区**：同一页多个区域只在当前选中题上追加；框选后再点页面可跨页追加；Esc 退出；追加的区域不会自动识别图/文字语义；重复区域不会自动去重。
4. **核对筛选/待复习**：待核对/已核对只用于人工审核辅助，不改变导出内容与排序；「待复习」把从未复习的新卡也算入；复习到期只计算展示，不含浏览器/系统推送通知；待复习数量按当前学科/节点范围统计；7 天为滚动 7×24 小时。
5. **迁移 v5**：仅增加 `distill_reviewed` 列，旧数据默认 0（待核对）；v0.8 的备份 ZIP 导入到旧版 v0.7 程序时旧程序不认识该列但可读（未验证旧程序对 v5 DB 的兼容，建议回滚时使用 v0.7 备份）。
6. **v0.1–v0.7 遗留不变**：真实模型切题/续题/做题质量未实测；双栏/摊开拆页、知识讲解页蒸馏、PDF/HEIC、同类题聚合/代表题/状态文件、知识树自动归类、节点移动排序、温度/token、一题多图、主程序 Markdown 导出、复习日历提醒、真实 Electron 自动化、portable、代码签名/自动更新等仍未做。
7. **mock 流程验证**：UI 拖拽/缩放/补充选区在无头 Edge + mock API 下验证；真实 Electron 中同样使用 wb-page:// 原图与 Canvas，逻辑一致但未跑真实窗口自动化。

## 四、打包与升级

- 升级：v0.7.0 → v0.8.0 首次启动自动执行 v5 迁移（新增 `distill_reviewed`），旧数据保留。
- 回滚：关闭应用后将 `D:\StudyWorkbench-backups\v0.7.0-20261231-184223\project` 复制回项目、`userdata/data` 与 `userdata/secret.dat` 复制回 `%APPDATA%\学习工作台`，恢复 v0.7.0 程序（或使用 v0.7 备份中的数据库）。
