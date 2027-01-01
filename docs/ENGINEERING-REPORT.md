# 学习工作台（Study Workbench）V1.0.2 工程报告

| 项目 | 内容 |
|---|---|
| 项目名称 | 学习工作台 / Study Workbench |
| 当前版本 | **V1.0.2（正式版）** |
| 仓库 | <https://github.com/longzhengming1-png/study-workbench> |
| 许可证 | [MIT](../LICENSE) |
| 技术栈 | Electron 44.7.0 · React 19 · TypeScript 5.9 · Vite 7 / electron-vite 6 · `node:sqlite` |
| 目标平台 | Windows 10/11 x64 |
| 数据库版本 | `PRAGMA user_version = 5` |
| 代码规模 | `src/` 约 1.65 万行（主进程 + 预加载 + 渲染层 + 样式） |
| 自动化测试 | `npm test` 22 项（单元/集成） · 无头浏览器 UI 143 项（1440×900 与 1080×680 均通过） |
| 文档日期 | 2027-01-01 |

---

## 摘要

学习工作台是一款面向高中学习场景的 **Windows 桌面应用**，核心定位是 **AI 辅助做题与知识管理**。它把学习理解为一条可工程化的「蒸馏」流水线：先把整页习题照片或资料交给多模态 AI 阅读、切题、做题、分类与整理，再把结果沉淀为知识树、知识卡、错因卡片和可导出的学科状态文件；用户做题卡住时，AI 以提示级/步骤级/讲解级三种强度进行引导，而不是直接代做。

项目从 v0.2 的单题闭环起步，经 v0.3–v0.10 共九个迭代版本，最终在 V1.0.0 整合为正式版。V1.0.1（2027-01-01）基于真实截图审查完成一轮界面与交互打磨：重做交互区输入区、提示条按模式/弹窗自动避让、修复蒸馏台题卡内部滚动裁切与小窗口设置弹窗按钮裁切，并补齐 143 项 UI 检查与 1080×680 最小窗口验证。V1.0.2 进一步实际启动安装版（隔离数据 + 本地 mock 模型）试用首次配置、选图、裁剪、选项判断与错因弹窗，优化裁剪弹窗画布舞台、设置两列宽度与空状态换行。V1.0.x 的主要能力包括：

- **做题工作台**：题目上传/裁剪、A/B/C/D 三态判断、错因标签与备注、错因卡片管理、AI 流式引导对话、Markdown/LaTeX 渲染、图片查看器、历史题目与对话持久化、模型参数与上下文控制。
- **知识库**：学科、知识树（同级排序）、知识卡（手动/AI 生成/蒸馏保存）、重点标记、题目归入节点、间隔复习调度、待复习/7 天内到期/仅重点筛选、复习计划视图、Markdown 实时预览、知识库与错题 Markdown 导出。
- **蒸馏台**：多资料、整页照片批量上传、AI 整页切题 + 程序真实像素裁剪、自动续题判定与自动跨页合并、手动合并、拆分、整页排序、题目框拖动/8 手柄缩放、补充选区（同页/跨页多区域）、AI 做题+分类、AI 结果人工编辑、待核对/已核对、失败重试与停止、双页摊开照片左右拆页、知识讲解页提炼知识卡、按考点分组、筛选/搜索、批量保存知识卡。
- **导出与数据**：思路过程文件（Markdown/JSON/题图）、学科状态文件（Markdown/JSON）、学习总结 Markdown、全量备份导出与导入、SQLite 迁移 v1–v5、本地日志。
- **正式版交付**：版本号统一为 1.0.2，完成类型检查、22 项单元/集成测试、143 项 UI 检查（1440×900 与 1080×680）、生产构建、ZIP 与 NSIS 安装版打包、安装/升级/启动验证；同时明确记录了尚未验证或尚未实现的边界（见第 11 节）。

> 说明：本报告描述 V1.0.2 的代码与交付状态（V1.0.1/V1.0.0 的历史交付记录见 `docs/ACCEPTANCE-v1.0.1.md`、`docs/ACCEPTANCE-v1.0.md`）。所有 AI 能力均通过本地 mock 服务器验证了协议、解析与界面流程，**真实多模态模型 API 的效果、准确率、耗时与费用尚未实测**，这是当前最大的未验证风险。

---

## 目录

