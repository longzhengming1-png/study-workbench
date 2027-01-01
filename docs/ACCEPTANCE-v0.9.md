# v0.9「双页拆页 · 知识页提炼 · 按考点分组 · 知识树节点排序」交付与验收记录

日期：2026-12-31
版本：0.9.0（Electron 44.7.0，数据库仍为 `user_version = 5`，无新增迁移）
基础：[ACCEPTANCE-v0.8.md](ACCEPTANCE-v0.8.md)（v0.2–v0.8 功能继续保留）
开发前备份：`D:\StudyWorkbench-backups\v0.8.0-20261231-193710`

## 一、本次范围

| # | 功能 | 实现落点 |
|---|---|---|
| 1 | 双页摊开照片左右拆成两页 | 渲染层 `cropHorizontalHalf(img, 'left'|'right')`：按 `naturalWidth/2` 取左半/右半真实像素，最大边 2400px 缩放，输出 PNG data URL；左栏「左右拆成两页」二次确认（本页有题时说明会删除 N 道题，含跨页内容）；`IPC.distillSplitPage`：保存左右两张新页图到 `data/pages/`；`db.splitMaterialPage`：先删除本页关联题目（含跨页合并题，同 deletePage 逻辑），删除原页，插入左页/右页（左页占原位置、右页紧随其后，后续页顺延，`sort_order` 重排 1..n），命名 `原名（左半）/（右半）`；成功后主进程删除旧整页图与原页题图，失败清理新图并回滚；渲染层刷新快照并选中左页，toast 报告新页码与删除题数 |
| 2 | 知识讲解页提炼 | `ai.ts` `KNOWLEDGE_EXTRACT_SYSTEM_PROMPT` + `extractKnowledgeFromPage`：整页知识/笔记照片 → JSON `{title, summary, cards:[{title,content}], confidence}`（1–4 张卡，Markdown/LaTeX，不编造，看不清降低 confidence）；`IPC.distillExtractKnowledge`：校验页面，优先使用渲染层压缩 JPEG（1600px），不传时主进程读取 `data/pages` 原图；超时/日志；不落库。渲染层：`pageType=knowledge` 或已处理且无题目的页面在舞台工具栏显示「提炼知识页」；调用后弹出 `.distill-kb-extract-modal`，可编辑主题、摘要、每张知识卡（增删/改），显示置信度；「保存知识卡到知识库」：摘要非空时作为第一张卡（标题=编辑后的主题），其余卡逐张 `createKnowledgeCard({nodeId:null, sourceQuestionId:null, isMarked:false})`；toast 报告数量；草稿不自动入库；错误显示在弹窗；校验知识卡需标题+内容同时填写、至少保留摘要或一张卡 |
| 3 | 蒸馏题按考点分组 | 右栏筛选行新增按钮「按考点分组 / 取消分组」（`data-action="toggle-group"`）；按 `q.knowledgePoint.trim() || '未分类'` 对当前筛选/搜索后的 `visibleQuestions` 分组，组头 `.distill-q-group-title` 显示考点与题数；组内保持原顺序；`groupByKnowledge` 仅影响渲染，筛选/搜索/批量 AI/导出逻辑不变（导出仍按页序全部题目） |
| 4 | 知识树同级节点上移/下移 | `db.moveKnowledgeNode(id, direction)`：取同一 `subject_id`、同一 `parent_id`（COALESCE 处理 NULL）的兄弟节点按 `sort_order,id` 排序，与相邻兄弟交换并重排 1..n；首/尾为 no-op；节点不存在/方向非法报错；`IPC.moveKnowledgeNode` + preload `window.api.moveKnowledgeNode`；知识库选中节点显示「↑ 上移 / ↓ 下移」，首/尾禁用；成功后 reload 快照并 toast |
| 5 | 版本与兼容 | 0.9.0；无数据库迁移（仍 v5）；旧数据直接兼容；导出/备份/导入/工作区状态/自动合并/拆分/框调整/补充选区/AI 编辑与核对等全部保持 |
| 6 | 测试与文档 | 新增 DB 测试（节点排序/拆页）、AI 测试（知识页提炼）、主进程测试（知识页提炼 IPC 传图与回退、节点移动 IPC、双页拆页 IPC 文件清理）、UI 测试（节点排序、分组、知识页提炼保存、左右拆页）；README/运行说明/ACCEPTANCE-v0.9 同步 |

## 二、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | **22/22 通过**（AI 10、DB 6、蒸馏主进程 1、主进程原有 2、Markdown 3） |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | **132/132 通过**（原 120 + v0.9 新增 12 项） |
| 打包 / 本机升级 | 手动 asar+zip；electron-builder `--config.electronDist=<本地 Electron 44>`；安装版静默覆盖已有安装目录 | **通过**：ZIP 约 157MB、安装版约 121MB；ZIP 从 ASCII 路径用 v0.8 用户数据副本启动，主窗口标题「学习工作台」、Responding=True，日志 `version 0.9.0`；安装版覆盖 `%LOCALAPPDATA%\Programs\study-workbench`，`app.asar` 版本 0.9.0，主窗口标题「学习工作台」正常响应，卸载项显示 0.9.0；桌面与开始菜单快捷方式指向新 exe；启动验证使用临时数据目录，未改动真实用户数据（仍为 v3，首次打开自动升 v5） |
| 真实模型实测 | — | 未进行（无真实 API Key）；知识页提炼仅 mock/单元/UI 流程验证 |

