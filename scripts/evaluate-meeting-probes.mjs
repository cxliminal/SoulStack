// A controlled regression set, separate from natural meeting audio. Labels
// never leave this evaluator. Each business set uses a fixed list of hints.
// macOS synthesis writes only to a private temporary directory.
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { nameProbes, nameResult, nameVocabulary, shortNameVocabulary } from './meeting-name-probes.mjs'
import { measuredQuantities } from '../shared/speech-numbers.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { mediaTools } from '../server/media/tools.mjs'
import { speechDir, speechStatus } from '../server/speech-models.mjs'
import { precisionDir } from '../server/speech-precision-pack.mjs'
import { scoreCharacters } from './evaluate-meeting.mjs'
import { numberProbes, numberHit } from './meeting-number-probes.mjs'
import { replayCaptions, pcmFrames } from './evaluate-captions.mjs'

const exec = promisify(execFile)
const voices = ['Tingting', 'Eddy (Chinese (China mainland))', 'Flo (Chinese (China mainland))', 'Tingting']
const rates = [182, 192, 175, 210]
export { terms as probeTerms }
const terms =
  'SoulStack\nGitHub\nDocker\n向量数据库\n知识图谱\n灰度发布\n自动同步\n缓存命中率\n首字延迟\n压力测试\n语音识别\n逐字稿\n时间戳\n实时字幕\n说话人\n离线模式\n传感器\n发版\n测试工程师\n联调\n张老师\n开源社区\n检索系统\n依赖升级'
const phrases = [
  ['今天讨论向量数据库和语音识别，先不用调整模型。', '向量数据库 语音识别', '不', ''],
  ['请陈工在周三下午三点提交技术评审材料，预算上限五万元。', '技术评审', '提交', '周三 三点 五万元'],
  ['先把知识图谱接到检索系统，暂时不要开启自动同步。', '知识图谱 检索系统 自动同步', '不要', ''],
  ['请在六月十八号交付一百二十套传感器，不能提前发货。', '传感器', '不能', '六月 十八号 一百二十套'],
  ['缓存命中率和首字延迟都要在本机测，周五开会。', '缓存命中率 首字延迟', '本机', '周五'],
  ['这次订单有四百八十件，单价七十三元，不含运费。', '单价 运费', '不含', '四百八十件 七十三元'],
  ['下周一上午九点开会，十一点结束，预计二十六人参加。', '', '', '周一 九点 十一点 二十六人'],
  ['实时字幕不用上传，逐字稿要保留时间戳和说话人。', '实时字幕 逐字稿 时间戳 说话人', '不用', ''],
  ['先做灰度发布，再做压力测试，没有通过就回滚。', '灰度发布 压力测试 回滚', '没有', ''],
  ['今天不发版，明天再发，第一批只有十八台设备。', '发版 设备', '不发', '十八台'],
  ['库存是三百件，不是一百件，配送需要五天。', '库存 配送', '不是', '三百件 一百件 五天'],
  ['开源社区已经完成了依赖升级，接下来要验证离线模式。', '开源社区 依赖升级 离线模式', '', ''],
  ['别把周四的演示改到周五，客户只能参加下午两点那一场。', '演示', '别把', '周四 周五 两点'],
  ['把这段录音导入 SoulStack，校对完成以后再导出。', 'SoulStack 校对', '', ''],
  ['这个项目下一步要对接 GitHub 和 Docker，先由技术组验证。', 'GitHub Docker', '', ''],
  [
    '下个月的产品评审定在七月九号，项目经理和测试工程师都要到场。',
    '产品评审 项目经理 测试工程师',
    '',
    '七月 九号',
  ],
  ['项目暂停。', '', '暂停', ''],
  ['不要。', '', '不要', ''],
  ['不批准。', '', '不批准', ''],
  ['可以继续。', '', '可以继续', ''],
  ['服务的响应时间降低了十五秒，最多还需要四天联调。', '响应时间 联调', '', '十五秒 四天'],
  ['订金一千八百元，尾款三千两百元，月底结清。', '订金 尾款', '', '一千八百元 三千两百元'],
  ['会后发给张老师，预算改成八万元，原来是九万元。', '张老师 预算', '', '八万元 九万元'],
  ['下周二培训六十人，每人一台电脑，下午四点签到。', '培训 签到', '', '周二 六十人 一台 四点'],
]

