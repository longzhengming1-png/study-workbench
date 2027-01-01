# V1.0.1 界面与交互优化 交付与验收记录

日期：2027-01-01  
版本：**1.0.1**（Electron 44.7.0，数据库仍为 `user_version = 5`，无新增迁移）  
基础：[ACCEPTANCE-v1.0.md](ACCEPTANCE-v1.0.md)（V1.0.0 正式版全部功能与验收）；本版为界面/交互打磨与缺陷修复，不改变业务数据模型与 AI 协议。

## 一、背景

V1.0.0 开发阶段无法查看截图，只能依赖 DOM/尺寸断言与无头测试。本次开启读图能力后，逐张审查了 `tests/artifacts/` 中的界面截图（并补充 10 张关键弹窗截图），发现并处理了以下真实问题：

1. 蒸馏台 Toast 会盖住顶部资料栏的可编辑字段与按钮（如「新资料 / 删除资料 / 画框加题 / AI 自动切题本页」）；
2. 有弹窗时 Toast 会盖住弹窗标题下方的说明文字；
3. 交互区输入框被右侧 token 提示与发送按钮挤成窄列，占位文案折成三行；
4. **真实缺陷**：选中题卡使用 `overflow: hidden`，在长卡片内滚动/键盘聚焦后卡片内部产生 `scrollTop`，拆分后卡片标题被滚出可视区（截图 `ui-11` 中卡片直接从图片中间开始）；
5. 最小窗口 1080×680 下设置弹窗内容把底部「取消 / 保存设置」裁掉（`.modal-body` 缺少 `min-height: 0`，不能收缩滚动）；
6. 小字（10.5–11px）与浅灰文字对比度偏低；选中题与其他重叠题框/标签在画布上相互干扰；
7. 截图在弹窗入场动画期间拍摄，`ui-01-first-run.png` 等未能稳定呈现最终界面。

## 二、本次改动

| 类别 | 改动 | 实现位置 |
|---|---|---|
| 交互区输入 | 全宽输入框 + 自动增高（54–140px）；token 提示与发送/停止按钮收到底部一行；占位文案简化；新增快捷提问 chips（仅填入输入框，不自动发送） | `ChatPane.tsx`、`styles.css` |
| Toast | 工作台顶部 76px；蒸馏台改到底部 46px（画布底部、工具栏之外）；`body:has(.modal-backdrop) .toast` 移到顶部 12px（遮罩之上、弹窗之外）；`pointer-events: none`；入场动画 | `App.tsx`、`styles.css` |
| 题卡裁切缺陷 | `.distill-q-card` `overflow: hidden` → `overflow: clip`；新增 `revealQuestionCard()` 在选择、拆分、合并后把卡片标题滚回可视区；选中题卡标题 `position: sticky; top: 0` | `styles.css`、`DistillWorkspace.tsx` |
| 画布与题卡 | 选中时非选中题框透明度 0.55（悬停恢复 1）；跨页题标签移到右上角；预览图 `max-height` 260→180px；右栏说明文案缩短 | `styles.css`、`DistillWorkspace.tsx` |
| 可读性 | `--muted-soft` #8a96a8 → #68768a（白底对比度 3.0:1 → 4.6:1）；题卡标题/副标题/徽标/AI 结果/提示等关键小字上调 0.5–1px；聊天正文 13→13.5px | `styles.css` |
| 小窗口适配 | `.modal-body { min-height: 0 }`，弹窗内容在 92vh 内滚动、底部按钮固定可见；测试支持 `UI_VIEWPORT=1080x680` | `styles.css`、`tests/ui.test.mjs` |
| 细节 | 模型状态 tooltip 显示模型名 + API 地址；设置提示「输入框下方会显示粗略 token 估算」；按钮/链接 `:focus-visible` 样式；版本 1.0.1 | `App.tsx`、`SettingsDialog.tsx`、`styles.css`、版本文件 |

> 说明：本版没有修改数据库 schema、IPC 通道、AI prompt、导入/导出格式或业务规则；数据库仍为 v5，旧数据/旧备份/旧配置直接兼容。

## 三、测试结果

