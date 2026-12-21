import { check, one } from './db.mjs'
import { get, list } from './store.mjs'
import { normalizeFieldName, fieldKey, fieldNameError } from '../shared/person-fields.mjs'

const normalize = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s「」『』“”"']/g, '')
const escape = (text) => RegExp.escape(normalize(text))
const keyNames = ['fromId', 'toId']
const write =
  /记录|记住|记下|记为|记作|加入|添加|增加|建立|新增|创建|新建|保存|存为|存入|录入|加为|加个|加一个|加一位|补充|设为|设成|设置|登记|标记|维护/
const edit = /修改|改成|改为|改到|改名|更改|更新|调整|换成|替换|变更|清空|清除|去掉|删除|移除|删掉/
const remove = /删除|移除|删掉|移入回收站|放入回收站/
const unclear =
  /[?？]|是否|是不是|是谁|有哪些|有多少|可能是|好像是|算不算|不是|并非|不要|别再|不得|不必|不用|不确定|也许|猜测|假设|如果|要不要/
const another = /同名|另建|另一位|再建|另一个/
const contactFields = {
  organization: /公司|单位|组织|机构/,
  jobTitle: /职位|职务|岗位|职称/,
  phone: /电话|手机|号码/,
  email: /邮箱|邮件地址|电邮|email/,
  handle: /微信|账号|社交|qq|handle/,
  description: /备注|说明/,
}
const needNames = '请明确说明关系双方的姓名和关系名称。'

const fieldHelp = '请点名联系人，并明确给出字段名和要保存的值，或说明要清除哪一项。'
const globalFields =
  /全局|批量|所有人|每个人|全体|全部|每个联系人|所有联系人|所有的联系人|字段定义|字段管理|归档|停用|启用字段|字段改名|字段重命名/
const clearField = '(?:删除|移除|去掉|删掉|清空|清除)'
const endField = '(?=$|[.,。;!、]|以及|并且)'

function fieldPatch(input, action, before, changes) {
  const { customFields: patches } = changes
  const title = before?.title || changes.title
  check(Array.isArray(patches) && patches.length && typeof title === 'string', fieldHelp)
  check(!globalFields.test(normalize(input.text)), '全局字段变更请在字段管理中手动操作。')
  const text = normalize(action.evidence)
  const subject = escape(title)
  check(text.includes(normalize(title)), fieldHelp)
  const seen = new Set()
  const other = input.records.some(
    (r) => r.kind === 'person' && r.id !== before?.id && text.includes(normalize(r.title)),
  )
  return patches.map((item) => {
    check(
      item &&
        typeof item.name === 'string' &&
        Object.keys(item).every((key) => ['fieldId', 'name', 'value'].includes(key)),
      fieldHelp,
    )
    const name = normalizeFieldName(item.name)
    const error = fieldNameError(name)
    check(!error, error)
    const key = fieldKey(name)
    check(!seen.has(key), '请为每个字段只指定一个值。')
    seen.add(key)
    const saved = before?.customFields?.find((f) => fieldKey(f.name) === key)
    check(
      !('fieldId' in item) || (saved && item.fieldId === saved.fieldId),
      '字段与联系人不匹配，请重新确认。',
    )
    const field = '(?:(?:自定义)?字段[:,]?)?' + escape(name)
    const named = subject + '的?' + field + '(?:字段值|字段|这一项)?'
    if (item.value === null) {
      const remove = new RegExp(
        '(?:' +
          clearField +
          '(?:联系人)?' +
          named +
          '|' +
          named +
          clearField +
          '|' +
          subject +
          clearField +
          field +
          ')' +
          endField,
      )
      check(saved && remove.test(text), '请明确要从该联系人移除的已有字段。')
    } else {
      check(
        typeof item.value === 'string' && item.value.trim() && action.evidence.includes(item.value),
        fieldHelp,
      )
      // A value elsewhere in the same sentence does not justify assigning it to this person.
      const head = subject + '的?[,]?(?:添加|新增|增加|新建|补充|设置|修改|更新|记录|填写)?(?:一个|一项)?'
      const prefix = patches.length > 1 && !other ? '(?:' + head + '|[,;、])' : head
      const bound = new RegExp(
        prefix +
          field +
          '(?:的?值|,值)?(?:是|为|:|=|设为|设置为|记为|改为|改成|修改为|更新为|换成|填为)' +
          escape(item.value) +
          endField,
      )
      check(bound.test(text), fieldHelp)
    }
    return saved
      ? { fieldId: saved.fieldId, name: saved.name, value: item.value }
      : { name, value: item.value }
  })
}

