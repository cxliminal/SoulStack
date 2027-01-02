// Artificial Mandarin names, projects and similar-sounding controls.
// Use an identical list for every sentence, including eight distractors.
const pairs = [
  ['周芷晴', '合同原件请周芷晴复查。', '这周执行的是新流程。', '周执行'],
  ['秦若川', '销售负责人改成秦若川。', '请洛川的同事帮忙采购。', '请洛川'],
  ['陆思涵', '明天的会议由陆思涵主持。', '把这个思路写进投资函。', '思路'],
  ['许知远', '抽检报告已经发给许知远了。', '快递地址需要支援吗。', '需要支援'],
  ['顾雨桐', '设计稿交给顾雨桐确认。', '这个项目的估值和预计相同。', '相同'],
  ['沈亦安', '沈亦安会带新版安装包来。', '这个方案是我们审议的议案。', '议案'],
  ['陈嘉骏', '陈嘉骏刚刚提交了周报。', '请先检查成交均价有没有变化。', '成交均价'],
  ['罗沐阳', '让罗沐阳带设备来现场。', '我们明天去洛阳看设备。', '洛阳'],
  ['云栖计划', '云栖计划的招标时间提前了。', '天气预报说雨期即将开始。', '雨期'],
  ['星舟系统', '要给星舟系统安排压力测试。', '在新洲开设第二个分公司。', '新洲'],
  ['远帆智造', '供应商是远帆智造。', '返工之前请查阅原版制造图。', '原版制造'],
  ['青岚科技', '请把方案发给青岚科技。', '上个月的展览可提前预约。', '展览'],
  ['知微引擎', '我们准备更新知微引擎。', '让职位应聘者下周来面试。', '职位'],
  ['澄海云图', '今天要演示澄海云图的用法。', '从海云路出发，直接去机场。', '海云路'],
  ['恒澈数据', '恒澈数据这周暂时不发版。', '先把横车道的车流数据整理好。', '数据'],
  ['墨川平台', '下周上线墨川平台。', '先别摸窗台，油漆还没有干。', '摸窗台'],
]
const voices = ['Reed', 'Shelley', 'Eddy', 'Flo', 'Grandma', 'Grandpa', 'Sandy', 'Rocko']
const names = [
  ...pairs.map(([name]) => name),
  '嘉远工程',
  '智云助手',
  '青藤工作室',
  '新联',
  '灵越',
  '凯阳设计',
  '林曼',
  '杨晓夏',
]
export const nameVocabulary = names.join('\n')

// Every short name has an ordinary, similar-sounding word as a control.
const homophones = [
  ['何桐', '请何桐整理交付清单。', '请整理合同和交付清单。', '合同'],
  ['李翔', '测试结果先交给李翔。', '今天的测试结果比较理想。', '理想'],
  ['吴羡', '吴羡负责准备明天的演示。', '这台电脑连不上无线网络。', '无线'],
  ['杨光', '明天安排杨光去仓库。', '避免把样品放在阳光下。', '阳光'],
  ['沈鹤', '报告由沈鹤签字。', '报告还在等待审核。', '审核'],
  ['郑常', '让郑常再核实一下。', '刚才的网络已经恢复正常。', '正常'],
  ['程旭', '下次会议请程旭参加。', '按照审批程序提交申请。', '程序'],
  ['周琪', '请把原件发给周琪。', '下一轮的开发周期有多长。', '周期'],
  ['石坚', '本次采访由石坚主持。', '下次采访的时间还没定。', '时间'],
  ['文坚', '我已通知文坚补充材料。', '这个目录里面缺少文件。', '文件'],
  ['方岸', '方岸要跟客户开会。', '明天我们给客户讲方案。', '方案'],
  ['谢毅', '请谢毅补上合同编号。', '双方昨天已经签了协议。', '协议'],
  ['江莱', '新同事江莱今天入职。', '将来有需要可以继续合作。', '将来'],
  ['刘程', '现场请刘程做个记录。', '先把盘点流程写清楚。', '流程'],
  ['周杉', '请周杉带一份样品。', '约在周三讨论排期。', '周三'],
  ['纪桦', '纪桦已经在群里回复了。', '大家都同意这个项目计划。', '计划'],
  ['舒菊', '下个月换舒菊跟进。', '核对这份采购数据。', '数据'],
  ['邱季', '请邱季安排车辆。', '秋季的订单会更多。', '秋季'],
  ['金田', '金田已经看过邮件。', '今天要把邮件发出去。', '今天'],
  ['林时', '这次审核是林时负责。', '申请临时访问权限。', '临时'],
  ['蒋莉', '新来的蒋莉负责验收。', '按季度发放团队奖励。', '奖励'],
  ['孟翔', '由孟翔联系供应商。', '做好这个产品是我们的梦想。', '梦想'],
  ['范维', '有问题可以找范维。', '本轮测试范围暂时不变。', '范围'],
  ['岳芬', '请把这份资料交给岳芬。', '项目按月份结算。', '月份'],
]
const shortNames = homophones.map(([name]) => name)
export const shortNameVocabulary = shortNames.join('\n')

export function nameProbes(short = false) {
  const examples = short ? homophones : pairs
  const labels = short ? shortNames : names
  return [155, 187, 212].flatMap((rate, j) =>
    examples.flatMap(([name, example, control, original], i) => {
      const voice = voices[(i + j * 3) % voices.length] + ' (Chinese (China mainland))'
      return [
        { voice, rate, labels, test: [example, name, '', ''], group: 'mentions' },
        { voice, rate, labels, test: [control, '', original, ''], group: 'controls' },
      ]
    }),
  )
}

// Count an unrelated name even if the target is also present. A silent
// response to a control cannot count as a correct response.
export function nameResult({ group, test, labels = names }, { segments }) {
  const text = segments.map((s) => s.text).join('')
  const forms = labels.filter((t) => text.includes(t))
  const wrong = forms.some((t) => t !== test[1])
  return {
    group,
    hit: !wrong && text.includes(test[1] || test[2]),
    unrelatedName: Number(wrong),
    recoveredName: Number(
      group === 'mentions' &&
        !text.includes(test[1]) &&
        segments.some((s) => s.alternativeText?.includes(test[1])),
    ),
  }
}

// Human readings use three different fixed vocabularies. A useful
// spelling should not come at the expense of inserting unrelated names.
export function readingResult({ phrase, terms, target, confusable }, { segments }) {
  const text = segments.map((row) => row.text).join('').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')
  const mention = Boolean(target && !confusable)
  return {
    mention: Number(mention),
    correct: Number(mention && text.includes(target)),
    ordinary: Number(!!confusable),
    preserved: Number(!!confusable && text.includes(target)),
    confused: Number(!!confusable && text.includes(confusable)),
    extra: Number(terms.some((name) => !phrase.includes(name) && text.includes(name))),
    empty: Number(!text),
  }
}
