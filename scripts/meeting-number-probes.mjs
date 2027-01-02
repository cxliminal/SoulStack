// Labels for macOS offline speech probes. # expands to the phrase being
// scored. Never pass any of these strings to an ASR decoder as vocabulary.
import { measuredQuantities } from '../shared/speech-numbers.mjs'

const tickets = [
  ['这个工单的编号是#。', '零五幺七四幺六 零八七六七八二 四三二零五零八 三五九一八零七'],
  ['请核对订单尾号#，还没有发货。', '五七九六 三二八二 六三四幺 七三九五'],
  ['下一间会议室是#，请提前到场。', '八六五 二三二 幺八五 四二七'],
  ['最后那个单号，#，再确认一下。', '零九九六九九四七 零零七零二三八三 八幺四八八三六三 五一二零五四四四'],
  ['质检批次是#，暂时不要出库。', '零四八二三 零二五七四 九七七五三 二三七九七'],
  ['登记的分机号是#。', '零八二四七六 零五七一七一 六幺五八六五 七九九五五一'],
  [
    '下一批批号，#。',
    '零二九四，零七五四，零五幺幺，零二九零 零八九六，零四二零，零五五零，零八九零 六六六三，三五二零，三五二七，六六六五 八六零九，一八二九，三二七七，八六零六',
  ],
  [
    '注意核对编号，#。',
    '零零四，零六六，零二四，零零九 零八五，零二九，零零九，零八零 六五八，二四四，二七二，六五三 二六八，三九七，七一四，二六六',
  ],
]
const serials = [
  [
    '请查一下售后单号#，目前还没有回复。',
    '零零二二四零幺七 零三八九四四三六 零八零七幺二四四 六五七六二二五二 三九五五七五四九 三一六零二四零六 零七七六二八幺幺 二五八六四一一一',
  ],
  [
    '测试环境的验证码是#，不要发到群里。',
    '零一三三四六 零四四零八二 零零零三二七 四四四八三二 九九三九八五 九七三二九八 一一二三三七 零三四幺幺幺',
  ],
  [
    '把客户编号#记下来。',
    '零零六五四 零零五零七 零七幺七五 零四四九七 八幺七六八 七九八零零 二八五五七 六四一一一',
  ],
  ['麻烦转分机#，谢谢。', '零一七七 零四二六 零六八九 三五三三 三一零一 五六零六 六五五九 零幺幺幺'],
  [
    '货架的编号是#，这一批不要发。',
    '零六九六三三 零六零五三六 零幺八五五四 四零四四三零 七四二幺零六 二零七八九六 八八零五五四 五四二一一一',
  ],
  ['到#会议室开会。', '零零零 零幺五 零八零 五五六 四零零 幺九三 一一九 幺幺幺'],
  ['这是第二个订单，尾号#。', '零零二二 零七八八 零八九三 二二三八 五零零二 零八六零 幺幺九七 九一一一'],
  [
    '包装箱上的批次号是#。',
    '零二九七零零 零六九五二七 零零一三九六 二四六六五幺 五九六九五八 四二幺八七五 一三三五六七 九四二幺幺幺',
  ],
]
const quantities = [
  ['这个合作项目已经持续了#，我们需要认真评估。', '十几年', '十九年'],
  ['第一批样品还有#在路上。', '十几件', '十七件'],
  ['这个月实际花费了#，需要重新核对。', '十几万元', '十九万元'],
  ['工厂开工#就交货了。', '十几天', '十七天'],
  ['下面是工厂的产能，日产#。', '几百台', '七百台'],
  ['停车场里还有#车。', '几十辆', '七十辆'],
  ['最后的报价比最初多了#。', '几千元', '七千元'],
  ['大概会有#报名。', '几十人', '七十人'],
  ['这个月总共签了#住房。', '十几套', '十七套'],
  ['从公司过去大概有#。', '十几公里', '十九公里'],
  ['仓库里还剩下#货物。', '几十件', '七十件'],
  ['调整计划以后，准备了#材料。', '几百份', '七百份'],
]

export function numberProbes(mode, voices) {
  const out = []
  function add(template, value, voice, rate, kind, pad = 180) {
    out.push({ voice, rate, pad, test: [template.replace('#', value), '', '', ''], target: { kind, value } })
  }
  if (mode === '--estimates') {
    for (const [i, [template, approx, exact]] of quantities.entries()) {
      for (const [v, rate] of [174, 205].entries()) {
        const voice = voices[(i * 5 + v * 3) % 8]
        add(template, approx, voice, rate, 'approx')
        add(template, exact, voice, rate, 'exact')
      }
    }
    return out
  }
  if (!['--codes', '--serials'].includes(mode)) return
  const followUp = mode === '--serials'
  const other = [0, 7, 4, 1, 6, 2, 5, 3].map((i) => voices[i])
  for (let v = 0; v < (followUp ? 8 : 4); v++) {
    for (const [i, [template, numbers]] of (followUp ? serials : tickets).entries()) {
      const voice = followUp ? other[(v + i * 3) % 8] : voices[(i * 5 + v) % 8]
      const rate = followUp
        ? [145, 168, 182, 194, 205, 174, 213, 186][(v * 3 + i) % 8]
        : [166, 178, 194, 211][(i + v) % 4]
      add(template, numbers.split(' ')[v], voice, rate, 'code', followUp ? 160 : 180)
    }
  }
  return out
}

const digits = (s) =>
  s
    .normalize('NFKC')
    .replace(/[零〇幺一二三四五六七八九]/gu, (v) =>
      v === '幺' ? '1' : v === '〇' ? '0' : String('零一二三四五六七八九'.indexOf(v)),
    )
const allDigits = (s) => digits(s).replace(/[^0-9]/gu, '')
const compact = (s) => s.replace(/[^\p{L}\p{N}]/gu, '')

export function numberHit({ kind, value }, label, heard) {
  if (kind === 'approx') return compact(heard).includes(value)
  if (kind === 'exact') {
    const keys = measuredQuantities(value)
    return (
      compact(heard).includes(value) || (keys.length === 1 && measuredQuantities(heard).join('|') === keys[0])
    )
  }
  // Keep leading zeroes, order and repeats. Additional digits elsewhere
  // in the same utterance also fail. A suffix of an ID is not a match.
  if (allDigits(label) !== allDigits(heard)) return false
  const text = digits(heard)
  for (const item of text.matchAll(/\d(?:[,、，\s。]*\d){2,}/gu)) {
    const before = text.slice(0, item.index)
    const after = text.slice(item.index + item[0].length)
    if (/[百十千万点a-zA-Z]$/u.test(before) || /^[百十千万点a-zA-Z]/u.test(after)) continue
    if (allDigits(item[0]) === allDigits(value)) return true
  }
  return false
}
