import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { chat, decide } from '../server/chat.mjs'
import { local, one, tx, zone } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import { decideObservation, observationState } from '../server/observations.mjs'
import { detectPairConflict } from '../server/memory-conflicts.mjs'

async function withServer(t, extraOpts = {}) {
  const { pool, close } = await fixture()
  const server = appFor(pool, { listModels: async () => [], ...extraOpts }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await close()
  })
  const req = async (path, body = null, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    const ct = res.headers.get('content-type') || ''
    const data = ct.includes('application/json') ? await res.json() : await res.text()
    return { status: res.status, data }
  }
  return { pool, base, req }
}

test('记忆 2.0 核心画像常驻 + 混合语义跨词召回 + 零误召回护栏', async (t) => {
  const { pool, req } = await withServer(t)

  // 1. Create a pinned Core Persona memory and a non-pinned coffee preference memory
  const persona = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'memory',
        op: 'create',
        changes: {
          title: '我是全栈工程师，回复直接给结论再展开细节',
          category: 'persona',
          pinned: true,
          tags: ['身份', '沟通风格'],
        },
      }),
    )
  ).record

  const coffee = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'memory',
        op: 'create',
        changes: {
          title: '平时喝咖啡只喝美式，不加糖不加奶',
          category: 'preference',
          pinned: false,
          tags: ['咖啡'],
        },
      }),
    )
  ).record

  // 2. Ask a completely unrelated question -> coreMemories MUST still include persona, while memories stays empty!
  let capturedInput = null
  await chat(
    pool,
    { text: '明天天气怎么样？' },
    async (input) => {
      capturedInput = input
      return { summary: '回答', actions: [] }
    },
    local(),
  )
  assert.equal(capturedInput.coreMemories.length, 1)
  assert.equal(capturedInput.coreMemories[0].id, persona.id)
  assert.deepEqual(capturedInput.memories, [])

  // 3. Zero-character-overlap semantic paraphrase query -> Hybrid Retrieval MUST recall coffee preference!
  const searchRes = await req('/api/memories/search', { query: '下午帮我点一杯提神饮料喝啥好？' })
  assert.equal(searchRes.status, 200)
  assert.equal(searchRes.data.coreMemories.length, 1)
  const hit = searchRes.data.results.find((r) => r.id === coffee.id)
  assert.ok(hit, 'Semantic retrieval should recall coffee memory for 提神饮料')
  assert.equal(hit.matchType, 'semantic')
  assert.ok(hit.semanticScore >= 0.32)
  assert.ok(hit.matchedConcepts.includes('饮品咖啡茶'))

  // 4. Unrelated technical query must NOT trigger false semantic recall on coffee!
  const noiseRes = await req('/api/memories/search', { query: '量子力学波函数怎么推导？' })
  assert.equal(noiseRes.status, 200)
  assert.deepEqual(noiseRes.data.results, [])
})

test('记忆冲突检测：时段冲突、正反偏好冲突、重复冗余、临时覆盖豁免、对话提案预警与忽略版本失效', async (t) => {
  // Unit checks for smart exemptions
  assert.equal(
    detectPairConflict(
      { id: '1', title: '工作日早上七点学英语', scope: '工作日', tags: ['英语'], status: 'confirmed' },
      { id: '2', title: '周末晚上九点学英语', scope: '周末', tags: ['英语'], status: 'confirmed' },
    ),
    null,
    'Disjoint scopes (工作日 vs 周末) must not be flagged as conflict',
  )
  assert.equal(
    detectPairConflict(
      { id: '1', title: '平时晚上九点学英语', scope: '', tags: ['英语'], status: 'confirmed', validUntil: null },
      { id: '2', title: '本周早上七点学英语', scope: '本周', tags: ['英语'], status: 'confirmed', validUntil: '2030-01-06' },
    ),
    null,
    'Temporary override (validUntil) vs long-term preference must not be flagged as conflict',
  )

  const { pool, req } = await withServer(t)

  // Seed conflicting time pair & polarity pair
  const mMorning = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'memory',
        op: 'create',
        changes: { title: '工作日早上七点学习英语', scope: '工作日', tags: ['英语', '学习'], category: 'habit' },
      }),
    )
  ).record
  const mEvening = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'memory',
        op: 'create',
        changes: { title: '工作日晚上九点学习英语', scope: '工作日', tags: ['英语', '学习'], category: 'habit' },
      }),
    )
  ).record

  const mHotelPos = (
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'memory',
        op: 'create',
        changes: { title: '出差优先住地铁站附近的酒店', scope: '出差', tags: ['住宿', '出行'] },
      }),
    )
  ).record

  // Check state detects time_conflict
  const st1 = await req('/api/state')
  assert.equal(st1.status, 200)
  const timeConflict = st1.data.memoryConflicts.find((c) => c.type === 'time_conflict')
  assert.ok(timeConflict, 'Should detect time_conflict between morning and evening English memories')

  // Chat proposal for opposite polarity MUST attach guards.conflicts BEFORE approval!
  const text = '出差不要住地铁站附近的酒店太吵了'
  const turn = await chat(
    pool,
    { text },
    async () => ({
      summary: '已生成偏好提案，注意与现有偏好可能冲突。',
      actions: [
        {
          kind: 'memory',
          op: 'create',
          targetId: null,
          dependsOn: null,
          evidence: text,
          changes: { title: '出差不要住地铁站附近的酒店', scope: '出差', tags: ['住宿', '出行'], memoryCategory: 'constraint' },
        },
      ],
    }),
    local(),
  )
  const prop = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
  assert.ok(prop.guards.conflicts?.length >= 1)
  assert.equal(prop.guards.conflicts[0].type, 'polarity_conflict')
  assert.equal(prop.guards.conflicts[0].existing.id, mHotelPos.id)

  // Dismissing the time conflict hides it until either memory is edited
  const dis = await req('/api/memories/conflicts/dismiss', { aId: mMorning.id, bId: mEvening.id })
  assert.equal(dis.status, 200)
  const stAfterDismiss = await req('/api/state')
  assert.equal(
    stAfterDismiss.data.memoryConflicts.some((c) => c.pairKey === timeConflict.pairKey),
    false,
  )

  // Editing one of the dismissed memories bumps its version -> conflict re-appears!
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'memory',
      op: 'update',
      id: mEvening.id,
      version: mEvening.version,
      changes: { title: '工作日晚上十点学习英语' },
    }),
  )
  const stAfterEdit = await req('/api/state')
  assert.equal(
    stAfterEdit.data.memoryConflicts.some((c) => c.type === 'time_conflict'),
    true,
  )
})

