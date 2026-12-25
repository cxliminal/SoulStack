"""Validated settings shared by the Python API and CLI. YAML is optional."""
import math
from pathlib import Path

PRESETS = ("clean", "light_dedup")
CODECS = ("force_h264", "force_hevc", "auto_switch")
HARDWARE = ("none", "videotoolbox", "nvenc")
# Each key has (default lower, default upper, minimum, maximum).
RANGES = {
    "fps_factor": (0.99, 1.017, 0.5, 2.0),
    "gop_seconds": (1.5, 3.0, 0.1, 12.0),
    "bframes": (1, 3, 0, 4),
    "crf_h264": (19, 22, 0, 51),
    "crf_hevc": (23, 26, 0, 51),
    "audio_kbps": (128, 192, 64, 256),
    "speed": (1.02, 1.08, 0.5, 2.0),
    "crop": (0.01, 0.04, 0, 0.2),
    "brightness": (-0.02, 0.02, -0.3, 0.3),
    "contrast": (0.98, 1.03, 0.5, 1.5),
    "saturation": (0.97, 1.05, 0, 2.0),
    "trim": (0.05, 0.25, 0, 1.0),
}
INTEGERS = {"bframes", "crf_h264", "crf_hevc", "audio_kbps"}
DEFAULTS = dict(preset="clean", codec="force_h264", hwaccel="none", workers=1,
                dry_run=False, seed=None, fps=None, ranges={})


def read_yaml(path):
    if not path:
        return {}
    try:
        import yaml
    except ImportError as exc:
        raise ValueError("使用 YAML 配置时请先安装 PyYAML。") from exc
    try:
        value = yaml.safe_load(Path(path).read_text(encoding="utf-8-sig"))
    except yaml.YAMLError as exc:
        raise ValueError(f"YAML 格式错误。{exc}") from exc
    if not isinstance(value, dict):
        raise ValueError("YAML 顶层必须是设置项映射。")
    return value


def _number(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


def settings(config=None):
    if config is None:
        config = {}
    if not isinstance(config, dict) or set(config).difference(DEFAULTS):
        raise ValueError("配置包含未知选项，请对照 config.example.yaml。")
    cfg = {**DEFAULTS, **config}
    for key, allowed in (("preset", PRESETS), ("codec", CODECS), ("hwaccel", HARDWARE)):
        if cfg[key] not in allowed:
            raise ValueError(f"{key} 仅支持 {', '.join(allowed)}")
    if type(cfg["workers"]) is not int or not 1 <= cfg["workers"] <= 64:
        raise ValueError("workers 需要 1 至 64 的整数。")
    if type(cfg["dry_run"]) is not bool:
        raise ValueError("dry_run 需要 true 或 false。")
    if cfg["seed"] is not None and type(cfg["seed"]) is not int:
        raise ValueError("seed 需要整数。")
    if cfg["fps"] is not None and not _number(cfg["fps"], 1, 240):
        raise ValueError("fps 需要 1 至 240 的帧率。")
    overrides = cfg["ranges"]
    if not isinstance(overrides, dict) or set(overrides).difference(RANGES):
        raise ValueError("ranges 必须只包含支持的参数名。")
    ranges = {}
    for name, (start, stop, low, high) in RANGES.items():
        bounds = overrides.get(name, [start, stop])
        if (not isinstance(bounds, (list, tuple)) or len(bounds) != 2
                or not all(_number(v, low, high) for v in bounds)
                or bounds[0] > bounds[1]
                or name in INTEGERS and any(type(v) is not int for v in bounds)):
            raise ValueError(f"请检查 ranges.{name}，按升序填写 {low} 到 {high} 之间的两个数。")
        ranges[name] = list(bounds)
    cfg["ranges"] = ranges
    return cfg
