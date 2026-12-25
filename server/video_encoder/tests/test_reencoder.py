"""Integration tests. Every media file is created in an isolated temp folder."""
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from reencoder import probe_video, reencode_video
from reencoder.config import settings


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-n", *map(str, args)],
                   check=True, timeout=90)


def cli(*args):
    return subprocess.run([sys.executable, "-I", "-B", str(ROOT / "reencode.py"), *map(str, args)],
                          capture_output=True, text=True, check=False, timeout=120)


class ReencoderTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.folder = Path(tmp.name)
        cls.inputs = cls.folder / "输入 [#] $ (样片)"
        cls.inputs.mkdir()
        cls.sound = cls.inputs / "小猫 '真好' & $(false).mp4"
        cls.odd = cls.inputs / "无声音 641×361.mkv"
        meta = cls.folder / "chapters.ffmeta"
        meta.write_text(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2500\n"
                        "title=first_chapter\n", encoding="utf-8")
        ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=6.2",
               "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=6.2",
               "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a", "-map_chapters", "2",
               "-c:v", "libx264", "-g", "30", "-preset", "veryfast", "-threads:v", "2", "-c:a", "aac",
               "-metadata", "title=original_title", "-metadata", "artist=original_artist",
               "-metadata", "comment=original_comment", "-metadata", "creation_time=2020-02-03T04:05:06Z",
               "-metadata:s:v:0", "handler_name=original_handler", "-metadata:s:a:0", "language=fra",
               cls.sound)
        ffmpeg("-f", "lavfi", "-i", "testsrc=size=641x361:rate=24:duration=1.25",
               "-pix_fmt", "yuv444p", "-c:v", "ffv1", "-an", cls.odd)

    def test_fixture_and_both_presets(self):
        source = probe_video(self.sound)
        self.assertTrue(source["has_audio"])
        self.assertEqual(source["chapters"], 1)
        self.assertEqual(source["metadata"]["artist"], "original_artist")
        self.assertEqual(source["metadata"]["title"], "original_title")
        self.assertEqual(source["metadata"]["comment"], "original_comment")
        self.assertEqual(probe_video(self.odd)["width"], 641)
        for preset in ("clean", "light_dedup"):
            for src in (self.sound, self.odd):
                with self.subTest(preset=preset, src=src):
                    before = src.read_bytes()
                    dest = self.folder / f"{preset}-{src.stem}.mp4"
                    r = reencode_video(src, dest, {"preset": preset, "codec": "auto_switch", "seed": 617})
                    self.assertEqual(r["status"], "ok", r)
                    self.assertEqual(src.read_bytes(), before)
                    self.assertTrue(r["metadata_clean"])
                    self.assertNotIn("copy", r["command"])
                    self.assertNotEqual(r["source"]["md5"], r["output"]["md5"])
                    self.assertEqual(r["output"]["md5"], hashlib.md5(dest.read_bytes(), usedforsecurity=False).hexdigest())
                    self.assertEqual(r["output"], probe_video(dest, strict=True))
                    ffmpeg("-xerror", "-i", dest, "-f", "null", "-")
                    out = r["output"]
                    self.assertEqual(out["pix_fmt"], "yuv420p")
                    self.assertNotEqual(out["fps"], r["source"]["fps"])
                    self.assertEqual(out["chapters"], 0)
                    self.assertAlmostEqual(out["width"] * out["sample_aspect_ratio"] / out["height"],
                                           r["source"]["width"] / r["source"]["height"], delta=0.001)
                    self.assertEqual(len(out["stream_metadata"]), 2 if src == self.sound else 1)
                    for tags in [out["metadata"], *out["stream_metadata"]]:
                        for key in ("title", "artist", "comment", "creation_time", "encoder"):
                            self.assertNotIn(key, tags)
                        self.assertNotIn("original_handler", tags.values())
                        self.assertNotIn("fra", tags.values())
                    self.assertLess(dest.read_bytes().index(b"moov"), dest.read_bytes().index(b"mdat"))
                    if src == self.sound:
                        self.assertEqual(out["codec"], "hevc")
                        self.assertEqual(out["codec_tag"], "hvc1")
                        self.assertEqual(out["audio_codec"], "aac")
                        self.assertIn(out["audio_rate"], (44100, 48000))
                        self.assertLess(abs(out["audio_duration"] - out["duration"]), 0.12)
                        if preset == "light_dedup":
                            p = r["params"]
                            for field in ("trim_start", "trim_end"):
                                self.assertTrue(0.05 <= p[field] <= 0.25)
                            expected = (6.2 - p["trim_start"] - p["trim_end"]) / p["speed"]
                            self.assertAlmostEqual(out["duration"], expected, delta=0.08)
                            self.assertIn("-af", r["command"])
                        else:
                            self.assertAlmostEqual(out["duration"], 6.2, delta=0.08)
                    else:
                        self.assertEqual(out["codec"], "h264")
                        self.assertEqual((out["width"], out["height"]), (640, 360))
                        self.assertFalse(out["has_audio"])
                        for opt in ("-af", "-c:a", "-ar", "-b:a"):
                            self.assertNotIn(opt, r["command"])
                        self.assertEqual(r["params"].get("trim_start", 0), 0)

    def test_independent_and_reproducible(self):
        for preset in ("clean", "light_dedup"):
            outputs = [reencode_video(self.sound, self.folder / f"random-{preset}-{i}.mp4", {"preset":preset})
                       for i in range(2)]
            for report in outputs:
                self.assertEqual(report["status"], "ok", report["error"])
            self.assertNotEqual(outputs[0]["output"]["md5"], outputs[1]["output"]["md5"])
            replay = reencode_video(self.sound, self.folder / "replay.mp4",
                                     dict(seed=outputs[0]["params"]["seed"], preset=preset, dry_run=True))
            self.assertEqual(replay["params"], outputs[0]["params"])
        cfg = dict(seed=1, preset="light_dedup", dry_run=True)
        other = self.folder / "相同内容.mp4"
        shutil.copyfile(self.sound, other)
        first = reencode_video(self.sound, self.folder / "a.mp4", cfg)
        second = reencode_video(other, self.folder / "b.mp4", cfg)
        self.assertNotEqual(first["params"]["crop"], second["params"]["crop"])

    def test_cli_directory_workers_and_report(self):
        out = self.inputs / "已处理"
        report = self.folder / "日志.json"
        result = cli("--input", self.inputs, "--output", out, "--workers", 2,
                     "--json-log", report, "--fps", 29.97, "--seed", 12)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        entries = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(len(entries), 2)
        for job in entries:
            self.assertEqual(job["status"], "ok")
            self.assertEqual(job["output"]["codec"], "h264")
            self.assertAlmostEqual(job["output"]["fps"], 29.97, delta=0.01)
        preview = cli("--input", self.inputs, "--output", out, "--dry-run")
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertEqual(preview.stdout.count("ffmpeg -hide_banner"), 2)
        self.assertEqual(len(list(out.glob("*.mp4"))), 2)

    @unittest.skipUnless(importlib.util.find_spec("yaml"), "YAML dependency is optional")
    def test_cli_overrides_yaml(self):
        config = self.folder / "设置.yaml"
        config.write_text("preset: light_dedup\nfps: 40\nranges:\n  crf_hevc: [25, 25]\n",
                          encoding="utf-8")
        target = self.folder / "不存在" / "输出.mp4"
        result = cli("--input", self.sound, "--output", target, "--fps", 24, "--dry-run",
                     "--codec", "force_hevc", "--config", config)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("-crf 25", result.stdout)
        self.assertIn("fps=24", result.stdout)
        self.assertIn("atempo=", result.stdout)
        self.assertIn("-tag:v hvc1", result.stdout)
        self.assertFalse(target.parent.exists())

    def test_safety_and_invalid_inputs(self):
        for cfg in (dict(workers=0), dict(fps=float("nan")), dict(fps=True),
                    dict(unknown="bad"), dict(ranges={"crop": [0.2, 0.1]})):
            with self.assertRaises(ValueError):
                settings(cfg)
        before = self.sound.read_bytes()
        for path in (self.sound, self.odd):
            result = reencode_video(path, self.sound)
            self.assertEqual(result["status"], "failed")
        self.assertEqual(self.sound.read_bytes(), before)
        playlist = self.folder / "fake.mp4"
        playlist.write_text(f"ffconcat version 1.0\nfile '{self.odd}'\n", encoding="utf-8")
        result = reencode_video(playlist, self.folder / "forbidden.mp4")
        self.assertEqual(result["status"], "failed")
        self.assertFalse((self.folder / "forbidden.mp4").exists())
        self.assertFalse(list(self.folder.glob(".reencoder-*")))

    def test_hardware_command_plans(self):
        for hw, quality in (("nvenc", "-cq:v"), ("videotoolbox", "-q:v")):
            report = reencode_video(self.odd, self.folder / "hardware.mp4",
                                    {"codec": "force_hevc", "hwaccel": hw, "dry_run": True})
            self.assertEqual(report["status"], "dry_run")
            for token in ("hevc_" + hw, quality, "hvc1"):
                self.assertIn(token, report["command"])
            self.assertNotIn("-crf", report["command"])


if __name__ == "__main__":
    unittest.main()