1. [项目背景与产品定位](#1-项目背景与产品定位)
2. [功能全景](#2-功能全景)
3. [系统架构](#3-系统架构)
4. [数据模型与持久化](#4-数据模型与持久化)
5. [AI 子系统](#5-ai-子系统)
6. [关键算法与阈值](#6-关键算法与阈值)
7. [安全、隐私与数据治理](#7-安全隐私与数据治理)
8. [测试与质量保证](#8-测试与质量保证)
9. [构建、打包与发布](#9-构建打包与发布)
10. [版本演进](#10-版本演进)
11. [已知限制与风险](#11-已知限制与风险)
12. [路线图](#12-路线图)
13. [代码与文档索引](#13-代码与文档索引)

---

## 1. 项目背景与产品定位

### 1.1 要解决的真实问题

项目来自一名高二学生本人的学习痛点：

1. **不想开始、难以持续**：学习过程缺乏即时正反馈，效率低，成果感弱。
2. **做完 ≠ 掌握**：做对一道题不等于掌握这一类题；看一眼答案获得的只是「输入」，没有运用就不算掌握。
3. **上传成本太高**：题目经常跨页、照片需要裁剪拼接，手工整理耗时，直接导致不愿意把题录进来。
4. **资料信息量过大**：练习册、试卷、笔记内容庞杂，个人难以在有限时间内完成吸收、压缩和内化。

### 1.2 核心理念

- **学习即蒸馏**：把外部大量信息经过理解、压缩、转化，变成自己的东西。AI 放在「资料/题目」与「人」之间，负责把信息加工为更易吸收的形态。
- **AI 不是替用户做题**：AI 先「吃透」题目、做完题并整理思路，是为了获得教学经验和长期记忆；真正面对用户时，应通过引导、提示、知识卡与练习帮助用户自己掌握。
- **三件产物**：
  - **状态文件**：给 AI 的压缩长期记忆（项目内 V1.0 以结构化「学科状态文件」实现导出，尚未自动注入聊天）。
  - **知识树**：给人的粗粒度框架导航，主干是考点/知识点。
  - **知识卡**：给人的细粒度知识单元，可挂回知识树、可标记重点，AI 会据此调整讲解。
- **可复核的自动化**：AI 负责识别与建议，程序负责真实像素裁剪与数据一致性，用户保留人工调整、编辑、核对与拆分的最终控制权。
- **学习成果反哺学习**：错因、知识卡、复习计划、状态文件与学习总结都留在本地，持续积累，形成正反馈。

### 1.3 设计原则

| 原则 | 在工程中的体现 |
|---|---|
| 真实原图，不重画 | 切题框来自 AI 坐标，但裁剪、跨页拼接全部由渲染层 Canvas 从上传原图真实像素生成 |
| 自动化可兜底 | 自动切题/自动合并失败可手动画框、手动合并、拆分、调整框、补充选区、重试 |
| AI 结果可审核 | 每题独立 `distill_reviewed` 状态；AI 结果可人工编辑；调整框/合并/拆分等会清空旧 AI 结果避免错配 |
| 本地优先与隐私 | 数据保存在本机 SQLite 与 `data/`；API Key 由系统安全存储加密；渲染层不接触 Node 与文件系统 |
| 不隐藏思维链 | AI 输出结构化的答案、思路策略、解题步骤、易错点与知识卡，不要求或存储内部思维链 |
| 诚实标注边界 | 文档明确标注哪些能力已实现、哪些依赖真实模型效果、哪些是后续规划 |
| 每版可回滚 | 每个版本都有源码/数据/产物备份、验收文档与数据库顺序迁移 |

### 1.4 目标用户与非目标

- **目标用户**：作者本人（高中生）日常自用；面向有类似「拍照做题—整理—复习」需求的个人学习者。
- **非目标（当前不做）**：账号体系、多用户、云同步、教师端/班级视角、付费与运营；也不做替用户直接作答的「搜题工具」。

---

## 2. 功能全景

### 2.1 功能地图

| 模块 | 功能 | 状态 |
|---|---|---|
| 做题工作台 | 图片选择、拖拽框选裁剪、重新裁剪 | V1.0 已实现 |
| 做题工作台 | A/B/C/D 三态判断（对/错/不确定） | 已实现 |
| 做题工作台 | 错因标签 + 备注、错因卡片编辑/删除/搜索/筛选 | 已实现 |
| 做题工作台 | AI 流式引导对话（提示级/步骤级/讲解级）、停止/重试 | 已实现 |
| 做题工作台 | Markdown + GFM + LaTeX/KaTeX 渲染、图片查看器（缩放/拖拽/旋转/重置） | 已实现 |
| 做题工作台 | 历史题目列表/切换、对话持久化、当前题恢复 | 已实现 |
| 知识库 | 学科增删改；知识树节点增删改、同级上移/下移 | 已实现 |
| 知识库 | 知识卡 CRUD、AI 生成草稿、重点标记、Markdown 实时预览 | 已实现 |
| 知识库 | 题目归入节点、来源题关联；重点知识卡摘要注入聊天 | 已实现 |
| 知识库 | 间隔复习调度、待复习/7 天内到期/仅重点筛选、复习计划视图 | 已实现 |
| 知识库 | 知识库与错题 Markdown 导出、打开导出文件夹 | 已实现 |
| 蒸馏台 | 多资料管理、整页照片多选/文件夹/拖拽上传、页序调整/删除 | 已实现 |
| 蒸馏台 | AI 整页切题 + 程序真实像素裁剪（含带图题） | 已实现 |
| 蒸馏台 | 自动续题判定 + 自动跨页合并（位置预筛 + AI 判定 + 置信度阈值） | 已实现 |
| 蒸馏台 | 手动跨页合并、拆分跨页/多区域题为独立题 | 已实现 |
| 蒸馏台 | 题目框拖动、8 手柄缩放、补充选区（同页/跨页多区域） | 已实现 |
| 蒸馏台 | 分类编辑、AI 做题（答案/思路/步骤/易错点/知识卡）、失败重试、停止 | 已实现 |
| 蒸馏台 | AI 结果人工编辑、待核对/已核对、状态与关键词筛选、按考点分组 | 已实现 |
| 蒸馏台 | 知识讲解页 AI 提炼主题/摘要/知识卡并保存到知识库 | 已实现 |
| 蒸馏台 | 双页摊开照片手动左右拆页 | 已实现 |
| 蒸馏台 | 导出思路过程文件（MD/JSON/题图）、导出学科状态文件（MD/JSON） | 已实现 |
| 蒸馏台 | 工作区状态（模式/资料/页面）恢复、蒸馏题进入单题工作台 | 已实现 |
| 模型与参数 | API 地址/模型/Key、测试连接、超时 10–600s、引导强度 | 已实现 |
| 模型与参数 | 温度 0–2、上下文历史消息上限 4–100、粗略 token 估算 | 已实现 |
| 数据与运维 | 全量备份 ZIP 导出/导入（含整页与题图）、本地日志、快捷键 | 已实现 |
| 输入格式 | 仅 PNG/JPEG/WebP | 已实现 |
| 输入格式 | PDF / HEIC | 未实现 |
| 主程序 | 一题多图（单题工作台） | 未实现 |
| 高阶蒸馏 | 同类题聚合/去重/代表题/AI 变式题、状态文件 AI 摘要与自动注入、增量合并 | 未实现（规划） |
| 系统能力 | 系统级复习提醒、自动批改、掌握度画像、分数预估、插件系统、自动更新 | 未实现（规划） |

### 2.2 做题工作台

- **题目录入**：通过系统文件对话框选择 PNG/JPG/WebP 图片（单张上限 20MB），或把图片拖入窗口。选择后在 `CropDialog` 中拖拽框选题目区域，确认后由渲染层 Canvas 裁剪为 PNG 并保存到 `data/images/`；源文件保留到 `data/`（`source_image_path`），支持对当前题「重新裁剪」。
- **题目展示**：`QuestionPane` 显示裁剪后的题图；点击题图打开 `ImageViewer`（缩放、拖拽平移、旋转、重置）。
- **作答判断**：对 A、B、C、D 每个选项设置「对 / 错 / 不确定」；`option_judgments` 表以 `(question_id, option_label)` 唯一约束保存，支持反复修改。空选项默认「未知」。
- **错因记录**：对某个选项打开 `ErrorDialog`，选择错因标签并写备注；保存到 `option_judgments.error_tags`（JSON 数组）与 `error_note`。右侧 `KnowledgePane` 以卡片呈现错因，支持搜索、按错因标签/选项/范围筛选、编辑与删除（二次确认、`ON DELETE CASCADE` 随题删除）。
- **AI 引导对话**：`ChatPane` 输入问题，主进程 `chat:send` 调用 `streamChat`，通过 `chat:chunk` 推送增量、`chat:done` 结束、`chat:error` 报错。可选择引导强度（`hint` 提示级 / `step` 步骤级 / `full` 讲解级）；系统提示严格限制 AI 不直接代做；消息落库 `chat_messages`；支持停止生成（保留已生成部分）与重试；错误在对话区以可读文案提示，不崩溃。
- **Markdown/LaTeX**：`Markdown.tsx` 使用 `react-markdown` + `remark-gfm` + `remark-math` + `remark-breaks` + `rehype-katex`；发送前 `normalizeMathDelimiters` 把 `\(...\)`、`\[...\]` 归一为 `$...$`、`$$...$$`，不修改代码块与行内代码；外链只允许 http/https 并经 `shell.openExternal` 打开。
- **上下文与 token 提示**：发送时按设置中的 `maxHistoryMessages` 截取最近 N 条（4–100，默认 20），本地完整对话记录仍全部保留；输入框下方用 `estimateTokens` 实时显示「上下文 N 条 · 约 X tokens」（CJK 字符约 1 token/字，其他 4 字符/token，粗略估算，不含图片）。V1.0.1 起输入框为整行全宽并随内容自动增高（54–140px），token 提示与发送/停止按钮位于输入框下方一行；空对话提供「这题我不会 / 给我一点提示 / 帮我梳理思路」快捷提问（仅填入输入框，不自动发送）。
- **模型配置**：设置窗口可配置 API 地址、模型名、API Key、引导强度、超时、温度、历史消息上限，支持测试连接、导出/导入备份、打开数据目录。首次启动若未配置会弹首次配置提示（需要至少地址与模型；Key 可留空沿用已保存密钥）。
- **快捷键**：`Ctrl+O` 选择/打开题目图片、`Ctrl+H` 历史题目、`Ctrl+K` 知识库、`Ctrl+,` 设置、`Enter` 发送、`Shift+Enter` 换行、`Esc` 关闭弹窗/取消。

### 2.3 知识库

- **学科**：`subjects` 表，可新建、重命名、删除；删除学科会级联处理其知识树节点与知识卡（界面有二次确认与风险说明）。
- **知识树**：`knowledge_nodes` 表，节点有 `subject_id`、`parent_id`、`title`、`kind`、`sort_order`；支持新增子节点、重命名、删除、**同级上移/下移**（同一学科同一父节点内交换 `sort_order` 并重排为 1..n，首/尾禁用）。
- **知识卡**：`knowledge_cards` 表，包含标题、Markdown/LaTeX 正文、`is_marked`（重点）、`source_question_id`、复习字段（`review_count`、`last_reviewed_at`、`next_review_at`）以及 `node_id`。支持新建、编辑、删除、重点标记、归入节点/取消归入；来源题关联保留。卡片编辑弹窗提供 Markdown/LaTeX 实时预览；列表显示「来自题目 #id」。
- **AI 生成知识卡**：在当前题点击「AI 生成知识卡」→ 主进程 `generateKnowledgeCards` 读取当前题图与对话上下文，返回 1–2 张草稿；弹窗可编辑，确认后入库并关联来源题；支持「一键全部保存」并自动去重（按标题+内容/或标题去重，界面给出结果）。
- **重点注入**：聊天请求会把标记为重点的知识卡摘要（含所属学科/节点）注入 system prompt，让 AI 更关注这些内容（提示级/步骤级/讲解级均适用）。
- **复习调度**：对知识卡点击「记住了」/「没记住」：记住了下次复习间隔按 1/3/7/15/30/60 天递增（`review_count` 增加）；没记住重置为 1 天后再次复习；写入 `last_reviewed_at`、`next_review_at`。
- **筛选与统计**：知识库顶部可按学科/节点范围查看；复习筛选包括全部 / 待复习 / 7 天内到期 / 仅重点。待复习 = `next_review_at` 为空或 `<= now`；7 天内 = `next_review_at` 为空或 `<= now + 7d`。统计显示当前范围内的总数、重点数、待复习数、关联题数。
- **复习计划**：弹窗按本地日期把全部知识卡分组（已逾期/今天有标注，「未安排复习（新卡）」单列最后），显示每张卡重点状态与复习次数；底部显示总卡数与待复习数；「只看待复习」关闭弹窗并切换筛选。只展示、不修改数据、不发系统通知。
- **导出**：知识库顶部「导出 Markdown」→ 主进程 `knowledge:exportMarkdown` 汇总知识卡与错因卡，写出 `data/exports/学习总结-<时间戳>/知识库与错题.md`，包含导出时间、统计、按「学科 / 节点路径」分组的知识树与知识卡（★重点、来源题、复习次数、下次复习日期、正文）、错因卡片（题目 #id、选项、判断、错因标签、备注、更新时间）。弹窗显示路径与计数，可打开导出文件夹；不含 API Key，不复制题目图片。
- **归类**：可将当前题归入选中知识树节点（`questions.knowledge_node_id`），或在知识库为知识卡选择节点。

### 2.4 蒸馏台

蒸馏台是主程序内置的第二大工作区（顶栏切换「做题工作台 / 蒸馏台」），状态独立保存并恢复。

#### 2.4.1 资料与整页

- **资料（Material）**：`materials` 表，包含名称、学科、时间；左侧栏可新建、重命名、删除（二次确认，删除会级联清理整页与题目/题图/页面图）。首次进入蒸馏台如果没有资料，会自动创建一个「未命名资料」。
- **整页（MaterialPage）**：`material_pages` 表，保存 `image_path`（`data/pages/` 原图）、`original_name`、宽高、`page_type`、备注、处理时间、`last_error`、`sort_order`。
- **上传**：支持多选图片、选择整个文件夹、拖拽文件到面板；单张蒸馏图片上限 30MB；上传后写入 `data/pages/` 并刷新页面列表。上传完成时可自动对新增页执行切题与自动合并（可在设置中关闭自动处理）。
- **页面管理**：左侧页面列表显示缩略图、页码、页名、备注、处理/错误状态；可上移/下移页面（相邻交换）；涉及跨页多片段题的两页禁止移动；可删除整页（二次确认，会删除该页上的题目/旧题图/整页图）；可手动编辑页备注。
- **双页拆页**：对一张拍到左右两页摊开的照片，点击「左右拆成两页」→ 二次确认 → 渲染层按图片中线裁为左右半图（最大边 2400px 的真实像素 PNG）→ `distillSplitPage` 保存两张新页、删除原页及其题目/题图/旧页图；左半页占原位置、右半页紧随其后，后续页顺延；名称加「（左半）/（右半）」，拆后选中左半页。该能力是手动的，不自动检测书缝/倾斜/边距。

#### 2.4.2 自动切题与真实裁剪

- 主进程 `distillSegmentPage` 把整页 JPEG（渲染层压到长边 1600px）发送给视觉模型，`SEGMENT_SYSTEM_PROMPT` 要求返回 `pageType`（`question` / `knowledge` / `answer` / `other`）、`note` 与最多 30 道题的数组：`number`、`bbox`（`[x0,y0,x1,y1]`，0–1000 归一坐标）、`subject`、`knowledgePoint`、`questionType`、`difficulty`（1–5）、`confidence`。
- 解析对模型输出较宽容：去除代码围栏、截取 JSON 花括号、兼容 bbox 为数组/对象/0–1 或 0–1000；归一化为 0–1 内部坐标；过滤过小框（宽 < 3% 或高 < 2%）；按阅读顺序排序；最多 30 题。
- 每道识别出的题由渲染层 `cropFromImage` 从对应页原图按归一化 bbox 裁剪出真实像素 PNG（最大边 2200px），写入 `data/images/`，并 `distillCreateQuestion` 写入 `questions` 与 `question_segments`（保存每个来源页与 bbox）。
- 可对单页「切题」、对全部页面「全部切题」；若重新切题，会清理该页旧题及相关旧图。可手动画框（`toggle-draw`）在当前页添加题框，再走同样的裁剪与入库流程。
- 页面处理结果写入 `page_type`、`note`、`processed_at`；失败写 `last_error` 并保留可重试。

#### 2.4.3 跨页合并（手动与自动）

- **问题**：一道题被拍到相邻两页时，自动切题会在两页各切出一个片段；需要真实拼接为一张完整题图。
- **手动合并**：选中题目后从下一页候选题中选择目标 → 渲染层 `composeSegments` 按所有片段从各自原图裁剪并上下拼接（白底、16px 间距、分隔线、最大宽 2600px）→ 主进程 `distillMergeQuestions` 以当前题为主保留 id、合并 segments、删除被合并题、更新拼接题图、清空 AI/核对结果；旧题图被删除。
- **自动续题判定**：在切题完成后（或点击「自动合并」）对资料中每对相邻页进行判定：
  - 上一页最后一题候选：该题有上一页片段且其最大页码 = 上一页，按 bbox 底边最大取；
  - 下一页第一题候选：该题有下一页片段且其最小页码 = 下一页，按 bbox 顶边最小取；
  - 位置预筛：上一页候选底边 ≥ **0.58** 且下一页候选顶边 ≤ **0.45** 才进入 AI 判定；
  - 渲染层把两页整页图压到长边 1400px，连同两页备注与初步考点发给 `distillCheckContinuation`（`CONTINUATION_SYSTEM_PROMPT`）；返回 `sameQuestion`、`confidence`、`reason`、`suggestedKnowledgePoint`；
  - 仅当 `sameQuestion === true` 且 `confidence >= 0.70` 时自动合并；若返回建议考点且当前题考点为空，会补写；
  - 高置信度合并后按 `composeSegments` 重新生成整页跨页拼接图并落库；报告（合并/跳过/失败原因）展示在界面 `.distill-merge-report`；低置信度不合并；支持停止任务。
- 误合并可随时用「拆分」恢复；漏合可手动合并；调整框/补充选区后可再次合并；所有合并结果保留各片段来源页与 bbox，后续可重新拆分/重裁。

#### 2.4.4 拆分与页面管理

- **拆分题**：选中 `segments.length > 1` 的题 → 「拆分为 N 道题」→ 二次确认（说明会清空 AI 结果）→ 渲染层按每个 segment 从对应整页图重新真实裁剪 → `distillSplitQuestion`：第 1 个片段保留原题 id、题号、判断/错因/对话，其余片段各自新建题目；分类/知识节点复制到新题（若存在）；所有相关题清空 AI 结果与核对状态；删除旧合并图；新题获得各自裁剪图。
- **页面排序**：上移/下移；涉及跨页题的两页禁止移动并提示。
- **删除题**：删除题目行与相关题图文件；若是多片段题或跨页题不影响来源页；提示剩余页面。

#### 2.4.5 框调整与补充选区

- **调整框**：选中已有题目的框，拖动框内部平移，拖动 8 个手柄（四角 + 四边：`nw,n,ne,e,se,s,sw,w`）缩放；最小尺寸 2%×2%，自动限制在页内；实时显示新框预览；松手后用新 bbox 更新 segments、重新从原图裁剪/拼接（跨页题重新上下拼接）生成新题图并落库。调整后清空该题 AI 结果与核对状态（保留题号、分类、判断、错因、对话）。
- **补充选区**：选中题目 → 「＋ 补充选区」→ 在当前页或其他页框选额外区域（题外的图、图注，或跨页附加区域）→ 追加 `question_segments` 并重新 `composeSegments` 拼接生成新题图；清空 AI 结果与核对状态，分类保留；页面上的框数量增加；题号不变。可对多区域题拆分恢复为按片段独立题。

#### 2.4.6 AI 做题与分类

- 选中题「AI 做题」或对筛选范围内所有待处理题「批量 AI 做题」；渲染层把题图压为长边 1600px JPEG 发给 `distillAnalyzeQuestion`（`DISTILL_ANALYZE_SYSTEM_PROMPT`）。
- 返回并保存：`subject`、`knowledgePoint`、`questionType`、`difficulty`、`answer`、`strategy`（解题思路）、`steps[]`（分步）、`pitfalls[]`（易错点）、`knowledgeCards[{title,content}]`、`confidence`；写入 `questions.distill_result`（JSON 字符串）、分类字段、`distill_status='done'`、`distill_reviewed=0`；`distill_result` 内还保存 `model` 与 `solvedAt`。
- 失败：`distill_status='error'`、`distill_error` 记录原因，保留旧结果（若有）；可重试；按 `timeoutSec` 超时；可停止当前任务；批量只处理 `!distillResult || distillStatus !== 'done'` 的题（或筛选下待处理）。
- 分类字段可手动修改（`distillUpdateQuestion`）。

#### 2.4.7 审核：人工编辑与核对状态

- **人工编辑 AI 结果**：弹窗可修改答案、解题思路、解题步骤（每行一步）、易错点（每行一条）、知识卡（标题/内容，增删）；校验答案与步骤至少填一项、知识卡标题与内容需同时填写；保存时保留原模型、置信度与 `solvedAt`，写入 `distill_result`，`distill_status='done'`，并置 `distill_reviewed=1`（已核对）。
- **核对状态**：迁移 v5 为 `questions` 增加 `distill_reviewed`（默认 0）。AI 新结果/重跑/失败/合并/拆分/调整框/补选区/重新切题均重置为待核对；可手动「标记已核对」或「改回待核对」。
- **筛选/搜索/分组**：状态筛选（全部/待蒸馏/已蒸馏/失败/待核对/已核对/跨页题）、关键词搜索（题干/考点/分类/结果文本等）；「按考点分组」按 `knowledgePoint`（空为未分类）分组显示，组头显示考点与题数；筛选/搜索/批量操作仍作用于分组后的可见题目；导出顺序不因分组改变。
- 题目卡片显示题号、分类、考点、题型、难度、跨页标记、AI 状态、核对状态、知识卡数量等；支持单题折叠/展开、批量保存知识卡到知识库。

#### 2.4.8 知识讲解页提炼

- 对 `pageType === 'knowledge'` 或已处理但未识别出题目的页面，工具栏出现「提炼知识页」。
- `extractKnowledgeFromPage`（`KNOWLEDGE_EXTRACT_SYSTEM_PROMPT`）读取整页 JPEG（长边 1600px），返回 `title`、`summary`、`cards[]`（1–4 张）、`confidence`。
- 弹窗可编辑主题、摘要与每张知识卡（可增删）；确认后保存到知识库：摘要非空时作为第一张知识卡（标题用主题），其余卡保存；`nodeId: null`、`sourceQuestionId: null`（未自动归类）；草稿不落库、不持久化。

#### 2.4.9 导出

1. **思路过程文件**：`distillExport(materialId)` 在 `data/exports/蒸馏结果-<资料名>-<时间戳>/` 生成 `思路过程.md`、`思路过程.json` 与 `images/`（全部已生成题图，命名 `q-01.png` 等）；JSON 含资料/页面/题目/片段/AI 结果/统计；导出弹窗显示路径、题目数、未处理数（有未处理时提醒），可打开文件夹；不含 API Key；导出顺序按资料页序与题序。
2. **学科状态文件**：`distillExportStateFile(subject?)` 按当前资料学科过滤资料（未填学科时导出全部资料），在 `data/exports/学科状态-<学科>-<时间戳>/` 生成：
   - `学科状态.md`：知识地图（按考点聚合，列出该考点题数、每题题号/分类/难度/答案/核对状态）、逐题记忆（来源页/跨页标注、分类、AI 置信度/模型、核对状态、答案、思路、步骤、易错点、知识卡）、AI 知识卡索引；
   - `学科状态.json`：完整结构化数据（appVersion、学科、生成时间、统计、资料、页面、题目片段、分类、AI 结果、核对状态、知识卡）；
   - 弹窗显示路径与统计（资料/题目/已蒸馏/已核对/知识卡），可打开导出文件夹；不含 API Key；无资料或无题目时报错。
   - 定位：结构化、可复核的学科汇总，供复习或作为 AI 背景材料；**不自动注入聊天上下文**，也不含未蒸馏整页原文。
3. **学习总结 Markdown**：见 2.3，由知识库导出。

#### 2.4.10 工作区持久化

- `app_state['workspace_state']` 保存 `{ mode, materialId, pageId }`，`app_state['current_question_id']` 保存当前单题；点击蒸馏题「在做题工作台打开」会切回工作台并加载该题；刷新/重启后恢复模式、当前资料、当前页、题目与 AI 结果。

### 2.5 模型设置与上下文控制

- 配置存储：非敏感字段存 `config.json`（`baseUrl`、`model`、`timeoutSec`、`guidanceLevel`、`temperature`、`maxHistoryMessages`、`version`）；API Key 由 Electron `safeStorage` 加密存 `secret.dat`（`enc:`+base64；安全存储不可用时退化为 `raw:`+base64）；`config.json` 绝不写明文 Key；公开配置接口只返回 `hasApiKey`。
- 默认值：超时 120s（范围 10–600s，夹紧）；引导强度 `step`（`hint`/`step`/`full`）；温度 0.7（0–2，两位小数夹紧）；历史消息上限 20（4–100 整数夹紧）。
- 校验：非法地址（仅允许 http/https）、空模型、非法引导强度、非数字温度/历史条数等均报中文错误；保存时 `apiKey` 留空表示保留已有密钥。
- 温度只作用于聊天引导请求（`streamChat` 请求体带 `temperature`）；蒸馏切题/续题/做题/知识页提炼/知识卡生成固定 `temperature: 0.2`，保证结构化任务稳定。
- 测试连接：主进程向配置的 API 发非流式最小文本请求（超时 20s），返回延迟与模型回复，界面显示成功/失败原因。
- 设置窗口同时提供备份导出/导入、打开数据目录、显示「学习工作台 V1.0.1 正式版」。

### 2.6 数据备份、恢复与日志

- **备份导出**：`backup:export` 弹保存对话框（默认 `StudyWorkbench-backups/学习工作台备份-<时间>.zip`），`adm-zip` 打包 `manifest.json`、`data/app.db`、`config.json`、`data/images/**`、`data/pages/**`；**不包含 `secret.dat`、`data/exports`、日志、`config.json` 内的明文密钥（本就没有）**。若数据库处于 WAL 模式，先检查点确保数据完整。
- **备份导入**：`backup:import` 选择 ZIP → 校验必须含 `data/app.db` 或 `app.db`，拒绝 `..` 与绝对路径条目 → 二次确认 → 关闭数据库 → 删除旧 `app.db`/wal/shm、`images`、`pages` → 解压恢复 → 重新打开数据库 → 返回统计 → 渲染层 reload。`secret.dat` 不受影响；导入不会改动 API Key。
- **日志**：`data/logs/app.log`，超过 2MB 轮转为 `app.old.log`；记录启动（版本/是否打包/数据目录）、配置保存、测试连接、题目、对话、蒸馏、导出、备份与未捕获异常；不记录 API Key。
- **启动异常**：主进程监听 `uncaughtException`/`unhandledRejection` 并写日志；单实例锁防止重复打开；第二个实例会聚焦已有窗口。

### 2.7 正式版标识

- `package.json`、`package-lock.json`、`src/shared/version.ts`（`APP_VERSION = '1.0.1'`）、`tests/mock-electron.mjs` 版本统一 `1.0.1`。
- 设置窗口底部显示「学习工作台 V1.0.1 正式版」；思路过程 JSON 与学科状态 JSON 含 `appVersion: "1.0.1"`；安装包/安装项/快捷方式版本为 1.0.1。
- 发布物命名：`StudyWorkbench-1.0.1-win64.zip`、`StudyWorkbench-1.0.1-setup.exe`；V1.0.0 的发布物与验收记录保留在 GitHub Release `v1.0.0` 与 `docs/ACCEPTANCE-v1.0.md`。

### 2.8 V1.0.1 界面与交互优化（截图审查驱动）

V1.0.0 开发时无法查看图像，只依赖 DOM/尺寸断言。V1.0.1 开启读图后逐张审查了 UI 测试截图（并新增 10 张关键弹窗截图），修复了以下问题：

1. **Toast 遮挡**：蒸馏台提示条原先位于顶部中央，会盖住资料栏（`+ 新资料`、`删除资料`）与画布工具按钮（`画框加题`、`AI 自动切题本页`）；有弹窗时会盖住弹窗说明文字。现在工作台保持在顶部 76px，蒸馏台改到底部 46px（画布底部、工具栏之外），任何弹窗打开时通过 `body:has(.modal-backdrop) .toast` 移到窗口顶部 12px（遮罩之上、弹窗之外）；同时 `pointer-events: none`，不会阻挡点击。
2. **交互区输入区**：原先 textarea 与「token 提示 + 发送」按钮横向排列，输入框被挤成窄列、占位文案折成三行。现在输入框整行全宽、自动增高 54–140px，底部一行放 token 提示与发送/停止按钮；空对话新增快捷提问 chips。
3. **题卡内部滚动裁切（真实缺陷）**：`.distill-q-card` 原使用 `overflow: hidden`，它仍是可滚动容器；点击卡片内部靠下的按钮或键盘聚焦时，浏览器会滚动卡片内部（`card.scrollTop > 0`），拆分后卡片标题被滚出可视区。修复：改用 `overflow: clip`（不可滚动）；新增 `revealQuestionCard()` 在选择、拆分、合并后把卡片标题滚回可视区；选中题卡标题 `position: sticky; top: 0`，长卡片滚动时仍显示当前题号。
4. **画布视觉干扰**：选中某题时其他题框透明度降为 0.55（悬停恢复）；跨页题标签移到右上角；选中题卡预览图最大高度 260→180px；右栏说明文案缩短。
5. **小窗口弹窗裁切（真实缺陷）**：`.modal-body` 缺少 `min-height: 0`，在 1080×680 窗口下设置弹窗内容把底部「取消 / 保存设置」裁掉。修复后弹窗内容在 92vh 内滚动、底部按钮固定可见；`tests/ui.test.mjs` 支持 `UI_VIEWPORT=1080x680` 并在该尺寸下通过全部 143 项检查。
6. **可读性**：`--muted-soft` 由 `#8a96a8` 调为 `#68768a`（白底对比度约 3.0:1 → 4.6:1）；题卡标题/副标题/徽标/AI 结果/提示等关键小字上调 0.5–1px；聊天正文 13→13.5px；按钮/链接补齐 `:focus-visible` 样式；模型状态 tooltip 同时显示模型名与 API 地址。
7. **测试可观测性**：截图前等待 280ms 入场动画；新增设置、图片查看器、错因弹窗、历史、复习计划、AI 编辑、拆分确认、知识页提炼、学科状态导出共 10 张审查截图；新增「拆分后选中题卡片标题仍在可视区内」回归检查。

> V1.0.1 不改数据库 schema、IPC、AI prompt、导入/导出格式或业务规则；数据库仍为 v5。详见 `docs/ACCEPTANCE-v1.0.1.md`。

### 2.9 V1.0.2 实际试用与界面细节优化

V1.0.2 用真实安装版 + 隔离的真实数据目录 + 本地 mock OpenAI 兼容服务启动应用，实际检查首次配置、原生图片选择对话框、框选裁剪、选项判断与错因弹窗；真实用户数据测试后原样恢复。其余功能由 143 项自动化 UI 检查覆盖。根据真实渲染补充优化：

1. **裁剪弹窗画布舞台**：原 `.crop-body` 纯白，大窗口下图片周围留白过多；现改为浅灰舞台（`#f6f8fb` + 上下分隔线 + 16px padding），`.crop-stage` 加圆角与投影，`.crop-modal` 宽度 1020→940px。
2. **设置弹窗两列等宽**：`.field-row` 由 `minmax(0,1fr) 150px` 改为 `minmax(0,1fr) minmax(0,1fr)`，避免「上下文历史消息上限」一列过窄、说明折成三行；1440×900 下设置弹窗全部内容与底部按钮一屏显示。
3. **空状态均衡换行**：`.empty-state p` 增加 `text-wrap: balance`，知识区空状态不再把「记录错因」拆成两行。
4. **截图基线**：新增 `ui-21-empty-workbench.png`；`docs/screenshots/` 增加 `crop-dialog.png`、`empty-workbench.png`。

> V1.0.2 仍不改数据库 schema、IPC、AI prompt、导入/导出格式或业务规则；数据库仍为 v5。详见 `docs/ACCEPTANCE-v1.0.2.md`。

---

## 3. 系统架构

### 3.1 技术选型

| 层 | 选型 | 说明 |
|---|---|---|
| 桌面壳 | Electron **44.7.0** | 固定版本；开发机曾验证 45.8.2 启动崩溃（`0x80000003`），故固定 44.7.0，不建议升级 |
| UI | React 19 + TypeScript 5.9 | 单页应用；无路由库，模式由 `App` 状态切换 |
| 构建 | Vite 7 + electron-vite 6 | main/preload/renderer 三目标构建；renderer 设 `target: esnext, minify: false` 规避本机 esbuild 大文件删除权限问题 |
| 数据库 | `node:sqlite`（Electron 内置 Node 24 的 `DatabaseSync`） | 无需原生编译；未使用 `better-sqlite3` |
| AI | OpenAI 兼容 Chat Completions | `fetch` + 手动 SSE 解析；`image_url` data URL 多模态输入 |
| 渲染 | react-markdown / remark-gfm / remark-math / remark-breaks / rehype-katex | 本地离线渲染 Markdown 与 LaTeX |
| 压缩 | `adm-zip` | 备份导出/导入校验 |
| 打包 | electron-builder 26 + 手动 asar/7za 方案 | NSIS 安装版 + ZIP 解压版；portable 未构建 |
| 测试 | Node 24 `node:test` + Playwright-core（本机 Edge 无头） | 主进程用 mock electron；UI 用 mock `window.api` |

### 3.2 进程与模块架构

```mermaid
flowchart TB
  subgraph R["渲染进程 Renderer (React 19)"]
    App["App.tsx<br/>全局状态/模式切换/弹窗"]
    WB["QuestionPane · CropDialog · ChatPane<br/>KnowledgePane · ErrorDialog · ImageViewer<br/>QuestionHistoryDialog · SettingsDialog"]
    KB["KnowledgeBaseDialog<br/>知识树/知识卡/复习/Markdown 导出"]
    DW["DistillWorkspace<br/>蒸馏台全流程 UI"]
    MK["Markdown.tsx · lib/utils · lib/markdown"]
  end

  subgraph P["Preload 预加载"]
    API["contextBridge → window.api<br/>67 个 IPC 通道"]
  end

  subgraph M["主进程 Main"]
    IDX["index.ts<br/>窗口/协议/生命周期/异常"]
    IPC["ipc.ts<br/>配置/题目/错因/对话/知识库/备份/导出"]
    DST["distill.ts<br/>资料/页面/题目/AI/导出/状态文件"]
    AI["ai.ts<br/>OpenAI 兼容客户端 + 提示词 + 解析"]
    DB["db.ts<br/>node:sqlite + 迁移 v1–v5"]
    CFG["config.ts / paths.ts / log.ts / protocol.ts"]
  end

  subgraph E["外部"]
    FS[("data/<br/>app.db · images · pages · exports · logs<br/>config.json · secret.dat")]
    LLM["OpenAI 兼容多模态 API"]
  end

  App --> WB & KB & DW & MK
  WB & KB & DW --> API
  API --> IPC & DST
  IPC & DST --> AI & DB & CFG
  AI --> LLM
  DB --> FS
  CFG --> FS
  IDX --> IPC & DST
```

### 3.3 主进程模块

| 文件 | 行数（约） | 职责 |
|---|---|---|
| `src/main/index.ts` | 187 | 创建 1380×880（最小 1080×680）窗口；注册 `wb-app://`、`wb-media://`、`wb-page://` 协议；单实例锁；未捕获异常日志；应用生命周期；安全 webPreferences |
| `src/main/paths.ts` | ~100 | 解析 `baseDir`：开发用项目根；安装/解压版用 `app.getPath('userData')`（`%APPDATA%\学习工作台`）；若设置 `PORTABLE_EXECUTABLE_DIR` 则用之（便携/测试隔离）；提供 data/images/pages/exports/logs、app.db、config.json、secret.dat 路径 |
| `src/main/config.ts` | 160 | 读写 `config.json`；`safeStorage` 加密 Key 到 `secret.dat`；`getPublicConfig`、`saveConfig`、`readApiKey`；默认值与范围校验；损坏/缺失时回退 |
| `src/main/db.ts` | 2006 | 打开数据库、WAL、外键；迁移 v1–v5；题目/判断/错因/对话/知识树/知识卡/学科/资料/整页/片段/蒸馏结果/工作区状态的 CRUD 与事务；`moveKnowledgeNode`、`splitMaterialPage`、`mergeDistilledQuestions` 等复合事务 |
| `src/main/ai.ts` | 880 | URL 归一化、请求体构造、系统提示词（3 档引导 + 重点卡上下文）、SSE 流式解析/JSON 回退、可取消 `AbortController`、超时、测试连接、6 类结构化任务及宽容 JSON 解析 |
| `src/main/ipc.ts` | 874 | 注册除蒸馏外的全部 IPC：配置、图片选择、题目、判断、错因、知识库/学科/节点/卡片、AI 生成知识卡、复习、备份导入导出、知识库 Markdown 导出、对话（含流式事件）、打开外部链接/数据目录；末尾调用 `registerDistillIpc()` |
| `src/main/distill.ts` | 1210 | 注册 24 个蒸馏相关 IPC：资料/页面 CRUD、切题/做题/续题/知识页提炼的入口（超时、错误入库）、题图保存/替换、几何更新、合并/拆分、拆页、导出、状态文件、受控打开导出目录 |
| `src/main/log.ts` | ~50 | 追加日志、2MB 轮转、避免泄露密钥 |
| `src/main/protocol.ts` | ~120 | 静态文件安全解析（防路径穿越）、`wb-media`/`wb-page` 仅允许 basename、MIME 映射 |

### 3.4 Preload 与共享层

- `src/preload/index.ts`：`contextBridge.exposeInMainWorld('api', ...)`。每个方法是对应 `ipcRenderer.invoke` 的薄封装；`sendChat` 通过 `chat:chunk`/`chat:done`/`chat:error` 事件把流式增量、结束、错误回调给渲染层；`stopChat` 发送取消。
- `src/shared/types.ts`（696 行）：领域类型（`QuestionSummary`、`QuestionDetail`、`KnowledgeCard`、`KnowledgeNode`、`MaterialSummary`、`DistillPage`、`DistillQuestion`、`DistillResult`、`PublicConfig`、`StateExportResult` 等）、`IPC` 常量（**67 个**：64 个 invoke/handle 通道 + 3 个聊天事件）、`Api` 接口、标签/默认值常量。
- `src/shared/media.ts`：把 `data/images`、`data/pages` 路径转换为 `wb-media://` / `wb-page://` URL。
- `src/shared/version.ts`：`APP_VERSION`。

### 3.5 渲染层

- `App.tsx`（494 行）：全局状态与业务编排——配置加载、当前题详情、判断/错因、对话流式状态、知识库快照、历史题目、工作区状态、模式切换、快捷键、弹窗/Toast/错误提示；渲染三栏或蒸馏台。
- 组件：`DistillWorkspace.tsx` 3295 行（最大，蒸馏台全部交互）、`KnowledgeBaseDialog.tsx` 1246 行、`ChatPane.tsx` 331 行、`SettingsDialog.tsx` 342 行、`ImageViewer.tsx` 145 行、`ErrorDialog.tsx` 120 行、`QuestionHistoryDialog.tsx` 121 行、`QuestionPane.tsx` 109 行、`CropDialog.tsx` 169 行、`KnowledgePane.tsx` 239 行、`Markdown.tsx`。
- 样式：`styles.css` 3437 行（约 85KB 构建产物），浅色简洁桌面风格；包含工作台、蒸馏台、知识库、弹窗、响应式与按钮状态。
- 工具库：`lib/utils.ts`（错误信息提取、时间格式化、判断标签、token 估算）、`lib/markdown.ts`（数学分隔符归一化）。

### 3.6 自定义协议与加载

- `wb-app://local/index.html` 与资源：提供 `out/renderer` 的本地文件；`protocol.ts` 规范化路径并阻止越出根目录。
- `wb-media://local/<basename>`：只读 `data/images`；`wb-page://local/<basename>`：只读 `data/pages`；仅接受 basename（拒绝路径分隔符与穿越）。
- `index.html` 的 CSP：默认仅允许自身脚本/样式/连接；`img-src 'self' data: blob: wb-media: wb-page:`；不加载远程网页。
- 渲染层不直接访问文件系统和 Node；所有 I/O 经 `window.api`。

### 3.7 主要数据流

**单题闭环**

```mermaid
sequenceDiagram
  actor U as 用户
  participant R as 渲染层
  participant M as 主进程
  participant DB as SQLite
  participant AI as 多模态 API
  U->>R: 选择图片 → 框选裁剪
  R->>M: question:create (裁剪图 + 源图)
  M->>DB: 写 data/images + questions
  U->>R: A/B/C/D 判断、错因标签/备注
  R->>M: judgment:save / error:save
  M->>DB: option_judgments
  U->>R: 向 AI 提问（选引导强度）
  R->>M: chat:send
  M->>DB: 存用户消息、取历史/重点知识卡
  M->>AI: 流式 chat/completions（含题图/历史/重点卡/强度 prompt）
  AI-->>M: SSE 增量
  M-->>R: chat:chunk → 渲染 Markdown/LaTeX
  M->>DB: 存 assistant 消息
  M-->>R: chat:done
```

**整页蒸馏与自动合并**

```mermaid
flowchart LR
  A["上传整页照片<br/>data/pages"] --> B["逐页切题<br/>JPEG 1600 → segmentDistillPage"]
  B --> C{"AI 返回 bbox<br/>pageType/题目列表"}
  C -->|裁剪| D["cropFromImage<br/>原图真实像素 → PNG<br/>data/images"]
  D --> E["distillCreateQuestion<br/>questions + question_segments"]
  E --> F["相邻页自动续题判定"]
  F -->|位置预筛 + AI + 置信度≥0.70| G["composeSegments<br/>跨页拼接真实题图"]
  G --> H["distillMergeQuestions<br/>保留当前题 id，合并片段，删目标题"]
  E --> I["AI 做题<br/>analyzeDistilledQuestion"]
  I --> J["distill_result + 分类 + 待核对"]
  J --> K["人工编辑 / 核对 / 框调整 / 拆分 / 补选区"]
  K --> L["导出思路文件 / 学科状态文件"]
  H --> I
  L --> M["data/exports/..."]
```

---

## 4. 数据模型与持久化

### 4.1 存储位置

| 场景 | 数据根 |
|---|---|
| 开发模式 `npm run dev` / 测试 | 项目根（`data/`、`config.json`、`secret.dat`） |
| 安装版 / ZIP 解压版 | `%APPDATA%\学习工作台`（Electron `userData`） |
| 设置 `PORTABLE_EXECUTABLE_DIR` | 该目录（便携运行与测试隔离用） |

子目录：`data/images`（裁剪/拼接题图）、`data/pages`（整页原图）、`data/exports`（导出文件夹）、`data/logs`（`app.log`/`app.old.log`）、`data/app.db`（+ `-wal`/`-shm`）；根下 `config.json`、`secret.dat`。

### 4.2 迁移策略

`PRAGMA user_version` + 顺序迁移。`openDatabase` 读取当前版本，从当前值到 `MIGRATIONS.length - 1` 依次执行，每个迁移在 `BEGIN … COMMIT` 中完成并递增 `user_version`；失败回滚。V1.0 为 v5，无新增迁移。

| 版本 | 主要变更 |
|---|---|
| v1 | `questions`（id、image_path、subject、created_at）；`option_judgments`（唯一约束、级联删除）；预留 `subjects`、`knowledge_nodes`、`knowledge_cards`、`distillation_state` |
| v2 | `questions` 加 `source_image_path`、`updated_at`；`chat_messages` + 索引；`app_state(key,value)`；`option_judgments(question_id)` 索引 |
| v3 | `questions.knowledge_node_id`；`knowledge_cards` 加 `review_count`、`last_reviewed_at`、`next_review_at`；相关索引 |
| v4 | `materials`、`material_pages`、`question_segments`；`questions` 加 `question_type`、`difficulty`、`knowledge_point`、`distill_status`（默认 `idle`）、`distill_error`、`distill_result`、`image_width`、`image_height` 及索引 |
| v5 | `questions.distill_reviewed INTEGER NOT NULL DEFAULT 0` |

### 4.3 核心表与关系

```mermaid
erDiagram
  subjects ||--o{ knowledge_nodes : has
  knowledge_nodes ||--o{ knowledge_nodes : parent
  knowledge_nodes ||--o{ knowledge_cards : contains
  questions ||--o{ option_judgments : has
  questions ||--o{ chat_messages : has
  questions ||--o| knowledge_cards : "source (SET NULL)"
  knowledge_nodes ||--o{ questions : organizes
  materials ||--o{ material_pages : has
  material_pages ||--o{ question_segments : supplies
  questions ||--o{ question_segments : "composed of"
  subjects {
    int id PK
    text name UK
    text created_at
  }
  knowledge_nodes {
    int id PK
    int subject_id FK
    int parent_id FK
    text title
    text kind
    int sort_order
    text created_at
  }
  knowledge_cards {
    int id PK
    int node_id FK
    text title
    text content
    int is_marked
    int source_question_id FK
    int review_count
    text last_reviewed_at
    text next_review_at
  }
  questions {
    int id PK
    text image_path
    text source_image_path
    text subject
    int knowledge_node_id FK
    text question_type
    int difficulty
    text knowledge_point
    text distill_status
    text distill_error
    text distill_result
    int distill_reviewed
    int image_width
    int image_height
  }
  option_judgments {
    int id PK
    int question_id FK
    text option_label
    text judgment
    text error_tags
    text error_note
  }
  chat_messages {
    int id PK
    int question_id FK
    text role
    text content
    text guidance_level
  }
  materials {
    int id PK
    text name
    text subject
  }
  material_pages {
    int id PK
    int material_id FK
    text image_path
    text original_name
    int width
    int height
    text page_type
    text note
    int sort_order
  }
  question_segments {
    int id PK
    int question_id FK
    int page_id FK
    real bbox_x0
    real bbox_y0
    real bbox_x1
    real bbox_y1
    int sort_order
  }
  app_state {
    text key PK
    text value
  }
```

`distillation_state` 表目前仅预留、未使用（没有写入逻辑）。

### 4.4 关键数据语义

- **蒸馏题是 `questions` 行**：没有独立 `distill_questions` 表。`question_segments` 存在即表示蒸馏题；`toDistillQuestion` 依据资料内页面顺序计算 `pageNumber` 与片段数。
- **归一化坐标**：`question_segments` 中的 bbox 是 0–1 浮点（相对整页原图）；AI 侧的 0–1000 坐标在 `normalizeBbox` 中转换。
- **题图文件**：`questions.image_path` 为 `data/images/` 下文件名；渲染层用 `wb-media://` 读取；`source_image_path` 为原始单题图。
- **级联**：删除 `subjects` 会由外键/逻辑连带节点与卡片；删除题目级联删判断、对话；知识卡来源题删除时 `SET NULL`；删除资料先删其题目再删资料；删除整页先删含该页片段的题目（包括跨页合并题），再删页；拆页在事务内完成。
- **AI 结果 JSON**：`{answer, strategy, steps[], pitfalls[], knowledgeCards:[{title,content}], confidence, model, solvedAt}`；人工编辑只替换可编辑字段，保留模型/置信度/原始时间。
- **排序**：页面 `sort_order` 顺序；题目导出按页序、片段顺序；知识节点同级 `sort_order, id`；知识卡默认按更新时间/ ID。
- **工作区状态**：`app_state` 中 `workspace_state` 与 `current_question_id` 两个 key。
- **重复/幂等**：判断按 `(question_id, option_label)` upsert；配置保存覆盖；`app_state` upsert；备份导入替换全量数据。

### 4.5 备份 ZIP 结构

```
manifest.json              # 版本、时间、平台、计数等
config.json                # 非敏感配置（不含 Key）
data/app.db                # 已 checkpoint 的 SQLite
data/images/**             # 裁剪/拼接题图
data/pages/**              # 整页原图
```

导入校验：存在 `data/app.db` 或 `app.db`；拒绝条目路径中包含 `..` 或绝对路径；二次确认；恢复前删除旧数据库与图片目录；解压后重启数据库并重载界面；不触碰 `secret.dat`。导入失败时返回错误提示（界面可重试/取消）。

---

## 5. AI 子系统

### 5.1 协议与 URL

- 兼容 OpenAI `POST {baseUrl}/chat/completions`：`Authorization: Bearer <key>`、`Content-Type: application/json`；支持 `stream: true`（聊天）与 `stream: false`（结构化任务/测试连接）。
- `buildChatCompletionsUrl`：`baseUrl` 以 `/chat/completions` 结尾则原样；以 `/v1` 等路径结尾补 `/chat/completions`；仅域名则补 `/v1/chat/completions`。
- 多模态消息：`content` 为数组，包含 `{type:'text', text}` 与 `{type:'image_url', image_url:{url:'data:image/jpeg;base64,...'}}`；整页/题图由渲染层压缩为 JPEG（长边 1600px；续题两页 1400px），避免请求过大。

### 5.2 能力清单

| 能力 | 主进程函数 | 提示词 | 输入 | 输出（JSON） | 温度 |
|---|---|---|---|---|---|
| 引导对话 | `streamChat` | 3 套 system prompt + 重点知识卡上下文 + 当前题信息 | 题图、历史消息、用户问题、引导强度 | 流式文本（SSE，JSON 回退） | `config.temperature`（0–2，默认 0.7） |
| 测试连接 | `testConnection` | 最小系统提示 | 文本 | 非流式文本/延迟 | 默认/未显式 |
| 生成知识卡 | `generateKnowledgeCards` | 知识卡整理提示 | 当前题图 + 对话 | `{cards:[{title,content}]}` | 0.2 |
| 整页切题 | `segmentDistillPage` | `SEGMENT_SYSTEM_PROMPT` | 整页图（JPEG 1600px） | `{pageType, note, questions:[{number,bbox,subject,knowledgePoint,questionType,difficulty,confidence}]}` | 0.2 |
| AI 做题+分类 | `analyzeDistilledQuestion` | `DISTILL_ANALYZE_SYSTEM_PROMPT` | 题图（JPEG 1600px） | `{subject,knowledgePoint,questionType,difficulty,answer,strategy,steps[],pitfalls[],knowledgeCards[],confidence}` | 0.2 |
| 跨页续题判定 | `checkDistillContinuation` | `CONTINUATION_SYSTEM_PROMPT` | 相邻两页整页图（JPEG 1400px）+ 两页备注/初步考点 | `{sameQuestion,confidence,reason,suggestedKnowledgePoint}` | 0.2 |
| 知识页提炼 | `extractKnowledgeFromPage` | `KNOWLEDGE_EXTRACT_SYSTEM_PROMPT` | 整页图（JPEG 1600px） | `{title,summary,cards[],confidence}` | 0.2 |

### 5.3 解析与鲁棒性

- 非流式结构化任务通过 `requestJsonCompletion` 解析 `choices[0].message.content`；`parseJsonLoose` 去除 ```json 围栏、截取第一个 `{` 到最后一个 `}`；解析失败/缺字段时抛出中文错误。
- 切题解析对坐标高度宽容：AI 返回的 `bbox` 可为数组/对象、0–1 或 0–1000；统一归一化为 0–1；过滤宽 < 0.03 或高 < 0.02 的框；按阅读顺序（先上后下、同行先左后右）排序；最多 30 题。`pageType` 非预期值时回退 `question`；`note` 截断。
- AI 做题校验：答案与解题步骤不可同时为空；步骤/易错点/知识卡做数组规范化与空项过滤；置信度夹紧到 0–1。
- 续题校验：必须含布尔 `sameQuestion`；`confidence` 数值夹紧；无效 JSON 或缺失字段抛错并记入自动合并报告（跳过该对）。
- 知识页提炼：无主题且无卡片视为失败。
- 错误分类：HTTP 非 2xx 读取错误体并截取可读消息；超时由 `AbortController` + 外层 `withTimeout` 处理并转换为中文超时提示；流式支持停止（保留已生成部分）；JSON 回退处理服务端忽略 `stream` 的情况。

### 5.4 提示词工程要点

- **引导边界**：三档引导 prompt 均要求 AI 不直接给出完整答案/完整过程，按强度逐步给提示、步骤或完整讲解；结合当前题图、学生作答判断与历史对话。
- **重点知识卡**：system prompt 注入标记为 `is_marked` 的知识卡标题/摘要，使 AI 在讲解时优先覆盖与反复提醒。
- **结构化输出**：蒸馏相关提示词明确要求「只输出 JSON」「不要 Markdown 代码围栏」「坐标 0–1000」；对 `pageType` 提供枚举；对知识页提炼控制卡片数量（1–4）。
- **教学内容约束**：AI 做题要求分别输出答案、解题思路策略、分步骤、易错点与知识卡；不要求内部思维链，不保存模型隐藏推理。
- **当前题信息**：聊天上下文含题号、学科、学生选项判断、错因记录、最近对话；重点卡附加在其中。

### 5.5 取消、超时与并发

- 聊天：渲染层生成 `requestId`，主进程 `sendChat` 保存 `AbortController`；`chat:stop` 触发中止，已接收文本仍写入数据库，`chat:done` 带 `aborted: true`；结束后清理控制器；并发/重复请求由界面禁用输入与主进程状态管理。
- 蒸馏任务：在渲染层以 `aiTaskRef`/`busy` 互斥，单任务串行执行；支持停止标记在页/题之间生效；每个 AI 调用按配置 `timeoutSec` 超时（默认 120s）；AI 做题失败写 `distill_status='error'` 与 `distill_error`，保留旧结果；切题失败写 `last_error`；自动合并失败入报告并继续下一对。
- 主进程 IPC 对输入做参数校验（例如导出目录白名单、打开外链仅 http/https、材料/页面/题存在性）；主要写操作事务化，减少中途失败造成的不一致。

### 5.6 AI 测试与未验证边界

- `tests/ai.test.mjs`（10 项）：URL 拼接、请求构造与图片注入、SSE 分片解析与 JSON 回退、停止/错误、测试连接、bbox 归一化、切题/做题/续题/知识页解析及异常。
- `tests/main.test.mjs`、`tests/distill.test.mjs` 启动本地 mock HTTP 服务器，按 system prompt 区分任务类型并返回可控 JSON；验证主进程调用链、数据库落库、错误状态、导出文件内容与不含 Key。
- `tests/ui.test.mjs` 的 `installMockApi` 完全模拟 `window.api`，不发起真实网络请求。
- **尚未实测**：真实视觉模型的切题框准确率/漏题/阅读顺序、跨页判定准确率与误合/漏合率、AI 做题正确率、JSON 严格遵守率、长页面/低质量照片表现、不同模型兼容性、限流/重试/费用/延迟。V1.0 正式版发布后应首先用真实 API 与样张验证并按结果调 prompt/阈值（见第 12 节）。

---

## 6. 关键算法与阈值

### 6.1 坐标归一化 `normalizeBbox`

将 AI 返回的 bbox 统一为 0–1 浮点（x0<x1, y0<y1），兼容 `[x0,y0,x1,y1]`、`{x0,y0,x1,y1}`、0–1000 与 0–1、对象键 `x/y/width/height` 的风格；夹紧到 [0,1]；无效/过小框丢弃（宽 < 0.03 或高 < 0.02）；来源可能是 0–1000 的整数坐标时除以 1000，检测依据为任一分量 > 1。

### 6.2 真实裁剪 `cropFromImage`

在渲染进程用 `Image` 加载页原图（通过 `wb-page://` 或 data URL），按 bbox × `naturalWidth/naturalHeight` 计算像素矩形，绘制到 canvas（白底），输出 PNG data URL；最大边限制 2200px；主进程保存为 `data/images/<uuid>.png` 并记录宽高。由于直接从原图裁剪，题目中的图表、化学式、几何图形不会被模型重绘。

### 6.3 跨页拼接 `composeSegments`

对题目所有片段（按 `sort_order`）分别从对应整页原图裁剪（与 `cropFromImage` 同源像素）；以最大宽度为画布宽度，垂直堆叠，片段间留 16px 间距并画分隔线，白底；最大宽 2600px；输出 PNG data URL 写回 `questions.image_path`。跨页题、补充选区题均复用此函数。

### 6.4 自动续题判定

| 参数 | 值 | 位置 |
|---|---|---|
| 上一页底边最小阈值 | 0.58 | `DistillWorkspace.tsx` `AUTO_MERGE_PREV_BOTTOM_MIN` |
| 下一页顶边最大阈值 | 0.45 | `AUTO_MERGE_NEXT_TOP_MAX` |
| 自动合并置信度阈值 | 0.70 | `AUTO_MERGE_MIN_CONFIDENCE` |
| 续题输入图片长边 | 1400px JPEG | 渲染层 |
| 候选 | 上一页最后一题（含该页片段且最大页码=该页，按底边最大）；下一页第一题（含该页片段且最小页码=下一页，按顶边最小） | 渲染层 |

位置预筛只用于减少 AI 调用；最终以 AI `sameQuestion` 与置信度为准。阈值可在代码中调整；高阈值更保守（少误合、可能漏合）。自动合并报告记录每对页的判定/合并/跳过/失败；用户仍可手动合并或拆分。

### 6.5 拆分逻辑

- 第 1 个片段保留原题 `id` 及题号/判断/错因/对话；
- 其余每个片段新建一题，继承 `subject`、`knowledge_node_id`、`question_type`、`difficulty`、`knowledge_point`；新题独立裁剪并生成各自 segments；
- 所有相关题清空 AI 结果、`distill_error`、`distill_reviewed=0`；旧合并图删除；
- 该操作事务化；新题按片段顺序排列。

### 6.6 框调整几何

- 8 个手柄：`nw, n, ne, e, se, s, sw, w`；拖动内部平移；最小框尺寸 2%×2%；框限制在 [0,1]。
- 松手后提交最新 segments、重新拼接裁剪；旧 AI 结果/核对状态清空并 toast 提示。
- 指针事件使用 pointer capture；保存的 bbox 归一化坐标可逆。

### 6.7 双页拆页

在渲染层把整页原图绘制到 canvas，以中线 `floor(width/2)` 切成左右两半，各自 PNG、最大边 2400px；主进程在事务中删除原页题目（含引用该页的跨页题）、删除旧题图、写入左右新页并重排 `sort_order`；两页名称为 `原名（左半）`、`原名（右半）`；旧整页图删除；失败时清理已写新图。

### 6.8 复习调度

- 记住：`review_count += 1`，下次间隔按 `[1, 3, 7, 15, 30, 60]` 天映射（首次 1 天，第二次 3 天……超过长度用 60 天）；`last_reviewed_at=now`；`next_review_at = now + interval`。
- 没记住：`next_review_at = now + 1 天`（`review_count` 不增加或按实现）；`last_reviewed_at=now`。
- 待复习：`next_review_at IS NULL OR next_review_at <= now`；7 天内：`next_review_at IS NULL OR next_review_at <= now + 7d`。
- 复习计划按本地日期分组：已逾期、今天、未来日期、未安排（新卡）。

### 6.9 Token 估算

`estimateTokens(text)`：CJK 字符（含全角标点，Unicode 范围覆盖）按 1 token/字，其他字符按 4 字符/token 向上取整；仅用于界面提示，不是模型 tokenizer 精确值，不含图片 token；`ChatPane` 显示「上下文 N 条 · 约 X tokens」。

### 6.10 其他常量

| 常量 | 值 | 说明 |
|---|---|---|
| 单题图片上限 | 20 MB | `ipc.ts` `MAX_IMAGE_BYTES` |
| 蒸馏图片上限 | 30 MB | `distill.ts` `MAX_DISTILL_IMAGE_BYTES` |
| 测试连接超时 | 20 s | `ipc.ts` `TEST_TIMEOUT_MS` |
| 配置超时 | 10–600 s，默认 120 | 夹紧 |
| 温度 | 0–2，默认 0.7 | 两位小数夹紧；仅聊天使用 |
| 历史消息上限 | 4–100，默认 20 | 夹紧 |
| 切题图长边 | 1600 px JPEG | 渲染层压缩 |
| 切题输出上限 | 30 题/页 | `ai.ts` 解析 |
| 最小框（AI 过滤） | 3% × 2% | `normalizeBbox` |
| 最小框（手动调整） | 2% × 2% | `MIN_BOX_SIZE` |
| 裁剪/拼接图最大边 | 2200 px / 最大宽 2600 px | 渲染层 |
| 双页半图最大边 | 2400 px | 渲染层 |
| 日志轮转 | 2 MB | `log.ts` |
| 窗口 | 1380×880，最小 1080×680 | `index.ts` |

---

## 7. 安全、隐私与数据治理

### 7.1 进程隔离与输入校验

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: false`；渲染层只能调用 preload 暴露的白名单方法。
- 自定义协议仅服务本地打包文件与受限目录；媒体/整页 URL 只接受 basename，`protocol.ts` 做路径规范化与防穿越。
- `shell:openExternal` 只允许 http/https；`distill:openExport` 只允许打开 `data/exports` 下的目录；`data:openDir` 只打开应用数据目录。
- IPC 参数有类型/范围校验（如题号、bbox、学科名长度、目录白名单、配置文件大小限制等）；数据库访问统一参数化 SQL（`node:sqlite` prepared statements），避免注入。
- 备份导入拒绝 `..`、绝对路径 ZIP 条目；解压前确认，防止 Zip Slip/覆盖任意文件。

### 7.2 密钥与隐私

- **API Key 不会出现在**：`config.json`、备份 ZIP、导出文件（思路过程/学科状态/学习总结）、日志、渲染层公开配置、Git 仓库。它只以 `safeStorage` 加密形式写入本地 `secret.dat`（机器绑定）；`getPublicConfig` 只返回 `hasApiKey`。
- 向 AI 服务发送的数据：当前题图/整页图、对话与蒸馏任务所需的提示内容（可能包含题目文本、备注、重点知识卡）。不发送其他无关本地数据。
- 备份 ZIP 包含完整题目/对话/知识库/整页原图，请妥善保管；建议定期备份到安全位置。
- 安全存储不可用时（某些 Linux/无钥匙串环境）会退回 `raw:` base64（非加密，仅编码）并在文档中说明；Windows 正常使用 `safeStorage`。
- 日志不写 API Key、Authorization 头；错误信息截断避免响应体过大。
- 应用不加载远程网页、不做遥测、不自动上传数据；仅用户主动触发的 AI 调用会访问用户配置的 API 地址。

### 7.3 数据完整性与恢复

- SQLite WAL + 外键；关键复合操作事务化（切题删旧题、合并、拆分、拆页、删除资料/页面、节点排序、导入恢复）。
- 备份导入为全量替换，操作前二次确认并自动关闭数据库；导入后重开并刷新界面。
- 文件写入失败（磁盘满/权限）通过 try/catch 返回错误并清理已创建的新文件（如拆页、裁剪失败路径）。
- 每次版本发布前做项目/数据/产物备份；数据库迁移向后兼容旧版本数据（v1–v4 自动升级）。

---

## 8. 测试与质量保证

### 8.1 测试分层

| 层级 | 工具/文件 | 数量 | 覆盖 |
|---|---|---|---|
| 类型检查 | `tsc --noEmit`（node + web 两套 tsconfig） | — | 主进程/preload/shared/renderer 类型一致 |
| 单元测试 | `tests/ai.test.mjs` | 10 | AI URL、请求、流式/JSON 回退、提示词、解析、bbox、错误 |
| 数据层测试 | `tests/db.test.mjs` | 6 | 迁移 v1→v5、CRUD、级联、排序、蒸馏数据操作、拆页等 |
| 主进程集成 | `tests/main.test.mjs` | 2 | 配置/密钥/测试连接、题目/判断/错因/对话/停止/备份/知识库/导出/协议安全 |
| 蒸馏主进程全链路 | `tests/distill.test.mjs` | 1（内部大量断言） | 资料/页/切题/真实裁剪/分类/续题/页面移动/合并/导出/备份回滚/删除/拆分/AI 编辑核对/框调整/补选区/知识页提炼/节点移动/拆页/状态文件 |
| Markdown | `tests/markdown.test.mjs` | 3 | 数学分隔符归一化（不改代码块/行内代码/多行） |
| 渲染层 UI | `tests/ui.test.mjs` | 143 项检查 | 无头 Edge 驱动真实 React 构建产物，mock `window.api`；覆盖设置、做题闭环、历史、知识库、复习、蒸馏全流程等；支持 `UI_VIEWPORT` 切换视口 |
| 真实启动/安装 | 手工 PowerShell 验证（V1.0 多轮） | 4 轮 | ZIP 启动、真实数据副本迁移、安装版覆盖安装、版本/快捷方式/卸载项/窗口响应 |

`npm test` 总计 **22** 项测试（Node test runner 计数）。`node tests/ui.test.mjs` 输出「全部 143 项渲染层 UI 检查通过」（默认 1440×900；`UI_VIEWPORT=1080x680` 同样 143/143）。

### 8.2 测试替身

- **主进程测试**：`tests/mock-electron.mjs` 提供 `app`、`dialog`、`shell`、`safeStorage`、`ipcMain` 的替身；`tests/main.test.mjs` 与 `distill.test.mjs` 通过 Node 模块 hook 重定向 `electron`；每个测试用 `PORTABLE_EXECUTABLE_DIR` 指向临时目录，使用真实 SQLite 与真实文件系统；AI 用本地 `http.createServer` mock，按 prompt 内容返回不同 JSON/SSE。
- **UI 测试**：`tests/ui.test.mjs` 启动 Vite 构建后的静态服务（或 file 协议页面），用 Playwright-core 驱动本机 Edge 无头；`installMockApi(page)` 注入完整 `window.api` mock 与内存/localStorage 状态，模拟裁剪/合并的 canvas 操作使用真实图片数据；断言包括 DOM 文案、元素状态、mock 调用次数/参数、截图。截图输出到 `tests/artifacts/`（已忽略提交）。
- **测试数据**：`scripts/minimal-png.mjs` 生成测试 PNG；`tests/` 内置样例 base64 图片；测试不使用用户真实数据。

### 8.3 覆盖矩阵（功能 → 验证方式）

| 功能 | 单元/数据 | 主进程 | UI | 真实启动/安装 |
|---|---|---|---|---|
| 配置/密钥/测试连接 | ✓ | ✓ | ✓ | — |
| 题目上传/裁剪/重裁 | 数据层 | ✓ | ✓ | — |
| 判断/错因/卡片/历史 | ✓ | ✓ | ✓ | — |
| 聊天流式/停止/渲染 | ✓ | ✓ | ✓ | — |
| 知识库/节点/卡片/复习 | ✓ | ✓ | ✓ | — |
| 备份导出/导入 | — | ✓ | ✓（mock） | — |
| 整页上传/切题 | 数据层 | ✓ | ✓ | — |
| 自动/手动跨页合并 | 数据层 | ✓ | ✓ | — |
| 拆分/页序/删除/框调整/补选区 | 数据层 | ✓ | ✓ | — |
| AI 做题/编辑/核对/重试 | 数据层 | ✓ | ✓ | — |
| 知识页提炼/双页拆页/分组 | 数据层 | ✓ | ✓ | — |
| 思路文件/状态文件导出 | — | ✓ | ✓ | — |
| 安装/升级/迁移/启动 | — | 迁移测试 | — | ✓ |

### 8.4 多轮验证记录

**V1.0.0（2026-12-31，详见 `docs/ACCEPTANCE-v1.0.md`）**

1. `npm run typecheck` + `npm test` → 类型检查通过；22/22 通过。
2. `npm run build` + `node tests/ui.test.mjs` → 生产构建通过；142/142 通过。
3. V1.0 ZIP 启动 + v0.10 用户数据副本迁移 → 主窗口标题「学习工作台」、Responding=True；日志 `version: 1.0.0`、`packaged: true`；`PRAGMA user_version = 5`。
4. NSIS 安装版覆盖安装 + 启动 + 版本/快捷方式/卸载项 → 安装成功；`app.asar` 版本 1.0.0；窗口正常响应；卸载项显示「学习工作台 1.0.0」；桌面/开始菜单快捷方式指向新 exe。
5. 打包后最终回归 → typecheck、22/22、142/142 再次全部通过。

**V1.0.1（2027-01-01，详见 `docs/ACCEPTANCE-v1.0.1.md`）**

1. `npm run typecheck` → 通过。
2. `npm test` → **22/22** 通过（`appVersion` 断言更新为 1.0.1）。
3. `npm run build` → 通过（CSS 87.56 kB、JS 2,293.70 kB）。
4. `node tests/ui.test.mjs`（1440×900）→ **143/143** 通过。
5. `UI_VIEWPORT=1080x680 node tests/ui.test.mjs` → **143/143** 通过（最小窗口尺寸）。
6. V1.0.1 ZIP 启动 + v0.10 用户数据副本迁移 → 主窗口标题「学习工作台」、Responding=True；日志 `version: 1.0.1`、`packaged: true`；`PRAGMA user_version = 5`。
7. V1.0.1 NSIS 覆盖安装 + 启动 + 版本/快捷方式/卸载项 → `install_exit=0`；`app.asar` 版本 1.0.1；窗口正常响应；卸载项显示「学习工作台 1.0.1」；桌面/开始菜单快捷方式指向安装版 exe。

**V1.0.2（2027-01-01，详见 `docs/ACCEPTANCE-v1.0.2.md`）**

1. 真实安装版可视化试用（隔离数据 + mock 模型）：首次配置、原生图片选择、框选裁剪、选项判断、错因弹窗；真实数据测试后原样恢复（v3、3 道题）。
2. `npm run typecheck` → 通过；`npm test` → **22/22**；`npm run build` → 通过。
3. `node tests/ui.test.mjs`（1440×900）→ **143/143**；`UI_VIEWPORT=1080x680 node tests/ui.test.mjs` → **143/143**。
4. V1.0.2 ZIP 启动 + v0.10 数据副本迁移 → 窗口正常响应；日志 `version: 1.0.2`；`user_version = 5`。
5. V1.0.2 NSIS 覆盖安装 → `install_exit=0`；`app.asar` 1.0.2；启动日志 `version: 1.0.2`；窗口标题「学习工作台」、Responding=True；卸载项 `学习工作台 1.0.2`。

历史版本（v0.2–v0.10）各有对应验收文档与测试记录，详见 `docs/ACCEPTANCE-v*.md`。

### 8.5 质量缺口

- 真实模型 API 未实测（最大缺口）。
- 真实 Electron 窗口自动化（Playwright Electron）在开发机因 Electron 调试参数崩溃未能运行；`tests/electron-e2e.mjs` 为早期脚本，未覆盖 V1.0 全功能。现有 UI 测试使用无头 Edge + mock，无法验证真实自定义协议加载、原生对话框、窗口行为；这些由手工真实启动/安装验证补充。
- 无跨平台（macOS/Linux）测试；仅 Windows 验证。
- 无性能/压力/大文件批量（几十至上百页）测试；无长时间稳定性/内存泄漏测试；无模糊测试。
- 无自动化 CI 运行记录（仓库已提供 GitHub Actions 工作流，见 9.5；首次推送后需在 Actions 页面确认）。

---

## 9. 构建、打包与发布

### 9.1 环境要求

- Windows 10/11 x64；Node.js **24.x**（开发使用 24.19.0；`node:sqlite` 依赖 Node 22.5+，建议 24）；npm 11+。
- Git；可选：本机 Microsoft Edge（UI 测试用；也支持 Chrome）；打包时 `electron-builder` 需要 Electron 44.7.0 与 NSIS 工具（可联网下载或使用本地缓存）。
- 路径：建议项目路径与打包输出路径尽量为 **ASCII**（中文路径可能触发 NSIS/中间安装包失败）；ZIP/安装后的程序目录也应放在纯英文路径。

### 9.2 开发与测试命令

```bash
npm install                    # 或 npm ci（按 package-lock.json）
npm run dev                    # electron-vite 开发模式
npm run typecheck              # tsc node + web
npm test                       # 22 项单元/集成测试
npm run build                  # 构建 out/
npm run test:ui                # 构建 + 无头 Edge UI 测试（143 项；可设 UI_VIEWPORT=1080x680）
npm run test:electron          # 真实 Electron 冒烟（开发机环境不可用，见 8.5）
npm run pack                   # electron-builder --dir
npm run dist                   # electron-vite build + electron-builder（NSIS + portable）
```

> `npm test` 输出中可能出现 Node `MODULE_TYPELESS` 警告，属正常现象。UI 测试需要本机 Edge/Chrome；若临时目录空间不足，可设置 `TEMP`/`TMP` 到空间充足的盘符。

### 9.3 打包产物与已验证方式

- `electron-builder.yml` 配置：`appId: com.studyworkbench.app`、`productName: 学习工作台`、NSIS（`oneClick: false`、`allowToChangeInstallationDirectory: true`、桌面/开始菜单快捷方式、中文安装界面、`runAfterFinish`）与 portable 目标；`files: out/**/* + package.json`；`asar: true`；`artifactName: StudyWorkbench-${version}-setup.${ext}`、`StudyWorkbench-${version}-portable.${ext}`。
- **实际 V1.0.2 交付**：
  - ZIP：`StudyWorkbench-1.0.2-win64.zip`（163,657,436 字节；SHA-256 `216934700b44f6e577c3a9ac156ecf4f73480360fb9038088fb4b22ed1e4c8ed`）。由本地 Electron 44.7.0 dist 改名 `学习工作台.exe`、移除默认 `default_app.asar`、用 `@electron/asar` 打包 `out/`、`package.json`、`node_modules/adm-zip` 为 `resources/app.asar`，再用 7za `a -tzip -mx=3` 压缩。
  - 安装版：`StudyWorkbench-1.0.2-setup.exe`（126,155,011 字节；SHA-256 `69cd1051335abc4681d707d594a32af477e2a81aec49d1feb29c1e570f0b2768`）。在开发机上因 `electron-builder` 联网下载 Electron 会卡住，使用本地 Electron 44.7.0 dist（`--config.electronDist=<本地 dist>`）生成；`StudyWorkbench-1.0.2-setup.exe` 可静默安装 `/S /D=<纯英文目标目录>`。
  - `portable` 目标在配置中保留但 V1.0.x 未生成（历史上 7za/electron-builder 压缩耗时与卡住问题）。
  - V1.0.1（ZIP `41f270bc…6a8a` / setup `9d7e9fef…2022`）与 V1.0.0（ZIP `19cce4e1…5664` / setup `5cbc9810…6c4c`）保留在对应 GitHub Release 与验收记录中。
- 发布物位于开发机的发布目录与项目 `release/`（已 `.gitignore`，GitHub 发布建议通过 Release 附件提供）。

### 9.4 发布检查清单（每版）

1. 备份上一版源码/用户数据/发布物；明确版本号（`package.json`、`package-lock.json`、`src/shared/version.ts`、`tests/mock-electron.mjs`、`appVersion` 断言）。
2. `npm run typecheck` → `npm test` → `npm run build` → `node tests/ui.test.mjs` 全绿。
3. 打包 ZIP + NSIS（注意 ASCII 路径与 Electron 44.7.0）；校验产物大小与 SHA-256。
4. 用旧版数据副本做升级/启动验证（`PORTABLE_EXECUTABLE_DIR` 指向临时目录，不碰真实数据）：窗口标题/响应、日志版本、DB 版本。
5. 安装版覆盖安装/新装验证：`app.asar` 版本、卸载项 `DisplayName/DisplayVersion`、快捷方式指向；清理测试安装残留（GUID 注册表键、快捷方式、临时目录）。
6. 更新 `README.md`、`docs/ACCEPTANCE-vX.md`、`docs/ENGINEERING-REPORT.md`、`CHANGELOG.md`；Git tag 与 GitHub Release 附件；记录已知限制。

### 9.5 CI 与 GitHub 发布

- 仓库提供 `.github/workflows/ci.yml`：在 `windows-latest` 上使用 Node 24，执行 `npm ci`、`npm run typecheck`、`npm test`、`npm run build`（不依赖真实 API / 真实用户数据）。真实 Electron 启动与安装验证仍需本地/人工执行。
- 发布流程：GitHub Release 标签 `v1.0.2`；附加 `StudyWorkbench-1.0.2-win64.zip`、`StudyWorkbench-1.0.2-setup.exe` 与 `README-RUNNING.txt`（运行说明）。V1.0.1、V1.0.0 的 Release 与标签保留。仓库 `.gitignore` 已排除 `node_modules/`、`out/`、`release/`、`data/`、`config.json`、`secret.dat`、`*.log`、`.venv/`、`tests/artifacts/`。
- 贡献与安全：见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [SECURITY.md](../SECURITY.md)。

---

## 10. 版本演进

| 版本 | 主题 | 主要新增 |
|---|---|---|
| v0.2 | 单题闭环 | 上传/裁剪、A/B/C/D 判断、错因标签+备注、错因卡片、AI 流式引导对话（提示/步骤/讲解）、设置与密钥加密、数据模型与预留表 |
| v0.3 | 第一梯队 | 题目历史与切换、对话持久化、停止生成/重试、引导强度切换、错因卡编辑/删除/搜索筛选、重新裁剪、图片查看器、模型设置增强（测试连接/超时）、备份导入导出、日志、快捷键 |
| v0.4 | 第二梯队 | 学科与知识树、知识卡（AI 草稿+编辑）、重点标记与 AI 注入、题目归入节点、复习调度、轻量统计；DB v3 |
| v0.5 | 蒸馏台并入 | 资料/整页上传、AI 切题 + 真实裁剪、手动画框/手动合并、分类、AI 做题、导出思路文件（MD/JSON/题图）；蒸馏题进入单题工作台；DB v4 |
| v0.6 | 连续上传自动闭环 | 多页/文件夹/拖拽上传、上传后逐页自动切题、自动续题判定与跨页合并（真实像素拼接）、可关闭自动处理/重跑自动合并 |
| v0.7 | 可靠性与批量 | 拆分跨页题、整页上移下移、状态/关键词筛选、批量保存 AI 知识卡；跨页题移动保护与清空规则 |
| v0.8 | 精度与审核 | 框拖动/8 手柄缩放、补充选区（同页/跨页多区域）、AI 结果人工编辑、待核对/已核对（DB v5）、知识卡编辑实时预览、待复习/7 天内/仅重点筛选 |
| v0.9 | 版式与知识 | 双页摊开照片左右拆页、知识讲解页 AI 提炼、按考点分组、知识树同级节点上移/下移 |
| v0.10 | 参数与总结 | 温度 0–2、历史消息上限 4–100、token 估算、知识库/错题 Markdown 导出、复习计划视图 |
| **V1.0** | **正式版** | 学科状态文件导出（MD/JSON）、正式版版本标识、文档正式化、自洽性检查、多轮完整测试与安装/升级验证 |
| **V1.0.1** | **界面与交互优化** | 交互区输入区重做与快捷提问；Toast 按模式/弹窗避让；修复题卡内部滚动裁切、选中题卡标题吸附/回滚、非选中题框弱化、跨页标签右移；修复 1080×680 弹窗底部按钮裁切；提升小字对比度；UI 检查 143 项（含 1080×680 视口） |
| **V1.0.2** | **实际试用与细节优化** | 真实安装版试用（隔离数据 + mock 模型）；裁剪弹窗浅灰画布舞台与投影；设置弹窗两列等宽修复长说明折行；空状态均衡换行；新增空工作台截图；143 项 UI 检查双视口通过 |

---

## 11. 已知限制与风险

### 11.1 产品/功能边界

1. **真实模型效果未实测**：所有 AI 流程仅通过 mock 验证。真实模型的切题框准确率、跨页判定准确率、做题正确率、JSON 合规率、速度/费用/限流均未知；首次使用建议先用 2–5 张样张确认。
2. **自动续题判定仅相邻页**：依赖固定的位置预筛（底 ≥0.58、顶 ≤0.45）与置信度阈值 0.70；特殊版式（跨多页、边注/页眉干扰、倾斜、双栏）可能漏检/误合；可用手动合并/拆分/删除重切兜底。真实模型下阈值需调优。
3. **双页拆页是手动中线对半**：不自动检测书缝、倾斜、边距；拆页会删除原页题目（需重新切题）；拆出页不继承原页状态/备注。
4. **知识页提炼草稿不持久化**：关闭弹窗即丢失；不自动归类（保存后 `nodeId=null`）；摘要作为首张知识卡。
5. **无 PDF/HEIC 输入、无 OCR**：仅 PNG/JPEG/WebP；不支持直接导入 PDF 或 iPhone HEIC；题目文字不进入可检索文本层（除非 AI 结果）。
6. **单题工作台一题多图未做**：单题仍是一张裁剪题图；蒸馏台通过多片段拼接实现跨页/多区域。
7. **高阶蒸馏未做**：同类题聚合/去重/代表题选择/AI 自出题（变式）/一型多题、状态文件 AI 摘要/自动注入聊天/增量合并、边蒸边学、按科目知识宇宙、`distillation_state` 表启用——均属后续规划。现有「按考点分组」与学科状态文件是基础形态。
8. **知识树自动归类未做**：AI 分类的考点不会自动创建/匹配树节点；知识卡不自动挂树；错因卡与知识卡仍是两套数据（错因卡不挂树）。
9. **复习提醒为应用内**：无系统通知/托盘/日历；复习计划只展示不推送。
10. **自动批改/薄弱点画像/分数预估/文件夹视图/节点拖拽/插件系统**未做。
11. **导出不含图片**：知识库/错题 Markdown、学科状态 MD 是文字；思路文件含题图；导出不复制整页原图。
12. **温度仅聊天生效**；蒸馏固定 0.2；token 为字符级粗略估算；节点排序仅同级上下移；单题工作台的图片上限 20MB、蒸馏 30MB。

### 11.2 工程/环境限制

1. **Electron 固定 44.7.0**：45.8.2 在开发机启动崩溃；升级前必须在目标环境充分验证。
2. **中文路径问题**：开发机 Electron/NSIS 在含中文路径下失败或卡住；README/文档已提示使用纯英文路径；跨机器行为可能不同。
3. **打包依赖**：`electron-builder` 联网下载 Electron 在开发机卡住，V1.0 安装版使用本地 dist；`npm run dist` 默认同时构建 NSIS 与 portable，开发机未跑通完整流程（portable 未生成），不能保证其他机器一键成功。
4. **无代码签名/自动更新**：Windows SmartScreen 可能提示未知发布者；无应用内更新。
5. **真实 Electron 自动化缺失**：开发机 Electron 调试参数自动化崩溃；`tests/electron-e2e.mjs` 过时且未纳入 `npm test`；UI 测试是 mock + 无头 Edge，存在真实 Electron 渲染/协议/原生对话框的覆盖盲区，靠手工启动/安装验证弥补。
6. **无跨平台支持**：仅 Windows 打包/验证；`safeStorage` 在无钥匙串环境退化；路径/快捷键/界面按 Windows 设计。
7. **数据安全**：备份 ZIP 含题目/整页原图与对话，请妥善保管；API Key 在本机 `secret.dat`（DPAPI 绑定当前用户）；不要把 `data/`、`config.json`、`secret.dat` 提交到 Git（已在 `.gitignore`）。
8. **UI 测试/历史文档含开发机路径**：本仓库 `docs/ACCEPTANCE-*.md` 与交接文档保留历史验证记录（已做本地路径脱敏）；不影响构建运行。

---

## 12. 路线图

### P0：真实模型验证与调优（下一步最先做）

- 使用真实多模态 API 与 2–5 张真实样张（普通单页、带图题、跨页题、双栏/双页摊开）跑通：上传 → 自动切题 → 自动合并 → AI 做题 → 知识页提炼 → 导出。
- 记录并调优：切题框完整度/阅读顺序、漏题/多切、跨页判定误合/漏合、JSON 合规率、做题正确率、耗时分位数与费用；必要时支持聊天模型与视觉整理模型分开配置。

### P1：高阶蒸馏与产品闭环

1. **状态文件增强**：AI 生成学科摘要、增量更新、按学科/考点自动注入聊天上下文（控制 token、可开关、可预览）、启用 `distillation_state` 与迁移 v6。
2. **同类题聚合与代表题**：按考点/题型/难度聚类、去重、代表题选择、AI 变式题（一型多题）；新增蒸馏视图。
3. **知识树自动归类**：AI 分类 → 匹配/建议节点（人工确认）→ 批量归类；知识卡按来源自动挂节点。
4. **一题多图（单题工作台）**：多图裁剪/存储/画廊/查看器/聊天多图（迁移 v6，`question_images`）。
5. **PDF/HEIC 输入**：PDF 逐页转图、HEIC 转 PNG/JPEG（注意打包体积/原生依赖）。
6. **自动书缝/双页/双栏检测**：自动拆页建议 + 手动拆分线；倾斜/边距矫正。
7. **系统级复习提醒**：Electron Notification/tray + 到期汇总 + 免打扰设置。
8. **自动批改与薄弱点反馈**：AI 答案与用户判断对比、错因统计、掌握度画像与分数预估。

### P2：工程化与体验

- 重新建立真实 Electron 自动化 e2e（启动/设置/单题闭环/蒸馏上传/自定义协议/原生对话框）；在正常桌面环境扩展 `tests/electron-e2e.mjs`。
- 大书批量性能：并发/分批/断点续跑/费用预估/进度与限流退避。
- 笔记/错因/知识卡自动去重合并；知识树拖拽与跨父/跨学科移动。
- 复习提醒、快捷键扩展、无障碍与键盘导航、主题、多语言（英文 README/UI）。
- portable 构建、代码签名、自动更新、CI 产物自动发布（GitHub Releases）。
- 插件系统（真正可加载的外部模块边界）；插件 API 稳定后再开源给他人编写。

---

## 13. 代码与文档索引

### 源码

| 路径 | 说明 |
|---|---|
| `src/main/index.ts`、`paths.ts`、`config.ts`、`log.ts`、`protocol.ts` | 应用生命周期、路径、配置与密钥、日志、协议 |
| `src/main/db.ts` | SQLite schema/迁移/数据访问 |
| `src/main/ai.ts` | OpenAI 兼容客户端 + 提示词 + 解析 |
| `src/main/ipc.ts`、`distill.ts` | IPC 处理器（64 个 handle + 3 个聊天事件） |
| `src/preload/index.ts`、`src/shared/types.ts`、`media.ts`、`version.ts` | 安全桥、类型与通道、媒体 URL、版本 |
| `src/renderer/src/App.tsx`、`components/`、`lib/`、`styles.css` | 界面与交互 |
| `src/renderer/src/components/DistillWorkspace.tsx` | 蒸馏台（核心 UI） |
| `src/renderer/src/components/KnowledgeBaseDialog.tsx` | 知识库 |
| `src/renderer/src/components/ChatPane.tsx`、`SettingsDialog.tsx` | 对话与设置 |

### 测试

`tests/ai.test.mjs`、`db.test.mjs`、`main.test.mjs`、`distill.test.mjs`、`markdown.test.mjs`、`ui.test.mjs`、`mock-electron.mjs`、`electron-e2e.mjs`、`artifacts/`（截图，已忽略）。

### 文档

| 文档 | 内容 |
|---|---|
| [README.md](../README.md) | 安装/运行、功能、使用流程、测试、数据与安全、后续方向 |
| [docs/ENGINEERING-REPORT.md](ENGINEERING-REPORT.md) | 本报告：完整功能与工程实现 |
| [docs/DESIGN-v0.2.md](DESIGN-v0.2.md) | 最初设计报告（理念、系统总览、数据模型、验收） |
| [docs/V1.0-核心理念与讨论全记录.md](V1.0-核心理念与讨论全记录.md) | 从讨论起点到 V1.0 的理念、需求与版本完整档案 |
| [docs/V1.0-交接文档.md](V1.0-交接文档.md) | 面向下一位 AI/开发者的工程交接手册（架构、数据库、IPC、测试、打包、坑与待办） |
| [docs/ACCEPTANCE-v1.0.2.md](ACCEPTANCE-v1.0.2.md) | V1.0.2 实际试用与细节优化：真实应用试用记录、裁剪/设置/空状态改动、交付物哈希 |
| [docs/ACCEPTANCE-v1.0.1.md](ACCEPTANCE-v1.0.1.md) | V1.0.1 界面与交互优化：截图审查、缺陷根因、143 项 UI 检查、交付物哈希 |
| [docs/ACCEPTANCE-v1.0.md](ACCEPTANCE-v1.0.md) | V1.0.0 正式版验收记录、测试结果、交付物哈希与已知限制 |
| [docs/ACCEPTANCE-v0.2.md](ACCEPTANCE-v0.2.md) … [v0.10.md](ACCEPTANCE-v0.10.md) | 各历史版本交付与验收记录 |
| [CHANGELOG.md](../CHANGELOG.md) | 版本变更摘要 |
| [CONTRIBUTING.md](../CONTRIBUTING.md)、[SECURITY.md](../SECURITY.md) | 贡献指南与安全报告 |
| [LICENSE](../LICENSE) | MIT 许可证 |

### 许可

本项目以 **MIT License** 开源，版权归项目作者所有。第三方依赖遵循其各自许可证（React、Electron、Vite、KaTeX、react-markdown 等）；发布二进制时请遵守 Electron/Chromium 等附带的开源许可要求。
