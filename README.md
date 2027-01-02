# SoulStack

**连接 Mac 上的 Agent CLI，用对话管理任务、笔记和项目。**

[English](README.en.md) · [最新功能](#latest) · [接入 Agent](#connect) · [用笔记安排任务](#example) · [功能图鉴](#tour) · [快速开始](#快速开始) · [构建 Mac App](#构建-mac-app) · [使用手册](docs/guide.md) · [参与开发](CONTRIBUTING.md)

[![CI](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml/badge.svg)](https://github.com/cxliminal/SoulStack/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-297563)](LICENSE)

SoulStack 直接调用你在本机安装的 **Codex、Antigravity、DeepSeek Harness、豆包或 CodeBuddy**。让 Agent [对照笔记找出遗漏](#example)，把[会议决定](#tour-meetings)拆成任务，再[每周检查项目进度](#tour-schedule)。笔记、任务和项目都保存在 Mac 上，切换引擎后仍能使用同一套资料。

> 请安排两件事，明天优先核对纸鸢展导览路线，后天给志愿者发送集合地点。

在下面的演示中，Agent 把这句话拆成两张提案卡，标出日期和优先级。你可以只批准第一张，也可以两张一起批准。SoulStack 会创建相应的待办，并在[操作记录](#tour-records)里保留每项改动。

![在 SoulStack 对话中使用 Codex CLI，分别核对两张待办提案的日期、优先级和原始依据](docs/images/chat-proposals.webp)

<a name="latest"></a>

## 最新功能

[下载 v0.3.0 源码预览版](https://github.com/cxliminal/SoulStack/releases/tag/v0.3.0) · [更新记录](CHANGELOG.md) · [从源码运行](#快速开始)

### v0.3.0 · 本机会议转写与行动审批

- **开会时看字幕，结束后从原音重听。** 新会议默认勾选「仅在本机处理这场会议」。装好语音包后可离线识别。没有模型时先保存原音，装好后再转写。[录音设置](docs/voice-meetings.md#第一次使用)
- **核对容易听错的细节。** 点击时间戳回听数字、单位、否定词和人名。在支持分轨的设备上，麦克风和系统声音可以分开录制和回放。[首轮公开录音对照](docs/meeting-pilot.md)
- **把会议决定变成待办。** 另行允许 Agent 生成纪要后，有原话依据的行动会出现在会议页和总结对话里。核对来源、日期和去向，逐项批准后才创建。[四种行动去向](docs/meeting-integrations.md#行动项写到哪里)

### 工作区常用功能

- **今天先做什么**　在只读对话里单独问「今天先做什么？」或「明天先做什么？」，SoulStack 会在本机根据待办和空闲时间给出建议，日历保持不变。想把任务排进日历时，可以先预览时间块，确认后再保存。
- **按小时重复**　例如「从今天 23:30 到明天 03:30，每隔两小时提醒我报工」，预期提醒时间为 23:30、01:30 和 03:30。间隔可设为 1 到 168 个整小时。[重复待办](docs/guide.md#重复待办)
- **全局搜索**　按 ⌘ K，输入 `“发布清单” #研发`，找出同时包含完整短语「发布清单」和标签「研发」的记录。打开结果后，用浏览器返回可继续上次搜索。
- **可编辑的首页**　拖动卡片重新排版，用 1×1、2×1、2×2 切换信息密度。今日待办可和天气底边对齐。组件位置、自定义卡片、隐藏状态按工作区同步。首页显示本地天气、未来 24 小时温度和整月日期。详见[组件和天气](docs/today-and-folia.md)。
- **三种对话模式**　只读、工作和原生 Agent 共享输入区与消息排版。在原生 Codex 对话里输入 `/` 查看命令，输入 `$` 准备本机命令。结束会话后可查看已有对话。[权限说明](docs/agent-modes.md)
- **晚间报告模板**　19:00 按北京时间判断报告范围。月底汇总本月，其他周日汇总当周，周一至周五写日报，其余周六跳过。模板可设为只读，查看[自动机制、触发条件与例外](docs/automatic-mechanisms.md)。
- **Folia 音乐舞台**　从扩展中心安装，导入自己的音视频和同名歌词，在 20 种 Folia 样式间切换。支持逐字高亮、多行字幕、和声、自定义字体、歌词校时与队列。点 QQ 音乐或酷狗即可扫码，[保持登录](docs/today-and-folia.md#保持登录)最长 30 天。支持[批量导入 QQ 音乐歌单](docs/today-and-folia.md#导入-qq-音乐歌单)。自建 Navidrome 音乐库使用 API Key。[音源与歌词指南](docs/today-and-folia.md#连接音源)
- **45 款壁纸**　包括 20 款电影场景和 12 款生肖浮雕。可选择静止、轻柔或流动，系统的减少动态效果设置优先。
- **iPhone 移动版**　可安装网页支持窄屏、键盘和最近工作区快照。配对令牌保存在设备端，远程入口限制数据库、终端、备份和上传等操作。[iOS 外壳与构建要求](ios/README.md)

- **多通道通知中心**　为待办、生日、专注、学习复习和自动化分别设置通知路由，支持 macOS、微信、企业微信、飞书、钉钉、SMTP、Bark、Telegram、Slack、Discord 和自定义 Webhook。投递日志会记录目标账号、耗时和结果，单个通道失败不会阻塞其他通道。
- **学习计划与间隔复习**　学习计划可拆为阶段和待办，记录实际学习证据、心得和专注时长。复习卡支持 SM-2 与艾宾浩斯调度，资料进度、疑问卡点、热力图和下一步建议都保留在本机数据中。
- **附件与媒体处理**　对话、待办和项目都支持文件及文件夹附件，提供本机预览、下载、审批关联和敏感路径保护。媒体扩展支持下载、直播录制、音频提取与归档，视频编码可生成 H.264 或 HEVC 的 MP4，同时保留原件。
- **项目与待办管理增强**　项目支持分类树、手动排序和多种视图，待办支持组合筛选、排序方案、自动提醒、重复规则、已延误状态和时间排程。删除、恢复和永久删除都会保留明确的关联和审计边界。
- **本机优先的数据边界**　录音、逐字稿、附件、学习记录和通知凭据保存在本机。选用在线模型时，服务商可能收到提问、相关记录、授权范围内的笔记摘录和附件。业务提案由 SoulStack 校验并按审批设置执行。

<a name="connect"></a>

## 接入本机 Agent CLI

1. **在终端确认一个 CLI 可用。** 任选 Codex（`codex`）、Antigravity（`agy`）、DeepSeek Harness（`dsh`）、豆包（`doubao`）或 CodeBuddy（`codebuddy`），安装后按提示登录或配置凭据。
2. **在 SoulStack 选择引擎。** [启动应用](#快速开始)后打开「更多 → 模型设置」，点「刷新本机目录」，选择可用模型和推理强度，再点「保存默认设置」。这只会修改 SoulStack 的设置。
3. **在「今天」或「对话」发出请求。** 默认的只读助手可以查阅获准的资料并提出改动。文字对话里的提案默认手动审批。你也可以[只授权自动更新已有待办](#tour-approval)，保留对新建、完成和删除的审批。

![模型设置中五种本机 CLI 的名称与命令、模型选择、推理强度和默认设置](docs/images/agent-engines.webp)

<details>
<summary>如何临时切换模型和推理强度 · 1 张图</summary>

点输入框旁的模型名，选「仅本次对话使用」，下一次模型请求结束后恢复默认。选「设为全局默认」可用于后续对话、会议纪要和记忆标签。[定时任务](#tour-schedule)可以单独选模型。可用选项取决于[本机 CLI 的配置](docs/guide.md#模型与推理强度)。

![在输入框旁临时选择引擎、模型和推理强度](docs/images/chat-model.webp)

</details>

**数据去向**　CLI 在你的 Mac 上启动。使用在线模型时，问题、相关记录、授权的笔记片段和附件可能发送给模型提供方。原生 Agent 沿用 CLI 自己的工具和权限。[了解三种助手模式](#tour-agents)。

<a name="example"></a>

## 让 Agent 读两篇笔记，找出需要跟进的事

读书会计划招募 24 人，场地方在回信里列出了两间可选的房间。你可以用仓库里的[示例笔记](docs/notes-example)试一遍。

**指定资料。** 在「笔记库操作 → 导入笔记库」选择 `docs/notes-example`。导入的笔记默认私密，点「管理本次导入的权限」，只授权「活动筹备」和「场地回信」。在「对话」发送下面这条消息。

```text
/问笔记 [[读书会示例/活动筹备]] [[读书会示例/场地回信]] 哪个房间符合人数要求？还有什么需要我确认？
```

**核对回答。** 阅览室只有 18 座，多功能厅能坐 30 人，但桌椅能否移动还没确定。点回答下的来源可以回到原文。`/问笔记` 只做问答，原笔记和待办保持不变。

![Agent 在对话里对照两篇笔记，指出座位缺口、待确认的条件和周三前需要回复的内容，并附上来源](docs/images/notes-chat.webp)

**保存结论并安排跟进。** 点「存为笔记」留下结论，再单独发一条消息「明天上午九点提醒我向场地方确认多功能厅的桌椅能否移动」。核对并批准后，就能在[待办](#tour-tasks)里找到这件事。也可以在[笔记编辑器](#tour-asknotes)里让 Agent 改稿，逐段采纳建议，或从回答中挑一行提交审批。

<a name="tour"></a>

## 功能图鉴

全文共 **222 张界面截图**。点击目录跳转，展开各节的操作图解，点图查看原始尺寸。截图使用独立的虚构工作区，AI 回答、外部服务返回值、通知和录音使用演示数据。窄屏图展示同一套网页布局。

| 想了解什么 | 直接跳到对应章节 |
| --- | --- |
| 开始使用 | [接入本机 CLI](#connect) · [从笔记到任务](#example) · [安装与运行](#快速开始) |
| 使用 Agent | [助手模式与本机文件](#tour-agents) · [对话与附件](#tour-chat) · [笔记问答与采纳](#tour-asknotes) · [审批与执行](#tour-approval) · [MCP 工具](#tour-mcp) |
| 让 Agent 持续跟进 | [记忆与偏好](#tour-memory) · [实时语音](#tour-voice) · [会议纪要与行动](#tour-meetings) · [定时任务与报告](#tour-schedule) |
| 管理任务和项目 | [今天](#tour-home) · [待办](#tour-tasks) · [项目](#tour-projects) · [待办日历与排程](#tour-calendar) · [提醒与通知](#tour-notify) |
| 管理笔记库 | [写作与日记](#tour-writing) · [双链与待办](#tour-links) · [笔记集合](#tour-collections) · [权限与迁移](#tour-vault) |
| 学习与人脉 | [学习与复习](#tour-learn) · [专注与音乐](#tour-focus) · [人脉与生日](#tour-people) |
| 扩展工作区 | [扩展中心](#tour-extensions) · [Data Studio](#tour-db) · [GitHub Stars](#tour-stars) · [媒体归档](#tour-media) |
| Mac 与数据 | [导航与外观](#tour-personal) · [Mac 快录](#tour-mac) · [操作记录](#tour-records) · [备份与导出](#tour-tools) |

<a name="tour-agents"></a>

## 为每段对话选择 Agent 模式

[模型设置](#connect)决定由哪个 CLI 回答。对话标题栏里的[助手模式](docs/agent-modes.md)决定它能看什么、能做什么。

| 模式 | 你可以怎么用 | 谁控制执行 |
| --- | --- | --- |
| 只读助手（默认） | 查阅授权笔记、搜索挂载目录、把四周计划拆成项目和待办 | 可起草提案，默认由你审批，不能直接改文件 |
| 工作助手 | 整理项目文件、执行命令、使用技能、调用外部 MCP、委派只读子助手 | 工具请求与工作区记录的变更分开授权 |
| 原生 Agent | 在对话里使用 Codex 原生会话或受支持的 CLI 界面 | 由 CLI 自己管理权限和审批，启动目录不会限制它的访问范围 |

![选择助手](docs/images/chat-modes.webp)

<details>
<summary>资料目录、检索、文件确认与原生 Agent · 4 张图</summary>

**管理可读目录**　登记要用的文件夹，为新对话指定默认目录，或单独指定某个对话的范围。更改挂载会开启新上下文。

![管理可读目录](docs/images/agent-folders.webp)

**按行查本地文件**　用 `/搜索 导览` 找到文件和行号，`/读取 1/策展/导览手册.md` 查看正文。需要模型归纳时用 `/问资料`。

![按行查本地文件](docs/images/chat-lookup.webp)

**写入前看全文**　工作助手列出文件路径、当前内容和替换结果。默认只允许这一次，工具请求和业务提案分开确认。

![写入前看全文](docs/images/chat-work.webp)

**启动原生 Agent**　确认引擎和启动位置后进入 CLI 终端或对应的本机界面。原生工具沿用自己的登录与权限，可能访问其他目录或网络。

![启动原生 Agent](docs/images/chat-native.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-chat"></a>

## 与 Agent 对话、查找资料和添加附件

用 `/笔记 关键词` 搜索已授权的笔记，用 `/读笔记 目录/篇名` 查阅正文。这两个命令在本机运行。要交给模型综合判断，可以[用 `/问笔记` 指定多篇笔记](#example)。

可以按项目持续讨论，也可以把不同项目里等你处理的对话放进同一个分区。[对话侧栏](docs/thread-sidebar.md)支持全文搜索、拖动排序、置顶、归档和恢复。整理对话不会改变助手的文件权限。

**给助手看资料**　用回形针、拖放或粘贴加入[附件](docs/guide.md#对话附件)，支持整夹选择。每轮最多 500 个文件，单个 64 MB，合计 128 MB。发给在线模型前请检查内容。

![给助手看资料](docs/images/chat-attachment.webp)

<details>
<summary>发送前预览 · 1 张图</summary>

**发送前预览**　点文件名核对原稿。正文、代码、表格、带文字层的 PDF 和常见图片可供模型读取，音视频可在本机预览。

![发送前预览](docs/images/chat-preview.webp)

</details>

<details>
<summary>对话整理、排序、多选与活动 · 4 张图</summary>

**整理单条对话**　右键或点行尾菜单，改名、置顶、复制本机链接、标记未读，或调整所属项目与分区。

![整理单条对话](docs/images/chat-sidebar.webp)

**排列常用对话**　按最近活动、创建时间、标题或手动顺序排列。拖动同组中的对话即可切换为手动排序。

![排列常用对话](docs/images/chat-sort.webp)

**跨项目多选**　一次移动或归档多条对话。分区可以按「本周跟进」这样的处理节奏命名。

![跨项目多选](docs/images/chat-multi.webp)

**只看需要处理的对话**　按 ⌘⌥U 查看运行中、待审批、失败、未读和定时任务对话。全部已读不会替你批准操作。

![只看需要处理的对话](docs/images/chat-activity.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-asknotes"></a>

## 笔记 · Agent 问答与采纳

除了在[对话里引用笔记](#example)，还可以在编辑器里直接处理结果。打开「活动筹备」，点「问这篇笔记 → 添加来源」，选「场地回信」。选择「提取行动项」，再点「向 Agent 提问」。

**跨篇问答**　选中文字或指定章节，也可同时问多篇。内置总结、润色、提取行动和项目周报等指令，答案可追溯至版本与行号。

![跨篇问答](docs/images/notes-agent.webp)

<details>
<summary>选资料、核对发送内容、逐段采纳、送审与摘录 · 5 张图</summary>

**挑选本次资料**　按引用关系、目录或最近编辑筛选已授权笔记，也能带上项目、待办、会议片段与附件。

![挑选本次资料](docs/images/notes-sources.webp)

**发送前检查**　点「查看发送内容」核对模型、来源和实际节选。使用在线模型时，相关片段会发给提供方。

![发送前检查](docs/images/notes-inspect.webp)

**逐段采纳**　逐段编辑和勾选建议，确认后替换选区、插入光标处、追加到章节或另存私密草稿。采纳后可撤销。

![逐段采纳](docs/images/notes-review-ai.webp)

**把建议送审**　点「提议待办、项目或记忆」，从回答选一行，选「新增待办」，核对内容和截止日期后点「提交审批」。回到对话批准后才会创建。

![把建议送审](docs/images/notes-propose.webp)

**摘录回笔记**　把对话回答整理后另存为私密笔记、追加到已有篇目或只建立关联。会议、项目和待办也有摘录入口。

![摘录回笔记](docs/images/notes-clip.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-approval"></a>

## 提案与审批权限

文字对话默认需要手动批准。可以只把「待办 → 更新」交给 AI，其余操作仍由你决定。授权变更只影响后续请求。语音、原生 Agent、定时任务、会议、笔记和外部 MCP 各有[独立规则](docs/agent-modes.md#设置自动审批)。

**按模块或单项授权**　打开「审批设置」，勾选模块或展开到具体操作。可切回全部手动。全部自动涵盖当前列出的删除、命令和外部工具操作，启用前请仔细核对。

![按模块或单项授权](docs/images/chat-grant.webp)

<details>
<summary>授权确认、原话、批量审批与回执 · 5 张图</summary>

**确认授权范围**　保存前再核对一次新增权限。旧提案不会自动执行，以后新增的操作仍默认手动。

![确认授权范围](docs/images/chat-grant-confirm.webp)

**回看原话与影响**　展开卡片查看依据、目标、时间和变更范围。拒绝不会执行该项，遇到重复或目标变化时还需核对。

![回看原话与影响](docs/images/chat-evidence.webp)

**跨对话待审批**　从今天或对话进入待审批，可以跨对话选择。长清单可以分批生成，合并到同一轮核对。

![跨对话待审批](docs/images/chat-inbox.webp)

**批量确认**　展开各项核对原话和改动，再批准或拒绝。有关联的项目和待办会按依赖顺序处理，过期或冲突项可单独跳过。

![批量确认](docs/images/chat-batch.webp)

**批准后的回执**　在操作记录中对比字段，打开刚建的待办，或沿审批编号回到原始提案。

![批准后的回执](docs/images/data-approval.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-mcp"></a>

## MCP 服务与工具

将 SoulStack 的能力提供给外部客户端，或给工作助手添加外部工具。这两个方向分别配置。外部客户端的访问策略与站内对话审批分开管理。

**控制接入范围**　通过本机 HTTP 或 Stdio 接入，选择只读、提案审批或直接写入。联系人私密字段和笔记读取分别授权。HTTP 凭据请保存在本机。

![控制接入范围](docs/images/mcp-access.webp)

<details>
<summary>工具、调试、外部服务与审计 · 4 张图</summary>

**查看能力清单**　按工具、资源和提示词查看支持的能力与参数。笔记只返回已允许查阅的内容。

![查看能力清单](docs/images/mcp-tools.webp)

**在调试台试一次**　选择今日概览，发送参数后检查 JSON-RPC 响应。

![在调试台试一次](docs/images/mcp-play.webp)

**登记外部服务**　配置本地进程命令与环境变量白名单，或填写 HTTP 端点。探测可用工具后再启用。

![登记外部服务](docs/images/mcp-external.webp)

**核对调用日志**　查调用来源、方法、处理结果和耗时，追踪外部请求。

![核对调用日志](docs/images/mcp-audit.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-memory"></a>

## 记忆与偏好

把长期有用的习惯设为常驻，把一次展览的约束设为有期限的阶段背景。系统会标记冲突。确认偏好只影响后续参考，不改已有日程。

**常驻画像与记忆库**　最多固定 12 条核心信息。其余正式记忆按当前话题查找，待确认的候选单独管理。

![常驻画像与记忆库](docs/images/memory-library.webp)

<details>
<summary>记忆范围、分类、行为依据与召回预览 · 4 张图</summary>

**给记忆设边界**　设置标签、分类、适用范围和起止日期。可手动填写或请模型建议标签。

![给记忆设边界](docs/images/memory-create.webp)

**按类别整理**　按身份、偏好、作息、原则、阶段背景或标签筛选，修改内容或取消常驻。

![按类别整理](docs/images/memory-tags.webp)

**为什么推荐晚上八点**　展开「查看依据」对照三次改时记录，可确认、忽略或恢复建议。行为观察还覆盖专注、工作重心和学习。

![为什么推荐晚上八点](docs/images/memory-observe.webp)

**预览下一次会用到的记忆**　用真实问题试查，分别看常驻内容和按关键词、语义匹配的结果，检查助手为什么找到了它。

![预览下一次会用到的记忆](docs/images/memory-search.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-voice"></a>

## 实时语音

可以接着已有对话说，也能单开一次通话。语音页把原话、回复和可执行的提案放在一起，安静环境下可直接输入或纠正口述。

**口述变成待审批事项**　说出明早要准备的事和提醒时间，在屏幕上核对后批准。右侧保留本次通话轮次和回执。

![口述变成待审批事项](docs/images/voice-talk.webp)

<details>
<summary>语音识别、播报与确认码设置 · 1 张图</summary>

**识别、播报与打断**　选浏览器实时或 macOS 本机离线识别，自由通话或按住说话。可以调速、打断、静音。可选两位确认码仅适用于单条低风险提案。

![识别、播报与打断](docs/images/voice-settings.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-meetings"></a>

## 会议录音、逐字稿与行动审批

例如，会上有人说「周五前把新版导览图发给志愿者」。可以先找到这句原话，回听日期和负责人，再决定要不要把它加入展览项目。

1. **录音。** 在「会议」选择麦克风、系统声音或两者，确认有权录制。临时字幕会随发言更新。结束后，从保存的原音重新生成逐字稿。
2. **校对。** 在「语音设置」安装基础语音包。中文会议可加装 FireRedASR2 精听和 Paraformer 复核。Apple 芯片、macOS 15 及以上还可使用 Qwen3-ASR 1.7B 高精度识别。按说话人或关键词找到可疑句子，点时间戳回听。手动校对后保留原文。
3. **选择是否使用 Agent。** 仅在本机处理时可完成录音、转写、回听、校对和导出。授权纪要、问答或翻译后，所选 Agent 可能将会议文字交给在线服务。纪要请求不附带录音。

首轮对照使用 21 段公开中文会议，共 16,719 个参考字。实时整句的字错率从 **15.22% 降到 9.28%**，会后稿从 **10.35% 降到 8.43%**。这组数据包含开发样本，衡量的是分阶段优化效果。最终版本的独立盲测尚未完成。多人抢话、噪声中的短编号仍容易听错。

[安装与设备要求](docs/voice-meetings.md) · [首轮分组结果与复测](docs/meeting-pilot.md) · [笔记同步和行动审批](docs/meeting-integrations.md)

**把结论和原话放在一起**　左侧核对录音、说话人和逐字稿，右侧把明确决定、拟议行动、讨论要点和待确认问题分开，方便核实哪些事已经拍板。

![把结论和原话放在一起](docs/images/meeting-studio.webp)

<details>
<summary>会议列表、授权、录制与导入 · 4 张图</summary>

**找回一次会议**　按主题、备注或摘要搜索，快速查看关联待办和各类结论数量。移入回收站后仍可恢复，永久删除才会清理原音频。

![找回一次会议](docs/images/meeting-list.webp)

**录制前确认授权**　选择会议语言、关联待办和背景备注。实时录音需要先确认有权录制，也可直接切换到导入模式。

![录制前确认授权](docs/images/meeting-consent.webp)

**暂停和继续录制**　通过顶部状态回到会议，切换转写语言和当前发言人，或停止并保存。浏览器暂存的未上传录音支持在服务恢复后重试。

![暂停和继续录制](docs/images/meeting-record.webp)

**导入已有资料**　上传本地音频，或粘贴带时间戳的中英逐字稿、SRT 或 VTT 字幕。没有实时转写也能整理会议。

![导入已有资料](docs/images/meeting-import.webp)

</details>

<details>
<summary>说话人、校对、回听、纪要与行动审批 · 5 张图</summary>

**手动确认说话人**　默认用说话人 A、B 等中性标签。可修改显示名称或手动关联联系人，系统不会凭声音认定身份。

![手动确认说话人](docs/images/meeting-speaker.webp)

**逐句校对**　按发言人或关键词查找，修改文本或说话人。校对后保留原文并标记已校对，也可手动补录发言。

![逐句校对](docs/images/meeting-edit.webp)

**定位到发言时间**　点「回看发言」跳到对应语句。录音可按时间戳跳转、拖动播放或下载原文件。

![定位到发言时间](docs/images/meeting-evidence.webp)

**把纪要存成笔记**　选择新建、追加到已有笔记或建立关联。提取的行动项可保留为勾选项，并带上回听原话的链接。

![把纪要存成笔记](docs/images/meeting-notes.webp)

**会后行动先送审**　会议页和总结对话共用同一条行动提案。核对原话、时间和去向后批准，系统会检查重复项。学习计划或人脉事项可单独送审。

![会后行动先送审](docs/images/meeting-approval.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-schedule"></a>

## 定时任务与工作报告

让 Agent 每天早上发一份简报，每周日核对完成量，或持续跟进停滞的学习计划。服务先按实际完成时间计算指标，再把选定范围交给模型总结。需要后台服务运行，使用 AI 报告还要配置模型。

**从报告回到原始记录**　在收件箱展开周报，核对完成数、延误和学习投入。点来源可以回到对应记录，处理后可归档。

![从报告回到原始记录](docs/images/auto-report.webp)

<details>
<summary>模板、调度与数据范围 · 2 张图</summary>

**从模板开始**　提供日报、周报、月报、年报、工作日晨间简报和学习防停滞巡检，也能新建空白规则、暂停或立即运行。

![从模板开始](docs/images/auto-rules.webp)

**定义频率与可读范围**　用可视化选项或 RRULE 设置周期。Cron 每次新开对话，Heartbeat 在同一对话跟进。可选只读报告或生成待审批提案，并配置节假日、模型、通知和自动归档。

![定义频率与可读范围](docs/images/auto-edit.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-home"></a>

## 今天与全局搜索

今天要做什么，下一次提醒在几点，哪些 AI 建议还等着确认，都在首屏。待办长了只在列表里滚动，底部仍可直接发消息、加附件、开语音或写私密速记。

**今天工作台**　在右侧直接录入或勾选待办。点日期看另一天，点「开始专注」就能计时。

**找出可以安排的时间**　在本机的只读对话单独问「今天先做什么？」或「明天先做什么？」。SoulStack 会在本机核对待办、提醒、会议和时间块，列出处理顺序与可用时段。有合适的空档时可点「预览排程」，确认后才写入日历，事后也可以在对话中撤销。

![SoulStack 今天页。左侧查看周历与提醒，右侧处理待办，底部可存笔记、发消息和开启语音。](docs/images/home-today.webp)

<details>
<summary>周历、速记、搜索与窄屏操作 · 5 张图</summary>

**展开月历**　点月份旁的箭头在周历与月历之间切换，点月份文字带着当前日期进入待办日历。

![展开月历](docs/images/home-month.webp)

**随手记下一句话**　输入想法后点「存笔记」保存私密速记。点发送箭头则把内容发给当前助手。

![随手记下一句话](docs/images/home-note.webp)

**跨模块找东西**　按 ⌘K 或 Ctrl K 搜「纸鸢」，在结果旁预览相关记录。方向键选择，回车直达，Esc 回到原页面。

用空格组合关键词，用双引号查连续短语，或输入 `#布展` 精确匹配标签。输入 `>` 可以查找快捷操作。在本机选中 `>安排明天` 的搜索结果只会起草问题，发送前仍可编辑。

![跨模块找东西](docs/images/home-search.webp)

**找到所有入口**　「更多」集中显示工作区、已安装扩展、常用项目和设置，也可以在这里自定义顶部按钮。

![找到所有入口](docs/images/home-more.webp)

**窄屏首页**　小窗口下导航移到底部，待办和输入框仍可直接使用。这里展示的是响应式网页。

<a href="docs/images/home-mobile.webp"><img src="docs/images/home-mobile.webp" width="320" alt="窄屏首页"></a>

</details>

[↑ 返回功能目录](#tour)

<a name="tour-tasks"></a>

## 待办

在列表里先记下「和策展人确认展签文字」，再拆成四个子步骤，关联项目、对接人和会议。列表、卡片、看板、甘特图、表格、四象限和日历共用同一批记录，切换视图会保留筛选条件。可按 14 个字段[组合排序](docs/mac-app.md#待办排序)，也能手动调整先后。

待办有**未开始、进行中、已延误、已完成、已取消**五种状态。超过截止日才会判定延误。只错过计划日，原进度会保留。

**快速录入与五种状态**　只填标题就能添加待办。未开始或进行中的事项超过截止日会显示「已延误」，改期后恢复原进度。完成和取消的记录都保留在列表中。

![快速录入与五种状态](docs/images/tasks-list.webp)

<details>
<summary>新建、子步骤、进展、协作与附件 · 5 张图</summary>

**新建与自动提醒预览**　计划日期决定哪天做，截止日期决定何时算延误。普通待办默认提前 24 小时和 15 分钟提醒，保存前可核对具体时刻或关闭。

![新建与自动提醒预览](docs/images/tasks-create.webp)

**子步骤与进度**　给待办加标签、说明和预计耗时。展签校对完成两步后显示 2/4，剩余步骤可以继续重排。顶部能直接开启专注、发起会议或与 AI 讨论。

![子步骤与进度](docs/images/tasks-detail.webp)

**进展与过程记录**　分别记录进展、随记、决策、阻塞和复盘。可以附上佐证文件，把已经确认的署名规则置顶。

![进展与过程记录](docs/images/tasks-notes.webp)

**关联资料和协作者**　把设计稿链接、联系人角色、会议和专注记录放在同一条待办里。右侧可切换所属项目、学习计划与阶段，查看操作历史。

![关联资料和协作者](docs/images/tasks-relations.webp)

**附件预览**　可多选、拖入、粘贴文件，或添加整份文件夹。点击样稿可直接核对正文，按需下载原件。

![附件预览](docs/images/tasks-attachment.webp)

</details>

<details>
<summary>日期、提醒与重复系列 · 3 张图</summary>

**选择计划日**　点日期或按回车展开月历，点击年月标题切换到月份或年份。也能用今天、明天、下周一等快捷选项改期。

![选择计划日](docs/images/tasks-date.webp)

**一条待办的提醒设置**　可以滚动或键入小时和分钟，单独设置手动提醒和推送通道。改期时自动提醒会重算，手动提醒单独保留。

![一条待办的提醒设置](docs/images/tasks-time.webp)

**重复规则与系列记录**　可以说「每天早上 9 点报工记录」或「从今天到明天，每隔两小时提醒我报工」。按小时重复支持 1 至 168 个整小时和可选结束时间，也支持按天、工作日、中国法定工作日、周、月或完成后间隔 1 至 365 天重复。修改时选择「仅这次」或「整个系列」，展开记录可核对原计划和实际完成时间。

![重复规则与系列记录](docs/images/tasks-repeat.webp)

</details>

<details>
<summary>筛选、来源、多条件排序与快捷操作 · 5 张图</summary>

**组合筛选**　按日期、状态、来源、项目、优先级和关键词缩小范围。例如，只看纸鸢展中的高优先级待办。

![组合筛选](docs/images/tasks-filter.webp)

**回到原始日程**　选定来源后展开「相关日程」，可直达里程碑、会议等源记录，或从右侧图标打开当天日历。源记录不重复计入待办数量。

![回到原始日程](docs/images/tasks-sources.webp)

**多条件排序与保存方案**　示例先比较截止日期，再比较优先级和预估耗时。每项都能独立调整方向和次序，可将已完成和已取消的事项放在最后。

![多条件排序与保存方案](docs/images/tasks-sort.webp)

**手动排序**　拖动行首手柄，点击手柄选择置顶或置底，或用 ⌥↑、⌥↓ 逐行移动。筛选时只交换可见待办的位置。

![手动排序](docs/images/tasks-manual.webp)

**右键快捷操作**　直接修改状态、优先级和计划日期，复制待办，或从当前事项开始专注。延误由截止日期自动判断。

![右键快捷操作](docs/images/tasks-menu.webp)

</details>

<details>
<summary>看板、甘特图、表格、四象限与窄屏 · 7 张图</summary>

**按状态看进度**　拖动卡片调整进度，或用卡片上的菜单切换。可在相应分栏直接新建待办。「已延误」列只汇总超期事项。

![按状态看进度](docs/images/tasks-board.webp)

**按优先级、项目或时间分组**　在看板上切换分组，拖动卡片可以改变优先级、移动到另一个项目，或调整计划日。

![按优先级、项目或时间分组](docs/images/tasks-priority.webp)

**卡片视图**　把不同事项的说明、所属项目、标签、优先级和时间并排比较，点圆圈即可完成。

![卡片视图](docs/images/tasks-cards.webp)

**甘特图**　按项目对齐计划日和截止日，可切换周、月、季尺度。图中红线标出今天，便于判断哪些工作已经延误。

![甘特图](docs/images/tasks-gantt.webp)

**表格与多列排序**　点列头排序，按住 Shift 点另一列追加条件。可在表格中直接切换待办状态。

![表格与多列排序](docs/images/tasks-table.webp)

**四象限**　高优先级视为重要。三天内到期、计划日已到或手动提醒日已到的事项视为紧急。点各象限的加号会预填相应条件。

![四象限](docs/images/tasks-matrix.webp)

**窄屏待办**　日期筛选横向排列，其他条件收进「筛选」。选定日期后，可用顶部加号直接为那天添加待办。

<a href="docs/images/tasks-mobile.webp"><img src="docs/images/tasks-mobile.webp" width="320" alt="窄屏待办"></a>

</details>

[↑ 返回功能目录](#tour)

<a name="tour-projects"></a>

## 项目

从纸鸢展的目标出发，把「确定参展艺术家」和「交付展签」设为里程碑，再把校对、采购、打样拆成可执行的待办。项目页显示真实完成数，关联待办与「今天」「待办」同步。项目移入回收站时，关联待办会保留。

**项目工作区**　顶部显示目标、起止日期和完成比例，旁边可查看里程碑、新建项目对话或写关联笔记。

![项目工作区](docs/images/projects-detail.webp)

<details>
<summary>目标、里程碑、关联待办与附件 · 4 张图</summary>

**目标、分类与日期**　编辑目标、说明、状态、所属分类和起止日期。可以边建项目边新建分类，并核对自动提醒。

![目标、分类与日期](docs/images/projects-edit.webp)

**独立里程碑**　每个节点可单独标记完成。项目和里程碑默认在截止前 3 天和 1 天的北京时间 09:00 提醒。

![独立里程碑](docs/images/projects-milestone.webp)

**七种关联待办视图**　在项目内也能使用列表、卡片、看板、甘特图、日历、表格和四象限。每个项目独立记住自己的待办排序。

![七种关联待办视图](docs/images/projects-linked.webp)

**项目附件**　整份展厅资料按文件夹保留，可逐项预览、下载、追加和移除。项目资料与单条待办的附件分开管理。

![项目附件](docs/images/projects-attachments.webp)

</details>

<details>
<summary>列表、卡片、看板、甘特图、日历与表格 · 6 张图</summary>

**项目列表**　按进行中、已完成或已取消筛选，搜索标题、目标或分类，快速比较各项目的完成比例。

![项目列表](docs/images/projects-list.webp)

**项目卡片**　并排浏览目标、分类、进度条和日期。点卡片进入详情，右上角菜单可直接操作。

![项目卡片](docs/images/projects-cards.webp)

**项目看板**　可按状态或分类分栏。拖动项目更换所在分类或更改状态，也可从分栏加号新建项目。

![项目看板](docs/images/projects-board.webp)

**项目甘特图**　以周、月或季查看多个项目的跨度，识别交付期重叠与过期项目。

![项目甘特图](docs/images/projects-gantt.webp)

**项目日历**　按月查看项目开始日、截止日和里程碑，点选日期核对当天安排。跨模块日程集中在「待办 → 日历」。

![项目日历](docs/images/projects-calendar.webp)

**项目表格**　通过列头排序比较日期与进度，直接用下拉框调整分类和状态。

![项目表格](docs/images/projects-table.webp)

</details>

<details>
<summary>分类树、分级管理与窄屏操作 · 5 张图</summary>

**分类树**　点箭头展开分支，点父分类也会纳入子分类。选中项目即可在右侧看进度、里程碑和待办。搜索时保留匹配项目的上级路径。

![分类树](docs/images/projects-tree.webp)

**多级分类管理**　可改名、换色、调整上级、停用或删除。拖到分类中间成为下级，拖到边缘调整同级顺序，也可用 ⌥↑、⌥↓ 排序。

![多级分类管理](docs/images/projects-categories.webp)

**右键切换分类**　在项目卡片上直接更换分类、修改状态、添加待办或里程碑，无需离开当前视图。

![右键切换分类](docs/images/projects-menu.webp)

**窄屏项目列表**　在顶部切换状态与分类，在搜索框下方切换视图。

<a href="docs/images/projects-mobile.webp"><img src="docs/images/projects-mobile.webp" width="320" alt="窄屏项目列表"></a>

**窄屏项目目录**　在分类树里点击当前项目名称，展开完整层级并跳转到其他项目。

<a href="docs/images/projects-mobile-tree.webp"><img src="docs/images/projects-mobile-tree.webp" width="320" alt="窄屏项目目录"></a>

</details>

[↑ 返回功能目录](#tour)

<a name="tour-calendar"></a>

## 待办日历与排程

打开「待办 → 日历」，把没排时间的事放进空档。普通待办、会议、学习、生日、项目和里程碑分别使用各自的[自动提醒规则](docs/mac-app.md#自动提醒)。排程可[完全在本机计算](docs/mac-app.md#日历与待办排期)，也可交给已配置的模型提出建议，两种方式都能先看方案、再决定写入哪些时间块。

**月视图与当日明细**　日期格汇总当天计划和工作量，右侧列出所选日期的日程、可用时间和日记入口。双击日期可以进入日视图。

![月视图与当日明细](docs/images/calendar-month.webp)

<details>
<summary>图层、周、日与日程流 · 4 张图</summary>

**七类日历图层**　分别开关待办与提醒、时间块、项目与里程碑、学习与复习、人脉生日、会议和定时任务预告。图层开关只影响当前视图。

![七类日历图层](docs/images/calendar-layers.webp)

**周视图**　横向对照周一至周日的安排。点某一天看明细，计划、截止和提醒不会被重复计算为工作量。

![周视图](docs/images/calendar-week.webp)

**日视图与半小时时间轴**　在未来时段点选可预填计划日期和时间。过去的时段只填日期。也能从时段旁的图标新建时间块。

![日视图与半小时时间轴](docs/images/calendar-day.webp)

**日程流**　从选定日期起连续查看 21 天的安排，点「查看当日」回到对应时间轴。

![日程流](docs/images/calendar-agenda.webp)

</details>

<details>
<summary>待排、空闲分析、时间块与冲突 · 5 张图</summary>

**待排队列与改期**　把待办拖到日期格，或选中后指定新计划日。已关联的时间块随计划日移动，截止日和手动提醒保持原值。

![待排队列与改期](docs/images/calendar-queue.webp)

**七天空闲分析**　点当日的空闲时长，查看未来七天被时间块和会议占用的区间。重叠时段只扣一次，点击空档即可安排工作。

![七天空闲分析](docs/images/calendar-capacity.webp)

**工作时间与午休**　可设置每天的起止时间、午休和默认任务时长，也能只在工作日排程并遵循节假日与调休。

![工作时间与午休](docs/images/calendar-hours.webp)

**独立或关联时间块**　手动保留一段时间，或绑定同日待办。独立时间块默认提前 1 小时和 10 分钟提醒。单独删除时间块会保留待办。

![独立或关联时间块](docs/images/calendar-block.webp)

**重叠检测**　试装还没结束时安排配色讨论，表单会指出重叠时段。可改选空档，或明确确认后保留重叠。

![重叠检测](docs/images/calendar-conflict.webp)

</details>

<details>
<summary>AI 排程、本地排程与撤销 · 4 张图</summary>

**挑选排程范围**　在 1 至 14 天内选择最多 30 条待办。用 AI 时可写明「尽量把文案安排在午后」，也可点「仅本地排程」。

![挑选排程范围](docs/images/calendar-choose.webp)

**AI 建议与部分采纳**　系统会核对可用时间，列出每条建议的时间和理由。去掉不想安排的勾选项，再确认写入。图中使用演示模型。

![AI 建议与部分采纳](docs/images/calendar-preview.webp)

**本地排程**　无需配置模型。按现有计划、时长和可用时间计算，单列没能排下的事项与原因。本地规则不会解读文字偏好。

![本地排程](docs/images/calendar-local.webp)

**写入与撤销**　确认后，时间块出现在日历里。可从上方提示条一次撤销刚才写入的排程。

![写入与撤销](docs/images/calendar-applied.webp)

</details>

<details>
<summary>生日、祝福待办与窄屏日历 · 3 张图</summary>

**查看人脉生日**　当日明细里可打开联系人档案。点生日旁的礼物图标，准备一条祝福待办。

![查看人脉生日](docs/images/calendar-birthday.webp)

**生日祝福草稿**　标题和计划日已填好，确认后才创建。默认沿用联系人的生日提醒，避免再发一组相同的通知。

![生日祝福草稿](docs/images/calendar-wish.webp)

**窄屏日历**　从待办视图栏切到日历，仍可切换日期、查看待排事项和筛选图层。

<a href="docs/images/calendar-mobile.webp"><img src="docs/images/calendar-mobile.webp" width="320" alt="窄屏日历"></a>

</details>

[↑ 返回功能目录](#tour)

<a name="tour-notify"></a>

## 自动提醒与通知通道

把个人提醒留在 Mac，把工作提醒推到指定群组。每个场景可以选择多个账号，单条待办或定时任务可以覆盖默认通道。网页关闭后，提醒仍需要本机服务和相应的通知权限。

| 事项 | 默认提前多久 |
| --- | --- |
| 普通待办 | 24 小时、15 分钟 |
| 每天或每个工作日重复的普通待办 | 15 分钟 |
| 会议、面试、预约类待办与独立时间块 | 1 小时、10 分钟 |
| 关联学习计划的待办 | 30 分钟、5 分钟 |
| 项目、里程碑 | 截止前 3 天、1 天的 09:00 |
| 生日 | 提前 7 天、1 天的 08:00 |

例如周五 15:00 交稿，会在周四 15:00 和周五 14:45 收到提醒。只有日期时，普通待办优先按截止日 18:00 算，没有截止日则按计划日 09:00 算。没有日期和时刻就不安排通知。每条都可关闭自动提醒，手动提醒单独保留。[查看临近开始、改期和去重规则](docs/mac-app.md#自动提醒)。

**核对即将触发的提醒**　首页显示每条事项的下一次提醒，点「查看全部提醒」核对完整时间线。改期会重算自动提醒，完成、取消或删除后停止投递。

![核对即将触发的提醒](docs/images/home-remind.webp)

<details>
<summary>绑定账号、场景分流、免打扰与投递结果 · 5 张图</summary>

**同一平台绑定多个账号**　给工作群、私人账号或家人加上场景标签，也可以关联联系人。可编辑、单独停用或测试账号。

![同一平台绑定多个账号](docs/images/notify-accounts.webp)

**选择通知方式**　支持 macOS、微信推送、企业微信和飞书的机器人与应用、钉钉、SMTP 邮件、Bark、Telegram、Slack、Discord 和自定义 Webhook。外部通道会收到提醒内容。

![选择通知方式](docs/images/notify-add.webp)

**按场景分流**　为待办、生日、专注、学习复习、定时任务分别选通道。可以只静音其中一种，或测试整个场景。

![按场景分流](docs/images/notify-rules.webp)

**免打扰时段**　按北京时间设置安静时段，紧急提醒可以为指定通道单独开启穿透。

![免打扰时段](docs/images/notify-quiet.webp)

**逐条查投递结果**　按已送达、发送失败或免打扰跳过筛选，核对目标账号、时间、耗时和场景。

![逐条查投递结果](docs/images/notify-log.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-writing"></a>

## 笔记 · 写作与阅读

从「更多 → 笔记」开始，Mac 版按 ⌘N 即可落笔。首行可自动命名，正文自动保存。用[读书会示例库](docs/notes-example/)试写一份活动方案，旁边打开场地回信，边读边改。

**文件树、标签页与大纲**　左边切目录，中间写 Markdown，右边点标题跳到章节，或直接勾选清单。固定常用标签后，按 ⌃Tab 在几篇笔记间切换。

![文件树、标签页与大纲](docs/images/notes-editor.webp)

<details>
<summary>分栏、插入、并排写作、模板与日记 · 5 张图</summary>

**原文与预览**　打开「分栏」核对源码与排版。预览支持双链、清单、表格和提示框，⌘E 可切换编辑与预览。

![原文与预览](docs/images/notes-split.webp)

**插入内容**　空行输入 `/`，或点工具栏的加号插入标题、代码、表格等。选中文字可以加链接、改格式或拆为新篇。

![插入内容](docs/images/notes-insert.webp)

**并排读写两篇笔记**　从标签栏选另一篇并排打开，两栏可分别编辑和保存。需要清空视野时切到「专注写作」。

![并排读写两篇笔记](docs/images/notes-pair.webp)

**模板与目录**　选用内置模板，或在「模板」目录保存自己的格式。新建时自动替换标题、日期和时间，私密模板默认保留私密设置。

![模板与目录](docs/images/notes-template.webp)

**当天活动写入日记**　在「今天」或待办日历预览当天完成的事、会议、专注和速记。勾选后点「写入复盘」，日记才保留这些活动与来源。

![当天活动写入日记](docs/images/notes-diary.webp)

</details>

<details>
<summary>窄屏目录与阅读 · 2 张图</summary>

**窄屏目录**　在窄窗口用文件树浏览多级目录，也可切到列表读摘要。锁形标记表示该篇私密。

<a href="docs/images/notes-mobile-tree.webp"><img src="docs/images/notes-mobile-tree.webp" width="320" alt="窄屏目录"></a>

**窄屏阅读**　打开笔记后正文占满单栏。点左上角回目录，右上角随时唤出大纲、双链和 Agent。

<a href="docs/images/notes-mobile.webp"><img src="docs/images/notes-mobile.webp" width="320" alt="窄屏阅读"></a>

</details>

[↑ 返回功能目录](#tour)

<a name="tour-links"></a>

## 笔记 · 双链与行动

读书会筹备清单里有两件事。场地已有待办，主持稿还没有。勾选两行，一条关联、一条新建，就能从笔记继续跟进。

**反向链接与原文**　输入 `[[` 补全标题或别名，用 `[[篇名#章节]]` 跳到小节。侧栏列出本文引用和反向链接，点行号附近的片段回到出处。

![反向链接与原文](docs/images/notes-links.webp)

<details>
<summary>关系图、引用、关联记录、转待办与复习卡 · 5 张图</summary>

**关系图与未链接的提及**　展开「关系图」查看和当前笔记直接相连的篇目。还可以用篇名和别名查找正文里尚未加链接的提及。

![关系图与未链接的提及](docs/images/notes-graph.webp)

**段落链接、动态引用与快照**　要跟随场馆的最新回复，复制动态引用。需要保留当时说法，复制带出处的快照。也可只复制段落链接。

![段落链接、动态引用与快照](docs/images/notes-quote.webp)

**关联工作记录**　输入 `@` 或打开「笔记关联」，把项目、联系人、学习计划、会议、待办或对话连到笔记。关联不会改变阅读权限。

![关联工作记录](docs/images/notes-relations.webp)

**清单批量转待办**　每行可单独选择已有待办或新建，最多一次 50 行。关联后完成与重新打开双向同步，文字可独立编辑，解除关联会保留待办。

![清单批量转待办](docs/images/notes-tasks.webp)

**选段转复习卡**　选中展览的三个讲解步骤，点「选段转复习卡」，补充问题并选择学习计划。卡片保留选段和笔记出处。

![选段转复习卡](docs/images/notes-card.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-collections"></a>

## 笔记 · 查找、整理与集合

把纸鸢展的十个选题放进同一集合。用看板推进制作，用日历排发布日，再把正在制作的文章列表嵌入项目。各个视图共用原笔记和属性。

**制作看板**　按状态或单选属性分列。把选题拖到「制作中」，或用卡片菜单更新状态。

![制作看板](docs/images/notes-board.webp)

<details>
<summary>属性、表格、画廊、日历与嵌入 · 5 张图</summary>

**结构化属性**　从内容选题、提示词实验或阅读研究集合起步，也能自定义文本、日期、状态、单选、多选、链接与对象关联。

![结构化属性](docs/images/notes-attributes.webp)

**属性表格**　按发布日期排序，逐行对照平台、阶段和对应项目。点击单元格编辑属性。

![属性表格](docs/images/notes-table.webp)

**画廊**　浏览各篇摘要，比较选题切入点。阅读摘录和提示词输出也能直接放在卡片上。

![画廊](docs/images/notes-gallery.webp)

**选题日历**　选一个日期属性查看月度排期。这里的发布日期只供编排，需要提醒时另建待办。

![选题日历](docs/images/notes-calendar.webp)

**筛选列表与项目嵌入**　保存「制作中」筛选并选择目标项目。视图配置保存在本机，移除视图会保留笔记。

![筛选列表与项目嵌入](docs/images/notes-collection-list.webp)

</details>

<details>
<summary>快开、筛选、批量整理、合并与回顾 · 5 张图</summary>

**拼音快开**　按 ⌘O 输入 `hdcb`，即可找到「活动筹备」。也支持路径、标题和别名。

![拼音快开](docs/images/notes-quick.webp)

**保存组合筛选**　把最近七天、读书会文件夹和未完成清单组合起来，命名后保存。还可按标签、附件或正文查找。

![保存组合筛选](docs/images/notes-filter.webp)

**多选整理**　按住 ⌘ 或 ⇧ 选择多篇，右键移动、加标签、归档。移动时同步更新目标明确的双链，整理后可撤销。

![多选整理](docs/images/notes-batch.webp)

**合并前预览**　先核对将追加到目标篇末尾的正文。原篇保留版本与跳转链接，原有属性和业务关联也留在原篇。

<a href="docs/images/notes-merge.webp"><img src="docs/images/notes-merge.webp" width="320" alt="合并前预览"></a>

**定期回顾**　限定回顾范围与数量，优先读到期笔记。可选明天、七天后或指定日期再看，回顾队列不占用「今天」。

![定期回顾](docs/images/notes-review.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-vault"></a>

## 笔记 · 权限、迁移与恢复

导入已有资料后，可以只给 Agent 开放几篇。笔记由本机 PostgreSQL 保存，私密设置约束内置笔记工具，无法限制拥有独立文件或数据库权限的程序。详见[笔记手册](docs/notes.md)。

新写的笔记默认允许按篇明确查阅，导入、速记和摘录默认私密。外部 MCP 客户端还需单独授权。

**按篇授权**　按目录或标题筛选后，批量授权或改回私密。导入、速记和摘录新建的笔记默认私密。

![按篇授权](docs/images/notes-access.webp)

<details>
<summary>库权限、导入、附件、版本恢复与导出 · 5 张图</summary>

**笔记库总开关**　单独设置手写新篇和日记的默认权限。关闭全库访问会阻止内置问答和外部 MCP 笔记工具，保留每篇的设置。外部 MCP 还需另行授权。

![笔记库总开关](docs/images/notes-settings.webp)

**导入预检**　选 Markdown 文件、Obsidian 目录或 ZIP，先检查重名与跳过项。导入会复制内容，不持续同步外部目录。

![导入预检](docs/images/notes-import.webp)

**附件与出处**　粘贴图片或拖入文件后，可按名称查附件和引用它的笔记。图片、PDF 和常用音视频可预览，图片和扫描件可在本机识别文字。

![附件与出处](docs/images/notes-assets.webp)

**历史版本与恢复**　每篇最多保留 60 个历史版本，可比较、恢复或另存副本。遇到并发编辑可对照合并，误删可在笔记回收站找回。

![历史版本与恢复](docs/images/notes-history.webp)

**导出与备份**　单篇可下载 Markdown、复制富文本或打印 PDF。全库 ZIP 含在用私密笔记与附件，权限和历史需用完整数据库备份保存。

![导出与备份](docs/images/notes-export.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-learn"></a>

## 学习计划与间隔复习

从「做出一只会飞的沙燕」开始，把学习拆成选料、扎制和试飞。每个阶段都有待办和学习记录，做错的步骤可以变成下次复习的问题。学习页根据进度在本地推荐下一步，可暂停、恢复或完成计划。

**把握学习进度**　查看今天要复习的卡片、专注时长、进行中的计划和近 16 周热力图。按状态或目标找到一个计划。

![把握学习进度](docs/images/learn-overview.webp)

<details>
<summary>模板、阶段、AI 建计划、资料与卡点 · 6 张图</summary>

**从模板开始**　选技能实战、精读、备考或语言模板生成建议阶段，也能从空白计划起步。分别设定起止日期、每周分钟数和学习天数。

![从模板开始](docs/images/learn-template.webp)

**安排阶段与待办**　阶段可重排，关联待办与「今天」「待办」同步，支持重复和提醒。右侧列出建议行动、复习和卡点，计划可以附上本地资料。

![安排阶段与待办](docs/images/learn-roadmap.webp)

**用一段话建学习计划**　告诉助手学习目标、首个阶段和明天的练习。核对提案后可一起批准，自动建立上下级关联。也能用获准的笔记或附件生成复习卡。

![用一段话建学习计划](docs/images/learn-ai.webp)

**把资料进度记成证据**　按页、讲等单位追踪书籍、课程、视频、文章、论文或本地资料。用 +1 或 +5 推进进度，关联推荐人，或把阅读成果同步为学习记录。

![把资料进度记成证据](docs/images/learn-resources.webp)

**把疑问变成错题卡**　为卡点指定请教对象，或把问题带进对话。解决后写下自己的理解，勾选后可同时生成复习卡。

![把疑问变成错题卡](docs/images/learn-blocker.webp)

**完成前核对进度**　还有待办没做完或缺少进度证据时，可先补记、取消操作，也可确认直接完成。

![完成前核对进度](docs/images/learn-guard.webp)

</details>

<details>
<summary>学习证据、心得与计划偏差 · 3 张图</summary>

**补记一次学习**　填写真实学习日期、时长、阶段、待办和练习结果。用费曼复盘模板整理理解、卡点和下次行动，可附链接和文件。

![补记一次学习](docs/images/learn-editor.webp)

**回看练习与心得**　按阶段和记录类型筛选，在同一页对照实际成果与当时的思考，找到下次要验证的问题。

![回看练习与心得](docs/images/learn-entries.webp)

**核对计划偏差**　在证据与心得下方逐阶段查看目标日期、实际完成日期和提前或延后的天数。

![核对计划偏差](docs/images/learn-compare.webp)

</details>

<details>
<summary>复习卡、间隔、提醒与热力图 · 5 张图</summary>

**维护复习卡片**　按知识点、费曼自测或错题本筛选，查看到期时间和掌握程度，单张卡片可暂停、恢复或修改。

![维护复习卡片](docs/images/learn-cards.webp)

**选择复习间隔**　填写正反面和下次复习日，添加附件。选择自适应 SM-2，或自定义艾宾浩斯间隔，默认依次为 1、2、4、7、15、30 天。

![选择复习间隔](docs/images/learn-interval.webp)

**用键盘刷卡**　按空格查看答案，按 1–4 自评。每档都预告下次间隔，右侧显示未来七天的复习量。

![用键盘刷卡](docs/images/learn-review.webp)

**只提醒还没复习的卡片**　选择每日提醒时刻并查看全库算法分布。当天没有到期卡片，或在提醒前已经刷完，就会跳过通知。

![只提醒还没复习的卡片](docs/images/learn-reminders.webp)

**追溯每一天**　热力图汇总学习记录、专注和复习，显示连续天数及近 30 天复习正确率。点选日期即可回看当天明细。

![追溯每一天](docs/images/learn-heatmap.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-focus"></a>

## 深度专注与离线音乐

从今天、待办或学习计划开始一次专注。本机保存计时状态，计时期间锁定 SoulStack 内的其他页面与全局搜索。后台服务运行且通知已授权时，关闭网页也能收到番茄钟提醒。详见[专注音乐与曲库来源](docs/focus-music.md)。

**全屏专注**　倒计时中可暂停、继续、切换音乐或结束并结算。取消需要再次确认，取消的时长不计入学习。

![全屏专注](docs/images/focus-timer.webp)

<details>
<summary>番茄钟与正计时 · 2 张图</summary>

**设置番茄钟**　选择 25/5、45/10 或 50/10 预设，也能调整专注、长短休息和长休周期，绑定学习计划、阶段和待办。

![设置番茄钟](docs/images/focus-launch.webp)

**自由正计时**　不确定要多久的练习可以从零开始计时，按实际投入结算。最近专注可回看此前记录。

![自由正计时](docs/images/focus-stopwatch.webp)

</details>

<details>
<summary>离线曲库、环境声、混音、休息与结算 · 5 张图</summary>

**挑选离线音乐**　90 首器乐、电子与古典钢琴曲可按分类浏览、搜索、试听 25 秒或收藏，支持顺序、随机、单曲循环和收藏连播。

![挑选离线音乐](docs/images/focus-library.webp)

**搭配环境声**　从 40 种本机生成的环境声中选雨声、山野、水岸、室内、旅途或噪音，可单独播放，也能叠加在音乐上。

![搭配环境声](docs/images/focus-ambience.webp)

**调整两路音量**　从 12 套混音中选择一套，分别调节音乐和环境声。本地记住选择和音量，会议录音或语音通话时自动静音。

![调整两路音量](docs/images/focus-mix.webp)

**掌握休息节奏**　一轮结束后进入短休息或长休息，可跳过休息、开始下一轮，也能选择休息时继续播放音乐。

![掌握休息节奏](docs/images/focus-break.webp)

**把一次专注存成学习记录**　保留时长，或补上练习结果、心得和附件写入学习计划。关联待办仍由你决定何时完成。

![把一次专注存成学习记录](docs/images/focus-settle.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-people"></a>

## 人脉、关系图与生日

人脉里可以区分同名联系人，记录工作关系、联系方式和自定义资料。会议说话人、学习资料推荐人和请教对象都能关联到同一份档案。手动管理无需模型，向助手查询时可以点名并指定字段。

**以任意联系人为中心**　按关系类型筛选，点击节点打开档案，点连线名称编辑关系。每页最多六位直接联系人，共同好友之间不会自动建立关系。

![以任意联系人为中心](docs/images/people-graph.webp)

<details>
<summary>联系人、自定义字段与关系管理 · 5 张图</summary>

**检索联系人**　只填姓名就能建档。按姓名、单位、联系方式或补充字段搜索，也可用全局搜索定位。

![检索联系人](docs/images/people-list.webp)

**把档案和关系列在一起**　复制联系方式，核对备注和生日安排，沿关系列表跳到另一个人的档案。移除一条关系仍会保留双方档案。

![把档案和关系列在一起](docs/images/people-profile.webp)

**复用自定义字段**　文本、生日、日期、单选、多选、数字、网址、邮箱和电话共九种类型。可预设选项、改名或停用，删除前会检查是否仍有人使用。

![复用自定义字段](docs/images/people-fields.webp)

**一次添加多条关系**　选好一方和另一方，再勾选其他联系人，保存前可预览会建立哪几条关系。重复或无效时整批取消。

![一次添加多条关系](docs/images/people-batch.webp)

**管理关系名称**　新建、改名、停用或恢复关系类型。改名同步到档案、筛选器和关系图，仍在使用的类型不能删除。

![管理关系名称](docs/images/people-types.webp)

</details>

<details>
<summary>生日列表、农历与提醒 · 3 张图</summary>

**查看下一个生日**　按下次生日排序，查看未来 30 天的寿星、待补录名单和下次提醒。生日也出现在待办日历，可手动创建祝福待办。

![查看下一个生日](docs/images/people-birthdays.webp)

**单独设置农历生日**　生日可用公历或农历，允许省略年份并支持闰月。系统逐年换算，个人可另设提醒、关闭或恢复默认。普通日期字段不触发提醒。

![单独设置农历生日](docs/images/people-personal.webp)

**设置全局生日提醒**　默认提前 7 天和 1 天，在北京时间 08:00 提醒。增删或调整时刻只影响跟随默认设置的生日。

![设置全局生日提醒](docs/images/people-alert.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-extensions"></a>

## 扩展中心与自建工作台

「更多 → 扩展中心」有四个可安装模块，下文分别演示。还可以自己定义一个小型工作台，例如纸鸢展的文创选品表。标为「规划中」的模块尚未提供。

**按需安装**　按行业筛选，查看功能和数据说明。可以固定常用入口，卸载时核对保留或清除哪些数据。

![按需安装](docs/images/extensions-catalog.webp)

<details>
<summary>手动设计与 AI 创建 · 2 张图</summary>

**自己搭一张表**　定义名称、图标、行业和默认视图。字段支持文本、备注、数值、金额、单选、日期、链接、开关、评分和标签。

![自己搭一张表](docs/images/ext-custom.webp)

**让 AI 起草结构**　在对话中描述要记录什么，核对字段、选项、统计方法和安装范围后批准。

![让 AI 起草结构](docs/images/ext-design.webp)

</details>

<details>
<summary>表格、看板、卡片与字段结构 · 4 张图</summary>

**汇总选品数据**　录入文创周边的预计成交额、投放回报和复盘日期，表头显示合计、平均值和状态占比。支持搜索、筛选和导出 CSV。

![汇总选品数据](docs/images/ext-table.webp)

**按状态分组**　以单选字段分栏，同时查看初筛、测款中和主推的商品。

![按状态分组](docs/images/ext-board.webp)

**逐项查看**　切到卡片，同时比较各款产品的字段与复盘时间。

![逐项查看](docs/images/ext-cards.webp)

**调整已有结构**　从工作台打开字段结构，修改选项、单位和统计规则，或回到对话继续完善。

![调整已有结构](docs/images/ext-fields.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-db"></a>

## Data Studio 数据库工作台

在「扩展中心」安装数据库模块后，可只读连接本机 SoulStack 库，也能管理自己的关系型数据库。先查结构和执行计划，再决定是否运行 SQL。

**用 SQL 联查项目和待办**　编辑器支持方言补全、多控制台、运行选区、取消、格式化、历史和保存片段。可以把后续工作转为待办。

![用 SQL 联查项目和待办](docs/images/db-query.webp)

<details>
<summary>连接、结构与数据网格 · 3 张图</summary>

**连接数据源**　支持 PostgreSQL、MySQL / MariaDB、SQL Server 和 SQLite。可标记环境、测试连接和启用只读保护，风险操作需要额外核对。

![连接数据源](docs/images/db-connection.webp)

**看字段与建表定义**　在对象树中搜索表，核对字段类型、约束和 DDL。

![看字段与建表定义](docs/images/db-schema.webp)

**查看表数据**　可筛选、刷新、分页和导出。可写连接支持暂存修改、预览 SQL 再提交。图中是只读连接。

![查看表数据](docs/images/db-grid.webp)

</details>

<details>
<summary>执行计划、ER 图与 AI SQL · 3 张图</summary>

**分析执行计划**　查看扫描、排序与关联节点的成本和行数估计，定位值得优化的环节。

![分析执行计划](docs/images/db-plan.webp)

**浏览实体关系**　从 ER 图追踪表之间的引用，双击表查看结构。

![浏览实体关系](docs/images/db-er.webp)

**AI SQL 副驾驶**　可生成、解释、诊断 SQL 或分析计划。按需发送结构信息并检查输入内容。生成的语句可以插入编辑器，由你决定是否运行。

![AI SQL 副驾驶](docs/images/db-ai.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-stars"></a>

## GitHub Stars 收藏管理

把收藏的仓库整理成可检索的技术书架。用自己的分类、标签和使用状态筛选，最后可以导出 Awesome List 格式的 Markdown。

**分类与中文摘要**　同步后按语言、分类和标签筛选，可批量移动，或让模型建议分类并生成一句话摘要。

![分类与中文摘要](docs/images/stars-catalog.webp)

<details>
<summary>同步设置与仓库详情 · 2 张图</summary>

**导入收藏**　填用户名同步公开 Star，选择同步上限。访问私有仓库需要相应凭据。也可以只添加一个仓库链接。

![导入收藏](docs/images/stars-sync.webp)

**读 README，写使用笔记**　在详情中加载 README，记录评分、个人笔记、标签和使用状态，方便下次选型。

![读 README，写使用笔记](docs/images/stars-detail.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-media"></a>

## 媒体下载与归档

在扩展中检查和安装下载组件。用 yt-dlp 与 FFmpeg 处理影音，用 gallery-dl 整理图文。只处理有权下载的资料，站点支持范围和登录要求见[媒体手册](docs/media-downloads.md)。

**先解析再选择画质**　查看来源提供的分辨率、编码、帧率和音轨，可选格式与画质上限，也能只提取音频。

![先解析再选择画质](docs/images/media-video.webp)

<details>
<summary>片段、字幕、直播、归档与任务队列 · 4 张图</summary>

**截取片段与字幕**　设置起止时间、精确裁剪、字幕语言与格式。可选内嵌字幕、封面、章节与元数据。

![截取片段与字幕](docs/images/media-clip.webp)

**录制直播**　选直播模式开始录制，在队列内结束并保存。实际可用选项取决于媒体来源。

![录制直播](docs/images/media-live.webp)

**批量整理图文**　按作者、日期、尺寸和类型筛选，配置 X 时间线、回复、引用和媒体范围。可按目录命名、增量去重及打包 ZIP 或 CBZ。

![批量整理图文](docs/images/media-archive.webp)

**查看进度和结果**　查看任务文件、日志和保存位置，复用设置、增量同步，支持的来源可从游标继续。

![查看进度和结果](docs/images/media-queue.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-personal"></a>

## 导航、主题与音效

右键顶部导航，或打开「更多 → 自定义导航」。用返回、前进按钮或 ⌘[ 和 ⌘] 在页面间切换。Mac App 支持触控板翻页，滑动时壁纸保持原位。更多手势与快捷键见[桌面指南](docs/mac-app.md)。

**给常用入口改名换图标**　把笔记固定到顶部，改成「灵感本」，选择书签图标。改名只影响这个入口。

![给常用入口改名换图标](docs/images/home-dock-edit.webp)

<details>
<summary>固定入口与紧凑导航 · 2 张图</summary>

**选择与排序**　最多固定 8 个入口，拖动或用箭头排序，按 ⌘1 到 ⌘8 切换。可一键恢复默认，日历在待办中打开。

![选择与排序](docs/images/home-dock.webp)

**紧凑导航**　打开「只显示图标」节省空间，放不下的功能仍可在更多里找到。右上角可切换全屏。

![紧凑导航](docs/images/home-compact.webp)

</details>

<details>
<summary>场景、不同钟面与声音设置 · 4 张图</summary>

**壁纸与玻璃效果**　更换主题，调节背景动效、通透度和磨砂。壁纸支持静止、轻柔和流动三档，遵循系统减少动态效果设置。

![壁纸与玻璃效果](docs/images/home-theme.webp)

**松烟与表盘**　时钟可跟随主题，也可独立固定为琉璃、表盘、书卷或轨道。

![松烟与表盘](docs/images/home-dark.webp)

**暮色与轨道**　深色场景下同样可以确认待办、查看提醒和使用底部输入框。

![暮色与轨道](docs/images/home-orbit.webp)

**按用途控制声音**　分别试听点击、任务、专注、提醒与时钟。时钟可选择整点、秒针或关闭。录音、语音通话时网页音效会暂停。

![按用途控制声音](docs/images/home-sounds.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-mac"></a>

## Mac 菜单栏快录

启动菜单栏助手后，在其他应用中按 ⌥⇧Space 调出快捷录入。浮窗可勾掉今日待办、打开待审批、开始 25 分钟专注，也可跳转主页、日历、笔记或语音。

**极速记待办**　输入标题，选今天、明天或无日期，按回车保存。

![极速记待办](docs/images/quick-todo.webp)

<details>
<summary>对话、私密速记与菜单栏设置 · 3 张图</summary>

**发给 AI 助理**　输入或粘贴一句自然语言，交给助手整理。在待审批入口核对需要确认的操作。

![发给 AI 助理](docs/images/quick-chat.webp)

**私密速记**　把文字直接存入速记目录，也可续写上一条。Mac 版还支持从系统服务或剪贴板摘录到笔记。

![私密速记](docs/images/quick-note.webp)

**安装和管理快捷键**　在「数据与工具」检查助手状态，复制临时启动、登录时启动或卸载命令。可在菜单栏更换快捷键和开关浮窗操作音效。

![安装和管理快捷键](docs/images/tools-quick.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-records"></a>

## 操作记录与回收站

想知道一条提醒为什么改到了晚上，可以从操作记录查到修改前后。能否撤回取决于当前记录状态。删除后可先留在回收站，永久清除前还会显示影响范围。

**核对和撤回**　回执列出操作来源和字段差异。示例把提醒从上午九点改到晚上八点，可在通过检查后撤回。

![核对和撤回](docs/images/data-receipt.webp)

<details>
<summary>历史、恢复与删除确认 · 3 张图</summary>

**操作时间线**　按时间查看手动操作与 AI 执行结果，点记录查看变更，按审批编号查出处。

![操作时间线](docs/images/data-history.webp)

**恢复误删记录**　恢复待办会重新安排仍有效的未来提醒。项目移入回收站时会保留关联待办。

![恢复误删记录](docs/images/data-trash.webp)

**永久删除前确认**　先查看受影响的附件和关联。永久删除不能撤回，原对话、审批与操作回执仍各自保留。

![永久删除前确认](docs/images/data-purge.webp)

</details>

[↑ 返回功能目录](#tour)

<a name="tour-tools"></a>

## 备份、导出与调休

在「更多 → 数据与工具」设置备份、导出日历、管理法定节假日。迁移前请保留完整备份，包含私密笔记或录音的文件要单独妥善保管。

**把数据带走**　可导出 JSON、Markdown、待办 CSV、人脉 CSV 和 ICS 日历。笔记库 ZIP 单独导出，包含私密笔记和库内附件。完整历史与权限请用备份。

![把数据带走](docs/images/tools-export.webp)

<details>
<summary>备份、恢复与调休日历 · 3 张图</summary>

**本地定时备份**　可立即备份，也可按天或周设置时间、保留份数、目录与是否包含会议录音。自动轮换保留手动备份与恢复前快照。

![本地定时备份](docs/images/tools-backups.webp)

**恢复前的检查**　核对归档文件名后再确认。恢复流程会先在独立数据库验证，并保留恢复前快照。恢复后助手回到只读，审批回到全部手动。

![恢复前的检查](docs/images/tools-restore.webp)

**中国法定节假日与调休**　内置日历联动重复待办、日程安排、定时任务和偏好观察。可给个别日期指定放假、补班或恢复普通规则。

![中国法定节假日与调休](docs/images/tools-holidays.webp)

</details>

[↑ 返回功能目录](#tour)

## 快速开始

当前提供面向单人使用的 macOS 源码预览版，界面以简体中文为主，日程与提醒使用北京时间。需要 macOS 14.5 或更新版本、Xcode 命令行工具、Node.js 24（含 npm）、PostgreSQL 17。可使用带有 17 版工具的 [Postgres.app](https://postgresapp.com/)，或通过 Homebrew 安装 `postgresql@17`。不必额外启动全局数据库服务。

```sh
git clone --depth 1 https://github.com/cxliminal/SoulStack.git
cd SoulStack
npm ci
npm run setup
npm start
```

在浏览器打开 [127.0.0.1:4761](http://127.0.0.1:4761)。第一次运行会创建本机数据库并编译 Mac 辅助程序。若 PostgreSQL 安装在其他路径，请将 `SOULSTACK_PG_BIN` 设为 17 版工具目录的绝对路径，再运行 `"$SOULSTACK_PG_BIN/pg_ctl" --version` 核对版本。

打开「更多 → 模型设置」[接入本机 Agent CLI](#connect)，再用[读书会示例](#example)试一次跨篇问答。手动管理待办、笔记和项目无需模型账号。

按 Ctrl+C 停止前台服务。数据库单独运行，确认没有其他实例使用后可执行 `bash scripts/db.sh stop`。希望关掉网页后仍能收到提醒，可在停止前台服务后执行 `npm run service -- install`。详见[更新、备份与卸载](docs/guide.md#运行与维护)。

## 构建 Mac App

使用独立安装的 Node.js 24 和 Postgres.app 17，在已执行 `npm ci` 的仓库中先检查工具目录，再构建并打开应用。

```sh
ls /Applications/Postgres.app/Contents/Versions/17
npm run mac:build
open .local/desktop/SoulStack.app
```

生成的 App 供本机使用，采用临时签名，未做 Apple 公证。已在运行的本地服务会被优先复用。要安装到「应用程序」，请先退出 App 再运行 `npm run mac:install`。详见[桌面指南](docs/mac-app.md)。

日常安装和启动无需运行 `npm run mac:test`。这个命令供开发者验收，会启动使用模拟定位的独立副本 SoulStackQA。同一构建通过签名校验后会复用副本。首次准备、构建更新或缓存被清理时，macOS 可能显示「正在验证 SoulStackQA」。详见[开发者验收](docs/mac-app.md#开发者验收)。

## 数据与权限

- 业务数据默认位于 `~/.local/share/soulstack/`。数据库使用本地 Unix 套接字，网页服务面向单人本机使用。请勿把 4761 端口暴露给局域网或公网。
- 默认不登记个人资料目录。手写笔记默认可被明确查阅，导入笔记和速记默认私密。可在笔记库关闭访问，外部 MCP 还需单独授权。
- 选择在线模型后，问题、相关记录、获准使用的笔记或附件可能发送给模型提供方。原生 CLI、MCP、消息推送和其他外部服务有各自的权限及数据流向。开启自动审批前请先阅读[权限说明](docs/agent-modes.md)。
- 升级前请备份。不要把数据库、密钥、日志、录音或个人截图放进 Issue 或提交记录。

## 参与项目

想复核分包、冷启动和输入响应，可按[工作区性能与回归验证](docs/performance.md)重跑测试。文档也列出了大笔记库、独立歌词舞台和跨浏览器检查的测量方法。

欢迎提交[问题与建议](https://github.com/cxliminal/SoulStack/issues/new/choose)。[贡献指南](CONTRIBUTING.md)提供隔离开发步骤和代码地图，也可以先读[可复现的验收场景](docs/acceptance.md)。社区遵循[行为准则](CODE_OF_CONDUCT.md)。安全问题请走[私密报告](SECURITY.md)。

SoulStack 原创代码采用 [MIT 许可证](LICENSE)。录音、采样、字体、图标等请参阅[第三方声明](THIRD_PARTY_NOTICES.md)。
