"""One local file per invocation. Failed jobs never publish their output."""
import os
from pathlib import Path
import subprocess
import tempfile
import time

from .config import settings
from .planner import command, plan
from .probe import probe_video
from .verify import finalize_mp4, metadata_clean, verify


def reencode_video(input_path, output_path, config=None):
    """Return a JSON-serializable report. The destination must be a new MP4."""
    started = time.monotonic()
    report = dict(status="failed", input_path=str(input_path), output_path=str(output_path),
                  source=None, output=None, params={}, command=[], metadata_clean=None, error=None)
    try:
        cfg = settings(config)
        src = Path(input_path).expanduser().resolve(strict=True)
        target = Path(output_path).expanduser().absolute()
        target = target.parent.resolve() / target.name
        if target.suffix.lower() != ".mp4":
            raise ValueError("请为输出文件指定 .mp4 后缀。")
        if target.is_symlink() or target.exists():
            raise FileExistsError(f"已保留同名文件，请指定其他名称。{target}")
        source = report["source"] = probe_video(src)
        params = report["params"] = plan(source, cfg)
        report["command"] = command(source, params, target)
        if cfg["dry_run"]:
            report["status"] = "dry_run"
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=".reencoder-", dir=target.parent) as work:
                staging = Path(work) / "encoded.mp4"
                result = subprocess.run(command(source, params, staging), stdin=subprocess.DEVNULL,
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                if result.returncode:
                    detail = result.stderr[-1400:].decode("utf-8", "replace").strip()
                    hint = "请检查设备是否支持该编码器，或选择 CPU。" if cfg["hwaccel"] != "none" else ""
                    raise ValueError(f"FFmpeg 转码失败。{hint} {detail}")
                finalize_mp4(staging)
                output = probe_video(staging, strict=True)
                report["metadata_clean"] = metadata_clean(output)
                verify(source, output, params)
                # Both paths are on the same filesystem. A concurrent creator
                # wins the race without being overwritten by this process.
                os.link(staging, target)
                output["path"] = str(target)
                report.update(status="ok", output=output)
    except Exception as exc:
        report["error"] = str(exc) or type(exc).__name__
    report["elapsed"] = round(time.monotonic() - started, 3)
    return report
