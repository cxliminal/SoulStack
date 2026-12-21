import React from 'react'
import {
  House,
  Sun,
  CalendarDays,
  ListTodo,
  Folder,
  BookOpen,
  Bookmark,
  NotebookPen,
  Star,
  Heart,
  Flag,
  Pin,
  Clock3,
  Coffee,
  Zap,
  Sparkles,
  Inbox,
  MessageCircle,
  Bell,
  Compass,
  Cake,
  Tags,
  Contact,
  Network,
  Timer,
  Settings2,
} from 'lucide-react'
import { dockExtensions, workspacePages, utilityPages } from '../shared/dock.mjs'

const art = {
  home: [House, '首页'],
  sun: [Sun, '晴天'],
  calendar: [CalendarDays, '日历'],
  check: [ListTodo, '清单'],
  folder: [Folder, '文件夹'],
  book: [BookOpen, '书本'],
  bookmark: [Bookmark, '书签'],
  pen: [NotebookPen, '笔记'],
  star: [Star, '星标'],
  heart: [Heart, '爱心'],
  flag: [Flag, '旗帜'],
  pin: [Pin, '图钉'],
  clock: [Clock3, '时钟'],
  coffee: [Coffee, '咖啡'],
  zap: [Zap, '闪电'],
  sparkles: [Sparkles, '星光'],
  inbox: [Inbox, '收件箱'],
  chat: [MessageCircle, '气泡'],
  bell: [Bell, '提醒'],
  compass: [Compass, '指南针'],
}
export const dockArt = art
const extras = {
  birthdays: Cake,
  categories: Tags,
  'person-fields': Contact,
  'relation-types': Network,
  review: BookOpen,
  'review-settings': Settings2,
  focus: Timer,
}
export function dockTargets(nav, modules, extensions, ModuleIcon) {
  const targets = new Map()
  for (const key of [...workspacePages, ...utilityPages]) {
    const [name, icon] = nav[key]
    targets.set(key, {
      key,
      route: key,
      name,
      Icon: icon ?? extras[key],
      group: workspacePages.includes(key) ? '工作区' : '工具与设置',
    })
  }
  for (const ext of dockExtensions(modules, extensions)) {
    const Icon = nav[ext.route]?.[1] || ((props) => <ModuleIcon name={ext.icon} {...props} />)
    targets.set(ext.key, { key: ext.key, route: ext.route, name: ext.label, Icon, group: '已安装扩展' })
  }
  return targets
}
export function dockButton(targets, item) {
  const target = targets.get(item.key)
  if (!target) return null
  return { ...target, label: item.label || target.name, Icon: art[item.icon]?.[0] || target.Icon }
}
