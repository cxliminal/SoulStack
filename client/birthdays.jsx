import React, { useState } from 'react'
import { Cake, ChevronRight, Search, Settings2, Bell, RotateCcw } from 'lucide-react'
import { api, Busy, useStack, reminderNames } from './common'
import { Modal } from './page-shell'
import { BirthdayAlerts, alertError } from './typed-fields'
import { alertLabel, defaultAlerts, fieldKey } from '../shared/person-fields.mjs'
import './birthdays.css'

const distance = (date, today) => Math.round((Date.parse(date) - Date.parse(today)) / 86400000)

function Settings({ onCancel }) {
  const { data, refresh, toast } = useStack()
  const [{ version }] = useState(data.birthdaySettings)
  const [alerts, setAlerts] = useState(data.birthdayDefaults)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(e) {
    e.preventDefault()
    if (busy || alertError(alerts)) return
    setBusy(true)
    try {
      await api('birthday-settings', { version, alerts })
      await refresh()
      onCancel()
      toast('已保存默认生日提醒')
    } catch (err) {
      setError(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="details" onSubmit={save}>
      <p className="meta">将同步到所有跟随默认设置的生日。单独自定义或关闭的提醒保持不变。</p>
      <BirthdayAlerts alerts={alerts} onChange={setAlerts} />
      {!alerts.length && <p className="warning">保存后，所有跟随默认设置的生日将停止提醒。</p>}
      <button
        type="button"
        className="link birthday-reset"
        disabled={busy}
        onClick={() => setAlerts(defaultAlerts)}
      >
        <RotateCcw size={14} />
        恢复初始设置
      </button>
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="outline" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button className="primary" disabled={busy || !!alertError(alerts)}>
          {busy && <Busy />} 保存默认提醒
        </button>
      </div>
    </form>
  )
}

export function Birthdays({ onClose, embedded = false }) {
  const { data, open, permission, edit } = useStack()
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const allPeople = data.records.filter((p) => p.kind === 'person' && !p.deletedAt)
  const people = new Map(allPeople.map((p) => [p.id, p]))
  const withBirthdayIds = new Set(data.birthdays.map((b) => b.personId))
  const missingBirthdayPeople = allPeople.filter((p) => !withBirthdayIds.has(p.id))
  const list = data.birthdays.filter((b) => {
    const person = people.get(b.personId)
    return person && fieldKey(person.title).includes(fieldKey(query))
  })
  const upcoming30 = data.birthdays.filter((b) => b.nextBirthday && distance(b.nextBirthday, data.today) <= 30)
  const nearest = [...data.birthdays]
    .filter((b) => b.nextBirthday)
    .sort((a, b) => distance(a.nextBirthday, data.today) - distance(b.nextBirthday, data.today))[0]
  const nearestDays = nearest ? distance(nearest.nextBirthday, data.today) : null
  const nearestPerson = nearest ? people.get(nearest.personId) : null

  return (
    <Modal
      title={editing ? '默认生日提醒策略' : '生日提醒与农历纪念日中心'}
      subtitle="统一管理公历与农历生日的年度倒计时、默认提前提醒规则与待补录人脉清单"
      className="birthdays"
      embedded={embedded}
      card={false}
      onClose={editing ? () => setEditing(false) : onClose}
      headerActions={
        !editing && (
          <button type="button" className="outline" onClick={() => setEditing(true)}>
            <Settings2 size={15} /> 修改默认提醒规则
          </button>
        )
      }
    >
      {editing ? (
        <div className="soul-page-card" style={{ maxWidth: 680 }}>
          <Settings onCancel={() => setEditing(false)} />
        </div>
      ) : (
        <>
          <div className="sp-kpi-grid">
            <div className="sp-kpi-card">
              <span className="sp-kpi-label"><Cake size={14} /> 已登记生日</span>
              <strong className="sp-kpi-value accent">{data.birthdays.length}</strong>
              <span className="sp-kpi-sub">占全部人脉 {allPeople.length ? Math.round((data.birthdays.length / allPeople.length) * 100) : 0}%</span>
            </div>
            <div className="sp-kpi-card">
              <span className="sp-kpi-label"><Bell size={14} /> 30 天内寿星</span>
              <strong className="sp-kpi-value ok">{upcoming30.length}</strong>
              <span className="sp-kpi-sub">提前备礼不遗漏</span>
            </div>
            <div className="sp-kpi-card">
              <span className="sp-kpi-label">最近一位寿星</span>
              <strong className="sp-kpi-value" style={{ fontSize: 19, marginTop: 4 }}>
                {nearestPerson ? nearestPerson.title : '—'}
              </strong>
              <span className="sp-kpi-sub">
                {nearestPerson
                  ? nearestDays === 0
                    ? '就是今天！'
                    : nearestDays === 1
                      ? '就在明天'
                      : `${nearestDays} 天后 (${nearest.nextBirthday})`
                  : '暂无排期'}
              </span>
            </div>
            <div className="sp-kpi-card">
              <span className="sp-kpi-label">待补录生日人脉</span>
              <strong className="sp-kpi-value warn">{missingBirthdayPeople.length}</strong>
              <span className="sp-kpi-sub">右侧可一键补录</span>
            </div>
          </div>

          <div className="sp-two-col">
            <div className="soul-page-card">
              <div className="birthday-settings" style={{ marginBottom: 14 }}>
                <div className="line">
                  <strong>
                    <Bell size={16} /> 默认每年提醒 · 北京时间
                  </strong>
                  <button className="link" onClick={() => setEditing(true)}>
                    <Settings2 size={15} />
                    修改默认
                  </button>
                </div>
                <p>{alertLabel(data.birthdayDefaults)}</p>
              </div>
              {permission && permission.status !== 'granted' && (
                <button className="link birthday-permission" onClick={() => edit({ special: 'notifications' })}>
                  本机通知尚未授权或不可用，检查通知设置 <ChevronRight size={14} />
                </button>
              )}
              {data.birthdays.length > 3 && (
                <div className="searchbox" style={{ margin: '12px 0' }}>
                  <Search size={15} />
                  <input
                    type="search"
                    aria-label="搜索生日"
                    placeholder="搜索联系人姓名"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              <div className="birthday-list">
                {list.map(({ personId, fieldId, nextBirthday, nextAlert, last }) => {
                  const person = people.get(personId)
                  const field = person.customFields.find((f) => f.fieldId === fieldId)
                  const days = nextBirthday && distance(nextBirthday, data.today)
                  return (
                    <button className="birthday-item" key={personId + fieldId} onClick={() => open(personId)}>
                      <div className="birthday-stamp">
                        <Cake size={20} />
                        {!nextBirthday ? '待核对' : days === 0 ? '今天' : days === 1 ? '明天' : days + ' 天后'}
                      </div>
                      <div className="birthday-copy">
                        <strong>
                          {person.title}
                          {person.organization && <small> · {person.organization}</small>}
                        </strong>
                        <span>
                          {field.name} · {field.value}
                        </span>
                        {nextBirthday && <span>下次生日 {nextBirthday}</span>}
                        <small>
                          {!nextBirthday
                            ? '请在联系人档案核对日期'
                            : nextAlert
                              ? '下次提醒 ' + nextAlert.replace('T', ' ')
                              : field.alerts.length
                                ? '暂无后续提醒'
                                : '不提醒'}
                        </small>
                        {last && (
                          <small className={last.status !== 'sent' ? 'danger' : ''}>
                            上次提醒 {last.time.replace('T', ' ')} · {reminderNames[last.status]} {last.error}
                          </small>
                        )}
                      </div>
                      <ChevronRight size={16} />
                    </button>
                  )
                })}
                {!list.length && (
                  <p className="meta">
                    {query ? '没有找到这位联系人。' : '在编辑联系人时添加「生日」字段，即可自动开启年度提醒。'}
                  </p>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div className="soul-page-card">
                <div className="sp-section-head">
                  <h3>待补录生日的联系人 ({missingBirthdayPeople.length})</h3>
                </div>
                {missingBirthdayPeople.length ? (
                  <div className="sp-info-list">
                    {missingBirthdayPeople.slice(0, 10).map((p) => (
                      <button key={p.id} type="button" className="sp-info-row clickable" onClick={() => edit(p)}>
                        <div style={{ minWidth: 0 }}>
                          <strong>{p.title}</strong>
                          {p.organization && <div className="meta">{p.organization}</div>}
                        </div>
                        <span className="sp-pill purple">去补录</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="meta">所有联系人均已登记生日或暂未添加人脉。</p>
                )}
              </div>

              <div className="soul-page-card">
                <div className="sp-section-head">
                  <h3>农历与闰月换算规则</h3>
                </div>
                <p className="meta">
                  支持公历与农历生日自动按年换算。遇到没有对应闰月的年份，自动按当年的同名平月提醒；当月没有对应日期（如农历大月三十遇小月二十九、公历 2 月 29 日遇平年）时，自动按月末提醒。
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