function statedRelation(text, a, b, label) {
  const name = escape(label)
  const end = '(?:关系)?(?=$|[。.,，;；、!！]|并且|并|同时)'
  const members = (x, y) => {
    const pair = x + '(?:和|与|跟|、|及)' + y
    const declared =
      pair + '(?:之间)?(?:的)?(?:关系)?(?:是|为|系|[:：]|设为|记为|改为|改成|标为|设置为|设成)' + name
    const namedPair = pair + '(?:之间)?的' + name + '关系'
    const direct = x + '(?:是|为|系|设为|记为|记作|标为|加为)' + y + (y === '我' ? '的?' : '的') + name
    return new RegExp('(?:' + declared + '|' + namedPair + '|' + direct + ')' + end).test(text)
  }
  const x = escape(a),
    y = escape(b)
  if (members(x, y) || members(y, x)) return true
  return a === '我' && new RegExp('我的?' + name + '(?:是|为|叫)?' + y + end).test(text)
}

function uniqueName(rows, title, evidence) {
  if (another.test(evidence)) return
  check(
    !rows.some((r) => r.kind === 'person' && !r.deletedAt && normalize(r.title) === normalize(title)),
    '已有人脉同名记录，请先选择已有联系人或说明另建同名联系人。',
    409,
  )
}

export async function checkPersonCreate(db, p) {
  uniqueName(await list(db, 'person'), p.changes.title, p.evidence)
}

function checkValues(text, changes) {
  for (const [key, cue] of Object.entries(contactFields)) {
    if (!(key in changes)) continue
    const value = changes[key] ?? ''
    check(typeof value === 'string', '联系人资料格式无效。')
    const supplied =
      key === 'phone'
        ? text.replace(/[-()]/g, '').includes(normalize(value).replace(/[-()]/g, ''))
        : text.includes(normalize(value))
    if (!value.trim()) {
      check(/清空|移除|去掉|删掉|删除|清除/.test(text) && cue.test(text), '请明确要清空哪项资料。')
      changes[key] = ''
    } else check(supplied, '请在原话中给出要写入的资料。')
  }
}

function existing(rows, id, key) {
  const person = rows.find((r) => r.id === id && r.kind === 'person' && !r.deletedAt)
  check(person, '联系人已不存在，请重新选择。')
  return { key, id, title: person.title, version: person.version }
}

