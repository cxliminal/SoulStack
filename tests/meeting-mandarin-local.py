"""Local regression checks. Run with the isolated speech runtime via Node."""
import base64
import importlib.util
import json
from pathlib import Path

script = Path(__file__).resolve().parents[1] / "server" / "speech-mandarin.py"
spec = importlib.util.spec_from_file_location("speech_mandarin", script)
speech = importlib.util.module_from_spec(spec)
spec.loader.exec_module(speech)
np = speech.np

# No location hint on word pieces, partial output or nonfinite scores.
strong = speech.mx.array([[11.0, 0.0, 0.0, 0.0]])
weak = speech.mx.zeros((1, 4))
assert speech.reading_quality("你好", [strong, strong]) is None
assert speech.reading_quality("这次开会", [strong, weak, strong, strong]) == {"low": [1], "poor": False}
assert speech.reading_quality("请再次核对会议室", [weak] * 8)["poor"] is True
assert speech.reading_quality("测试", [weak]) is None
assert speech.reading_quality("A", [weak]) is None
assert speech.reading_quality("", []) is None
assert speech.reading_quality("好", [speech.mx.array([[float('nan'), 0.0]])]) is None


def tone(low, high):
    # An unvoiced fricative followed by a controlled voiced pitch sweep.
    pcm = np.zeros(16000)
    noise = np.random.default_rng(45).standard_normal(1600)
    pcm[4800:6400] = 2300 * np.diff(noise, prepend=0)
    phase = np.cumsum(np.linspace(low, high, 2000)) * 2 * np.pi / 16000
    pcm[6400:8400] = 6200 * np.sin(phase) + 1800 * np.sin(2 * phase)
    return pcm.astype("<i2")


for a, b in [(130, 210), (59, 97)]:
    assert speech.pitch_change(tone(a, b), 10) > 1
    assert speech.pitch_change(tone(b, a), 10) < -1
for audio in (tone(160, 160), np.zeros(16000), np.zeros(2300)):
    value = speech.pitch_change(audio, 10)
    assert value is None or abs(value) < 0.8


class Reader:
    def __init__(self, failures):
        self.remaining = failures
        self.calls = []

    def transcribe(self, pcm, check=False):
        self.calls.append((pcm, check))
        if self.remaining:
            self.remaining -= 1
            raise speech.UnfinishedUtterance
        return {"text": "ok"} if check else "ok"


def request(audio, check=False):
    return json.dumps({"pcm": base64.b64encode(audio).decode("ascii"), "check": check})


pcm = tone(130, 210)
reader = Reader(1)
assert speech.serve(reader, request(pcm, True)) == {"text": "ok", "retried": True}
assert len(reader.calls) == 2 and all(check for _, check in reader.calls)
assert np.array_equal(reader.calls[1][0], np.pad(pcm, (0, 4800)))
reader = Reader(1)
almost_full = np.full(479840, 32, dtype="<i2")
assert speech.serve(reader, request(almost_full)) == {"text": "ok", "retried": True}
assert np.array_equal(reader.calls[1][0], np.pad(almost_full, (0, 160)))
reader = Reader(0)
assert speech.serve(reader, request(pcm)) == {"text": "ok"}
assert len(reader.calls) == 1 and np.array_equal(reader.calls[0][0], pcm)
reader = Reader(2)
assert speech.serve(reader, request(pcm)) == {"text": ""}
assert len(reader.calls) == 2
assert speech.serve(reader, request(pcm)) == {"text": "ok"}
reader = Reader(1)
assert speech.serve(reader, request(np.zeros(480000, dtype="<i2"))) == {"text": ""}
assert len(reader.calls) == 1

# Previews are local to one exact PCM prefix and one stream. Expire at the
# next read and evict oldest first when two inputs are already present.
drafts = speech.Previews()
draft = [5, 6, 7, 8, 9]
extended = np.pad(pcm, (0, len(pcm)))
for bad in (pcm, pcm[:-1], np.roll(extended, 1)):
    drafts.store("mic", pcm, draft)
    assert drafts.take("mic", bad) == []
    assert drafts.take("mic", extended) == []
drafts.store("mic", pcm, draft)
assert drafts.take("speakers", extended) == []
assert drafts.take("mic", extended) == draft
for key in ("old", "mic", "speakers"):
    drafts.store(key, pcm, draft)
