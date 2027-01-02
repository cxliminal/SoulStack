# 素材与依赖来源 · Third-party notices

本仓库的项目许可适用于 SoulStack 的原创内容。第三方作品和依赖各自保留原有许可。该清单描述源码发行版。

| 内容 | 来源、修改与适用许可 |
| --- | --- |
| `public/focus-audio/bach-*.m4a` | 巴赫《哥德堡变奏曲》BWV 988，由 Kimiko Ishizaka 演奏。[Open Goldberg Variations](https://archive.org/details/The_Open_Goldberg_Variations-11823) 录音以 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 提供。32 轨做过响度调整和 AAC 编码，见 `scripts/build-focus-classics.py`。 |
| `public/focus-audio/ac-*.m4a` | 项目器乐曲谱与渲染器在 `scripts/focus-acoustic/`。钢琴采用 [Versilian Community Sample Library](https://github.com/sgossner/VCSL) 提供的 Kawai 延音采样，采样为 CC0。只包含渲染后的音乐。 |
| 原创电子音乐与环境声 | `scripts/focus-electronic/`、`shared/focus-ambience.mjs` 及相关源码。参见[专注音乐](docs/focus-music.md)。 |
| 主题底图与预览 | 早期程序化场景使用 `scripts/generate-open-scenes.mjs` 和着色器。20 款电影场景与 12 款生肖的横竖构图、晨湖俯视鱼图由本项目生成，运行时读取 `public/scenes/atlas/` 原画、深度数据和 `public/scenes/koi-top.png`。生肖使用单视角浮雕网格。预览由工作台实机渲染。 |
| 界面和移动端图标 | `docs/images/` 与 `docs/voice-screens/` 是演示工作区截图。网页和 iOS 图标位于 `public/icons/` 与 `ios/SoulStackMobile/Assets.xcassets/`。 |
| 播放器 | 歌词舞台使用 [Folia 0.8.6](https://github.com/chthollyphile/folia-major/tree/770fe5c925249bd1ae43b91cf067cfd819c777ed) 的歌词解析器、渲染器、背景和图标，版权归 chthollyphile 和 Folia 贡献者所有。独立舞台与适配代码按 [GNU AGPL v3](scripts/folia-stage/LICENSE) 提供。[修改和构建说明](scripts/folia-stage/README.md) 列出了差异。样式面板提供许可证和对应源码下载。平台商标、音源、封面与歌词归各自权利人所有。 |
| 扫码音源 | 本机服务使用 [QQ Music API](https://github.com/yakult-green-tea/qq-music-api) 3.3.9（基于 [Rain120 的项目](https://github.com/Rain120/qq-music-api)）、[KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi) 1.6.0 和 [ws](https://github.com/websockets/ws)，均为 MIT 许可。各依赖保留原有许可与署名。 |
| 界面截图 | `docs/images/` 来自本仓库的网页界面和 Mac 菜单栏助手。使用隔离工作区、虚构记录及模拟服务，包含完整页面和局部操作截图。项目原创部分沿用 MIT 许可，截图中的第三方名称和标识归各自权利人所有。 |
| 字体 | [Bodoni Moda](https://github.com/indestructible-type/Bodoni) 与 [Space Grotesk](https://github.com/floriankarsten/space-grotesk) 由 Fontsource npm 包提供，许可为 SIL OFL 1.1。 |
| 图标 | [Lucide](https://lucide.dev/license) 由 lucide-react 提供，含 ISC 与源自 Feather 的 MIT 条款。 |

## 本机会议识别与复测

以下模型由用户单独安装。源码仓库中没有这些权重，识别时从本地目录加载。下载和离线导入使用同一套文件校验。

| 组件 | 上游与用途 |
| --- | --- |
| 基础识别与中文复核 | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 运行 SenseVoice、Silero VAD、Paraformer、pyannote 分段和 3D-Speaker 说话人向量模型。具体文件见 [speech-models.mjs](server/speech-models.mjs)。各模型保留其原许可。 |
| 中文会议精听 | [FireRedASR2-AED](https://huggingface.co/FireRedTeam/FireRedASR2-AED) 的 [sherpa-onnx INT8 发布包](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models)，用于普通话精听和长句复核。模型卡标注 Apache-2.0。 |
| 高精度识别 | [Qwen3-ASR 1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B) 的 [MLX 8-bit 版本](https://huggingface.co/mlx-community/Qwen3-ASR-1.7B-8bit)，模型卡标注 Apache-2.0。运行环境和权重版本见 [安装清单](server/speech-precision-manifest.json)。 |
| 环境声复核 | [Zipformer Small Audio Tagging](https://huggingface.co/k2-fsa/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15)，用于区分人声和背景声。模型卡标注 Apache-2.0。 |
| 说话人复核 | [OpenMOSS 团队的 MOSS-Transcribe-Diarize](https://huggingface.co/OpenMOSS-Team/MOSS-Transcribe-Diarize/tree/10304d926740cf5a5cee05a268086e3265197910)，在本机用 MLX 计算说话人时间段。模型卡标注 Apache-2.0。 |

[会议复测](docs/meeting-evaluation.md)使用的公开语料和音频需另备。仓库只提供抽样清单、校验值、测试脚本和统计结果。中文会议选用 [AISHELL-4](https://www.openslr.org/111/) 和 [AliMeeting](https://www.openslr.org/119/)，中英混说选用 [ASCEND](https://huggingface.co/datasets/CAiRE/ASCEND)，三者标注 CC BY-SA 4.0。普通话朗读选用 [AISHELL-1](https://www.openslr.org/33/)，标注 Apache-2.0。环境声抽样来自 Karol J. Piczak 的 [ESC-50](https://github.com/karolpiczak/ESC-50#license)，完整数据集标注 CC BY-NC，逐段来源见该项目的许可文件。

## 构建和分发

源码仓库不含 `node_modules`、PostgreSQL、Node.js、模型 CLI 或媒体下载工具的二进制文件。依赖版本和声明见 [package-lock.json](package-lock.json)。运行 `npm ci` 后可查看各依赖的原始许可文件。

构建 Mac App 会复制本机的 Node.js、PostgreSQL 17、动态库及运行依赖。再分发自制安装包前，请核对实际打入的库、[PostgreSQL 许可](https://www.postgresql.org/about/licence/)、[Node.js 许可](https://github.com/nodejs/node/blob/v24.x/LICENSE)、前端依赖、字体和相应版权声明，并自行处理签名与公证。

The standalone Folia lyric stage includes modified Folia 0.8.6 code by chthollyphile and contributors under GNU AGPL v3. Its style panel links to the license and corresponding source. The release includes the source archive, dependency notices, and separate licenses for fonts, strokes and shader assets. Other third-party material retains its own terms. Check the licenses and notices for all bundled components before distributing a binary build.
