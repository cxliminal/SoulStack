"""Read just the selected public AISHELL-1 utterances. Never extract an archive."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile
import wave

sys.path.insert(0, str(Path(sys.argv[1]) / 'py'))
import numpy as np

VOICES = ('S0022', 'S0028', 'S0032', 'S0034', 'S0045', 'S0048', 'S0076', 'S0084', 'S0086')
TARGET = re.compile(
    r'(?<![是第十零一二三四五六七八九百千万亿])([是十])[一二三四五六七八九]'
    r'[万亿千百零一二三四五六七八九十]{0,10}'
    r'(?:元|块|人|日|月|年|岁|名|件|套|辆|台|天|点|小时|分钟|万|亿|家|个|号)'
)


def noisy(samples, seed):
    rng = np.random.default_rng(seed)
    impulse = rng.standard_normal(10400) * np.exp(-np.log(1e3) * np.arange(10400) / (16000 * .52))
    impulse *= .72 / np.linalg.norm(impulse)
    impulse[:80] = 0
    impulse[0] = 1
    impulse[325] += .48
    impulse[553] -= .32
    impulse[1576] += .2
    size = len(samples) + len(impulse)
    echo = np.fft.irfft(np.fft.rfft(samples, size) * np.fft.rfft(impulse, size), size)[:len(samples)]
    noise = rng.standard_normal(len(echo))
    noise = np.convolve(noise, np.ones(12) / np.sqrt(12), 'same') + .44 * noise

    def rms(x):
        return np.sqrt(np.mean(x * x))

    z = echo / rms(echo) + noise / rms(noise) / 10 ** (5 / 20)
    return np.rint(z * min(1150, 29900 / abs(z).max())).astype('<i2')


def load(src, wanted):
    for speaker in sorted({k[6:11] for k in wanted}):
        archive = src / 'wav' / (speaker + '.tar.gz')
        if archive.is_file():
            with tarfile.open(archive, 'r|gz') as stream:
                for entry in stream:
                    key = Path(entry.name).stem
                    if entry.isfile() and entry.name.endswith('.wav') and key in wanted:
                        if not 44 < entry.size <= 2000000:
                            raise ValueError('Unexpected size')
                        yield key, stream.extractfile(entry).read()
        else:
            for key in wanted:
                if key[6:11] == speaker:
                    yield key, (src / (key + '.wav')).read_bytes()


# The same 24 supplied spellings per group, including eight distractors,
# for all three cases. Only the scorer receives the target of an utterance.
CONFUSABLE = dict(zip('时间 市场 价格 城市 已经 其中 问题 如果'.split(), '石坚 石畅 贾歌 程世 易晶 齐忠 温缇 茹果'.split()))
NAME_GROUPS = [
    (
        '胡凯 程世 张旭 刘尚希 茹果 李爱庆 郭毅 胡景晖 温缇 李如东 冯树勇 易晶 石畅 苏炳添 吴辉 贾歌 吴彦祖 石坚 刘渊 陈昭荣 齐忠 张大伟 郑文彬 朱建',
        (
            '01010143=城市 00850470 00690199 01010191=市场 00690127=城市 00850178 '
            '01010293 00690465 00690334 01010376 00690310 00850326 '
            '00690320 01010129=市场 00690235 00690294 01010494 00850170 '
            '00690337 01010233 01010451=吴彦祖 00690178=价格 01010301=时间 01010365=苏炳添 '
            '01010127=价格 00850389=已经 00850488=其中 01010181=已经 01010272=问题 00850481=时间 '
            '00850357=问题 00690206=如果 00690440=朱建 01010144=其中 00690372=冯树勇 01010380=如果 '
            '00850304=李如东 00850427=陈昭荣 00690308=吴辉 00690342=李爱庆 00850184=刘渊 00850134=郭毅 '
            '01010166=胡景晖 00850192=刘尚希 01010289=郑文彬 01010126=张旭 00690382=胡凯 00690182=张大伟'
        ),
    ),
    (
        '朱中一 程世 茹果 孔丹 郭毅 刘建伟 温缇 易晶 石畅 陈启宗 林梦华 贾歌 萧彤雯 王诚 石坚 李巧玲 齐忠 刘俊海 杨皓 徐恩虎 林倩 魏捍东 王小彬 林洪',
        (
            '00880478 00880138=城市 00880158=市场 00880408 00300291 00880206 '
            '01000176 01000140 01000289 01000324 00300346 00300257 '
            '00300430 00880472 00880491 01000218 01000360 01000135 '
            '00300216=如果 00880353=问题 01000155=城市 00880128=价格 00880121=其中 00300161=杨皓 '
            '00880175=市场 00300236=时间 01000139=陈启宗 01000244=时间 00300196=如果 00880133=价格 '
            '00880438=问题 00880162=郭毅 00880313=已经 00300155=林倩 00300363=徐恩虎 00880290=王诚 '
            '00300234=魏捍东 01000483=已经 01000366=林梦华 00880244=刘俊海 01000313=王小彬 01000369=林洪 '
            '00880122=其中 01000180=刘建伟 01000124=朱中一 00880168=李巧玲 00300179=孔丹 00880420=萧彤雯'
        ),
    ),
    (
        '陈华 程世 邵帅 张旭 茹果 曹倪娜 袁伯银 温缇 易晶 刘志江 石畅 陈乃醒 张培萌 贾歌 王斌 石坚 何建勇 杨汗青 孙楠 齐忠 程云芬 郑吉泉 张大伟 段成强',
        (
            '00660138 00660469 00520386 00120415 00520460 00660231 '
            '00660439 00520331 00120310 00520457 00660123 00520405 '
            '00520451 00740489 00660139 00740335 00660142=袁伯银 00660332=市场 '
            '00740367=张培萌 00520150=时间 00520275=时间 00520134=张旭 00660303=市场 00120170=城市 '
            '00660399=孙楠 00740148=城市 00120195=王斌 00740139=其中 00520328=已经 00660163=如果 '
            '00660144=已经 00520186=其中 00120324=如果 00740227=段成强 00520137=价格 00740147=价格 '
            '00660456=刘志江 00120236=郑吉泉 00660176=杨汗青 00740286=问题 00740174=曹倪娜 00520287=问题 '
            '00120248=陈华 00520321=邵帅 00120150=程云芬 00740211=何建勇 00740143=张大伟 00520187=陈乃醒'
        ),
    ),
]


def name_set():
    chosen = {}
    for vocabulary, items in NAME_GROUPS:
        terms = vocabulary.split()
        for cell in items.split():
            number, _, target = cell.partition('=')
            key = f'BAC009S{number[:4]}W{number[4:]}'
            chosen[key] = dict(terms=terms, target=target, confusable=CONFUSABLE.get(target, ''))
    return chosen


def faint_set(labels):
    selected = {}
    for i, speaker in enumerate(('S0011', 'S0016', 'S0038', 'S0053', 'S0062', 'S0098')):
        pool = (k for k, phrase in labels.items() if k[6:11] == speaker and 10 <= len(phrase) <= 29)
        keys = sorted(pool, key=lambda k: hashlib.sha256(('Meeting levels ' + k).encode()).digest())[:32]
        # Two items at each combination of signal level and SNR per reader.
        for j, key in enumerate(keys):
            level = (.00065, .001, .0016, .0024)[(j // 4 + i) % 4]
            selected[key] = dict(level=level, snr=(None, 12, 6, 0)[j % 4])
    return selected


def faint(pcm, seed, level, snr):
    def rms(x):
        return np.sqrt(np.mean(x * x))

    samples = np.pad(pcm.astype(float), (3200, 11200))
    if snr is not None:
        rng = np.random.default_rng(seed)
        decay = rng.uniform(.35, .60)
        impulse = rng.standard_normal(10560) * np.exp(-np.log(1000) * np.arange(10560) / (decay * 16000))
        impulse[:112] = 0
        impulse *= .72 / np.linalg.norm(impulse)
        impulse[0] = 1
        impulse[rng.integers(150, 420)] += .42
        impulse[rng.integers(450, 720)] -= .35
        n = len(samples) + len(impulse) - 1
        echo = np.fft.irfft(np.fft.rfft(samples, n) * np.fft.rfft(impulse, n), n)[:len(samples)]
        noise = rng.standard_normal(len(echo))
        noise = np.convolve(noise, np.ones(17) / np.sqrt(17), 'same') + .38 * noise
        samples = echo / rms(echo) + noise / rms(noise) / 10 ** (snr / 20)
    return np.rint(samples / rms(samples) * (32768 * level)).astype('<i2')


def select(labels, mode):
    if mode == 'names':
        return name_set()
    if mode == 'levels':
        return faint_set(labels)
    wanted = {}
    for key, phrase in sorted(labels.items()):
        if key[6:11] not in VOICES:
            continue
        match = TARGET.search(phrase)
        if match:
            wanted[key] = dict(start=match.start())
    return wanted


def render(src, out, mode=None):
    path = src / 'transcript' / 'aishell_transcript_v0.8.txt'
    if not path.exists():
        path = src / 'label.txt'
    labels = {}
    with path.open(encoding='utf-8') as f:
        for line in f:
            key, *text = line.split()
            if re.fullmatch('BAC009S[0-9]{4}W[0-9]{4}', key):
                labels[key] = ''.join(text)
    wanted = select(labels, mode)
    found = set()
    for key, data in load(src, wanted):
        if key in found:
            raise ValueError('Duplicate utterance')
        found.add(key)
        with wave.open(io.BytesIO(data)) as audio:
            if (audio.getframerate(), audio.getsampwidth(), audio.getnchannels()) != (16000, 2, 1):
                raise ValueError('Expected 16 kHz mono s16le')
            pcm = np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2')
        seed = int(hashlib.sha256(data).hexdigest()[:8], 16)
        if mode == 'names':
            variants = [(mode, np.pad(pcm, (2880, 12800)))]
        elif mode == 'levels':
            variants = [(mode, faint(pcm, seed, **wanted[key]))]
        else:
            clean = np.pad(pcm, (2400, 8000))
            variants = [('clean', clean), ('5', noisy(clean.astype(float), seed))]
        for name, wave_data in variants:
            with wave.open(str(out / f'{name}-{key}.wav'), 'wb') as file:
                file.setparams((1, 2, 16000, 0, 'NONE', 'NONE'))
                file.writeframes(wave_data.tobytes())
    if set(wanted) != found or len(found) != {'names': 144, 'levels': 192}.get(mode, 100):
        raise ValueError('Missing AISHELL-1 speech or labels')
    return [dict(key=k, phrase=labels[k], **params) for k, params in wanted.items()]


def paired(source, out, rows):
    """Pair readings. Each reader stays on one side of each conversation."""
    keys = sorted(row['key'] for row in rows)
    selected = sorted(keys[1::3], key=lambda key: hashlib.sha256(key.encode()).digest())[:32]
    mic = [key for key in selected if key[6:11] in ('S0032', 'S0045', 'S0076', 'S0084')]
    remote = [key for key in selected if key not in mic]
    if len(mic) != 16 or len(remote) != 16:
        raise ValueError('Different speaker split')
    labels = {row['key']: row['phrase'] for row in rows}

    def original(key):
        with wave.open(str(source / f'clean-{key}.wav')) as audio:
            # Remove the boundary silence added by render().
            return np.frombuffer(audio.readframes(audio.getnframes()), '<i2')[2400:-8000].astype(float) / 32768

    def arrange(placements, length):
        tracks = np.zeros((length, 2))
        grid = []
        for key, channel, start, samples in placements:
            end = start + len(samples)
            tracks[start:end, channel] += samples
            grid.append(f'xmin = {start/16000:.7f}\nxmax = {end/16000:.7f}\ntext = "{labels[key]}"\n')
        return tracks, grid

    placements = []
    stop = 0
    for i, pair in enumerate(zip(mic, remote)):
        for channel, key in enumerate(pair):
            x = original(key)
            x *= .03 / np.sqrt(np.mean(x * x))
            if channel:
                overlap = round(min(len(x), len(placements[-1][-1])) * (0, .52, .90, 0)[i % 4])
                start = stop - overlap + (0 if overlap else 9600)
            else:
                start = stop + (16000 if i else 4800)
            placements.append((key, channel, start, x))
            stop = max(stop, start + len(x))
    tracks, grid = arrange(placements, stop + 24000)

    def speaker(drift_ppm):
        # Room path, microphone noise, and an optional 70 ppm clock mismatch.
        t = np.arange(len(tracks))
        delay = 1677 + (drift_ppm * 1e-6) * t
        playback = np.interp(t - delay, t, tracks[:, 1], left=0, right=0)
        y = tracks.copy()
        y[:, 0] += np.convolve(playback, [.026, .095, .14, .115, .07, .033, .01, -.01, -.014], mode='same')
        for lag, factor in [(95, -.089), (295, .045), (386, .042), (1060, .024), (1750, -.015), (3320, .004)]:
            y[lag:, 0] += playback[:-lag] * factor
        y[:, 0] += np.random.default_rng(3008).standard_normal(len(y)) * .0006
        return y

    def save(name, data):
        pcm = np.rint(np.clip(data * 32768, -32768, 32767)).astype('<i2')
        with wave.open(str(out / (name + '.wav')), 'wb') as file:
            file.setparams((data.shape[1], 2, 16000, 0, 'NONE', 'NONE'))
            file.writeframes(pcm.tobytes())
        (out / (name + '.TextGrid')).write_text(''.join(grid), encoding='utf8')

    save('duplex', tracks)
    save('fold', tracks.mean(axis=1, keepdims=True))
    save('kitchen', speaker(0))
    save('drift', speaker(70))

    # Simultaneous speech at several levels. The same clean near/far inputs
    # are rendered twice so leakage from playback can be measured separately.
    ordered = sorted(keys, key=lambda key: hashlib.sha256(('room-b' + key).encode()).digest())
    local_ids = sorted({key[6:11] for key in ordered})[:4]
    near = [key for key in ordered if key[6:11] in local_ids]
    far = [key for key in ordered if key[6:11] not in local_ids]

    def level(x, db):
        return 10 ** (db / 20) / np.sqrt(np.mean(x * x)) * x

    def phrase(key, db):
        x = original(key)
        frames = x[:len(x) // 320 * 320].reshape(-1, 320)
        power = np.sqrt(np.mean(frames ** 2, axis=1))
        hits = np.flatnonzero(power > np.max(power) * .045)
        a = max(0, int(hits[0]) - 6)
        b = min(len(frames), int(hits[-1]) + 7)
        return level(x[a * 320:b * 320], db)

    placements = []
    cursor = 16000
    levels = (-38, -48, -58, -35, -44, -54, -50)
    for i in range(24):
        turn = [(far[i], 1, cursor, phrase(far[i], -28 - i % 4))]
        if i % 8 != 7:
            strength = levels[(i % 8 + 3 * (i // 8)) % 7]
            turn.append((near[i], 0, cursor + (i % 3 + 2) * 6080, phrase(near[i], strength)))
        placements.extend(turn)
        cursor = max(a + len(x) for _, _, a, x in turn) + 20480

    tracks, grid = arrange(placements, cursor + 16000)
    save('quietdry', tracks)
    # A different room, including mild loudspeaker distortion, reflections
    # and coloured noise. Neither original waveform is used by the scorer.
    signal = np.tanh(tracks[:, 1] * 2.4) / 2.4
    impulse = np.zeros(6200)
    impulse[913:922] = [.01, .045, .084, .11, .092, .058, .031, .018, .003]
    impulse[[943, 1078, 1281, 1547, 1924, 2342, 3870]] = [.057, -.044, -.032, .026, .013, -.01, .005]
    mix = tracks.copy()
    for delay in np.flatnonzero(impulse):
        mix[delay:, 0] += signal[:-delay] * impulse[delay]
    ambient = np.random.default_rng(107).standard_normal(len(mix))
    mix[:, 0] += level(np.convolve(ambient, [.11, .22, .38, .22, .11], mode='same'), -65.5)
    save('quietmix', mix)


if __name__ == '__main__':
    tmp = Path(sys.argv[3])
    mode = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] in ('names', 'levels') else None
    rows = render(Path(sys.argv[2]), tmp, mode)
    if len(sys.argv) > 4 and mode is None:
        paired(tmp, Path(sys.argv[4]), rows)
    print(json.dumps(rows))