assert len(drafts.last) == 2
assert drafts.take("old", extended) == []
drafts.last["mic"] = (speech.time.monotonic() - 13, pcm, draft)
assert drafts.take("mic", extended) == []
assert drafts.take("speakers", extended) == draft
drafts.store("mic", pcm, draft * 100)
drafts.store("mic", np.zeros(256001), draft)
assert not drafts.last

# Exercise a wrong first token, a changed suffix, weak margins and a
# nonfinite score. Never retain a self-attention position past that point.
original_step = speech.decode_step
mx = speech.mx
try:
    for accepted, case in [(0, "wrong"), (2, "wrong"), (3, "uncertain"),
                           (4, "nan"), (len(draft), "all")]:
        def fake_step(decoder, tokens, offset, cross, cache, queries=None):
            assert offset == 0 and np.array_equal(np.asarray(tokens), [[3] + draft[:-1]])
            if queries is not None:
                queries.extend([mx.arange(len(draft))[None, None, :, None]] * 8)
            scores = np.zeros((1, len(draft), 12), dtype=np.float32)
            for i, word in enumerate(draft):
                scores[0, i, word] = 8.0
            if case != "all":
                scores[0, accepted, 0] = {"wrong": 9, "uncertain": 7.95, "nan": np.nan}[case]
            for i in range(len(cache)):
                cache[i] = [mx.zeros((1, 16, len(draft), 64))] * 2
            return mx.array(scores)
        speech.decode_step = fake_step
        words, cache = speech.verify_prefix(None, None, draft)
        assert words == draft[:accepted]
        assert len(cache) == 16 and all(
            all(v.shape[2] == accepted for v in pair) if accepted else pair is None for pair in cache
        )
        # Committed captions can reuse only accepted positions, each
        # rescored on this audio. A near-tie for 是/十 requires the full
        # independent pitch check, including its attention heads.
        history, recent = [], []
        checked, checked_cache = speech.verify_prefix(None, None, draft, history, [7, 10], recent)
        assert len(recent) == min(accepted, 2)
        for pos, queries in enumerate(recent, accepted - len(recent)):
            assert len(queries) == 8 and all(q.item() == pos for q in queries)
        assert checked == words and len(history) == len(checked)
        for pos, vector in enumerate(history):
            assert vector.shape == (1, 12) and np.asarray(vector)[0, draft[pos]] == 8
    step = speech.decode_step
    for number, other in [(5, 10), (7, 11), (8, 9), (9, 8)]:
        for evidence in [0.5, 1.5, 6.75]:
            def competing_step(*args):
                logits = np.array(step(*args))
                logits[0, draft.index(number), other] = evidence
                return mx.array(logits)

            speech.decode_step = competing_step
            history = []
            checked, checked_cache = speech.verify_prefix(None, None, draft, history, [number, other])
            kept = draft.index(number) if evidence >= 1.5 else len(draft)
            assert checked == draft[:kept] and len(history) == kept
            assert all(
                all(t.shape[2] == kept for t in pair) if kept else pair is None for pair in checked_cache
            )
            # Preview text itself carries no score, no priority over new audio.
            assert speech.verify_prefix(None, None, draft)[0] == draft

finally:
    speech.decode_step = original_step


class StreamReader:
    def __init__(self):
        self.previews = speech.Previews()
        self.calls = []

    def transcribe(self, audio, check=False, preview=None):
        self.calls.append((check, preview))
        if preview:
            self.previews.store(preview, audio, draft)
        return {"text": "ok"} if check else "ok"


stream = StreamReader()
for preview, check in [(True, False), (False, True), (True, False), (False, False)]:
    query = {**json.loads(request(extended, check)), "stream": "mic", "preview": preview}
    assert speech.serve(stream, json.dumps(query)) == {"text": "ok"}
    assert stream.calls[-1] == (check, "mic" if preview or check else None)
    assert ("mic" in stream.previews.last) == preview


# A retry must not see a stale prefix, even if the first pass failed.
class InterruptedStream(StreamReader):
    def transcribe(self, audio, check=False, preview=None):
        result = super().transcribe(audio, check, preview)
        if preview:
            raise speech.UnfinishedUtterance
        return result


broken = InterruptedStream()
broken.previews.store("system", pcm, draft)
query = {**json.loads(request(extended, True)), "stream": "mic"}
assert speech.serve(broken, json.dumps(query)) == {"text": "ok", "retried": True}
assert broken.calls == [(True, "mic"), (True, None)]
assert list(broken.previews.last) == ["system"]


