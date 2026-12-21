# 参与 SoulStack

欢迎用中文或英文提交问题与改进。小修复可以直接提 PR。改动数据库格式、助手权限或默认网络行为时，请先用 Issue 说明要解决的场景、影响范围和恢复方式。涉及隐私或安全的问题请走[私密报告](SECURITY.md)。

## 在独立环境开发

先按 [README](README.md) 准备 Node.js 24、Xcode 命令行工具和 PostgreSQL 17。在项目目录执行以下命令，临时工作区与个人资料分离。

```sh
npm ci
npm run test:core
export SOUL_HOME="$(mktemp -d /tmp/soulstack-dev.XXXXXX)"
export SOULSTACK_MEETING_AUDIO_DIR="$SOUL_HOME/audio"
export SOULSTACK_DEFAULT_WORKSPACE_DIR=''
npm run setup
npm run test:integration
```

预览虚构的纸鸢展工作区可以执行 `node scripts/ui-dev-server.mjs 4799`，然后访问 [127.0.0.1:4799](http://127.0.0.1:4799)。这个预览使用临时数据库和模拟模型，退出时按 Ctrl+C。不要在预览中填写真实凭据。结束开发后，在同一个终端执行 `bash scripts/db.sh stop`。只有确认不需要临时资料后才移除对应的临时目录。

## 代码位置

| 范围 | 目录和职责 |
| --- | --- |
| 前端 | `client/` 包含 React 页面、Markdown 编辑器、日历、专注和主题 |
| 业务规则 | `shared/` 中的时间、筛选与排序逻辑可供前后端共用 |
| 本地服务 | `server/app.mjs` 路由，`server/store.mjs` 记录和回执，`server/worker.mjs` 提醒，`server/schema.sql` 可重复执行的迁移 |
| Mac | `native/` 包含桌面壳、菜单栏、通知、语音与文件提取 |
| 验证 | `tests/` 为 Node 测试，`scripts/check-*.mjs` 包含浏览器检查 |

## 提交前

1. 一个 PR 聚焦一个用户问题。修复错误时附上能重现它的测试。改动交互请验证窄屏、键盘、空白工作区和重启后的状态。
2. 在空库和含旧记录的测试库中验证迁移。涉及提醒时检查改期、取消、去重和重启。涉及 AI 时检查拒绝、版本冲突、权限撤销和断网情况。
3. 运行 `npm run build`、`npm run test:core` 和相关集成测试。完整验收见[测试说明](docs/acceptance.md)。在 PR 中写明已运行和未运行的检查。
4. 逐项检查 `git diff --cached`，运行 `node scripts/check-public-tree.mjs`。不提交本地路径、会话、导出文件、下载的资料、凭据或真实截图。新增素材须附来源与授权说明。
5. 只提交你有权按本项目许可提供的内容。

## English

Issues and pull requests are welcome in English or Chinese. Use the isolated environment above, small changes and fictional examples. Include a regression test, a short account of what you verified and migration or permission impacts. Never attach a personal workspace, raw logs or secrets. Report security issues [privately](SECURITY.md).
