# 参与贡献（Contributing）

感谢愿意参与学习工作台的开发与改进。提交 Issue / Pull Request 前请先阅读以下约定。

## 开发环境

- Windows 10/11 x64；Node.js **24.x**（`node:sqlite` 在 Node 24 内置可用）；npm 11+。
- 建议项目路径尽量使用 ASCII 字符；含中文路径时，NSIS 打包/安装可能失败（见 README 打包说明）。
- `npm ci`（或 `npm install`）安装依赖；不要升级 Electron 主版本（当前固定 **44.7.0**，更高版本在开发机曾出现启动崩溃）。

## 本地验证

提交前请在本地运行：

```bash
npm run typecheck
npm test
npm run build
TEMP='D:\wbtemp' TMP='D:\wbtemp' node tests/ui.test.mjs   # 首次需先 mkdir 临时目录；无头 Edge/Chrome
```

- 单元/集成测试 22 项，UI 检查 143 项（默认 1440×900；可用 `UI_VIEWPORT=1080x680` 验证最小窗口）。若新增功能，请补充相应测试并更新 README/验收文档。
- 新增 IPC/API 时同步更新：`src/shared/types.ts`（类型 + `IPC` + `Api`）→ `src/preload/index.ts` → `src/main/ipc.ts` 或 `distill.ts` → `tests/mock-electron.mjs`（如涉及）→ `tests/ui.test.mjs` 的 `installMockApi` → 主进程测试 handler 列表。
- 新增数据库迁移请追加到 `src/main/db.ts` 的迁移数组末尾，并更新 `tests/db.test.mjs` 的 `user_version`/升级测试；不要修改已发布版本的历史迁移。

## 数据与隐私

- **不要提交** `data/`、`config.json`、`secret.dat`、`.env`、日志、备份 ZIP、`tests/artifacts/` 截图或任何真实 API Key。它们已在 `.gitignore` 中排除。
- 测试必须使用临时数据目录（`PORTABLE_EXECUTABLE_DIR`）或 mock，不要读写真实用户的 `%APPDATA%\学习工作台`。
- 提交日志、截图、Issue 内容前请先脱敏 API 地址/密钥、个人路径与题目内容。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要公开提交敏感漏洞细节。

## 代码风格与设计约束

- 使用 TypeScript 严格类型；主进程负责文件/SQLite/AI 调用，渲染层只通过 `window.api`（preload 白名单）访问。
- 保持「真实原图裁剪」原则：不要用 AI 重绘/生成替代从原图像素裁剪；调整框、合并、拆分等会清空旧 AI 结果，避免结果错配。
- 引导对话须维持「不直接代做」边界；结构化 AI 任务固定低温 `0.2`，聊天温度由设置控制。
- 中文字符串、日志、错误提示与现有风格保持一致；避免引入无关重构或大幅格式化。
- 不升级 Electron 主版本、不替换 `node:sqlite` 为原生模块，除非在 Issue 中讨论并验证跨机器打包。

## Pull Request 说明

- 描述改动目的、用户可见行为、测试情况及已知限制；关联相关 Issue。
- 涉及数据库/导出格式/配置字段的变更，请说明迁移与向后兼容方案。
- 涉及打包/发布流程的变更，请附验证环境与结果。

## 许可

提交贡献即表示同意以 [MIT License](LICENSE) 发布你的贡献。
