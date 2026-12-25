import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { indexWorkspace, searchWorkspace } from '../shared/search.mjs'

const today = '2026-12-20'
function search(data, query, attr = 'all', details = []) {
  return searchWorkspace(indexWorkspace(data), query, { today, attr, details })
}

test('跨字段多词检索支持全半角、引号短语、精确标签、联系电话与上下文，准确匹配优先，无 120 条截断', () => {
  const records = [
    { kind: 'project', id: 'pr', title: '新品发布', categoryPath: '业务 / 电商' },
    {
      kind: 'task',
      id: 't',
      title: 'ＡＰＩ 联调',
      description: '阶段  一',
      projectId: 'pr',
      tags: ['必做', '研发'],
    },
    {
      kind: 'person',
      id: 'p',
      title: '老王',
      phone: '+86 138-0000-0012',
      customFields: [{ name: '偏好', value: '乌龙茶' }],
    },
    { kind: 'memory', id: 'm', title: '研发 方案', tags: ['研发部门'] },
    {
      kind: 'learningCard',
      id: 'ca',
      title: '卡片',
      front: '环境',
      back: '临时沙箱',
      attachments: [{ path: '手册.PDF' }],
    },
    { kind: 'task', id: 'h', title: '隐藏的事情', hidden: true },
    ...Array.from({ length: 140 }, (_, i) => ({
      id: 'r' + i,
      kind: 'task',
      title: '旧单' + i,
      description: '发布清单',
    })),
    { id: 'best', kind: 'task', title: '发布清单' },
  ]
  assert.deepEqual(
    search({ records }, 'api  新品 “阶段 一” #研发').map((r) => r.id),
    ['t'],
  )
  assert.deepEqual(
    search({ records }, '#研发').map((r) => r.id),
    ['t'],
  )
  assert.equal(search({ records }, '乌龙茶 13800000012')[0].id, 'p')
  assert.equal(search({ records }, '沙箱 pdf', 'attachments')[0].id, 'ca')
  assert.equal(search({ records }, '隐藏').length, 0)
  const many = search({ records }, '发布清单')
  assert.equal(many[0].id, 'best')
  assert.equal(many.length, 141)
})

test('待办搜索的五种状态互斥，今天按日期独立筛选，项目进行中仍可搜索', () => {
  const records = [
    { id: 'a', kind: 'task', title: '计划已过', status: 'active', planDate: '2026-12-18' },
    { id: 'b', kind: 'task', title: '今天截止', status: 'active', dueDate: today, inProgress: true },
    { id: 'c', kind: 'task', title: '昨天截止', status: 'active', dueDate: '2026-12-19', inProgress: true },
    { id: 'd', kind: 'task', title: '延误完成', status: 'completed', planDate: today, dueDate: '2026-12-19' },
    { id: 'e', kind: 'task', title: '取消', status: 'cancelled', dueDate: '2026-12-19' },
    { id: 'f', kind: 'task', title: '计划在明天', status: 'active', planDate: '2026-12-21' },
    { id: 'p', kind: 'project', title: '项目', status: 'active' },
  ]
  const ids = (attr) => search({ records }, '', attr).map((r) => r.id).sort()
  assert.deepEqual(ids('notStarted'), ['f'])
  assert.deepEqual(ids('inProgress'), ['b', 'p'])
  assert.deepEqual(ids('delayed'), ['a', 'c'])
  assert.deepEqual(ids('completed'), ['d'])
  assert.deepEqual(ids('cancelled'), ['e'])
  assert.deepEqual(ids('today'), ['b', 'd'])
})

test('今天包含当天提醒，能搜到纪要、有效会话与报告，已归档会话和隐藏关系不参与', () => {
  const data = {
    records: [
      {
        id: 'a',
        kind: 'task',
        title: '调研',
        status: 'active',
        remindAt: today + 'T23:45',
        noteAttachmentCount: 1,
      },
      { id: 'b', kind: 'task', title: '旧', status: 'completed', planDate: '2025-01-01' },
      { id: 'c', kind: 'task', title: '明天', status: 'active', dueDate: '2026-12-21' },
    ],
    meetings: [
      {
        id: 'm',
        title: '每周讨论',
        speakers: [{ displayName: '小易' }],
        summary: { decisions: [{ text: '先试一个月' }] },
      },
    ],
    threads: [{ id: 'th', title: '开发' }],
    conversations: [
      { id: 'old', text: '忽略', threadId: 'other' },
      { id: 'turn', text: '接入模型', summary: '使用本地部署', threadId: 'th' },
    ],
    automations: {
      runs: [{ id: 'run', inboxTitle: '本周报告', report: { sections: [{ text: '专注完成率' }] } }],
    },
  }
  assert.deepEqual(
    search(data, '', 'today').map((r) => r.id),
    ['a'],
  )
  assert.equal(search(data, '调研', 'attachments')[0].id, 'a')
  assert.equal(search(data, '小易 一个月')[0].id, 'm')
  assert.equal(search(data, '模型 本地部署')[0].threadId, 'th')
  assert.equal(search(data, '忽略').length, 0)
  assert.equal(search(data, '专注完成率')[0].id, 'run')
})

