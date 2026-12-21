"""Offline instruments and mixer for SoulStack's electronic suite.

No recorded samples. Patches share a deterministic phase clock but use separate
modulators, envelopes and noise streams. Individual performances are slightly
staggered, with reverb/delay tails wrapped across the bar boundary.
"""
import math
import zlib
import numpy as np
from scipy import signal

SR = 32000
TAU = 2 * np.pi
ENVELOPES = {
    # Attack, release, nominal level
    'tine': (.007, .23, .97), 'reed': (.008, .21, .89),
    'guitar': (.004, .15, 1.02), 'muted': (.004, .13, 1.04),
    'pluck': (.006, .27, .98), 'bass': (.013, .15, 1.03),
    'upright': (.007, .105, 1.11), 'vibes': (.009, .43, .89),
    'bowl': (.027, 1.1, .84), 'wood': (.004, .25, 1.24),
    'glass': (.013, .84, .8), 'flute': (.09, .32, .78),
    'horn': (.068, .23, .75), 'sky': (.65, 1.04, .68),
    'velvet': (.94, 1.18, .77), 'choir': (.77, 1.26, .62)
}
CHORDS = {
    'M7': (0, 4, 7, 11), 'M9': (0, 4, 7, 11, 14), 'm7': (0, 3, 7, 10),
    'm9': (0, 3, 7, 10, 14), '7': (0, 4, 7, 10), '9': (0, 4, 7, 10, 14),
    '13': (0, 4, 10, 14, 21), '6': (0, 4, 7, 9), 'm6': (0, 3, 7, 9),
    'dim': (0, 3, 6, 9), 'sus': (0, 5, 7, 14), 'add': (0, 4, 7, 14),
}
PITCH = dict(zip('CDEFGAB', [0, 2, 4, 5, 7, 9, 11]))


def chord(name):
    root = PITCH[name[0]]
    suffix = name[1:]
    if suffix.startswith(('#', 'b')):
        root += 1 if suffix[0] == '#' else -1
        suffix = suffix[1:]
    return root % 12, CHORDS[suffix]


def tone(root, intervals, target):
    # Pick the nearest inversion, favouring the higher tone on a tie.
    choices = [n for n in range(target - 4, target + 5) if any((n - root - x) % 12 == 0 for x in intervals)]
    return min(choices, key=lambda n: (abs(n - target), -n))


def voicing(root, intervals, lo):
    notes = sorted(lo + ((root + x - lo) % 12) for x in intervals)
    if notes[1] - notes[0] < 3:
        notes[1] += 12
    if len(notes) > 4:
        notes = [x for x in notes if (x - root) % 12 != 0]
    return sorted(notes)


def filtered(x, freq, kind='lowpass', order=2):
    sos = signal.butter(order, freq, btype=kind, fs=SR, output='sos').astype(np.float32)
    return signal.sosfilt(sos, x, axis=0)


def noise(rng, n, low, high):
    x = rng.standard_normal(n, dtype=np.float32)
    y = filtered(x, (low, high), 'bandpass')
    return y / (y.std() + 1e-6)


