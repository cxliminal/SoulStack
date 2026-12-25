"""FFprobe inspection for local video files only."""
import hashlib
import json
import math
from pathlib import Path
import subprocess
from fractions import Fraction

# No playlist, concat, image sequence or network demuxers. Use a canonical
# absolute input path so even a filename beginning with '-' is ordinary data.
INPUT_OPTIONS = ["-protocol_whitelist", "file", "-format_whitelist",
                 "mov,matroska,avi,asf,flv,mpeg,mpegts,mxf,ogg,h264,hevc,dv,rm,rawvideo"]


def _number(value):
    try:
        result = float(Fraction(str(value)))
        return result if math.isfinite(result) and result >= 0 else 0.0
    except (ValueError, OverflowError, ZeroDivisionError):
        return 0.0


def _md5(path):
    digest = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def probe_video(path, *, strict=False):
    path = Path(path).expanduser().resolve(strict=True)
    if not path.is_file():
        raise ValueError("输入必须是本机普通视频文件。")
    args = ["ffprobe", "-v", "error", *INPUT_OPTIONS, "-of", "json",
            "-show_streams", "-show_format", "-show_entries", "chapter=id", str(path)]
    result = subprocess.run(args, capture_output=True, timeout=120)
    if result.returncode or (strict and result.stderr.strip()):
        raise ValueError("FFprobe 无法解析文件。" + result.stderr[-1000:].decode("utf-8", "replace"))
    raw = json.loads(result.stdout)
    streams = raw.get("streams", [])
    container = raw.get("format", {})
    video = next((s for s in streams if s["codec_type"] == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    if not video or not video.get("width") or not video.get("height"):
        raise ValueError("文件没有可用的视频画面。")
    audio = next((s for s in streams if s["codec_type"] == "audio"), {})
    rotation = next((s["rotation"] for s in video.get("side_data_list", [])
                     if "rotation" in s), 0)
    return {
        "path": str(path), "size": path.stat().st_size, "md5": _md5(path),
        "format": container.get("format_name", ""), "codec": video.get("codec_name", ""),
        "codec_tag": video.get("codec_tag_string", ""), "video_index": video["index"],
        "width": video["width"], "height": video["height"], "rotation": rotation,
        "pix_fmt": video.get("pix_fmt", ""),
        "sample_aspect_ratio": _number(str(video.get("sample_aspect_ratio")).replace(":", "/")) or 1.0,
        "fps": _number(video.get("avg_frame_rate")) or _number(video.get("r_frame_rate")),
        "bitrate": int(_number(video.get("bit_rate")) or _number(container.get("bit_rate"))),
        "duration": _number(video.get("duration")) or _number(container.get("duration")),
        "has_audio": bool(audio), "audio_index": audio.get("index"),
        "audio_codec": audio.get("codec_name"), "audio_rate": int(_number(audio.get("sample_rate"))),
        "audio_duration": _number(audio.get("duration")),
        "metadata": container.get("tags", {}),
        "stream_metadata": [s.get("tags", {}) for s in streams],
        "chapters": len(raw.get("chapters", [])),
    }
