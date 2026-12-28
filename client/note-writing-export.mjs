import { Marked } from 'marked'
import { localLink, propertiesOf, stripComments, wikiParts, wikiPattern } from '../shared/note-document.mjs'
import { resolveLink } from '../shared/note-catalog.mjs'
import { webURL } from './note-writing-data.mjs'

function escape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

// Use a whitelist renderer. Do not expand another note, include its private
// contents, interpret raw HTML, or load a remote image on export.
export function richHTML(markdown, { index, path = '', title = '', printing = false } = {}) {
  function asset(link, syntax) {
    const { target, alias, embed } = link
    const item = index && resolveLink(index, path, target, syntax)
    const size = /^(\d{1,4})(?:x\d{1,4})?$/.exec(alias)
    const caption = alias && !size ? alias : target || link.anchor
    if (printing && item?.asset && embed && /\.(?:png|apng|gif|webp|jpe?g)$/i.test(item.path)) {
      return (
        '<img src="/api/notes/assets/' +
        encodeURIComponent(item.id) +
        '" alt="' +
        escape(caption) +
        '"' +
        (size ? ' width="' + size[1] + '"' : '') +
        '>'
      )
    }
    return escape(caption)
  }
  const wiki = new RegExp('^' + wikiPattern.source)
  const md = new Marked({
    breaks: true,
    gfm: true,
    extensions: [
      {
        name: 'internal',
        level: 'inline',
        start: (src) => src.search(/!?\[\[/),
        tokenizer(src) {
          const match = src.match(wiki)
          if (match) return { type: 'internal', raw: match[0] }
        },
        renderer(token) {
          return asset(wikiParts(token.raw), 'wiki')
        },
      },
      {
        name: 'highlight',
        level: 'inline',
        start: (src) => src.indexOf('=='),
        tokenizer(src) {
          const match = /^==([^=\n]+)==/.exec(src)
          if (match) return { type: 'highlight', raw: match[0], text: match[1] }
        },
        renderer(token) {
          return '<mark>' + escape(token.text) + '</mark>'
        },
      },
    ],
    renderer: {
      html: ({ text }) => escape(text),
      image({ text, href }) {
        const local = localLink(href)
        return local ? asset({ ...local, embed: true, alias: text }, 'markdown') : escape(text || '图片')
      },
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens)
        return webURL(href) ? '<a href="' + escape(href) + '">' + label + '</a>' : label
      },
      checkbox: ({ checked }) => (checked ? '☑ ' : '☐ '),
    },
  })
  const { end } = propertiesOf(markdown)
  return (title ? '<h1>' + escape(title) + '</h1>' : '') + md.parse(stripComments(markdown.slice(end)))
}
export async function copyRich(markdown, options) {
  const html = richHTML(markdown, options)
  const text = stripComments(markdown.slice(propertiesOf(markdown).end))
  if (!navigator.clipboard?.write || !globalThis.ClipboardItem)
    throw new Error('当前窗口不支持复制富文本，请换用浏览器或下载 Markdown。')
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    }),
  ])
}

export async function printNote(markdown, options) {
  const sheet = document.createElement('article')
  sheet.className = 'nt-print-sheet'
  sheet.setAttribute('aria-hidden', 'true')
  sheet.innerHTML = richHTML(markdown, { ...options, printing: true })
  document.querySelectorAll('body > .nt-print-sheet').forEach((el) => el.remove())
  document.body.append(sheet)
  const dispose = () => {
    sheet.remove()
    window.removeEventListener('afterprint', dispose)
    clearTimeout(timeout)
  }
  const timeout = setTimeout(dispose, 120_000)
  window.addEventListener('afterprint', dispose, { once: true })
  try {
    await Promise.all([...sheet.querySelectorAll('img')].map((image) => image.decode().catch(() => {})))
    if (!sheet.isConnected) return
    const bridge = window.webkit?.messageHandlers?.printSoulNote
    if (bridge) {
      clearTimeout(timeout)
      await bridge.postMessage(null)
      dispose()
    } else window.print()
  } catch (error) {
    dispose()
    throw error
  }
}
