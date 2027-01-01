# 界面截图

本目录截图由 `tests/ui.test.mjs` 使用 mock 数据自动生成（原始文件在 `tests/artifacts/`，不提交），用于 README 展示与视觉回归参考：

| 文件 | 对应界面 | 来源 |
|---|---|---|
| `workbench.png` | 做题工作台（对话、错因卡片、选项判断） | `ui-05-chat.png` |
| `empty-workbench.png` | 空工作台（三栏空状态与均衡换行） | `ui-21-empty-workbench.png` |
| `crop-dialog.png` | 框选裁剪（浅灰画布舞台 + 图片投影） | `ui-02-crop-dialog.png` |
| `distill-auto-merge.png` | 蒸馏台：自动跨页合并结果与跨页框 | `ui-08-distill-auto-merge.png` |
| `distill-workspace.png` | 蒸馏台：选中题目、AI 做题结果与分类 | `ui-09-distill-workspace.png` |
| `knowledge-base.png` | 知识库：知识树、知识卡、导出与复习入口 | `ui-07-knowledge-base.png` |
| `settings.png` | 模型设置与数据备份 | `ui-12-settings.png` |
| `review-plan.png` | 复习计划视图 | `ui-16-review-plan.png` |

截图中的模型名 `mock-vision-model`、路径 `D:\StudyWorkbench-backups\mock-exports\...` 与题目图片均为测试 mock 数据，不包含真实用户数据或 API Key。