test('按需搜索任务笔记、链接、子项、会议发言与已安装扩展，仅返回匹配片段，删除或卸载后不命中', async (t) => {
  const { pool, close } = await fixture()
  const server = appFor(pool).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.close()
    await close()
  })
  const api = 'http://127.0.0.1:' + server.address().port + '/api/'
  const details = async (query) => {
    const res = await fetch(api + 'search/details', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({ query }),
    })
    assert.equal(res.status, 200)
    return (await res.json()).matches
  }
  await pool.query(`
    INSERT INTO tasks(title) VALUES ('邮箱项目');
    INSERT INTO task_notes("taskId",content) SELECT id, '完成１００%_预算 ' || repeat('后续',400) || '未匹配的敏感尾部' FROM tasks;
    INSERT INTO task_subtasks("taskId",title) SELECT id,'核算交付' FROM tasks;
    INSERT INTO task_links("taskId",title,url) SELECT id,'说明','https://example.org/release' FROM tasks;
    INSERT INTO meetings(title,status) VALUES ('例会','completed');
    INSERT INTO meeting_speakers("meetingId",label,"displayName") SELECT id,'A','老许' FROM meetings;
    INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText")
      SELECT "meetingId",id,0,1100,'跨区发货方案','不要搜索旧原文' FROM meeting_speakers;
    INSERT INTO custom_extensions(id,name,"shortName",industry,schema) VALUES ('test-ext','仓库','库','物流','{"fields":[{"key":"port","type":"text","label":"港口"},{"key":"classes","type":"tags","label":"业务类型"}]}');
    INSERT INTO custom_extension_items("extensionId",title,data) VALUES ('test-ext','仓单','{"port":"塘沽","classes":["加急","ＡＢ 港"],"hiddenTags":["不可搜标签"]}');
    INSERT INTO github_star_repos("fullName",notes) VALUES ('owner/repo','调度库');
  `)
  const data = await (await fetch(api + 'state')).json()
  const q = '邮箱 100%_预算 核算交付 release'
  const hits = await details(q)
  assert.equal(search(data, q, 'all', hits)[0].title, '邮箱项目')
  for (const [term, table] of [
    ['核算交付', 'task_subtasks'],
    ['release', 'task_links'],
    ['完成100%_预算', 'task_notes'],
  ]) {
    const [hit] = search(data, term, 'all', await details(term))
    assert.equal(hit._segmentId, (await pool.query('SELECT id FROM ' + table)).rows[0].id)
  }
  assert.equal(JSON.stringify(hits).includes('未匹配的敏感尾部'), false)
  assert.equal((await details('不要搜索旧原文')).length, 0)
  const meetingQ = '老许 跨区'
  assert.ok(search(data, meetingQ, 'all', await details(meetingQ))[0]._segmentId)
  assert.equal((await details('塘沽')).length, 0)
  await pool.query(`INSERT INTO installed_modules("moduleId") VALUES ('test-ext'),('github-stars')`)
  assert.equal((await details('塘沽'))[0].title, '仓单')
  for (const tag of ['#加急', '塘沽 #加急', '#“ab 港”', '#加急 #"AB 港"']) {
    const tagged = await details(tag)
    assert.equal(tagged.length, 1, tag)
    assert.equal(search(data, tag, 'all', tagged)[0].title, '仓单', tag)
  }
  assert.deepEqual(await details('#不可搜标签'), [])
  assert.equal((await details('调度库'))[0].title, 'owner/repo')
  await pool.query(
    `UPDATE tasks SET "deletedAt"=now(); UPDATE meetings SET "deletedAt"=now(); DELETE FROM installed_modules`,
  )
  for (const item of ['跨区', '核算交付', '塘沽', '调度库']) assert.deepEqual(await details(item), [])
})

test('全局搜索和人脉检索能用不同格式查找手机、座机、完整国际区号及自定义电话，不串接两个号码', () => {
  const records = [
    { kind: 'person', title: '快递站', phone: '（０１０）６６６６－７７７７', id: 'p' },
    {
      kind: 'person',
      title: '阿玉',
      phone: '13912345678',
      id: 'm',
      customFields: [{ type: 'phone', name: '单位', value: '020-88770000 转 123' }],
    },
    { kind: 'person', title: '家政', phone: '987654；123456', id: 'o' },
  ]
  for (const [input, id] of [
    ['01066667777', 'p'],
    ['(010)6666-7777', 'p'],
    ['１３９－１２３４－５６７８', 'm'],
    ['+86-139-1234-5678', 'm'],
    ['单位 02088770000', 'm'],
    ['020-8877-0000', 'm'],
  ])
    assert.deepEqual(
      search({ records }, input).map((r) => r.id),
      [id],
      input,
    )
  assert.deepEqual(search({ records }, '987654123456'), [])
})
