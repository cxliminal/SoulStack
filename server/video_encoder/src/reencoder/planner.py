"""Compute per-source parameters and FFmpeg arguments without executing FFmpeg."""
import random
import secrets

from .probe import INPUT_OPTIONS


def plan(source, cfg):
    seed = cfg["seed"] if cfg["seed"] is not None else secrets.randbits(53)
    rng = random.Random(f"{seed}\0{source['path']}")
    ranges = cfg["ranges"]

    def integer(key):
        return rng.randint(*ranges[key])

    def sample(key):
        return round(rng.uniform(*ranges[key]), 6)

    codec = cfg["codec"]
    use_hevc = codec == "force_hevc" or (codec == "auto_switch" and source["codec"] == "h264")
    target = "hevc" if use_hevc else "h264"
    hw = cfg["hwaccel"]
    encoder = ("libx265" if use_hevc else "libx264") if hw == "none" else f"{target}_{hw}"
    fps = cfg["fps"]
    if fps is None:
        original = source["fps"] or 30
        low, high = ranges["fps_factor"]
        floor = min(240, max(1, original * low))
        ceiling = min(240, max(1, original * high))
        fps = round(rng.uniform(floor, ceiling), 3)
        if fps == original and low < high:
            fps = round(floor if fps > floor else ceiling, 3)
    crf = integer("crf_" + target)
    p = {
        "preset": cfg["preset"], "codec": codec, "target_codec": target,
        "encoder": encoder, "hwaccel": hw, "seed": seed,
        "fps": fps, "gop": max(1, round(fps * sample("gop_seconds"))),
        "bframes": integer("bframes") if hw == "none" else None,
        "crf": crf if hw == "none" else None,
    }
    if hw == "nvenc":
        p["cq"] = crf
    elif hw == "videotoolbox":
        p["quality"] = max(1, min(100, round((51 - crf) * 100 / 51)))
    if source["has_audio"]:
        p["audio_rate"] = rng.choice([44100, 48000])
        p["audio_kbps"] = integer("audio_kbps")
    if cfg["preset"] == "light_dedup":
        p.update({key: sample(key) for key in ("speed", "brightness", "contrast", "saturation")})
        p["crop"] = {side: sample("crop") for side in ("left", "right", "top", "bottom")}
        p["trim_start"] = sample("trim") if source["duration"] > 5 else 0
        p["trim_end"] = sample("trim") if source["duration"] > 5 else 0
    return p


def _filters(source, p):
    # Automatic rotation takes place before these filters. Preserve the
    # displayed canvas and pixel aspect ratio after rounding to even sizes.
    video = ["sidedata=mode=delete"]
    audio = []
    if p["preset"] == "light_dedup":
        start = p["trim_start"]
        if start or p["trim_end"]:
            end = round(source["duration"] - p["trim_end"], 6)
            video.append(f"trim=start={start}:end={end}")
            audio.append(f"atrim=start={start}:end={end}")
        # Trim both streams on the same timeline. The first timestamp
        # difference is scaled rather than erased by two separate resets.
        speed = p["speed"]
        video += ["settb=AVTB", f"setpts=(PTS-{start}/TB)/{speed}"]
        audio += [f"asetpts=PTS-STARTPTS+(STARTPTS-{start}/TB)/{speed}", f"atempo={speed}"]
        crop = p["crop"]
        width, height = source["width"], source["height"]
        sar = source["sample_aspect_ratio"]
        if abs(source["rotation"]) % 180 == 90:
            sar = 1 / sar
            width, height = height, width
        x, y = int(width * crop["left"]), int(height * crop["top"])
        w = width - x - int(width * crop["right"])
        h = height - y - int(height * crop["bottom"])
        # Scaling alone would change the display aspect to the cropped ratio.
        # Restore the original shape, including anamorphic and rotated footage.
        video += [f"crop={w}:{h}:{x}:{y}:exact=1",
                  f"scale={width // 2 * 2}:{height // 2 * 2}",
                  f"setdar=dar={width*sar/height:.9f}:max=65535",
                  f"eq=brightness={p['brightness']}:contrast={p['contrast']}:saturation={p['saturation']}"]
    else:
        video.append("scale=trunc(iw/2)*2:trunc(ih/2)*2")
    video += [f"fps={p['fps']}:eof_action=pass", "format=yuv420p"]
    return ",".join(video), ",".join(audio)


def command(source, p, output):
    vf, af = _filters(source, p)
    args = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-n",
            "-filter_threads", "2", *INPUT_OPTIONS, "-i", source["path"],
            "-map", f"0:{source['video_index']}"]
    if source["has_audio"]:
        args += ["-map", f"0:{source['audio_index']}"]
    args += ["-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
             "-fflags", "+bitexact", "-flags:v", "+bitexact",
             "-metadata", "encoder=", "-metadata", "creation_time=", "-metadata", "comment=",
             "-metadata:s:v:0", "encoder=", "-disposition:v:0", "default", "-vf", vf, "-pix_fmt", "yuv420p",
             "-c:v", p["encoder"], "-g", str(p["gop"])]
    if p["hwaccel"] == "none":
        args += ["-preset", "medium", "-crf", str(p["crf"]), "-bf", str(p["bframes"]),
                 "-threads:v", "3"]
        if p["target_codec"] == "hevc":
            args += ["-x265-params", "log-level=error:pools=2:frame-threads=2:info=0"]
    elif p["hwaccel"] == "nvenc":
        args += ["-rc:v", "vbr", "-cq:v", str(p["cq"]), "-b:v", "0"]
    else:
        args += ["-q:v", str(p["quality"]), "-allow_sw", "0"]
    if p["target_codec"] == "hevc":
        args += ["-tag:v", "hvc1", "-bsf:v", "filter_units=remove_types=39|40"]
    else:
        args += ["-bsf:v", "filter_units=remove_types=6"]
    if source["has_audio"]:
        if af:
            args += ["-af", af]
        args += ["-c:a", "aac", "-disposition:a:0", "default", "-flags:a", "+bitexact", "-ar", str(p["audio_rate"]),
                 "-b:a", f"{p['audio_kbps']}k", "-metadata:s:a:0", "encoder="]
    else:
        args += ["-an"]
    return args + ["-movflags", "+faststart", "-f", "mp4", str(output)]
