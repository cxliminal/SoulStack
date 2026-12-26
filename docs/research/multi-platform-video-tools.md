# 一次上传、多平台发布短视频工具调研

**核对日期**　2026-12-26（北京时间）。本轮重点复核 SNSClaw、蚁小二和快发的价格、免费额度、稳定性证据、账号授权与 Mac 安装入口。

**目标**　核对市面上支持一次上传、再分发到多个平台的工具，重点关注微信视频号、小红书、快手、抖音和 X/Twitter。

**口径**　“支持”按厂商公开页面或帮助文档点名的平台记录。除非页面明确写出自动提交，否则“定时”只表示工具在指定时间执行任务，不能推断平台审核、验证码或最终提交都能无人值守。下表未做真实账号发布成功率测试。

## 结论先看

**优先试用蚁小二的 Mac 桌面版。** 目标是把同一条短视频分发到微信视频号、小红书、快手、抖音和 X。蚁小二有[明确的免费额度](https://www.yixiaoer.cn/vip)、[点名 X 的官方产品说明](https://xueyuan.yixiaoer.cn/article/46399)和[逐账号排查失败的文档](https://xueyuan.yixiaoer.cn/article/47164)。购买前先核对当前账号能否向这五个平台发视频，以及一次分发实际扣多少额度。只做四个国内平台、使用 Apple 芯片 Mac 时，[快发](https://kuaifa.timexxs.com/)值得一并试用。SNSClaw 暂列观察，原因是官方安装入口和实际付费档尚未核实。

[三款工具的价格与免费额度](#价格与免费阶段) · [稳定性和账号安全](#稳定性和账号安全) · [Mac 安装入口](#mac-支持)

- **在本次核对的国内工具中，同时覆盖四个中国平台**的是[蚁小二](https://xueyuan.yixiaoer.cn/article/46634)、[快发](https://kuaifa.timexxs.com/)和 [SNSClaw](https://snsclaw.com/)。蚁小二官方 FAQ 点名抖音、小红书、快手和视频号，另有[官方产品综述](https://xueyuan.yixiaoer.cn/article/46399)点名 X、TikTok、YouTube、Facebook、Instagram。快发明确覆盖抖音、快手、小红书、视频号，但没有在产品页点名 X。SNSClaw 的官方首页同时点名上述四个中国平台和 X。
- [易媒助手官网](https://yimeizhushou.com/)宣称视频可一键发布到 30+ 平台，并在平台管理清单中点名抖音、快手、视频号、小红书。当前公开页面没有点名 X/Twitter，接入前应在客户端的平台列表核对。
- [Buffer](https://support.buffer.com/en-us/articles/supported-channels-LM3P7Y4zsp)、[Hootsuite](https://help.hootsuite.com/s/article/connect-social)和 [Metricool](https://metricool.com/connect-social-networks-with-metricool/)都支持 X/Twitter、TikTok、YouTube 等国际平台，但各自官方支持列表没有微信视频号、小红书、快手或中国版抖音。这里的 TikTok 不能当成抖音支持。
- **“自动发布”受平台授权与审核约束。** 抖音官方创建视频接口要求申请 `video.create` 权限和用户授权，创建后有审核期，审核期间只有自己可见。小红书官方 `write_notes` 权限仍标为内测，且需要人工审核。快手开放平台要求发起上传、上传文件、发布视频三个步骤，并有请求量上限。[X API](https://docs.x.com/x-api/getting-started/pricing) 对直接调用的开发者按用量计费，普通创建帖子每次 $0.015，带 URL 的创建请求每次 $0.200。

## 工具对比

| 工具 | 视频号 | 小红书 | 快手 | 抖音 | X/Twitter | 自动发布方式与公开限制 | 公开价格（调研日页面） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [**蚁小二**](https://www.yixiaoer.cn/) | 支持 | 支持 | 支持 | 支持 | 支持（产品综述点名） | 官方 FAQ 支持一键批量、定时、断点续发。CLI 可由脚本读取素材、校验字段、创建任务并查询结果，支持云端与本地发布。官方流程还支持素材上传后复用到多个发布任务（[CLI 批量发布说明](https://xueyuan.yixiaoer.cn/article/47164)）。官方 FAQ 同时声明平台列表会动态增删，以后台实际可选渠道为准。 | [官网定价](https://www.yixiaoer.cn/vip)为免费版每日 3 次、5 个账号点数，VIP 每个权益包 ¥69/月、20 个账号点数、10 名成员。 |
| [**易媒助手**](https://yimeizhushou.com/) | 支持 | 支持 | 支持 | 支持 | **未在公开页面点名** | 官网宣称视频可一次导入 30 条，发布到 30+ 平台并自动排队，支持一键、批量和定时发布。公开材料未逐一说明每个平台采用 API、客户端还是浏览器流程，也未公开 X 支持。 | 官网首页公开免费使用和注册赠 7 天中级 VIP，未在当前首页列出价格。官方购买说明只确认免费用户、个人 VIP、团队 VIP 分级，具体权限以 VIP 页面为准。 |
| [**快发（省点时间）**](https://kuaifa.timexxs.com/) | 支持 | 支持 | 支持 | 支持 | **未列出** | [厂商主页](https://www.timexxs.com/)列出一次编辑、多平台并行、立即或定时发布、失败自动重试和多账号分组。提供 Windows 10/11 与 Apple Silicon macOS 客户端，需账号本人登录或授权。 | 月度 ¥49，季度 ¥129，年度 ¥499。新用户可试用 3 天。 |
| [**SNSClaw**](https://snsclaw.com/) | 支持 | 支持 | 支持 | 支持 | 支持 | 官方首页宣称一次创作覆盖国内外 30+ 平台，支持立即或定时发布，任务状态和历史记录可查。厂商称数据保存在本地，标注 Windows/macOS 桌面端。此次未找到有效的官方 Mac 安装包链接。页面只写“免费版有发布额度限制”和“输入激活码”，没有公开付费档具体金额。 | 免费下载，免费版额度受限，付费激活码价格未公开。 |
| [**Buffer**](https://buffer.com/) | 不支持 | 不支持 | 不支持 | 不支持（仅 TikTok） | 支持 | 官方支持列表包含 X/Twitter、TikTok、YouTube Shorts 等。可自动发布或使用通知发布，TikTok 超过 10 分钟、需要音乐或投票时只能走通知发布，需在 TikTok App 完成最后步骤。 | Free 计划最多 3 个频道、每频道 10 条排队内容。Essentials 起价 $6/频道/月，Team 起价 $12/频道/月，年付约 20% 折扣，付费计划有 14 天试用。 |
| [**Hootsuite**](https://www.hootsuite.com/) | 不支持 | 不支持 | 不支持 | 不支持（仅 TikTok） | 支持 | 官方连接列表包含 Facebook、Instagram、LinkedIn、Threads、X、TikTok、YouTube、Pinterest、Bluesky，没有四个中国平台。支持跨账号同时发布和定时。部分 Instagram、TikTok、Facebook 内容使用移动通知流程，需要在原生 App 完成发布，且不能假设 Hootsuite 识别了手机当前登录的账号。 | Essentials $69/用户/月（年付价，最多 5 个账号），Standard $99/用户/月（最多 10 个），Professional $199/用户/月（不限账号），Advanced $399/用户/月。各档有 14 天试用。 |
| [**Metricool**](https://metricool.com/) | 不支持 | 不支持 | 不支持 | 不支持（仅 TikTok） | 支持（付费计划，另加 X add-on） | 官方连接页支持 Facebook、Instagram、Threads、X、Bluesky、LinkedIn、Pinterest、TikTok、YouTube、Twitch 等。可在一个品牌日历中选择多个网络并自动发布。免费版每月最多 20 条排期，X 需要付费 add-on，LinkedIn 不在免费版。 | Free €0/月，1 个品牌、每月 20 条排期。Starter €16/月起，含无限排期；X add-on $10/月/连接账号。Advanced €43/月起（年付价），Custom 方案询价。 |

## 各平台官方接口与限制

### 抖音

- 抖音开放平台的创建视频接口名为 `video.create`，需要申请权限并取得用户授权。创建后会进入审核，审核期间仅自己可见。[抖音创建视频接口](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/create/create-video/)
- 抖音官方还要求，若应用代用户创建视频，除授权外，每次调用都应让用户明确感知操作。未经用户感知的代发可能被回收接口权限并处罚应用或账号。[抖音创建视频接口](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/create/create-video/)
- 这意味着第三方工具即使有“自动发布”按钮，也不能绕过用户授权和平台审核。工具的定时任务通常只是按时提交，不能保证立即公开。

### 快手

- 快手官方创建视频流程是发起上传、上传视频、发布视频三步，需要 `access_token`、`app_id` 和 `upload_token`。视频发布接口还要求标题和封面。[快手发布视频接口](https://open.kuaishou.com/platform/openApi?group=GROUP_OPEN_PLATFORM&menu=20)
- 官方文档列出限制。用户每天调用该接口超过 1,000 次，或应用每天超过 100,000 次，会返回限流或异常状态。[快手发布视频接口](https://open.kuaishou.com/platform/openApi?group=GROUP_OPEN_PLATFORM&menu=20)
- 工具的批量排队仍需处理上传失败、封面要求、审核状态和 access token 失效。

### 小红书

- 小红书开放平台的 `write_notes` 是“发布笔记”权限，但当前状态标为“内测中”，并写明需要人工审核且只对特定场景开放。[小红书授权范围](https://openaccount.xiaohongshu.com/docs/scope)
- 官方分享开放平台还提醒，JS SDK 不再支持自动填充标题、文案和话题，图片与视频媒体本身不受影响。[小红书 JS 分享 SDK](https://agora.xiaohongshu.com/doc/js)
- 因此，工具声称的小红书“自动发布”可能是受限的官方分享能力、客户端辅助或浏览器流程。应在试用时确认是否需要人工确认标题、话题、验证码和最终提交。

### 微信视频号

- 本次核对的 [Hootsuite](https://help.hootsuite.com/s/article/connect-social)、[Buffer](https://support.buffer.com/en-us/articles/supported-channels-LM3P7Y4zsp)、[Metricool](https://metricool.com/connect-social-networks-with-metricool/) 官方连接列表均没有微信视频号。蚁小二、易媒助手、快发和 SNSClaw 的厂商页面则明确点名视频号支持。
- 这些国内工具的公开页面主要描述客户端、云端或本地任务，未同时提供可复核的视频号公开上传 API 文档。采购时应要求厂商说明登录授权方式、是否需要保持本机在线、是否支持草稿、验证码和失败重试，以及是否由用户完成最终提交。

### X/Twitter

- X API 对开发者按用量计费。官方当前价格为读取帖子每条 $0.005，创建帖子每次 $0.015，带 URL 创建帖子每次 $0.200。[X API 定价](https://docs.x.com/x-api/getting-started/pricing)
- X 媒体上传需要先取得 `media_id` 再附加到帖子。视频时长、大小和可发时长仍受账号的 X Premium/验证权益约束，超出会返回 403。[X API 媒体上传](https://docs.x.com/x-api/media/introduction)
- Buffer、Hootsuite、Metricool 都能连接 X 并排期。第三方工具可能已将接口成本纳入订阅，也可能另收连接费。是否单独承担 X API 费用应看服务商合同和实际使用的开发者账号。

## 采购和试用时建议逐项确认

1. **平台清单按内容类型确认。** “支持 30+ 平台”不等于每个平台都能发视频，也不等于支持视频号、小红书、快手、抖音和 X 的同一账号类型。
2. **区分自动提交与移动通知。** 如果需要在平台 App 内补音乐、贴纸、商品或话题，排期到点只会发通知，仍需人工操作。
3. **先用低风险账号测试。** 逐个平台测试授权、上传、封面、标题、话题、定时、失败重试和审核状态，记录是否需要浏览器保持打开或手机在线。
4. **问清账号安全责任。** 要求厂商说明是官方 OAuth、客户端授权、云端托管还是浏览器自动化。不要把“发布成功率”当作平台保证，也不要把“不会影响账号”当作承诺。
5. **核算总价。** 逐项确认是否另收 X 连接费、素材存储费、云发布流量、额外账号点数和团队席位费。

## SNSClaw、蚁小二、快发横向判断

### 价格与免费阶段

以下价格用人民币计。免费下载安装、限时试用和长期免费额度分别列出。每个平台仍可能有独立的审核和频率限制。

| 工具 | 免费阶段 | 付费阶段 | 还需核对 |
| --- | --- | --- | --- |
| [蚁小二](https://www.yixiaoer.cn/vip) | ¥0，5 个账号点数，1 名成员，500 MB 素材库，每日 3 次发布，统计手动刷新 | 官网每个 VIP 权益包 ¥69/月，20 个账号点数，10 名成员，5 GB 素材库，发布次数不限，统计自动刷新。账号更多可叠加 | 同一条视频发到五个账号会扣几次，X 是否支持该账号的视频类型，需看实际账户 |
| [快发](https://kuaifa.timexxs.com/) | 客户端免费下载，试用 3 天。未列长期免费额度及试用期账号、发布上限 | ¥49/月、¥129/季、¥499/年，开通后使用全部功能。年付折合约 ¥41.58/月 | 公开介绍提供图文和视频批量排队、分平台编辑、定时和账号分组，未列 X。未发现按套餐区分的账号上限 |
| [SNSClaw](https://snsclaw.com/) | 官网说明免费版有发布额度限制，需要输入激活码。未公布免费额度、重置周期和具体可用平台 | 未查到官方价目、付费档权益、续费或换机规则 | 产品页介绍批量编辑、立即发布、定时、历史和状态查询，未逐项说明免费档能否使用 |

**蚁小二为什么有几个不同报价。** [官网定价页](https://www.yixiaoer.cn/vip)显示 ¥69/月/权益包。[学院的免费版说明](https://xueyuan.yixiaoer.cn/article/46619)仍写 ¥59/月，并将电脑端发布列作免费能力，手机发布和每月 30 GB 云流量列在 VIP 档。[中国区 App Store](https://apps.apple.com/cn/app/%E8%9A%81%E5%B0%8F%E4%BA%8C/id6737591220?platform=mac)列出 ¥59 与 ¥79 两个月付内购项目。预算按官网桌面权益包计算，付款前在选定渠道核对实际权益、续费价及手机端限制。

### 稳定性和账号安全

没有获得三家在同一批账号、视频和日期上的独立测试数据。下表比较可核对的功能与厂商披露，不能据此排出真实成功率名次。工具接收任务、平台接受上传、审核后公开是三种状态。

| 工具 | 发布稳定性证据 | 账号授权与数据去向 |
| --- | --- | --- |
| 蚁小二 | [官方学院文章](https://xueyuan.yixiaoer.cn/article/46430)称成功率在 98% 以上，未见可复核的样本量、统计周期和最终公开口径。[批量发布说明](https://xueyuan.yixiaoer.cn/article/47164)提供字段预检、结果查询、失败原因和单账号重试 | [隐私政策](https://www.yixiaoer.cn/privacy-policy)涉及账号、设备、网络和服务日志，并说明境内运营收集的个人信息在境内存储。[本机与云发布说明](https://xueyuan.yixiaoer.cn/article/46578)列出两种通道。应分别确认媒体账号登录态的存储位置、留存期限和撤销方式 |
| 快发 | [省点时间产品说明](https://www.timexxs.com/)列出并行任务、定时及失败自动重试。未见按平台的成功率、重试次数、重试前查重规则或服务等级承诺 | [官方操作说明](https://www.timexxs.com/blog/duo-pingtai-fenfa-ruanjian/)要求账号本人按平台规则登录或授权，避免交出密码与验证码。未核实桌面客户端令牌的存储位置与加密方式 |
| SNSClaw | [产品页](https://snsclaw.com/)展示历史与状态查询。[用户协议](https://snsclaw.com/terms)说明服务可能受平台规则变化影响，未承诺持续可用、无错误或结果可靠。未见独立成功率 | [隐私政策](https://snsclaw.com/privacy)称授权信息本地加密，内容不上传到该工具的服务器，并可在应用内取消授权。缺少客户端独立审计结果，仍需保护设备和发布平台账号 |

### Mac 支持

| 工具 | 可核实的官方入口 | 本轮结论 |
| --- | --- | --- |
| 蚁小二桌面版 | [官网下载中心](https://www.yixiaoer.cn/download) | 电脑端分 Intel、Apple 芯片两种。下载入口需要完成页面验证，未找到可公开直取的官方安装包地址。页面未标明两种桌面版各自的最低 macOS 版本 |
| 蚁小二手机版在 Mac 运行 | [App Store 的兼容性与内购](https://apps.apple.com/cn/app/%E8%9A%81%E5%B0%8F%E4%BA%8C/id6737591220?platform=mac) | 页面标明专为 iPhone 设计。Mac 需 macOS 12 或更新版本、Apple M1 或更新芯片。这个条件只适用于商店兼容版，电脑端与手机端的功能、免费发布权限应分开核对 |
| 快发 | [官方产品页](https://kuaifa.timexxs.com/) · [核对当日的官方 Mac 包地址](https://d.timexxs.com/kf-desktop/mac-arm64/%E5%BF%AB%E5%8F%91-2.5.2.pkg) | 仅明确支持 Apple Silicon M 系列。官网当日链接为 2.5.2，查询 HTTP 响应头返回 200。未下载、验签或安装。后续版本以产品页为准 |
| SNSClaw | [官方下载区域](https://snsclaw.com/#download) | 标注 macOS，但本轮检查时下载按钮仍指向站内占位链接，未发现可验证的安装包。最低系统版本、Intel 与 Apple 芯片支持均待确认 |

本轮另按产品中文名、英文名和厂商品牌查询 [Homebrew 官方 Cask 目录](https://formulae.brew.sh/cask/)，没有找到这三款产品对应的条目。本次下载入口检查只涉及公开页面、目录和响应头，没有安装软件或使用真实媒体账号。

### 推荐与试用判断

**先试蚁小二桌面版。** 它在五个平台的公开覆盖、可量化的免费额度和失败定位方面资料最完整。优先核实电脑端能否选择五个平台的视频类型，特别是 X 和视频号。再用授权的测试账号看一次分发扣减的次数、实际发布链接、平台审核状态和失败原因。只有核对过平台端未出现成品，才重试失败的账号，避免整批重发。

**只需要四个国内平台时可试快发。** Apple 芯片 Mac 可用 3 天试用窗口检查常用账号、定时和失败恢复。**SNSClaw 暂缓绑定主账号。** 先取得厂商可验证的安装包、免费发布上限和付费条款，再评估其本地存储方案。

## 主要来源

- [蚁小二 FAQ](https://xueyuan.yixiaoer.cn/article/46634)、[蚁小二 CLI 发布说明](https://xueyuan.yixiaoer.cn/article/46284) 与 [蚁小二产品综述](https://xueyuan.yixiaoer.cn/article/46399)
- [蚁小二 VIP 定价页](https://www.yixiaoer.cn/vip)
- [易媒助手官网产品页](https://yimeizhushou.com/) 与 [易媒助手多平台发布说明](https://yimeizhushou.com/h-nd-434389.html)
- [快发官方产品页](https://kuaifa.timexxs.com/) 与 [省点时间产品页](https://www.timexxs.com/)
- [SNSClaw 官方首页](https://snsclaw.com/) 与 [用户协议](https://snsclaw.com/terms)
- [Buffer 支持频道列表](https://support.buffer.com/en-us/articles/supported-channels-LM3P7Y4zsp)、[TikTok 发布限制](https://support.buffer.com/en-us/articles/using-tiktok-with-buffer-oGEroY9Of2) 与 [定价](https://buffer.com/pricing)
- [Hootsuite 支持账号列表](https://help.hootsuite.com/s/article/connect-social)、[移动通知流程](https://help.hootsuite.com/s/article/mobile-notification-workflow) 与 [定价](https://www.hootsuite.com/plans)
- [Metricool 支持网络](https://metricool.com/connect-social-networks-with-metricool/)、[帮助中心连接说明](https://help.metricool.com/how-to-connect-social-media-and-ad-platforms-with-metricool-qrkvn) 与 [定价](https://metricool.com/pricing/)
- [抖音创建视频接口](https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/create/create-video/)
- [快手发布视频接口](https://open.kuaishou.com/platform/openApi?group=GROUP_OPEN_PLATFORM&menu=20)
- [小红书授权范围](https://openaccount.xiaohongshu.com/docs/scope) 与 [小红书 JS 分享 SDK](https://agora.xiaohongshu.com/doc/js)
- [X API 定价](https://docs.x.com/x-api/getting-started/pricing) 与 [X API 媒体上传](https://docs.x.com/x-api/media/introduction)
