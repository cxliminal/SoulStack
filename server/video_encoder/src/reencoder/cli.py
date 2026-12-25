"""Offline single-file and recursive batch entry point."""
import argparse
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
import json
import os
from pathlib import Path
import shlex
import sys
from contextlib import nullcontext

from .config import CODECS, HARDWARE, PRESETS, read_yaml, settings
from .runner import reencode_video

VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".wmv", ".asf",
                    ".mpg", ".mpeg", ".ts", ".mts", ".m2ts", ".flv", ".3gp", ".mxf",
                    ".ogv", ".f4v", ".vob", ".dv", ".rm", ".rmvb", ".h264", ".hevc", ".h265"}


def parser():
    cli = argparse.ArgumentParser(prog="reencoder", description="在本机将视频重编码为 MP4。")
    cli.add_argument("--input", required=True, type=Path, help="源文件或文件夹")
    cli.add_argument("--output", required=True, type=Path, help="新 MP4 文件或输出目录")
    cli.add_argument("--config", type=Path, help="YAML 范围与参数设置")
    cli.add_argument("--json-log", "--json", type=Path, help="保存到一个新的 JSON 文件")
    cli.add_argument("--preset", choices=PRESETS)
    cli.add_argument("--codec", choices=CODECS)
    cli.add_argument("--hwaccel", choices=HARDWARE)
    cli.add_argument("--fps", type=float, help="输出固定帧率，省略则在原帧率附近浮动")
    cli.add_argument("--seed", type=int, help="按源文件绝对路径生成可复现参数")
    cli.add_argument("--workers", type=int, help="并行工作进程数，默认为 1")
    cli.add_argument("--dry-run", action=argparse.BooleanOptionalAction, default=None,
                     help="仅探测并显示命令与参数，不运行 FFmpeg")
    return cli


def _jobs(source, dest):
    """Keep source structure and disambiguate files that share a stem."""
    source = source.expanduser().resolve(strict=True)
    dest = dest.expanduser().absolute()
    if source.is_file() and dest.suffix.lower() == ".mp4" and not dest.is_dir():
        yield source, dest
        return
    dest = dest.resolve()
    if dest.is_file() or dest == source:
        raise ValueError("目录输出请指定其他文件夹。")
    used = set()

    def output(file, relative_dir):
        parent = dest / relative_dir
        if not parent.resolve().is_relative_to(dest):
            raise ValueError(f"输出子目录越界。{parent}")
        path = parent / (file.stem + ".mp4")
        n = 1
        while str(path).casefold() in used or path.is_symlink() or path.exists():
            n += 1
            path = parent / f"{file.stem} ({n}).mp4"
        used.add(str(path).casefold())
        return path

    if source.is_file():
        yield source, output(source, Path())
        return
    if not source.is_dir():
        raise ValueError("只支持普通文件或文件夹。")

    def fail(error):
        raise error

    for base, dirs, names in os.walk(source, onerror=fail):
        folder = Path(base)
        dirs[:] = sorted(d for d in dirs if not d.startswith(".reencoder-")
                         and folder / d != dest and not (folder / d).is_symlink())
        for name in sorted(names):
            file = folder / name
            if file.suffix.lower() in VIDEO_EXTENSIONS and not file.is_symlink() and file.is_file():
                yield file, output(file, folder.relative_to(source))


def _reports(jobs, cfg):
    if cfg["workers"] == 1:
        for src, dst in jobs:
            yield reencode_video(src, dst, cfg)
        return
    # Bound the submission queue independently of the number of files.
    with ProcessPoolExecutor(max_workers=cfg["workers"]) as executor:
        active = set()
        for src, dst in jobs:
            active.add(executor.submit(reencode_video, src, dst, cfg))
            if len(active) >= cfg["workers"] * 2:
                done, active = wait(active, return_when=FIRST_COMPLETED)
                for job in done:
                    yield job.result()
        for job in active:
            yield job.result()


def _print_report(item):
    print(json.dumps(item["input_path"], ensure_ascii=False), "→",
          json.dumps(item["output_path"], ensure_ascii=False))
    print("版本\t编码\t帧率\t字节\tMD5")
    for name, row in (("原始", item["source"]), ("输出", item["output"])):
        if row:
            print(name, row["codec"], round(row["fps"], 3), row["size"], row["md5"], sep="\t")
    print("状态", item["status"], "耗时", item["elapsed"], "秒", "元数据清理",
          {True: "通过", False: "未通过", None: "未验证"}[item["metadata_clean"]])
    print("参数", json.dumps(item["params"], ensure_ascii=False, sort_keys=True))
    if item["error"]:
        print(json.dumps(item["error"], ensure_ascii=False), file=sys.stderr)
    if item["status"] == "dry_run":
        print(shlex.join(item["command"]))  # Display only. Never invoked through a shell.
    print(flush=True)


def _open_log(path):
    if not path:
        return nullcontext(None)
    path = path.expanduser()
    if path.suffix.lower() != ".json":
        raise ValueError("报告文件需要 .json 后缀。")
    path.parent.mkdir(parents=True, exist_ok=True)
    return open(path, "x", encoding="utf-8", opener=lambda p, flags: os.open(p, flags, 0o600))


def main(argv=None):
    cli = parser()
    args = vars(cli.parse_args(argv))
    source, dest = args.pop("input"), args.pop("output")
    log_file = args.pop("json_log")
    try:
        config = read_yaml(args.pop("config"))
        config.update({k: v for k, v in args.items() if v is not None})
        cfg = settings(config)
        total = failures = 0
        with _open_log(log_file) as log:
            if log:
                log.write("[\n")
            try:
                for report in _reports(_jobs(source, dest), cfg):
                    if log:
                        if total:
                            log.write(",\n")
                        json.dump(report, log, ensure_ascii=False, allow_nan=False)
                        log.flush()
                    total += 1
                    failures += report["status"] == "failed"
                    _print_report(report)
            finally:
                if log:
                    log.write("\n]\n")
        if not total:
            raise ValueError("未找到可处理的视频文件。")
        print(f"共 {total} 个文件，成功 {total - failures} 个，失败 {failures} 个。")
        return 1 if failures else 0
    except (ValueError, OSError) as error:
        cli.error(str(error))


if __name__ == "__main__":
    sys.exit(main())
