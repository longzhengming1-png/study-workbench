# v0.5「并入蒸馏台」交付与验收记录

日期：2026-12-31
版本：0.5.0（Electron 44.7.0，数据库 `user_version = 4`）
基础：[ACCEPTANCE-v0.4.md](ACCEPTANCE-v0.4.md)（v0.2 / v0.3 / v0.4 功能继续保留）
开发前备份：`D:\StudyWorkbench-backups\v0.4.0-20261231-165906`（v0.4.0 源码 / 用户数据 / 安装包与 ZIP / MANIFEST）

## 一、本次范围

把独立原型「蒸馏实验台 v0.1」（`<工作目录>\蒸馏实验台`）的功能合并进主程序，而不是继续作为独立工具；主程序顶栏新增模式：**做题工作台 ｜ 蒸馏台**。

| # | 功能 | 实现落点 |
|---|---|---|
| 1 | 资料（材料）管理 | `materials` 表；`material:list/create/update/delete`；可新建/切换/改名/填学科/删除；删除清理页面/题目/裁剪图；首次进入自动创建默认资料「未命名资料」 |
| 2 | 整页照片上传 | `material_pages` 表 + `data/pages/`；一次多选、`webkitdirectory` 导入文件夹、拖拽；JPG/PNG/WebP；按文件名自然排序；文件名 `page-<timestamp>-<uuid>.<ext>`；页面栏缩略图/页码/状态/删除；失败原因落 `last_error` |
| 3 | AI 自动切题（只返回坐标与分类） | `ai.ts` `segmentDistillPage` + `SEGMENT_SYSTEM_PROMPT`；请求 `stream:false, temperature:0.2`，用户消息 = 文本 + `image_url`（渲染层压缩到 1600px JPEG）；解析 JSON（去代码围栏、截取花括号、bbox 归一化到 0–1，兼容 0–1000 / 0–1 / 对象写法，过滤 <3%×2% 的框，按 y/x 排序，最多 30 题）；`pageType`、`note`、初步 subject/knowledgePoint/questionType/difficulty/confidence |
| 4 | 程序真实裁剪 | 全部在渲染层用 Canvas 完成：读取 `wb-page://` 整页原图，按 bbox 乘原图 naturalWidth/naturalHeight 取像素，最大边 2200px，PNG 上传主进程 `distill:createQuestion` 保存到 `data/images/`；同时保存 `question_segments`（pageId + 归一化 bbox）与 `questions.image_width/height`。**AI 不重画、不重新出题** |
| 5 | 手动画框加题 | 页面舞台 `.distill-page-wrap` 上 pointer 拖拽（≥14px）→ 归一化 bbox → 同样真实裁剪并创建蒸馏题；Esc/按钮退出；生成后自动选中 |
| 6 | 跨页合并 | 选中题卡片右侧自动列出「下一页」的题目候选（按 y 排序）；`distill:mergeQuestions`：保存渲染层用两页原图裁剪并上下拼接（白底、16px 间隔、分隔线、最大宽 2600）的新题图；DB 把目标题片段追加到当前题、删除目标题、清空当前题 AI 结果/状态；旧裁剪图与目标题图删除；页面框显示「跨页/续」；合并后题目仍可按页序排列 |
| 7 | 分类 | 蒸馏题带 `subject`、`knowledge_point`、`question_type`、`difficulty`；右侧卡片可手改（文本失焦保存、下拉即存）；AI 重跑会更新分类；默认继承资料学科 |
| 8 | AI 做题 + 分类 | `ai.ts` `analyzeDistilledQuestion` + `DISTILL_ANALYZE_SYSTEM_PROMPT`；渲染层把当前题裁剪图压缩为 1600px JPEG 传 `distill:analyzeQuestion`（不传时主进程读取题图）；跨页题发送合并后的完整题图；AI 返回 subject/knowledgePoint/questionType/difficulty/answer/strategy/steps[]/pitfalls[]/knowledgeCards[]/confidence；主进程落库 `distill_result`（JSON：上述结果 + model + solvedAt）、`distill_status='done'`；失败落 `distill_status='error'` + `distill_error`，保留上一版结果；单题/批量（待处理 = 无结果或非 done）；顺序执行、进度条、当前请求结束后停止；单题超时按配置 `timeoutSec` |
| 9 | 保存 AI 知识卡到知识库 | 蒸馏题 AI 结果中的「保存到知识库」：读 `getKnowledgeSnapshot` 按 `sourceQuestionId + title + content` 去重，再 `createKnowledgeCard`（`source_question_id` 关联来源题，可进知识库编辑/归节点/标重点/复习） |
| 10 | 与单题闭环打通 | 蒸馏题为 `questions` 表真实记录：出现在「历史题目」（带「蒸馏」标记与题型）；可点「在工作台打开」切到做题工作台进行逐选项判断/错因/引导对话；可被知识库「回原题」、手动归入知识节点；`getQuestion` / `listQuestions` 增加 `distilled` 标记 |
| 11 | 导出思路文件 | `distill:export`：在 `data/exports/蒸馏结果-<资料名>-<时间戳>/` 写出 `思路过程.md`、`思路过程.json`、`images/q-01.<ext>...`；MD 包含分类概览、总表、每题题图、来源页码与跨页标注、分类、AI 置信度/模型、答案、解题思路、步骤、易错点、知识卡；未运行/失败/重跑失败明确标注；JSON 含资料、页面、题目 id/编号/来源片段/分类/AI 结果/状态；export 不包含 API Key；`distill:openExport` 仅允许打开 `data/exports/` 内文件夹 |
| 12 | 工作区状态持久化 | `app_state.workspace_state`：`mode`（workbench/distill）、`materialId`、`pageId`；启动恢复模式、资料、当前页；切换题目/资料/页面自动保存；缺失资料/页面自动回退 |
| 13 | 备份/导入扩展 | 备份 ZIP 新增 `data/pages/**`；导入时清空并恢复 `data/pages/`，条目仍校验路径穿越；`manifest.json` 版本 0.5.0；确认弹窗说明会覆盖知识库与蒸馏资料；原有 `data/images`、`config.json`、排除 `secret.dat` 保留 |
| 14 | 媒体/安全 | 新自定义协议 `wb-page://local/<basename>` 只读提供 `data/pages/`（复用 `resolveMediaFile` basename 校验与 MIME）；预加载暴露 `distillOpenExport` 仅限导出目录；CSP `img-src` 增加 `wb-page:`；整页/裁剪图 data URL 仅接受 PNG/JPEG/WebP 且有限大小（蒸馏图 30MB、普通图 20MB）；导出/备份不写 API Key |
| 15 | 数据库迁移 v4 | 新表 `materials`、`material_pages`、`question_segments`（含 FK 级联与索引）；`questions` 新增 `question_type`、`difficulty`、`knowledge_point`、`distill_status`（默认 idle）、`distill_error`、`distill_result`、`image_width`、`image_height`；v1/v2/v3 自动升级 |
| 16 | 版本推进 | `package.json` / `package-lock.json` 0.5.0；`src/shared/version.ts` `APP_VERSION='0.5.0'`；README、ACCEPTANCE-v0.5、运行说明同步；`mock-electron` 版本号更新 |

