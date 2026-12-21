// UI 开发预览服务：在临时测试库中写入示例数据，供界面截图与交互检查使用。
// 不读写本机正式数据库。用法：node scripts/ui-dev-server.mjs [port]
import { once } from 'node:events'
import { appFor } from '../server/app.mjs'
import { tx, local } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { fixture } from '../tests/fixture.mjs'

const port = Number(process.argv[2] || 4799)
const { pool, close } = await fixture()
const today = local().toISODate()
const day = (n) => local().plus({ days: n }).toISODate()
const at = (n, h, m = 0) => local().plus({ days: n }).set({ hour: h, minute: m }).toFormat("yyyy-MM-dd'T'HH:mm")
const make = async (kind, changes, op = 'create') =>
  (await tx(pool, (db) => mutate(db, { kind, op, changes }))).record
const doOp = async (record, op) =>
  tx(pool, (db) => mutate(db, { kind: record.kind || 'task', op, id: record.id, version: record.version, changes: {} }))

const p1 = await make('project', { title: '春季纸鸢展', goal: '四月在滨江美术馆完成三十件纸鸢装置的布展与开幕' })
const p2 = await make('project', { title: '个人网站改版', goal: '把作品集迁移到新域名，并补齐近三年的项目案例' })
const p3 = await make('project', { title: '家庭年度旅行', goal: '五月带父母去云南，行程控制在七天' })
await make('milestone', { projectId: p1.id, title: '确定展品清单', dueDate: day(3) })
await make('milestone', { projectId: p1.id, title: '完成场地灯光测试', dueDate: day(12) })

const tasks = [
  { title: '和策展人确认展签文字', priority: 'high', projectId: p1.id, planDate: today, planTime: '16:30' },
  { title: '订购竹篾和桑皮纸', projectId: p1.id, planDate: today, description: '数量按 30 件展品的 1.2 倍准备' },
  { title: '整理 2024 年项目案例截图', projectId: p2.id, planDate: today },
  { title: '联系印刷厂，确认展册打样时间', priority: 'high', planDate: today },
  { title: '写本周复盘', planDate: day(-1), dueDate: day(-1) },
  { title: '对比三家酒店的退改政策', projectId: p3.id, planDate: day(2), dueDate: day(5) },
  { title: '域名解析切换到新服务器', projectId: p2.id, dueDate: day(6), remindAt: at(6, 10) },
  { title: '预约牙医洗牙', planDate: day(4) },
  { title: '读完《设计中的设计》第三章', planDate: day(1) },
]
const made = []
for (const t of tasks) made.push(await make('task', t))
await doOp(made[1], 'complete')
await make('task', { title: '把旧照片导入相册', planDate: day(-3) }).then((r) => doOp(r, 'complete'))

await make('memory', { title: '展册首版使用再生纸', tags: ['策展', '印刷'] })
await make('memory', { title: '周三下午通常没有会议，适合深度工作', tags: ['习惯'] })
await make('memory', { title: '策展人林舟偏好用邮件沟通正式事项', tags: ['工作'] })

const lin = await make('person', { title: '林舟', organization: '滨江美术馆', jobTitle: '策展人' })
const xia = await make('person', { title: '夏禾', organization: '独立工作室', jobTitle: '平面设计师' })
const ji = await make('person', { title: '纪川', organization: '云杉科技', jobTitle: '前端工程师' })
await make('person', { title: '周叙', organization: '大学同学', jobTitle: '摄影师' })
await make('relation', { title: '合作伙伴', fromId: lin.id, toId: xia.id })
await make('relation', { title: '同事', fromId: xia.id, toId: ji.id })

const plan = await make('learningPlan', {
  title: '交互动效设计',
  goal: '系统掌握缓动曲线、弹簧物理与过渡编排',
  startDate: day(-10),
  targetDate: day(40),
})
await make('learningStage', { planId: plan.id, title: '缓动与时间', startDate: day(-10), targetDate: day(5) })
await make('learningStage', { planId: plan.id, title: '弹簧与手势', startDate: day(5), targetDate: day(25) })

const fake = async ({ text }) => ({
  summary: '建议新增一条待办，并在明早九点提醒你。',
  actions: [
    {
      kind: 'task',
      targetId: null,
      dependsOn: null,
      op: 'create',
      evidence: text,
      changes: { title: '准备开幕致辞初稿', remindAt: at(1, 9) },
    },
  ],
})

const server = appFor(pool, {
  model: fake,
  tagger: async () => [],
  permissions: async () => ({ status: 'granted', detail: '已获 macOS 本机通知授权' }),
  listModels: async () => [
    { id: 'gpt-5.4', label: 'GPT-5.4', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  ],
}).listen(port, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
try {
  await fetch(url + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
    body: JSON.stringify({ text: '明天提醒我准备纸鸢展开幕致辞' }),
  })
} catch (e) {
  console.error('seed chat failed', e.message)
}
console.log('UI dev server ready at ' + url)

let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  server.closeAllConnections?.()
  await new Promise((r) => server.close(r))
  await close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