def osc(rng, patch, note, duration, color):
    t = np.arange(int(SR * duration), dtype=np.float32) / SR
    f = 440 * (2 ** ((note - 69) / 12))
    w = TAU * f * t
    # Limit high overtones at the upper end of each keyboard.
    brightness = color * min(1., (480 / f) ** .65)
    vibrato = np.sin(t * TAU * (4.7 + (note % 4) / 5))
    breath = np.sin(t * TAU * (.27 + note % 6 * .039) + note)
    if patch in ('tine', 'reed'):
        # A slowly beating pickup pair, the mallet and an upper reed.
        depth, ratio = (.34, 2.008) if patch == 'tine' else (.56, 1.012)
        fm = np.sin(ratio * w) * brightness * (depth * np.exp(-3.4*t) + .06)
        body = .73*np.sin(w + fm) + .28*np.sin(w * .9981 + .21)
        tine = np.sin((3.004 if patch == 'reed' else 4.017)*w) * np.exp(-6*t)
        hammer = noise(rng, len(t), 450, 1900)*np.exp(-67*t)
        x = body + brightness * (.18*tine + .024*hammer)
        x *= np.exp(-t * (.84 if patch == 'tine' else 1.25)) * (.964 + .036*vibrato)
    elif patch in ('guitar', 'muted', 'pluck'):
        decay = {'guitar': 1.8, 'muted': 4.1, 'pluck': 2.9}[patch]
        bridge = {'guitar': .21, 'muted': .31, 'pluck': .42}[patch]
        phase = w + .32 * (1 - np.exp(-38*t)) + .09 * breath
        x = np.sin(phase) * np.exp(-decay*t)
        for h in range(2, 8):
            amp = np.sin(h * bridge * np.pi) / (h ** 1.45)
            x += brightness * amp * np.sin(h * (1 + .00004*h*h)*phase) * np.exp(-(decay+.61*h)*t)
        x += brightness*.036*noise(rng, len(t), 510, 3500)*np.exp(-59*t)
    elif patch in ('bass', 'upright'):
        upright = patch == 'upright'
        phase = w + (.64 if upright else .25)*(1 - np.exp(-32*t))
        x = np.sin(phase) + (.36 if upright else .23)*np.sin(2*phase)*np.exp(-2*t)
        x += .12*np.sin(3*phase)*np.exp(-3*t)
        if upright:
            x += .05*noise(rng, len(t), 160, 700)*np.exp(-38*t)
        x *= np.exp(-(1.73 if upright else .6)*t)
    elif patch in ('vibes', 'wood', 'glass', 'bowl'):
        ratio, decay, partial = {
            'vibes': (3.985, .91, .085), 'wood': (3.89, 4.9, .19),
            'glass': (2.011, .83, .23), 'bowl': (2.69, .235, .13)
        }[patch]
        x = .65*np.sin(w) + .35*np.sin(w*1.0028)
        x += brightness*partial*np.sin(w*ratio)*np.exp(-decay*2*t)
        x += brightness*.063*np.sin(w*5.01)*np.exp(-14*t)
        x *= np.exp(-decay*t)
        if patch == 'vibes':
            x *= .91 + .09*vibrato
    elif patch in ('flute', 'horn'):
        phase = w + .16*vibrato*(1 - np.exp(-2*t)) + .2*breath
        alloy = .32 if patch == 'horn' else .095
        x = np.sin(phase) + brightness*alloy*(np.sin(2*phase) + .35*np.sin(3*phase))
        x += .046*noise(rng, len(t), 605, 2130) * (.66 + .34*np.exp(-6*t))
        x *= np.exp(-.38*t) * (.94 + .035*breath + .035*vibrato)
    else:
        # Three free-running voices with uneven tuning offsets and a moving
        # spectral envelope. Keep the fundamental audible even in mono.
        rotate = rng.uniform(0, TAU)
        center = w + .19*breath + rotate
        side = w*.9964 + .4*np.sin(1.63*t) + rotate + .6
        high = w*1.0045 - .4*np.sin(1.73*t) + rotate - .4
        x = .58*np.sin(center) + .255*np.sin(side) + .245*np.sin(high)
        harmonics = {'velvet': (.16,.044), 'sky': (.27,.12), 'choir': (.3,.23)}
        h2, h3 = harmonics[patch]
        x += brightness*(h2*np.sin(2*side) + h3*np.sin(3*high + .2*breath))*(.69 + .31*breath)
        if patch == 'choir':
            x += brightness*.072*np.sin(4*center) * (.5 - .5*breath)
        x *= (.88 + .12*breath) * np.exp(-.086*t)
    return x


