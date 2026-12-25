# 豆包语音通话与录音转写调研

2026-12-23 先核对豆包官方演示、产品说明、Mac 版更新历史及开发者文档，再在 SoulStack 实施。另查看了这台 Mac 上豆包 2.41.16 的功能入口，未在豆包中通话或录音。资料按普通豆包、Mac 客户端、合作设备、飞书及开发者接口区分。后续实测对象为 SoulStack，详见[操作说明和实测限制](../voice-meetings.md)。

## 在 SoulStack 中怎样实现

| 体验 | 实现与边界 |
| --- | --- |
| 说完接话、中途打断 | 本机音频线程做 16 kHz 采集，预览稿决定是否多等一会儿和停播。最终稿才交给 Agent。语音识别、CLI 回答、合成播报分别执行，未接入豆包专有端到端模型。 |
| 翻译、视频、屏幕 | 中外语逐句双向翻译。切换到看图通话可确认单次附图或每轮附一帧。Mac 端使用[系统共享选择器和 ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos)，不向模型推送连续视频。 |
| 发起、提醒、地点 | Mac 菜单、⌥⌘R、工作台待办提醒、可收起的录音条。仅以本机日程触发，地点手填并可检索。 |
| 线上会议 | Mac 端用 [Core Audio 音频捕获](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps)采集系统声音。双路录制优先保留左右声道，核实为双声道后各自识别。 |
| 多人同处一室 | [分段与说话人聚类](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)限于单个音频，不建立跨场声纹库。人数可选，重叠片段提示回听。误分可拆分、合并和人工关联。 |
| 准确性 | SenseVoice 初稿、用户术语、[独立 Paraformer 中文复核](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-paraformer/paraformer-models.html)、带时间戳的原音和校对稿。金额或时间存在两种读法时，保留两种读法，等用户确认。 |
| 会中、会后与资料管理 | 保存优先，字幕和最终转写分开。支持重点、翻译、回顾、章节、问答、纪要、笔记、行动审批、原音下载及文本和字幕导出。原件在本机工作区管理，未连接豆包云盘、飞书账号或手机同步。 |

