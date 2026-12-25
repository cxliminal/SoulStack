# 专注音乐

打开「深度专注 → 专注音乐」。计时中可以点「…」展开宽松模式小窗，或在严格模式的全屏计时卡中点耳机。番茄钟和自由正计时均可使用。

- **试听与选择**　开始前点曲名可试听 25 秒，关闭曲库会停止试听。选中的声音默认在开始专注后播放。取消「专注时播放」即可保留选择并静音。
- **混音**　音乐与环境声各选一个，分别调音量。想只听一种声音，点另一个声部旁的 ×。也可从 12 套组合开始调整。
- **连播与收藏**　音乐默认在同一分类内顺序连播，也可以同类随机、单曲循环或收藏连播。环境声持续循环。搜索范围包含两类声音，收藏可混合保存。收藏连播只切换音乐。
- **计时与录音**　暂停计时会暂停播放，到点停播。进入休息阶段后是否恢复播放由「休息时继续」决定。会议录音或语音通话期间自动静音。专注音乐独立于界面点击声、通知铃声和系统音量。
- **保存在本机**　音量、选曲、播放方式和收藏保存在当前浏览器或桌面应用的本地存储中。新窗口不会跟随另一个窗口自动播放，刷新后可以在计时卡点播放。切换播放窗口时，同一浏览器、同一站点的其他播放页会让出播放权。

## 曲库和来源

| 类别 | 内容 | 数量 |
| --- | --- | ---: |
| 原创器乐 | 钢琴独奏、室内弦乐、指弹吉他、东方雅乐 | 28 |
| 原创电子音乐 | Lo-fi 节拍、轻爵士、太空氛围、冥想静心、极简电子 | 30 |
| 古典钢琴 | 巴赫《哥德堡变奏曲》BWV 988，按原作顺序收录 | 32 |
| 合成立体声环境 | 纯噪音、雨声、水岸、山野、室内、旅途 | 40 |

古典钢琴采用 Kimiko Ishizaka 演奏的 [The Open Goldberg Variations](https://archive.org/details/The_Open_Goldberg_Variations-11823)。来源为 Free Music Archive 存档，录音按 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) 发布。构建脚本检查专辑、作者、许可、轨号和原文件校验值。对原录音进行响度调整并编码为 AAC。

原创器乐的钢琴声部采用 [Versilian Community Sample Library](https://github.com/sgossner/VCSL) 的 Kawai 三角钢琴延音采样（CC0）。其他乐器使用合成与建模。两组原创乐谱及其渲染器在 `scripts/focus-acoustic` 与 `scripts/focus-electronic`。

## 离线播放与维护

应用自带 `public/focus-audio` 中的成品。90 首音乐约 161 MiB，在本机按需读取，未播放时不预载。40 种环境声由 Web Worker 离线生成，拼接处用等功率交叉淡化，渲染完成后释放 Worker。无需在用户机器上安装 Python 或 FFmpeg。

运行 `node --test tests/focus-ambience.test.mjs tests/focus-library.test.mjs` 检查目录、声谱、队列与计时规则。运行 `npm run test:focus-library` 用 FFmpeg 完整解码检查成品。运行 `npm run browser:focus-audio` 检查真实浏览器播放路径。

仅在重新制作曲库时才需要以下步骤。准备 Python 3、NumPy、SciPy、SoundFile、Node.js、curl 和支持 AAC 的 FFmpeg。编码器默认优先使用本机 SoulStack 的 FFmpeg，也可用环境变量 `FFMPEG` 指定路径。在项目根目录执行下列命令，样本和原盘目录请设在源码目录外。

```sh
cache="$(mktemp -d)"
node scripts/fetch-focus-piano.mjs "$cache/piano"
python3 scripts/focus-acoustic/build.py "$cache/piano"
python3 scripts/focus-electronic/build.py --jobs 2
python3 scripts/build-focus-classics.py "$cache/goldberg"
npm run test:focus-library
```