// A second set stresses quantities that can change business decisions,
// combinations of clock hours and minutes, and mixed-language tool names.
const extended = [
  [
    '合同总额是四十六万元，首款十二万元，余款三十四万元。',
    '合同 首款 余款',
    '',
    '四十六万元 十二万元 三十四万元',
  ],
  ['本期收到一万零五百元，退款两千元。', '退款', '', '一万零五百元 两千元'],
  ['差旅费从六千七百元降到五千三百元。', '差旅费', '', '六千七百元 五千三百元'],
  ['材料费三点五万元，服务费一点八万元。', '材料费 服务费', '', '三点五万元 一点八万元'],
  ['利润率从百分之十二点五提高到百分之十五。', '利润率', '', '百分之十二点五 百分之十五'],
  ['财务先核对报价，一共是九万六千八百元。', '财务 报价', '', '九万六千八百元'],
  ['每件成本八十元，批发价是一百零二元。', '成本 批发价', '', '八十元 一百零二元'],
  ['毛利率不低于百分之二十二，预算不得超过十五万元。', '毛利率 预算', '不低于 不得', '百分之二十二 十五万元'],
  ['原定周一下午三点半，现改成周四上午十点。', '', '', '周一 三点半 周四 十点'],
  ['下周二上午九点十五分集合，十一点半解散。', '', '', '周二 九点十五分 十一点半'],
  ['周三晚上七点开始培训，提前十分钟签到。', '培训 签到', '', '周三 七点 十分钟'],
  ['合同在二月二十八号到期，三月一号续签。', '合同 续签', '', '二月 二十八号 三月 一号'],
  ['第一批四月十五号到仓，第二批五月十六号到仓。', '', '', '四月 十五号 五月 十六号'],
  ['端午节前的安排，六月九号周五完成盘点。', '端午节 盘点', '', '六月 九号 周五'],
  ['最迟十二月三十一号下午五点前交给财务。', '财务', '', '十二月 三十一号 五点'],
  ['本周六下午两点四十分开会，预计四十分钟。', '', '', '周六 两点四十分 四十分钟'],
  ['华南仓需要二百四十件，华北仓需要三百一十件。', '华南仓 华北仓', '', '二百四十件 三百一十件'],
  ['今天发了六辆车，明天还要再调两辆。', '', '', '六辆 两辆'],
  ['有三套设备没到货，另外二十台正在调试。', '设备 调试', '没到货', '三套 二十台'],
  ['这批有八十人报名，现场只有六十五人。', '报名 现场', '', '八十人 六十五人'],
  ['不要删除现有配置，也别重启数据库。', '配置 数据库', '不要删除 别重启', ''],
  ['目前不能公开报价，客户暂时没有确认。', '报价 客户', '不能 没有', ''],
  ['先别签字。', '', '别签字', ''],
  ['我不同意。', '', '不同意', ''],
  ['下周请林工升级 TypeScript，再排查兼容性问题。', 'TypeScript 兼容性', '', ''],
  ['服务端继续使用 PostgreSQL，缓存还是用 Redis。', 'PostgreSQL Redis', '', ''],
  ['先把接口文档发到 GitHub，然后再更新 Docker 镜像。', 'GitHub Docker 镜像', '', ''],
  ['今天要演示 SoulStack 的录音功能和离线搜索。', 'SoulStack 录音 离线搜索', '', ''],
  ['客户端用 React，服务端先不换框架。', '客户端 React 服务端', '不换', ''],
  ['请把新的 API 接到测试环境，不能影响线上业务。', 'API 测试环境 线上业务', '不能', ''],
  ['让测试组确认一下 WiFi 信号和蓝牙连接。', '测试组 WiFi 蓝牙', '', ''],
  ['确认一下 USB 接口，先换线再测试。', 'USB 接口', '', ''],
]
const glossary =
  'GitHub Docker SoulStack TypeScript PostgreSQL Redis React API WiFi USB 上海分部 杭州分部 差旅费 毛利率 端午节 兼容性 华南仓 华北仓 林工 蓝牙 测试环境 离线搜索 开票 笔记本'
    .split(' ')
    .join('\n')