**产品上需要分开两条流程。** 语音通话让 AI 持续听、适时答，用户可随时接话。录音转写让 AI 安静记录，结束后能从纪要回到原话和原音。普通语音输入也有单独用途，点一次听写不应自动进入通话或保存整场录音。[豆包移动版介绍](https://apps.apple.com/cn/app/id6459478672) · [Seed 全双工通话发布与演示](https://seed.bytedance.com/zh/blog/introducing-seed-full-duplex-speech-llm-attentive-listening-robust-interference-suppression-enabling-more-natural-interaction) · [豆包隐私政策 §1.2、§1.4.3](https://www.doubao.com/legal/privacy)

**日期边界**　调研日打开的[豆包隐私政策](https://www.doubao.com/legal/privacy)标示 2026-12-21 更新、12-28 生效。下文涉及该页的内容按已公示说明记录，调研日尚未生效。已生效的[用户协议 §2.4](https://www.doubao.com/legal/terms)和[资料库使用须知 §1.1](https://www.doubao.com/legal/ai_space)另可核实文件保存和删除行为。

## 语音通话

| 场景 | 官方材料能确认的体验 |
| --- | --- |
| 发起和连续交谈 | 在对话框选择「打电话」进入语音通话。Seed 于 2026-04-09 宣布 Seeduplex 在豆包 App 全量上线。模型播放回复时仍接收语音，根据语音和上下文决定继续听、回答或响应打断。[入口与模型说明](https://seed.bytedance.com/zh/blog/introducing-seed-full-duplex-speech-llm-attentive-listening-robust-interference-suppression-enabling-more-natural-interaction) |
| 何时接话 | 官方举例包括面试中途思考、说到一半自我纠正、快问快答。目标是容许犹豫，完整问题结束后尽快响应。旁人聊天、对门外快递员说话等应尽量不触发回复。[Seed 对话节奏演示](https://seed.bytedance.com/zh/blog/introducing-seed-full-duplex-speech-llm-attentive-listening-robust-interference-suppression-enabling-more-natural-interaction) |
| 插话和等待 | 用户让 AI 等一下、自己要记笔记时，AI 停止说话并保持倾听。官方称相对旧半双工方案，判停延迟约减少 250 ms，打断响应延迟约减少 300 ms。这两个数表示改进幅度，不能拿来作为端到端延迟或静音阈值。[Seed 评测](https://seed.bytedance.com/zh/blog/introducing-seed-full-duplex-speech-llm-attentive-listening-robust-interference-suppression-enabling-more-natural-interaction) |
| 可选能力 | 通话内可选择同声传译，视频及屏幕共享需主动打开。视频通话亦有从「打电话」进入的官方说明。麦克风、相机、屏幕内容应分开处理，普通语音无需预先取得视频输入。[公示隐私政策 §1.2.2、§1.2.6、§1.5.2](https://www.doubao.com/legal/privacy) · [SeedRealtime 视频通话演示](https://seed.bytedance.com/zh/blog/seedrealtime-audio-visual-full-duplex-llm-released-toward-omni-modal-natural-interaction?view_from=homepage_tab) · [权限清单](https://www.doubao.com/legal/permissions) |

静音、字幕、免提、手动停止回答、挂断等控件的具体位置、图标、初始开关，通话结束后的逐句历史与音频保存方式，以上资料未完整展示。SoulStack 可提供显式静音、停止回答、挂断和可读字幕，并独立验证行为。录音转写的存储说明不能推定普通语音通话也保留原音。

## 录音转写

| 阶段 | 官方材料能确认的体验 |
| --- | --- |
| 开始 | 电脑端可从悬浮助手发起会议纪要，可依会议进程提醒，提醒可在 AI 功能提醒设置中关闭。公示说明提醒用户事先取得相关方授权。移动端另可经同意申请定位以区分录音地点。不要把提醒当作已经获得录音授权。[Mac 1.56.7、1.87.8](https://apps.apple.com/cn/app/豆包/id6683305962?mt=12) · [公示隐私政策 §1.2.5、§1.4.3](https://www.doubao.com/legal/privacy) |
| 采集 | 按操作系统权限获取麦克风音频及系统音频并进行文字总结。公开说明没有保证所有设备都能录到其他应用的声音。仅采集麦克风时，应在界面明确可用音源。[公示隐私政策 §1.4.3 b](https://www.doubao.com/legal/privacy) |
| 区分说话人 | 在同一音视频文件内按声音特征匿名分组，分组完成后删除中间特征，分组无跨文件身份含义。不能据此推定有实名识别，也不能推定实时字幕阶段就能稳定区分每位发言人。[公示隐私政策 §1.4.3 b](https://www.doubao.com/legal/privacy) |
| 纪要与回放 | Mac 版从 1.64.13 起记载子章节展示，1.69.11 加入录音播放，1.73.5 加入音频下载，1.83.6 记载弱网可先保存音频，1.87.8 记载手机录音纪要同步云盘。版本记录只证明相应客户端和所述功能。[豆包 Mac 版本历史](https://apps.apple.com/cn/app/豆包/id6683305962?mt=12) |
| 保存和管理 | 公示说明列出录音纪要、原始文字记录、原始音频三类内容。用户协议和资料库说明另确认录音产物自动保存及用户可删除文件。使用豆包账号登录飞书后，可在飞书资料库管理相应产物。[公示隐私政策 §1.4.3 c](https://www.doubao.com/legal/privacy) · [用户协议 §2.4](https://www.doubao.com/legal/terms) · [资料库使用须知 §1.1](https://www.doubao.com/legal/ai_space) |

## 容易混淆的功能

- **豆包手机助手**在 Navi X Ultra 合作设备页面明确介绍飞书妙记接入、转录、实时翻译、区分说话人、自动总结和鱼骨图。尚缺普通豆包移动版普遍提供鱼骨图或思维导图的直接证据。[豆包手机助手设备页](https://o.doubao.com/NaviX-Ultra)
- **飞书妙记**文档列出录音时实时转写、翻译、暂停、继续、结束、移动端缩成浮窗，另可上传音视频。具备对应权限与额度才有实时总结等选项。飞书支持录音中拆分说话人，已授权录入声纹的成员可显示姓名。[生成妙记](https://www.feishu.cn/hc/zh-CN/articles/386045971891-生成妙记) · [飞书 V7.44](https://www.feishu.cn/hc/zh-CN/articles/772105146309-v7.44-妙记录音功能持续优化-实时转写精准流畅-高效办公更进一步)
- **飞书会后操作**包括全文定位、搜索、编辑、按权限导出文字和重新识别说话人，智能纪要包含结论、章节总结与待办。这些可供设计参考。普通豆包移动版的实时总结、重点标记、暂停后恢复规则、导入限制、文字或字幕导出格式均需进一步核验。[查看妙记](https://www.feishu.cn/hc/zh-CN/articles/022111234449-查看妙记) · [飞书智能会议纪要说明](https://www.feishu.cn/content/article/7594772423082396858)

## 可用于实现的公开接口与评测

以下协议可用于验证接入方案，不能代表豆包 App 内部实际采用的协议、参数或模型。

- **实时通话**　火山引擎的端到端语音接口区分用户首字事件 `ASRInfo`、识别内容 `ASRResponse`、说完 `ASREnded`，以及文本、音频分片和合成结束。可据首字事件中断本地播报，用轮次标识丢弃过期回复。文档把 `ClientInterrupt` 限定在按键输入模式，接入时应核实实际模式。[实时语音事件表](https://docs.volcengine.com/docs/doubao-voice/end-to-endreal-time-speech-large-model-api-access-document?lang=en)
- **转写**　双向流式识别可先显示中间文本，再通过二遍识别修正。分句返回值包含 `definite`、毫秒级起止时间等，开启说话人分离可带 `speaker_id`。录音文件、实时流和注册声纹匹配的配置不同。获得真实分组前可标为「未区分」，避免按句交替编造说话人。[流式识别返回字段](https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-automatic-speech-recognition-websocket?lang=zh) · [说话人分离指南](https://docs.volcengine.com/docs/doubao-voice/llm-asr-speaker-separation-best-practice?lang=zh)
- **识别准确度**　移动端商店介绍没有给出固定准确率。Seed 在指定测试集上报告模型的词错率或字错率，数值越低越好。该结果不能外推至具体设备的嘈杂多人会议。验收时用有授权且有人工参考稿的相同音频，对中文记录字错率，对英文记录词错率，另记数字、姓名、重叠发言和说话人归属错误。分别统计实时稿、最终稿，保留测试音源及设置说明。[豆包移动版介绍](https://apps.apple.com/cn/app/id6459478672) · [Seed2.0 音频评测](https://seed.bytedance.com/zh/seed2/)

## SoulStack 建议验收场景

以下按用户能观察到的结果编写，不预设实现框架或供应商。

| 操作或输入 | 检查结果 |
| --- | --- |
| 拒绝授权、重复点击开始、连接中挂断 | 显示可重试的原因，文本聊天仍可用。同一时刻仅一个音频会话，迟到的授权或网络回调不会重新打开麦克风。 |
| 连续问两个相关问题，第二轮只说「那周五呢」 | 不需再次点发送，沿用上下文。短停顿和自我纠正不造成重复提问。区分聆听、思考、播报与静音。 |
| 播报一半说「等一下」并停顿，随后更正日期 | 停止旧声并清除排队音频，保持接收。旧文本、旧音频晚到均不应恢复播报。另测扬声器回声、旁人说话和环境噪声。 |
| 静音、取消静音、挂断、切换为录音转写 | 静音期间不送出麦克风声音。挂断后停止采集、播放和重连，录音转写期间不会自动插入 AI 语音。 |
| 录制两段，间隔暂停，再送入修订字幕和重复结束事件 | 跳过暂停时段。中间稿原位更新，最终稿不重复。时间戳、回放定位及录制时长以实际保留的音频为准。 |
| 双人交替、同一人连续说两段、同时抢话 | 核对每段归属，保留不确定状态及人工纠错路径。另一场会议使用独立的标识。 |
| 网络断开、转写失败、总结失败、重新打开 | 分别显示原音、逐字稿和纪要的保存状态。保住已采集内容，失败步骤可单独重试。无依据时不生成结论、负责人或期限。 |
| 完成后查看、回放、导出、删除 | 章节或文字可定位对应音频，下载文件可播放。核对导出范围、时间、说话人及中文编码，删除后确认各实际存储位置的状态。 |

对时延分别测量说完到首个可听回复、插话到旧声停止、说完到字幕定稿，报告设备、网络、样本数及中位数和第 95 百分位。对仅支持分段听写、串行合成或手动停止的后端，明确说明实际能力，避免将功能演示描述成已验证的全双工体验。
