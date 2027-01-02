# Changelog

## 0.3.0 — 2027-01-02 · 源码预览 / Source preview

- **本机会议识别**　新会议默认仅在本机处理。实时字幕逐句更新，会后从原音独立转写。没有语音包时先保存录音。中文会议可加装 FireRedASR2、Paraformer 和 Qwen3-ASR 1.7B。可选的说话人复核用于调整分组和发言边界。[模型与设备](docs/voice-meetings.md)
- **分轨和校对**　支持分轨时，麦克风和系统声音可以分开回听。改进回声处理、轻声接话、暂停和停止时的句尾保留。出现编号、金额或否定词分歧时，可按时间戳核对原音。
- **会后跟进**　使用纪要、问答或翻译需要另行允许 Agent。会议页和总结对话共用待审行动，逐项批准时检查来源和重复项。可选择项目待办、待办子项、新项目或独立待办。[审批和笔记同步](docs/meeting-integrations.md)
- **工作区与 Mac**　改善深色主题下的标志与日期对比度、首页月历选中效果和 Folia 卡片显示。合并重复的定位请求，桌面验收可复用已校验的 SoulStackQA 构建。并发首次保存工作区密钥时采用原子写入。
- **评测范围**　提供[公开会议首轮对照和复测方法](docs/meeting-pilot.md)。首轮包含开发样本，最终版本独立盲测尚未完成。源码包不含模型权重、会议原音或安装包。

New meetings default to local transcription. Review individual audio tracks and disputed phrases, then optionally enable an Agent for minutes and approve actions one at a time. This preview also improves calendar readability and desktop startup checks. [Build from source](README.en.md#run-from-source) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## 0.2.0 — 2026-12-28 · 源码预览 / Source preview

- **今天与排程**　拖动和缩放首页卡片，查看月历、天气和未来 24 小时气温。只读对话可以在本机回答「今天先做什么？」和「明天先做什么？」。排程支持预览、确认和整批撤销。重复待办可以按 1 到 168 个整小时设置间隔和结束时间。
- **对话与检索**　提供只读、工作和原生 Agent 三种模式。原生 Codex 对话可查看执行过程和 Git 变更。发送中断后可以找回消息文字。全局搜索支持引号短语和精确标签。
- **会议与项目**　可以校正发言人、对照逐字稿追问纪要、同步到笔记，并在确认后把项目行动项转为待办。创建前会检查重复项。
- **专注与播放**　增加宽松和严格专注模式、45 款壁纸以及独立的 Folia 0.8.6 歌词舞台。支持本地媒体、Navidrome、QQ 音乐和酷狗扫码登录，以及 QQ 音乐歌单批量导入。在线内容以账号权限为准。
- **手机与工作区**　提供手机网页和可自行构建的 [iPhone 客户端](ios/README.md)。前端按需加载功能模块。数据库工作台按标签页保存和重试。新工作区仅在显式配置后才会预先挂载本地目录。

This release adds local day planning, hourly tasks, exact search, native Codex sessions, meeting follow-up, a standalone Folia lyrics stage and mobile access. See the [setup guide](README.en.md#run-from-source) and [third-party notices](THIRD_PARTY_NOTICES.md). The preview ships as source code for local builds.

## 0.1.0 — Source preview / 源码预览

首个公开源码版本，适用于 macOS。界面以简体中文为主，日程使用北京时间。

- **本机 Agent CLI**　接入 Codex、Antigravity、DeepSeek Harness、豆包或 CodeBuddy，用对话查阅笔记、安排任务、跟进项目。支持按操作授权、审批记录和 MCP 权限管理。
- **今天与待办**　快速录入、七种视图、多条件排序、日历时间块、重复待办、自动提醒与手动提醒去重。
- **笔记与项目**　Markdown、双向链接、检查项转待办、笔记查阅范围、项目分类与里程碑。
- **专注与复盘**　专注计时、离线曲库、学习计划与复习。
- **公开版默认设置**　不预先挂载个人资料目录。演示截图来自临时工作区，十套主题的背景可由源码生成。

The first source preview [connects five local agent CLIs](README.en.md#connect) to tasks, notes and projects on macOS. It includes the local service, web client, test suite and offline focus library. Build locally using the [installation guide](README.en.md#run-from-source). No signed distribution build is included.