# A runner-up measure must be audible. Other tokens, weak alternatives,
# and alternate numerals must not reach the server.
vocab = ["量", "辆", "两", "样"]
ambiguous = speech.mx.array([[1.0, 0.0, -1.5, -4.0]])
scores = [strong, strong, strong, ambiguous]
assert speech.reading_quality("收到三量", scores, vocab)["units"] == [[3, "辆"]]
assert speech.reading_quality("收到三量", [strong]*4, vocab) is None
assert speech.reading_quality("核对数量", scores, vocab) is None
assert speech.reading_quality("收到三量", scores, ["量", "两", "辆", "样"]) is None

tied = speech.mx.array([[1., 1., -2., -3.]])
assert speech.reading_quality("收到三量", [strong]*3 + [tied], vocab) is None

# A weak number syllable plus a nearby acoustic unit is not by itself a
# reason to edit anything. Only its position and unit are sent to the vote.
weak = speech.mx.array([[0.4, 0.1, 0., 0.]])
v = ["排", "台", "来", "买"]
assert speech.reading_quality("新添立排", [strong, strong, weak, ambiguous], v)["counts"] == [[3, "台"]]
assert speech.reading_quality("新添立台", [strong, strong, weak, ambiguous], v)["counts"] == [[3, "台"]]
assert speech.reading_quality("新添立排", [strong, strong, strong, ambiguous], v) is None

# No suffix estimate without two ordered, confident positions from THIS
# waveform. Reject short inputs, mixed words and implausible intervals.
align = speech.aligned_frame
try:
    speech.aligned_frame = lambda keys, position: position
    def end(a=80, b=90, n=160000, text="我们明天再讨论"):
        return speech.last_word(None, a, b, n, text)

    assert end() == 3600
    assert end(n=89600) == 3600 and end(n=89599) is None
    for a, b in [(None, 90), (80, None), (90, 90), (90, 89), (60, 90)]:
        assert end(a, b) is None
    assert end(text="明天见") is None and end(text="讨论SDK方案") is None
    assert end(a=40, b=48, n=79999) is None
finally:
    speech.aligned_frame = align

# The language model sometimes keeps repeating the last character. An
# unfinished sentence must not become a truncated result. The decoder
# may still repeat ordinary words fewer times or return a valid code.
old_encode = speech.encode
try:
    speech.encode = lambda *args: None
    machine = object.__new__(speech.Recognizer)
    machine.tokens = [""] * 5 + ["嗯", "A"]
    machine.encoder = machine.decoder = None
    for token, count in [(5, 6), (5, 7), (6, 8)]:
        offsets = []
        def forced(decoder, word, offset, cross, cache, queries):
            offsets.append(offset)
            select = token if offset < count else 4
            return mx.array([[int(j == select) for j in range(7)]])

        speech.decode_step = forced
        if token == 5 and count == 7:
            try:
                machine.transcribe(pcm)
                raise AssertionError("accepted a repeating prefix")
            except speech.UnfinishedUtterance:
                assert len(offsets) <= 8
        else:
            assert machine.transcribe(pcm) == machine.tokens[token] * count
finally:
    speech.encode, speech.decode_step = old_encode, original_step

# The parent rejects seven repetitions of a word as well as a single
# character. A valid repeated phrase below that limit must survive.
try:
    speech.encode = lambda *args: None
    model = object.__new__(speech.Recognizer)
    model.tokens = [""] * 5 + list("今天开会讲产品进度")
    model.encoder = model.decoder = None
    for item in ("今天", "开会讲", "讲产品进度", "今天开会讲产品进度今天开会讲"):
        for repeats in (6, 7):
            words = [model.tokens.index(w) for w in "会" + item * repeats]
            def loop_step(decoder, last, offset, cross, cache, queries):
                target = words[offset] if offset < len(words) else 4
                return mx.array([[int(token == target) for token in range(len(model.tokens))]])
            speech.decode_step = loop_step
            try:
                result = model.transcribe(np.zeros(160000, dtype="<i2"))
                assert repeats == 6, item
                assert result == "会" + item * repeats
            except speech.UnfinishedUtterance:
                assert repeats == 7, item
finally:
    speech.encode, speech.decode_step = old_encode, original_step
