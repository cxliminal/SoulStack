// One data-only Office parser per invocation. Never write ZIP contents to disk,
// open external relationships or evaluate formulas.
import { buffer } from 'node:stream/consumers'
import { crc32 } from 'node:zlib'
import { fromBufferPromise } from 'yauzl'
import { SaxesParser } from 'saxes'

const allowed = {
  docx: /^word\/document\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/,
  xlsx: /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/,
}
const mib = 1024 * 1024
const tooLarge = new Error('limit')
const enough = new Error('truncated')
let output = ''
function append(value) {
  output += value.slice(0, 32001 - output.length)
  if (output.length > 32000) throw enough
}

async function entries(zip, type) {
  if (zip.entryCount > 4096) throw tooLarge
  const parts = new Map()
  let total = 0
  for await (const item of zip.eachEntry()) {
    if (!allowed[type].test(item.fileName)) continue
    if (item.isEncrypted() || parts.has(item.fileName)) throw new Error('invalid')
    total += item.uncompressedSize
    if (
      item.uncompressedSize > 16 * mib ||
      total > 32 * mib ||
      parts.size >= 512 ||
      item.uncompressedSize > mib + item.compressedSize * 250
    )
      throw tooLarge
    parts.set(item.fileName, item)
  }
  return [...parts.values()].sort((a, b) => a.fileName.localeCompare(b.fileName, 'en', { numeric: true }))
}

// Parse only visible runs and stored cell values. Shared strings are parsed
// before the worksheets, including rich inline runs split over multiple tags.
async function readPart(zip, entry, strings) {
  const path = entry.fileName
  const sheet = /^xl\/worksheets\/sheet(\d+)/.exec(path)
  const slide = /^ppt\/slides\/slide(\d+)/.exec(path)
  const shared = path === 'xl/sharedStrings.xml'
  const parser = new SaxesParser()
  const stack = []
  let cell,
    value = '',
    stringSize = 0
  if (sheet) append('\n[工作表 ' + sheet[1] + ']\n')
  if (slide) append('\n[幻灯片 ' + slide[1] + ']\n')
  parser.on('doctype', () => {
    throw new Error('DTD')
  })
  parser.on('opentag', (tag) => {
    const name = tag.name.split(':').at(-1)
    stack.push(name)
    if (stack.length > 256) throw tooLarge
    if (sheet && name === 'c') {
      cell = tag.attributes
      value = ''
    }
    if (shared && name === 'si') value = ''
    if (!sheet && !shared && name === 'tab') append('\t')
    if (!sheet && !shared && name === 'br') append('\n')
  })
  function addText(chunk) {
    const name = stack.at(-1)
    if (name !== 't' && !(name === 'v' && sheet)) return
    if (sheet || shared) value += chunk
    else append(chunk)
  }
  parser.on('text', addText)
  parser.on('cdata', addText)
  parser.on('closetag', () => {
    const name = stack.pop()
    if (shared && name === 'si') {
      stringSize += value.length
      if (strings.length >= 100000 || stringSize > 4 * mib) throw tooLarge
      strings.push(value)
    } else if (sheet && name === 'c') {
      const stored = cell.t === 's' ? (/^\d+$/.test(value) ? strings[Number(value)] : '') : value
      if (stored) {
        if (cell.r) append(cell.r + '=')
        append(stored)
        append('\t')
      }
    } else if ((sheet && name === 'row') || (!sheet && !shared && name === 'p')) append('\n')
  })

  const stream = await zip.openReadStreamPromise(entry)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let count = 0,
    crc = 0
  for await (const chunk of stream) {
    count += chunk.length
    if (count > entry.uncompressedSize) throw tooLarge
    crc = crc32(chunk, crc)
    parser.write(decoder.decode(chunk, { stream: true }))
  }
  if (entry.crc32 !== crc || count !== entry.uncompressedSize) throw new Error('invalid')
  parser.write(decoder.decode()).close()
}

try {
  const zip = await fromBufferPromise(await buffer(process.stdin), { strictFileNames: true })
  try {
    const strings = []
    for (const entry of await entries(zip, process.argv[2])) await readPart(zip, entry, strings)
  } finally {
    zip.close()
  }
} catch (e) {
  if (e !== enough) process.exit(e === tooLarge ? 4 : 1)
}
process.stdout.write(output)