test('扩展行为观察维度：深度专注黄金时段、高频核心工作重心与学习投入节律均可自动提炼并确认写入', async (t) => {
  const { pool } = await withServer(t)
  const now = DateTime.fromISO('2026-12-19T16:00', { zone })

  // 1. Seed 4 morning focus sessions (>= 25 min each)
  for (let i = 1; i <= 4; i++) {
    const start = now.minus({ days: i }).set({ hour: 10, minute: 0 })
    await pool.query(
      `INSERT INTO focus_sessions (mode, phase, status, label, "focusMinutes", "elapsedSeconds", "startedAt", "endedAt")
       VALUES ('pomodoro', 'focus', 'completed', $1, 30, 1800, $2, $3)`,
      [`架构设计专注 #${i}`, start.toJSDate(), start.plus({ minutes: 30 }).toJSDate()],
    )
  }

  // 2. Seed 4 completed tasks tagged 'AI研发'
  for (let i = 1; i <= 4; i++) {
    await pool.query(
      `INSERT INTO tasks (title, status, tags, "completedAt")
       VALUES ($1, 'completed', ARRAY['AI研发']::text[], $2)`,
      [`AI研发里程碑任务 #${i}`, now.minus({ days: i }).toJSDate()],
    )
  }

  // 3. Seed 4 distinct workday learning entries
  const plan = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '分布式系统精读' } }),
    )
  ).record
  const workdays = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']
  for (const day of workdays) {
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'learningEntry',
        op: 'create',
        changes: {
          planId: plan.id,
          title: `精读论文 ${day}`,
          entryType: 'evidence',
          studiedOn: day,
          durationMinutes: 45,
        },
      }),
    )
  }

  const obs = await tx(pool, (db) => observationState(db, now), false)
  const dims = new Set(obs.pending.map((p) => p.dimension))
  assert.ok(dims.has('focus-window'), 'Should detect focus-window observation')
  assert.ok(dims.has('task-cadence'), 'Should detect task-cadence observation')
  assert.ok(dims.has('learning-rhythm'), 'Should detect learning-rhythm observation')

  // Confirming the focus-window observation persists a confirmed habit memory!
  const focusObs = obs.pending.find((p) => p.dimension === 'focus-window')
  const res = await decideObservation(
    pool,
    { key: focusObs.key, revision: focusObs.revision, decision: 'confirm' },
    now,
  )
  assert.equal(res.decision, 'confirm')
  assert.ok(res.memoryId)
  const saved = await one(pool, 'SELECT * FROM memories WHERE id=$1', [res.memoryId])
  assert.equal(saved.status, 'confirmed')
  assert.equal(saved.category, 'habit')
  const sources=async()=> (await tx(pool,db=>observationState(db,now),false)).sources
  assert.deepEqual((await sources())[res.memoryId],focusObs.evidence)
  for(const dimension of ['task-cadence','learning-rhythm']) {
    const suggestion=(await observationState(pool,now)).pending.find(p=>p.dimension===dimension)
    const decision=await decideObservation(pool,{key:suggestion.key,revision:suggestion.revision,decision:'confirm'},now)
    assert.deepEqual((await sources())[decision.memoryId],suggestion.evidence)
  }
  await pool.query("UPDATE focus_sessions SET label='修改后的专注标题'")
  assert.deepEqual((await sources())[res.memoryId],focusObs.evidence)
  await pool.query('UPDATE memories SET "deletedAt"=now() WHERE id=$1',[res.memoryId])
  assert.equal((await sources())[res.memoryId],undefined)
  await pool.query('DELETE FROM memories WHERE id=$1',[res.memoryId])
  assert.equal((await pool.query('SELECT 1 FROM observation_evidence WHERE "memoryId"=$1',[res.memoryId])).rowCount,0)

})