def drum(rng, patch, variant):
    t = np.arange(int(SR * .8), dtype=np.float32) / SR
    if patch == 'kick':
        phase = TAU*((48+variant*2)*t + (1.8 + variant*.14)*(1-np.exp(-44*t)))
        x = np.sin(phase)*np.exp(-13*t)
        x += .049*noise(rng, len(t), 700, 1970)*np.exp(-125*t)
    elif patch == 'rim':
        x = (.64*np.sin(2*np.pi*441*t)+.27*np.sin(2*np.pi*632*t))*np.exp(-55*t)
        x += .21*noise(rng, len(t), 520, 2150)*np.exp(-68*t)
    elif patch == 'snare':
        x = noise(rng, len(t), 390, 3330+200*variant)*np.exp(-20*t)*.46
        x += .42*np.sin(TAU*(192*t+.7*(1-np.exp(-39*t))))*np.exp(-27*t)
    elif patch == 'brush':
        x = noise(rng, len(t), 1400, 4900) * np.exp(-12*t) * (1-np.exp(-80*t))
    else:
        fall = {'hat': 46, 'ride': 7.9, 'shake': 25}[patch]
        x = noise(rng, len(t), 4040, 8520+240*variant)*np.exp(-fall*t)
        if patch == 'shake':
            x *= (1-np.exp(-95*t)) * 1.5
        if patch == 'ride':
            x += .27*np.sin(4272*TAU*t)*np.exp(-10*t)
    return x * (1-np.exp(-1000*t)) * (1-np.exp(-60*(.8-t)))


class Studio:
    def __init__(self, family, piece, bars):
        self.family = family
        self.p = piece
        self.bar = piece.meter
        self.beat = 60/piece.bpm
        self.n = round(bars * self.bar * self.beat * SR)
        self.rng = np.random.default_rng(zlib.crc32(piece.id.encode()))
        self.mix = np.zeros((self.n, 2), dtype=np.float32)
        self.fx = np.zeros_like(self.mix)
        self.cache = {}
        self.color = .78+.065*piece.pulse

    def place(self, at, data, level, pan, wet):
        # Audio windows crossing time zero are folded back into the end.
        gains = level * np.array([math.sqrt(1-pan),math.sqrt(1+pan)], dtype=np.float32)
        start = round(SR*self.beat*at) % self.n
        n = min(self.n-start, len(data))
        def add(offset, part):
            stereo = part[:,None] * gains
            self.mix[offset:offset+len(part)] += stereo
            if wet:
                self.fx[offset:offset+len(part)] += stereo * wet
        add(start, data[:n])
        if n < len(data):
            add(0, data[n:])

    def note(self, patch, note, at, beats, level, pan=0, wet=.32):
        attack, release, scale = ENVELOPES[patch]
        dur = self.beat*beats
        n = round((dur+release)*SR)
        key = (patch, note)
        if key not in self.cache or len(self.cache[key]) < n:
            self.cache[key] = osc(self.rng, patch, note, max(2.3,dur+release+.6),self.color)
        y = self.cache[key][:n].copy()
        na = min(round(attack*SR),round(dur*.85*SR))
        nr = round(release*SR)
        y[:na] *= .5 - .5*np.cos(np.linspace(0,np.pi,na,dtype=np.float32))
        y[-nr:] *= .5 + .5*np.cos(np.linspace(0,np.pi,nr,dtype=np.float32))
        # Above C5 roll down gently, to leave attention with the listener.
        level *= .969**max(0,note-72) * self.rng.uniform(.94,1.05)
        self.place(at,y,level*scale,pan,wet)

    def beat_hit(self, patch, at, level, pan=0):
        key = (patch,int(self.rng.integers(4)))
        if key not in self.cache:
            self.cache[key] = drum(self.rng,*key)
        self.place(at,self.cache[key],level*self.rng.uniform(.91,1.04),pan,0 if patch=='kick' else .15)

    def finish(self):
        ambient = self.family in ('太空氛围','冥想静心')
        # A different stereo room per piece. The impulse is band-limited,
        # with discrete early reflections and a diffuse decaying tail.
        rt = (5.6 if ambient else 2.08) * (1+self.p.pulse*.058)
        t = np.arange(round(rt*SR), dtype=np.float32)/SR
        for ch in range(2):
            impulse = filtered(self.rng.standard_normal(len(t),dtype=np.float32),(190,5200),'bandpass')
            impulse *= np.exp(-6.91*t/rt)*(1-np.exp(-20*t))
            impulse *= .74 / np.linalg.norm(impulse)
            for delay in [.023,.038,.055,.082]:
                impulse[round(SR*delay*self.rng.uniform(.87,1.13))] += .163
            send = self.fx[:,ch]*.8 + self.fx[:,1-ch]*.2
            wet = signal.oaconvolve(send,impulse)
            self.mix[:,ch] += wet[:self.n]
            self.mix[:len(wet)-self.n,ch] += wet[self.n:]
            for k in range(1,4):
                offset = round(SR * self.beat * (.75 if self.p.pulse % 2 == 0 else 1.5)*k)
                self.mix[:,ch] += np.roll(self.fx[:,1-ch],offset) * (.38 if ambient else .24)**k
        for ch in range(2):
            if self.family == 'Lo-fi 节拍':
                grain = noise(self.rng,self.n,370,3520)
                self.mix[:,ch] += grain*.0022
            elif ambient:
                grain = noise(self.rng,self.n,110,1100 if self.p.pulse==3 else 2180)
                wind = np.sin(np.arange(self.n,dtype=np.float32)*(TAU*(14+self.p.pulse)/self.n))
                self.mix[:,ch] += (.0029+.0017*wind)*grain
        cutoff = {'Lo-fi 节拍':6800,'轻爵士':9300,'极简电子':10000}.get(self.family,7400)
        mix = filtered(np.concatenate((self.mix[-SR:],self.mix)),(34,cutoff),'bandpass')[SR:]
        # The tonal layers already wrap. Remove the tiny discontinuity
        # of the filtered noise without changing the metrical length.
        mix = np.tanh(mix*.93)
        count = round(.002 * SR)
        slope = (1 + np.cos(np.linspace(0, np.pi, count))) * .5
        mismatch = mix[-1] - mix[0]
        mix[:count] += .5 * slope[:, None] * mismatch
        mix[-count:] -= .5 * slope[::-1, None] * mismatch
        assert np.isfinite(mix).all()
        assert 95 < len(mix)/SR < 170
        return mix