## 二、界面与交互（主程序内置蒸馏台）

- 顶栏模式切换 `.mode-tabs`：`做题工作台` / `蒸馏台`；做题工作台保留原有全部按钮；蒸馏台内自带资料栏、页面栏、整页舞台、题目与蒸馏栏。
- 资料栏：资料下拉、资料名、学科、新资料、删除资料、停止（运行中）、导出思路文件。
- 页面栏：上传整页照片、导入文件夹、AI 切题全部页面、页面列表（缩略图/状态/删除）、导入进度。
- 舞台：上一页/下一页、页码、画框加题、AI 自动切题本页、提示横幅（画框/失败/未识别到题目/note）、整页图 + 题目框（编号、跨页/续、选中态）、底部题目框数量。
- 题目栏：待处理数量、AI 做题+分类批量按钮、停止按钮、进度条；题目卡片（缩略图、题号 #id、状态徽标、跨页、来源页、知识点）；选中后展开裁剪预览、分类编辑、AI 结果/错误/知识卡/保存到知识库、在工作台打开、删除题目、跨页合并下拉与按钮。
- 弹窗：删除资料/页面/题目/重切确认、导出结果（路径、文件说明、未处理提醒、打开文件夹）。
- App 顶栏「历史题目」可打开蒸馏题（带「蒸馏」标记）；从历史/知识库/蒸馏台选择题目都会切回做题工作台。