test('记忆识别分钟与中文时刻，星期互斥不误报，“特别喜欢”不落入反对偏好',async()=>{
  const {extractTimeSignature,extractPolarity}=await import('../server/memory-conflicts.mjs')
  const {extractConceptVector}=await import('../server/memory-retrieval.mjs')
  const pref=(title,scope='')=>({title,scope,tags:['复盘'],status:'confirmed'})
  for(const [input,hour,minute] of [['下午3:30复盘',15,30],['晚上九点一刻复盘',21,15],['上午九点零五分复盘',9,5],['凌晨十二点半',0,30],['周一七点四十五分',7,45]]){
    const result=extractTimeSignature(input)
    assert.equal(result.hour,hour,input)
    assert.equal(result.minute,minute,input)
  }
  assert.equal(detectPairConflict(pref('每天早上八点复盘'),pref('每天早上八点半复盘'))?.type,'time_conflict')
  assert.notEqual(detectPairConflict(pref('每天上午八点复盘'),pref('每天08:00复盘'))?.type,'time_conflict')
  assert.notEqual(detectPairConflict(pref('每天下午三点半复盘'),pref('每天15:30复盘'))?.type,'time_conflict')
  assert.equal(detectPairConflict(pref('周一早上八点复盘'),pref('周三晚上九点复盘')),null)
  assert.equal(detectPairConflict(pref('每天09:00复盘','周一至周三'),pref('每天10:00复盘','周四')),null)
  assert.equal(extractPolarity('我特别喜欢阅读'),'positive')
  assert.equal(extractPolarity('以后别喝咖啡'),'negative')
  assert.equal(extractConceptVector('team chart training').has('beverage_caffeine'),false)
  assert.equal(extractConceptVector('team chart training').has('creative_art'),false)
  assert.equal(extractConceptVector('team chart training').has('travel_transport'),false)
  assert.ok(extractConceptVector('train tickets').has('travel_transport'))
})
test('记忆冲突草稿校验与过期忽略保护，包括有冲突的未来同一有效期',async(t)=>{
  const {req}=await withServer(t)
  const create=async(title)=> (await req('/api/records',{kind:'memory',op:'create',changes:{title,tags:['学习'],validFrom:'2038-01-01',validUntil:'2038-12-31'}})).data.record
  const a=await create('早上8:00学习英语')
  const b=await create('早上8:30学习英语')
  const path='/api/memories/check-conflicts'
  for(const input of [{title:42},{title:'hello',tags:{}},{title:'hello',validFrom:'2025-02-29'},{title:'hello',validFrom:'2026-05-04',validUntil:'2026-01-01'}]){
    assert.equal((await req(path,input)).status,400)
  }
  const hit=await req(path,{title:b.title,id:b.id,tags:b.tags,validFrom:b.validFrom,validUntil:b.validUntil})
  assert.equal(hit.data.conflicts[0]?.existing.id,a.id)
  const dis={aId:b.id,bId:a.id,aVersion:b.version,bVersion:a.version}
  await req('/api/records',{kind:'memory',op:'update',id:b.id,version:b.version,changes:{title:'早上8:40学习英语'}})
  assert.equal((await req('/api/memories/conflicts/dismiss',dis)).status,409)
})

test('记忆冲突识别省略的星期列表及跨周范围，休息日和工作日互斥',async()=>{
  const pref=(scope,hour)=>({title:'到'+hour+':00复盘',scope,tags:['复盘'],status:'confirmed'})
  const compare=(a,b)=>detectPairConflict(pref(a,'09'),pref(b,'17'))?.type
  for(const [a,b] of [['每周一、三、五','星期三'],['每周二四六','周六'],['周五至次周一','周日'],['周1-周5','星期四'],['休息日','星期六']])
    assert.equal(compare(a,b),'time_conflict',a)
  for(const [a,b] of [['每周一、三、五','周二'],['周五至次周一','周三'],['周1-周5','周末'],['非工作日','周四'],['休息日','工作日']])
    assert.equal(compare(a,b),undefined,a)
})
