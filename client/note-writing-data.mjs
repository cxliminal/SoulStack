// Only change the source range requested by the writer. Keep an escaped
// pipe inside its cell, including the separator in [[path\|alias]].
function splitRow(row) {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll('\\|', '|'))
}

export function parseTable(source) {
  const [header, separator, ...rows] = source.split('\n').map(splitRow)
  if (!separator || header.length !== separator.length || !separator.every((cell) => /^:?-+:?$/.test(cell)))
    return null
  const width = Math.max(header.length, ...rows.map((row) => row.length))
  // A very large table stays editable as source without creating thousands of input controls.
  if (width > 40 || (rows.length + 1) * width > 2000) return null
  return {
    rows: [header, ...rows].map((row) => Array.from({ length: width }, (_, i) => row[i] ?? '')),
    rules: separator,
  }
}
export function serializeTable(rows, rules = []) {
  const count = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const makeRow = (row) =>
    '| ' +
    Array.from({ length: count }, (_, i) =>
      (row[i] ?? '')
        .replace(/\r?\n/g, ' ')
        .trim()
        .replace(/(?<!\\)\|/g, '\\|'),
    ).join(' | ') +
    ' |'
  return [
    makeRow(rows[0]),
    makeRow(Array.from({ length: count }, (_, i) => rules[i] || '---')),
    ...rows.slice(1).map(makeRow),
  ].join('\n')
}