## 三、验证结果

| 测试 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npm run typecheck` | 通过 |
| 单元/集成测试 | `npm test` | **17/17 通过**（AI 8、DB 3、蒸馏主进程全链路 1、主进程原有 2、Markdown 3） |
| 渲染层 UI 测试 | `npm run build` + `node tests/ui.test.mjs` | **98/98 通过**（原有 68 + 蒸馏台新增 30，截图 `tests/artifacts/ui-08~10`） |
| 生产构建 | `npm run build` | 通过（renderer bundle 约 2.2MB，CSS 约 80KB） |
| ZIP / 安装版 | 手动 asar+zip / electron-builder `--config.electronDist=<本地 Electron 44>` | **通过**：ZIP 从 ASCII 路径启动，主窗口标题「学习工作台」、Responding=True；用备份的 v0.4 用户数据副本启动后真实迁移到 `user_version=4` 且新表存在；安装版静默安装到 `%LOCALAPPDATA%\Programs\study-workbench` 覆盖旧版，`app.asar` 内版本 0.5.0，启动正常，注册表卸载项显示 0.5.0；桌面与开始菜单快捷方式已恢复并指向新 exe（启动测试使用 `PORTABLE_EXECUTABLE_DIR` 指向临时数据目录，未改动真实用户数据） |
| 真实 Electron 全流程自动化 | `npm run test:electron` | 仍受自动化会话限制（Electron 带调试参数崩溃），未运行；真实窗口启动用 PowerShell 验证 |
| 真实模型实测 | — | **未进行**（无真实 API Key）；实验台 `data/` 仍为空；切题与做题均只用 mock AI 验证协议、解析与界面流程 |

### 关键测试覆盖（不变量）

- v1 数据库升级到 v4：旧题/错因/对话/知识树数据保留，新表新列可用。
- 蒸馏数据层：资料继承学科、分类手动更新、AI 结果写入与失败保留旧结果、跨页合并保留两页片段并删除目标、删除页面级联删除含跨页片段题目、删除资料清空、工作区状态校验回退。
- 主进程蒸馏全链路：页面图落盘 `data/pages` 与 `wb-page://` URL；切题请求带 1 张页面图与 request system prompt；创建题落盘 `data/images`；跨页合并清理旧图新图可读；未运行导出标注 3 道未运行；单题/跨页题 AI 分析（跨页不传图时主进程读合并题图）；AI 500 失败记录状态与原因、重试成功；最终导出 MD/JSON/3 张题图，内容含分类、答案、思路、步骤、易错点、知识卡、跨页来源、手改分类，不含 API Key；打开导出目录白名单；备份含 `data/pages` 两张与 `data/images`，导入后恢复 2 页 3 题与 AI 结果且 API Key 保留；删除第 1 页级联删除 q1 与跨页题、保留第 2 页题，文件同步删除；删除资料清空文件与工作区；空题导出报错。
- UI 端到端：模式切换/默认资料、资料改名、多选上传、AI 切题 2 题真实裁剪、切题 payload 压缩 JPEG/页码/学科、跨页合并后 4→3 题、跨页/续框、手动画框加题、分类手改、批量 AI 4 题、失败重试、知识卡保存并关联来源、导出弹窗无未运行提醒、打开文件夹、蒸馏题在工作台打开、切回/刷新保持模式/资料/4 题/4 已蒸馏/2 页、删除整页后 1 页 2 题。

