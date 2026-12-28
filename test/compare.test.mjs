import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkText, compare, fileText, MAX_BYTES } from '../packages/core/compare.mjs'

test('对比按行对齐插入、替换、删除和多段变化，标明各侧行号', () => {
  const result=compare('a\r\nb\r\nc\nd\ne','a\nb2\nb3\nc\ne')
  assert.deepEqual(result.totals,{added:1,removed:1,changed:1})
  assert.deepEqual(result.blocks,[1,4])
  assert.deepEqual(result.rows.map(r=>[r.left,r.right]),[[1,1],[2,2],[null,3],[3,4],[4,null],[5,5]])
  assert.deepEqual(compare('猫🌵城','猫🍎城').rows[0].after,['猫','🍎','城'])
  assert.equal(compare('a\n','a').totals.removed,1)
  assert.equal(compare('','a').totals.added,1)
  assert.equal(compare('x','').totals.removed,1)
  assert.equal(compare(' A ','a',{trim:true,fold:true}).blocks.length,0)
})

test('JSON 仅整理对象键顺序，不舍入大数，不重排数组，不丢掉重复键', () => {
  const opt={json:true,fold:true,trim:true}
  const a='{"arr":[1,2],"数据":{"b":9007199254740993,"a":"A"}}'
  const b=' { "数据":{"a":"A","b":9007199254740993}, "arr": [1, 2] } '
  assert.equal(compare(a,b,opt).blocks.length,0)
  assert.equal(compare(a,b.replace('0993','0992'),opt).totals.changed,1)
  assert.equal(compare(a,b.replace('"A"','"a"'),opt).totals.changed,1)
  assert.ok(compare(a,b.replace('1, 2','2, 1'),opt).blocks.length)
  assert.throws(()=>compare('{"a":1,"\\u0061":2}',b,opt),/重名字段/)
  assert.throws(()=>compare(a,'{',opt),/新内容/)
  assert.throws(()=>compare('['.repeat(65)+'0'+']'.repeat(65),b,opt),/64 层/)
  const weird=JSON.stringify({ x:' ",:\\🧪', y:[{},[],null,true,1.12e-23] })
  assert.deepEqual(JSON.parse(compare(weird,weird,opt).rows.map(r=>r.before.join('')).join('\n')),JSON.parse(weird))
})

test('拒绝过大、二进制和非法编码，空内容与换行仍有区别',async () => {
  assert.throws(()=>checkText('数'.repeat(MAX_BYTES/2)),/256 KiB/)
  assert.throws(()=>compare('ok','\n'.repeat(2000)),/2,000/)
  assert.equal(compare('','\n').totals.added,2)
  await assert.rejects(fileText(new Blob([new Uint8Array([255])])),/UTF-8/)
  await assert.rejects(fileText(new Blob(['x\0y'])),/只能对比文本/)
  assert.equal(await fileText(new Blob(['中文\r\n文本'])), '中文\n文本')
})

test('存在重复行时仍能从行号和高亮片段无损还原两边', () => {
  let n=42
  const seed=()=> (n=(n*16807)%2147483647)
  const sample=()=>Array.from({length:seed()%21},()=>['a','b','c','','  ','0','中'][seed()%7]).join('\n')
  for(let k=0;k<150;k++) {
    const a=sample(), b=sample()
    const {rows}=compare(a,b)
    assert.equal(rows.filter(r=>r.left).map(r=>r.before.join('')).join('\n'),a)
    assert.equal(rows.filter(r=>r.right).map(r=>r.after.join('')).join('\n'),b)
  }
})

test('JSON 在插入、删除字段后仍按路径对齐，忽略自动添加的分隔逗号', () => {
  const result=compare('{"status":"pending","child":{"status":1}}','{"child":{"status":1},"paid":true,"status":"ok"}',{json:true})
  assert.deepEqual(result.totals,{added:1,removed:0,changed:1})
  assert.deepEqual(result.blocks.length,1)
  const delta=result.rows.find(row=>row.kind==='changed')
  assert.match(delta.before.join(''),/"status": "pending"/)
  assert.match(delta.after.join(''),/"status": "ok"/)
  assert.deepEqual(compare('{"a":1}', '{"a":1,"b":2}',{json:true}).totals,{added:1,removed:0,changed:0})
  assert.deepEqual(compare('{"foo":2}', '{"bar":2}',{json:true}).totals,{added:1,removed:1,changed:0})
})
