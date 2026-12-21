"""Use gallery-dl for extraction, pagination, archive IDs, cookies and native yt-dlp handoff."""
import ast
from datetime import date, datetime
import hashlib
import json
import logging
import os
import operator
from pathlib import Path
import re
import shutil
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile

from gallery_dl import config, output, job, exception
from worker import emit

VIDEOS = {"mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv", "ts", "m3u8", "mpd", "flv"}
IMAGES = {"jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "bmp", "tiff", "jxl", "svg"}
COMPARE = {
    ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt, ast.LtE: operator.le,
    ast.Gt: operator.gt, ast.GtE: operator.ge, ast.In: lambda a, b: a in b,
    ast.NotIn: lambda a, b: a not in b, ast.Is: operator.is_, ast.IsNot: operator.is_not,
}


def predicate(expression):
    """Support Python comparisons without evaluating code, attributes, comprehensions or calls."""
    if not expression:
        return lambda d: True
    try:
        tree = ast.parse(expression, mode="eval").body
    except (SyntaxError, ValueError, RecursionError):
        raise ValueError("筛选表达式语法有误，请使用 Python 比较语法。") from None
    nodes = list(ast.walk(tree))
    allowed = (ast.Name, ast.Constant, ast.List, ast.Tuple, ast.Set, ast.Load, ast.Subscript,
               ast.BoolOp, ast.And, ast.Or, ast.UnaryOp, ast.Not, ast.USub, ast.Compare, *COMPARE)
    if len(nodes) > 128 or any(not isinstance(n, allowed) or
                              isinstance(n, ast.Name) and n.id.startswith("_") for n in nodes):
        raise ValueError("筛选只支持字段、比较、in 和 and / or / not，不能运行代码或调用函数。")

    def read(node, data):
        if isinstance(node, ast.Name):
            return data.get(node.id)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Subscript):
            obj, key = read(node.value, data), read(node.slice, data)
            if type(obj) in (list, dict, tuple, str) and not str(key).startswith("_"):
                return obj[key]
            return None
        if isinstance(node, ast.BoolOp):
            return (all if isinstance(node.op, ast.And) else any)(read(n, data) for n in node.values)
        if isinstance(node, ast.UnaryOp):
            val = read(node.operand, data)
            return -val if isinstance(node.op, ast.USub) else not val
        if isinstance(node, ast.Compare):
            left = read(node.left, data)
            for op, comp in zip(node.ops, node.comparators):
                right = read(comp, data)
                if not COMPARE[type(op)](left, right):
                    return False
                left = right
            return True
        return tuple(read(n, data) for n in node.elts)

    def test(data):
        try:
            return bool(read(tree, data))
        except (LookupError, TypeError, ValueError):
            return False
    return test


def safe_field(value, size=78):
    clean = re.sub(r'[\x00-\x1f/\\:*?"<>|]', "_", str(value)).strip(" .")
    return clean.encode()[:size].decode("utf-8", "ignore") or "未知"


def fields(data, url):
    who = data.get("author") or data.get("user") or data.get("uploader") or data.get("artist")
    if isinstance(who, dict):
        who = who.get("name") or who.get("username") or who.get("id")
    when = data.get("date") or data.get("created_at") or data.get("date_published")
    if isinstance(when, date):
        when = when.isoformat()[:10]
    elif not re.match(r"^\d{4}-\d\d-\d\d", str(when)):
        when = ""
    else:
        when = str(when)[:10]
    domain = urlsplit(url).hostname
    item = (data.get("tweet_id") or data.get("id") or data.get("post_id") or data.get("illust_id")
            or data.get("media_id") or data.get("gallery_id") or data.get("shortcode"))
    if not item:
        key = str(data.get("pageurl") or data.get("_url") or url)
        filename = str(data.get("filename") or "")
        digest = hashlib.sha256((key + "\n" + filename).encode()).hexdigest()[:14]
        item = safe_field(filename, 48) + "-" + digest if filename else digest
    return {
        "platform": safe_field(data.get("category") or domain),
        "author": safe_field(who or data.get("username") or data.get("blog_name") or domain),
        "id": safe_field(item), "num": safe_field(data.get("num") or data.get("index") or 1, 12),
        "year": when[:4] or "未知年份", "month": when[5:7] or "00", "date": when or "未知日期",
        "title": safe_field(data.get("title") or data.get("filename") or data.get("content") or item, 104),
    }


