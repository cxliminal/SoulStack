import assert from 'node:assert/strict'
import test from 'node:test'
import { format } from 'sql-formatter'
import { formatSql } from '../client/sql-format.mjs'
import { DB_ENGINES } from '../shared/dbstudio.mjs'

test('工作台按需格式化全部支持的数据库方言，保留中文、标识符和注释', () => {
  const examples = {
    postgresql: 'select "Title", 15::text as label from "Example";',
    sqlite: 'select [title], ifnull([name], 2) from [cards] limit 3;',
    mysql: 'select `title`, now() as created from `items` limit 1;',
    tsql: 'select top 10 [name] from [items] order by [name];',
  }
  for (const { formatterLanguage: language } of Object.values(DB_ENGINES)) {
    assert.ok(examples[language], '缺少方言用例 ' + language)
    for (const text of [
      examples[language],
      "select '测试' as label, 2 as id; -- 示例",
      'select id, title from plans where id = 42 order by title;',
      'with counts as (select count(*) as n from tasks) select * from counts;',
      '-- preview\nselect 1;\nselect 2;',
    ]) {
      assert.equal(formatSql(text, language), format(text, { language, tabWidth: 2, keywordCase: 'upper' }))
    }
  }
})