# Lead cells in quarter notes, alternating across a two-bar phrase.
# Each cell also has an answering phrase with an altered pickup.
RHYTHMS = [
    ((.5,1.5,2.75),(0,1,2,3.5)),
    ((0,1.66,2.66,3),(.66,1.66,3)),
    ((0,.5,1.5,3),(.5,1.5,2.5)),
    ((0,1.5,2.66),(.66,1,2,3)),
    ((.5,1,2,3.5),(0,1.5,2.5,3)),
    ((0,1.5),(0,1,2.75)),
]
LOFI_KICK = [
    ((0,1.75,2.5),(0,2,3.5)),
    ((0,2.5),(0,1.66,2.5)),
    ((0,.75,2.5),(0,1.5,2.75)),
    ((0,1.5),(0,1.66,2.5)),
    ((0,1.5,2.5),(0,.5,2,3.75)),
    ((0,3.5),(0,1.5,3.25)),
]
ARP = [
    (0,1,2,3,2,1,0,2), (0,2,1,3,1,0,2,1),
    (0,2,3,1,2,0,3,2,1,0), (0,2,1,3,0,1,2,3),
    (3,1,2,0,1,3,2,0), (0,1,3,2,1,0,2,3)
]


def harmony_piece(p, section):
    return [chord(symbol) for symbol in (p.bridge if section in ('B','D') else p.chords).split()]