def metadata(data, depth=0):
    if depth > 14:
        return None
    if isinstance(data, dict):
        return {str(k): metadata(v, depth + 1) for k, v in data.items()
                if not str(k).startswith("_") and not re.search(
                    r"(?i)(cookie|authorization|password|token|header|signature|^query$)", str(k))}
    if isinstance(data, (list, tuple, set)):
        return [metadata(v, depth + 1) for v in data]
    if isinstance(data, (date, datetime)):
        return data.isoformat()
    if isinstance(data, str) and data.startswith(("http://", "https://")):
        return data.partition("?")[0]
    if type(data) in (int, str, bool, float):
        return data
    return None


def text_record(data):
    sections = []
    for key, label in (("author", "作者"), ("tweet_id", "帖文 ID"), ("date", "发布时间"),
                       ("title", "标题"), ("favorite_count", "点赞"), ("retweet_count", "转发"),
                       ("reply_count", "回复"), ("bookmark_count", "收藏"), ("view_count", "浏览")):
        value = data.get(key)
        if isinstance(value, dict):
            value = value.get("name") or value.get("id")
        if value is not None:
            sections.append(f"{label}  {value}")
    body = data.get("content") or data.get("description") or data.get("text") or data.get("caption")
    if body:
        sections.extend(["", str(body)])
    return "\n".join(sections) + "\n" if sections else json.dumps(data, ensure_ascii=False, indent=2)


def bundle_files(report, directory, files, ext):
    """Only extend a collection we created. An interrupted update leaves the last archive usable."""
    marker = b"SoulStack media-downloads 1"
    for n in range(1, 10001):
        name = "合集" if n == 1 else f"合集 ({n})"
        dest = directory / (name + "." + ext)
        if dest.is_symlink():
            continue
        if not dest.exists():
            previous = None
            break
        if not dest.is_file():
            continue
        try:
            with ZipFile(dest) as old:
                if old.comment != marker:
                    continue
                files = [path for path in files if path.name not in old.NameToInfo]
                if not files:
                    return
                previous = dest.stat()
                break
        except BadZipFile:
            continue
    else:
        raise FileExistsError("同名合集过多，请换一个子目录。")
    with NamedTemporaryFile(prefix=".soulstack-", dir=directory, delete=False) as tmp:
        temp = Path(tmp.name)
    try:
        if previous:
            shutil.copyfile(dest, temp)
        with ZipFile(temp, "a" if previous else "w", allowZip64=True) as bundle:
            bundle.comment = marker
            for path in sorted(files):
                bundle.write(path, path.name)
        if previous:
            current = dest.stat()
            if (dest.is_symlink() or not os.path.samestat(current, previous)
                    or current.st_mtime_ns != previous.st_mtime_ns or current.st_size != previous.st_size):
                raise ValueError("合集已被外部修改，请稍后再试。")
            temp.replace(dest)
        else:
            os.link(temp, dest)
        report.file(dest, "bundle")
    finally:
        temp.unlink(missing_ok=True)


class GalleryLog(logging.Handler):
    def __init__(self, report):
        super().__init__()
        self.report = report

    def emit(self, record):
        msg = record.getMessage()
        if msg.startswith("Cursor: ") or "cursor=" in msg and msg.startswith("Use "):
            found = re.search(r"(?:Cursor: |cursor=)([\w+/=.,:%~-]+)", msg)
            if found:
                emit("cursor", value=found[1][:4096])
        elif record.levelno >= logging.WARNING:
            self.report.log(msg, "error" if record.levelno >= logging.ERROR else "warn")
        elif record.levelno >= logging.INFO and re.search(r"rate.?limit|waiting|sleeping|no results", msg, re.I):
            self.report.log(msg)