| 轮次 | 内容 | 结果 |
|---|---|---|
| 1 | `npm run typecheck` | 通过 |
| 2 | `npm test` | **22/22** 通过（AI 10、数据库 6、主进程 2、蒸馏主进程 1、Markdown 3；`appVersion` 断言已更新为 1.0.1） |
| 3 | `npm run build` | 通过；`out/renderer/assets/index-CpGTUGA1.css`（87.56 kB）、`index-BO7ht0s5.js`（2,293.70 kB） |
| 4 | `node tests/ui.test.mjs`（1440×900） | **143/143** 通过（原 142 + 新增 1 项卡片标题回归检查） |
| 5 | `UI_VIEWPORT=1080x680 node tests/ui.test.mjs` | **143/143** 通过（最小窗口尺寸） |
| 6 | V1.0.1 ZIP 启动 + v0.10 用户数据副本迁移 | 主窗口标题「学习工作台」、Responding=True；日志 `version: "1.0.1"`、`packaged: true`；数据库 `user_version = 5` |
| 7 | V1.0.1 NSIS 覆盖安装 + 启动 + 版本/快捷方式/卸载项 | `install_exit=0`；`app.asar` 版本 **1.0.1**；主窗口标题「学习工作台」、Responding=True；日志 `version: "1.0.1"`；卸载项 `DisplayName=学习工作台 1.0.1`、`DisplayVersion=1.0.1`；桌面/开始菜单快捷方式均指向安装版 exe |

新增/调整的 UI 检查与测试能力：

- 新增断言：`拆分后选中题卡片标题仍在可视区内（不被卡片内部滚动裁切）` —— 验证 `.distill-q-card.selected` 的 `scrollTop === 0` 且卡片标题顶部不低于列表顶部。
- `snap()` 截图辅助函数：截图前等待 280ms，确保弹窗/Toast 入场动画结束。
- 新增审查截图：`ui-12-settings`、`ui-13-image-viewer`、`ui-14-error-dialog`、`ui-15-history`、`ui-16-review-plan`、`ui-17-ai-edit`、`ui-18-split-confirm`、`ui-19-knowledge-extract`、`ui-20-export-state`（加原有 11 张，共 20 张）。
- 支持 `UI_VIEWPORT` 环境变量（默认 `1440x900`）；1080×680 下全套 143 项同样通过。
- 视觉检查：逐张查看 1440×900 与 1080×680 的做题工作台、蒸馏台、知识库、设置、弹窗等截图；确认 Toast 不再遮挡资料栏/弹窗说明、输入区单行占位、题卡标题可见、设置弹窗底部按钮可见。

## 四、交付物

- ZIP：`StudyWorkbench-1.0.1-win64.zip`
  - 大小：163,656,305 字节；SHA-256：`41f270bca0786992b91cd61d6aecbb530bee997c7b8b05f27ce6801fb4a46a8a`
- 安装版：`StudyWorkbench-1.0.1-setup.exe`
  - 大小：126,154,920 字节；SHA-256：`9d7e9fef62cf0d925f473583822856d1c0ef2bc60252c921ff232e9b6a2d2022`
- 运行说明：`README-RUNNING.txt`（GitHub Release 附件；本地发布目录 `README-运行说明.txt`）
- 界面截图：`docs/screenshots/`（6 张，mock 数据）
- 本机安装版已升级到 1.0.1；GitHub Release `v1.0.1` 提供 ZIP、安装版与运行说明。

## 五、升级、回滚与兼容

- 升级：关闭旧程序 → 覆盖安装/解压 V1.0.1 → 直接使用；无数据库迁移（仍 v5）；旧配置与 `secret.dat` 保留；v1.0.0 的导出/备份格式不变。
- 回滚：关闭应用后恢复 V1.0.0 程序即可（数据库结构相同）；V1.0.0 二进制仍在 GitHub Release `v1.0.0`，本机 v0.10/开源前源码备份位于 `D:\StudyWorkbench-backups\`。
- 真实用户数据仍未在测试中改动（仍 v3；首次打开 V1.0.1 时自动升级到 v5 并弹首次配置）。

## 六、已知限制

- 真实多模态模型 API 仍未实测（所有 AI 调用仍为 mock 验证）；自动续题/双页拆页/知识页提炼等效果依赖真实模型，阈值可调。
- 本次为界面/交互优化，不包含：PDF/HEIC、一题多图（单题工作台）、自动书缝/双栏、高阶蒸馏（同类聚合/代表题/变式/状态文件注入/增量合并）、系统级复习提醒、自动批改、portable、代码签名、自动更新。
- UI 测试仍为无头 Edge/Chrome + mock `window.api`；真实 Electron 窗口自动化在本机受调试参数崩溃限制，已用真实 ZIP/安装版启动、数据副本迁移与安装验证替代。
- 1080×680 下设置弹窗内容需要滚动才能看到全部字段（底部按钮固定可见）；这是小窗口下的预期行为。