### 新增测试覆盖（v0.9）

- DB：知识树同级节点上移/下移、越界 no-op、子节点不受影响、非法 id；双页拆页：原页有题时 `deletedQuestions=1`、题目删除、页序 `[左,右,原下一页]`、名称「（左半）/（右半）」、`wb-page://` URL、sort_order 1/2/3；无题页也可拆；删除资料清理。
- AI：`extractKnowledgeFromPage` 请求 system 含「知识提炼助手」、user 文本含页码与资料提示、1 张 `image_url`；解析 title/summary/cards（过滤空卡）/confidence；空结果报「没有提炼出知识内容」。
- 主进程：`IPC.distillExtractKnowledge` 传图与不传图（读取整页原图）两次均返回 2 张卡、请求 1 张图；`IPC.moveKnowledgeNode` 同级上移并拒绝不存在节点；`IPC.distillSplitPage`：`deletedQuestions=1`、页序 `[左,右,下一页]`、名称左右半、原整页图与原题图删除、左右新图存在、删除资料清理新图。
- UI：
  - 知识库创建第二个同级根节点「电解池」，点「↑ 上移」后第一项变电解池（`moveNodeCalls=1`），「↓ 下移」恢复电化学在前（`moveNodeCalls=2`），再选回电化学节点。
  - AI 结果编辑保存/筛选后：点「按考点分组」出现 1 个组「原电池 · 4 题」，取消分组恢复 4 张普通卡片。
  - 新建第二份资料（资料 2），取消自动处理，上传 1 页并用 mock 标记为知识页 → 切题后出现「提炼知识页」按钮、无题目；点击后弹窗回填标题「原电池知识梳理」、摘要含「原电池的构成」、2 张知识卡；改标题为「原电池知识梳理（人工）」保存 → 知识卡总数 +3，含摘要卡标题与两张卡标题，`distillExtractKnowledgeCalls=1`。
  - 点「左右拆成两页」→ 二次确认含「按左右拆成两页」→ 确认 → 页面数变 2，toast 出现；mock 收到左右半 PNG、左宽 350；`distillSplitPageCalls=1`；新资料两页依次为「page-03.png（左半）」「page-03.png（右半）」。

## 三、已知限制 / 风险（v0.9）

1. **双页拆页是手动按中线对半**：不自动检测书缝位置/倾斜/中缝阴影；两页宽度不等或照片有较大边距时需拆完后再用「调整框」修；拆页会删除原页上的全部题目（含跨页题），确认弹窗会提示数量；拆出的左右页不继承原页处理状态/备注（回到待切题）。
2. **知识页提炼**：仅对整页照片做视觉提炼，不解析 PDF 文本层；不自动把知识卡归入知识树节点（`nodeId=null`，需到知识库手动归类/标重点）；草稿不持久化，关闭弹窗即丢弃；摘要会作为第一张知识卡保存；不修改原页面状态；答案页/其他无题页也可手动点提炼（结果质量取决于内容）；真实模型效果未验证。
3. **按考点分组**：只改变右栏显示，不改变导出/批量 AI 范围（批量 AI 仍按筛选后待处理集合）；不合并同类题、不选代表题、不做跨题去重；组内仍按页序/坐标顺序；空知识点归「未分类」；分组开关不持久化（重启恢复关闭）。
4. **节点排序**：只在同级（同父）内上下交换，不支持拖拽/跨父移动/跨学科移动；`sort_order` 重排后新节点仍追加到末尾；节点排序不触发 AI 归类；知识库与蒸馏台筛选均按新顺序（`listKnowledgeNodes` 按 subject_id,sort_order,id）。
5. **v0.1–v0.8 遗留不变**：真实模型质量未实测；PDF/HEIC 输入、自动书缝检测、同类题聚合/代表题/变式题/状态文件、一题多图（单题工作台）、温度/token、主程序 Markdown 导出、复习日历提醒、真实 Electron 自动化、portable、代码签名/自动更新仍未做。

## 四、打包与升级

- 升级：v0.8.0 → v0.9.0 无数据库迁移（仍 v5），直接运行新程序即可；建议保留 v0.8.0 备份。
- 回滚：关闭应用后将 `D:\StudyWorkbench-backups\v0.8.0-20261231-193710\project` 复制回项目、`userdata/data` 与 `userdata/secret.dat` 复制回 `%APPDATA%\学习工作台`，恢复 v0.8.0 程序即可。