def gallery_options(p):
    o = p["options"]
    directory, *rest = o["template"].rsplit("/", 1)
    parts, stem = (directory.split("/"), rest[0]) if rest else ([], directory)
    # Interpolate user templates only after the server has restricted them to known field names.
    extractor = {
        "base-directory": p["directory"], "directory": ["{_dir%d}" % i for i in range(len(parts))],
        "filename": "{_stem}.{extension}", "path-restrict": "windows", "parent-directory": False,
        "retries": o["retries"], "timeout": 25, "sleep-request": o["delay"],
        "skip": "terminate:" + str(o["stopAfter"]) if o["stopAfter"] else True, "parent-skip": True,
        "directlink": {"archive-format": "{_source_key}"},
        "twitter": {
            "size": ["orig", "4096x4096", "large", "medium", "small"],
            "videos": "ytdl" if o["videoEngine"] == "ytdl" else True,
            "text-tweets": o["textPosts"] or o["kind"] == "text", "cards": o["cards"],
            "retweets": o["retweets"], "quoted": o["quoted"],
            "replies": {"all": True, "none": False, "self": "self"}[o["replies"]],
            "ratelimit": "wait" if o["wait"] else "abort",
        },
    }
    if o["archive"]:
        extractor["archive"] = p["archive"] + ".sqlite3"
    if o["cursor"]:
        extractor["cursor"] = o["cursor"]
    if o["browser"]:
        extractor["cookies"] = [o["browser"]]
    if o["proxy"]:
        extractor["proxy"] = o["proxy"]
    # gallery-dl forwards its authenticated session to its in-process yt-dlp downloader.
    raw = {"concurrent_fragment_downloads": o["threads"], "ffmpeg_location": p["ffmpeg"],
           "cachedir": False, "js_runtimes": {"node": {"path": p["node"]}},
           "overwrites": False, "noprogress": True, "quiet": True}
    extractor["ytdl"] = {"raw-options": raw}
    extractor["ytdl-generic"] = {"raw-options": raw}
    downloader = {"part": True, "progress": 1, "ytdl": {"forward-cookies": True, "raw-options": raw}}
    if o["proxy"] or p.get("allowLocal") or o.get("direct"):
        raw["proxy"] = o["proxy"]
        extractor["proxy-env"] = False
    if o["rate"]:
        downloader["rate"] = str(o["rate"]) + "k"
        raw["ratelimit"] = o["rate"] * 1024
    return extractor, downloader, parts, stem.removesuffix(".{ext}")