const additionalVoices = ['Tingting', 'Grandpa', 'Sandy', 'Reed', 'Shelley', 'Rocko', 'Flo', 'Eddy'].map(
  (voice) => (voice === 'Tingting' ? voice : voice + ' (Chinese (China mainland))'),
)

// Minimal pairs, separate from the general measurement probes. Always
// include both readings in the same voice at the same rate. No hints.
export function toneProbes(held) {
  const lines = held
    ? [
        ['系统显示的剩余库存', '九件', '，请你去复核。'],
        ['上午的门票价格', '八元', '，学生可以半价。'],
        ['这次参加培训的员工', '六人', '，需要准备工牌。'],
        ['刚才确认的设备数量', '五台', '，颜色还没定。'],
        ['业务部的申请金额', '七万三千元', '，暂时不要批。'],
        ['仓库实际收到的套装', '三套', '，等会儿派车来拉。'],
        ['下个版本的测试周期', '四天', '，上线还要等通知。'],
        ['合同里写的总价', '二万元', '，请抄送财务。'],
        ['刚刚通知我的出发时间', '九点', '，请准时集合。'],
      ]
    : [
        ['财务核实过了，预算一共', '九万元', '。'],
        ['按照新的标准，补贴金额', '六元', '，请按时发放。'],
        ['本次会议参加的人数', '三人', '，还有人要请假。'],
        ['上个月的实际开支', '五万两千元', '，没有超预算。'],
        ['货车总数', '八辆', '，全都停在停车场。'],
        ['这周采购的显示器', '六台', '，仓库已经收到了。'],
        ['领导给的准备时间', '七天', '，我们周末也得干。'],
        ['这个月的新增用户', '二万人', '，比预期少。'],
        ['财务给的预付款', '九万六千八百元', '，确认后发货。'],
      ]
  const speak = held ? ['Eddy', 'Grandpa', 'Rocko', 'Shelley'] : ['Tingting', 'Sandy', 'Flo', 'Reed']
  const offsets = held ? [0, 1, 2] : [0, 2]
  const rows = []
  for (const [i, [start, number, end]] of lines.entries()) {
    const style = (held ? [0, 1, 2, 3, 4, 5, 6, 7, 9] : [0, 2, 3, 4, 5, 6, 7, 8, 9])[i]
    for (const delta of offsets) {
      const v = (style + delta) % 4
      const name = speak[v]
      const voice = name === 'Tingting' ? name : name + ' (Chinese (China mainland))'
      const rate = held ? [162, 192, 216, 237][(v + Math.floor(style / 2)) % 4] : [182, 196, 202, 188][v]
      for (const digit of ['是', '十'])
        rows.push({
          voice,
          rate,
          test: [start + digit + number + end, '', '', digit === '是' ? number : '十' + number],
        })
    }
  }
  return rows
}

// A third text set used once for confirmation after the low-register
// change. Same eight macOS voices, new contexts and speaking rates.
export function confirmationProbes() {
  const contexts = [
    ['保修合同的尾款', '七万元', '，这笔钱要单独列。'],
    ['每条生产线的工时', '六小时', '，中间可以轮休。'],
    ['下次评审暂定的开始时间', '八点', '，日程稍后发。'],
    ['今天准备寄出的包裹', '三件', '，地址我核对过。'],
    ['分公司实际出差的同事', '四人', '，其余同事线上参加。'],
    ['本月要交付的电梯', '二台', '，验收文件还没签。'],
    ['预计从下单到收货', '九天', '，有变化随时联系。'],
    ['刚刚查到的差额', '五万八千元', '，请再算一次。'],
  ]
  return contexts.flatMap(([a, n, b], i) =>
    [0, 1, 4, 5].flatMap((k, j) => {
      const voice = additionalVoices[(i + k) % 8]
      const rate = [158, 179, 211, 228][(Math.floor(i / 2) + j) % 4]
      return ['是', '十'].map((s) => ({ voice, rate, test: [a + s + n + b, '', '', s === '是' ? n : s + n] }))
    }),
  )
}

