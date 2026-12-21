"""One isolated process per user request. JSON in, a small stream of typed events out."""
import contextlib
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import socket
import sys
import time
from urllib.parse import urlsplit
from urllib.request import getproxies

# Launched with -I to disable user packages, startup scripts and cwd imports.
sys.path.insert(0, str(Path(__file__).resolve().parent))


def emit(event, **data):
    print(json.dumps(dict(event=event, **data), ensure_ascii=False, allow_nan=False),
          flush=True, file=sys.__stdout__)


def clean(message, limit=320):
    text = re.sub(r"\x1b\[[\d;]*[A-Za-z]", "", str(message))
    text = re.sub(r"(?i)\b(?:https?|socks\d?h?)://\S+", "[链接]", text)
    text = re.sub(r"(?i)\b(?:authorization|cookie|bearer|auth_token|ct0|token|password|signature|cursor)\b\s*[:= ]\s*.+",
                  "[已隐藏]", text)
    return " ".join(text.replace(str(Path.home()), "~").replace("\x00", "").split())[:limit]


def networking(opts):
    # Check resolved addresses too, including subsequent redirects by Python HTTP clients.
    allowed = set()
    proxy = opts["proxy"]
    proxies = [proxy] if proxy else ([] if opts.get("direct") else [
        v for k, v in getproxies().items() if k in ("http", "https", "socks", "all")])
    for value in proxies:
        spec = urlsplit(value)
        if not spec.hostname:
            continue
        port = spec.port or {"http": 80, "https": 443}.get(spec.scheme, 1080)
        allowed |= {addr[:2] for *_, addr in socket.getaddrinfo(spec.hostname, port, type=socket.SOCK_STREAM)}

    def guard(event, args):
        if event != "socket.connect":
            return
        sock, address = args
        if sock.family not in (socket.AF_INET, socket.AF_INET6) or address[:2] in allowed:
            return
        ip = ipaddress.ip_address(address[0])
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if not ip.is_global or ip.is_multicast:
            raise PermissionError("请使用公开站点的媒体链接。")

    sys.addaudithook(guard)


class Reporter:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.last_update = 0
        self.last_log = ""
        self.error = ""

    def path(self, name):
        path = Path(name).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("输出超出下载目录。")
        return path

    def file(self, name, kind="media"):
        path = self.path(name)
        if path.is_file():
            emit("file", path=str(path.relative_to(self.root)), size=path.stat().st_size, kind=kind)

    def progress(self, status):
        if status.get("status") != "downloading" or time.monotonic() - self.last_update < .35:
            return
        self.last_update = time.monotonic()
        total = status.get("total_bytes") or status.get("total_bytes_estimate") or 0
        current = status.get("downloaded_bytes") or 0
        speed = status.get("speed") or 0
        emit("progress", bytes=current, total=total, speed=int(speed) if math.isfinite(speed) else 0)

    def log(self, message, level="info"):
        message = clean(message)
        if level == "error":
            self.error = message
        if message and message != self.last_log:
            emit("log", level=level, text=message)
            self.last_log = message

    def debug(self, message):
        if "has already been recorded in the archive" in message:
            emit("skip")
        elif "has already been downloaded" in message:
            emit("exists")
        elif "is not in date range" in message:
            emit("filtered")
        elif message.startswith(("[Merger]", "[ExtractAudio]", "[Metadata]", "[EmbedSubtitle]",
                                 "[EmbedThumbnail]", "[VideoRemuxer]", "[ModifyChapters]")):
            action = message.partition("]")[0].lstrip("[")
            self.log({
                "Merger": "正在合并音轨与视频", "ExtractAudio": "正在提取音频",
                "Metadata": "正在写入元数据和章节", "EmbedSubtitle": "正在嵌入字幕",
                "EmbedThumbnail": "正在嵌入封面", "VideoRemuxer": "正在检查输出封装格式",
                "ModifyChapters": "正在处理章节与标记片段",
            }[action])

    def warning(self, msg):
        self.log(msg, "warn")


class VideoLogger:
    def __init__(self, report):
        self.debug = report.debug
        self.info = report.debug
        self.warning = report.warning
        self.error = lambda msg: report.log(msg, "error")


def main(payload):
    from media_video import run_video
    from media_gallery import run_gallery

    opts = payload["options"]
    os.umask(0o077)
    if not payload.get("allowLocal"):
        networking(opts)
    reporter = Reporter(payload["root"])
    if opts["mode"] == "gallery":
        return run_gallery(payload, reporter)
    return run_video(payload, reporter, VideoLogger(reporter))


if __name__ == "__main__":
    # Library progress, warnings and third-party prints must never be parsed as API events.
    try:
        with contextlib.redirect_stdout(sys.stderr):
            code = main(json.load(sys.stdin))
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as exc:
        emit("error", text=clean(exc) or type(exc).__name__)
        sys.exit(1)
    sys.exit(code or 0)
