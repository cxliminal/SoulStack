const readRequest =
  /^(?:请|麻烦)?(?:帮我|给我|为我)?(?:介绍|讲解|概括|总结|解读|讲讲|说说|查阅|查看|找找)(?:一下|下)?\s*/u
const source =
  /^(?:我(?:之前|以前|曾经)?(?:记录|记下|整理|保存|收藏|写)(?:过)?的|(?:我的)?(?:笔记|文档|文件)[: ]?|我的(?=.+(?:教程|笔记|文档)$))/u

// A second instruction must still go through normal proposal generation.
export function documentQuestionTitle(text) {
  if (typeof text !== 'string') return ''
  const request = text
    .normalize('NFKC')
    .trim()
    .replace(/[。.!?]+$/, '')
  if (!readRequest.test(request)) return ''
  const subject = request.replace(readRequest, '')
  if (!source.test(subject)) return ''
  const title = subject.replace(source, '').trim()
  if (/[,;。!?\n]|顺便|然后|同时|并(?!行|发)|再帮我|提醒我|帮我(?:记|建|创|删|修|加|设)/u.test(title))
    return ''
  return title.replace(/^[《「“"]|[》」”"]$/gu, '').trim()
}
