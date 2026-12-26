# SoulStack 视频编码

这里是「视频编码」扩展使用的本地处理引擎。可以直接在 SoulStack 里选素材，也可以在本目录运行命令行工具。它将每个视频的第一条非封面视频轨和第一条音轨重新编码为 MP4。没有音轨时只输出画面。原件保持不变，字幕、封面、其他音轨、章节和附件不会复制到新文件。

## 准备环境

需要 Python 3.10 以上、FFmpeg 和 FFprobe。FFmpeg 需提供 libx264、libx265、AAC 及 filter_units。若已安装 SoulStack 的媒体工具，可在 macOS 终端使用现有环境。

```sh
cd server/video_encoder
export PATH="$HOME/.local/share/soulstack/media-tools/bin:$HOME/.local/bin:$PATH"
python3 --version
ffmpeg -version
ffprobe -version
```

不读取 YAML 时只需要 Python 标准库。要使用 `--config`，建议在个人虚拟环境内安装 PyYAML。

```sh
python3 -m venv "$HOME/.venvs/soulstack-reencoder"
source "$HOME/.venvs/soulstack-reencoder/bin/activate"
python3 -m pip install -r requirements.txt
```

## 单条与批量

先探测一条视频，查看全部计划参数和 FFmpeg 参数。试运行会读取视频和计算 MD5，不启动编码，也不创建成品。显式指定 JSON 路径时仍会生成试运行报告。

```sh
python3 reencode.py --input "$HOME/Movies/短片 01.mov" \
  --output "$HOME/Movies/已处理/短片.mp4" --dry-run --seed 42
```

去掉 `--dry-run` 即可执行。也可以递归处理整个目录，一次提交多进程任务。下例保留子目录并为同名 MP4 自动另取名称。

```sh
python3 reencode.py --input "$HOME/Movies/素材" --output "$HOME/Movies/成品" \
  --preset light_dedup --codec auto_switch --workers 2 \
  --config config.example.yaml --json-log "$HOME/Movies/本次编码.json"
```

指定单个输出文件时，文件名必须以 `.mp4` 结尾，已存在的文件不会被替换。目录模式会跳过符号链接和位于输入目录内部的成品目录。输出目录必须与输入目录不同。文件完成后先进行 MP4 校验，再通过同一文件系统内的硬链接发布，防止意外覆盖。推荐使用 APFS 等支持硬链接的磁盘。不要在编码期间移动或修改素材。

## 参数

命令行设置优先于 YAML，未指定的选项采用内置默认值。示例配置的 `ranges` 只需填写想修改的范围，按下限、上限的顺序填写两个数。两值相同时固定该参数。

| 选项 | 用法 |
| --- | --- |
| `--preset clean` | 默认。保持画面内容和播放速度，不主动裁切或调色。重采样帧率、有损编码和将奇数尺寸向下对齐为偶数仍可能造成细微差异。 |
| `--preset light_dedup` | 增加轻微加速、同步调整音频、四边裁切后缩回偶数尺寸，以及轻微调色。仅在已知时长大于 5 秒时处理首尾。 |
| `--codec force_h264` | 默认输出 H.264。 |
| `--codec force_hevc` | 输出 HEVC 并写入 hvc1 标记。 |
| `--codec auto_switch` | H.264 片源转 HEVC，其他片源转 H.264。 |
| `--fps 29.97` | 指定帧率，范围为 1 到 240。省略时在原帧率附近独立采样。 |
| `--seed 42` | 按种子和绝对文件路径复现参数。重复处理同一路径可复现相同的计划。改名或移动文件会得到不同的计划。默认每条视频各自选择种子并记录到报告。 |
| `--workers 2` | CLI 使用两个工作进程，默认一个。 |
| `--hwaccel none` | 默认 CPU 编码，使用 CRF、GOP 和 B 帧参数。 |
| `--hwaccel videotoolbox` | Apple 硬件编码，CRF 折算为质量值。 |
| `--hwaccel nvenc` | NVIDIA 硬件编码，采用 VBR 和 CQ。 |
| `--json-log 文件.json` | 为本次任务创建新的 JSON 数组报告。同名报告会被保留并提示改名。 |

硬件模式只对编码环节加速，滤镜在 CPU 上处理，B 帧交由设备决定。选择的设备不可用时会提示失败，可改用 CPU。硬件与软件使用的质量刻度不同。每个文件单独报告状态，单条失败不阻断其他文件。退出码 0 表示全部成功或成功生成了试运行计划，1 表示存在编码失败，2 表示命令、配置或路径错误。

## Python 入口

将本目录下的 `src` 加入 Python 导入路径，可直接调用 `reencode_video`。输出路径需为尚不存在的 MP4。这个函数不会自动连接下载器或向外部服务发送内容。

```python
from pathlib import Path
from reencoder import reencode_video

source = Path.home() / "Movies" / "短片 01.mov"
target = source.parent / "成品" / "短片.mp4"
result = reencode_video(source, target, {
    "preset": "clean",
    "codec": "force_h264",
    "hwaccel": "none",
    "ranges": {"crf_h264": [19, 21]},
})
if result["status"] == "ok":
    print(result["output"]["md5"])
else:
    print(result["error"])
```

返回值包括 `source`、`output`、`params`、`command`、`metadata_clean`、`elapsed`、`status` 和 `error`。试运行的输出和清理结果为 `None`。真实转码先写入目标目录下的临时文件，报告中的命令展示最终文件名。直接复制 FFmpeg 命令不会执行程序附带的 MP4 字段清理和验证。报告含源路径与原标签，分享前请检查个人信息。

## 验证范围

工具会检查 MP4 快速启动、视频编码和帧率、偶数尺寸、像素格式、音轨、标签和 MD5。原始章节和自定义标签会被移除，包括 FFmpeg 可能重新写入的视频编码器名称。MP4 的新品牌、兼容标志、默认处理器名称和未指定语言等结构字段仍会保留。重新编码不会删除画面中的文字、水印或声音中的隐私信息。

MD5 用于比较文件内容，不能证明原创性。随机参数不保证任意两次输出一定不同，极短视频也可能只有第一帧是关键帧。请仅处理有权使用的素材。本工具不承诺任何第三方平台的审核或发布结果。

## 自动化测试

```sh
python3 -I -B -m unittest discover -s tests -v
```

测试在临时目录实时生成带有音轨、自定义标签和章节的 MP4，以及 641×361、无音轨的 MKV。覆盖两种预设、两种软件编码、FFprobe 复读、全片解码、音画时长、重放参数、输入保护、并行处理和硬件参数映射。安装 PyYAML 后还会验证 YAML 配置的命令行覆盖。