// A new endpoint refers to an earlier person proposal, never to a model-provided
// database ID. Persist the reference plus a name snapshot for the approval card.
export function preparePeople({ input, rows, action, actions, index, ids, changes, before }) {
  const { kind, op, evidence } = action
  const text = normalize(evidence)
  const source = normalize(input.text)
  check(['create', 'update', 'delete'].includes(op), '人脉仅支持新建、修改和移入回收站。')
  check(
    !unclear.test(source) &&
      (op === 'delete' ? remove.test(source) : write.test(source) || (op === 'update' && edit.test(source))),
    '请明确要记录、修改或删除的人脉信息。',
  )
  checkValues(text, changes)
  const focus = before && input.focusId === before.id
  if (kind === 'person') {
    if (before) check(focus || text.includes(normalize(before.title)), '请点名要更改的联系人。')
    if (op === 'delete') {
      const target = '(?:联系人)?' + escape(before.title) + '(?:这个联系人)?'
      const explicit = new RegExp(
        '^(?:请|麻烦)?(?:帮我|给我)?(?:从(?:人脉|通讯录|联系人)(?:里|中)?)?(?:(?:删除|移除|删掉)' +
          target +
          '|(?:把|将)?' +
          target +
          '(?:删除|移除|删掉|移入回收站|放入回收站))[。.!]?$',
      )
      check(explicit.test(source), '删除联系人需要单独明确说明。')
    }
    if ('customFields' in changes) {
      check(op === 'create' || op === 'update', fieldHelp)
      changes.customFields = fieldPatch(input, action, before, changes)
    } else check(!/自定义字段/.test(text), fieldHelp)
    if ('title' in changes) {
      check(
        typeof changes.title === 'string' &&
          text.includes(normalize(changes.title)) &&
          !['我', '本人', '自己'].includes(changes.title.trim()),
        '请明确联系人的姓名。',
      )
      if (op === 'create')
        check(
          !actions
            .slice(0, index)
            .some(
              (a) =>
                a.kind === 'person' &&
                a.op === 'create' &&
                normalize(a.changes.title) === normalize(changes.title),
            ),
          '同一轮出现同名新联系人，请分别确认。',
        )
      if (op === 'create') uniqueName(rows, changes.title, text)
    }
    const person = changes.title || before?.title
    const claim = person && new RegExp(escape(person) + '(?:是|为|记作|记为|设为)我').test(source)
    if (claim && !/备注|说明/.test(source))
      check(
        actions.some((a) => a.kind === 'relation' && a.op !== 'delete' && a.evidence?.includes(person)),
        '请把你们的关系单独列为提案。',
      )
    if (changes.description && !/备注|说明/.test(source))
      check(
        !claim && !source.includes('是' + normalize(changes.description)),
        '请将关系和联系人资料分开记录。',
      )
    return
  }
  const after = { fromId: null, ...before, ...changes }
  if (op === 'create' && !('fromId' in changes)) changes.fromId = null
  const people = keyNames.map((key) => {
    const ref = after[key]
    if (key === 'fromId' && ref === null) return { key, id: null, title: '我' }
    if (typeof ref === 'string' && /^@(?:0|[1-9]\d*)$/.test(ref)) {
      const i = Number(ref.slice(1))
      const parent = actions[i]
      check(
        i < index && parent?.kind === 'person' && parent.op === 'create' && parent.changes.title,
        '关系只能引用前面新建的联系人提案。',
      )
      return { key, proposalId: ids[i], title: parent.changes.title.trim() }
    }
    check(
      input.records.some((r) => r.id === ref && r.kind === 'person') || (before && before[key] === ref),
      needNames,
    )
    return existing(rows, ref, key)
  })
  const [a, b] = people.map((p) => p.title)
  check(a !== b, '同名的关系双方需要手动选定。')
  if (before) {
    check(
      focus ||
        (text.includes(normalize(before.toName)) &&
          (!before.fromId || text.includes(normalize(before.fromName))) &&
          (text.includes(normalize(before.title)) || /关系/.test(text))),
      needNames,
    )
    for (const key of keyNames)
      if (before[key] && before[key] !== after[key]) people.push(existing(rows, before[key], 'old' + key))
  }
  if (op === 'create' || 'title' in changes || keyNames.some((key) => key in changes)) {
    check(typeof after.title === 'string' && after.title.trim(), needNames)
    const renamed =
      before &&
      keyNames.every((key) => before[key] === after[key]) &&
      /修改|变更|改成|改为|重命名/.test(text) &&
      text.includes(normalize(after.title)) &&
      (focus || text.includes(normalize(before.title)))
    const moved =
      before &&
      !('title' in changes) &&
      keyNames.filter((key) => after[key] !== before[key]).length === 1 &&
      people
        .slice(0, 2)
        .some(
          (p) =>
            after[p.key] !== before[p.key] &&
            new RegExp('(?:换成|改成|改为|替换为)' + escape(p.title)).test(text),
        )
    check(
      renamed || moved || statedRelation(text, a, b, after.title),
      '只在原话明确说明两人的具体关系时才建立关系。',
    )
  }
  return people
}

export async function relationReady(db, p) {
  for (const endpoint of p.guards.people) {
    if (!endpoint.proposalId) continue
    const parent = await one(db, 'SELECT * FROM proposals WHERE id=$1 AND "conversationId"=$2', [
      endpoint.proposalId,
      p.conversationId,
    ])
    check(
      parent?.kind === 'person' &&
        parent.op === 'create' &&
        parent.status === 'executed' &&
        parent.receipt?.targetId,
      '请先分别批准并创建关系双方的联系人。',
      409,
    )
    endpoint.id = parent.receipt.targetId
    endpoint.version = 1
  }
}

export async function resolvePeople(db, p, changes) {
  for (const endpoint of p.guards.people) {
    if (endpoint.id === null) continue
    const person = await get(db, 'person', endpoint.id)
    check(
      person && !person.deletedAt && person.version === endpoint.version && person.title === endpoint.title,
      '关系中的联系人已变化，请重新生成提案。',
      409,
    )
    if (endpoint.proposalId) changes[endpoint.key] = person.id
  }
}
