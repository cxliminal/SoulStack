"""yt-dlp integration. Parse its own CLI options so switches keep their upstream semantics."""
import hashlib
from fractions import Fraction
import json
import math
import os
from pathlib import Path
import re
import subprocess

import yt_dlp
from yt_dlp.networking import Request
from worker import clean, emit


def direct_info(ydl, info, ffmpeg):
    """For plain file links, the generic extractor usually only knows the MIME type."""
    formats = info.get("formats") or [info]
    f = formats[0]
    if len(formats) != 1 or not f.get("url") or f.get("height"):
        return
    if f.get("ext") not in ("mp4", "m4v", "m4a", "mov", "webm", "mkv", "mp3", "ogg", "flac", "wav"):
        return
    # Keep the request in yt-dlp's authenticated HTTP client. Never pass remote URLs to FFprobe.
    limit = 512 * 1024
    headers = {**(info.get("http_headers") or {}), "Accept-Encoding": "identity"}
    with ydl.urlopen(Request(f["url"], headers={**headers, "Range": f"bytes=0-{limit-1}"})) as response:
        length = response.headers.get("Content-Range", "").partition("/")[-1]
        if not length and response.status == 200:
            length = response.headers.get("Content-Length")
        size = int(length) if length and length.isdecimal() else 0
        head = response.read(limit)
    if size:
        f["filesize"] = size
    # Non-faststart MP4 stores its track index at the end. Feed just the two metadata boxes
    # to the probe, without fetching the intervening media or creating a large sparse file.
    if head[4:8] == b"ftyp" and b"moov" not in head and size > limit:
        with ydl.urlopen(Request(f["url"], headers={**headers, "Range": f"bytes={size-limit}-"})) as response:
            if response.status == 206:
                tail = response.read(limit)
                pos = tail.rfind(b"moov") - 4
                ftyp_size = int.from_bytes(head[:4], "big")
                if pos >= 0 and 8 <= ftyp_size <= len(head):
                    length = int.from_bytes(tail[pos:pos+4], "big")
                    if 8 <= length <= len(tail) - pos:
                        head = head[:ftyp_size] + tail[pos:pos+length]
    result = subprocess.run([
        str(Path(ffmpeg) / "ffprobe"), "-v", "error", "-protocol_whitelist", "pipe",
        "-max_alloc", "50000000", "-probesize", str(limit), "-analyzeduration", "2000000",
        "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate:"
                         "stream_disposition=attached_pic",
        "-of", "json", "-i", "pipe:0",
    ], input=head, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8, check=True)
    data = json.loads(result.stdout)
    duration = float(data.get("format", {}).get("duration") or 0)
    if duration > 0 and math.isfinite(duration):
        info["duration"] = duration
    for stream in data.get("streams", []):
        if stream.get("codec_type") == "audio":
            f["acodec"] = stream.get("codec_name")
        if stream.get("codec_type") != "video" or stream.get("disposition", {}).get("attached_pic"):
            continue
        f.update(width=stream.get("width"), height=stream.get("height"), vcodec=stream.get("codec_name"))
        for field in ("avg_frame_rate", "r_frame_rate"):
            try:
                rate = Fraction(stream.get(field) or 0)
            except (ValueError, ZeroDivisionError):
                continue
            if 0 < rate < 1000:
                f["fps"] = round(float(rate), 3)
                break


def format_selector(o):
    if o["formatId"]:
        # Matching a specific id via a filter avoids interpreting it as a selector expression.
        selector = "[format_id=" + o["formatId"] + "]"
        return "bv" + selector + "+ba/b" + selector + "/ba" + selector + "/bv" + selector
    if o["type"] == "audio":
        return "ba/b"
    constraints = ""
    if o["height"]:
        constraints += f'[height<=?{o["height"]}]'
    if o["fps"]:
        constraints += f'[fps<=?{o["fps"]}]'
    if o["codec"]:
        patterns = {"h264": "^(avc|h264)", "h265": "^(hev|hvc|hevc|h265)", "av1": "^(av01|av1)", "vp9": "^vp0?9"}
        constraints += "[vcodec~='" + patterns[o["codec"]] + "']"
    if not constraints:
        return "bv*+ba/b/bv/ba"
    return "bv*" + constraints + "+ba/b" + constraints + "/bv" + constraints


