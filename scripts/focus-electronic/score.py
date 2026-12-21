"""SoulStack electronic suite. All pitches, rhythms and instrument patches are original.

Each miniature has two eight-bar harmony sections. Melody guides are an octave
contour in semitones relative to middle C. The arranger harmonises them against
the sounding chord. A dash marks a rest in the two-bar lead rhythm.
"""

from typing import NamedTuple


class Piece(NamedTuple):
    id: str
    title: str
    description: str
    bpm: int
    meter: int
    chords: str
    bridge: str
    shape: tuple
    keys: str
    voice: str
    pulse: int


SUITE = {
    'Lo-fi 节拍': [
        Piece('second-hand', '旧街唱片', '磁带电钢与微微拖拍的鼓点', 72, 4,
              'FM7 Em7 Am9 Am7 Dm9 G13 CM7 C7',
              'BbM7 Am7 Gm7 C9 FM7 Em7 Dm9 G13',
              (7, 9, 4, 0, 2, 4, None, 7, 5, 0, 4, 9, 7, 2, None, 0), 'tine', 'guitar', 0),
        Piece('catwalk', '猫步天台', '短促的拨弦，轻巧的切分和手鼓', 84, 4,
              'Dm9 G13 CM9 A7 Dm7 G13 Em7 A7',
              'FM7 Em7 Dm9 CM7 Bm7 E7 Am9 A7',
              (0, 4, 7, 12, 9, 5, 4, None, 9, 7, 2, 0, -3, 2, 4, None), 'reed', 'muted', 2),
        Piece('first-light', '早班电车', '低频脉冲托着钟琴和弦，带细小底噪', 78, 4,
              'EbM7 Dm7 Cm9 Bb6 AbM7 Bb9 Gm7 Cm7',
              'Fm9 Bb7 EbM7 AbM7 Dm7 G7 Cm9 Bb9',
              (10, 5, 3, 7, None, 2, 3, 5, 7, 3, 0, -2, 2, 3, 5, None), 'tine', 'vibes', 4),
        Piece('letters', '纸上蓝调', '温暖簧片键盘与带气息的独奏', 66, 4,
              'Am7 Em7 Dm9 G13 CM7 FM7 Bm7 E7',
              'Dm7 Em7 FM9 G6 Am7 G6 FM9 E7',
              (4, 0, None, 2, 4, 7, 4, 0, 2, 0, -3, -5, -3, 0, 4, None), 'reed', 'flute', 1),
        Piece('mint', '薄荷方糖', '木质敲击穿插在轻盈的三拍里', 74, 3,
              'AM9 C#m7 Bm7 E9 AM7 F#m7 Bm9 E13',
              'DM7 C#m7 F#m7 B9 Bm7 C#m7 DM7 E7',
              (1, 4, 9, 8, 4, 1, -1, 1, 4, 6, 4, 1, 8, None, 6, 4), 'muted', 'wood', 3),
        Piece('sepia', '暖褐色相册', '松弛的半拍底鼓与朦胧长音', 70, 4,
              'Gm9 EbM9 BbM7 F6 Gm9 F6 EbM7 D7',
              'Cm9 Dm7 EbM7 FM7 BbM7 Am7 Gm7 D7',
              (5, 2, -2, None, 0, 2, 5, 7, 10, 7, 5, 2, 3, 0, -2, None), 'tine', 'velvet', 5),
    ],
    '轻爵士': [
        Piece('citrus', '柑橘苏打', '电钢的波萨诺瓦切分与松弛吉他', 92, 4,
              'CM9 Am7 Dm9 G13 Em7 A7 Dm9 G9',
              'Gm7 C9 FM7 Fm6 Em7 A7 Dm7 G13',
              (7, 9, 7, 4, 5, None, 2, 4, 9, 12, 11, 7, 5, 4, 2, -1), 'guitar', 'tine', 0),
        Piece('platform', '月台晚风', '绒面电钢琴、颤音琴与轻扫鼓刷', 78, 4,
              'BbM7 Gm9 Cm9 F13 Dm7 G7 Cm9 F7',
              'EbM7 Edim Dm7 G9 Cm9 F7 Bb6 F13',
              (2, 5, 9, 10, 7, 2, 3, -2, 0, 2, 5, 7, 5, 0, -2, None), 'tine', 'vibes', 1),
        Piece('soft-steps', '旋梯上的光', '爵士华尔兹，旋律轻轻绕过低音提琴', 88, 3,
              'G6 Bm7 C6 D13 G6 Em9 Am7 D7',
              'C6 B7 Em7 A9 Am9 D7 G6 D9',
              (11, 9, 7, 4, 2, -1, 0, 4, 5, 9, 7, None, 11, 7, 2, -1), 'tine', 'flute', 2),
        Piece('twelve', '午夜十二格', '慢摇摆、深色贝斯与簧片蓝调', 73, 4,
              'F9 Bb9 F9 F9 Bb13 Bb9 F9 D7',
              'Gm9 C13 Am7 D7 Gm7 C9 F6 C13',
              (0, 3, 5, None, 7, 5, 0, -3, 0, 2, 3, 5, 9, 7, 5, None), 'tine', 'reed', 3),
        Piece('terrace', '露台午茶', '尼龙弦问答与近距离电钢', 96, 4,
              'DM7 Bm7 Em9 A9 F#m7 B7 Em7 A13',
              'Am7 D7 GM9 Gm6 F#m7 B9 Em9 A13',
              (6, 9, 13, 9, 6, 4, 6, 2, -3, 1, 2, 6, None, 4, 1, 2), 'tine', 'guitar', 4),
        Piece('beyond', '灯下还有一页', '稀疏的鼓刷，电贝斯和微暗圆号', 64, 4,
              'Cm9 F13 BbM7 Gm7 EbM7 Dm7 Cm9 G7',
              'Fm7 Bb9 EbM7 AbM7 Dm7 G7 Cm9 C7',
              (3, 2, 0, None, -2, 3, 5, 7, 5, 2, -2, -5, 0, -2, 0, None), 'tine', 'horn', 5),
    ],
    '太空氛围': [
        Piece('aurora', '极光漫游', '宽阔的弦波与缓慢闪动的泛音', 58, 4,
              'Dadd Dadd AM9 AM9 F#m7 F#m7 DM7 E6',
              'Bm7 Bm7 F#m9 F#m9 AM7 C#m7 DM7 E6',
              (9, 4, 2, 6, 13, 9, 8, 4, 6, 4, None, 1, 2, 6, 9, 4), 'sky', 'glass', 0),
        Piece('l1', '引力平衡点', '低沉的合成器缓缓漂移，间有电流颗粒', 52, 4,
              'Cm9 Cm9 AbM7 AbM7 EbM9 EbM9 Bb6 Bb6',
              'Fm9 Fm9 AbM7 Cm7 Bb6 Bb6 Gm7 Gm7',
              (0, -2, 3, 7, None, 3, 0, -5, -2, 0, 5, 7, 10, 7, 3, None), 'velvet', 'reed', 1),
        Piece('perseid', '英仙座流星', '短促的脉冲掠过铺开的云层', 74, 4,
              'EM7 EM7 Badd Badd C#m7 G#m7 AM7 AM7',
              'F#m7 AM7 EM9 EM7 C#m7 Badd AM7 Badd',
              (4, 8, 11, 15, 11, 8, 4, -1, 3, 6, 11, 13, 11, 6, 4, None), 'choir', 'pluck', 2),
        Piece('lagoon', '深蓝环礁', '缓慢起伏的声场与水滴状电钢琴', 62, 3,
              'GM9 GM9 DM7 DM7 Em7 Em7 Cadd Cadd',
              'Bm7 Bm7 Am9 Am9 GM7 DM7 Cadd Dadd',
              (7, 11, 9, None, 4, 2, -1, 0, 2, 7, 4, None, 0, 4, 7, 9), 'velvet', 'tine', 3),
        Piece('eclipse', '日食背面', '低音弦床之上，一线细长的独奏', 61, 4,
              'F#m9 F#m9 Dadd Dadd Bm7 Bm7 E6 E6',
              'AM9 AM9 C#m7 C#m7 Dadd Bm7 F#m9 E6',
              (1, -3, -6, -3, 1, 4, 8, 6, None, 4, 1, -1, -3, 1, None, 6), 'choir', 'flute', 4),
        Piece('rings', '土星环', '五拍循环里两道琶音交错而行', 82, 5,
              'Am9 Am9 FM7 FM7 CM9 CM9 Gadd Gadd',
              'Dm9 Dm9 Am9 Em7 FM7 CM9 Gadd Em7',
              (9, 7, 4, 0, 7, 4, None, 0, 2, 4, 9, 12, 7, 4, 2, None), 'sky', 'muted', 5),
    ],
    '冥想静心': [
        Piece('sand', '沙纹', '深远的颂钵与细微风声，几乎没有重拍', 50, 4,
              'Dsus Dsus Dadd Dadd Gadd Gadd Dsus Dsus',
              'Dadd Asus Dsus Dsus Gadd Gadd Dadd Dsus',
              (2, 9, None, 4, 2, -3, 2, None, 9, 4, None, 7, 4, 2, -3, None), 'velvet', 'bowl', 0),
        Piece('lotus', '莲叶初醒', '细密木音在宽缓的和声里浮起', 55, 4,
              'CM9 CM9 G6 G6 Am7 Am7 FM7 FM7',
              'Dm9 Dm9 Gadd Gadd CM9 CM9 G6 G6',
              (7, 9, 4, None, 2, 0, 4, 2, 7, 4, 0, -3, 2, None, 0, -5), 'sky', 'wood', 1),
        Piece('silk', '茧里的风', '长笛气流伴随安静、绵长的和弦', 57, 3,
              'Fadd Fadd BbM7 BbM7 Fadd Fadd Csus Csus',
              'Dm7 Dm7 BbM7 BbM7 Gm7 Csus Fadd Csus',
              (5, 9, 7, 0, None, 2, 5, 9, 12, 7, 5, 2, 0, None, 2, 5), 'choir', 'flute', 2),
        Piece('cove', '潮汐停泊', '圆润的玻璃钟声和微弱的水声起伏', 54, 4,
              'Gadd Gadd Cadd Cadd Dsus Dsus Gadd Gadd',
              'Em7 Em7 Cadd Cadd Gadd Gadd Dsus Dsus',
              (7, 2, 4, None, 9, 7, 4, 2, -5, None, 0, 4, 2, 7, 9, None), 'velvet', 'glass', 3),
        Piece('ritual', '茶室余温', '低音泛音、疏落的拨弦与空气感混响', 63, 4,
              'AM9 AM9 E6 E6 DM7 DM7 Aadd Aadd',
              'F#m7 F#m7 AM9 AM9 DM7 DM7 E6 E6',
              (9, 4, 6, 1, 4, None, -3, 1, 2, 4, 9, 11, 9, 6, 4, None), 'sky', 'guitar', 4),
        Piece('cloud', '云上长廊', '微颤的金属泛音与柔和的呼吸节奏', 53, 4,
              'Ebadd Ebadd Eb6 Eb6 AbM7 AbM7 Ebadd Ebadd',
              'Cm7 Cm7 AbM7 AbM7 Ebadd Ebadd Bbsus Bbsus',
              (3, 7, 10, None, 5, 3, 0, 3, 10, 12, None, 7, 3, -2, 0, None), 'choir', 'vibes', 5),
    ],
    '极简电子': [
        Piece('assembler', '汇编清晨', '精准四拍之上，短琶音左右应答', 104, 4,
              'Fm9 Fm9 DbM7 DbM7 AbM7 AbM7 Eb6 Eb6',
              'Bbm7 DbM7 Fm9 Fm9 AbM7 Cm7 DbM7 Eb6',
              (5, 0, -4, 0, 3, 5, 8, 0, 5, 3, 0, 8, 10, 3, 0, None), 'velvet', 'pluck', 0),
        Piece('binary', '二进制微光', '温和的断拍，合成器短音左右交替', 98, 4,
              'Am9 Em7 FM7 Gadd Am9 Em7 Dm7 Gadd',
              'CM9 CM9 G6 Am7 Dm7 FM7 Gadd Em7',
              (9, 12, 7, 4, None, 2, 4, 9, 7, 4, 0, -3, 0, 2, 4, None), 'tine', 'muted', 1),
        Piece('clockwork', '齿轮花园', '五拍轻鼓、木质敲击与圆润电子低音', 96, 5,
              'Em7 Em7 G6 G6 Am9 Am9 Bm7 Bm7',
              'Cadd Cadd Dadd Dadd Em7 Em7 Bm7 Bm7',
              (4, 7, 11, 4, 2, 7, 4, -1, 0, 4, 9, 2, -1, 4, 7, None), 'reed', 'wood', 2),
        Piece('reply', '回声端口', '轻量深屋节拍与拉长的电钢琴回声', 110, 4,
              'Bm7 Bm7 GM7 GM7 DM7 DM7 Aadd Aadd',
              'Em9 GM7 Bm7 Bm7 DM7 Aadd GM7 Aadd',
              (-1, 2, 6, 9, None, 6, 2, -1, 6, 9, 11, 6, 2, 1, -1, None), 'sky', 'tine', 3),
        Piece('thread', '平行线程', '细致的颗粒打击与交叉低音', 94, 4,
              'C#m9 C#m9 AM9 AM9 EM7 EM7 B6 B6',
              'F#m7 AM9 C#m7 C#m7 B6 G#m7 AM9 B6',
              (4, -1, 1, 4, 8, 6, 4, 1, 8, 11, 6, 3, 4, 1, -1, None), 'velvet', 'glass', 4),
        Piece('afterglow', '熄灯之前', '慢速合成波，模拟弦乐与轻柔拍手', 88, 4,
              'Gm7 Gm7 EbM7 EbM7 BbM7 BbM7 Fadd Fadd',
              'Cm9 Cm9 Dm7 Gm7 EbM7 EbM7 Fadd Fadd',
              (2, 5, 7, 10, 7, None, 2, -2, 3, 7, 10, 5, 3, 0, -2, None), 'choir', 'reed', 5),
    ],
}