const clean = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
const list = (s) => s.split(' ').filter(Boolean)
const quantitiesIn = (s) => measuredQuantities(s, { wholeClocks: true })
const negatives = (s) => (s.match(/[不别无非未否没勿]/gu) || []).join('')
function containsTerm(heard, term) {
  const word = clean(term)
  if (!/^[a-z0-9]+$/.test(word)) return clean(heard).includes(word)
  // A P I and Wi-Fi are valid spellings. RAPID cannot count as API.
  const pattern = '(?<![a-z0-9])' + [...word].join('[\\s.-]*') + '(?![a-z0-9])'
  return new RegExp(pattern, 'iu').test(heard.normalize('NFKC'))
}
function matchSequence(expected, actual) {
  let prior = new Uint16Array(actual.length + 1)
  for (const key of expected) {
    const next = prior.slice()
    for (let j = 1; j <= actual.length; j++) {
      const hit = key === actual[j - 1]
      next[j] = Math.max(next[j - 1], prior[j], hit ? prior[j - 1] + 1 : 0)
    }
    prior = next
  }
  return prior.at(-1)
}
export function scorePhrase([label, names, required, figures], heard) {
  const matches = (items) => [items.filter((term) => containsTerm(heard, term)).length, items.length]
  const quantities = quantitiesIn(heard)
  const critical = list(required)
  const expected = list(figures)
  // Match complete measurements in sequence. A clock time counts as
  // one fact, and a reversed deposit and balance cannot get full credit.
  const facts = expected.map((figure) => {
    const keys = quantitiesIn(figure)
    if (keys.length !== 1) throw Error('请按单个数量或完整时刻标注')
    return keys[0]
  })
  return {
    ...scoreCharacters(label, heard),
    terms: matches(list(names)),
    numbers: [matchSequence(facts, quantities), expected.length],
    critical: negatives(label) === negatives(heard) ? matches(critical) : [0, critical.length],
  }
}

// Report a warning separately. A disputed figure is still an error when
// the main reading is wrong. Speaker warnings don't count as numeric review.
export function scoreProbe(test, { segments }, target) {
  const heard = segments.map((s) => s.text).join('')
  const score = scorePhrase(test, heard)
  if (target) score.numbers = [Number(numberHit(target, test[0], heard)), 1]
  const warned = segments.some((row) =>
    /数字待复核|数量单位待复核|时间待复核|编号待复核/u.test(row.reviewReason || ''),
  )
  return {
    ...score,
    numberWarning: Number(warned),
    missedWithoutWarning: Number(!warned && score.numbers[0] < score.numbers[1]),
  }
}

// Require the entire sequence. An extra letter or a missing leading zero
// fails even when all the other characters are correct.
export function spellingHit(mode, reference, actual) {
  const mixed = mode.startsWith('--mixed')
  function symbols(text) {
    const lower = text.normalize('NFKC').toLowerCase()
    if (mixed) return lower.replace(/[^a-z]/gu, '')
    return lower
      .replace(/[零〇幺一二三四五六七八九]/gu, (v) =>
        v === '幺' ? '1' : v === '〇' ? '0' : String('零一二三四五六七八九'.indexOf(v)),
      )
      .replace(/[^0-9a-z十百千万亿]/gu, '')
  }
  return !!symbols(reference) && symbols(reference) === symbols(actual)
}

