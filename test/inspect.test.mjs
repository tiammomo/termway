import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checked,readFile,parseSource,table,matches,cellText,cellPath,kind,render,convert,maxBytes} from '../packages/core/inspect.mjs'

test('嵌套数组转表格，按原文保留大数、空值、缺失、原型名称和特殊路径',()=>{
  const raw='{"res/ult":{"data":[{"name":"A","~id":9007199254740993,"__proto__":null},{"name":"B","~id":1.23e-8,"extra":true}]}}'
  const doc=parseSource(raw)
  const t=table(doc)
  assert.equal(t.path,'/res~1ult/data')
  assert.deepEqual(t.columns,['name','~id','__proto__','extra'])
  assert.equal(cellPath(t,1,1),'/res~1ult/data/1/~0id')
  assert.equal(cellText(t.rows[0][1]),'9007199254740993')
  assert.equal(kind(t.rows[1][2]),'missing')
  assert.equal(kind(t.rows[0][2]),'null')
  assert.equal(render(doc.root),raw)
  assert.equal(convert(t,[1,2],[1,0],'json'),'[\n{"~id":1.23e-8},\n{"~id":9007199254740993,"__proto__":null}\n]')
  assert.equal(kind(table(doc,cellPath(t,1,1)).rows[0][0]),'number')
  assert.throws(()=>table(doc,'/res~1ult/data/01'),/没有找到/)
  assert.throws(()=>table(doc,'/bad~'),/Pointer/)
  assert.equal(table(doc,'').shape,'fields')
  assert.throws(()=>parseSource('{"a":1,"\\u0061":2}'),/重名字段/)
})

test('JSON Lines 可定位错误行并拒绝过深的对象；普通日志不做隐式求值',()=>{
  const doc=parseSource('{"id":1}\n\n{"id":2}\r\n')
  assert.equal(doc.format,'ndjson')
  assert.equal(table(doc).rows.length,2)
  assert.throws(()=>parseSource('{"id":1}\n\n{broken}', 'ndjson'),/第 3 行/)
  assert.throws(()=>parseSource('['.repeat(65)+'0'+']'.repeat(65)),/64 层/)
  const t=table(parseSource('<script>hello</script>\nabc\n'))
  assert.deepEqual(matches(t,[0],'ABC'),[1])
  assert.deepEqual(t.rows,[['<script>hello</script>'],['abc']])
})

test('CSV 支持引号、内部换行及 BOM，TSV 保留结尾空列，异常行不丢失',()=>{
  const t=table(parseSource('\uFEFFcol,col,\r\n"一,二","""hi""","第 1 行\r\n第 2 行"\r\n'))
  assert.deepEqual(t.columns,['col','col',''])
  assert.deepEqual(t.rows,[['一,二','"hi"','第 1 行\r\n第 2 行']])
  const json=convert(t,[0,1,2],[0],'json')
  assert.deepEqual(JSON.parse(json),{columns:t.columns,rows:t.rows})
  const decoded=table(parseSource(json))
  assert.equal(cellPath(decoded,0,1),'/rows/0/1')
  assert.deepEqual(decoded.rows,t.rows)
  assert.deepEqual(table(parseSource('a\tb\n1\t')).rows,[['1','']])
  assert.throws(()=>parseSource('A,B\nx'),/第 2 条/)
  assert.throws(()=>parseSource('A,B\nx,"bad'),/闭合/)
  assert.throws(()=>parseSource('A,B\nx,"str"bad'),/引号/)
})

test('筛选排序仅使用可见列，CSV 保护公式并正确转义引号',()=>{
  const t=table(parseSource('=key,city,hidden\n  +x,B,secret\n"@""y",A,123'))
  assert.deepEqual(matches(t,[0,1],'secret'),[])
  const rows=matches(t,[0,1],'',1)
  assert.deepEqual(rows,[1,0])
  const csv=convert(t,[0,1],rows,'csv')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.deepEqual(table(parseSource(csv)).rows,[[`'@"y`,'A'],["'  +x",'B']])
  assert.doesNotMatch(csv,/secret/)
  assert.match(csv,/'=key/)
  assert.equal(convert(table(parseSource('[{"p":-30}]')),[0],[0],'csv'),'\uFEFF"p"\r\n"-30"')
})

test('限制输入、输出和稀疏矩阵，拒绝二进制及非法编码',async()=>{
  assert.throws(()=>checked('测'.repeat(maxBytes/2)),/1 MiB/)
  assert.throws(()=>checked('x\0y'),/文本/)
  await assert.rejects(readFile(new Blob([new Uint8Array([255])])),/UTF-8/)
  assert.throws(()=>table(parseSource(JSON.stringify(Array.from({length:400},(_,i)=>({[i]:i}))))),/128 列/)
  assert.throws(()=>parseSource('test\n'.repeat(5001)),/5,000/)
  assert.throws(()=>parseSource('a,'.repeat(128)+'b\nx'),/128 列/)
  const t=table(parseSource('x'.repeat(72000)+',n\n'+'x,1\n'.repeat(100)))
  assert.throws(()=>convert(t,[0],matches(t,[0],''),'json'),/导出内容过大/)
})

test('排序正确对待负数、指数、小数和相邻超大整数，空值始终居后',()=>{
  const t=table(parseSource('[1e4,0.09,0.1,-12,-1,null,9007199254740993,9007199254740992,0,1.22e2]'))
  assert.deepEqual(matches(t,[0],'',0),[3,4,8,1,2,9,0,7,6,5])
  assert.deepEqual(matches(t,[0],'',0,true),[6,7,0,9,2,1,8,4,3,5])
  const csv=table(parseSource('price\n599.00\n-0.30\n-0.04\n599.0001\n','csv'))
  assert.deepEqual(matches(csv,[0],'',0),[1,2,0,3])
})

test('含空键的稀疏对象不会产生无效矩阵，JSON 标量自动保留原始类型',()=>{
  const t=table(parseSource('[{"":1},{"kind":2}]'))
  assert.deepEqual(JSON.parse(convert(t,[0,1],[0,1],'json')),[{'':1},{kind:2}])
  assert.equal(parseSource('"name,with,comma"').format,'json')
  assert.equal(kind(table(parseSource('false')).rows[0][0]),'boolean')
  assert.equal(kind(table(parseSource('null')).rows[0][0]),'null')
  assert.equal(render(table(parseSource('0.0070')).rows[0][0]),'0.0070')
})