def ballad(s, bar, h, following, section, energy):
    root, steps = h
    t0 = bar * s.bar
    p = s.p
    j = p.pulse
    even = bar % 2 == 0
    end = bar % 8 == 7
    jazz = s.family == '轻爵士'
    if jazz:
        comp = (((0,1.5,3),(.5,2,3.5)), ((0,2.66),(1,2.66)),
                ((0,1.66,2.5),(.66,2)), ((0,1.66),(0,2.66,3.66)),
                ((0,1.5,2.5),(.5,2,3.5)), ((0,2.66),(.66,2)))
    else:
        comp = (((0,2.5),(0,1.5,3.5)), ((0,),(0,2.66)),
                ((0,.75,2.5),(.5,1.75,3)), ((0,1.5),(0,2.5)),
                ((0,2.5),(.5,2)), ((0,),(0,3.25)))
    keys = voicing(root, steps, 50 + j%4)
    attacks = comp[j][bar%2]
    if energy < .69 or end:
        attacks = (0,)
    for index, a in enumerate(attacks):
        length = (attacks[index+1] if index+1<len(attacks) else s.bar) - a
        for n, pitch in enumerate(keys):
            if a>0 and (n+bar)%4==0:
                continue
            delay = .011*n + s.rng.uniform(-.011,.011)
            s.note(p.keys,pitch,t0+a+delay, length*(.78 if not index else .56),
                   (.115 if not index else .089)*(.9+.1*energy), pan=(n-2)*.17,wet=.34)
    bass = 34 + (root-34)%12
    nxt = 34 + (following[0]-34)%12
    fifth = bass+7 if bass<41 else bass-5
    bass_patch = 'upright' if jazz else 'bass'
    if s.bar == 3:
        bass_line = [(0,bass,1.42),(2,fifth,.81)]
    elif jazz and j in (0,4):
        bass_line = [(0,bass,1.14),(1.5,bass,.41),(2,fifth,1.13),(3.5,fifth,.38)]
    elif jazz and j in (1,3):
        third = tone(root,steps,bass+4)
        bass_line = [(0,bass,.86),(1,third,.82),(2,fifth,.89),(3,nxt+(-1 if nxt>bass else 1),.81)]
    elif jazz:
        bass_line = [(0,bass,1.65),(2,fifth,1.4)]
    else:
        second = (2.5,2.66,1.75,1.5,2.5,3.25)[j]
        bass_line = [(0,bass,second-.3),(second,fifth if even else bass,3.86-second)]
    for a,pitch,length in (bass_line if energy>.7 else [(0,bass,2.28)]):
        s.note(bass_patch,pitch,t0+a+.012,length,.224 if jazz else .199,wet=.05)

    # Brushed jazz, samba, half-time backbeat or swung eighths.
    if jazz:
        bossa = j in (0,4)
        for a in ((0,1.5,2,3.5) if bossa else (0,)):
            s.beat_hit('kick',t0+a,.109*energy)
        for a in ((.5,2.5,3) if bossa else ((1,2) if s.bar==3 else (1,3))):
            x = t0+a+s.rng.uniform(.007,.021)
            s.beat_hit('brush',x,.049*energy,.13)
            if bar%4!=2:
                s.beat_hit('rim',x,.089*energy if bossa else .042*energy,.13)
        for a in range(s.bar):
            s.beat_hit('ride',t0+a,.013*energy,.41)
            if a%2 or bossa:
                s.beat_hit('shake',t0+a+(.51 if bossa else .667),.021*energy,-.4)
    else:
        if energy>.68:
            for a in LOFI_KICK[j][bar%2]:
                s.beat_hit('kick',t0+a,.235 if a==0 else .161)
            for a in ((2,) if j==5 else ((1,2) if s.bar==3 else (1,3))):
                s.beat_hit('snare',t0+a+.03,.128,.019)
                if j in (0,2,4):
                    s.beat_hit('rim',t0+a+.02,.069,.12)
        for a in range(s.bar):
            s.beat_hit('hat',t0+a+.004,.029*energy,.32)
            if energy>.7 and (a+j+bar)%4:
                s.beat_hit('shake',t0+a+.535+(j%3)*.037,.034*energy,-.32)
    if end:
        for i in range(3):
            s.beat_hit('brush',t0+s.bar-1+i/3,.029+i*.007,-.15)
        return
    if section == 'C' and not even:
        return
    lead(s,t0,bar,h,section,energy)