// Count each quantity or product at most once, in the original order.
// In the control group a plausible product heard instead of the spoken
// name is an extra. Warnings and alternative readings never earn credit.
export function businessResult(item, data, terms) {
  const { phrase, kind, test } = item
  const text = data.segments.map((s) => s.text).join(' ')
  const score = scoreProbe([phrase, '', '', ''], data)
  const quantity = test === 'quantity'
  const tokens = quantity ? quantitiesIn : (s) => s.toLowerCase().match(/[a-z]+/gu) || []
  const expected = tokens(phrase)
  const actual = tokens(text)
  const hits = matchSequence(expected, actual)
  const names = new Set(terms.toLowerCase().split('\n'))
  const hintedExtra = quantity
    ? 0
    : actual.filter((word) => names.has(word) && !expected.includes(word)).length
  return {
    ...score,
    [quantity ? 'numbers' : 'terms']: [hits, expected.length],
    missedWithoutWarning: Number(quantity && !score.numberWarning && hits < expected.length),
    hit: hits === expected.length && hits === actual.length,
    extra: actual.length - hits,
    hintedExtra,
    group: test,
    kind,
  }
}
function groupScore(rows) {
  const groups = {}
  for (const row of rows) {
    for (const key of [row.group, row.group + '-' + row.kind]) {
      const total = (groups[key] ??= {
        phrases: 0,
        hits: 0,
        expected: 0,
        extra: 0,
        hintedExtra: 0,
        missedWithoutWarning: 0,
      })
      total.phrases++
      const [hit, n] = row.group === 'quantity' ? row.numbers : row.terms
      total.hits += hit
      total.expected += n
      for (const k of ['extra', 'hintedExtra', 'missedWithoutWarning']) total[k] += row[k]
    }
  }
  return groups
}

function sum(rows) {
  const total = (fn) => rows.reduce((n, r) => n + fn(r), 0)
  const hits = (key) => [total((r) => r[key][0]), total((r) => r[key][1])]
  const errors = total((r) => r.errors)
  const referenceChars = total((r) => r.referenceChars)
  return {
    phrases: rows.length,
    ...(rows[0].hintedExtra !== undefined && { business: groupScore(rows) }),
    ...(rows[0].unrelatedName !== undefined && {
      introducedInControls: total((r) => (r.group === 'controls' ? r.unrelatedName : 0)),
      wrongNameInMentions: total((r) => (r.group === 'mentions' ? r.unrelatedName : 0)),
      onlyInAlternatives: total((r) => r.recoveredName),
    }),
    ...(rows[0].group && {
      complete: Object.fromEntries(
        [...new Set(rows.map((r) => r.group))].map((group) => {
          const subset = rows.filter((r) => r.group === group)
          return [group, [subset.filter((r) => r.hit).length, subset.length]]
        }),
      ),
    }),
    errors,
    referenceChars,
    cer: +((100 * errors) / referenceChars).toFixed(2),
    terms: hits('terms'),
    numbers: hits('numbers'),
    critical: hits('critical'),
    phrasesWithNumberWarning: total((r) => r.numberWarning),
    phrasesWithMissedNumberAndNoWarning: total((r) => r.missedWithoutWarning),
  }
}

