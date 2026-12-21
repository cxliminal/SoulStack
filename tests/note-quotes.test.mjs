
import test from 'node:test'
import assert from 'node:assert/strict'
import {quoteAt,quoteMarkdown,quoteContext} from '../shared/note-quotes.mjs'
import {parseNote,noteSections} from '../shared/note-document.mjs'
const page={id:'n',path:'文档/结构',version:2}
test('双链锚点不会改写清单行或换行，位置移动后仍能找到原段',()=>{
 const doc='# 工作\r\n- [ ] 计划\r\n- [ ] 交付\r\n\r\n其他段落'
 const q=quoteAt(doc,2,'ss-id')
 assert.equal(q.text,'- [ ] 计划\n- [ ] 交付')
 assert.equal(q.next,'# 工作\r\n- [ ] 计划\r\n- [ ] 交付\r\n^ss-id\r\n\r\n其他段落')
 assert.deepEqual(parseNote(q.next).tasks,parseNote(doc).tasks)
 assert.equal(noteSections('新内容\n'+q.next,q.anchor).line,3)
 const stable=quoteAt(q.next,2,'ss-another')
 assert.equal(stable.next,undefined)
 assert.equal(quoteMarkdown(page,stable,'link'),'[[/文档/结构#^ss-id]]')
 assert.equal(quoteMarkdown(page,stable,'embed'),'![[/文档/结构#^ss-id]]')
})
test('选段快照保留文本和出处，跳过隐藏内容，避免生成二次嵌入或清单',()=>{
 const doc='---\ntitle: 私密\n---\n# 复盘\n%%隐藏\n隐藏%% 本期结果 ![[参考]]\n- [ ] 讨论\n\n# 后续\n下期'
 assert.equal(quoteAt(doc,2,'ss'),null)
 const part=quoteAt(doc,4,'ss')
 assert.equal(part.anchor,'复盘')
 const snapshot=quoteMarkdown(page,part,'snapshot')
 assert.doesNotMatch(snapshot,/私密|隐藏|下期/)
 assert.match(snapshot,/#notes\/n\/L4/)
 assert.equal(parseNote(snapshot).tasks.length,0)
 assert.equal(parseNote(snapshot).links.filter(l=>l.embed).length,0)
 assert.doesNotMatch(JSON.stringify(quoteContext(doc,[{line:6,target:'参考'}])),/隐藏|私密|下期/)
 assert.equal(quoteAt('# 重复\n正文\n# 重复',1,'ss'),null)
})