def run_gallery(p, report):
    o = p["options"]
    test = predicate(o["filter"])
    if p["operation"] == "validate":
        emit("validated")
        return
    extractor, downloader, parts, stem = gallery_options(p)
    config.clear()
    config.setg("extractor", extractor)
    config.setg("downloader", downloader)
    config.setg("cache", {"file": ":memory:"})
    config.setg("output", {"mode": "null"})
    output.initialize_logging(logging.WARNING)
    logging.getLogger().handlers = [GalleryLog(report)]
    logging.getLogger().setLevel(logging.DEBUG)
    processed = 0
    groups = {}
    written = set()

    def matches(data, post=False):
        names = fields(data, o["url"])
        day = names["date"]
        # X's Replies tab can force replies back on even if the extractor option was disabled.
        if data.get("category") == "twitter" and (data.get("reply_id") or data.get("reply_to")):
            if o["replies"] == "none":
                return False
            if o["replies"] == "self" and data.get("reply_to"):
                if names["author"].lower() != str(data["reply_to"]).lstrip("@").lower():
                    return False
        if ((o["after"] or o["before"]) and day == "未知日期" or
                o["after"] and day < o["after"] or o["before"] and day > o["before"]):
            return False
        ext = str(data.get("extension") or data.get("ext") or "").lower()
        if not post:
            is_video = ext in VIDEOS or data.get("type") in ("video", "animated_gif")
            if o["kind"] == "images" and (ext not in IMAGES or is_video):
                return False
            if o["kind"] == "videos" and not is_video:
                return False
        width = data.get("width") or data.get("image_width") or 0
        height = data.get("height") or data.get("image_height") or 0
        try:
            width, height = int(width), int(height)
        except (ValueError, TypeError):
            width = height = 0
        if width < o["minWidth"] or height < o["minHeight"]:
            return False
        return test({**data, "date": day, "extension": ext, "width": width, "height": height})

    def sidecars(directory, data, post=False):
        if not (o["json"] or o["txt"]):
            return False
        dest = report.path(directory)
        base = data["_post"] if post else data["_stem"]
        key = dest / base
        if key in written:
            return False
        written.add(key)
        dest.mkdir(mode=0o700, parents=True, exist_ok=True)
        doc = metadata(data)
        added = False
        for ext, enabled in (("json", o["json"]), ("txt", o["txt"])):
            if not enabled:
                continue
            path = Path(str(key) + "." + ext)
            if path.exists() or path.is_symlink():
                continue
            body = json.dumps(doc, ensure_ascii=False, indent=2) if ext == "json" else text_record(doc)
            with NamedTemporaryFile(mode="w", encoding="utf-8", dir=dest, prefix=".soulstack-") as stream:
                stream.write(body)
                stream.flush()
                os.link(stream.name, path)
            report.file(path, "sidecar")
            added = True
        return added

    def include(path):
        if not o["pack"] or not path:
            return
        path = report.path(path)
        if not path.is_file() or (o["pack"] == "cbz" and path.suffix[1:].lower() not in IMAGES):
            return
        groups.setdefault(path.parent, set()).add(path)

    def count():
        nonlocal processed
        if o["limit"] and processed >= o["limit"]:
            raise exception.TerminateExtraction()
        processed += 1

    class Events(output.NullOutput):
        def success(self, path):
            report.file(path)
            include(path)

        def skip(self, path):
            emit("skip")
            include(path)

        def progress(self, total, current, speed):
            report.progress(dict(status="downloading", total_bytes=total, downloaded_bytes=current, speed=speed))

    class ArchiveJob(job.DownloadJob):
        def __init__(self, url, parent=None):
            super().__init__(url, parent)
            self.out = Events()

        def update_kwdict(self, data):
            super().update_kwdict(data)
            names = fields(data, o["url"])
            if data.get("category") == "directlink":
                data["_source_key"] = names["id"]
            data["_stem"] = safe_field(stem.format_map(names), 195)
            data["_post"] = safe_field(names["id"], 144)
            for i, part in enumerate(parts):
                data[f"_dir{i}"] = safe_field(part.format_map(names), 160)

        def initialize(self, kwdict=None):
            super().initialize(kwdict)
            if o["archive"] and self.archive is None:
                raise OSError("无法打开去重索引，已停止本次归档。")

        def handle_directory(self, data):
            super().handle_directory(data)
            # This is gallery-dl's 'post' event. Text-only tweets have no subsequent URL event.
            if o["kind"] == "text" or (o["textPosts"] and data.get("count") == 0):
                if matches(data, post=True):
                    count()
                    if sidecars(self.pathfmt.realdirectory, data, True):
                        self._skipcnt = 0
                    else:
                        emit("skip")
                        self._skipcnt += 1
                        if o["stopAfter"] and self._skipcnt >= o["stopAfter"]:
                            raise exception.TerminateExtraction()
                else:
                    emit("filtered")

        def handle_url(self, url, data):
            if o["kind"] == "text":
                return
            if not matches(data):
                emit("filtered")
                return
            count()
            sidecars(self.pathfmt.realdirectory, data, "tweet_id" in data)
            if o["videoEngine"] == "ytdl" and url.startswith(("http:", "https:")) and (
                    urlsplit(url).path.lower().endswith((".m3u8", ".mpd"))):
                url = "ytdl:" + url
            super().handle_url(url, data)

    url = o["url"]
    if o["videoEngine"] == "ytdl" and urlsplit(url).path.lower().endswith((".m3u8", ".mpd")):
        url = "ytdl:" + url
    try:
        task = ArchiveJob(url)
    except exception.NoExtractorError:
        raise ValueError("gallery-dl 未识别该链接。影音链接请切换到影音下载。") from None
    try:
        task.run()
    except exception.TerminateExtraction:
        report.log("已达到数量或连续跳过上限。")
    if groups:
        report.log("正在整理 " + o["pack"].upper() + " 合集。")
        for directory, files in groups.items():
            bundle_files(report, directory, files, o["pack"])
    return task.status
