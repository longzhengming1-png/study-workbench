# data.example

运行时数据目录 `data/` 不会提交到 Git。这个目录只说明运行时会在同级生成哪些文件：

- `app.db`：SQLite 数据库（首次启动自动创建并迁移）
- `images/`：裁剪后的题目图片

还有两个位于数据根目录（与 `data/` 同级）的运行时文件，同样不提交：

- `config.json`：非敏感配置，示例见仓库根目录的 `config.example.json`
- `secret.dat`：经 Electron `safeStorage` 加密的 API Key