def lead(s, t0, bar, harmony, section, energy):
    p = s.p
    j = p.pulse
    root, steps = harmony
    pattern = RHYTHMS[j][bar%2]
    if section in ('B','D'):
        pattern = RHYTHMS[(j+2)%6][(bar+1)%2]
    if energy < .69:
        pattern = pattern[:2]
    if bar%4==3:
        pattern = pattern[:1]
    cells = [a for a in pattern if a < s.bar]
    for i,a in enumerate(cells):
        # Sequence, reverse and answer the motif instead of repeating a loop.
        k = (bar%4)*4 + i
        if section in ('B','D'):
            k = 15-k
        offset = p.shape[k%16]
        if offset is None:
            continue
        key = 60 + offset
        if bar%8 >= 4:
            key += (3 if j%2 else -3)
        if section in ('B','D'):
            key += 3
        pitch = tone(root,steps,key)
        delay = s.rng.uniform(.006,.031)
        until = cells[i+1] if i+1<len(cells) else s.bar
        hold = max(.22,(until-a)*(.9 if p.voice in ('flute','horn') else .81))
        s.note(p.voice,pitch,t0+a+delay,hold,.146+.039*energy,pan=.075,wet=.48)
        if section in ('A2','D') and i==0:
            s.note('tine',tone(root,steps,key-5),t0+a+delay+.012,hold,.062,pan=-.185)


