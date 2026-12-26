import React from 'react'
import {
  Blocks,
  Database,
  Plug,
  Terminal,
  TrendingUp,
  Landmark,
  BookOpen,
  Briefcase,
  Table2,
  Kanban,
  ShoppingBag,
  Wallet,
  FlaskConical,
  Scale,
  FileSpreadsheet,
  Package,
  ClipboardList,
  Target,
  BarChart3,
  Star,
  Sparkles,
  Download,
  Clapperboard,
  Music2,
} from 'lucide-react'

const ICON_MAP = {
  Database,
  Plug,
  Terminal,
  TrendingUp,
  Landmark,
  BookOpen,
  Briefcase,
  Blocks,
  Table2,
  Kanban,
  Sparkles,
  ShoppingBag,
  Wallet,
  FlaskConical,
  Scale,
  FileSpreadsheet,
  Package,
  ClipboardList,
  Target,
  BarChart3,
  Star,
  Download,
  Clapperboard,
  Music2,
}

export function ModuleIcon({ name, size = 19, ...rest }) {
  const Icon = ICON_MAP[name] || Blocks
  return <Icon size={size} {...rest} />
}