def filename(o):
    fields = {
        "platform": "%(extractor_key)s", "author": "%(uploader_id,channel,uploader,creator|未知作者).64B",
        "year": "%(upload_date>%Y|未知年份)s", "month": "%(upload_date>%m|00)s",
        "date": "%(upload_date|未知日期)s", "title": "%(title).110B",
        "num": "%(playlist_index,autonumber)03d", "id": "%(id).64B", "ext": "%(ext)s",
    }
    template = re.sub(r"\{(\w+)\}", lambda m: fields[m[1]], o["template"])
    # Keep alternate encodes and time ranges distinct even when the source id hasn't changed.
    suffix = []
    if o["clipFrom"] or o["clipTo"]:
        suffix.append((o["clipFrom"] or "0") + "-" + (o["clipTo"] or "end") + "s")
    if o["formatId"]:
        suffix.append(o["formatId"])
    elif o["type"] != "audio":
        if o["height"]:
            suffix.append(str(o["height"]) + "p")
        if o["fps"]:
            suffix.append(str(o["fps"]) + "fps")
        if o["codec"]:
            suffix.append(o["codec"])
    if o["sponsors"]:
        suffix.append("cut")
    if o["type"] == "live":
        suffix.append("%(epoch)s")
    if suffix:
        template = template.replace(".%(ext)s", " [" + "-".join(suffix) + "].%(ext)s")
    return template


def workspace(p):
    # Never let a postprocessor treat the user's previous exports as intermediate inputs.
    key = hashlib.sha256((p["archive"] + p["options"]["url"]).encode()).hexdigest()[:24]
    return Path(p["directory"]) / ".soulstack-part" / key


def publish(p, report, name):
    stage = workspace(p).resolve()
    media = report.path(name)
    if not media.is_file() or not media.is_relative_to(stage):
        raise ValueError("没有找到已处理的媒体文件。")
    target = report.path(Path(p["directory"]) / media.parent.relative_to(stage))
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    files = [media] + [path for path in sorted(media.parent.iterdir())
                       if path != media and path.name.startswith(media.stem + ".") and
                       path.is_file() and path.suffix.lower() in {
                           ".json", ".description", ".lrc", ".srt", ".vtt", ".ttml", ".ass", ".srv1", ".srv2",
                           ".srv3", ".jpg", ".jpeg", ".webp", ".png", ".avif", ".jxl", ".smi", ".sbv", ".ssa"}]
    # Atomic no-clobber publication, including when a different task has the same template.
    for n in range(1, 10001):
        base = media.stem if n == 1 else f"{media.stem} ({n})"
        pairs = [(path, target / (base + path.name[len(media.stem):])) for path in files]
        if not any(dest.exists() for _, dest in pairs):
            break
    else:
        raise FileExistsError("同名文件过多，请换一个子目录。")
    for src, dest in reversed(pairs):
        if src.is_symlink():
            raise ValueError("拒绝发布符号链接。")
        os.link(src, dest)
        src.unlink()
        report.file(dest, "media" if src == media else "sidecar")
    parent = media.parent
    while parent.is_relative_to(stage):
        try:
            parent.rmdir()
        except OSError:
            break
        parent = parent.parent