## 四、已知限制（v0.5 仍未做/边界）

1. **跨页续题判断仍为手动**：不自动判断「上页未结束 / 下页是新题」；需选中上一页题并在下拉里选下一页题合并；合并后不支持拆分（可删除重切）；可连续合并跨多页但需逐步操作。
2. **已生成框不能拖动/缩放**：只能删除题目/整页重切；手动画框只能新增题目；同一页内多区域/多图（题干 + 页外图）尚不能把多个框归属同一题（只有跨页合并会产生多片段）。
3. **双栏 / 一本摊开两页拍一张**：未做自动分栏或中缝拆页；未做页面旋转/纠偏/拖拽重排页面（按上传顺序）；建议一页一张、常规版面。
4. **只支持图片**：JPG/PNG/WebP，不支持 PDF/Word/HEIC；iPhone 建议相机设 JPEG。
5. **知识页/答案页**：AI 可标记 pageType 并跳过切题，但不提取知识讲解页内容做蒸馏；知识页摘要/知识卡不来自此类页面。
6. **切题与 AI 做题质量依赖真实模型**：未用真实照片与真实 API 验证；切题/做题为 mock 验证，真实准确率、JSON 合规率、耗时与成本未知；AI 结果只读（除分类外），不能逐字编辑答案/思路/步骤/知识卡；需要修改请重跑（可手改分类）。
7. **批量任务在渲染层顺序执行**：无后台任务队列/并发/断点续跑；关闭页面或退出应用会停止当前批次（已生成结果保留，重新点按钮可继续处理待处理/失败题）；「停止」只保证当前请求结束后停止。
8. **同类聚合与蒸馏高层产出未做**：没有跨题聚类、代表题选择、AI 自出题/变式、按科目状态文件（`distillation_state` 仍空置）、增量合并；`思路过程.md/json` 是每份资料的人类可读导出，不是给 AI 读的状态文件。
9. **分类与知识树**：蒸馏题可手动归入知识树；AI 分类的 `knowledgePoint` 文本不会自动匹配/创建节点；AI 知识卡保存到知识库时 `nodeId` 为空，需到知识库手动归类；无低置信度审核队列/批量接受。
10. **历史列表筛选**：历史题目增加「蒸馏」标记与学科筛选，但未加来源资料/题型筛选；知识库题目列表也未显示蒸馏标记。
11. **备份范围**：备份包含数据库、`data/images`、`data/pages`、`config.json`，不包含 `data/exports` 导出文件夹与 `secret.dat`；恢复后工作区状态指向的旧 ID 仍按校验回退。
12. **便携版**：portable 目标仍未构建；未做代码签名、自动更新。
13. **原有 v0.4 限制未在本批处理**：一题多图、图片查看器多图、A/B/C/D 快捷键、温度等参数、token 级估算、复习日历/提醒、节点移动/排序/合并、独立原型中的浏览器版 localStorage 等仍保持原状。
14. **独立原型仍在**：`<工作目录>\蒸馏实验台` 未删除，作为参考实现；主程序 v0.5 内置版拥有独立存储与更完整的单题工作台集成，两套数据不互通。

## 五、回滚与升级

- 升级：关闭旧程序 → 运行/解压 v0.5.0 到纯英文目录（或安装到新目录）→ 首次启动自动从 v3 升到 v4；旧题目/错因/对话/知识树/知识卡保留。旧 `config.json` 若仍缺失需重填地址与模型（Key 可留空沿用 `secret.dat`）。
- 回滚：关闭应用后将 `D:\StudyWorkbench-backups\v0.4.0-20261231-165906\project` 复制回项目、`userdata/data` 与 `secret.dat` 复制回 `%APPDATA%\学习工作台`，恢复 v0.4.0 程序；v0.5 的 v4 数据库结构对旧程序大体可读，但回滚前建议直接恢复备份的 v3 数据库与 WAL。
