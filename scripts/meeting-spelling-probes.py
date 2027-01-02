"""Generate paired, offline pronunciation controls in the caller's private directory."""
import array
from functools import lru_cache
import json
from pathlib import Path
import random
import subprocess
import sys
import wave

ACRONYMS = [
    ('API', 'RPA', '下午联调之前先检查', '的访问权限。'),
    ('USB', 'UPS', '请重新检查一下', '设备的供电情况。'),
    ('WiFi', 'HiFi', '这台设备的', '连接有点问题。'),
    ('GPU', 'TPU', '他们一直在排查', '的驱动问题。'),
    ('CPU', 'CPUZ', '记录里还有一项', '的测试数据。'),
    ('SDK', 'CDK', '昨天升级完新的', '之后先别发布。'),
    ('HTTP', 'UDP', '这次检查的是', '协议。'),
    ('PDF', 'PPT', '材料请再发一份', '格式的文件。'),
    ('VPN', 'VPS', '明天之前记得拉通', '的设置。'),
    ('SQL', 'SSL', '帮忙把这个', '的配置发过来。'),
    ('HDMI', 'DVI', '投影仪背后有个', '接口坏了。'),
    ('DNS', 'DMS', '先确认一下', '能不能正常使用。'),
]

LABELS = [
    ('P', '批次是'), ('B', '批次是'), ('G', '机号是'), ('D', '地址是'),
    ('T', '批号是'), ('A', '编号是'), ('K', '卡号是'), ('Q', '区号是'),
]
LANGUAGES = ('Chinese (China mainland)', 'English (US)')


def pairs(mode):
    if mode in ('--mixed', '--mixed-plain'):
        for i, (listed, other, before, after) in enumerate(ACRONYMS):
            for j, rate in enumerate((175, 203)):
                voice = ('Flo', 'Eddy', 'Reed', 'Shelley')[(i + j * 2) % 4]
                for token in (listed, other):
                    spoken = {'WiFi': 'Wi-Fi', 'HiFi': 'Hi-Fi'}.get(token, ' '.join(token))
                    group = 'listed' if token == listed else 'unlisted'
                    yield voice, rate, before, token, after, group, spoken, (170, 195)[j]
        return
    if mode not in ('--letters', '--opposed'):
        raise ValueError('Unknown probe set')
    for i in range(32):
        group, position = divmod(i, 8)
        if mode == '--letters':
            voices = ('Flo', 'Eddy', 'Reed', 'Shelley', 'Grandpa', 'Sandy', 'Rocko', 'Grandma')
            rate = (155, 173, 185, 196)[group]
            before = ('这里的', '请帮我核实一下，', '记录下来，', '下一组，')[group]
            end = ('，有没有问题。', '，今天确认。', '，请再核对。', '，暂时不要发货。')[group]
            letter, label = LABELS[position]
            variants = ((label, 'label', ''), (letter, 'letter', '四'))
            seed, length = 13209 + i * 17, 5
        else:
            voices = ('Grandma', 'Sandy', 'Reed', 'Shelley', 'Grandpa', 'Eddy', 'Rocko', 'Flo')
            rate = (159, 172, 188, 205)[(group + position) % 4]
            before = ('请核实一下，货品的编号是', '这一单的批次号是', '我先帮您转', '客服请转')[group]
            end = ('，别发错了。', '，先别登记。', '，请稍等。', '，谢谢。')[group]
            variants = [(v, v, '') for v in (('一', 'E') if group < 2 else ('分机', '三七'))]
            seed, length = 100309 + i * 13, (5, 6, 4, 4)[group]
        number = ''.join(random.Random(seed + j).choice('零一二三四五六七八九') for j in range(length))
        for token, kind, prefix in variants:
            yield voices[(position + group) % 8], rate, before, token, prefix + number + end, kind, (
                token if token.isascii() else ''
            ), rate


def render(mode, directory, ffmpeg):
    @lru_cache(maxsize=12)
    def say(phrase, voice, lang, rate):
        temporary = directory / 'stage.aiff'
        subprocess.run(['/usr/bin/say', '-v', f'{voice} ({LANGUAGES[lang]})', '-r', str(rate),
                        '-o', temporary, phrase], check=True)
        data = subprocess.check_output([ffmpeg, '-nostdin', '-v', 'error', '-i', temporary, '-ar',
                                        '16000', '-ac', '1', '-f', 's16le', 'pipe:1'])
        pcm = array.array('h', data)
        # Keep 40 ms on each side. Equalize RMS so the English spelling
        # isn't systematically louder or softer than the Mandarin.
        threshold = max(85, max(map(abs, pcm)) * .012)
        a = next(i for i, x in enumerate(pcm) if abs(x) > threshold)
        b = next(i for i, x in enumerate(reversed(pcm)) if abs(x) > threshold)
        pcm = pcm[max(0, a - 640):min(len(pcm), len(pcm) - b + 640)]
        gain = min(.044 * 32768 / (sum(x * x for x in pcm) / len(pcm)) ** .5, 28000 / max(map(abs, pcm)))
        return array.array('h', (round(gain * x) for x in pcm)).tobytes()

    items = []
    for voice, rate, before, token, after, group, english, speed in pairs(mode):
        label = before + token + after
        if english:
            audio = say(before, voice, 0, rate) + say(english, voice, 1, speed) + say(after, voice, 0, rate)
        else:
            audio = say(label, voice, 0, rate)
        name = f'word{len(items):02d}.wav'
        with wave.open(str(directory / name), 'wb') as file:
            file.setparams((1, 2, 16000, 0, 'NONE', 'NONE'))
            file.writeframes(bytes(5600) + audio + bytes(25600))
        items.append(dict(wav=name, group=group, test=[label, '', '', '']))
    terms = '\n'.join(row[0] for row in ACRONYMS) if mode == '--mixed' else ''
    return dict(items=items, terms=terms)


if __name__ == '__main__':
    print(json.dumps(render(sys.argv[1], Path(sys.argv[2]), sys.argv[3])))
