import React from 'react'
import { AlertTriangle, ShieldAlert, Trash2 } from 'lucide-react'
import { labels, useStack } from './common'
import { PageShell } from './page-shell'

const IMPACT_NOTES = {
  project: [
    '项目主体及其独有手动上传的附件将被永久清除，无法恢复。',
    '关联到该项目的待办不会丢失，但会自动解除与该项目的关联。',
    '原始对话记录、审批记录与历史操作回执仍会完整保留用于审计。',
  ],
  learningPlan: [
    '学习计划及其独有附件将被永久清除。',
    '关联的学习待办会解除计划归属，但待办与对话原件仍保留。',
  ],
  learningStage: [
    '该阶段本身将被永久删除。',
    '挂在该阶段下的待办与学习记录会解除阶段关联，记录本身保留。',
  ],
  learningEntry: ['仅此学习记录独有的手动附件会被清除，对话原件与所属学习计划保留。'],
  learningCard: ['该闪卡的间隔复习历史与独有附件将被永久删除，对话原件保留。'],
  learningResource: ['仅删除该资料与进度记录，所属学习计划不受影响。'],
  learningBlocker: ['仅删除此疑问卡点，已由其生成的复习卡片仍保留。'],
  task: ['仅此待办独有的手动附件与子步骤会被永久删除，对话原件保留。'],
  person: [
    '与此联系人相连的所有人脉关系（含回收站中的关系）将同步永久删除。',
    '其他联系人的档案与通话/对话记录仍完整保留。',
  ],
  relation: ['仅删除该条关系连线，双方联系人档案均完整保留。'],
}

export function PurgePage({ record, onClose }) {
  const { act } = useStack()
  if (!record) return null
  const impacts = IMPACT_NOTES[record.kind] || ['该记录将从本机数据库永久清除，无法恢复；原始对话与回执仍保留。']

  return (
    <PageShell
      title="确认永久删除记录"
      subtitle="此操作不可撤销，请仔细核对以下删除影响范围"
      badge={<span className="sp-pill err">高危不可逆操作</span>}
      onBack={onClose}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
            <ShieldAlert size={28} color="#dc2626" />
            <div>
              <div className="meta">即将永久删除的{labels[record.kind] || '记录'}</div>
              <h2 style={{ margin: '2px 0 0', fontSize: 20 }}>「{record.title}」</h2>
            </div>
          </div>

          <div className="sp-info-list" style={{ marginBottom: 20 }}>
            {impacts.map((line, i) => (
              <div key={i} className="sp-info-row">
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <AlertTriangle size={15} color="#d97706" style={{ marginTop: 3 }} />
                  <span>{line}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="actions">
            <button type="button" className="outline" onClick={onClose}>
              取消并返回
            </button>
            <button
              type="button"
              className="destruct"
              onClick={() => {
                onClose()
                act(record, 'purge', {}, record.id)
              }}
            >
              <Trash2 size={15} /> 确认永久删除
            </button>
          </div>
        </div>

        <div className="soul-page-card">
          <div className="sp-section-head">
            <h3>替代建议</h3>
          </div>
          <p className="meta">
            若只是希望暂时隐藏该记录，可直接留在回收站或使用「恢复」功能；SoulStack 在回收站中不会将记录送入 AI 上下文，也不会触发提醒。
          </p>
        </div>
      </div>
    </PageShell>
  )
}
