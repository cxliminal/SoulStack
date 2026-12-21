import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { crc32, deflateRawSync } from 'node:zlib'
import { extract } from '../server/extract.mjs'

const read = (path, data) => extract({ path, bytes: Buffer.from(data) })
const native =
  process.platform === 'darwin' && existsSync(new URL('../native/build/Extract', import.meta.url))

test('多种代码、中文、Markdown 和表格仅读入传入数据', async () => {
  for (const path of ['纸船/资料.md', '../fake.log', '任务.csv', '脚本.ts', '记录.json', 'README']) {
    assert.deepEqual(await read(path, '月湾,7\nGo'), { mode: 'text', text: '月湾,7\nGo' })
  }
  assert.equal((await read('一个字.txt', 'a')).text, 'a')
  assert.equal((await read('纸船.txt', Buffer.from('fffe2d4e8765', 'hex'))).text, '中文')
  assert.equal((await read('纸船.txt', Buffer.from('d6d0cec4', 'hex'))).text, '中文')
  const long = await read('预算.txt', '甲'.repeat(31999) + '😀' + '乙'.repeat(99000))
  assert.equal(long.text, '甲'.repeat(31999))
  assert.match(long.note, /32,000/)
})

test('未知二进制、空文件、伪装文档均仅保存', async () => {
  for (const [path, data] of [
    ['file.bin', '123'],
    ['empty.txt', ''],
    ['x.docx', 'plain'],
    ['x.txt', [1, 0, 10, 0]],
  ]) {
    const result = await read(path, data)
    assert.equal(result.mode, 'file')
    assert.ok(result.note)
  }
})

// Small deflated ZIP fixtures with real CRCs and central directory records.
function zip(files) {
  const local = [],
    headers = []
  let offset = 0
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path),
      raw = Buffer.from(content),
      compressed = deflateRawSync(raw)
    const data = Buffer.alloc(30),
      header = Buffer.alloc(46)
    data.writeUInt32LE(0x04034b50, 0)
    data.writeUInt16LE(20, 4)
    data.writeUInt16LE(8, 8)
    data.writeUInt32LE(crc32(raw), 14)
    data.writeUInt32LE(compressed.length, 18)
    data.writeUInt32LE(raw.length, 22)
    data.writeUInt16LE(name.length, 26)
    header.writeUInt32LE(0x02014b50, 0)
    data.copy(header, 6, 4, 30)
    header.writeUInt32LE(offset, 42)
    local.push(data, name, compressed)
    headers.push(header, name)
    offset += data.length + name.length + compressed.length
  }
  const end = Buffer.alloc(22),
    central = Buffer.concat(headers)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(headers.length / 2, 8)
  end.writeUInt16LE(headers.length / 2, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, central, end])
}

test('Office 提取 Word 正文、Excel 共享文本和表格数值、PPT 多页顺序', async () => {
  const word = await read('假期.DOCX', zip({ 'word/document.xml': '<w:p><w:t>纸船 &amp; 风车</w:t></w:p>' }))
  assert.equal(word.text?.trim(), '纸船 & 风车', word.note)
  const sheet = await read(
    '预算.xlsx',
    zip({
      'xl/worksheets/sheet1.xml':
        '<row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>7+3</f><v>10</v></c><c t="inlineStr"><is><t>元</t></is></c></row>',
      'xl/sharedStrings.xml': '<sst><si><r><t>纸</t></r><r><t>船</t></r></si></sst>',
    }),
  )
  assert.match(sheet.text, /A1=纸船\s+C1=10\s+元/)
  const slides = await read(
    '展示.pptx',
    zip({
      'ppt/slides/slide12.xml': '<a:p><a:t>尾声</a:t></a:p>',
      'ppt/slides/slide2.xml': '<a:p><a:t>蓝图</a:t></a:p>',
      'ppt/private.xml': '<a:t>不取内容</a:t>',
    }),
  )
  assert.match(slides.text, /蓝图[\s\S]+尾声/)
  assert.doesNotMatch(slides.text, /不取内容/)
})

test('拒绝 XML 外部实体和超量解压，正常长文截断有提示', async () => {
  const doc = (xml) => read('示例.docx', zip({ 'word/document.xml': xml }))
  assert.equal((await doc('<!DOCTYPE test [<!ENTITY e SYSTEM "file:///不存在">]><t>&e;</t>')).mode, 'file')
  const huge = await doc('<t>' + 'X'.repeat(2000000) + '</t>')
  assert.equal(huge.mode, 'file')
  assert.match(huge.note, /解压/)
  const word = await doc('<t>' + '月'.repeat(40000) + '</t>')
  assert.equal(word.text?.length, 32000, word.note)
  assert.match(word.note, /32,000/)
})

test('图片仅传已重新编码的 JPEG，伪造图片降级', { skip: !native }, async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAA1BMVEUAAACnej3aAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
    'base64',
  )
  const result = await read('小图.png', Buffer.concat([png, Buffer.from('discard me')]))
  assert.equal(result.mode, 'image', result.note)
  assert.equal(result.extension, 'jpg')
  assert.equal(result.image.readUInt16BE(0), 0xffd8)
  assert.ok(!result.image.includes('discard me'))
  assert.equal((await read('坏图.png', png.subarray(0, 20))).mode, 'file')
})

test('使用本机合成的虚构双语 PDF 验证文字层', { skip: !native }, async () => {
  const pdf = execFileSync('/usr/bin/xcrun', ['swift', '-'], {
    timeout: 30000,
    input: `
    import AppKit
    let data = NSMutableData()
    var box = CGRect(x:0,y:0,width:400,height:200)
    let context = CGContext(consumer:CGDataConsumer(data:data)!,mediaBox:&box,nil)!
    context.beginPDFPage(nil)
    let text = NSAttributedString(string:"月湾纸船 Moon Bay",attributes:[.font:NSFont.systemFont(ofSize:18)])
    context.textPosition = CGPoint(x:20,y:120)
    CTLineDraw(CTLineCreateWithAttributedString(text),context)
    context.endPDFPage()
    context.closePDF()
    FileHandle.standardOutput.write(data as Data)
  `,
  })
  const result = await read('月湾.pdf', pdf)
  assert.equal(result.mode, 'text', result.note)
  assert.match(result.text, /月湾纸船/)
  assert.match(result.text, /Moon Bay/)
})