def video_args(p):
    o = p["options"]
    args = [
        "--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-overwrites",
        "--no-post-overwrites", "--no-progress", "--no-colors", "--windows-filenames",
        "--ffmpeg-location", p["ffmpeg"], "--js-runtimes", "node:" + p["node"],
        "--socket-timeout", "25", "--retries", str(o["retries"]), "--fragment-retries", str(o["retries"]),
        "--concurrent-fragments", str(o["threads"]), "--sleep-requests", str(o["delay"]),
        "--yes-playlist" if o["playlist"] else "--no-playlist",
    ]
    if o["proxy"] or p.get("allowLocal") or o.get("direct"):
        args += ["--proxy", o["proxy"]]
    if o["browser"]:
        args += ["--cookies-from-browser", o["browser"]]
    if p["operation"] == "probe":
        return args + ["--skip-download", "--playlist-items", "1", "--ignore-no-formats-error"]
    args += ["-P", str(workspace(p)), "-o", filename(o), "-f", format_selector(o)]
    if o["archive"]:
        args += ["--download-archive", p["archive"] + ".txt"]
    if o["rate"]:
        args += ["--limit-rate", str(o["rate"]) + "K"]
    for key in ("after", "before"):
        if o[key]:
            args += ["--date" + key, o[key].replace("-", "")]
    if o["type"] == "audio":
        args += ["-x", "--audio-format", o["audio"], "--audio-quality", o["audioQuality"]]
    elif o["container"] == "webm":
        # H.264/AAC cannot be remuxed into WebM. Merge to a permissive container first.
        args += ["--merge-output-format", "mkv", "--recode-video", "webm"]
    elif o["container"] != "auto":
        args += ["--merge-output-format", o["container"], "--remux-video", o["container"]]
    if o["type"] == "live" and o["fromStart"]:
        args += ["--live-from-start"]
    if o["clipFrom"] or o["clipTo"]:
        args += ["--download-sections", "*" + (o["clipFrom"] or "0") + "-" + (o["clipTo"] or "inf")]
        if o["precise"]:
            args += ["--force-keyframes-at-cuts"]
    if o["sponsors"]:
        args += ["--sponsorblock-remove", ",".join(o["sponsors"])]
    if o["subs"] != "none":
        args += ["--write-subs", "--sub-langs", o["languages"], "--sub-format", "best"]
        if o["subs"] != "original":
            args += ["--convert-subs", o["subs"]]
        if o["autoSubs"]:
            args += ["--write-auto-subs"]
        if o["embedSubs"]:
            args += ["--embed-subs"]
    for key, flag in [("thumbnail", "--write-thumbnail"), ("embedThumbnail", "--embed-thumbnail"),
                      ("info", "--write-info-json"), ("description", "--write-description"),
                      ("embedMetadata", "--embed-metadata")]:
        if o[key]:
            args.append(flag)
    return args


def describe(info):
    if not info:
        raise ValueError("没有可用的媒体信息。")
    playlist = "entries" in info
    if playlist:
        info = next((v for v in info["entries"] if v), None)
        if not info:
            raise ValueError("列表中没有可解析的媒体。")
    formats = []
    for f in reversed(info.get("formats") or []):
        fid = str(f.get("format_id") or "")
        if f.get("has_drm") or f.get("ext") == "mhtml" or not re.fullmatch(r"[\w.-]{1,100}", fid, re.ASCII):
            continue
        formats.append({key: f.get(key) for key in (
            "format_id", "ext", "width", "height", "fps", "vcodec", "acodec", "tbr",
            "filesize", "filesize_approx", "language", "format_note")})
    emit("probe", title=clean(info.get("title", "")), duration=info.get("duration"),
         live=bool(info.get("is_live")), playlist=playlist, formats=formats[:500],
         subtitles=list(info.get("subtitles") or {})[:300],
         automatic=list(info.get("automatic_captions") or {})[:300])


def run_video(payload, report, logger):
    parsed = yt_dlp.parse_options(video_args(payload))
    options = parsed.ydl_opts
    options.update(logger=logger, progress_hooks=[report.progress], post_hooks=[lambda path: publish(payload, report, path)])
    o = payload["options"]
    url = o["url"]
    needs_info = payload["operation"] == "probe" or o["codec"] or o["height"] or o["fps"]

    class MediaDL(yt_dlp.YoutubeDL):
        def _make_archive_id(self, info_dict):
            key = super()._make_archive_id(info_dict)
            if key and key.startswith("generic "):
                # GenericIE often uses just the last path component ("video.mp4") as its ID.
                source = info_dict.get("webpage_url") or url
                return "generic " + hashlib.sha256((source + "\n" + key).encode()).hexdigest()
            return key

        def process_video_result(self, info_dict, download=True):
            if needs_info and info_dict.get("direct") and not info_dict.get("is_live"):
                try:
                    direct_info(self, info_dict, payload["ffmpeg"])
                except Exception:
                    # Missing Range support or an incomplete header should never hide a playable URL.
                    report.log("未能补全直链画质信息，保留站点提供的格式。", "warn")
            return super().process_video_result(info_dict, download)

    with MediaDL(options) as ydl:
        if payload["operation"] == "probe":
            describe(ydl.extract_info(url, download=False))
            return 0
        return ydl.download([url])
