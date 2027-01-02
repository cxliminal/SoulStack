"""Render 96 name probes and 72 quantity probes with local macOS voices."""
import json
import subprocess
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "py"))
import numpy as np

out = Path(sys.argv[2])
ffmpeg = sys.argv[3]

# Fixed before inference. Some control phrases also contain a name on the
# list. Count additions only when that name was absent from the phrase.
TERMS = [
    "Slack",
    "Zoom",
    "Notion",
    "Figma",
    "Safari",
    "Chrome",
    "GitHub",
    "Docker",
    "Python",
    "Java",
    "Linux",
    "Windows",
    "Excel",
    "Word",
    "Google",
    "Apple",
    "Canva",
    "Teams",
    "Swift",
    "Android",
    "Redis",
    "MySQL",
    "Jira",
    "Sketch",
]
PAIRS = [
    ["原型先在 Figma 上改完，再放到 Notion 里。", "初稿先在 Sketch 上改完，再发到邮箱里。"],
    ["先登录 Slack 再打开 Zoom，会议链接发群里。", "我们先打开 Skype 再登录 Dropbox 。"],
    ["今天用 Chrome 和 Safari 都测一下。", "今天用 Firefox 和 Edge 都测一下。"],
    ["我们用 Docker 部署 Python 服务。", "我们用 Node 部署 Ruby 服务。"],
    ["请把 GitHub 上的代码迁到 Linux 服务器。", "先把 GitLab 的数据迁到 Ubuntu 上。"],
    ["公司同时使用 Windows 和 Linux。", "请比较 Mac 和 Unix 的使用习惯。"],
    ["这周要把 Word 和 Excel 的模板都更新。", "这周要把 PDF 和 PPT 的模板都更新。"],
    ["页面上要显示 Google 和 Apple 的标志。", "页面上要显示 Opera 和 Meta 的标志。"],
    ["请对比 Redis 和 MySQL 的查询速度。", "请对比 Oracle 和 Mongo 的查询速度。"],
    ["给 Teams 和 Slack 都发一份公告。", "给 Discord 和 Line 都发一份通知。"],
    ["登录 Jira 后把链接放到 Notion 上。", "打开 Java 插件，检查 JavaScript 的语法。"],
    ["看看这个功能在 Chrome 和 Android 上的表现。", "看看这个功能在 Edge 和 iPhone 上的表现。"],
    ["演示结束后，别忘了退出 Safari 和 Zoom。", "演示结束后，别忘了退出 Opera 和 Webex。"],
    ["周五要讨论 Docker 和 GitHub 的集成。", "周五要讨论 GitLab 和 Bitbucket 的连接。"],
    ["团队正在比较 Canva 和 Figma 的价格。", "团队今天试用 InVision 和 Adobe 两个产品。"],
    ["刚才比较了 Java 和 Python 的运行速度。", "刚才比较了 Kotlin 和 Ruby 的运行速度。"],
]
QUANTITIES = [
    "这次订单共计四百八十件，单价七十三元。",
    "这批订单总共七百二十件，三天内付完。",
    "最后一批货还有六百二十件需要查验。",
    "请确定本月到货八十六件，不含上次的样品。",
    "上午交付六十台机器，每台收两千元。",
    "首批订单交付两百套，价格定在九百元。",
    "这份订单共有四十八辆车，必须按时交付。",
    "今天仓库发出去二百五十斤水果。",
    "这四件样品计入总共四百八十件的订单。",
    "就三件不合格，另外四百八十件已经入库。",
    "运走两件以后，仓库还剩一百二十件。",
    "这三件和那十件都是样品，请别发出去。",
    "先交八台车，其余三十台下周一交付。",
    "有五套样品不出售，剩下十套可以出售。",
    "另外两辆车要保养，今天先借六辆。",
    "买三斤蔬菜再买九斤水果，不能记反了。",
    "首款四千元，终款四万元，交付后再结清。",
    "周三交付两吨，周五不要再发货。",
    "最后一批有十二件，千万不要发成二十件。",
    "会议改到周五下午四点半，不是周四。",
    "签收的是四件，退货的是六件，不能一起算。",
    "三件里抽一件检验，四十件里抽五件。",
    "请发三份样品，再把这两份交给刘经理。",
    "库存不是四件，是四十件，单价十三元。",
]
VOICES = ["Reed", "Shelley", "Eddy", "Flo", "Grandma", "Grandpa", "Sandy", "Rocko"]


def render(phrase, voice, speed, kind, level, index):
    audio = out / "source.aiff"
    subprocess.run(
        ["/usr/bin/say", "-o", str(audio), "-r", str(speed), "-v", voice, phrase],
        check=True,
    )
    raw = subprocess.check_output([
        ffmpeg, "-nostdin", "-v", "error", "-i", str(audio), "-ac", "1",
        "-ar", "16000", "-f", "s16le", "pipe:1",
    ])
    data = np.pad(np.frombuffer(raw, dtype="<i2").astype(float), (4640, 11520))
    data = data / np.sqrt(np.mean(data * data)) * level * 32768
    if kind == "room":
        direct = data.copy()
        for delay, gain in [(517, .27), (760, -.16), (1419, .16), (1891, -.08), (3060, .057)]:
            data[delay:] += direct[:-delay] * gain
        data += np.random.default_rng(1500 + index).normal(0, 120, len(data))
    filename = f"phrases{index:03}.wav"
    with wave.open(str(out / filename), "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", "NONE"))
        stream.writeframes(np.clip(np.rint(data), -32768, 32767).astype("<i2").tobytes())
    return filename


def probes():
    products = [
        (phrase, group)
        for pair in PAIRS
        for phrase, group in zip(pair, ("positive", "control"))
    ]
    rows = []
    for items in [products, [(s, "quantity") for s in QUANTITIES]]:
        for j, (kind, speed, level) in enumerate([
            ("clean", 186, .033), ("quiet", 165, .003), ("room", 202, .026),
        ]):
            for i, (phrase, test) in enumerate(items):
                slot = i if test == "quantity" else i // 2
                name = VOICES[(slot + j * 3) % len(VOICES)]
                voice = name + " (Chinese (China mainland))"
                filename = render(phrase, voice, speed, kind, level, len(rows))
                rows.append(dict(wav=filename, phrase=phrase, kind=kind, test=test))
    return rows


if __name__ == "__main__":
    print(json.dumps(dict(terms="\n".join(TERMS), items=probes()), ensure_ascii=False))
