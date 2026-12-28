import React, { useId, useState } from 'react'
import { dayQuestion } from '../shared/day-agenda.mjs'
import {
  AlarmClock,
  Bookmark,
  CalendarRange,
  CheckCheck,
  FileSearch,
  FolderOpen,
  ListChecks,
  MessagesSquare,
  NotebookPen,
  PanelsTopLeft,
  RefreshCw,
  ShieldCheck,
  SquareTerminal,
  Wrench,
  Zap,
} from 'lucide-react'

// The three glass sheets echo the app mark. Use the selected scene's pigments
// for the glass, reflections and water rather than baking in the lake palette.
export function ChatEmblem() {
  const id = useId().replaceAll(':', '')
  const paint = (name) => 'url(#' + id + name + ')'
  const face = 'M-38 -5 Q-45 -1 -38 3 L-6 20 Q0 23 6 20 L38 3 Q45 -1 38 -5 L6 -22 Q0 -25 -6 -22Z'
  return (
    <svg viewBox="0 0 300 116" className="chat-emblem" aria-hidden="true">
      <defs>
        <linearGradient id={id + 'edge'}>
          <stop stopColor="var(--deep)" />
          <stop offset=".08" stopColor="var(--accent-2)" />
          <stop offset=".45" stopColor="var(--deep)" />
          <stop offset=".52" stopColor="var(--accent)" />
          <stop offset=".96" stopColor="var(--accent-2)" />
          <stop offset="1" stopColor="var(--deep)" />
        </linearGradient>
        <linearGradient id={id + 'glass'} x1="0" y1="0" x2=".87" y2=".94">
          <stop stopColor="white" />
          <stop offset=".36" stopColor="var(--light)" />
          <stop offset=".74" stopColor="var(--accent-2)" />
          <stop offset="1" stopColor="var(--deep)" />
        </linearGradient>
        <linearGradient id={id + 'top'} x1="0" y1="0" x2=".97" y2=".3">
          <stop stopColor="white" />
          <stop offset=".26" stopColor="var(--light)" />
          <stop offset=".68" stopColor="var(--accent-2)" />
          <stop offset="1" stopColor="var(--accent)" />
        </linearGradient>
        <linearGradient id={id + 'rim'} x2=".76" y2="1">
          <stop stopColor="white" />
          <stop offset=".52" stopColor="white" stopOpacity=".35" />
          <stop offset="1" stopColor="var(--light)" />
        </linearGradient>
        <radialGradient id={id + 'shade'}>
          <stop stopColor="var(--deep)" stopOpacity=".44" />
          <stop offset="1" stopColor="var(--deep)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'wave'}>
          <stop stopColor="currentColor" stopOpacity="0" />
          <stop offset=".28" stopColor="currentColor" stopOpacity=".55" />
          <stop offset=".62" stopColor="currentColor" stopOpacity=".65" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g transform="translate(150 90)">
        <ellipse rx="59" ry="11" fill={paint('shade')} />
        <g fill="none" className="chat-ripples">
          <ellipse rx="128" ry="21" stroke={paint('wave')} opacity=".35" />
          <ellipse rx="89" ry="15" stroke={paint('wave')} opacity=".55" />
          <ellipse rx="66" ry="11" stroke={paint('wave')} opacity=".7" />
          <path
            d="M-90 7 Q-59 19 8 16 M48 -9 Q83 -4 61 4 M-66 2 Q-73 -3 -50 -8"
            stroke="white"
            strokeLinecap="round"
            strokeWidth="1.5"
            opacity=".7"
          />
        </g>
      </g>
      {[67, 50, 33].map((y, i) => (
        <g key={y} transform={'translate(150 ' + y + ')'}>
          <g className={'chat-sheet sheet-' + i}>
            <path
              d="M-41.5 -1 V5 Q-41.5 8 -38 10 L-6 27 Q0 30 6 27 L38 10 Q41.5 8 41.5 5 V-1Z"
              fill={paint('edge')}
              opacity=".96"
            />
            <path d={face} fill={paint(i === 2 ? 'top' : 'glass')} stroke={paint('rim')} strokeWidth="1.4" />
            {i !== 2 && <path d={face} fill="var(--deep)" opacity={i ? '.2' : '.4'} />}
            {i === 2 && <path d="M-17 -4 Q0 4 17 -4 Q0 15 -17 -4" fill="#fff" />}
          </g>
        </g>
      ))}
    </svg>
  )
}