def electronic(s, bar, h, section, energy):
    t0 = bar*s.bar
    p = s.p
    j = p.pulse
    root,steps=h
    bass = 34 + (root-34)%12
    keys=voicing(root,steps,51)
    safe = bar%8==7 or section=='C'
    kick = ((0,1,2,3),(0,1.5,2.75),(0,1.5,3),(0,1,2,3),
            (0,.75,2.5),(0,2))[j]
    for a in kick:
        if not safe or a==0:
            s.beat_hit('kick',t0+a,.234*energy)
    if not safe:
        accents = ((1,3),(1,3),(2,4),(1,3),(1,3),(1,3))[j]
        for a in accents:
            s.beat_hit('snare',t0+a+.009,.107*energy,.15)
            if j==5:
                s.beat_hit('brush',t0+a+.032,.071,-.17)
        for i in range(s.bar):
            s.beat_hit('hat',t0+i+.5,.037*energy,.15)
            if (j+i+bar)%3==0:
                s.beat_hit('shake',t0+i+.75,.019*energy,-.37)
    if j in (0,3,5) and not safe:
        low = [(a+.5,bass if a%3!=2 else bass+7,.48) for a in range(s.bar)]
    else:
        low = [(0,bass,1.35),(2.5,bass+7 if bar%2==0 else bass,1.27)]
    for a,n,d in low:
        s.note('bass',n,t0+a,d,.169,wet=.04)
    for i,n in enumerate(keys):
        s.note(p.keys,n,t0-.14,s.bar-.29,.096,pan=(i-1.5)*.31,wet=.43)
        if j in (1,2) and not safe:
            s.note(p.keys,n,t0+2.5,.89,.063,pan=(1.5-i)*.29,wet=.38)
    if safe and bar%2:
        return
    for i,k in enumerate(ARP[j]):
        if safe and i%2:
            continue
        if j==4 and i not in (0,3,6):
            continue
        if j==3 and i%2==0:
            continue
        position = (k+int(bar%4>=2)+int(section=='B'))%len(keys)
        n = keys[position]+12
        at = t0+i*.5 + (.067 if i%2 and j in (1,4) else 0)
        volume = (.108 if j!=4 else .092) * (1 if i%2==0 else .77)
        s.note(p.voice,n,at,.36 if j in (0,1,2) else .77,volume,pan=.35*(-1)**i,wet=.44)
    if section not in ('C', 'A') and bar%2==0:
        pitch = p.shape[(bar//2)%len(p.shape)]
        if pitch is not None:
            s.note('flute' if j in (0,5) else 'tine',tone(root,steps,60+pitch),
                   t0+.75,2.3,.094,pan=-.18,wet=.55)


def suspended(s, bar, h, section, energy):
    p = s.p
    j = p.pulse
    root,steps=h
    t0 = bar*s.bar
    meditative = s.family=='冥想静心'
    keys=voicing(root,steps,48 + j%4)
    bass = 34 + (root-34)%12
    if meditative and j in (0,5):
        bass = (38 if j==0 else 39)
    for i,n in enumerate(keys):
        s.note(p.keys,n,t0-.39+i*.033,s.bar+.17,.122,
               pan=(-1)**i * (.23+.115*i),wet=.60)
    s.note('velvet',bass,t0-.26,s.bar+.32,.161,wet=.18)
    if not meditative and section!='C':
        if j in (2,5):
            for i,k in enumerate(ARP[j]):
                if i*.5 >= s.bar or (i+bar)%5==0:
                    continue
                s.note('pluck',keys[k%len(keys)]+12,t0+.5*i,.49,.064,
                       pan=.5*np.sin(t0+.4*i),wet=.65)
        elif bar%2==0:
            s.note('sky',keys[-1]+12,t0,s.bar*1.1,.046,pan=.32,wet=.78)
    if bar%8==7:
        return
    if section=='C' and bar%2==1:
        return
    cells = (
        ((.0,2.66),(.5,)), ((.5,2.5),(0,1.5,3)), ((.33,1.66),(0,2.5)),
        ((0,1.5,2.5),(.5,)), ((.0,2.66),(.5,1.5)), ((0,2,3.5),(1,2.5))
    )[j][bar%2]
    if meditative:
        cells = cells[:1] if j in (0,5) or bar%4 in (1,2) else cells[:2]
    if meditative and j==0 and bar%2:
        return
    for i,a in enumerate(cells):
        if a>=s.bar:
            continue
        idx = (bar%8)*2+i
        offset=p.shape[15-idx if section=='B' else idx]
        if offset is None:
            continue
        pitch=tone(root,steps,60+offset+(4 if section=='A2' else 0))
        if p.voice=='bowl':
            pitch-=12
        length = (4.2 if meditative else 1.75) if len(cells)==1 else 1.48
        level = .124 if p.voice not in ('glass','bowl') else .092
        s.note(p.voice,pitch,t0+a+.08,length,level*(.78+.22*energy),
               pan=.27*np.sin(.885*bar+.75*i),wet=.82)
        if i==0 and section in ('A2','D'):
            s.note('tine',keys[bar%len(keys)],t0+a+.77,1.38,.075,pan=.37,wet=.72)


def render(family,piece):
    sections = max(4,math.ceil(103*piece.bpm/(8*piece.meter*60)))
    form = {
        4: ('A','B','C','A2'),
        5: ('A','A2','B','C','A2'),
        6: ('A','B','A2','C','D','A2'),
        7: ('A','A2','B','C','D','A2','A'),
    }[sections]
    s = Studio(family,piece,len(form)*8)
    chords = [h for section in form for h in harmony_piece(piece,section)]
    for bar,h in enumerate(chords):
        section = form[bar//8]
        energy = dict(A=.81,A2=.99,B=.94,C=.63,D=1.)[section]
        if family in ('Lo-fi 节拍','轻爵士'):
            ballad(s,bar,h,chords[(bar+1)%len(chords)],section,energy)
        elif family=='极简电子':
            electronic(s,bar,h,section,energy)
        else:
            suspended(s,bar,h,section,energy)
    return s.finish()