export function webURL(value) {
  return (
    typeof value === 'string' && /^(?:https?:\/\/|mailto:)/i.test(value) && !/[\s<>"\\\x00-\x1f]/.test(value)
  )
}
function webLink(label, href) {
  if (!webURL(href)) return label
  return (
    '[' + label.replace(/([\[\]])/g, '\\$1') + '](' + href.replaceAll('(', '%28').replaceAll(')', '%29') + ')'
  )
}
function fenced(code) {
  let fence = '```'
  while (code.includes(fence)) fence += '`'
  return '\n\n' + fence + '\n' + code.trimEnd() + '\n' + fence + '\n\n'
}
function inline(value, mark) {
  return value.trim() ? value.replace(/\S[\s\S]*?(?=\s*$)/, (s) => mark + s + mark) : value
}

// A detached template is inert: images, trackers and styles in an HTML
// clipboard never run or get fetched. Convert only the supported structure.
export function pastedMarkdown(clipboard) {
  const plain = clipboard.getData('text/plain') || ''
  const html = clipboard.getData('text/html') || ''
  if (!html || html.length > 4_000_000 || /class=["'][^"']*\bcm-(?:content|line)\b/.test(html)) {
    const rows = plain
      .trimEnd()
      .split(/\r?\n/)
      .map((row) => row.split('\t'))
    if (rows.length > 1 && rows[0].length > 1 && rows.every((row) => row.length === rows[0].length))
      return serializeTable(rows)
    return null
  }
  const fragment = document.createElement('template')
  fragment.innerHTML = html
  if (
    !fragment.content.querySelector(
      'h1,h2,h3,h4,h5,h6,b,strong,i,em,del,s,code,mark,ol,ul,table,blockquote,pre,a[href],hr,img',
    )
  )
    return null
  function read(node, depth = 0) {
    if (depth > 48) throw new Error('内容层级太深')
    if (node.nodeType === 3) return node.data.replace(/[\t\r\n ]+/g, ' ')
    if (node.nodeType !== 1 && node.nodeType !== 11) return ''
    const tag = node.nodeName.toLowerCase()
    if (
      [
        'script',
        'style',
        'svg',
        'object',
        'iframe',
        'noscript',
        'template',
        'form',
        'video',
        'audio',
      ].includes(tag) ||
      node.hidden
    )
      return ''
    const children = () => Array.from(node.childNodes, (child) => read(child, depth + 1)).join('')
    if (/^h[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + children().trim() + '\n\n'
    switch (tag) {
      case 'b':
      case 'strong':
        return inline(children(), '**')
      case 'i':
      case 'em':
        return inline(children(), '*')
      case 'del':
      case 's':
        return inline(children(), '~~')
      case 'mark':
        return inline(children(), '==')
      case 'code':
        return inline(node.textContent, node.textContent.includes('`') ? '``' : '`')
      case 'pre':
        return fenced(node.textContent)
      case 'hr':
        return '\n\n---\n\n'
      case 'a':
        return webLink(children(), node.getAttribute('href'))
      case 'img':
        return webLink(node.getAttribute('alt') || '图片', node.getAttribute('src'))
      case 'br':
        return '\n'
      case 'blockquote':
        return '\n\n' + children().trim().replace(/^/gm, '> ') + '\n\n'
      case 'li': {
        const parent = node.parentElement
        const marker =
          parent?.nodeName === 'OL'
            ? Array.prototype.indexOf.call(parent.children, node) + Number(parent.start ?? 1) + '. '
            : '- '
        return marker + children().trim().replace(/\n+/g, '\n  ') + '\n'
      }
      case 'input':
        return node.type === 'checkbox' ? (node.checked ? '[x] ' : '[ ] ') : ''
      case 'table': {
        const rows = Array.from(node.rows, (row) => Array.from(row.cells, (cell) => read(cell, depth + 1)))
        if (!rows[0]?.length || rows.length > 5000 || rows.some((row) => row.length > 128))
          throw new Error('表格太大')
        return '\n\n' + serializeTable(rows) + '\n\n'
      }
      case 'ul':
      case 'ol':
      case 'p':
      case 'div':
        return '\n' + children() + '\n'
      default:
        return children()
    }
  }
  try {
    return (
      read(fragment.content)
        .replace(/\n{3,}/g, '\n\n')
        .trim() || null
    )
  } catch {
    return null
  }
}

export function paragraphMove(doc, start, last, before) {
  if (before >= start && before <= last + 1) return null
  const moved = doc.sliceString(doc.line(start).from, doc.line(last).to)
  if (before < start) {
    const from = doc.line(before).from
    const old = doc.sliceString(from, doc.line(start - 1).to)
    return {
      changes: { from, to: doc.line(last).to, insert: moved + '\n' + old },
      selection: { anchor: from },
    }
  }
  const old = doc.sliceString(doc.line(last + 1).from, doc.line(before - 1).to)
  const from = doc.line(start).from
  return {
    changes: { from, to: doc.line(before - 1).to, insert: old + '\n' + moved },
    selection: { anchor: from + old.length + 1 },
  }
}

// Browsers may omit the source for privacy. Only use fields delivered by
// this paste event, never request clipboard access or fetch the page.
export function excerptSource(clipboard) {
  const html = clipboard.getData('text/html') || ''
  const uri = clipboard
    .getData('text/uri-list')
    ?.split(/\r?\n/)
    .find((s) => s && !s.startsWith('#'))
  const [moz, title] = clipboard.getData('text/x-moz-url')?.split(/\r?\n/) || []
  if (
    !uri &&
    !moz &&
    (!html || html.length > 4_000_000 || /class=["'][^"']*\bcm-(?:content|line)\b/.test(html))
  )
    return null
  const fragment = document.createElement('template')
  if (html.length <= 4_000_000) fragment.innerHTML = html
  const node = fragment.content
  const url = [
    uri,
    moz,
    html.match(/^SourceURL:([^\n]+)/im)?.[1].trim(),
    node.querySelector('link[rel=canonical]')?.getAttribute('href'),
    node.querySelector('meta[property="og:url"]')?.getAttribute('content'),
    node.querySelector('blockquote[cite]')?.getAttribute('cite'),
  ].find((value) => webURL(value) && /^https?:\/\//i.test(value))
  const label =
    title ||
    node.querySelector('title,h1,h2,h3')?.textContent.trim() ||
    node.querySelector('meta[property="og:title"]')?.getAttribute('content')
  return { url: url || '', title: (label || '').slice(0, 320) }
}
export function excerptMarkdown({ text, title, url, date }) {
  const label = title.trim().replace(/[\r\n]+/g, ' ') || url.trim() || '网页摘录'
  const source = webLink(label, url.trim())
  return text.trim().replace(/^/gm, '> ') + '\n\n来源 · ' + source + ' · ' + date
}

const imagePattern = /\.(?:png|apng|gif|webp|jpe?g)$/i
export const assetURL = (asset, download = false) =>
  '/api/notes/assets/' + asset.id + (download ? '?download' : '')
export const isImage = (path) => imagePattern.test(path)
export const isEmbeddable = (path) =>
  isImage(path) || /\.(?:pdf|mp3|wav|m4a|mov|mp4|flac|ogg|oga|opus|webm|heic|avif|bmp|tiff?)$/i.test(path)
