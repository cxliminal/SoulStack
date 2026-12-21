# SoulStack

**把今天要做的事、背后的笔记和 AI 助手放在同一个 Mac 工作区里。**

[English](README.en.md) · [快速开始](#快速开始) · [使用手册](docs/guide.md) · [参与开发](CONTRIBUTING.md) · [安全与隐私](SECURITY.md)

[![CI](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml/badge.svg)](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-297563)](LICENSE)

![SoulStack 今天页。左侧是时钟、周历和提醒，右侧是今日待办，底部可速记或向助手提问。](docs/images/today.png)

SoulStack 是一个以本地数据库为基础的个人工作台。你可以不配置 AI，直接用它安排时间、记录笔记、跟进项目。需要助手时，再接入自己的模型 CLI，选择它可以查阅的资料和允许执行的操作。当前界面以简体中文为主，日历与提醒按北京时间计算。

## 从一次读书会开始

1. 在[笔记库](docs/notes.md)导入[示例目录](docs/notes-example)，打开「活动筹备」。点击文中的双链找到场地回信，选中一个检查项转为待办。
2. 在「待办 → 日历」里安排时间，或按优先级和截止日排序。普通待办默认提前 24 小时和 15 分钟提醒，改期后跟着更新。可逐条关闭或[查看其他提醒规则](docs/mac-app.md#自动提醒)。
3. 在「今天」勾掉已完成的事，给下一项开一段[专注](docs/focus-music.md)。有新的想法，点底部的「存笔记」保存私密速记。
4. 允许助手查阅选定笔记后，用 `/笔记 读书会` 在本机搜索。需要模型总结时，输入 `/问笔记` 并用 `[[` 选一篇。业务修改默认逐项审批，支持[按模块调整](docs/agent-modes.md)。

<details>
<summary>查看待办日历截图</summary>

![日历中的时间块、项目截止日、待办和当日明细](docs/images/calendar.png)

</details>

截图来自独立的演示工作区。更多用法见[项目与复盘](docs/guide.md)、[会议记录](docs/guide.md#会议助手meeting-assistant)、[联系人生日](docs/guide.md#生日和日期)和[对话侧栏](docs/thread-sidebar.md)。

## 快速开始

当前提供源码预览版。需要 macOS 14.5 或更新版本、Xcode 命令行工具、Node.js 24（含 npm）、PostgreSQL 17。可使用带有 17 版工具的 [Postgres.app](https://postgresapp.com/)，或通过 Homebrew 安装 `postgresql@17`。不必额外启动全局数据库服务。

```sh
git clone --depth 1 https://github.com/cxliminal/SoulStack.git
cd SoulStack
npm ci
npm run setup
npm start
```

在浏览器打开 [127.0.0.1:4761](http://127.0.0.1:4761)。第一次运行会创建本机数据库并编译 Mac 辅助程序。源码含离线专注音乐，首次下载约 170 MiB。安装或构建失败时请先确认 `node -v` 和 `bash scripts/db.sh --print-bin`。若 PostgreSQL 安装在其他路径，请将 `SOULSTACK_PG_BIN` 设为 17 版工具目录的绝对路径。

按 Ctrl+C 停止前台服务。数据库单独运行，确认没有其他实例使用后可执行 `bash scripts/db.sh stop`。希望关掉网页后仍能收到提醒，可在停止前台服务后执行 `npm run service -- install`。详见[更新、备份与卸载](docs/guide.md#运行与维护)。

## 构建 Mac App

使用独立安装的 Node.js 24 和 Postgres.app 17，确认存在 `/Applications/Postgres.app/Contents/Versions/17`。在已执行 `npm ci` 的仓库中运行以下命令。

```sh
npm run mac:build
open .local/desktop/SoulStack.app
```

生成的 App 供本机使用，采用临时签名，未做 Apple 公证。已在运行的本地服务会被优先复用。要安装到「应用程序」，请先退出 App 再运行 `npm run mac:install`。详见[桌面指南](docs/mac-app.md)。

## 数据与权限

- 业务数据默认位于 `~/.local/share/soulstack/`。数据库使用本地 Unix 套接字，网页服务面向单人本机使用。请勿把 4761 端口暴露给局域网或公网。
- 默认不登记个人资料目录。手写笔记默认可被明确查阅，导入笔记和速记默认私密。可在笔记库关闭访问，外部 MCP 还需单独授权。
- 选择在线模型后，问题、相关记录、获准使用的笔记或附件可能发送给模型提供方。原生 CLI、MCP、消息推送和其他外部服务有各自的权限及数据流向。开启自动审批前请先阅读[权限说明](docs/agent-modes.md)。
- 升级前请备份。不要把数据库、密钥、日志、录音或个人截图放进 Issue 或提交记录。

## 参与项目

欢迎提交[问题与建议](https://github.com/cxliminal/SoulStack/issues/new/choose)。[贡献指南](CONTRIBUTING.md)提供隔离开发步骤和代码地图，也可以先读[可复现的验收场景](docs/acceptance.md)。社区遵循[行为准则](CODE_OF_CONDUCT.md)。安全问题请走[私密报告](SECURITY.md)。

SoulStack 原创代码采用 [MIT 许可证](LICENSE)。录音、采样、字体、图标等请参阅[第三方声明](THIRD_PARTY_NOTICES.md)。