if (import.meta.main) {
  const mode = process.argv[2]
  const render = mode === '--fixtures'
  const business = mode === '--business'
  const short = ['--homophones', '--homophones-plain'].includes(mode)
  const names = short || ['--names', '--names-plain'].includes(mode)
  const spelling = ['--mixed', '--mixed-plain', '--letters', '--opposed'].includes(mode)
  const numbers = numberProbes(mode, additionalVoices)
  if (
    process.argv.length > 3 ||
    (mode &&
      !numbers &&
      !spelling &&
      !names &&
      !business &&
      !render &&
      !['--extended', '--tones', '--tones-validation', '--tones-confirm'].includes(mode))
  )
    throw Error(
      '用法 npm run speech:probes -- [--extended|--tones|--tones-validation|--tones-confirm|--codes|--serials|--estimates|--mixed|--mixed-plain|--letters|--opposed|--names|--names-plain|--homophones|--homophones-plain|--business|--fixtures]',
    )
  const extra = mode === '--extended'
  const tones = mode?.startsWith('--tones')
  const cases =
    (names ? nameProbes(short) : spelling || business ? [] : numbers) ??
    (mode === '--tones-confirm'
      ? confirmationProbes()
      : tones
        ? toneProbes(mode === '--tones-validation')
        : (extra ? extended : phrases).map((test, i) => {
            const group = Math.floor(i / 8)
            const voice = extra ? additionalVoices[(i * 5 + group) % 8] : voices[i % 4]
            const rate = extra ? [162, 180, 208, 188][(i + group) % 4] : rates[i % 4]
            return { voice, rate, test }
          }))
  const [{ ffmpegDir }, status] = await Promise.all([mediaTools(), speechStatus()])
  if (!status.ready || !ffmpegDir || process.platform !== 'darwin')
    throw Error('需要 macOS、本机语音模型和 FFmpeg。')
  if ((render || spelling || business) && !status.precision)
    throw Error('生成此组录音需要本机高精度包中的 Python 环境。')
  const ffmpeg = join(ffmpegDir, 'ffmpeg')
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-phrases-'))
  const worker = render ? null : createSpeechWorker()
  let keep = false
  const live = [],
    saved = []
  try {
    let vocabulary = extra ? glossary : terms
    if (tones || numbers) vocabulary = ''
    if (names) vocabulary = mode.endsWith('-plain') ? '' : short ? shortNameVocabulary : nameVocabulary
    const options = {
      language: 'zh-en',
      speakers: names ? 0 : 1,
      terms: vocabulary,
      review: status.review,
      precision: status.precision,
      events: status.events,
      fireRed: status.fireRed,
    }
    if (spelling || business) {
      const { stdout } = await exec(join(precisionDir(speechDir()), 'python/bin/python3.13'), [
        '-I',
        '-B',
        '-S',
        fileURLToPath(
          new URL(business ? './meeting-business.py' : './meeting-spelling-probes.py', import.meta.url),
        ),
        business ? precisionDir(speechDir()) : mode,
        dir,
        ffmpeg,
      ])
      const { items, terms } = JSON.parse(stdout)
      options.terms = terms
      for (const item of items) {
        const { wav, test, group } = item
        const input = join(dir, wav)
        const score = (data) => {
          if (business) return businessResult(item, data, terms)
          const heard = data.segments.map((r) => r.text).join('')
          return { ...scoreProbe(test, data), group, hit: spellingHit(mode, test[0], heard) }
        }
        live.push(score(await replayCaptions(pcmFrames(input, ffmpeg), worker, options)))
        saved.push(score(await worker.run({ input, ffmpeg, options })))
      }
    }
    const aiff = join(dir, 'phrase.aiff')
    for (const [i, item] of cases.entries()) {
      const { test, voice, rate, pad, target } = item
      const input = join(dir, render ? 'probe' + String(i).padStart(2, '0') + '.wav' : 'phrase.wav')
      await exec('/usr/bin/say', ['-v', voice, '-r', String(rate), '-o', aiff, test[0]])
      await exec(ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-i',
        aiff,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-af',
        pad === 160 ? 'adelay=160:all=1,apad=pad_dur=0.82' : 'adelay=180:all=1,apad=pad_dur=0.8',
        '-y',
        input,
      ])
      if (render) continue
      const score = (data) => ({
        ...scoreProbe(test, data, target),
        ...(names && nameResult(item, data)),
      })
      live.push(score(await replayCaptions(pcmFrames(input, ffmpeg), worker, options)))
      saved.push(score(await worker.run({ input, ffmpeg, options })))
    }
    if (render) {
      const root = precisionDir(speechDir())
      await writeFile(join(dir, 'phrases.json'), JSON.stringify(cases.map((c) => c.test[0])))
      await writeFile(join(dir, 'terms.txt'), terms)
      await exec(join(root, 'python/bin/python3.13'), [
        '-I',
        '-B',
        '-S',
        fileURLToPath(new URL('./meeting-fixtures.py', import.meta.url)),
        root,
        dir,
      ])
      keep = true
      console.log(dir)
    } else console.log(JSON.stringify({ engine: status.engine, live: sum(live), saved: sum(saved) }, null, 2))
  } finally {
    worker?.close()
    if (!keep) await rm(dir, { recursive: true, force: true })
  }
}
