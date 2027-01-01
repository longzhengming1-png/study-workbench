# V1.0.2 实际试用与界面细节优化 交付与验收记录

日期：2027-01-01  
版本：**1.0.2**（Electron 44.7.0，数据库仍为 `user_version = 5`，无新增迁移）  
基础：[ACCEPTANCE-v1.0.1.md](ACCEPTANCE-v1.0.1.md)（V1.0.1 界面与交互优化）、[ACCEPTANCE-v1.0.md](ACCEPTANCE-v1.0.md)（V1.0.0 正式版）

## 一、本次做法：实际启动安装版并逐项看图

V1.0.1 主要依赖 UI 测试截图；本版进一步把安装版真正跑起来，用隔离的真实数据目录 + 本地 mock OpenAI 兼容服务（`127.0.0.1:18181`）做了一轮可视化试用：

1. 关闭应用，把真实 `%APPDATA%\学习工作台`（v3、3 道题、约 50MB）整体移到备份目录，新建空数据目录；测试完成后关闭应用、删除测试数据并把真实目录原样移回（已核对 `user_version = 3`、`questions = 3`）。
2. 启动本机安装版（`%LOCALAPPDATA%\Programs\study-workbench\学习工作台.exe`），在首次配置中填写本地 mock API、模型 `mock-vision-model` 与测试 Key 并保存。
3. 用系统文件对话框选择生成的样张 `page-01.png`（化学原电池练习页），拖拽框选第 1 题并确认裁剪；查看做题工作台真实渲染。
4. 将选项 A 标为「错误」，打开「记录错因」弹窗，查看标签/说明/按钮布局。
5. 受桌面焦点切换限制，其余功能（知识库、复习计划、蒸馏台全流程、导出等）由 `tests/ui.test.mjs` 的 143 项自动化检查与 21 张截图覆盖；真实应用侧重点验证 Electron 实际渲染、原生对话框、DPI 缩放与窗口布局。

> 说明：CUA 启动安装版时继承了 `ELECTRON_RUN_AS_NODE=1`，首次尝试没有窗口；改用 PowerShell 清除该环境变量后启动成功（`Start-Process`）。测试数据与真实数据完全隔离，未修改真实用户内容。

## 二、实际试用发现并优化的问题

| # | 观察（真实应用） | 优化 |
|---|---|---|
| 1 | 框选裁剪弹窗在大窗口下是大片纯白，图片显得小且没有边界 | `.crop-body` 改浅灰画布舞台（`#f6f8fb`、上下 1px 分隔线、padding 16px），`.crop-stage` 加圆角与投影；`.crop-modal` 宽度 1020→940px |
| 2 | 设置弹窗「上下文历史消息上限」一列只有 150px，说明折成三行；温度/历史上限一行过高 | `.field-row` 改为 `minmax(0,1fr) minmax(0,1fr)` 等宽两列；1440×900 下设置弹窗全部内容（含数据与备份、底部按钮）一屏显示 |
| 3 | 知识区空状态把「记录错因」拆成「记录错 / 因」两行 | `.empty-state p` 增加 `text-wrap: balance`，均衡换行 |
| 4 | 需要一份空工作台整体截图作为后续视觉回归基线 | 新增 `ui-21-empty-workbench.png`（UI 测试在保存首次配置后拍摄） |

以上改动均为 CSS/测试与文档；未修改 IPC、AI prompt、数据库或业务逻辑。

## 三、测试结果

| 轮次 | 内容 | 结果 |
|---|---|---|
| 1 | `npm run typecheck` | 通过 |
| 2 | `npm test` | **22/22** 通过（`appVersion` 断言更新为 1.0.2） |
| 3 | `npm run build` | 通过（`out/renderer/assets/index-VmLyaZI_.js` 2,293.70 kB；CSS 构建产物更新） |
| 4 | `node tests/ui.test.mjs`（1440×900） | **143/143** 通过 |
| 5 | `UI_VIEWPORT=1080x680 node tests/ui.test.mjs` | **143/143** 通过 |
| 6 | V1.0.2 ZIP 启动 + v0.10 用户数据副本迁移 | 主窗口「学习工作台」、Responding=True；日志 `version: 1.0.2`；`user_version = 5` |
| 7 | V1.0.2 NSIS 覆盖安装 + 启动 + 版本/卸载项 | `install_exit=0`；`app.asar` 1.0.2；启动日志 `version: 1.0.2`；第二次启动窗口标题「学习工作台」、Responding=True；卸载项 `学习工作台 1.0.2` / `1.0.2` |

截图审查：

- 1440×900：`ui-01` 首次配置、`ui-02/03` 裁剪（新画布舞台）、`ui-04` 做题与错因、`ui-05` 对话、`ui-07` 知识库、`ui-08/09/11` 蒸馏台、`ui-10/20` 导出、`ui-12` 设置（新两列布局）、`ui-13` 图片查看器、`ui-14` 错因弹窗、`ui-15` 历史、`ui-16` 复习计划、`ui-17` AI 编辑、`ui-18` 拆分确认、`ui-19` 知识页提炼、`ui-21` 空工作台。
- 1080×680：全套 143 项通过；设置弹窗内容可滚动、底部按钮固定可见。

## 四、交付物

- ZIP：`StudyWorkbench-1.0.2-win64.zip`
  - 大小：163,657,436 字节；SHA-256：`216934700b44f6e577c3a9ac156ecf4f73480360fb9038088fb4b22ed1e4c8ed`
- 安装版：`StudyWorkbench-1.0.2-setup.exe`
  - 大小：126,155,011 字节；SHA-256：`69cd1051335abc4681d707d594a32af477e2a81aec49d1feb29c1e570f0b2768`
- 运行说明：`README-RUNNING.txt`（GitHub Release 附件）
- 截图：`docs/screenshots/`（8 张，mock 数据；新增裁剪弹窗与空工作台）
- 本机安装版已升级到 1.0.2；GitHub Release `v1.0.2` 提供 ZIP、安装版与运行说明；`v1.0.1`、`v1.0.0` 保留。

## 五、升级/回滚/已知限制

- 升级：直接覆盖安装/解压；无数据库迁移（仍 v5）；旧配置、`secret.dat`、备份格式不变。
- 回滚：V1.0.1 / V1.0.0 二进制仍在对应 GitHub Release；数据库结构相同，可回退程序。
- 已知限制同 V1.0.1：真实模型 API 未实测；一题多图、PDF/HEIC、高阶蒸馏、系统提醒、portable、签名、自动更新未做；UI 测试仍为无头 Edge + mock，真实 Electron 自动化受限。
- 本轮 CUA 真实试用只覆盖到首次配置/选图/裁剪/选项判断/错因弹窗；未在真实 Electron 中手工跑完蒸馏台全流程（由 143 项 UI 检查覆盖）。