const everyday = [
  [
    [AlarmClock, '设个提醒', '明天上午十点提醒我给植物浇水'],
    [ListChecks, '梳理今天', dayQuestion],
    [NotebookPen, '整理笔记', '帮我整理最近的笔记，按主题归纳要点，并附上来源。'],
    [Bookmark, '记住偏好', '以后旅行优先找地铁站附近的酒店'],
  ],
  [
    [CalendarRange, '安排本周', '帮我看看本周的日程和待办，列出适合安排专注的空闲时间。'],
    [PanelsTopLeft, '推进项目', '梳理进行中的项目，列出各个项目最需要推进的一件事。'],
    [MessagesSquare, '回顾会议', '帮我回顾最近一次会议，列出关键决定和待跟进的事项。'],
    [CheckCheck, '复盘今天', '总结今天完成的待办，再列出还没做完、明天需要继续的事。'],
  ],
]
const work = [
  [Wrench, '查询技能', '有哪些可用的本机技能？'],
  [FileSearch, '查阅资料', '查阅挂载目录里的项目说明，列出文件来源'],
  [FolderOpen, '梳理目录', '帮我梳理当前工作目录的结构，标出重要文件和用途。'],
  [SquareTerminal, '检查环境', '在第一个工作目录运行 ls，列出文件'],
]

export function ChatIntro({ working = false }) {
  return (
    <div className="chat-intro">
      <ChatEmblem />
      <h2>{working ? '想交给我什么任务？' : '今天想从哪里开始？'}</h2>
    </div>
  )
}

export function ChatStarters({ working, onPick, onPreview }) {
  const [group, setGroup] = useState(0)
  const choices = working ? work : everyday[group]
  return (
    <div className="chat-starters" role="group" aria-label="起草消息" onMouseLeave={() => onPreview('')}>
      {choices.map(([Icon, name, prompt]) => (
        <button
          key={name}
          type="button"
          aria-description={prompt}
          onPointerEnter={(e) => {
            if (e.pointerType === 'mouse') onPreview(prompt)
          }}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) onPreview(prompt)
          }}
          onBlur={() => onPreview('')}
          onClick={() => onPick(prompt)}
        >
          <Icon size={16} />
          {name}
        </button>
      ))}
      {!working && (
        <button
          type="button"
          className="starter-refresh"
          aria-label="换一组建议"
          title="换一组建议"
          onPointerEnter={() => onPreview('')}
          onClick={() => {
            onPreview('')
            setGroup((group + 1) % everyday.length)
          }}
        >
          <RefreshCw size={15} />
        </button>
      )}
    </div>
  )
}

// Directory names are unbounded. Show the full list on hover while keeping
// the approval requirement readable, even on a narrow thread.
export function ChatMount({ dirs }) {
  const label = dirs.length ? '只读挂载：' + dirs.map((dir) => dir.label).join('、') : '未挂载本地目录'
  return <span className="chat-mount truncate" title={label}>{label}</span>
}

export function ChatPolicy({ working, autoTools, autoRecords, provider, mountedDirs, hasSession }) {
  const automatic = autoRecords || (working && autoTools)
  const Icon = automatic ? Zap : ShieldCheck
  const policy = working ? (
    [
      autoTools ? '已授权工具自动执行' : '工具操作逐次确认',
      autoRecords ? '已授权提案自动执行' : '记录变更需审批',
      '语音仅使用只读助手',
    ].join(' · ')
  ) : (
    <>
      <ChatMount dirs={mountedDirs} />
      ，{autoRecords ? '已授权的记录操作自动执行' : '修改记录前会请你确认'}
    </>
  )
  return (
    <div className={'chat-policy' + (automatic ? ' automatic' : '')}>
      <Icon size={14} />
      <span>
        <span className="chat-provider">
          {provider.shortLabel}
          {hasSession ? ' 会话' : ' 新会话'} ·{' '}
        </span>
        {policy}
      </span>
    </div>
  )
}
