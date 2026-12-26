# 素材与依赖来源 · Third-party notices

本仓库的项目许可适用于 SoulStack 的原创内容。第三方作品和依赖各自保留原有许可。该清单描述源码发行版。

| 内容 | 来源、修改与适用许可 |
| --- | --- |
| `public/focus-audio/bach-*.m4a` | 巴赫《哥德堡变奏曲》BWV 988，由 Kimiko Ishizaka 演奏。[Open Goldberg Variations](https://archive.org/details/The_Open_Goldberg_Variations-11823) 录音以 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 提供。32 轨做过响度调整和 AAC 编码，见 `scripts/build-focus-classics.py`。 |
| `public/focus-audio/ac-*.m4a` | 项目器乐曲谱与渲染器在 `scripts/focus-acoustic/`。钢琴采用 [Versilian Community Sample Library](https://github.com/sgossner/VCSL) 提供的 Kawai 延音采样，采样为 CC0。只包含渲染后的音乐。 |
| 原创电子音乐与环境声 | `scripts/focus-electronic/`、`shared/focus-ambience.mjs` 及相关源码。参见[专注音乐](docs/focus-music.md)。 |
| 主题底图与预览 | 早期程序化场景使用 `scripts/generate-open-scenes.mjs` 和着色器。20 款电影场景与 12 款生肖的横竖构图、晨湖俯视鱼图由本项目生成，运行时读取 `public/scenes/atlas/` 原画、深度数据和 `public/scenes/koi-top.png`。生肖使用单视角浮雕网格。预览由工作台实机渲染。 |
| 界面和移动端图标 | `docs/images/` 与 `docs/voice-screens/` 是演示工作区截图。网页和 iOS 图标位于 `public/icons/` 与 `ios/SoulStackMobile/Assets.xcassets/`。 |
| 播放器 | 外观与交互参考 [Folia](https://github.com/chthollyphile/folia-major)。SoulStack 使用独立实现，连接的音源、封面和歌词由各服务提供，平台商标归各自权利人所有。 |
| 界面截图 | `docs/images/` 来自本仓库的网页界面和 Mac 菜单栏助手。使用隔离工作区、虚构记录及模拟服务，包含完整页面和局部操作截图。项目原创部分沿用 MIT 许可，截图中的第三方名称和标识归各自权利人所有。 |
| 字体 | [Bodoni Moda](https://github.com/indestructible-type/Bodoni) 与 [Space Grotesk](https://github.com/floriankarsten/space-grotesk) 由 Fontsource npm 包提供，许可为 SIL OFL 1.1。 |
| 图标 | [Lucide](https://lucide.dev/license) 由 lucide-react 提供，含 ISC 与源自 Feather 的 MIT 条款。 |

## 构建和分发

源码仓库不含 `node_modules`、PostgreSQL、Node.js、模型 CLI 或媒体下载工具的二进制文件。依赖版本和声明见 [package-lock.json](package-lock.json)。运行 `npm ci` 后可查看各依赖的原始许可文件。

构建 Mac App 会复制本机的 Node.js、PostgreSQL 17、动态库及运行依赖。再分发自制安装包前，请核对实际打入的库、[PostgreSQL 许可](https://www.postgresql.org/about/licence/)、[Node.js 许可](https://github.com/nodejs/node/blob/v24.x/LICENSE)、前端依赖、字体和相应版权声明，并自行处理签名与公证。

The project license covers original work. Third-party material retains its own terms. The table identifies the CC0 recordings and samples, original procedural artwork, fonts and icons. Source distributions exclude installed dependencies and runtimes. Check the licenses and notices for all bundled components before distributing a binary build.
